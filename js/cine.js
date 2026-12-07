// Home opener: the live order book printed as a nautical chart.
// The sea is the book. Each contour is the dollar depth resting within ±N bps of mid: bids to port (left), asks to
// starboard (right), so a deeper book draws a wider sea. The red ring is the largest single liquidation the book
// absorbs. Soundings (the small italic figures) are cumulative dollars at that spot. A ping marks each fresh read.
import { usd, px, pct } from './fmt.js';

const BPS = [10, 25, 50, 100, 200, 500];
const BAND_LABEL = { 10: '0.1%', 25: '0.25%', 50: '0.5%', 100: '1%', 200: '2%', 500: '5%' };
const SQUASH = 0.9;
let raf = 0, t0 = 0, lastRisk = null, pingAt = -99, lastStamp = '';
let gl = null, prog = null, uni = {}, mouse = { x: 0, y: 0, on: false, px: 0, py: 0 };
const cur = { bid: new Float32Array(6), ask: new Float32Array(6), chunk: 0 };
const tgt = { bid: new Float32Array(6), ask: new Float32Array(6), chunk: 0, bidUsd: [], askUsd: [] };
const reduce = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function cineHtml(coin) {
  return `<section class="cine" aria-label="Keel">
    <canvas id="sea" aria-hidden="true"></canvas>
    <canvas id="rings" aria-hidden="true"></canvas>
    <div class="cine-frame" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
    <div class="cine-copy">
      <p class="cine-plate"><span>Chart No. 99901</span><span>Elysium</span><span>Soundings in U.S. dollars</span></p>
      <h1 class="cine-title"><span><span>Borrow against</span></span><span><span>what the book</span></span><span><span><em>can absorb.</em></span></span></h1>
      <p class="cine-lede">Put up HYPE, take USDC. Your limit is read from the live order book, and a liquidation only ever sells what that book can take.</p>
      <div class="cine-cta"><button class="btn blue" data-act="try">Open a loan</button><button class="btn ghost" data-act="how">Read the chart</button></div>
    </div>
    <div class="cine-probe" id="cineProbe" hidden></div>
    <p class="cine-note">This chart is the live ${coin} order book on Hyperliquid. Move over the water to take a sounding.</p>
    <dl class="cine-read" id="cineRead" aria-live="off"></dl>
  </section>`;
}

