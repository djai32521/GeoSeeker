/* 지오시커 — 게임 진행, 점수, Gemini(단서 작성 · AI 추적자 · 여행 일지)
 * 서버 없이 브라우저에서 Gemini REST API를 직접 호출합니다(BYOK, 키는 localStorage에만). */
import { WorldMap, haversine, bearing, greatCircle, countryAt } from "./map.js";
import { CITIES, CONT } from "./cities.js";
import { DEMO_ORDER, DEMO_CLUES, DEMO_RECAP } from "./data.js";

const $ = (s) => document.querySelector(s);
const API = "https://generativelanguage.googleapis.com/v1beta/models/";
const MODELS = ["gemini-4-neon", "gemini-4-carbon", "gemini-helium"];
const Q = new URLSearchParams(location.search);
const DEMO = Q.has("demo");
const ROUNDS = 5, MAX_GUESS = 3, FOUND_KM = 400, HUNT_TRIES = 6;
const state = {
  lang: Q.get("lang") || localStorage.getItem("gs.lang") || "ko",
  key: localStorage.getItem("gs.key") || "", model: localStorage.getItem("gs.model") || "gemini-4-neon",
  mode: "seek", seek: null, hide: null, best: +localStorage.getItem("gs.best") || 0,
};
const t = (k) => I18N[state.lang][k] ?? k;
const L = (o) => (o == null ? "" : typeof o === "string" ? o : o[state.lang] ?? o.ko ?? o.en ?? "");
const esc = (s = "") => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmtKm = (d) => Math.round(d).toLocaleString(state.lang === "ko" ? "ko-KR" : "en-US") + " " + t("km");
const dir8 = (b) => t("dirs")[Math.round(b / 45) % 8];
const heat = (d) => (d < 1000 ? t("hot") : d < 2500 ? t("warm") : d < 5000 ? t("cool") : t("cold"));
function toast(msg) { const el = $("#toast"); el.textContent = msg; el.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(() => el.classList.remove("on"), 2600); }
let seed = +(Q.get("seed") || Date.now() % 100000);
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };

/* ---------- 효과음 ---------- */
const sfx = { muted: localStorage.getItem("gs.mute") === "1", ctx: null,
  tone(f, d = 0.12, type = "sine", vol = 0.14) { if (this.muted) return; try { this.ctx ||= new AudioContext(); } catch { return; } const c = this.ctx, o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.value = f; g.gain.setValueAtTime(vol, c.currentTime); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + d); o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + d); },
  pin() { this.tone(660, 0.1, "triangle"); }, clue() { this.tone(880, 0.08); setTimeout(() => this.tone(1175, 0.12), 70); },
  win() { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => this.tone(f, 0.2, "square", 0.1), i * 110)); }, miss() { this.tone(196, 0.35, "sawtooth", 0.08); },
};

