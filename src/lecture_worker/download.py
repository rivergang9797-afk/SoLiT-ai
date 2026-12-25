"""Stream Drive media into worker scratch space; keep the broker as fallback."""
import json
import os
import re
import time
import httpx


def _credentials(path):
    from google.auth.transport.requests import Request
    from google.oauth2.service_account import Credentials
    scopes = ["https://www.googleapis.com/auth/drive.readonly"]
    if path:
        credentials = Credentials.from_service_account_file(path, scopes=scopes)
    else:
        info = json.loads(os.environ["SOLIT_DRIVE_READER_JSON"])
        credentials = Credentials.from_service_account_info(info, scopes=scopes)
    credentials.refresh(Request())
    return credentials


def _stream(client, file_id, token, total, destination):
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", file_id):
        raise ValueError("Invalid Drive ID")
    url = f"https://www.googleapis.com/drive/v3/files/{file_id}?alt=media"
    for attempt in range(3):
        try:
            with client.stream("GET", url, headers={"Authorization": f"Bearer {token}"},
                               follow_redirects=False, timeout=httpx.Timeout(90, connect=15)) as response:
                if response.status_code in (403, 404, 429, 500, 502, 503, 504) and attempt < 2:
                    time.sleep(1 + attempt)
                    continue
                if response.status_code != 200:
                    raise RuntimeError("Drive download rejected")
                with destination.open("wb") as output:
                    for chunk in response.iter_bytes(1024 * 1024):
                        if output.tell() + len(chunk) > total:
                            raise ValueError("Drive file too large")
                        output.write(chunk)
                    if output.tell() != total:
                        raise ValueError("Incomplete Drive download")
                return
        except httpx.TransportError:
            if attempt == 2:
                raise


def _direct(broker, job, worker_id, total, destination, key):
    credentials = _credentials(key)
    identity = {"jobId":job["job_id"], "workerId":worker_id,
                "reader":credentials.service_account_email}
    ticket = broker.request({"action":"drive_access", **identity})
    if not ticket.get("direct"):
        print("Drive 직접 읽기 미승인 ·", ticket.get("reason", "상세 코드 없음 · Edge Function 배포 확인"), flush=True)
        return False
    try:
        print("자료 다운로드 경로 · Google Drive 직접", flush=True)
        _stream(broker.client, ticket["fileId"], credentials.token, total, destination)
        return True
    finally:
        try:
            released = broker.request({"action":"drive_release", **identity})
            if not released.get("direct"):
                raise RuntimeError()
        except Exception:
            print("Drive 임시 권한 회수 미확인 · 서버 정기 회수 대상", flush=True)


def download_lecture(broker, job, worker_id, destination):
    total = int(job.get("size_bytes") or 0)
    if total <= 0:
        raise RuntimeError("영상 파일 크기 정보를 확인할 수 없습니다.")
    key = os.getenv("SOLIT_DRIVE_READER_KEY_FILE", "").strip()
    if key or os.getenv("SOLIT_DRIVE_READER_JSON"):
        try:
            if _direct(broker, job, worker_id, total, destination, key):
                return
        except Exception as exc:
            print(f"Drive 직접 읽기 실패 ({type(exc).__name__}) · 중계 경로 재시도", flush=True)
    print("자료 다운로드 경로 · Supabase 중계", flush=True)
    chunk_size = 8 * 1024 * 1024
    with destination.open("wb") as output:
        for start in range(0, total, chunk_size):
            end = min(start + chunk_size, total) - 1
            with broker.client.stream(
                "POST", broker.endpoint,
                headers={"X-Analysis-Worker-Token": broker.token,
                         "X-Byte-Start": str(start), "X-Byte-End": str(end)},
                json={"action": "download", "jobId": job["job_id"], "workerId": worker_id},
                timeout=httpx.Timeout(300.0, connect=15.0, read=90),
            ) as response:
                if response.status_code != 206:
                    try:
                        response.read()
                        detail = response.json().get("error", "")
                    except (ValueError, AttributeError):
                        detail = ""
                    raise RuntimeError(detail or f"영상 다운로드 실패 (HTTP {response.status_code})")
                received = 0
                for chunk in response.iter_bytes(1024 * 1024):
                    output.write(chunk)
                    received += len(chunk)
                if received != end - start + 1:
                    raise RuntimeError("영상 다운로드 중 일부 데이터가 누락됐습니다.")

if __name__ == "__main__":
    from src.lecture_worker.worker import AnalysisBroker

    broker = AnalysisBroker()
    try:
        account = _credentials(os.environ["SOLIT_DRIVE_READER_KEY_FILE"])
        result = broker.request({"action": "drive_reader_probe",
                                 "reader": account.service_account_email}, timeout=115)
        if not result.get("direct"):
            raise SystemExit("Drive 임시 공유 테스트 실패 · " + result.get("reason", "unknown"))
        print("Drive 테스트 파일 임시 공유·권한 회수 성공")
    finally:
        broker.client.close()