export function cineUpdate(coin, r) {
  lastRisk = r;
  const el = document.getElementById('cineRead'); if (!el) return;
  if (!r) { el.innerHTML = [['Max loan-to-value', '80%'], ['Liquidations', 'One chunk at a time'], ['Contracts', 'Open source'], ['Loan limits', 'Set by depth']].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join(''); return; }
  const b50 = r.bands.find(b => b.bps === 50);
  el.innerHTML = [
    [`${coin} mid`, px(r.mid)],
    ['Bids within 0.5%', b50 ? usd(b50.usd) : '—'],
    ['Largest single liquidation', usd(r.chunk)],
    ['LTV on a $1M loan', pct(r.at(1e6).ltv)],
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  // targets for the chart
  const bands = r.bands, max = Math.max(1, ...bands.map(b => Math.max(b.usd || 0, b.ask || 0)));
  const rad = v => 0.13 + 0.87 * Math.sqrt(Math.max(0, v) / max);
  bands.forEach((b, i) => { if (i < 6) { tgt.bid[i] = rad(b.usd); tgt.ask[i] = rad(b.ask); } });
  for (let i = 1; i < 6; i++) { tgt.bid[i] = Math.max(tgt.bid[i], tgt.bid[i - 1] + 0.012); tgt.ask[i] = Math.max(tgt.ask[i], tgt.ask[i - 1] + 0.012); }
  tgt.chunk = rad(r.chunk); tgt.bidUsd = bands.map(b => b.usd || 0); tgt.askUsd = bands.map(b => b.ask || 0);
  const stamp = bands.map(b => Math.round(b.usd)).join();
  if (stamp !== lastStamp) { lastStamp = stamp; pingAt = performance.now() / 1000; }
}

/* ---------- geometry shared by the shader and the overlay ---------- */
function geom(W, H) {
  const narrow = W < 820;
  if (narrow) { const R = Math.min(W * 0.42, 230); return { cx: W * 0.5, cy: 84 + R * SQUASH * 1.15, R, narrow }; }
  const cx = W * 0.67 + mouse.px * 10, cy = H * 0.46 + mouse.py * 8;
  return { cx, cy, R: Math.min(W * 0.33, H * 0.43), narrow };
}
const sstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// what the lead line reads at a screen point: side, distance from mid in bps, cumulative dollars
function soundAt(x, y, g) {
  const qx = (x - g.cx) / g.R, qy = (y - g.cy) / (g.R * SQUASH), r = Math.hypot(qx, qy);
  const side = sstep(-0.35, 0.35, qx / (r + 1e-4));
  let prev = 0, pb = 0, pu = 0;
  for (let i = 0; i < 6; i++) {
    const Ri = cur.bid[i] + (cur.ask[i] - cur.bid[i]) * side;
    const u = side < 0.5 ? (tgt.bidUsd[i] || 0) : (tgt.askUsd[i] || 0);
    if (r <= Ri) { const k = (r - prev) / Math.max(1e-6, Ri - prev); return { sea: true, ask: side >= 0.5, bps: pb + (BPS[i] - pb) * k, usd: pu + (u - pu) * k }; }
    prev = Ri; pb = BPS[i]; pu = u;
  }
  return { sea: false };
}

/* ---------- WebGL sea ---------- */
const VS = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;
const FS = `#version 300 es
precision highp float;
out vec4 o;
uniform vec2 uC; uniform float uR, uT, uPing, uChunk, uDpr;
uniform float uBid[6]; uniform float uAsk[6];
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 4; i++){ s += a * noise(p); p = p * 2.03 + 11.7; a *= .5; } return s; }
vec3 tint(float i){
  if (i < .5) return vec3(.557, .941, .847);
  if (i < 1.5) return vec3(.333, .788, .706);
  if (i < 2.5) return vec3(.180, .616, .549);
  if (i < 3.5) return vec3(.106, .447, .396);
  if (i < 4.5) return vec3(.067, .302, .271);
  if (i < 5.5) return vec3(.043, .188, .169);
  return vec3(.012, .059, .051);
}
void main(){
  vec2 px = gl_FragCoord.xy;
  vec2 p = (px - uC) / uR; p.y /= ${SQUASH.toFixed(2)};
  vec2 w = vec2(fbm(p * 1.7 + uT * .018), fbm(p * 1.7 + 7.3 - uT * .015)) - .5;
  vec2 q = p + .2 * w;
  float r = length(q);
  float side = smoothstep(-.35, .35, q.x / (r + 1e-4));
  float d = 6., prev = 0.; bool hit = false;
  for (int i = 0; i < 6; i++){
    float Ri = mix(uBid[i], uAsk[i], side);
    if (!hit && r <= Ri){ d = float(i) + (r - prev) / max(1e-5, Ri - prev); hit = true; }
    if (!hit) prev = Ri;
  }
  if (!hit) d = 6. + (r - prev) * 5.;
  float fw = max(fwidth(d), 1e-4);
  float fi = floor(d), ff = fract(d);
  vec3 col = mix(tint(fi), tint(fi + 1.), smoothstep(1. - fw * 1.5, 1., ff));
  // water: a little relief and finer contours between the bands
  if (d < 6.){
    float h = fbm(q * 5. + 3.1);
    col *= .965 + .07 * h;
    float m = abs(fract(d * 4. + .5) - .5) / (fw * 4.);
    col = mix(col, vec3(1.), (1. - smoothstep(0., 1.1, m)) * .13);
  } else {
    // land: faint brown topography
    float h = fbm(p * 2.4 + 20.);
    float fh = max(fwidth(h * 11.), 1e-4);
    float t = abs(fract(h * 11. + .5) - .5) / fh;
    float fade = smoothstep(6., 6.6, d);
    col = mix(col, vec3(.18, .50, .44), (1. - smoothstep(0., 1.2, t)) * .16 * fade);
    col = mix(col, vec3(.05, .20, .18), (1. - fade) * .55);
  }
  // each deeper layer sits under the one above it: a soft printed shadow just inside every contour
  if (d < 6.) col *= 1. - .2 * exp(-((1. - ff) / fw) / (9. * uDpr));
  // band contours and the coastline
  float e = abs(ff - .5) ; e = (.5 - e) / fw;
  float line = 1. - smoothstep(.0, 1.2 * uDpr, e);
  if (d > .5 && d < 6.5) col = mix(col, d > 5.5 ? vec3(.36, .80, .72) : vec3(.012, .059, .051), line * (d > 5.5 ? .9 : .5));
  // largest single liquidation: red dashed ring
  float a = atan(q.y, q.x);
  float cw = abs(r - uChunk) * uR;
  float dash = step(.5, fract(a * 9.5 + uT * .05));
  col = mix(col, vec3(.929, .439, .533), (1. - smoothstep(.8 * uDpr, 1.9 * uDpr, cw)) * dash * step(.001, uChunk));
  // ping
  if (uPing >= 0. && uPing < 1.){
    float pr = abs(length(p) - uPing * 1.25) * uR;
    col = mix(col, vec3(1.), (1. - smoothstep(0., 2.2 * uDpr, pr)) * (1. - uPing) * .7 * step(d, 6.2));
  }
  // graticule and paper grain
  vec2 gcell = abs(fract(px / (96. * uDpr)) - .5);
  float grat = 1. - smoothstep(0., .9 / 96., min(.5 - gcell.x, .5 - gcell.y));
  col = mix(col, vec3(.592, .988, .894), grat * .045);
  col += (hash(px + fract(uT)) - .5) * .022;
  o = vec4(col, 1.);
}`;
function initGL(c) {
  gl = c.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl) return false;
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
  try {
    prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (e) { console.warn('chart shader', e); gl = null; return false; }
  gl.useProgram(prog);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  for (const k of ['uC', 'uR', 'uT', 'uPing', 'uChunk', 'uDpr', 'uBid', 'uAsk']) uni[k] = gl.getUniformLocation(prog, k);
  return true;
}

export function startCine() {
  const sea = document.getElementById('sea'), c = document.getElementById('rings'); if (!c || !sea) return;
  cancelAnimationFrame(raf); t0 = performance.now(); pingAt = -99;
  if (!tgt.bidUsd.length) BPS.forEach((_, i) => { tgt.bid[i] = tgt.ask[i] = 0.2 + 0.13 * i; });
  for (let i = 0; i < 6; i++) { cur.bid[i] = tgt.bid[i] * 0.45; cur.ask[i] = tgt.ask[i] * 0.45; }   // opens part-way, then spreads to the live depth
  cur.chunk = 0;
  const ok = initGL(sea);
  sea.closest('.cine').classList.toggle('no-gl', !ok);
  const host = sea.closest('.cine'), probe = document.getElementById('cineProbe');
  host.addEventListener('pointermove', e => {
    const b = host.getBoundingClientRect(); mouse.x = e.clientX - b.left; mouse.y = e.clientY - b.top; mouse.on = e.pointerType !== 'touch';
  });
  host.addEventListener('pointerleave', () => { mouse.on = false; probe.hidden = true; });
  const still = reduce();
  let seen = true, n = 0, last = performance.now();
  new IntersectionObserver(es => { seen = es[0].isIntersecting; }).observe(host);
  const frame = now => {
    if (!document.body.contains(c)) return;
    if (!seen || document.hidden) { raf = requestAnimationFrame(frame); return; }
    const t = (now - t0) / 1000;
    const k = still ? 1 : 1 - Math.exp(-Math.min(1.5, (now - last) / 1000) * 3.2); last = now;
    for (let i = 0; i < 6; i++) { cur.bid[i] += (tgt.bid[i] - cur.bid[i]) * k; cur.ask[i] += (tgt.ask[i] - cur.ask[i]) * k; }
    cur.chunk += (tgt.chunk - cur.chunk) * k;
    const W = c.clientWidth, H = c.clientHeight;
    if (!still) { mouse.px += ((mouse.on ? (mouse.x / W - 0.5) : 0) - mouse.px) * 0.04; mouse.py += ((mouse.on ? (mouse.y / H - 0.5) : 0) - mouse.py) * 0.04; }
    const g = geom(W, H);
    if (gl && (n++ % 2 === 0)) drawSea(sea, g, t, now / 1000);
    drawOverlay(c, g, t, probe);
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
}

function drawSea(c, g, t, nowS) {
  const dpr = Math.min(1.5, devicePixelRatio || 1), W = c.clientWidth, H = c.clientHeight;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  gl.viewport(0, 0, c.width, c.height);
  gl.uniform2f(uni.uC, g.cx * dpr, (H - g.cy) * dpr); gl.uniform1f(uni.uR, g.R * dpr); gl.uniform1f(uni.uT, t); gl.uniform1f(uni.uDpr, dpr);
  gl.uniform1f(uni.uPing, (nowS - pingAt) / 2.6); gl.uniform1f(uni.uChunk, lastRisk ? cur.chunk : 0);
  gl.uniform1fv(uni.uBid, cur.bid); gl.uniform1fv(uni.uAsk, cur.ask);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

// fixed sounding positions (unit disc), so figures stay put like on a printed chart
const SPOTS = Array.from({ length: 46 }, (_, i) => { const a = i * 2.39996 + 0.6, r = 0.16 + 0.8 * Math.sqrt((i + 0.5) / 46); return [Math.cos(a) * r, Math.sin(a) * r]; });
const short = v => (v >= 1e9 ? (v / 1e9).toFixed(1) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M' : v >= 1e3 ? Math.round(v / 1e3) + 'K' : Math.round(v) + '');

function drawOverlay(c, g, t, probe) {
  const dpr = Math.min(2, devicePixelRatio || 1), W = c.clientWidth, H = c.clientHeight;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, W, H);
  const INK = '#e8f6f1', DARK = '#03110e', MAG = '#ed7088', SERIF = '"Fraunces", Georgia, serif', MONO = '"JetBrains Mono", ui-monospace, monospace';
  const fade = Math.min(1, Math.max(0, (t - 0.9) / 0.8));
  const live = !!lastRisk;

  // soundings
  if (live) {
    x.textAlign = 'center'; x.textBaseline = 'middle';
    SPOTS.forEach(([sx, sy], i) => {
      const X = g.cx + sx * g.R * 1.02, Y = g.cy + sy * g.R * SQUASH * 1.02;
      if (X < 8 || X > W - 8 || Y < 70 || Y > H - 70) return;
      const s = soundAt(X, Y, g); if (!s.sea || s.usd < 1) return;
      const deep = s.bps < 55;
      x.globalAlpha = fade * (deep ? 0.8 : 0.62); x.fillStyle = deep ? DARK : INK;
      x.font = `italic 400 ${g.narrow ? 10.5 : 12}px ${SERIF}`;
      x.fillText(short(s.usd), X, Y);
    });
    x.globalAlpha = 1;
  }

  // band labels along a bearing on the bid side
  if (live && !g.narrow) {
    let lastY = 1e9; const ang = -Math.PI * 0.7;   // up-left in screen space, clear of the title
    x.font = `500 10.5px ${MONO}`; x.textBaseline = 'middle';
    lastRisk.bands.forEach((b, i) => {
      if (i > 5) return;
      const X = g.cx + Math.cos(ang) * cur.bid[i] * g.R, Y = g.cy + Math.sin(ang) * cur.bid[i] * g.R * SQUASH;
      if (lastY - Y < 22 || g.cy - Y < 30) return; lastY = Y;
      const txt = `±${BAND_LABEL[b.bps] || b.bps + 'bp'}  ${usd(b.usd)}`, w = x.measureText(txt).width + 12;
      x.globalAlpha = fade; x.fillStyle = 'rgba(3,15,13,.92)'; x.fillRect(X - w / 2, Y - 9, w, 18);
      x.strokeStyle = '#2f6a5f'; x.lineWidth = 0.75; x.strokeRect(X - w / 2 + 0.5, Y - 8.5, w - 1, 17);
      x.fillStyle = INK; x.textAlign = 'center'; x.fillText(txt, X, Y + 0.5);
    });
    // max liquidation label
    if (lastRisk.chunk && cur.chunk > 0.02) {
      const a2 = -Math.PI * 0.3, X = g.cx + Math.cos(a2) * cur.chunk * g.R, Y = g.cy + Math.sin(a2) * cur.chunk * g.R * SQUASH;
      const txt = `largest single liquidation  ${usd(lastRisk.chunk)}`, w = x.measureText(txt).width + 14;
      x.strokeStyle = MAG; x.lineWidth = 1; x.beginPath(); x.moveTo(X, Y); x.lineTo(X + 34, Y - 30); x.stroke();
      x.fillStyle = MAG; x.fillRect(X + 34, Y - 40, w, 20); x.fillStyle = DARK; x.textAlign = 'left'; x.fillText(txt, X + 41, Y - 29.5);
    }
    x.globalAlpha = 1;
  }

  // mid: the plumb mark
  const d = Math.min(1, t / 0.5);
  x.strokeStyle = DARK; x.lineWidth = 1.2; x.beginPath(); x.arc(g.cx, g.cy, 9 * d, 0, Math.PI * 2); x.stroke();
  x.beginPath(); x.moveTo(g.cx - 14 * d, g.cy); x.lineTo(g.cx + 14 * d, g.cy); x.moveTo(g.cx, g.cy - 14 * d); x.lineTo(g.cx, g.cy + 14 * d); x.stroke();
  x.fillStyle = MAG; x.beginPath(); x.arc(g.cx, g.cy, 3 * d, 0, Math.PI * 2); x.fill();
  if (live && !g.narrow) {
    x.globalAlpha = fade; x.font = `italic 500 13px ${SERIF}`; x.fillStyle = DARK; x.textAlign = 'center'; x.textBaseline = 'alphabetic';
    x.fillText(`mid ${px(lastRisk.mid)}`, g.cx, g.cy - 20);
    x.font = `500 10px ${MONO}`; x.globalAlpha = fade * 0.85;
    x.fillText('BIDS', g.cx - 0.085 * g.R - 18, g.cy + 28); x.fillText('ASKS', g.cx + 0.085 * g.R + 18, g.cy + 28);
    x.globalAlpha = 1;
  }

  // compass rose
  if (!g.narrow) rose(x, W - 104, 150, 44, t, INK, MAG, SERIF);

  // the lead line under the pointer
  if (mouse.on && live) {
    const s = soundAt(mouse.x, mouse.y, g);
    if (s.sea) {
      x.strokeStyle = MAG; x.lineWidth = 1; x.setLineDash([3, 4]);
      x.beginPath(); x.moveTo(g.cx, g.cy); x.lineTo(mouse.x, mouse.y); x.stroke(); x.setLineDash([]);
      x.beginPath(); x.arc(mouse.x, mouse.y, 5, 0, Math.PI * 2); x.stroke();
      probe.hidden = false;
      probe.style.transform = `translate(${Math.min(W - 230, mouse.x + 16)}px,${Math.max(80, mouse.y - 58)}px)`;
      probe.innerHTML = `<small>Sounding · ${s.ask ? 'asks' : 'bids'}</small><b>${usd(s.usd)}</b><span>within ${(s.bps / 100).toFixed(2)}% of mid</span>`;
    } else probe.hidden = true;
  }
}

function rose(x, cx, cy, R, t, INK, MAG, SERIF) {
  x.save(); x.translate(cx, cy); x.rotate(Math.sin(t * 0.25) * 0.035 + mouse.px * 0.25);
  x.strokeStyle = INK; x.fillStyle = INK; x.lineWidth = 0.8; x.globalAlpha = 0.75;
  x.beginPath(); x.arc(0, 0, R, 0, Math.PI * 2); x.stroke(); x.beginPath(); x.arc(0, 0, R * 0.8, 0, Math.PI * 2); x.stroke();
  for (let i = 0; i < 72; i++) { const a = i * Math.PI / 36, l = i % 9 === 0 ? 9 : i % 3 === 0 ? 6 : 3; x.beginPath(); x.moveTo(Math.cos(a) * R, Math.sin(a) * R); x.lineTo(Math.cos(a) * (R - l), Math.sin(a) * (R - l)); x.stroke(); }
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4 - Math.PI / 2, L = i % 2 ? R * 0.42 : R * 0.76, wd = i % 2 ? 0.14 : 0.16;
    x.beginPath(); x.moveTo(Math.cos(a) * L, Math.sin(a) * L); x.lineTo(Math.cos(a + Math.PI / 2) * R * wd, Math.sin(a + Math.PI / 2) * R * wd); x.lineTo(0, 0); x.closePath();
    x.fillStyle = i === 0 ? MAG : INK; x.globalAlpha = i === 0 ? 0.95 : 0.8; x.fill();
    x.beginPath(); x.moveTo(Math.cos(a) * L, Math.sin(a) * L); x.lineTo(Math.cos(a - Math.PI / 2) * R * wd, Math.sin(a - Math.PI / 2) * R * wd); x.lineTo(0, 0); x.closePath(); x.globalAlpha = 0.75; x.strokeStyle = INK; x.stroke();
  }
  x.globalAlpha = 0.9; x.fillStyle = INK; x.font = `italic 500 13px ${SERIF}`; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText('N', 0, -R - 11);
  x.restore();
}
