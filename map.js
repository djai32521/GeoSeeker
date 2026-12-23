/* 지오시커 — 캔버스 세계지도(등장방형 투영): 팬·줌·핀치·키보드 커서·마커·경로·핑 애니메이션 */
import { WORLD } from "./world.js";

const rad = Math.PI / 180;
export function haversine(a, b) {
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function bearing(a, b) {
  const y = Math.sin((b.lon - a.lon) * rad) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lon - a.lon) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}
// 대권(최단) 경로 위의 점들
export function greatCircle(a, b, n = 64) {
  const p1 = [a.lat * rad, a.lon * rad], p2 = [b.lat * rad, b.lon * rad];
  const d = haversine(a, b) / 6371; if (d < 1e-6) return [a, b];
  const out = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1[0]) * Math.cos(p1[1]) + B * Math.cos(p2[0]) * Math.cos(p2[1]);
    const y = A * Math.cos(p1[0]) * Math.sin(p1[1]) + B * Math.cos(p2[0]) * Math.sin(p2[1]);
    const z = A * Math.sin(p1[0]) + B * Math.sin(p2[0]);
    out.push({ lat: Math.atan2(z, Math.hypot(x, y)) / rad, lon: Math.atan2(y, x) / rad });
  }
  return out;
}
// 국가 판정(점-다각형)
export function countryAt(lat, lon) {
  for (const c of WORLD) for (const r of c.raw) {
    let inside = false;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) return c.n;
  }
  return null;
}

// 날짜변경선을 넘는 고리는 경도를 이어 붙임(그린 뒤 ±360 복사본으로 메움)
for (const c of WORLD) {
  c.raw = c.p;
  c.path = new Path2D();
  for (const r of c.p) {
    let off = 0, prev = r[0];
    for (let i = 0; i < r.length; i += 2) {
      let x = r[i] + off; if (x - prev > 180) { off -= 360; x -= 360; } else if (x - prev < -180) { off += 360; x += 360; }
      prev = x; i ? c.path.lineTo(x, r[i + 1]) : c.path.moveTo(x, r[i + 1]);
    }
    c.path.closePath();
  }
}

