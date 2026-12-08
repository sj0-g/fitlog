# 핏로그 (Fitlog)

위고비·마운자로 등 GLP-1 비만치료제 사용자를 위한 식사 기록 웹앱입니다.
식사 사진 한 장으로 단백질을 계산하고, 오늘 남은 양과 투여 경과일·증상에 맞는 다음 끼니를 추천합니다.

| 구분 | 주소 |
| --- | --- |
| 서비스 (코어 화면) | https://fitlog-glp.netlify.app/app.html |
| 시연 모드 (백엔드 없이 예시 결과) | https://fitlog-glp.netlify.app/app.html?mock=1 |
| 소개 페이지 (중간발표 랜딩) | https://fitlog-glp.netlify.app |
| DB (Google Sheets, 공개 보기) | https://docs.google.com/spreadsheets/d/1YjCLmnRgs16C_qox25-zEn2T3OvqeFzBq4FprLyjTNg/edit?usp=sharing |
| 소스 코드 | https://github.com/sj0-g/fitlog |

> 핏로그는 진단, 처방, 용량 조언을 하지 않습니다. 사진은 AI API(기본 Anthropic Claude, 키가 없으면 Google Gemini)로 보내 분석만 하고 핏로그에는 저장하지 않습니다. 공개 시트에는 이름 없이 무작위 쿠키 id로 기록하고, 이메일은 가려서(`he****@naver.com`) 남깁니다.

---

## 1. 문제와 코어 기능

**문제.** GLP-1 치료제 사용자는 식욕이 줄어 단백질이 부족해지기 쉽고, 메스꺼움·변비 같은 소화기 증상을 겪습니다. 치료 초기 사용자는 주사 뒤 무엇을 얼마나 먹어야 하는지, 지금 증상이 흔한 것인지 스스로 판단하기 어렵습니다. 기존 다이어트 앱은 칼로리 상한을 관리하지만, 약물 사용자에게 필요한 것은 단백질 하한을 채우는 관리입니다.

**코어 기능.** 식사 사진 → 음식·담긴 양·먹은 비율 인식 → 식약처 영양성분 데이터로 단백질 계산 → 남은 단백질과 증상·투여 경과일에 맞는 다음 끼니 3가지 추천.

중간발표 MVT에서 방문자 29명 중 1명(3.4%)만 이메일을 남겼고, 방문 즉시 얻는 가치 없이 신청만 요구한 점을 원인으로 보았습니다. 그래서 가입 없이 사진 한 장으로 바로 결과를 주는 기능을 코어로 골랐습니다.

| 단계 | 하는 일 | 어디서 |
| --- | --- | --- |
| 1 | 체중·마지막 투여일·약·용량 입력 → 하루 단백질 목표(체중 1kg당 1.2g, 수정 가능) | 화면 |
| 2 | 사진을 1024px JPEG로 줄여 전송 | 화면 (Canvas) |
| 3 | Claude(또는 Gemini)가 음식 이름(정해진 100개 목록 중 하나), 담긴 양(g), 먹은 비율만 JSON으로 반환 | Apps Script → Claude API |
| 4 | 단백질 = 100g당 단백질(식약처 데이터) × 담긴 양 × 먹은 비율. AI는 영양값을 만들지 않음 | Apps Script, 화면 |
| 5 | 틀린 음식·양은 사용자가 고침 (Fuse.js 유사도 검색) | 화면 |
| 6 | 증상 선택 → 규칙으로 후보를 거르고 3가지 추천, 위험 증상이면 추천 대신 상담 안내 | 화면 (`rules.js`) |
| 7 | 방문·분석·기록·추천·이메일을 시트에 기록 → XyZ 가설 검정 | Apps Script → Sheets |

## 2. 구성

