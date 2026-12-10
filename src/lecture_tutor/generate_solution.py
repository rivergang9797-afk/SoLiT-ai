"""Generate a homework explanation grounded in a lecture profile."""
import argparse
import json
from pathlib import Path

from ..common.llm import generate_text, image_part


PROMPT = """너는 고등학교 수학 문제의 풀이를 설명하는 튜터다.
강의 프로필과 연결 탐색 결과는 참고 자료다. 학생이 올린 문제를 정확히 풀고, 강의 내용과
연결되는 부분이 있으면 해당 개념과 적용 조건을 풀이에 연결해 설명한다.

규칙:
- 먼저 문제의 조건과 구할 것을 정확히 읽고 풀이한다.
- 풀이의 각 핵심 단계에서 그 단계의 조건과 관계를 강의 프로필의 개념·풀이 전략과 대조한다. 풀이에 실제로 도움이 되는 개념은 해당 단계에 적용 조건과 역할을 설명하며 반영한다.
- 탐색 결과가 clear 또는 possible이어도 연결을 자동으로 적용하지 말고, 실제 문제 조건에 맞는지 확인한다. 용어나 주제만 비슷하다는 이유로 연결을 만들지 않는다.
- 강의 개념이 풀이의 핵심 판단, 식의 구성, 결과 도출에 실제로 쓰였는지 확인한다. 이미 구한 결과에 관련 개념을 덧붙이거나 검산에만 사용한 경우는 직접 적용으로 세지 않는다.
- 강의 개념이 풀이에서 주요한 역할을 하지 않거나, 적용하기 적절하지 않다고 판단하면, 해설의 첫머리에 다음 안내를 한 문장으로 표시한 뒤 문제 조건에 따라 풀이한다: "강의 내용 연결 안내: 이 문제는 강의에서 다룬 개념과의 연관성이 부족하여, 문제의 조건에 따라 풀이합니다."
- 강의 프로필이 불충분하거나 모호해 적용 가능성을 판단할 수 없다면, 부적합하다고 단정하지 말고 해설 첫머리에 다음 안내를 표시한 뒤 문제를 끝까지 푼다: "강의 내용 연결 안내: 현재 확인할 수 있는 강의 내용만으로는 이 문제에 직접 연결할 개념을 찾기 어렵습니다."
- 탐색 결과를 문제 풀이 여부를 결정하는 필터로 사용하지 않는다.
- 프로필에 없는 강사 말투나 판서 행동을 흉내 내지 않는다. 단, 강사가 사용하는 특유의 수학적 용어가 있다면 사용한다. teacher_profile도 사용하지 않는다.
- 인사말 없이 풀이를 시작한다. 계산과 논리를 검토하고, 최종 답을 명확히 표시한다. 한국어로 작성한다.
"""


def generate_solution(profile_path, discovery_path, problem_path, output_path):
    output_path = Path(output_path)
    if output_path.exists():
        raise FileExistsError(f"출력 파일이 이미 있습니다: {output_path}")
    profile = json.loads(Path(profile_path).read_text(encoding="utf-8"))
    discovery = json.loads(Path(discovery_path).read_text(encoding="utf-8"))
    contents = [
        PROMPT,
        "[강의 프로필]\n" + json.dumps(profile, ensure_ascii=False, indent=2),
        "[강의 개념 연결 탐색 결과]\n" + json.dumps(discovery, ensure_ascii=False, indent=2),
        "[학생의 숙제 문제 이미지]",
        image_part(problem_path),
    ]
    solution = generate_text(contents)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(solution + "\n", encoding="utf-8")
    return solution


def main():
    parser = argparse.ArgumentParser(description="강의 내용에 연결해 숙제 해설을 생성합니다.")
    parser.add_argument("--profile", required=True)
    parser.add_argument("--discovery", required=True)
    parser.add_argument("--problem", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    generate_solution(args.profile, args.discovery, args.problem, args.output)
    print(f"해설 저장 완료: {args.output}")


if __name__ == "__main__":
    main()
