# 해설 검증 재생 실험

서비스에서 분리한 검증 정책은 review.ts에 보관한다. run.py는 기존 009번 실험의 저장된 해설을 사용하며 답변 생성이나 DB 저장은 수행하지 않는다. 저장소 루트에서 실행한다.

- work/flash009/input.json에 기존 9건의 answer, kind를 최신순으로 넣는다. 실험 원문은 Git에서 제외한다. 인덱스 3은 인덱스 4의 세 번째 단계에 대한 기본 보충 요청으로 재구성한다.
- `.venv/bin/python experiments/answer_review/run.py --gpt 5 7`은 지정한 두 건을 GPT로 검증한다. --pro는 Gemini Pro, 옵션 생략은 Flash다. 이미 저장된 결과는 건너뛴다. 새 결과에는 API 요금이 발생한다.
- `.venv/bin/python -m unittest experiments.answer_review.test_replay`는 유료 요청 없이 검증 처리를 확인한다.

학생 신고는 자동 재생하지 않는다. 기존 관리자 및 강사 화면에서 검토한다.