export class WorldMap {
  constructor(canvas, hooks = {}) {
    this.cv = canvas; this.g = canvas.getContext("2d"); this.hooks = hooks;
    this.view = { lon: 10, lat: 15, z: 3 }; this.markers = []; this.lines = []; this.pings = []; this.dots = []; this.cursor = null; this.highlight = null;
    this.dirty = true; this.pointers = new Map();
    this.resize(); new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.bind();
    const loop = (t) => { this.t = t / 1000; if (this.dirty || this.pings.length || this.animating) this.draw(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }
  resize() {
    const r = this.cv.parentElement.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
    this.W = r.width || 800; this.H = r.height || 450; this.cv.width = this.W * dpr; this.cv.height = this.H * dpr; this.dpr = dpr;
    this.minZ = Math.max(this.W / 360, this.H / 170); if (this.view.z < this.minZ) this.fit();
    this.clamp(); this.dirty = true;
  }
  fit() { this.animId = null; this.animating = false; this.view = { lon: 10, lat: 12, z: this.minZ }; this.clamp(); this.dirty = true; }
  clamp() { const v = this.view; v.z = Math.max(this.minZ, Math.min(60, v.z)); const hh = this.H / 2 / v.z; v.lat = Math.max(-85 + hh, Math.min(85 - hh, v.lat)); if (85 - hh < -85 + hh) v.lat = 0; v.lon = ((v.lon + 540) % 360) - 180; }
  toScreen(lat, lon) { const v = this.view; let dx = lon - v.lon; dx = ((dx + 540) % 360) - 180; return [this.W / 2 + dx * v.z, this.H / 2 - (lat - v.lat) * v.z]; }
  toGeo(x, y) { const v = this.view; let lon = v.lon + (x - this.W / 2) / v.z; lon = ((lon + 540) % 360) - 180; return { lat: v.lat - (y - this.H / 2) / v.z, lon }; }
  zoomAt(x, y, f) { const before = this.toGeo(x, y); this.view.z *= f; this.clamp(); const after = this.toGeo(x, y); this.view.lon += before.lon - after.lon; this.view.lat += before.lat - after.lat; this.clamp(); this.dirty = true; }
  flyTo(lat, lon, z, ms = 900) {
    const a = { ...this.view }, b = { lat, lon, z: z ?? a.z }; let dl = b.lon - a.lon; dl = ((dl + 540) % 360) - 180;
    const t0 = performance.now(), id = (this.animId = {}); this.animating = true;
    const step = () => { if (this.animId !== id) return; const k = Math.min(1, (performance.now() - t0) / ms), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      this.view = { lat: a.lat + (b.lat - a.lat) * e, lon: a.lon + dl * e, z: a.z * Math.pow(b.z / a.z, e) }; this.clamp(); this.dirty = true;
      if (k < 1) setTimeout(step, 16); else this.animating = false; };
    step();
  }
  bind() {
    const cv = this.cv; let down = null, pinch = null;
    cv.addEventListener("pointerdown", (e) => { this.animId = null; cv.setPointerCapture(e.pointerId); this.pointers.set(e.pointerId, [e.offsetX, e.offsetY]); if (this.pointers.size === 1) down = { x: e.offsetX, y: e.offsetY, v: { ...this.view }, moved: 0 }; else { const [p, q] = [...this.pointers.values()]; pinch = { d: Math.hypot(p[0] - q[0], p[1] - q[1]), z: this.view.z }; down = null; } });
    cv.addEventListener("pointermove", (e) => {
      if (!this.pointers.has(e.pointerId)) { this.hover = [e.offsetX, e.offsetY]; if (this.dots.length) this.dirty = true; return; }
      this.pointers.set(e.pointerId, [e.offsetX, e.offsetY]);
      if (pinch && this.pointers.size === 2) { const [p, q] = [...this.pointers.values()], d = Math.hypot(p[0] - q[0], p[1] - q[1]); const f = (pinch.z * d) / pinch.d / this.view.z; this.zoomAt((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, f); return; }
      if (down) { const dx = e.offsetX - down.x, dy = e.offsetY - down.y; down.moved = Math.max(down.moved, Math.hypot(dx, dy)); if (down.moved > 4) { this.view.lon = down.v.lon - dx / this.view.z; this.view.lat = down.v.lat + dy / this.view.z; this.clamp(); this.dirty = true; cv.style.cursor = "grabbing"; } }
    });
    const up = (e) => { this.pointers.delete(e.pointerId); cv.style.cursor = ""; if (down && down.moved <= 4 && e.type === "pointerup") { const g = this.toGeo(e.offsetX, e.offsetY); this.hooks.click?.(g.lat, g.lon, e.offsetX, e.offsetY); } if (this.pointers.size < 2) pinch = null; down = null; };
    cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
    cv.addEventListener("wheel", (e) => { e.preventDefault(); this.zoomAt(e.offsetX, e.offsetY, e.deltaY < 0 ? 1.18 : 1 / 1.18); }, { passive: false });
  }
  /* 그리기 */
  draw() {
    this.dirty = false; const g = this.g, v = this.view, W = this.W, H = this.H, dpr = this.dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const oc = g.createLinearGradient(0, 0, 0, H); oc.addColorStop(0, "#0b2545"); oc.addColorStop(1, "#13315c"); g.fillStyle = oc; g.fillRect(0, 0, W, H);
    // 경위선
    g.strokeStyle = "rgba(141,169,196,.16)"; g.lineWidth = 1; g.beginPath();
    for (let lon = -180; lon < 180; lon += 30) { const [x] = this.toScreen(0, lon); g.moveTo(x, 0); g.lineTo(x, H); }
    for (let lat = -60; lat <= 60; lat += 30) { const [, y] = this.toScreen(lat, 0); g.moveTo(0, y); g.lineTo(W, y); }
    g.stroke();
    { const [, y] = this.toScreen(0, 0); g.strokeStyle = "rgba(250,204,21,.25)"; g.setLineDash([6, 6]); g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.setLineDash([]); }
    // 나라
    for (const k of [-360, 0, 360]) {
      const x0 = W / 2 + (-v.lon + k) * v.z; if (x0 + 200 * v.z < 0 || x0 - 200 * v.z > W) continue;
      g.setTransform(dpr * v.z, 0, 0, -dpr * v.z, dpr * x0, dpr * (H / 2 + v.lat * v.z));
      g.lineWidth = 0.9 / v.z; g.strokeStyle = "#8a7a5a";
      for (const c of WORLD) { g.fillStyle = c.n === this.highlight ? "#f4d58d" : c.n === "Antarctica" ? "#e8eef2" : "#eadfc8"; g.fill(c.path); g.stroke(c.path); }
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 도시 점(숨기 모드)
    for (const d of this.dots) { const [x, y] = this.toScreen(d.lat, d.lon); const hov = this.hover && Math.hypot(this.hover[0] - x, this.hover[1] - y) < 10; g.fillStyle = d.on ? "#f43f5e" : hov ? "#fbbf24" : "rgba(30,41,59,.75)"; g.beginPath(); g.arc(x, y, d.on ? 7 : hov ? 6 : 3.6, 0, 7); g.fill(); if (hov || d.on) { g.font = "700 13px system-ui"; g.fillStyle = "#0f172a"; g.strokeStyle = "#fff"; g.lineWidth = 3; g.strokeText(d.label, x + 9, y - 8); g.fillText(d.label, x + 9, y - 8); } }
    // 선
    for (const l of this.lines) {
      g.strokeStyle = l.color || "#fbbf24"; g.lineWidth = l.w || 2.5; g.setLineDash(l.dash || []); g.beginPath();
      let prev = null; for (const p of l.pts) { const [x, y] = this.toScreen(p.lat, p.lon); if (prev && Math.abs(x - prev) > W / 2) g.moveTo(x, y); else prev ? g.lineTo(x, y) : g.moveTo(x, y); prev = x; }
      g.stroke(); g.setLineDash([]);
    }
    // 핑
    const now = this.t || 0;
    this.pings = this.pings.filter((p) => now - p.t0 < p.dur);
    for (const p of this.pings) { const k = (now - p.t0) / p.dur, [x, y] = this.toScreen(p.lat, p.lon); for (let r = 0; r < 3; r++) { const kk = (k + r / 3) % 1; g.strokeStyle = `rgba(${p.rgb},${(1 - kk) * 0.9})`; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 6 + kk * (p.r || 60), 0, 7); g.stroke(); } }
    // 마커
    for (const m of this.markers) {
      const [x, y] = this.toScreen(m.lat, m.lon);
      if (m.type === "pin") { g.fillStyle = m.color; g.strokeStyle = "#fff"; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x, y); g.bezierCurveTo(x - 13, y - 16, x - 11, y - 32, x, y - 32); g.bezierCurveTo(x + 11, y - 32, x + 13, y - 16, x, y); g.fill(); g.stroke(); g.fillStyle = "#fff"; g.font = "800 13px system-ui"; g.textAlign = "center"; g.fillText(m.text || "", x, y - 17); g.textAlign = "start"; }
      else if (m.type === "emoji") { g.font = `${m.size || 30}px system-ui`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(m.text, x, y - (m.size || 30) * 0.45); g.textAlign = "start"; g.textBaseline = "alphabetic"; }
      if (m.label) { g.font = "800 14px system-ui"; const w = g.measureText(m.label).width; g.fillStyle = "rgba(15,23,42,.85)"; g.beginPath(); g.roundRect(x + 10, y - 50, w + 16, 24, 8); g.fill(); g.fillStyle = "#fff"; g.fillText(m.label, x + 18, y - 33); }
    }
    // 키보드 커서
    if (this.cursor) { const [x, y] = this.toScreen(this.cursor.lat, this.cursor.lon); g.strokeStyle = "#f43f5e"; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 14, 0, 7); g.moveTo(x - 22, y); g.lineTo(x - 6, y); g.moveTo(x + 6, y); g.lineTo(x + 22, y); g.moveTo(x, y - 22); g.lineTo(x, y - 6); g.moveTo(x, y + 6); g.lineTo(x, y + 22); g.stroke(); }
  }
  ping(lat, lon, rgb = "250,204,21", dur = 1.6, r = 60) { this.pings.push({ lat, lon, rgb, t0: this.t || 0, dur, r }); this.dirty = true; }
}
