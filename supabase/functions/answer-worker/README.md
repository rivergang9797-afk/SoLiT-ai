# SoLiT 질의응답 워커

## 기존 비동기 서비스의 GPT 단독 생성 전환

저장소 루트에서 .env의 OPENAI_API_KEY만 전용 Modal Secret으로 최초 한 번 등록한다. 기존 Secret은 덮어쓰지 않는다. 이미 등록한 경우 첫 줄을 생략한다.

```sh
.venv/bin/python scripts/setup_answer_openai.py
.venv/bin/modal deploy modal_answer.py
npx --yes supabase functions deploy answer-student-question --project-ref cugdugfisicesidexszp
```

Modal 배포 성공 후 접수 함수를 배포한다. 새 워커는 이전 작업에 남은 Gemini 설정을 무시한다. answer-worker, 웹, DB 변경은 없다. dispatch 주소가 바뀐 경우에만 MODAL_ANSWER_URL을 갱신한다.

모든 질의응답은 OpenAI Responses API에 공개용 강의 프로필, 질문과 첨부, 보충 요청의 현재 단계 및 질문을 보낸다. store=false를 사용한다. 강의 분석은 기존 Gemini 설정을 유지한다. 그래프 검사는 웹에서 수행하며 신고 건은 강사와 관리자 화면에서 확인한다. 자동 교정은 [별도 실험](../../../experiments/answer_review/README.md)에만 남긴다.

배포 후 강사 미리보기와 보충 설명에서 작업당 OpenAI gpt-6.2-sol completed 로그가 한 번 기록되는지 확인한다. PDF는 input_file, JPEG·PNG·WebP는 input_image로 전송한다.

## 풀이 근거 설명

일반 해설에서는 조건 해석과 풀이 도중 경우를 나눌 필요가 있는지 확인합니다. 필요한 경우 분류 기준과 다른 경우를 배제한 근거를 밝히고, 한 번에 풀 수 있다면 불필요한 나열을 피합니다. 단계별 보충 설명에서는 기존 해설에 빠진 근거나 논리 연결을 먼저 보완합니다. 두 요청 모두 공통 그래프 규칙을 함께 전달합니다.

## 그래프 활용 기준

[해설 프롬프트](../answer-student-question/index.ts)는 풀이 방향을 찾을 때뿐 아니라 학생에게 판단 근거를 설명하거나 여러 경우를 비교할 때도 그래프를 고려합니다. 강의의 대수적 풀이 전략은 유지합니다. 그래프가 필요한 단계에서 관찰할 대상과 의미를 설명하고, 풀이 근거가 이미 충분히 전달되어 그림이 반복에 그치면 생략합니다. 이 기준만 변경하면 answer-student-question 함수만 배포합니다.

단계별 관찰 목적에 맞게 그래프 표시를 추가하거나 덜어낼 수 있습니다. 복기에서는 빠진 관계를 보완하고, 보충 설명에서는 현재 단계의 이해를 돕습니다. 비교용 그래프도 최대 3개 제한에 포함되며 웹에서는 각각 별도 그림으로 렌더링됩니다.

## 즉시 제공 및 선택적 사후 검수

기존 비동기 배포에서 [사후 검수 SQL](../../migrations/20261223000100_teacher_review.sql)을 한 번 적용합니다. 이전 미배포 사전 승인 SQL을 실행하지 않은 환경 기준입니다. 신규 설치는 작업 큐 SQL 다음에 적용합니다. 보충 질문을 받지 않는 시간에 SQL, answer-student-question 함수, 웹을 차례로 배포합니다. Modal과 answer-worker는 그대로 사용합니다.

- 강의와 연결된 기존 첫 답변도 미검수로 등록합니다. 새 작업의 첫 답변과 보충 설명은 학생 본인에게 즉시 공개합니다. 생성 지시문에 자체 검산을 포함하며 별도 검증 호출은 없습니다.
- solit_my_answers와 solit_report는 질문 소유자, solit_reviews와 solit_review_answer는 강의 소유자에게만 해당 데이터를 허용합니다. 신고는 답변 버전별로 한 건입니다. 담당 강사가 검수하거나 수정하면 처리 완료됩니다. 원문 수정으로 비활성화된 보충 설명의 신고도 닫힙니다.
- solit_admin_reports는 profiles.is_admin을 확인하며 신고된 답변의 당시 본문과 사유, 강의 제목, 처리 시각을 제공합니다. 학생 식별자와 첨부 경로는 반환하지 않습니다. 신고와 검수 데이터는 질문 삭제 시 함께 삭제합니다.
- [화면과 그래프 편집](../../../website/STUDENT_ANSWER_SETUP.md)을 참고해 학생, 담당 강사, 다른 강사, 관리자 계정으로 신고 접수, 수정 반영, 접근 제한을 확인합니다.

