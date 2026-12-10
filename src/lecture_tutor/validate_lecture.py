"""Repair ambiguous or misstated mathematics in an extracted lecture profile."""
import argparse
import json
from pathlib import Path

from ..common.llm import generate_json
from .source_parts import lecture_source_parts
from .schemas import PROFILE_VALIDATION_SCHEMA


ROOT = Path(__file__).resolve().parents[2]
PROMPT = """너는 고등학교 수학 강의에서 추출한 강의 프로필을 수학적으로 검토하고 보완한다.
입력 프로필은 강의의 핵심 내용을 대체로 담았지만, 영상 프레임 판독과 STT 오류 때문에
정의·조건·기호가 불완전하거나 표현이 부정확할 수 있다. 이런 경우 오류 문장을 즉시 삭제하지 말고,
강의 맥락과 수학적 유도를 함께 사용해 의도된 관계와 빠진 조건을 복원한다.

[검토 원칙]
- 제공된 자료 형태에 맞춰 검토한다. 필기·강의안·개념교재 PDF가 있으면 문서 전체에서 근거를 확인한다. 누락된 음성이나 판서를 상상해서 보완하지 않는다.
- 긴 강의의 일부만 다시 요약하지 않는다. 입력 프로필이 전체 전사와 시간순 프레임에서 확인된 고유 개념·조건·예시를 유지하는지 함께 확인한다.
- 강의 영상의 전사와 판서 캡처가 함께 제공된 경우에만 시각을 대조한다.
- 수업 자료의 근거는 업로드 PDF의 파일 내 페이지와 본문에 인쇄된 쪽수를 구분한다.
- [수업 예제]와 [자료 예제]의 출처 구분을 유지한다.
- 강의에서 정리한 결론과 그 성립 조건이 프로필에 유지되는지 확인한다. 결론을 증명하기 위한 조작과 문제에 결론을 적용하는 절차를 구분한다.
- 자료에서 확인되는 풀이 선택 기준과 분기별 방법을 유지한다. 특정 분기의 보조 조작을 전체 풀이의 필수 단계로 확대하지 않는다.
- 자료에서 확인된 수업 용어와 그 의미를 유지한다.
- 각 relation을 독립적으로 검토한다. 결론만 맞다고 선언하지 말고, 적용 조건이 성립하는 이유를 수식이나 논리로 확인한다.
- 강의 전사·판서가 뒷받침하는 내용과 수학적으로 참인 내용을 별도로 판단한다.
- 수학적으로 참이지만 조건이 빠진 주장은 조건을 보완해 corrected_profile에 기록하고 status='repaired'로 표시한다.
- 말이 잘못 인식된 것으로 보이면 주변 전사와 프레임을 대조해 표기·용어를 복원한다.
- 설명이 짧거나 증명이 생략되어도 발언·판서·예제에서 관계나 풀이 전략이 확인되면 유지한다.
  수학적으로 보완한 성립 조건은 applicability_conditions에 반영하고, changes에 검토 과정에서 보완했다고 기록한다.
- 초안의 uncertainties를 자료와 대조해 재검토한다. 해결된 항목은 최종 uncertainties에서 제거한다.
  관계의 대상·수식·적용 범위를 확정할 근거가 부족하면 해당 관계와 미확인 부분을 구체적으로 적는다.
- 관계의 일부 적용 범위만 불명확하면, 수학적으로 확인된 범위를 applicability_conditions에 명시하고
  미확인 범위만 uncertainties에 남긴다. 예를 들어 x>0에서는 성립이 확인되고 x=0에서만 불명확하면,
  x>0에서 적용할 수 있도록 기록하고 x=0에서의 성립 여부만 미확인으로 남긴다.
  relation_reviews에는 status='uncertain'이 가리키는 범위를 명시한다.
- 원래 관계가 명백히 틀렸더라도, 인접 문맥에서 의도된 올바른 관계를 추론할 수 있으면 이를 수정하고 수정 내역을 기록한다. 임의의 새 공식을 만들어 대체하지 않는다.
- 관계의 의미를 복원할 수 없거나 확인된 적용 범위가 없으면 후보로 유지한다.
  status='uncertain'으로 표시하고 해설에 적용을 보류할 이유를 global_notes에 적는다.
- lecture_examples, core_concepts, applicability_conditions 등도 수학적으로 검토한다. 수정한 값은 changes에 구체적으로 기록한다.
- 근거가 없는 일반 수학 지식을 해당 강의에서 가르친 내용으로 추가하지 않는다.
- 출력의 corrected_profile은 입력 프로필의 구조를 유지하고 제공된 schema를 따른다. 모든 내용은 한국어로 작성한다.
- 하나의 객체에 서로 다른 적용 조건과 풀이 절차가 섞여 있으면, 자료에서 확인되는 조건별로 객체를 분리한다. 각 객체의 use_steps가 해당 적용 조건에서 수행할 절차만 담고 있는지 확인한다.

[해당 프로필에 3차함수 1:√3 관계가 있을 때]
이 관계를 '변곡점을 지나는 아무 직선에서 항상 성립'한다고 무조건 확정하지 않는다.
직선을 빼서 g(x)=f(x)-L(x)로 놓고 변곡점의 x좌표를 원점으로 옮겨 유도한다.
교점의 개수와 실수 접선 조건을 확인한다. 관계가 성립하는 경우에는 원래 함수의 극값이라고
뭉뚱그리지 말고, L과 평행한 접선의 접점과 대응하는 바깥쪽 교점을 구분한다.
적용 조건과 비교하는 x좌표 거리를 정확히 적고, 불필요하게 더 넓은 조건으로 일반화하지 않는다.
"""