```mermaid
flowchart LR
  U["휴대폰 브라우저"] -->|"app.html, foods.json"| N["Netlify 정적 호스팅 (site/)"]
  U -->|"POST analyze: 축소한 사진"| A["Google Apps Script 웹 앱 (backend/Code.gs)"]
  A -->|"이미지 + JSON Schema"| G["Claude API (claude-opus-5-5)<br>키가 없으면 Gemini API"]
  G -->|"음식 이름·양·먹은 비율"| A
  A -->|"Foods.gs 값으로 계산한 단백질"| U
  U -->|"POST insert: 기록"| A
  A --> S[("Google Sheets: users · meals · symptoms · events · tab_final")]
  D["식약처 식품영양성분 표준데이터"] -.->|"tools/build_foods.py"| F["site/data/foods.json · backend/Foods.gs"]
```

![핏로그 시스템 구성: 브라우저·Apps Script·외부 API 세 층과 배포 전 데이터 준비](docs/architecture.png)

사진 한 장이 단백질 숫자가 되기까지 14단계입니다. AI가 맡는 것은 6~7단계(음식 이름·양·먹은 비율 고르기)뿐이고, 단백질은 8단계에서 서버가 식약처 값으로 계산합니다.

![식사 사진 분석 순서도](docs/sequence.png)

- **프론트:** HTML·CSS·JavaScript(빌드 없음), Netlify 배포. Fuse.js 7.0.0(음식 검색), Chart.js 4.4.1(최근 7일 그래프)
- **백엔드:** Google Apps Script 웹 앱. `doGet`은 수업 코드 방식(ping·read, insert는 소개 페이지 탭 2개만, update·delete는 막음), `doPost`는 사진 분석·추천 문장·기록·후기
- **AI:** Claude API(Messages, `claude-opus-5-5`) 이미지 입력 + 구조화 출력(`output_config.format` JSON Schema, 음식 이름은 enum), effort `low`로 응답 시간을 줄이고, 안전 분류기가 거절하면 서버가 다른 모델로 다시 돌리는 `fallbacks: "default"` 사용. `ANTHROPIC_API_KEY`가 없고 `GEMINI_API_KEY`만 있으면 같은 스키마로 Gemini API(`responseSchema`)를 씀. 키는 Apps Script 스크립트 속성에만 저장
- **데이터:** 식약처 「전국통합식품영양성분정보」 표준데이터(공공데이터포털)에서 음식 100개를 추림
- **DB:** Google Sheets

## 3. 폴더

```
site/                      Netlify에 올리는 폴더
  index.html               소개 페이지 (중간발표 랜딩, '시작하기' → app.html)
  app.html                 코어 화면
  css/app.css
  js/config.js             Apps Script 웹 앱 주소 (여기만 바꾸면 됨)
  js/rules.js              추천 규칙 (증상·위험 증상·투여 경과일)
  js/app.js                화면 동작
  data/foods.json          음식 100개 영양값 (build_foods.py가 생성)
backend/
  Code.gs                  Apps Script 본체
  Foods.gs                 음식 목록 (build_foods.py가 생성)
data/foods.csv             음식 목록 원본 표 (출처 코드 포함)
analysis/
  final_test.py            기말 XyZ 검정 (퍼널, Exact Binomial, 중간 대비 A/B)
  xyz_test.py              중간발표 XyZ 검정
tools/
  fetch_mfds.py            공공데이터포털에서 식약처 데이터 받기
  build_foods.py           음식 100개 고르기 → foods.csv / foods.json / Foods.gs
  test_backend.js          Code.gs 점검 (Apps Script 없이 Node로, Claude·Gemini는 가짜 응답)
  test_rules.js            추천 규칙 점검
docs/                      설계 그림 (구성도·순서도·데이터 모델·실패 처리·커밋 기록)
netlify.toml               publish = "site"
```

## 4. 설치 없이 실행하기

1. 휴대폰이나 PC에서 https://fitlog-glp.netlify.app/app.html 을 엽니다.
2. 체중과 마지막 투여일을 넣고 **시작하기**를 누릅니다.
3. **식사 사진 올리기**로 사진을 고르면 음식과 단백질이 나옵니다. 틀린 음식은 이름을 눌러 바꾸고, 양(g)과 먹은 비율을 고친 뒤 **기록하기**를 누릅니다.
4. **다음 끼니 추천 받기** → 몸 상태를 고르면 남은 단백질을 채울 음식 3가지가 나옵니다. "심한 복통이 계속돼요" 같은 위험 증상을 고르면 추천 대신 상담 안내가 나옵니다.