## 판독 실패와 학생 질문 한도

사후 검수 SQL에 이어 [판독 실패 SQL](../../migrations/20261223000200_unreadable_questions.sql)을 먼저 적용하고 웹과 answer-student-question을 배포합니다. 기존 학생 질문 한도 트리거가 설치되어 있어야 합니다. 학생이 보낸 unreadable 값은 등록 시 무조건 false로 초기화합니다. 최초 답변이 processing에서 answered로 바뀔 때 답변이 `[문제 판독 불가]`로 시작하면 한도에서 제외합니다. 모델이 표시를 누락하면 자동 복원되지 않습니다. 보충 설명과 강사 미리보기에는 이 환급 규칙이 적용되지 않습니다. 재질문은 새 작업이며 모델 호출 비용은 발생합니다.

## 실행 흐름

학생의 첫 질문과 단계별 보충 설명, 강사의 미리보기와 보충 설명을 처리합니다. 강의 분석용 `solit-lecture` 앱과 1분 주기 배정 로직은 그대로 유지합니다.

1. [질문 접수 함수](../answer-student-question/index.ts)가 사용자와 수강 권한, 강의 상태, 첨부 경로를 확인합니다. 생성 지시문, 공개용 프로필, 원문 질문 및 첨부 경로을 작업에 넣습니다.
2. [DB 마이그레이션](../../migrations/20261222000100_answer_jobs.sql)의 트리거가 접수와 학생 상태 변경 또는 강사 미리보기 한도 차감을 같은 트랜잭션에서 처리합니다. 학생 질문 한도는 기존 질문 등록 시점에 적용됩니다.
3. 접수 함수가 Modal Proxy Token으로 보호된 `dispatch`에 작업 UUID만 POST합니다. `answer.spawn()`이 실행을 예약합니다. 브라우저에는 HTTP 202와 `jobId`가 돌아옵니다. 콜드 스타트와 실행 대기 시간은 발생할 수 있습니다.
4. [Modal 워커](../../../modal_answer.py)가 [워커 전용 함수](index.ts)를 통해 한 번만 작업을 가져갑니다. 첨부 파일은 120초 서명 URL로 다운로드하며 10MiB까지 허용합니다. 모델은 gpt-6.2-sol입니다. 첫 답변과 보충 설명 모두 `max_output_tokens`를 32,768로 설정합니다. 긴 추론 뒤 해설이 잘리는 위험을 줄이기 위한 상한이며, 추론 강도는 medium입니다. 학생에게 보이는 해설 분량은 접수 함수의 프롬프트에서 질문 범위, 난이도, 강의 설명의 상세도에 맞춰 조절합니다.
5. 정상 종료한 비어 있지 않은 답변만 저장합니다. 학생 첫 답변은 student_questions에 바로 기록합니다. 단계별 보충 설명은 별도로 보관합니다.
6. 웹은 로그인한 소유자만 접근 가능한 solit_answer_result RPC를 3초 간격으로 조회합니다. 최대 23분간 대기합니다. 학생 첫 질문은 다시 접속한 뒤 최근 질문(페이지당 10건)에서 조회하거나 실패 시 재요청할 수 있습니다.

## 설정과 배포 순서

기존 학생 질문 및 무료 한도 마이그레이션까지 적용된 프로젝트에서 진행합니다. 아래 명령은 저장소 루트 기준입니다. 운영 전 별도 테스트 환경을 권장합니다.

1. Supabase SQL Editor에서 `supabase/migrations/20261222000100_answer_jobs.sql`을 한 번 실행합니다.
2. `openssl rand -hex 32 | tr -d '\n' | pbcopy`로 별도 워커 토큰을 한 번 생성합니다. Supabase Edge Function Secrets와 Modal의 `solit-answer-broker`에 동일한 이름 `SOLIT_ANSWER_WORKER_TOKEN`으로 등록합니다. 헬스체크나 강의 분석 키와 공유하지 않습니다.
3. Modal에서 다음 두 Secret을 생성합니다. Supabase 서비스 역할 키는 Modal에 넣지 않습니다.