def validate_lecture_profile(draft_path, transcript_path, frames_dir, output_path, report_path, *, source_context=None, source_type=None, materials_dir=None):
    draft_path = Path(draft_path)
    transcript_path = Path(transcript_path)
    frames_dir = Path(frames_dir)
    output_path = Path(output_path)
    report_path = Path(report_path)

    if not draft_path.is_file():
        raise FileNotFoundError(f"강의 프로필 초안을 찾을 수 없습니다: {draft_path}")
    if not transcript_path.is_file():
        raise FileNotFoundError(f"전사 파일을 찾을 수 없습니다: {transcript_path}")
    if output_path.exists() or report_path.exists():
        raise FileExistsError("검증 출력 파일이 이미 있습니다. 다른 경로를 지정해 주세요.")

    draft = json.loads(draft_path.read_text(encoding="utf-8"))
    contents = [PROMPT]
    if source_context:
        contents.append(f"{source_context}. 근거에는 업로드 PDF의 파일 내 페이지 번호를 사용한다.")
    contents.extend([
        "[추출된 강의 프로필 초안]\n" + json.dumps(draft, ensure_ascii=False, indent=2),
        *lecture_source_parts(
            transcript_path, frames_dir, source_type=source_type, materials_dir=materials_dir,
        ),
    ])

    result = json.loads(generate_json(contents, PROFILE_VALIDATION_SCHEMA))
    corrected = result["corrected_profile"]
    corrected["lecture_id"] = draft.get("lecture_id", corrected.get("lecture_id", ""))

    output_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(corrected, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    report_path.write_text(
        json.dumps({
            "lecture_id": corrected["lecture_id"],
            "relation_reviews": result["relation_reviews"],
            "global_notes": result["global_notes"],
        }, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return corrected, result


def main():
    parser = argparse.ArgumentParser(description="추출된 강의 프로필을 수학적으로 검토·보완합니다.")
    parser.add_argument("--draft", required=True, help="analyze_lecture가 생성한 원본 프로필")
    parser.add_argument("--transcript", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--output", required=True, help="보완된 최종 프로필 JSON")
    parser.add_argument("--report", required=True, help="관계별 검증·수정 기록 JSON")
    parser.add_argument("--source-type", choices=("강의 영상", "강의 음성", "수업 자료"))
    parser.add_argument("--materials-dir", help="함께 분석할 수업 자료 폴더")
    args = parser.parse_args()
    _corrected, result = validate_lecture_profile(
        args.draft, args.transcript, args.frames_dir, args.output, args.report,
        source_type=args.source_type, materials_dir=args.materials_dir,
    )
    print(f"보완 프로필 저장: {args.output}")
    print(f"검증 기록 저장: {args.report}")
    print(f"관계 검토 수: {len(result['relation_reviews'])}")


if __name__ == "__main__":
    main()
