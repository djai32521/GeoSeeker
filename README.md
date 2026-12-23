# 🧭 지오시커 (GeoSeeker)

> **Google AI Studio · Gemini API**로 만든 무료 세계 지도 숨바꼭질 게임
> **내가 찾기**: Gemini가 세계 어딘가에 숨어 단서를 하나씩 던지면, 지도를 클릭해 숨은 곳을 찾아냅니다.
> **내가 숨기**: 내가 도시 하나에 숨으면, **AI 추적자**가 "거리와 방향"만 듣고 6번 안에 나를 찾으러 옵니다.

**🔗 바로 플레이:** https://djai32521.github.io/GeoSeeker/
**🧪 API 키 없이 데모(미리 생성된 AI 단서·추리):** https://djai32521.github.io/GeoSeeker/?demo

![지오시커 — 단서를 보고 지도에서 찾기](docs/seek_ko.png)

## 주요 기능

| 기능 | 설명 |
|---|---|
| 🗺️ 내장 세계 지도 | 177개 나라 경계(Natural Earth 110m, 퍼블릭 도메인)를 캔버스로 직접 그림. 드래그 이동, 휠·핀치 확대, 날짜변경선 넘어 무한 스크롤 |
| 🔎 내가 찾기 (5라운드) | 단서 5개가 막연한 것(기후·풍경) → 구체적인 것(랜드마크·지리) 순서로 공개. 라운드당 추측 3번, 400km 안이면 발견 |
| 📏 거리·방향 피드백 | 추측할 때마다 실제 대권(great-circle) 거리와 8방위 방향, 🔥/♨️/🌤/🧊 온도 표시, 공개 시 대권 경로 선 |
| 🧮 점수 | `5000 × e^(−오차/2000km) × (1 − 0.1 × 추가 단서 수)` + 발견 보너스 1000 |
| ✨ AI 단서 작가 | 게임이 비밀 도시를 고르면 Gemini가 구조화 출력(JSON)으로 숨은 사람 멘트·단서 5개·정답 공개 상식을 작성 (도시 이름 금지 규칙) |
| 🛰️ AI 추적자 | 내가 숨으면 Gemini가 지난 추측들의 대략 거리·방향만 보고 다음 위도·경도와 추리 과정을 JSON으로 답함 |
| 🧳 AI 여행 일지 | 5라운드가 끝나면 Gemini가 칭호·총평·다음 게임 팁을 써 줌 |
| 🧩 키 없이도 플레이 | 기본 단서(반구·기후·대륙·인구·나라 첫 글자) + 기본 추적 봇(조건에 맞는 후보 도시 필터링) |
| 🕹️ 조작 | 마우스 · 모바일 터치 · 키보드(방향키 커서, Enter 추측, +/− 확대, N 다음 단서) |
| 🔊 사운드 | WebAudio 합성 효과음, 음소거 버튼 |
| 🌐 한국어 / English | 기본 한국어, 상단 버튼으로 전환 (`?lang=en`) |
| 🔒 개인정보 | 서버 없음. API 키·기록은 브라우저 localStorage에만 저장 |

## 사용 방법

1. 키 없이 바로 플레이할 수 있습니다. 오른쪽 **AI의 단서**를 읽고 지도에서 숨은 곳이라 생각되는 지점을 클릭하세요.
2. 틀리면 거리와 방향이 표시되고 단서가 하나 더 열립니다. 3번 안에 400km 이내로 찍으면 성공!
3. AI 기능을 쓰려면 [Google AI Studio](https://aistudio.google.com/apikey)에서 **Get API key** → 무료 키를 발급합니다.
4. 오른쪽 위 **API 키** 버튼에 붙여넣고 저장합니다. 모델은 기본값 **`gemini-4-neon`**(빠름) 그대로 두면 되고, `gemini-4-carbon`(최고 성능) · `gemini-helium`(가벼움) · 직접 입력도 고를 수 있습니다.
5. **🙈 내가 숨기** 탭에서 지도 위 점(도시)을 고르고 **AI 추적 시작**을 누르면 AI가 추리하며 나를 쫓아옵니다.

![AI 추적자가 거리·방향 힌트로 나를 쫓는 화면](docs/hunt_ko.png)

## 핵심 코드 — 거리·방향과 Gemini 단서

```js
// 대권 거리(하버사인)와 출발 방위각
export function haversine(a, b) {
  const R = 6371, dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
// 단서는 막연한 것 → 구체적인 것 순서, 도시 이름 금지
const CLUE_SCHEMA = { type: "OBJECT", properties: {
  taunt: { type: "STRING" },
  clues: { type: "ARRAY", items: { type: "OBJECT", properties: {
    kind: { type: "STRING", enum: ["climate", "landscape", "culture", "food", "history", "landmark", "geography", "language"] },
    text: { type: "STRING" } } } },
  reveal: { type: "STRING" } } };
```

## 로컬 실행

빌드 과정이 없는 순수 HTML/CSS/JS(ES 모듈) 앱입니다. 모듈을 쓰므로 `file://`이 아니라 로컬 서버로 여세요.

```bash
git clone https://github.com/djai32521/GeoSeeker.git
cd GeoSeeker
npx serve .        # 또는 python -m http.server 8080
```

## 파일 구조

```
index.html   화면 구조 + SEO 메타태그 + JSON-LD
map.js       캔버스 세계 지도(투영·이동·확대·핀·대권 선·핑 효과) + 하버사인/방위각/나라 판정
world.js     177개 나라 경계 좌표(Natural Earth 110m에서 변환)
cities.js    도시 약 120곳(한/영 이름, 나라, 대륙, 수도·해안 여부, 인구)
data.js      데모용 AI 단서·정답 공개·여행 일지
app.js       찾기/숨기 모드, 점수, Gemini 호출(단서 · 추적 · 여행 일지), 기본 추적 봇
i18n.js      한국어/영어 문구
styles.css   스타일 (반응형, 모바일)
```

## 시리즈: AI Studio 게임 31선

14. 3D 인형뽑기
15. **지오시커** ← 지금 보는 게임
16. 홀인원 미니골프

## 라이선스

MIT · 지도 데이터: Natural Earth (퍼블릭 도메인)

---

### English

**GeoSeeker** — a world-map hide-and-seek game built with Google AI Studio (Gemini API). *Seek*: Gemini hides somewhere on Earth and drops five clues from vague to specific; click the map to find it within three guesses (great-circle distance and direction feedback). *Hide*: pick a city and an AI tracker hunts you using only rough distance and direction hints, reasoning out loud. Built-in canvas world map (Natural Earth, public domain). Default model `gemini-4-neon`. Playable without an API key (`?demo` adds pre-generated AI clues). Korean by default, English via the top-right toggle.