| Modal Secret | 포함할 변수 |
|---|---|
| solit-answer-broker | SUPABASE_URL, SOLIT_ANSWER_WORKER_TOKEN |
| solit-answer-gpt | OPENAI_API_KEY |

4. 워커 전용 함수와 Modal 앱을 배포합니다. 저장소의 supabase/config.toml에서 answer-worker는 플랫폼 JWT 대신 자체 토큰을 검증합니다.

```sh
npx --yes supabase functions deploy answer-worker --project-ref cugdugfisicesidexszp
.venv/bin/modal deploy modal_answer.py
```

5. Modal의 [Proxy Token](https://modal.com/docs/guide/webhook-proxy-auth)을 생성하고 Supabase Edge Function Secrets에 아래 값을 등록합니다. Modal CLI 로그인용 키와 구분합니다.

| 변수 | 값 |
|---|---|
| MODAL_ANSWER_URL | 배포 결과의 dispatch HTTPS 주소(.modal.run) |
| MODAL_ANSWER_KEY | Proxy Token ID |
| MODAL_ANSWER_SECRET | Proxy Token Secret |

6. 웹 변경분을 먼저 배포합니다. 기존 동기 응답도 지원합니다. 그 다음 접수 함수를 배포합니다.

```sh
npx --yes supabase functions deploy answer-student-question --project-ref cugdugfisicesidexszp
```

7. 학생 텍스트 질문, 첨부 질문, 강사 미리보기, 각 단계 보충 설명을 점검합니다. 정상 요청이 1분 정각을 기다리지 않고 dispatch로 전달되는지 확인합니다. 학생 질문은 처리 중 탭을 닫은 뒤 재접속해 결과를 확인합니다. 다른 계정으로 같은 작업 ID를 조회하면 결과는 null이어야 합니다.

## 복구와 보관

- 접수 요청이 Modal 응답을 기다리는 시간은 최대 10초입니다. 응답이 유실되어도 이미 수락한 작업은 유지합니다. 매분 recover가 30초 이상 대기한 작업을 최대 20건 다시 전송합니다. 중복 실행 요청은 DB의 queued → running 조건부 갱신으로 걸러냅니다.
- OpenAI HTTP 읽기 타임아웃은 480초, Modal 작업 한도는 600초입니다. 저장 실패 시 같은 결과를 최대 두 번 더 전송합니다. 모델 실패나 incomplete 또는 응답 거절 시 부분 답변은 공개하지 않고 실패 처리합니다. 자동으로 유료 추론을 반복하지 않습니다.
- 대기 10분 또는 실행 11분을 초과한 작업은 다음 복구 시 실패 처리합니다. Modal 앱 전체가 중단되면 복구도 멈추므로 앱을 복원하고 recover 실행 기록을 확인합니다. 대기만 쌓이면 Proxy Token, dispatch URL, 워커 토큰, answer-worker 로그 순으로 확인합니다.
- 종료 시 프롬프트와 프로필이 담긴 payload를 비웁니다. 강사 임시 파일은 종료 후 삭제하고 실패하면 복구 시 다시 삭제합니다. 작업 큐 기록은 종료 24시간 후 정리합니다. 학생 원본 질문과 해설의 기존 보관 정책은 유지합니다.
- 롤백하려면 접수 함수를 이전 버전으로 먼저 복원하고 기존 대기·실행 작업이 모두 종료된 후 워커를 중지합니다. 기존 Supabase GEMINI_API_KEY는 유지합니다.

```sql
select kind,status,count(*),min(created_at) as oldest
from public.solit_answer_jobs group by kind,status;
```

## 로컬 검증

Python 환경에 modal 1.7.1과 httpx가 필요합니다. 실제 API를 호출하지 않습니다.

```sh
.venv/bin/python -m unittest tests.test_modal_answer
node --test tests/test_answer_ui.cjs tests/test_public_boundaries.cjs
tmpdir=$(mktemp -d)
npm install --prefix "$tmpdir" --ignore-scripts @electric-sql/pglite@0.6.4
cp tests/answer_jobs_sql.mjs tests/teacher_review_sql.mjs "$tmpdir/"
node "$tmpdir/teacher_review_sql.mjs"
node "$tmpdir/answer_jobs_sql.mjs"
```