AI 키 없이 화면만 보려면 주소 끝에 `?mock=1`을 붙입니다. 사진 대신 예시 결과가 나오고, 시트에는 아무것도 기록하지 않습니다.

추천 결과 화면 아래에서 **한 줄 후기**를 남길 수 있습니다. 후기는 시트 `reviews` 탭에 들어가고, 팀이 `show` 열을 승인한 것만 시작 화면의 「써 본 사람들의 한 줄」에 나옵니다(8장). 승인된 후기가 없으면 그 칸은 보이지 않습니다.

처음 온 방문자는 무작위로 A·B 그룹에 나뉩니다(10장 참고). B그룹은 **예시 체험**을 봅니다.
- 시작 화면(정보 입력 전)과 기록이 없는 홈 화면에 예시 사진 3장이 보입니다.
- 누르면 실제 분석과 같은 순서로 결과가 나옵니다: 사진을 훑는 빛 → 단계 표시 → 음식이 하나씩 → 단백질 숫자가 올라감 → 합계.
- 결과 아래에 "다음 끼니 추천 · 예시" 카드가 붙어 두 번째 코어 기능(남은 단백질과 메스꺼운 날 추천)까지 한 번에 보여 줍니다. 양이나 먹은 비율을 바꾸면 추천도 바로 바뀝니다.
- 예시 결과는 미리 정한 음식·양을 식약처 DB로 계산한 것이며 화면에 "예시 사진"이라고 표시합니다. 시트의 `analyze_ok`에는 세지 않습니다.
- **발표·채점용 링크:** 예시 체험은 `app.html?ab=B`, 기존 빈 화면은 `?ab=A`. 이렇게 강제로 고른 기록은 분석에서 빠집니다. 기록 없이 보려면 `&mock=1`을 붙입니다.

## 5. 직접 실행하기

### 5-1. 화면만 로컬에서 (시연 모드)

```bash
git clone https://github.com/sj0-g/fitlog.git
cd fitlog
python -m http.server 8000 --directory site
# 브라우저에서 http://localhost:8000/app.html?mock=1
```

VS Code Live Server로 `site/app.html`을 열어도 됩니다. `localhost`에서 열면 시트에 기록하지 않습니다. 로컬에서 내 백엔드로 시험하려면 `app.html?api=<내 웹 앱 exec 주소>`처럼 붙입니다(`localhost`에서만 동작).

### 5-2. 백엔드까지 내 계정에 배포

1. **시트 만들기:** Google Sheets에서 새 스프레드시트를 만듭니다.
2. **Apps Script 붙이기:** 시트 메뉴 `확장 프로그램 → Apps Script`
   - 기본 `Code.gs` 내용을 지우고 `backend/Code.gs`를 붙여 넣습니다.
   - `+ → 스크립트`로 파일 `Foods`를 하나 더 만들고 `backend/Foods.gs`를 붙여 넣습니다.