/* ---------- Gemini ---------- */
async function gemini(text, schema, temperature = 0.9) {
  const body = { contents: [{ role: "user", parts: [{ text }] }], generationConfig: { temperature, responseMimeType: "application/json", responseSchema: schema } };
  const r = await fetch(API + encodeURIComponent(state.model) + ":generateContent", { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": state.key }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || r.statusText);
  return JSON.parse(j.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "{}");
}
const S = (d) => ({ type: "STRING", description: d });
const CLUE_SCHEMA = { type: "OBJECT", properties: {
  taunt: S("숨은 사람의 장난스러운 첫 마디(도시·나라 이름 금지)"),
  clues: { type: "ARRAY", description: "정확히 5개, 막연한 것 → 구체적인 것 순서", items: { type: "OBJECT", properties: { kind: { type: "STRING", enum: ["climate", "landscape", "culture", "food", "history", "landmark", "geography", "language"] }, text: S("단서 한두 문장. 도시 이름은 절대 쓰지 말 것. 마지막 단서에서만 나라 이름 첫 글자 힌트 허용") }, required: ["kind", "text"] } },
  reveal: S("정답 공개 때 말할 재미있는 사실 한 문장") }, required: ["taunt", "clues", "reveal"] };
const HUNT_SCHEMA = { type: "OBJECT", properties: { reasoning: S("지금까지 힌트로 좁힌 추리 과정 1~2문장"), guessCity: S("이번에 추측하는 도시 이름"), lat: { type: "NUMBER" }, lon: { type: "NUMBER" }, line: S("추적자의 짧은 한마디") }, required: ["reasoning", "guessCity", "lat", "lon", "line"] };
const RECAP_SCHEMA = { type: "OBJECT", properties: { title: S("플레이어 칭호"), comment: S("5라운드 총평 2~3문장"), tip: S("다음 게임을 위한 구체적인 팁 한 문장") }, required: ["title", "comment", "tip"] };

/* ---------- 단서 ---------- */
function builtinClues(c) {
  const ko = state.lang === "ko", band = Math.abs(c.lat) < 23.5 ? "trop" : Math.abs(c.lat) > 55 ? "cold" : "temp";
  const hemi = (c.lat >= 0 ? (ko ? "북반구" : "Northern") : (ko ? "남반구" : "Southern")) + (ko ? " · " : " / ") + (c.lon >= 0 ? (ko ? "동반구" : "Eastern") : (ko ? "서반구" : "Western"));
  const cn = L(c.country), first = [...cn][0];
  return [
    ["geography", ko ? `${hemi}에 숨었어요.` : `I'm in the ${hemi} Hemisphere.`],
    ["climate", ko ? `${t("climateBands")[band]}이고, ${c.coast ? "바다가 가까워요" : "바다에서 멀리 떨어진 내륙이에요"}.` : `It's ${t("climateBands")[band]}, ${c.coast ? "close to the sea" : "far inland"}.`],
    ["geography", ko ? `${L(CONT[c.cont])}에 있어요.` : `It's in ${L(CONT[c.cont])}.`],
    ["culture", ko ? `도시권 인구는 약 ${Math.round(c.pop * 100).toLocaleString("ko-KR")}만 명${c.cap ? ", 그 나라의 수도예요" : ", 수도는 아니에요"}.` : `About ${c.pop >= 1 ? Math.round(c.pop) + " million" : Math.round(c.pop * 1000) + " thousand"} people${c.cap ? " — it's the capital" : " — not the capital"}.`],
    ["language", ko ? `나라 이름은 '${first}'(으)로 시작하는 ${[...cn].length}글자예요.` : `The country name starts with '${first}' (${cn.length} letters).`],
  ].map(([kind, text]) => ({ kind, text }));
}
const CN_KO = { ...Object.fromEntries(CITIES.map((c) => [c.country.en, c.country.ko])), "United States of America": "미국", "Dem. Rep. Congo": "콩고민주공화국" };
const cnName = (n) => (n && state.lang === "ko" && CN_KO[n]) || n;
const KIND_EMO = { climate: "🌡️", landscape: "⛰️", culture: "🎎", food: "🍲", history: "📜", landmark: "🏛️", geography: "🗺️", language: "🔤" };

/* ---------- 지도 ---------- */
const map = new WorldMap($("#map"), { click: (lat, lon, x, y) => onMapClick(lat, lon, x, y) });
function onMapClick(lat, lon, x, y) {
  map.cursor = null;
  if (state.mode === "seek") guess(lat, lon);
  else { let best = null, bd = 18; for (const c of CITIES) { const [cx, cy] = map.toScreen(c.lat, c.lon), d = Math.hypot(cx - x, cy - y); if (d < bd) { bd = d; best = c; } } if (best) hideAt(best.id); }
}

/* ---------- 찾기 모드 ---------- */
function newSeekGame() { state.seek = { round: 0, results: [], used: [] }; $("#recap").innerHTML = ""; nextRound(); }
async function nextRound() {
  const s = state.seek; if (s.round >= ROUNDS) return;
  s.round++;
  let city;
  if (DEMO) city = CITIES.find((c) => c.name.en === DEMO_ORDER[(s.round - 1) % DEMO_ORDER.length]);
  else { const pool = CITIES.filter((c) => !s.used.includes(c.id)); city = pool[Math.floor(rnd() * pool.length)]; }
  s.used.push(city.id);
  Object.assign(s, { city, clues: [], shown: 1, guesses: [], done: false, loading: true, source: "builtin", taunt: "", reveal: "" });
  map.markers = []; map.lines = []; map.dots = []; map.highlight = null; map.fit();
  renderSeek(); say("🕵️", t("cluesLoading"));
  try {
    if (state.key) {
      const r = await gemini(`당신은 세계 숨바꼭질 게임에서 숨은 사람입니다. 지금 ${city.name.en}(${city.country.en})에 숨어 있습니다. ${t("lang")}로 쓰세요.
플레이어가 지도를 클릭해 당신을 찾아야 합니다. 단서 5개를 막연한 것(기후·풍경) → 구체적인 것(랜드마크·지리) 순으로 쓰세요.
도시 이름은 절대 말하지 말고, 나라 이름도 마지막 단서에서 첫 글자 힌트로만 허용합니다. 사실에 맞게, 재미있게.`, CLUE_SCHEMA);
      s.clues = (r.clues || []).slice(0, 5); s.taunt = r.taunt; s.reveal = r.reveal; s.source = "ai";
      if (s.clues.length < 3) throw new Error("clues < 3");
    } else if (DEMO && DEMO_CLUES[city.name.en]) {
      const d = DEMO_CLUES[city.name.en]; s.clues = d.clues.map(([kind, text]) => ({ kind, text: L(text) })); s.taunt = L(d.taunt); s.reveal = L(d.reveal); s.source = "demo";
    } else { s.clues = builtinClues(city); s.taunt = state.lang === "ko" ? "어디 한번 찾아보세요!" : "Come find me!"; s.reveal = ""; }
  } catch (e) { toast(`${t("fail")}: ${e.message}`); s.clues = builtinClues(city); s.source = "builtin"; }
  s.loading = false; sfx.clue(); say("🕵️", s.taunt); renderSeek();
}
function showClue() { const s = state.seek; if (!s || s.done || s.loading || s.shown >= s.clues.length) return; s.shown++; sfx.clue(); renderSeek(); }
function guess(lat, lon) {
  const s = state.seek; if (!s || s.done || s.loading) return;
  const d = haversine({ lat, lon }, s.city), b = bearing({ lat, lon }, s.city), cn = countryAt(lat, lon);
  s.guesses.push({ lat, lon, d, b, cn }); sfx.pin();
  map.markers.push({ type: "pin", lat, lon, color: d < FOUND_KM ? "#22c55e" : "#f43f5e", text: String(s.guesses.length) });
  map.ping(lat, lon, d < 1000 ? "244,63,94" : "250,204,21", 1.2, 40); map.dirty = true;
  if (d < FOUND_KM) return endRound(true);
  if (s.guesses.length >= MAX_GUESS) return endRound(false);
  banner(heat(d), `${dir8(b)}${t("toward")} ${fmtKm(d)}`);
  if (s.shown < s.clues.length) { s.shown++; setTimeout(() => sfx.clue(), 300); }
  renderSeek();
}
function endRound(found) {
  const s = state.seek; s.done = true; s.found = found;
  const best = Math.min(...s.guesses.map((g) => g.d), 20000);
  s.points = found || s.guesses.length ? Math.round(5000 * Math.exp(-best / 2000) * (1 - 0.1 * (s.shown - 1))) + (found ? 1000 : 0) : 0;
  s.results.push({ city: s.city.name.en, found, best: Math.round(best), clues: s.shown, guesses: s.guesses.length, points: s.points });
  map.markers.push({ type: "emoji", lat: s.city.lat, lon: s.city.lon, text: "🕵️", size: 34, label: `${L(s.city.name)}, ${L(s.city.country)}` });
  map.lines = s.guesses.map((g) => ({ pts: greatCircle(g, s.city), color: "rgba(250,204,21,.9)", dash: [8, 6] }));
  map.ping(s.city.lat, s.city.lon, found ? "34,197,94" : "244,63,94", 2.4, 70);
  { const z = Math.max(map.minZ * 2.2, Math.min(map.view.z, map.minZ * 3)); map.flyTo(s.city.lat + (map.H * 0.14) / z, s.city.lon, z); }
  found ? sfx.win() : sfx.miss();
  banner(found ? t("found") : `${t("hiderWas")}: ${L(s.city.name)}`, `${t("roundScore")} +${s.points}`, 2600);
  say("🕵️", s.reveal || `${L(s.city.name)}, ${L(s.city.country)}`);
  renderSeek(); renderScore();
  if (s.round >= ROUNDS) finishGame();
}
async function finishGame() {
  const s = state.seek, total = s.results.reduce((a, r) => a + r.points, 0);
  if (total > state.best) { state.best = total; localStorage.setItem("gs.best", total); renderScore(); }
  const v = { total, found: s.results.filter((r) => r.found).length, avg: Math.round(s.results.reduce((a, r) => a + r.best, 0) / s.results.length) };
  const box = $("#recap");
  if (!state.key) { const r = DEMO_RECAP[state.lang](v); showRecap(r, true); return; }
  box.textContent = t("recapLoading");
  try { const r = await gemini(`당신은 세계 숨바꼭질 게임의 진행자입니다. ${t("lang")}로 플레이어의 5라운드 결과를 평가하세요. 결과(JSON): ${JSON.stringify(s.results)}. best는 가장 가까웠던 추측의 오차(km), clues는 본 단서 수입니다.`, RECAP_SCHEMA); showRecap(r, false); }
  catch (e) { box.textContent = `${t("fail")}: ${e.message}`; }
}
function showRecap(r, demo) { $("#recap").classList.remove("muted"); $("#recap").innerHTML = `<b class="rt">${demo ? `<span class="tag">${t("demoTag")}</span>` : `<span class="tag">${t("aiTag")}</span>`} 🧳 ${t("recapTitle")} — ${esc(r.title)}</b><p>${esc(r.comment)}</p><p class="tip">💡 ${esc(r.tip)}</p>`; }

/* ---------- 숨기 모드 ---------- */
function enterHide() { state.hide = { city: null, guesses: [], done: false, running: false }; map.markers = []; map.lines = []; map.fit(); map.dots = CITIES.map((c) => ({ lat: c.lat, lon: c.lon, label: L(c.name), id: c.id })); renderHide(); say("🛰️", state.lang === "ko" ? "어디 숨을지 골라 보세요. 저는 거리와 방향만 듣고 찾아갈게요." : "Pick your hideout. I'll track you with only distance and direction."); }
function hideAt(id) {
  const h = state.hide; if (!h || h.running) return;
  h.city = CITIES[id]; map.dots.forEach((d) => (d.on = d.id === id)); sfx.pin(); map.dirty = true; renderHide();
}
function feedbackFor(g, city) { const d = haversine(g, city), b = bearing(g, city); return { d, b, dr: Math.max(250, Math.round(d / 250) * 250), dir: Math.round(b / 45) % 8 }; }
function botGuess(h) {
  const EN = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  if (!h.guesses.length) return { lat: 35, lon: 25, guessCity: "Mediterranean", reasoning: state.lang === "ko" ? "아직 아무 정보가 없으니, 세계 대도시들과의 평균 거리가 가장 짧은 지중해 한가운데부터 찍어 볼게요." : "No info yet — starting from the middle of the Mediterranean, closest on average to the world's big cities.", line: state.lang === "ko" ? "레이더 가동!" : "Radar on!" };
  const ok = CITIES.filter((c) => h.guesses.every((g) => { const d = haversine(g, c), b = bearing(g, c); const db = Math.abs(((b - g.fb.dir * 45 + 540) % 360) - 180); return Math.abs(d - g.fb.dr) <= 300 + g.fb.dr * 0.08 && db <= 32; }) && !h.guesses.some((g) => haversine(g, c) < 50));
  const last = h.guesses.at(-1), ko = state.lang === "ko";
  if (ok.length) {
    const pick = ok.sort((a, b) => b.pop - a.pop)[0];
    return { lat: pick.lat, lon: pick.lon, guessCity: pick.name.en, reasoning: ko ? `지난 힌트(${t("dirs")[last.fb.dir]}쪽 약 ${last.fb.dr.toLocaleString()}km)와 맞는 후보가 ${ok.length}곳 남았어요. 그중 가장 큰 도시 ${pick.name.ko}부터 확인합니다.` : `${ok.length} candidates fit the last hint (${EN[last.fb.dir]}, ~${last.fb.dr.toLocaleString()} km). Checking the biggest one first: ${pick.name.en}.`, line: ko ? "범위를 좁히는 중…" : "Closing in…" };
  }
  // 후보가 없으면 힌트 방향으로 직접 이동
  const br = last.fb.dir * 45 * Math.PI / 180, dd = last.fb.dr / 6371, la = last.lat * Math.PI / 180, lo = last.lon * Math.PI / 180;
  const lat2 = Math.asin(Math.sin(la) * Math.cos(dd) + Math.cos(la) * Math.sin(dd) * Math.cos(br)), lon2 = lo + Math.atan2(Math.sin(br) * Math.sin(dd) * Math.cos(la), Math.cos(dd) - Math.sin(la) * Math.sin(lat2));
  return { lat: lat2 * 180 / Math.PI, lon: ((lon2 * 180 / Math.PI + 540) % 360) - 180, guessCity: "?", reasoning: ko ? "목록에 맞는 도시가 없어서, 힌트 방향과 거리만큼 그대로 이동해 볼게요." : "No listed city fits, so I'll move exactly along the hinted direction and distance.", line: ko ? "감으로 간다!" : "Going on instinct!" };
}
async function startHunt() {
  const h = state.hide; if (!h?.city || h.running) return; h.running = true; renderHide(); huntStep();
}
async function huntStep() {
  const h = state.hide; if (!h || h.done) return;
  say("🛰️", t("aiThinking")); renderHide();
  let g;
  if (state.key) {
    try {
      g = await gemini(`당신은 세계 숨바꼭질의 추적자 AI입니다. 플레이어가 세계 어느 도시에 숨었습니다. 매 추측 뒤에 '대략적인 거리(250km 단위 반올림)와 8방위 방향'만 알려 줍니다. ${t("lang")}로 추리하세요.
지금까지 기록(JSON): ${JSON.stringify(h.guesses.map((x) => ({ guess: x.guessCity, lat: +x.lat.toFixed(2), lon: +x.lon.toFixed(2), approxKm: x.fb.dr, direction: ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][x.fb.dir] })))}
남은 추측 ${HUNT_TRIES - h.guesses.length}번. 다음에 찍을 위도·경도를 정하세요(가능하면 실제 도시).`, HUNT_SCHEMA, 0.6);
      g.src = "ai";
    } catch (e) { toast(`${t("fail")}: ${e.message}`); g = botGuess(h); g.src = "bot"; }
  } else { g = botGuess(h); g.src = DEMO ? "demo" : "bot"; }
  g.lat = Math.max(-80, Math.min(80, +g.lat || 0)); g.lon = ((+g.lon || 0) + 540) % 360 - 180;
  g.fb = feedbackFor(g, h.city); h.guesses.push(g); sfx.pin();
  map.markers.push({ type: "pin", lat: g.lat, lon: g.lon, color: "#38bdf8", text: String(h.guesses.length) });
  map.ping(g.lat, g.lon, "56,189,248", 1.4, 50);
  say("🛰️", `${g.line} — ${g.reasoning}`);
  if (g.fb.d < FOUND_KM) { h.done = true; h.caught = true; sfx.miss(); banner(t("caught"), `${h.guesses.length}/${HUNT_TRIES}`, 2600); map.lines = [{ pts: greatCircle(g, h.city), color: "#38bdf8" }]; }
  else if (h.guesses.length >= HUNT_TRIES) { h.done = true; h.caught = false; sfx.win(); banner(t("escaped"), "+2000", 2800); }
  else banner(`${t("dirs")[g.fb.dir]}${t("toward")} ~${g.fb.dr.toLocaleString()} ${t("km")}`, "", 1500);
  h.points = (h.guesses.length - (h.caught ? 1 : 0)) * 500 + (h.done && !h.caught ? 2000 : 0);
  renderHide(); renderScore();
  if (!h.done) setTimeout(huntStep, 2600);
}

/* ---------- 렌더링 ---------- */
let bannerT;
function banner(text, sub = "", ms = 1800) { const b = $("#banner"); b.innerHTML = `${esc(text)}${sub ? `<small>${esc(sub)}</small>` : ""}`; b.classList.add("on"); clearTimeout(bannerT); bannerT = setTimeout(() => b.classList.remove("on"), ms); }
function say(who, line) { const el = $("#say"); el.querySelector(".who").textContent = who; el.querySelector("p").textContent = line; el.classList.toggle("on", !!line); }
function renderSeek() {
  const s = state.seek; if (!s) return;
  $("#roundTag").textContent = `${t("round")} ${s.round}/${ROUNDS}`;
  $("#clues").innerHTML = s.loading ? `<li class="muted">${t("cluesLoading")}</li>` : s.clues.slice(0, s.shown).map((c, i) => `<li class="${i === s.shown - 1 ? "new" : ""}"><i>${KIND_EMO[c.kind] || "🔎"}</i><div><small>${t("clue")} ${i + 1}${i === 0 ? ` · <span class="src">${s.source === "ai" ? t("aiTag") : s.source === "demo" ? t("demoTag") + " · AI" : t("builtinTag")}</span>` : ""}</small>${esc(c.text)}</div></li>`).join("") + (s.loading ? "" : Array.from({ length: Math.max(0, s.clues.length - s.shown) }, () => `<li class="locked"><i>🔒</i><div>· · ·</div></li>`).join(""));
  $("#log").innerHTML = s.guesses.map((g, i) => `<li><b>${i + 1}</b><span>${g.cn ? esc(cnName(g.cn)) : "🌊"}</span><em>${dir8(g.b)} ${fmtKm(g.d)}</em><small>${g.d < FOUND_KM ? "✅" : heat(g.d)}</small></li>`).join("");
  $("#nextClue").hidden = s.done; $("#giveUp").hidden = s.done; $("#nextClue").disabled = s.loading || s.shown >= s.clues.length;
  const nb = $("#nextRound"); nb.hidden = !s.done || s.round >= ROUNDS; nb.textContent = t("nextRound");
  $("#hud").innerHTML = `<div class="hb"><span>${t("round")}</span><b>${s.round}/${ROUNDS}</b></div><div class="hb"><span>${t("guessesLeft")}</span><b>${"📍".repeat(Math.max(0, MAX_GUESS - s.guesses.length)) || "—"}</b></div><div class="hb"><span>${t("total")}</span><b>${s.results.reduce((a, r) => a + r.points, 0).toLocaleString()}</b></div>`;
}
function renderHide() {
  const h = state.hide; if (!h) return;
  $("#hideInfo").innerHTML = h.city ? `<b>🙈 ${t("hidingAt")}: ${esc(L(h.city.name))}</b><small>${esc(L(h.city.country))}</small>` : "";
  $("#startHunt").disabled = !h.city || h.running; $("#startHunt").hidden = h.running; $("#randomHide").disabled = h.running;
  $("#hlog").innerHTML = h.guesses.map((g, i) => `<li><b>${i + 1}</b><span>${esc(g.guessCity)}</span><em>${t("dirs")[g.fb.dir]} ~${g.fb.dr.toLocaleString()}${t("km")}</em><small>${g.src === "ai" ? "AI" : g.src === "demo" ? t("demoTag") : "bot"}</small></li>`).join("");
  $("#hud").innerHTML = `<div class="hb"><span>AI</span><b>${h.guesses.length}/${HUNT_TRIES}</b></div><div class="hb"><span>${t("score")}</span><b>${(h.points || 0).toLocaleString()}</b></div>`;
}
function renderScore() {
  const s = state.seek;
  const rows = (s?.results || []).map((r, i) => `<li><b>${i + 1}</b><span>${esc(L(CITIES.find((c) => c.name.en === r.city).name))}</span><em>${r.found ? "✅" : "❌"} ${r.best.toLocaleString()}km</em><strong>+${r.points}</strong></li>`).join("");
  const total = (s?.results || []).reduce((a, r) => a + r.points, 0);
  $("#score").innerHTML = `<ol class="rounds">${rows}</ol><div class="tot"><span>${t("total")}</span><b>${total.toLocaleString()}</b><small>${t("best")} ${state.best.toLocaleString()}</small></div>` + (state.hide?.guesses.length ? `<div class="tot hide"><span>🙈</span><b>${(state.hide.points || 0).toLocaleString()}</b></div>` : "");
}
function render() {
  document.documentElement.lang = state.lang;
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.innerHTML = t(el.dataset.i18n); });
  $("#langBtn").textContent = state.lang === "ko" ? "EN" : "한국어"; $("#muteBtn").textContent = sfx.muted ? "🔇" : "🔊"; $("#demoBar").hidden = !DEMO;
  $("#seekCard").hidden = state.mode !== "seek"; $("#hideCard").hidden = state.mode !== "hide";
  $("#tabSeek").classList.toggle("on", state.mode === "seek"); $("#tabHide").classList.toggle("on", state.mode === "hide");
  if (state.mode === "seek") renderSeek(); else renderHide();
  if (state.hide) map.dots.forEach((d) => (d.label = L(CITIES[d.id].name)));
  renderScore(); map.dirty = true;
}
function setMode(m) { state.mode = m; if (m === "hide") enterHide(); else { map.dots = []; if (!state.seek) newSeekGame(); else { map.fit(); } } render(); }

