"""Build model input from the available lecture evidence."""
from pathlib import Path

from google.genai import types

from ..common.llm import image_part


VIDEO = "강의 영상"
AUDIO = "강의 음성"
MATERIAL = "수업 자료"

COMBINATION_RULES = {
    (VIDEO, True): (
        "영상 전사와 판서 캡처를 가까운 시각끼리 대조해 실제 설명 흐름과 풀이 판단을 확인한다. "
        "수업 자료는 흐릿하거나 잘린 수식·그래프·문항 조건을 보완하는 데 사용한다. "
        "영상 속 풀이와 수업 자료의 풀이가 다르면 각각의 근거를 구분하고 영상 속 풀이를 바꾸지 않는다."
    ),
    (VIDEO, False): (
        "전체 영상 전사와 판서 캡처를 시각 기준으로 대조한다. "
        "발언과 판서가 서로 보완되는 구간은 함께 해석하고, 확인할 수 없는 수식·그래프·지시 대상은 uncertainties에 남긴다."
    ),
    (AUDIO, True): (
        "풀이 방법과 설명 순서는 음성 전사에서 확인한다. 같은 개념이 나온다는 이유만으로 연결하지 않는다. "
        "문항 번호·수식·문제 조건 등 대응 근거가 충분할 때 수업 자료로 빠진 내용을 보완한다. "
        "지시 대상이 모호하면 자료에서 확인되는 경우에만 연결하고, 수업 자료의 풀이를 강사의 풀이로 기록하려면 전사 근거를 확인한다."
    ),
    (AUDIO, False): (
        "음성 전사에서 명확히 확인되는 개념과 풀이 판단을 추출한다. "
        "부호·범위·그래프·문항 조건이나 지시 대상이 불명확하면 uncertainties에 남긴다."
    ),
    (MATERIAL, True): (
        "수업 자료에서 확인되는 개념·적용 조건·풀이 단계를 추출한다. "
        "여러 파일이 같은 개념이나 문항을 다루면 근거가 확인된 내용을 함께 정리한다. "
        "자료의 배열만으로 실제 수업 순서나 구두 설명을 추정하지 않는다."
    ),
}


def source_files(directory):
    directory = Path(directory)
    if not directory.is_dir():
        return []
    return sorted(
        path for path in directory.iterdir()
        if path.is_file() and path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".pdf"}
    )


def lecture_source_parts(transcript_path, frames_dir, *, source_type=None, materials_dir=None):
    transcript = Path(transcript_path).read_text(encoding="utf-8").strip()
    files = source_files(frames_dir)
    materials = source_files(materials_dir) if materials_dir is not None else []

    # Existing CLI callers pass one directory containing video frames or standalone materials.
    if source_type is None:
        has_frames = any(path.suffix.lower() != ".pdf" for path in files)
        source_type = (VIDEO if has_frames else AUDIO) if transcript else MATERIAL
    if source_type == VIDEO:
        materials = [path for path in files if path.suffix.lower() == ".pdf"] + materials
        files = [path for path in files if path.suffix.lower() != ".pdf"]
    if source_type != VIDEO:
        materials = files + materials
        files = []
    if not transcript and not files and not materials:
        raise ValueError("분석할 전사, 판서 캡처 또는 수업 자료가 없습니다.")

    combination = f"{source_type} + {MATERIAL}" if materials and source_type != MATERIAL else source_type
    parts = [
        f"[입력 조합] {combination}",
        "[조합별 분석 지시] " + COMBINATION_RULES[source_type, bool(materials)],
    ]
    if transcript:
        label = "영상 전사" if source_type == VIDEO else "음성 전사"
        parts.append(f"[{label}]\n{transcript}")
    for path in files:
        parts.extend([f"[판서 캡처 · {path.name}]", image_part(path)])
    for path in materials:
        attachment = (
            types.Part.from_bytes(data=path.read_bytes(), mime_type="application/pdf")
            if path.suffix.lower() == ".pdf" else image_part(path)
        )
        parts.extend([f"[수업 자료 · {path.name}]", attachment])
    return parts
