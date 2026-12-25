"""Create dedicated Modal secrets. Never pass credentials on the command line."""
import argparse
import json
from pathlib import Path

from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]


def build_secrets(config, direct):
    def required(name):
        value = (config.get(name) or "").strip()
        if not value:
            raise ValueError(f"{name} 설정 필요")
        return value

    dispatch = {key:required(key) for key in ("SUPABASE_URL", "SOLIT_ANALYSIS_WORKER_TOKEN")}
    analysis = {**dispatch, **{key:required(key) for key in (
        "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "GEMINI_API_KEY")}}
    if config.get("GEMINI_MODEL"):
        analysis["GEMINI_MODEL"] = config["GEMINI_MODEL"]
    if direct:
        path = Path(required("SOLIT_DRIVE_READER_KEY_FILE")).expanduser()
        info = json.loads(path.read_text(encoding="utf-8"))
        if (info.get("type") != "service_account" or
                not info.get("client_email","").startswith("solit-drive-reader@") or
                info.get("token_uri") != "https://oauth2.googleapis.com/token"):
            raise ValueError("전용 Drive 서비스 계정 확인 필요")
        analysis["SOLIT_DRIVE_READER_JSON"] = json.dumps({
            key:info[key] for key in ("type","client_email","token_uri","private_key","private_key_id")
        })
    return {"solit-dispatch":dispatch, "solit-lecture":analysis}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--direct-drive", action="store_true")
    parser.add_argument("--upload", action="store_true")
    args = parser.parse_args()
    secrets = build_secrets(dotenv_values(ROOT / ".env"), args.direct_drive)
    for name, values in secrets.items():
        print(name, ", ".join(sorted(values)))
    if args.upload:
        import modal
        for name, values in secrets.items():
            modal.Secret.objects.create(name, values, allow_existing=True)
        print("등록 완료 · 기존 Secret이 있으면 기존 값 유지")
