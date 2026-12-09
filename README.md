# SoLiT · Solve Like my Teacher

SoLiT은 **강의에서 배운 풀이를 새로운 문제에 적용할 수 있도록 돕는 수학 튜터**입니다. 강사가 올린 영상에서 개념과 풀이 전략, 적용 조건을 정리합니다. 수강생이 문제 사진이나 PDF를 올리면 해당 강의의 내용을 바탕으로 단계별 해설을 생성합니다.

[강사로 가입해 내 영상 테스트하기](https://solve-like-my-teacher.netlify.app/app.html?intent=teacher-signup#teacher-login) · [로그인 없이 예시 보기](https://solve-like-my-teacher.netlify.app/app.html#demo) · [서비스 홈](https://solve-like-my-teacher.netlify.app/)

## SW·AI비즈니스응용설계 과제 평가 안내

과제 평가를 위해 서비스를 시연하실 때는 별도로 제출한 [README_TA.md](https://chatgpt.com/library?file_id=libfile_d850c0820b7481918c71dd15044590b8&account_id=personal)를 참고해 주세요. 시연 계정과 **삼차함수의 비율관계** 강의 영상 업로드부터 예시 문항 해설 생성까지의 절차를 담았습니다. 링크에 접근할 수 없는 경우 과제 제출물에 첨부된 같은 이름의 파일을 열어 주세요.

## 내 강의 영상으로 해설 생성하기

1. **강사로 가입**하고 가입 이메일을 인증한 뒤 로그인합니다.
2. 강사 화면에서 강의 폴더를 만들고, 강의 영상과 제목을 입력한 뒤 **영상 업로드**를 누릅니다. 풀이 전략이 잘 드러나는 짧은 영상으로 시작하면 결과를 비교하기 쉽습니다.
3. 강의 분석이 완료되면 **내 강의로 해설 테스트**에서 해당 강의를 선택합니다. 영상에서 설명한 풀이법을 적용할 수 있는 새 문제를 사진이나 PDF로 첨부하고 **답변 확인하기**를 누릅니다.
4. 생성된 해설에서 강의의 개념이나 풀이 전략이 어느 단계에 쓰였는지 확인합니다.

강사 계정만으로 테스트할 수 있으며, 배포 사이트에서는 별도의 API 키 입력이 필요 없습니다.

## 로그인 없이 예시 보기

1. [공개 체험](https://solve-like-my-teacher.netlify.app/app.html#demo)을 열고 **학생 화면 보기**를 누릅니다.
2. **삼차함수의 비율관계** 강의를 선택한 뒤 예시 문항을 첨부해 전송합니다.
3. 단계별 SoLiT 해설을 끝까지 확인한 뒤 **일반 AI 답변과 비교하기**를 누릅니다. 강의에서 다룬 개념이 풀이에 어떻게 쓰였는지 비교할 수 있습니다.

공개 체험에서는 준비된 예시 답변을 보여줍니다. 강사 화면에서 문제를 제출하면 해당 강의 프로필을 사용해 Gemini가 새 해설을 생성합니다.

## 이용 방법

| 화면 | 할 수 있는 일 |
| --- | --- |
| 공개 체험 | 삼차함수 비율 관계 관련 예시 두 문항의 SoLiT 풀이와 일반 AI 풀이를 비교합니다. 미리 준비된 답변이 단계별로 표시됩니다. |
| 강사 | 강의 영상을 올려 분석하고, 분석이 끝난 본인 강의에 문제를 올려 해설을 테스트합니다. 수강생 이메일을 등록하고 접근할 강의 폴더를 지정할 수 있습니다. |
| 수강생 | 강사가 등록한 이메일로 가입하고 인증한 뒤, 이용 권한이 있는 강의에서 문제를 질문하고 해설을 확인합니다. |

무료 체험 기준으로 강사는 강의 3개와 수강생 1명을 등록할 수 있습니다. 강사 테스트는 강의당 3회, 수강생 질문은 수강생별·강의당 3회입니다. 사이트의 요금 안내는 이용 의향을 확인하는 데 사용됩니다.

## 동작 방식

```mermaid
flowchart TD
    Video[강의 영상] --> Drive[Google Drive]
    Drive --> Worker[Python 분석 워커]
    Worker --> Profile["강의 프로필 · Supabase"]
    Question[문제 사진 또는 PDF] --> Storage[Supabase Storage]
    Storage --> Function[해설 생성 Edge Function]
    Profile --> Function
    Function --> Gemini[Gemini]
    Gemini --> Answer[단계별 해설]
```

1. **강의 분석** — Supabase에 등록된 분석 작업을 VESSL 또는 Mac 워커가 가져옵니다. 워커는 faster-whisper로 음성을 전사하고 FFmpeg로 판서 프레임을 추출합니다. Gemini가 전사문과 프레임에서 강의 프로필을 만들고, 별도 검토 단계에서 개념의 표현과 적용 조건을 점검합니다.
2. **해설 생성** — `answer-student-question` 함수가 강의 접근 권한을 확인하고, 강의 프로필과 첨부 파일, 생성 규칙을 Gemini에 전달합니다. 강의 개념이 식을 세우거나 결과를 구하는 데 쓰이면 해당 단계에서 설명하도록 지시합니다. 직접 적용할 만한 개념이 없을 때는 해설 첫머리에 안내하도록 지시합니다.
3. **운영 구성** — Netlify가 웹사이트를 제공하고, Supabase가 인증·권한·데이터와 Edge Functions를 담당합니다. 원본 강의 영상은 운영자 Google Drive에 저장합니다. 방문 및 체험 이벤트는 Google Apps Script를 통해 Google Sheets에 기록합니다.

현재 웹 서비스는 한 편의 강의에서 뽑은 **강의 프로필(`lecture_profile`)**을 사용합니다. 여러 문제풀이 영상에서 강사의 풀이·설명 방식을 추출하는 `teacher_profile`은 별도 연구 파이프라인입니다.

## 코드 구조

| 경로 | 역할 |
| --- | --- |
| [`website/`](website/) | 랜딩 페이지, 공개 체험, 강사·수강생 화면 |
| [`supabase/migrations/`](supabase/migrations/) | 데이터베이스 스키마, 접근 정책, 무료 이용 한도 |
| [`supabase/functions/`](supabase/functions/) | Drive 연동, 분석 작업 중계, 실시간 해설 생성 |
| [`src/lecture_worker/`](src/lecture_worker/) | VESSL 및 Mac의 강의 분석 워커 |
| [`src/lecture_tutor/`](src/lecture_tutor/) | 강의 프로필 생성·검토, 로컬 문항 연결 탐색과 해설 생성 |
| [`src/teacher_profile/`](src/teacher_profile/) | 여러 문제풀이 영상에서 강사 풀이·설명 정책을 추출하는 연구 코드 |

[기존 개발 기록](README.txt)에는 강사 풀이 정책의 버전 이력과 실험 명령을 보관합니다.

## 재실행 및 배포

- [로컬 실행 및 배포 가이드](docs/LOCAL_EXPERIMENTS.txt)
- [강의 분석과 문항별 해설 생성 명령](src/lecture_tutor/README.md)