/* ---------- 이벤트 ---------- */
function openKey() { $("#keyIn").value = state.key; const known = MODELS.includes(state.model); $("#modelSel").value = known ? state.model : "custom"; $("#modelIn").hidden = known; $("#modelIn").value = known ? "" : state.model; $("#keyDlg").showModal(); }
$("#modelSel").onchange = (e) => { $("#modelIn").hidden = e.target.value !== "custom"; };
$("#keyBtn").onclick = openKey;
$("#keySave").onclick = () => { state.key = $("#keyIn").value.trim(); const sel = $("#modelSel").value; state.model = sel === "custom" ? ($("#modelIn").value.trim() || "gemini-4-neon") : sel; localStorage.setItem("gs.key", state.key); localStorage.setItem("gs.model", state.model); toast(t("saved")); };
$("#langBtn").onclick = () => { state.lang = state.lang === "ko" ? "en" : "ko"; localStorage.setItem("gs.lang", state.lang); render(); };
$("#muteBtn").onclick = () => { sfx.muted = !sfx.muted; localStorage.setItem("gs.mute", sfx.muted ? "1" : "0"); render(); };
$("#tabSeek").onclick = () => setMode("seek"); $("#tabHide").onclick = () => setMode("hide");
$("#nextClue").onclick = showClue; $("#giveUp").onclick = () => { const s = state.seek; if (s && !s.done && !s.loading) endRound(false); };
$("#nextRound").onclick = nextRound; $("#newGame").onclick = () => { setMode("seek"); newSeekGame(); };
$("#randomHide").onclick = () => hideAt(Math.floor(rnd() * CITIES.length)); $("#startHunt").onclick = startHunt;
$("#zIn").onclick = () => map.zoomAt(map.W / 2, map.H / 2, 1.4); $("#zOut").onclick = () => map.zoomAt(map.W / 2, map.H / 2, 1 / 1.4); $("#zFit").onclick = () => map.fit();
addEventListener("keydown", (e) => {
  if (e.target.matches("input,textarea,select") || $("#keyDlg").open) return;
  const step = 28 / map.view.z, mv = { ArrowUp: [step, 0], ArrowDown: [-step, 0], ArrowLeft: [0, -step], ArrowRight: [0, step] }[e.code];
  if (mv) { e.preventDefault(); map.cursor ||= { lat: map.view.lat, lon: map.view.lon }; map.cursor.lat = Math.max(-80, Math.min(80, map.cursor.lat + mv[0])); map.cursor.lon = ((map.cursor.lon + mv[1] + 540) % 360) - 180; map.dirty = true; }
  if (e.code === "Enter" && map.cursor) { const [x, y] = map.toScreen(map.cursor.lat, map.cursor.lon); onMapClick(map.cursor.lat, map.cursor.lon, x, y); }
  if (e.key === "+" || e.key === "=") map.zoomAt(map.W / 2, map.H / 2, 1.3);
  if (e.key === "-") map.zoomAt(map.W / 2, map.H / 2, 1 / 1.3);
  if (e.code === "KeyN") { if (state.seek?.done) nextRound(); else showClue(); }
});

/* ---------- 시작 ---------- */
window.__geo = { map, state, guess, nextRound, showClue, setMode, hideAt: (name) => hideAt(CITIES.find((c) => c.name.en === name).id), startHunt, newSeekGame, CITIES }; // 디버그·녹화용
newSeekGame();
render();
