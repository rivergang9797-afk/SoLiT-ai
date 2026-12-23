# Student answer flow setup

The app records successful account sign-ups and email confirmations in the
existing `scroll_events` analytics sheet as `signup_submitted` and
`signup_confirmed`. Events include account role and confirmation status, not the
email address. The landing page's separate launch-notification form records
`lead_signup`; people who opt in to lecture analysis updates also generate
`lecture_analysis_interest`. Those events record the selected role and video
availability, without an email address.

## 답변 생성 및 배포

[질의응답 워커 운영 가이드](../supabase/functions/answer-worker/README.md)에 DB, Modal, Supabase 설정 및 배포 순서를 정리했습니다.

학생 질문, 강사 미리보기, 단계별 보충 설명은 같은 비동기 경로를 사용합니다.
웹은 접수 ID로 3초마다 결과를 확인합니다. 학생은 페이지를 닫아도 질문하기 화면의 최근 질문에서 답변을 다시 볼 수 있습니다.
첫 답변과 단계별 보충 설명은 생성 즉시 제공됩니다. 검수 상태는 각 해설에 따로 표시합니다. 학생이 오류 신고를 누르고 사유를 입력하면 담당 강사와 관리자가 같은 신고를 봅니다. 동일 답변 버전에는 한 번만 접수합니다. 수정 후에는 최근 질문에서 해설을 다시 열어 주세요.

강사는 학생 답변 검수에서 신고를 먼저 확인하고, 수정 없이 검수하거나 수정본을 미리 본 뒤 반영합니다. 저장 전 수정 내용은 브라우저에만 있습니다. 첫 해설을 바꾸면 이전 단계에 연결된 보충 설명을 숨깁니다. 변경된 단계에서 다시 요청할 수 있습니다.

관리자 강사 계정의 관리자 · 오류 신고 패널은 미처리 신고부터 100건까지 표시합니다. 신고 사유와 신고 시점의 해설을 보관하며 관리자 권한만으로 다른 강사 해설을 수정할 수 없습니다. 대시보드에서 새로고침할 수 있습니다. 이메일·푸시 알림은 보내지 않습니다.

## 판독이 어려운 질문

학생의 첫 질문에 필수 정보가 부족하면 모델은 첫 줄에 `[문제 판독 불가]`를 쓰고 재촬영 또는 보완할 부분을 안내합니다. DB가 이 표시를 확인하면 원래 질문은 기록에 남기고 무료 한도에서 제외합니다. 정상 처리된 새 질문만 한 회로 계산합니다. 재질문 버튼은 작성 중인 내용이 없을 때 기존 강의와 텍스트를 복원합니다. 파일은 다시 선택해야 합니다. 강사 미리보기 한도는 기존과 같습니다.

## 그래프 편집

도함수와 이계도함수는 원래 기호를 유지해 f′(x), f″(x), P′(x)처럼 씁니다. 역함수는 f⁻¹(x), 합성함수는 순서에 따라 (f∘g)(x) 또는 (g∘f)(x)로 표시합니다. 범례는 f^-1(x)와 f^{-1}(x)도 f⁻¹(x)로 변환합니다. 곡선은 labels와 별도로 curves에 입력한 식을 그립니다. 이름만으로 미분하거나 역함수를 계산하지 않습니다.

풀이에 필요한 판단 직전에 그림을 놓고, 그 판단을 식으로 연결합니다. 아직 구하지 않은 값은 앞선 단계에 표시하지 않습니다.

### 교점 개형

다음 예시는 g(x)−g(−2)의 근을 왼쪽부터 −2(중근), a(단순근)로 두고 오른쪽 부호가 양수인 경우입니다. 이 순서와 중복도를 가정하거나 확인한 경우에만 사용합니다.

```text
@graph {"mode":"roots","lhs":"g(x)","baseline":"g(-2)","sign":1,"roots":[["-2",2],["a",1]]}
```

