"""VESSL-specific worker: persistent model cache, ephemeral media, optional GPU."""
import fcntl
import os
import signal
import shutil
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

import httpx
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")

from src.lecture_worker.lecture_source import prepare_lecture_source
from src.common.stt import STT
from src.lecture_worker.profile_analysis import analyze_lecture_source

_stt_model = None


def required(name):
    value = os.getenv(name, "").strip()
    if not value:
        raise RuntimeError(f"필수 환경변수가 없습니다: {name}")
    return value


class AnalysisBroker:
    def __init__(self):
        self.endpoint = required("SUPABASE_URL").rstrip("/") + "/functions/v1/lecture-analysis-worker"
        self.token = required("SOLIT_ANALYSIS_WORKER_TOKEN")
        self.client = httpx.Client(timeout=httpx.Timeout(60.0, connect=15.0))

    def request(self, payload, extra_headers=None, timeout=None):
        headers = {"X-Analysis-Worker-Token": self.token}
        headers.update(extra_headers or {})
        kwargs = {} if timeout is None else {'timeout': timeout}
        response = self.client.post(self.endpoint, headers=headers, json=payload, **kwargs)
        if response.is_error:
            try:
                detail = response.json().get("error", "")
            except ValueError:
                detail = ""
            raise RuntimeError(detail or f"분석 서버 요청 실패 (HTTP {response.status_code})")
        response.raise_for_status()
        return response.json() if response.content else None

    def worker_presence(self, worker_id, active=True):
        self.request({"action": "worker_presence", "workerId": worker_id,
                      "workerType": "vessl", "active": active})

    def claim(self, worker_id):
        self.worker_presence(worker_id)
        return self.request({"action": "claim", "workerId": worker_id,
                             "workerType": "vessl"}).get("job")

    def heartbeat(self, job_id, worker_id):
        try:
            self.request({"action": "heartbeat", "jobId": job_id, "workerId": worker_id})
        finally:
            self.worker_presence(worker_id)

    def complete(self, job_id, worker_id, profile, report):
        self.request({"action": "complete", "jobId": job_id, "workerId": worker_id,
                      "profile": profile, "validationReport": report})

    def fail(self, job_id, worker_id, message):
        self.request({"action": "fail", "jobId": job_id, "workerId": worker_id,
                      "error": message[:1500]})

    def download(self, job, worker_id, destination):
        total = int(job.get("size_bytes") or 0)
        if total <= 0:
            raise RuntimeError("영상 파일 크기 정보를 확인할 수 없습니다.")
        chunk_size = 8 * 1024 * 1024
        with destination.open("wb") as output:
            for start in range(0, total, chunk_size):
                end = min(start + chunk_size, total) - 1
                with self.client.stream(
                    "POST", self.endpoint,
                    headers={"X-Analysis-Worker-Token": self.token,
                             "X-Byte-Start": str(start), "X-Byte-End": str(end)},
                    json={"action": "download", "jobId": job["job_id"], "workerId": worker_id},
                    timeout=httpx.Timeout(300.0, connect=15.0, read=None),
                ) as response:
                    if response.status_code != 206:
                        try:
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


def transcribe_lecture_media(source):
    global _stt_model
    if _stt_model is None:
        model_name = os.getenv("WHISPER_MODEL", "medium")
        device = os.getenv("WHISPER_DEVICE", "cpu")
        compute_type = os.getenv(
            "WHISPER_COMPUTE_TYPE", "float16" if device == "cuda" else "int8"
        )
        print(
            f"Whisper 모델 로딩: {model_name} · device={device} · compute={compute_type}",
            flush=True,
        )
        _stt_model = STT(
            model_name=model_name,
            device=device,
            compute_type=compute_type,
        )
    return _stt_model.transcribe_file(
        source, include_timestamps=True, show_progress=True
    )


def run_analysis(broker, lecture, worker_id):
    scratch = analysis_scratch_root()
    os.environ.setdefault("HF_HOME", str(whisper_cache_root()))
    with tempfile.TemporaryDirectory(prefix="solit-lecture-", dir=scratch) as work:
        root = Path(work)
        transcript_path, frames_dir = prepare_lecture_source(
            root, lecture, lambda source: broker.download(lecture, worker_id, source),
            transcribe_lecture_media,
        )
        return analyze_lecture_source(root, lecture, transcript_path, frames_dir)


def analysis_scratch_root():
    root = Path(os.getenv(
        "ANALYSIS_TMP_DIR",
        str(Path.home() / "Library" / "Caches" / "SoLiT" / "analysis-temp")
        if os.name == "posix" and sys.platform == "darwin"
        else "/tmp/solit-analysis-temp",
    )).expanduser()
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        root.chmod(0o700)
    except OSError:
        pass
    return root


def whisper_cache_root():
    """Keep downloaded model weights outside per-job temporary directories."""
    root = Path(os.getenv(
        "WHISPER_CACHE_DIR", str(Path.home() / ".cache" / "solit" / "huggingface")
    )).expanduser()
    root.mkdir(parents=True, exist_ok=True)
    return root


def cleanup_stale_temp_dirs(root):
    """Remove only this app's leftover task folders after an unclean shutdown."""
    root = root.resolve()
    for path in root.iterdir():
        if not path.name.startswith("solit-lecture-") or path.is_symlink() or not path.is_dir():
            continue
        shutil.rmtree(path)
        print(f"이전 분석에서 남은 임시 폴더를 정리했습니다: {path.name}", flush=True)