3. **AI 키 넣기:** Claude API 키(https://platform.claude.com 의 API Keys)를 발급해 Apps Script `프로젝트 설정(톱니바퀴) → 스크립트 속성 → 속성 추가`에서 이름 `ANTHROPIC_API_KEY`, 값에 키를 넣습니다. Gemini를 쓰려면 https://aistudio.google.com/apikey 키를 `GEMINI_API_KEY`로 넣습니다(둘 다 있으면 Claude).
4. **탭 만들기:** 편집기 위쪽 함수 목록에서 `setupSheets`를 골라 실행합니다. 권한 요청을 승인하면 `visitors`, `tab_final`, `users`, `meals`, `symptoms`, `events`, `foods`, `reviews` 탭이 생기고 `foods`에 음식 100개가 채워집니다. 이미 있는 탭에 새 열이 생긴 경우(예: `events.variant`)에는 헤더만 오른쪽 끝에 더하고 기존 값은 그대로 둡니다.
5. **연결 확인 (선택):** `testAI`를 실행하면 실행 로그에 어떤 AI·모델로 연결됐는지와 응답이 찍힙니다.
6. **웹 앱 배포:** `배포 → 새 배포 → 유형: 웹 앱`, 실행 계정 **나**, 액세스 **모든 사용자** → 배포. 나온 `https://script.google.com/macros/s/…/exec` 주소를 복사합니다.
7. **화면에 주소 넣기:** `site/js/config.js`의 `API_URL`을 이 주소로 바꿉니다.
8. **확인:**
   ```bash
   curl -L "https://script.google.com/macros/s/<배포ID>/exec?action=ping"
   # {"ok":true,"provider":"claude","model":"claude-opus-5-5","hasKey":true,"foods":100}
   ```
9. **프론트 배포:** 아래 둘 중 하나
   - https://app.netlify.com/drop 에 `site` 폴더를 끌어다 놓기
   - Netlify에서 이 GitHub 저장소를 연결 (`netlify.toml`에 publish 폴더가 `site`로 적혀 있어 빌드 설정이 필요 없음)

> Apps Script 코드를 고친 뒤에는 `배포 → 배포 관리 → 편집(연필) → 버전: 새 버전 → 배포`를 해야 반영됩니다. 이렇게 하면 exec 주소가 바뀌지 않습니다.

### 5-3. 테스트

```bash
node tools/test_backend.js   # Code.gs: 탭 생성, 분석 계산, 구조화 출력 실패 시 재시도, 키 없음, 횟수 제한, 기록, 이메일 가림, 후기 승인·연락처 가림
node tools/test_rules.js     # 추천 규칙: 위험 증상 중단, 증상별 제외, 투여 직후, 중복 없음
```

API를 손으로 시험하려면 Postman에서 `tools/fitlog.postman_collection.json`을 가져옵니다(Import). 변수 `exec`에 웹 앱 주소가 들어 있고, 상태 확인·수업 코드 read·기록·후기·추천 문장·사진 분석 요청 6개가 있습니다. 시험 기록은 `utm=test`라 분석에서 빠집니다.

## 6. 환경변수 (Apps Script 스크립트 속성)

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | 둘 중 하나 | Claude API 키. 있으면 Claude를 씀. 브라우저에는 노출되지 않음 |
| `CLAUDE_MODEL` | 아니요 | 기본값 `claude-opus-5-5` |
| `GEMINI_API_KEY` | 둘 중 하나 | Google AI Studio 키. Claude 키가 없을 때 씀 |
| `GEMINI_MODEL` | 아니요 | 기본값 `gemini-3.8-flash` |
| `SHEET_URL` | 아니요 | 비우면 Apps Script가 붙어 있는 시트를 씀 |
| `PRIVATE_SHEET_ID` | 자동 | `setupSheets`가 내 드라이브에 만든 비공개 시트 「핏로그 이메일 (비공개)」의 id. 이메일 원본은 여기에만 저장 |

남용을 막기 위해 분석은 사용자(쿠키 id)당 시간당 30회, 전체 하루 500회로 제한합니다(`Code.gs` 위쪽 상수).

## 7. API

모든 POST는 본문을 JSON 문자열로 보내고 `Content-Type: text/plain`을 씁니다(브라우저 CORS 사전 요청을 피하기 위함). 응답은 JSON입니다.

**사진 분석** `{"action":"analyze","id":"쿠키id","image":"<base64 JPEG>","mime":"image/jpeg"}`

```json
{
  "ok": true, "is_food": true, "protein_g": 25.1, "model": "claude-opus-5-5", "ms": 4210,
  "items": [
    {"name": "고등어구이", "food_id": "f063", "label": "고등어 구이", "grams": 110, "eaten": 1,
     "confidence": 0.8, "prot_100": 9.51, "protein": 10.5, "kcal": 156}
  ]
}
```

실패하면 `{"ok": false, "error": "no_key" | "rate_limited" | "bad_image" | "refused" | "claude_429" | "gemini_429" | ...}`. 화면은 오류를 보여 주고 직접 고르기로 넘어갈 수 있게 합니다.

![실패 처리 경로: Claude 요청 재시도와 화면의 직접 고르기](docs/failure.png)

**추천 문장** `{"action":"phrase","id":"…","symptom":"메스꺼움","remaining":38,"items":[{"name":"달걀찜","amount":"110g","protein":12.2}]}` → `{"ok":true,"text":"…"}` (선택 기능, 실패해도 화면은 그대로)

**기록** `{"action":"insert","table":"events","data":{"id":"…","event":"visit","utm":"everytime"}}` → `{"ok":true}`. `server_time` 열은 서버 시각으로 자동 기록됩니다. 쓸 수 있는 탭: `users`, `meals`, `symptoms`, `events`, `tab_final`, `reviews`. `reviews`는 글을 200자로 자르고 이메일·전화번호를 가리며, 보낸 값과 상관없이 `show`를 비워 둡니다.

**승인된 후기** `{"action":"reviews"}` → `{"ok":true,"items":[{"text":"…","date":"2026-12-06"}]}`. `show` 열이 1·y·o·TRUE(체크박스)인 줄만 최신순 6개, id 등 다른 열은 내보내지 않습니다. 1분 캐시.

**수업 코드 방식 GET**(`?action=read|insert&table=…`)은 그대로 쓸 수 있지만, insert는 소개 페이지가 쓰는 `visitors`·`tab_final`에만 열려 있고 update·delete는 막았습니다(후기 승인 열이나 실험 기록을 밖에서 고치지 못하게).

**상태 확인** `GET …/exec?action=ping`

```bash
EXEC="https://script.google.com/macros/s/<배포ID>/exec"
curl -L -H "Content-Type: text/plain" -d '{"action":"insert","table":"events","data":{"id":"TEST01","event":"visit","utm":"test"}}' "$EXEC"
```

## 8. 시트 탭

![데이터 모델: 기기에만 두는 기록, 공개 시트 8탭, 비공개 시트, events 퍼널](docs/data_model.png)

| 탭 | 열 | 무엇 |
| --- | --- | --- |
| `visitors` | id, landingUrl, ip, referer, time_stamp, utm, device | 소개 페이지 방문 (중간발표) |
| `tab_final` | id, email, advice | 이메일 (중간: 출시 알림, 기말: 주간 리포트 신청). 공개 시트라 가린 주소만 남김 |
| `users` | id, server_time, weight, dose_date, drug, dose, goal_g, utm, device | 시작하기 |
| `meals` | id, server_time, source, items, protein_g, kcal, ai_ms, edited | 식사 기록 (사진은 저장하지 않음) |
| `symptoms` | id, server_time, symptom, days_since_dose, remaining_g, recommended | 추천 요청 |
| `events` | id, server_time, utm, event, value, device, page, variant | 퍼널 이벤트: visit, onboard_done, photo_pick, analyze_ok, analyze_fail, meal_saved, recommend, redflag, helpful, email, sample_view(예시 사진 열람), sample_cta(예시에서 '내 식사 사진 올리기'), review(후기 남김, value는 글자 수), eye_open·eye_check(눈 자가 확인, value는 `L표시칸R표시칸`), body_open·body_photo(몸 변화 사진, 사진 자체는 보내지 않음). variant는 A/B 그룹 |
| `foods` | id, name, aliases, cat, tags, serving_g, prot, kcal, fat, basis | 음식 100개 |
| `reviews` | id, server_time, text, meals, utm, device, variant, show | 한 줄 후기. `meals`는 남길 때까지 기록한 식사 수. **승인:** 시트에서 `show` 칸에 1을 넣거나 체크하면 1분 안에 시작 화면에 나옵니다. 욕설·광고·개인정보가 있는 글만 거르고, 좋은 후기만 골라 올리지 않습니다. 팀원 본인이 쓴 후기는 올리지 않습니다 |

## 9. 추천 규칙 (`site/js/rules.js`)

- 후보: 단백질 보충에 쓸 음식 26개(`foods.json`의 `rec = 1`)
- 증상별 제외: 메스꺼움·구토·속쓰림은 기름진(지방 100g당 10g 이상이거나 튀김류)·매운 음식, 설사는 여기에 유제품까지, 입맛 없음은 기름진 음식
- 증상별 분량: 메스꺼움·입맛 없음 70%, 구토 60%, 설사·속쓰림 80%
- 투여 후 2일 이내: 기름진 음식 제외, 분량 85% 이하
- 고르는 법: 남은 단백질을 2~3가지로 나눈 양에 가까운 음식부터, 부드러운 음식 등 증상에 맞는 꼬리표에 가산점, 오늘 먹은 음식은 감점, 같은 종류(달걀·두부·유제품·생선 등)는 하나만
- 위험 증상(심한 복통 지속, 멈추지 않는 구토, 오른쪽 윗배 통증·황달, 얼굴 부기·호흡 곤란, 한쪽 눈이 갑자기 흐려지거나 일부가 안 보임)은 음식 추천을 멈추고 상담 안내
- 시력 항목 근거: EMA PRAC(2025)가 세마글루타이드의 매우 드문 이상반응으로 NAION(비동맥염성 전방 허혈성 시신경병증)을 분류했고, FDA(2026-11)는 GLP-1 계열 전체 라벨에 경고를 요구했다. 공통 권고는 '갑작스러운 시력 변화는 바로 진료'이므로 증상 신고 항목으로만 넣었다. 휴대폰 시력·격자 자가검사는 NAION 발견 정확도가 검증되지 않았고(NAION 환자의 절반은 시력이 0.3 이상으로 유지되어 시력표로 놓치기 쉬움) 진단처럼 보일 수 있어 넣지 않았다
- **몸 변화 사진 비교(첫 화면 칸·홈 화면 카드):** 배·팔·허벅지·얼굴 중 부위를 골라 같은 자세로 찍으면 날짜별로 쌓이고, 처음(또는 고른 날)과 가장 최근 사진을 좌우로 밀어 비교한다(Before/After). 사진은 1080px로 줄여 브라우저 IndexedDB에만 저장하고 서버·시트로 보내지 않는다(몸 사진은 민감 정보). 시트에는 `body_open`, `body_photo`(부위:장수) 이벤트만 남는다. 사진은 백그라운드 작업(`site/js/photo-worker.js`, Web Worker)에서 줄여 화면이 멈추지 않게 하고(지원하지 않는 브라우저는 화면 스레드에서 처리), 아래 기록 줄에는 288px 작은 사진을 따로 저장해 쓴다. 아직 사진이 없는 부위는 AI로 만든 예시(처음·8주 뒤)를 '예시'로 표시해 보여 준다.
- **눈 변화 자가 확인(홈 화면 카드):** 암슬러 격자 방식으로 한쪽 눈씩 가리고 가운데 점을 보며 비거나 흐리거나 휘어 보이는 칸을 눌러 표시한다. 기록은 날짜별로 이 기기에만 남고(격자 칸 위치), 지난 확인과 칸 수를 비교해 보여 준다. 표시한 칸이 있으면 안과 진료 안내, 없으면 주 1회 확인을 권한다. 시트에는 `eye_check` 이벤트로 칸 수(`L0R0`)만 남긴다.
  - 한계: 표준 암슬러 격자는 중심부 결손에 대한 민감도가 68% 수준이고(녹내장 연구), GLP-1 관련 시신경 이상(NAION) 발견 정확도는 검증된 바 없다. 그래서 화면에 '진단을 대신하지 않는다'와 '갑자기 흐려지면 결과와 상관없이 바로 진료'를 함께 적었다. NAION은 한쪽 눈에 오고 다른 눈이 시야를 메워 늦게 알아차리는 경우가 있어, 한쪽 눈씩 보는 습관을 만드는 데 의미를 둔다.
- 증상 비율·지속기간 중앙값은 식약처 위고비 허가사항의 68주 임상시험 값(오심 43.9%·8일, 설사 29.7%·3일, 구토 24.5%·2일, 변비 24.2%·47일). 사용자의 기록 일수가 중앙값보다 길면 진료 때 말하도록 안내

## 10. XyZ 가설 검정 재현

```bash
pip install -r analysis/requirements.txt
python analysis/final_test.py --sheet 1YjCLmnRgs16C_qox25-zEn2T3OvqeFzBq4FprLyjTNg --until "2026-12-08 12:00" --fig analysis/fig --out analysis/result.md
```

`--until`은 시트 `server_time` 기준으로 그 시각까지 남은 기록만 셉니다. 결과 전문은 [analysis/result.md](analysis/result.md), 그림은 `analysis/fig/`에 있습니다.

**결과 (2026-12-08 12:00 마감)**

| 항목 | 값 |
|---|---|
| 표본 | 홍보 유입 고유 방문자 n = 14 (디시 마운자로 9, 에타 홍보게시판 3, 에타 자유게시판 2, 디시 다이어트 0) |
| 퍼널 | 방문 14 → 시작하기 2 (14.3%) → 사진 올림 0 → 분석 결과 확인 0 |
| 주 가설 | x = 0, p̂ = 0.0%, 95% 신뢰구간 0.0% ~ 23.2%, Exact Binomial p = 0.0068 → H0 기각 (30%에 못 미침) |
| A/B 예시 사진 | A 8명·B 6명, 시작하기 1/8 vs 1/6 (Fisher p = 0.69), 사진 분석 0 vs 0 |
| 이메일 | 중간 1/29 vs 기말 0/14 (Fisher p = 1.00) |

이탈은 사진보다 앞 단계인 시작하기에서 났습니다(기준 60%, 실제 14%). X를 나눌 때 정해 둔 해석대로라면 첫 화면이 '사진 한 장이면 된다'는 약속을 전하지 못한 것입니다. 표본이 작아 A/B와 이메일 비교는 '차이 없음'까지만 말할 수 있습니다.

![기말 퍼널](analysis/fig/funnel.png)

- 주 가설: 적어도 30%의 홍보글 유입 방문자는 식사 사진 분석 결과를 끝까지 확인할 것이다. `events`의 visit(utm이 홍보 채널) 중 analyze_ok 비율, H0: p = 0.30 vs H1: p < 0.30. n·p0 < 10이면 Exact Binomial을 주 결과로 씁니다.
- X = 30%의 근거 (데이터를 보기 전 12/4에 정함):
  - 중간의 Z(출시 알림 이메일)는 나중을 위한 약속에 개인정보를 내는 행동이라 X = 10%였습니다. 기말의 Z는 가입 없이 그 자리에서 결과를 받는 행동이라 이보다 확실히 높아야 코어가 문제를 푼다고 볼 수 있어 3배로 잡았습니다.
  - 단계로 나누면 방문자의 60%가 시작하기(가입 없이 체중·투여일 입력)를 넘고, 그중 절반이 사진을 올려 결과까지 보는 선입니다(0.6 × 0.5). 어느 단계가 모자라는지에 따라 고칠 곳(소개 문구 / 홈의 사진 버튼)이 갈립니다.
  - 홍보글 유입에는 GLP-1 비사용자와 그 순간 식사가 없는 사람이 섞여 있어 더 높게 잡지 않았습니다.
- 무작위 A/B (예시 사진): 처음 쓰는 사람은 지금 먹을 음식이 없으면 사진을 올릴 수 없어 첫 경험까지 가지 못합니다(콜드 스타트). 그래서 방문자를 쿠키로 A(빈 화면)·B(예시 사진 3장)에 반씩 무작위 배정하고, '내 사진 분석 확인'과 '내 식사 기록' 비율을 2-표본 비율 Z검정과 Fisher 정확 검정(H1: B > A)으로 비교합니다. 예시 결과는 `analyze_ok`로 세지 않고 `sample_view`로 따로 남기므로 주 가설 지표에는 섞이지 않습니다. 그림은 `--fig` 폴더의 `sample_ab.png`
- 보조 분석: 이메일 전환율 중간(1/29) vs 기말, 2-표본 비율 Z검정과 Fisher 정확 검정 (무작위 배정이 아님)
- 시트가 '링크가 있는 모든 사용자: 뷰어'로 공개돼 있어야 읽을 수 있습니다. 본인 테스트 id는 `--exclude`로 뺍니다.

중간발표 검정: `python analysis/xyz_test.py --sheet <시트 ID>`

## 11. 음식 데이터 다시 만들기

```bash
python tools/fetch_mfds.py 15100070 raw/food_15100070.json
python tools/fetch_mfds.py 15100065 raw/raw_15100065.json
python tools/fetch_mfds.py 15100066 raw/proc_15100066.json
python tools/build_foods.py --raw raw
```

- 같은 음식이 여러 줄이면 실제 분석값을 먼저 고릅니다: 가정식(분석) → 외식(분석) → 외식(재료량 기반) → 급식
- 두부·순두부·연두부·그릭요거트·요구르트·두유·치즈는 가공식품이라 같은 종류 제품들의 중앙값을 씁니다
- 영양값은 100g 또는 100ml 기준이고, 100ml는 100g으로 봅니다. 1인분·추천 분량은 앱 기본값입니다

## 12. 자주 나는 오류

| 증상 | 원인과 해결 |
| --- | --- |
| 화면에 "서버에 연결하지 못했어요" | `config.js` 주소가 틀렸거나, 웹 앱 액세스가 '모든 사용자'가 아님 |
| 고친 코드가 반영되지 않음 | Apps Script에서 **새 버전**으로 다시 배포해야 함 |
| `no_key` | 스크립트 속성 `ANTHROPIC_API_KEY`(또는 `GEMINI_API_KEY`)가 비어 있음 |
| `claude_401` | Claude 키가 틀렸거나 지워짐 |
| `claude_404`, `gemini_404` | 모델 이름이 바뀜 → 스크립트 속성 `CLAUDE_MODEL` / `GEMINI_MODEL`에 현재 모델 이름 |
| `claude_429`, `claude_529`, `gemini_429`, `rate_limited` | 사용량 한도·일시 과부하 또는 앱의 횟수 제한. 잠시 뒤 다시 시도 |
| `refused` | 안전 분류기가 사진 요청을 거절(대체 모델도 거절). 음식 사진이 아닌 경우가 대부분 |
| 아이폰 HEIC 사진이 PC 크롬에서 안 열림 | 휴대폰 브라우저에서 올리거나 JPEG로 저장 |

## 13. 출처와 고지

- 영양값: 식품의약품안전처 「전국통합식품영양성분정보(음식·원재료성식품·가공식품) 표준데이터」, 공공데이터포털 (기준일 2026-11-25)
- 증상 정보: 식품의약품안전처 위고비프리필드펜 허가사항
- 소개 페이지 사진: Unsplash 무료 사진, 마운자로 펜 사진은 Wikimedia Commons(CC BY-SA, 페이지 바닥글에 출처)
- 예시 식사 사진(`site/img/sample/`): 이미지 생성 모델(GPT Image 2.6)로 만든 예시 이미지 3장(고등어구이 집밥, 순두부찌개와 밥, 달걀·요거트 아침). 실제 사용자 사진이 아니며 화면에 '예시 사진'으로 표시합니다. 담긴 음식과 양은 `site/js/app.js`의 `SAMPLES`에 적혀 있고, 단백질은 식약처 DB로 계산합니다.
- 예시 몸 사진(`site/img/sample/body_<부위>_before.jpg`·`_after.jpg`, 배·팔·허벅지·얼굴): 같은 모델로 만든 가상 인물 이미지입니다. '처음' 사진을 먼저 만들고 그 사진을 참조해 '8주 뒤'를 만들었으며, 얼굴 예시는 눈이 나오지 않게 잘랐습니다. 화면에 '예시'로 표시합니다.
- 위고비·마운자로는 설명을 위해 쓴 제품명이며, 핏로그는 제약사와 관계가 없습니다
