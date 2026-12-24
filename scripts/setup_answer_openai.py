"""Create the dedicated Modal secret without uploading unrelated .env values."""
from pathlib import Path

import modal
from dotenv import dotenv_values


def main():
    key = (dotenv_values(Path(__file__).resolve().parents[1] / ".env").get("OPENAI_API_KEY") or "").strip()
    if not key:
        raise SystemExit("OPENAI_API_KEY missing in .env")
    modal.Secret.objects.create("solit-answer-gpt", {"OPENAI_API_KEY": key})
    print("Created solit-answer-gpt")


if __name__ == "__main__":
    main()