def acquire_worker_lock():
    lock_dir = Path(os.getenv(
        "WORKER_STATE_DIR",
        str(Path.home() / "Library" / "Application Support" / "SoLiT")
        if os.name == "posix" and sys.platform == "darwin"
        else str(Path.home() / ".local" / "state" / "solit"),
    )).expanduser()
    lock_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock_path = lock_dir / "analysis-worker.lock"
    handle = lock_path.open("a+")
    os.chmod(lock_path, 0o600)
    try:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as error:
        handle.close()
        raise RuntimeError("분석 프로그램이 이미 실행 중입니다.") from error
    return handle


def process_one(broker, worker_id):
    job = broker.claim(worker_id)
    if not job:
        return False
    title = job.get("title") or job.get("lecture_id") or "제목 없는 강의"
    print(f"새 분석 작업을 가져왔습니다: {title} · 분석 시작", flush=True)

    stop = threading.Event()

    def keep_lease():
        while not stop.wait(60):
            try:
                broker.heartbeat(job["job_id"], worker_id)
            except Exception as error:  # keep processing; SQL lease still has a 10-minute window
                print(f"Heartbeat failed for {job['job_id']}: {error}", flush=True)

    heartbeat = threading.Thread(target=keep_lease, daemon=True)
    heartbeat.start()
    try:
        profile, report = run_analysis(broker, job, worker_id)
        broker.complete(job["job_id"], worker_id, profile, report)
        print(f"강의 분석 완료: {title}", flush=True)
    except Exception as error:
        print(f"강의 분석 실패: {title} · {error}", flush=True)
        try:
            broker.fail(job["job_id"], worker_id, f"{type(error).__name__}: {error}")
        except Exception as save_error:
            print(f"분석 실패 상태 저장 오류: {save_error}", flush=True)
    finally:
        stop.set()
        heartbeat.join(timeout=2)
    return True


def run_health_checks(stopping):
    """Independent probe loop; never block the lecture queue or consume a user slot."""
    next_drive = next_gemini = 0.0
    while not stopping.is_set():
        broker = None
        try:
            broker = AnalysisBroker()
            for component, due in (("drive_roundtrip", next_drive), ("worker_gemini", next_gemini)):
                if stopping.is_set() or time.monotonic() < due:
                    continue
                ok = False
                try:
                    if component == "drive_roundtrip":
                        payload = "solit-health-" + str(uuid.uuid4())
                        result = broker.request({"action": "health_drive_probe", "payload": payload}, timeout=115)
                        ok = result.get("payload") == payload
                    else:
                        from urllib.parse import quote
                        model = quote(os.getenv("GEMINI_MODEL", "gemini-3.6-flash"), safe="")
                        response = broker.client.post(
                            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                            headers={"x-goog-api-key": required("GEMINI_API_KEY")},
                            json={"contents": [{"parts": [{"text": "Reply only with OK."}]}],
                                  "generationConfig": {"maxOutputTokens": 256, "temperature": 0}},
                            timeout=20,
                        )
                        response.raise_for_status()
                        parts = response.json()["candidates"][0]["content"]["parts"]
                        ok = any(p.get("text", "").strip() and not p.get("thought") for p in parts)
                except Exception:
                    print(f"Health check failed: {component}", flush=True)
                if component == "drive_roundtrip":
                    next_drive = time.monotonic() + 3600
                else:
                    next_gemini = time.monotonic() + 1800
                # Do not repeat an expensive probe every minute if only reporting fails.
                try:
                    broker.request({"action": "health_report", "component": component, "ok": ok})
                except Exception:
                    print(f"Health check reporting failed: {component}", flush=True)
        except Exception:
            print("Health check reporting failed", flush=True)
        finally:
            if broker is not None:
                broker.client.close()
        stopping.wait(60)


def main():
    lock_handle = acquire_worker_lock()
    worker_id = str(uuid.uuid4())
    poll_seconds = max(5, int(os.getenv("POLL_SECONDS", "30")))
    stopping = threading.Event()
    broker = None
    cleanup_stale_temp_dirs(analysis_scratch_root())
    os.environ.setdefault("HF_HOME", str(whisper_cache_root()))

    def request_stop(_signum, _frame):
        print("분석 프로그램 종료 요청을 받았습니다.", flush=True)
        stopping.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    print(f"SoLiT 강의 분석 프로그램 실행 중 · {poll_seconds}초마다 대기열 확인", flush=True)
    health_thread = threading.Thread(target=run_health_checks, args=(stopping,), daemon=True)
    health_thread.start()
    while not stopping.is_set():
        try:
            if broker is None:
                broker = AnalysisBroker()
            found_job = process_one(broker, worker_id)
            if not found_job:
                stopping.wait(poll_seconds)
        except Exception as error:
            print(f"대기열 확인 오류: {type(error).__name__}: {error}", flush=True)
            stopping.wait(poll_seconds)
    if broker is not None:
        try:
            broker.worker_presence(worker_id, active=False)
        except Exception as error:
            print(f"VESSL 워커 종료 상태를 알리지 못했습니다: {error}", flush=True)
    print("SoLiT 강의 분석 프로그램을 종료했습니다.", flush=True)
    lock_handle.close()


if __name__ == "__main__":
    main()
