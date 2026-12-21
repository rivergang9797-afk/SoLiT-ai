"""Build a topic-scoped lecture profile from a transcript and board frames."""
import argparse
import json
from pathlib import Path

from ..common.llm import generate_json
from .source_parts import lecture_source_parts
from ..lecture_profile.schemas import LECTURE_PROFILE_SCHEMA


ROOT = Path(__file__).resolve().parents[2]
PROMPT = """너는 고등학교 수학 수업 자료에서 강의 프로필을 추출한다.
학생이 새 문제에 활용할 수 있도록, 어떤 문제 조건을 보고 어떤 개념이나 풀이 방법을 선택하는지 정리한다.

- 제공된 자료의 전체 범위에서 핵심 개념, 관계, 적용 조건, 풀이 순서, 예제, 예외와 주의점을 추출한다.
  PDF가 구간으로 나뉘어 제공되면 해당 구간의 모든 페이지를 확인한다.
- 자료에서 확인되는 범위에서 주목할 문제 조건 → 선택할 방법 → 적용 순서로 정리한다.
  반복 설명은 합치고 적용 조건이나 예외가 다른 관계는 구분한다.
- 강의 중 설명/증명/확인 과정을 통해 결론을 유도하는 흐름에서는 강의에서 정리한 결론은 statement에, 그 결론을 사용할 수 있는 조건은 applicability_conditions에 기록한다. 
  use_steps에는 새 문제에서 조건을 확인하고 결론을 적용하는 절차를 적는다. 결론을 유도할 때만 사용한 조작은 use_steps에서 제외한다. 같은 조작이 특정 조건에서 독립적인 풀이 방법으로 쓰이면, 그 조건과 함께 해당 전략에 기록한다.
- 강의에서 문제의 조건에 따라 서로 다른 풀이 방법을 선택한다면, 각 방법을 relations의 별도 객체로 추출한다. 각 객체의 applicability_conditions에는 그 방법을 선택하는 조건을, statement에는 그 방법으로 적용할 관계나 판단을, use_steps에는 해당 조건에서 실제로 수행할 절차만 적는다. 서로 다른 분기의 절차를 하나의 use_steps에 이어서 적지 않는다. 같은 방법에 대한 증명, 예제, 표현 차이는 별도 객체로 나누는 기준으로 삼지 않는다.
  특정 분기에서 쓰는 보조 조작은 해당 분기에만 연결하고, 예제에 한 번 나왔다는 이유로 필수 단계로 일반화하지 않는다.
- 풀이 판단이나 수식의 역할을 설명하기 위해 수업에서 실제로 쓰인 용어는 원문 표현과 그 의미를
  notation_and_graph_conventions에 기록하고 관련 전략에도 같은 용어를 사용한다.
- evidence에는 내부 검토용 근거를 남긴다. 영상 전사와 음성 전사는 확인 가능한 시각과 구절,
  판서 캡처는 시각이나 파일명, 수업 자료는 파일명과 확인 가능한 위치를 기록한다.
  PDF에서는 업로드 PDF의 파일 내 페이지와 본문에 인쇄된 쪽수를 구분한다.
  분할 PDF는 업로드 PDF 기준으로 환산하며, 확인되지 않은 인쇄 쪽수는 추정하지 않는다.
- 수업에서 다룬 근거가 있는 예제는 lecture_examples에 [수업 예제], 수업 자료에서만 확인되는
  예제는 [자료 예제]로 기록한다. 수업 자료에서만 확인되는 내용을 강사의 발언으로 기록하지 않는다.
- 수식, 지시 대상 또는 자료 사이의 대응이 불명확하면 근거와 함께 uncertainties에 남긴다.
  오류가 의심되는 수식이나 조건은 확인 가능한 근거와 함께 uncertainties에 남긴다.
  제공된 자료에 없는 일반 수학 지식을 강의에서 다룬 내용으로 추가하지 않는다.
- 제공된 JSON 스키마를 따르고 한국어로 작성한다.
"""


def analyze_lecture(transcript_path, frames_dir, lecture_id, output_path, *, source_context=None, source_type=None, materials_dir=None):
    transcript_path = Path(transcript_path)
    frames_dir = Path(frames_dir)
    output_path = Path(output_path)
    if output_path.exists():
        raise FileExistsError(f"출력 파일이 이미 있습니다: {output_path}")
    if not transcript_path.is_file():
        raise FileNotFoundError(f"전사 파일을 찾을 수 없습니다: {transcript_path}")
    contents = [PROMPT, f"강의 ID: {lecture_id}"]
    if source_context:
        contents.append(f"{source_context}. 근거에는 업로드 PDF의 파일 내 페이지 번호를 사용한다.")
    contents.extend(lecture_source_parts(
        transcript_path, frames_dir, source_type=source_type, materials_dir=materials_dir,
    ))

    profile = json.loads(generate_json(contents, LECTURE_PROFILE_SCHEMA, stage="프로필 생성"))
    profile["lecture_id"] = lecture_id
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(profile, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return profile


def main():
    parser = argparse.ArgumentParser(description="전사와 판서 프레임에서 강의 프로필을 만듭니다.")
    parser.add_argument("--transcript", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--lecture-id", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--source-type", choices=("강의 영상", "강의 음성", "수업 자료"))
    parser.add_argument("--materials-dir", help="함께 분석할 수업 자료 폴더")
    args = parser.parse_args()
    analyze_lecture(
        args.transcript, args.frames_dir, args.lecture_id, args.output,
        source_type=args.source_type, materials_dir=args.materials_dir,
    )
    print(f"강의 프로필 저장 완료: {args.output}")


if __name__ == "__main__":
    main()