두 식의 차이를 기준으로 실근의 순서와 접촉만 보여 줍니다. 모든 실근과 중복도(합계 최대 4)를 입력합니다. sign은 맨 오른쪽 구간의 부호입니다. 이 개형에서 실제 거리나 기울기, 극값을 읽을 수 없습니다.

### 좌표 그래프

계산용 curves와 범례의 우변 formulas를 분리합니다. 아래처럼 수식을 JSON의 한 줄에 쓰고 역슬래시는 두 번 씁니다.

```text
@graph {"x":[-5,6],"y":[-5,15],"curves":[["poly",0.3333333333333333,-0.3333333333333333,-5.333333333333333,5.333333333333333],["poly",12]],"labels":["g(x)",null],"formulas":["\\frac{1}{3}(x-1)(x-4)(x+4)","12"],"points":[[-2,12],[5,12]]}
```

범례는 MathJax로 표시합니다. 허용된 산술식, 분수, 근호, sin·cos·ln·exp 등을 좌표 범위 안의 33개 표본에서 수치 비교합니다. 이 검사는 수학적 동치 증명이 아닙니다. 불일치하거나 지원하지 않는 표현이면 계수에서 수식을 만듭니다. 기존 그래프도 단순 분수(분모 100 이하)를 복원하고 반올림한 경우 근사 기호를 붙입니다. 눈금은 1·2·5에 10의 거듭제곱을 곱한 간격으로 표시합니다.

기존 형식도 지원합니다.

```text
@graph {"x":[-2,2],"y":[-4,4],"curves":[["poly",1,0,-3,0],["poly",0]],"labels":["P(x)",null],"points":[[-1,2],[1,-2]]}
```

선택 항목 labels에는 문제의 함수명을 곡선 순서대로 입력합니다. 이름 없는 곡선은 null로 두며 이때 범례는 y = 식으로 표시합니다. 이름이 모두 없으면 labels를 생략합니다. 일반 텍스트만 지원하며 개수가 맞지 않으면 기존 방식으로 표시합니다.

x와 y는 표시 범위입니다. poly는 최고차항부터 상수항까지 계수를 나열하며 최대 4차입니다. 다른 곡선은 [종류,a,b,h,k]로 a·F(b·(x−h))+k를 표시합니다. abs, sqrt, inv(역수), exp, ln, sin, cos를 지원합니다. 한 그림에 곡선 3개와 점 8개, 한 해설에 그림 3개까지 사용합니다. SVG는 브라우저에서 계산합니다. 표본을 연결한 그림이므로 극점·교점·점근선 부근과 표시 좌표를 검수할 때 직접 확인하세요. 잘못된 형식은 해당 줄을 수정하거나 제거해야 검수 완료할 수 있습니다.

문제나 학생이 풀이 방법을 명시하면 그 범위 안에서 수학적으로 타당한 강의 전략을 우선합니다. 별도 지정이 없으면 적용 가능한 강의 전략을 일반 풀이보다 우선합니다. 검증 예시로 삼차함수 비율 강의에서 x³−3x의 극값을 구할 때 세 근과 변곡점의 위치에서 1 대 √3 관계를 사용했는지 확인합니다. 일반적인 세 근에 이를 무조건 적용하면 안 됩니다.

기존 비동기 설치에서 업데이트할 때는 워커 운영 가이드의 검수 전환 순서를 따릅니다. 구버전 브라우저에서는 새 응답을 처리하지 못하므로 새로고침이 필요합니다.
브라우저에는 Modal 인증 정보와 Gemini 키를 넣지 않습니다.

## Analytics

The analytics events appear in the existing `scroll_events` sheet. Check that
an account sign-up creates `signup_submitted`, then follow the confirmation
link and check for `signup_confirmed`. A successful launch-notification form
submission creates `lead_signup`; the optional analysis-interest checkbox also
creates `lecture_analysis_interest`. These analytics events do not include an
email address.
