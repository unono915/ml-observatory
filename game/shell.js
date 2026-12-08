// 예측 관측소 shell: draws the observatory logbook, the plot and the controls over the shared rules.
import { playCue } from './sound.js';
import { createTutorial } from './tutorial.mjs';
import presentation from './presentation.js';

const playTime = window.GAPlayTime ?? (() => performance.now());
const $ = (selector) => document.querySelector(selector);
const at = (id) => document.getElementById(id);
const stage = at('stage');
const kernel = window.GAKernel(window.GAME_RULES);
const G = kernel.api;
const { config, meta } = kernel.def;
const params = new URLSearchParams(location.search);
const seed = (Number(params.get('seed')) >>> 0) || 1;
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const fast = params.has('fast');
const LOCALES = ['ko', 'en'];
const dictionaries = {};
const langCode = () => params.get('lang') === 'en' ? 'en' : 'ko';
let lang = langCode();
let paused = false;
let sound = false;
let tutorial;
let guideOpen = false;
let palette;
let revealAt = -10000;
let feedback = null;
let missesAt = -10000;
let drag = null;
let lastPaint = 0;
let runs = 0;

window.__GA__ = G;
window.__GA_READY__ = false;

const t = (key, values = {}) => (dictionaries[lang][key] ?? key).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
const content = (id, value) => { if (at(id).textContent !== value) at(id).textContent = value; };
const tutorialStrings = () => ({ ...dictionaries[lang], goal: t('goal', kernel.S) });
const fmt = (v, digits = 1) => v >= config.curveCap ? '999+' : Number(v).toFixed(digits);
const pct = (v) => Math.round(v * 100);
const round = () => meta.current(kernel.S);

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// ---------------- page and plot geometry ----------------
// The canvas covers the whole stage; the chart is painted into the box that #plot-area reserves.
function frame() {
  const canvas = at('plot');
  const page = canvas.getBoundingClientRect();
  const slot = at('plot-area').getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(320, Math.round(page.width)), h = Math.max(240, Math.round(page.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const left = slot.left - page.left, top = slot.top - page.top;
  const pad = { l: 64, r: 20, t: 14, b: 52 };
  return { canvas, dpr, w, h, card: { x: left, y: top, w: slot.width, h: slot.height },
    x0: left + pad.l, y0: top + pad.t, x1: left + slot.width - pad.r, y1: top + slot.height - pad.b };
}
function scales(R, f) {
  if (R.kind === 'reg') {
    const [a, b] = R.xr, [c, d] = R.yr;
    return {
      sx: (x) => f.x0 + (x - a) / (b - a) * (f.x1 - f.x0), sy: (y) => f.y1 - (y - c) / (d - c) * (f.y1 - f.y0),
      ix: (px) => a + (px - f.x0) / (f.x1 - f.x0) * (b - a), iy: (py) => c + (f.y1 - py) / (f.y1 - f.y0) * (d - c),
      xr: R.xr, yr: R.yr,
    };
  }
  return {
    sx: (u) => f.x0 + u * (f.x1 - f.x0), sy: (v) => f.y1 - v * (f.y1 - f.y0),
    ix: (px) => (px - f.x0) / (f.x1 - f.x0), iy: (py) => (f.y1 - py) / (f.y1 - f.y0),
    xr: R.x1r, yr: R.x2r,
  };
}

// Canvas type comes from the pack's tokens.
function canvasFont(token) {
  const root = getComputedStyle(document.documentElement);
  const size = root.getPropertyValue(token).trim();
  const family = getComputedStyle(document.body).fontFamily;
  return `${size} ${family}`;
}

function axes(ctx, f, s, R) {
  const copy = dictionaries[lang];
  ctx.strokeStyle = palette.ink; ctx.fillStyle = palette.ink; ctx.lineWidth = 1.2;
  ctx.font = canvasFont('--ga-type-body');
  ctx.beginPath(); ctx.moveTo(f.x0, f.y0); ctx.lineTo(f.x0, f.y1); ctx.lineTo(f.x1, f.y1); ctx.stroke();
  const ticks = 5;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let i = 0; i <= ticks; i++) {
    const v = s.xr[0] + (s.xr[1] - s.xr[0]) * i / ticks;
    const px = f.x0 + (f.x1 - f.x0) * i / ticks;
    ctx.globalAlpha = .18; ctx.beginPath(); ctx.moveTo(px, f.y0); ctx.lineTo(px, f.y1); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillText(String(Math.round(v * 10) / 10), px, f.y1 + 6);
  }
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let i = 0; i <= ticks; i++) {
    const v = s.yr[0] + (s.yr[1] - s.yr[0]) * i / ticks;
    const py = f.y1 - (f.y1 - f.y0) * i / ticks;
    ctx.globalAlpha = .18; ctx.beginPath(); ctx.moveTo(f.x0, py); ctx.lineTo(f.x1, py); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillText(String(Math.round(v * 10) / 10), f.x0 - 8, py);
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  ctx.fillText(copy['x.' + R.key], (f.x0 + f.x1) / 2, f.card.y + f.card.h - 4);
  ctx.save(); ctx.translate(f.card.x + 14, (f.y0 + f.y1) / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = 'middle';
  ctx.fillText(copy['y.' + R.key], 0, 0); ctx.restore();
}

function dot(ctx, x, y, r, fill, stroke, hollow) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
  if (hollow) { ctx.fillStyle = palette.surface; ctx.fill(); ctx.lineWidth = 2.4; ctx.strokeStyle = stroke; ctx.stroke(); }
  else { ctx.fillStyle = fill; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = palette.ink; ctx.stroke(); }
}
function tri(ctx, x, y, r, fill, hollow) {
  ctx.beginPath(); ctx.moveTo(x, y - r * 1.15); ctx.lineTo(x + r, y + r * .75); ctx.lineTo(x - r, y + r * .75); ctx.closePath();
  if (hollow) { ctx.fillStyle = palette.surface; ctx.fill(); ctx.lineWidth = 2.4; ctx.strokeStyle = fill; ctx.stroke(); }
  else { ctx.fillStyle = fill; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = palette.ink; ctx.stroke(); }
}
function handle(ctx, x, y, pulse) {
  ctx.beginPath(); ctx.arc(x, y, 9 + pulse * 2, 0, Math.PI * 2);
  ctx.fillStyle = palette.surface; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = palette.accent; ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fillStyle = palette.accent; ctx.fill();
}

function regHandles(R, s) {
  const [a, b] = R.xr;
  return [a + (b - a) * .2, a + (b - a) * .8].map((x) => ({ x, y: meta.lineAt(R, x), px: s.sx(x), py: s.sy(meta.lineAt(R, x)) }));
}
function clsGeometry(R, s) {
  const [nx, ny] = meta.normalOf(R);
  const d = R.o * config.offsetStep;
  const cx = .5 + nx * d, cy = .5 + ny * d;
  const tx = -ny, ty = nx, sign = meta.rainSign(R);
  return { nx, ny, cx, cy, tx, ty, rx: nx * sign, ry: ny * sign,
    center: { px: s.sx(cx), py: s.sy(cy) },
    spin: { px: s.sx(cx + tx * .32), py: s.sy(cy + ty * .32) } };
}

// Displayed values ease toward the rules' values so every change is seen moving.
let shown = null, lastTween = 0;
function tween(R, now, still) {
  const target = { key: R.key, k: R.k ?? 0, m: R.m ?? 0, a: R.a ?? 0, o: R.o ?? 0, curve: R.model === 'curve' ? 1 : 0 };
  if (!shown || still) {
    const slide = shown && shown.key !== R.key && !still ? 1 : 0;
    shown = { ...target, slide: shown ? slide : 0 };
    lastTween = now;
    return shown;
  }
  if (shown.key !== R.key) shown = { ...target, slide: 1 };
  const dt = Math.max(0, Math.min(100, now - lastTween));
  lastTween = now;
  const ease = 1 - Math.exp(-dt / 55);
  shown.k += (target.k - shown.k) * ease;
  shown.m += (target.m - shown.m) * ease;
  shown.a += ((((target.a - shown.a) % 36) + 54) % 36 - 18) * ease;
  shown.o += (target.o - shown.o) * ease;
  shown.curve += (target.curve - shown.curve) * ease;
  shown.slide *= 1 - Math.min(1, dt / 90);
  for (const key of ['k', 'm', 'o', 'curve']) if (Math.abs(target[key] - shown[key]) < 1e-3) shown[key] = target[key];
  if (Math.abs(((target.a - shown.a) % 36 + 36) % 36) < 1e-3) shown.a = target.a;
  if (shown.slide < 1e-3) shown.slide = 0;
  return shown;
}

// The page: paper, ruled lines and weather doodles drifting across the top margin.
function paintPage(ctx, f, now, still, status) {
  ctx.fillStyle = palette.surface; ctx.fillRect(0, 0, f.w, f.h);
  if (status !== 'playing') {
    ctx.globalAlpha = .12; ctx.fillStyle = status === 'won' ? palette.success : palette.danger;
    ctx.fillRect(0, 0, f.w, f.h); ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = palette.ink; ctx.lineWidth = 1; ctx.globalAlpha = .07;
  for (let y = 32; y < f.h; y += 32) { ctx.beginPath(); ctx.moveTo(0, y + .5); ctx.lineTo(f.w, y + .5); ctx.stroke(); }
  ctx.globalAlpha = 1;
  // Clouds follow the page clock so paired captures agree; the scene freezes them when still.
  const t = still ? 0 : performance.now() / 1000;
  const clouds = [[.05, 46, 1.1, 26], [.33, 30, .8, 34], [.58, 58, 1.25, 22], [.8, 36, .95, 30], [.97, 64, 1.05, 28]];
  for (const [start, y, size, speed] of clouds) {
    const span = f.w + 360;
    const x = ((start * span + t * speed) % span) - 180;
    cloud(ctx, x, y, size);
  }
}
function cloud(ctx, x, y, size) {
  ctx.save(); ctx.translate(x, y); ctx.scale(size, size);
  ctx.beginPath();
  ctx.arc(0, 10, 22, Math.PI * .5, Math.PI * 1.5);
  ctx.arc(26, -8, 26, Math.PI, Math.PI * 1.85);
  ctx.arc(62, 0, 20, Math.PI * 1.3, Math.PI * .1);
  ctx.arc(70, 22, 10, Math.PI * 1.5, Math.PI * .5);
  ctx.closePath();
  ctx.globalAlpha = .55; ctx.fillStyle = palette.sky; ctx.fill();
  ctx.globalAlpha = .45; ctx.lineWidth = 2 / size; ctx.strokeStyle = palette.ink; ctx.stroke();
  ctx.restore(); ctx.globalAlpha = 1;
}
// Seal stamped on the chart when the run ends: a ring and tick for certification, a cross for a miss.
function stamp(ctx, f, status) {
  const x = f.x0 + 70, y = f.y0 + 70, r = 52;
  ctx.save(); ctx.translate(x, y); ctx.rotate(-.18);
  ctx.lineWidth = 7; ctx.strokeStyle = status === 'won' ? palette.success : palette.danger;
  ctx.globalAlpha = .9;
  if (status === 'won') {
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-24, 2); ctx.lineTo(-6, 22); ctx.lineTo(28, -20); ctx.stroke();
  } else {
    ctx.strokeRect(-r, -r, r * 2, r * 2);
    ctx.beginPath(); ctx.moveTo(-26, -26); ctx.lineTo(26, 26); ctx.moveTo(26, -26); ctx.lineTo(-26, 26); ctx.stroke();
  }
  ctx.restore();
}

// The chart's title and legend are painted on the card itself, in the slots the caption reserves.
function paintCaption(ctx) {
  for (const [id, token, align] of [['plot-title', '--ga-type-label', 'left'], ['legend', '--ga-type-readable', 'right'], ['axis-note', '--ga-type-readable', 'left']]) {
    const el = at(id), r = el.getBoundingClientRect();
    if (!r.width || el.hidden) continue;
    ctx.font = canvasFont(token); ctx.fillStyle = palette.ink;
    ctx.textAlign = align; ctx.textBaseline = 'middle';
    ctx.fillText(el.textContent, align === 'left' ? r.left : r.right, r.top + r.height / 2);
  }
}

function paintPlot(now = 0) {
  if (!palette || !kernel.S) return;
  const S = kernel.S, R = round();
  const status = G.status();
  const f = frame(), s = scales(R, f);
  const ctx = f.canvas.getContext('2d');
  ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
  const still = motion.matches || fast;
  paintPage(ctx, f, now, still, status);
  // Chart card
  ctx.fillStyle = palette.surface; ctx.fillRect(f.card.x, f.card.y, f.card.w, f.card.h);
  ctx.lineWidth = 2; ctx.strokeStyle = palette.ink; ctx.strokeRect(f.card.x + 1, f.card.y + 1, f.card.w - 2, f.card.h - 2);
  paintCaption(ctx);
  const D = tween(R, now, still);
  const Rd = { ...R, k: D.k, m: D.m, a: D.a, o: D.o };
  const pulse = still ? 0 : (Math.sin(now / 420) + 1) / 2;
  const revealed = S.phase === 'reveal';
  const grow = revealed ? Math.min(1, still ? 1 : (now - revealAt) / 500) : 0;
  // 'Show misses' rings the days the model gets wrong for a moment (held while still).
  const ringing = still ? feedback?.key === 'waited' && feedback.round === S.round : now - missesAt < 2600;
  const ring = (x, y) => {
    ctx.strokeStyle = palette.danger; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(x, y, 13 + (still ? 0 : 3 * Math.sin((now - missesAt) / 110)), 0, Math.PI * 2); ctx.stroke();
  };
  ctx.save(); ctx.beginPath(); ctx.rect(f.x0, f.y0, f.x1 - f.x0, f.y1 - f.y0); ctx.clip();
  ctx.translate(D.slide * 60, 0); ctx.globalAlpha = 1 - D.slide * .8;
  const base = ctx.globalAlpha;
  if (R.kind === 'reg') {
    const clampY = (y) => Math.max(R.yr[0] - 50, Math.min(R.yr[1] + 50, y));
    const path = (fn) => {
      ctx.beginPath();
      for (let i = 0; i <= 160; i++) {
        const x = R.xr[0] + (R.xr[1] - R.xr[0]) * i / 160;
        const y = clampY(fn(x));
        i ? ctx.lineTo(s.sx(x), s.sy(y)) : ctx.moveTo(s.sx(x), s.sy(y));
      }
      ctx.stroke();
    };
    ctx.lineWidth = 3;
    if (D.curve < 1) { ctx.globalAlpha = base * (1 - D.curve); ctx.strokeStyle = palette.ink; path((x) => meta.lineAt(Rd, x)); }
    if (D.curve > 0) {
      ctx.globalAlpha = base * D.curve; ctx.strokeStyle = palette.danger; ctx.setLineDash([8, 5]);
      path((x) => meta.curveAt(Rd, x)); ctx.setLineDash([]);
    }
    ctx.globalAlpha = base;
    const fit = (x) => clampY(D.curve >= .5 ? meta.curveAt(Rd, x) : meta.lineAt(Rd, x));
    const gaps = (pts, color) => {
      ctx.strokeStyle = color; ctx.lineWidth = 1.8; ctx.setLineDash([3, 3]);
      for (const [x, y] of pts) { ctx.beginPath(); ctx.moveTo(s.sx(x), s.sy(y)); ctx.lineTo(s.sx(x), s.sy(fit(x))); ctx.stroke(); }
      ctx.setLineDash([]);
    };
    gaps(R.train, palette.mid);
    if (revealed) gaps(R.test, palette.danger);
    for (const [x, y] of R.train) dot(ctx, s.sx(x), s.sy(y), 6, palette.ink);
    if (ringing) {
      // In regression a miss is a day far from the line: ring the three largest gaps.
      const pts = revealed ? [...R.train, ...R.test] : R.train;
      [...pts].sort((p, q) => Math.abs(q[1] - fit(q[0])) - Math.abs(p[1] - fit(p[0])))
        .slice(0, 3).forEach(([x, y]) => ring(s.sx(x), s.sy(y)));
    }
    if (revealed) for (const [x, y] of R.test) dot(ctx, s.sx(x), s.sy(y), 7 * grow + .1, null, palette.danger, true);
    ctx.restore();
    if (!revealed && R.model === 'line' && status === 'playing') for (const h of regHandles(Rd, s)) handle(ctx, h.px, h.py, pulse);
  } else {
    const cols = 48, rows = 32, cw = (f.x1 - f.x0) / cols, ch = (f.y1 - f.y0) / rows;
    const shade = (model, alpha) => {
      if (alpha <= 0) return;
      ctx.fillStyle = palette.accent; ctx.globalAlpha = base * .17 * alpha;
      const Rm = { ...Rd, model };
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
        const u = (i + .5) / cols, v = 1 - (j + .5) / rows;
        if (meta.predictCls(Rm, [u, v])) ctx.fillRect(f.x0 + i * cw, f.y0 + j * ch, cw + .5, ch + .5);
      }
    };
    shade('line', 1 - D.curve);
    shade('curve', D.curve);
    ctx.globalAlpha = base;
    const g = clsGeometry(Rd, s);
    if (D.curve < 1) {
      ctx.globalAlpha = base * (1 - D.curve);
      ctx.strokeStyle = palette.ink; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(s.sx(g.cx - g.tx * 2), s.sy(g.cy - g.ty * 2)); ctx.lineTo(s.sx(g.cx + g.tx * 2), s.sy(g.cy + g.ty * 2)); ctx.stroke();
      ctx.strokeStyle = palette.accent; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(s.sx(g.cx), s.sy(g.cy)); ctx.lineTo(s.sx(g.cx + g.rx * .09), s.sy(g.cy + g.ry * .09)); ctx.stroke();
      ctx.globalAlpha = base;
    }
    const mark = ([u, v, label], hollow) => {
      const x = s.sx(u), y = s.sy(v), r = hollow ? 7 * grow + .1 : 6;
      if (label) tri(ctx, x, y, r, palette.accent, hollow); else dot(ctx, x, y, r, palette.success, palette.success, hollow);
      if (meta.predictCls(R, [u, v]) !== label) {
        ctx.strokeStyle = palette.ink; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(x + 7, y - 12); ctx.lineTo(x + 13, y - 6); ctx.moveTo(x + 13, y - 12); ctx.lineTo(x + 7, y - 6); ctx.stroke();
      }
    };
    for (const p of R.train) mark(p, false);
    if (revealed) for (const p of R.test) mark(p, true);
    if (ringing) for (const p of revealed ? [...R.train, ...R.test] : R.train) {
      if (meta.predictCls(R, p) !== p[2]) ring(s.sx(p[0]), s.sy(p[1]));
    }
    ctx.restore();
    if (!revealed && R.model === 'line' && status === 'playing') { handle(ctx, g.center.px, g.center.py, pulse); handle(ctx, g.spin.px, g.spin.py, pulse); }
  }
  ctx.globalAlpha = 1;
  axes(ctx, f, s, R);
  if (status !== 'playing') stamp(ctx, f, status);
}

// ---------------- dragging maps to the same legal actions ----------------
function stepToward(targets) {
  for (let guard = 0; guard < 60; guard++) {
    const R = round();
    let id = null;
    if (R.kind === 'reg') {
      if (targets.k > R.k) id = 'slope-up'; else if (targets.k < R.k) id = 'slope-down';
      else if (targets.m > R.m) id = 'icept-up'; else if (targets.m < R.m) id = 'icept-down';
    } else if (targets.a !== undefined && targets.a !== R.a) id = ((targets.a - R.a + 36) % 36) <= 18 ? 'turn-left' : 'turn-right';
    else if (targets.o !== undefined && targets.o > R.o) id = 'shift-out';
    else if (targets.o !== undefined && targets.o < R.o) id = 'shift-in';
    if (!id || !G.step(id)) return;
  }
}
function pointer(event) {
  const rect = at('plot').getBoundingClientRect();
  return { px: event.clientX - rect.left, py: event.clientY - rect.top };
}
at('plot').addEventListener('pointerdown', (event) => {
  const S = kernel.S, R = round();
  if (paused || G.status() !== 'playing' || S.phase !== 'tune' || R.model !== 'line') return;
  const f = frame(), s = scales(R, f), p = pointer(event);
  const near = (h) => Math.hypot(h.px - p.px, h.py - p.py) < 28;
  if (R.kind === 'reg') {
    const hs = regHandles(R, s);
    const index = hs.findIndex(near);
    if (index < 0) return;
    drag = { kind: 'reg', index, other: hs[1 - index] };
  } else {
    const g = clsGeometry(R, s);
    if (near(g.spin)) drag = { kind: 'spin' };
    else if (near(g.center)) drag = { kind: 'shift' };
    else return;
  }
  at('plot').setPointerCapture(event.pointerId);
  event.preventDefault();
});
at('plot').addEventListener('pointermove', (event) => {
  if (!drag || paused) return;
  const R = round(), f = frame(), s = scales(R, f), p = pointer(event);
  if (drag.kind === 'reg') {
    const hx = R.xr[0] + (R.xr[1] - R.xr[0]) * (drag.index ? .8 : .2);
    const hy = s.iy(p.py), o = drag.other;
    const slope = (hy - o.y) / (hx - o.x);
    const icept = hy - slope * hx;
    stepToward({ k: Math.round(slope / R.slopeStep), m: Math.round(icept / R.icStep) });
  } else if (drag.kind === 'spin') {
    const g = clsGeometry(R, s);
    const along = Math.atan2(s.iy(p.py) - g.cy, s.ix(p.px) - g.cx);
    const deg = (along * 180 / Math.PI - 90 + 720) % 360;
    stepToward({ a: Math.round(deg / config.angleStep) % 36 });
  } else {
    const [nx, ny] = meta.normalOf(R);
    const d = (s.ix(p.px) - .5) * nx + (s.iy(p.py) - .5) * ny;
    stepToward({ o: Math.max(-config.offsetMax, Math.min(config.offsetMax, Math.round(d / config.offsetStep))) });
  }
});
const endDrag = () => { drag = null; };
at('plot').addEventListener('pointerup', endDrag);
at('plot').addEventListener('pointercancel', endDrag);

// ---------------- panels ----------------
// What a move would do to the training score, shown on its button before use.
function previewOf(id, R, S) {
  const reg = R.kind === 'reg';
  const probe = { ...R };
  if (id === 'toggle-model') probe.model = R.model === 'line' ? 'curve' : 'line';
  else if (['slope-up', 'slope-down', 'icept-up', 'icept-down', 'turn-left', 'turn-right', 'shift-in', 'shift-out'].includes(id)) {
    if (id === 'slope-up') probe.k += 1; if (id === 'slope-down') probe.k -= 1;
    if (id === 'icept-up') probe.m += 1; if (id === 'icept-down') probe.m -= 1;
    if (id === 'turn-left') probe.a = (probe.a + 1) % 36; if (id === 'turn-right') probe.a = (probe.a + 35) % 36;
    if (id === 'shift-out') probe.o += 1; if (id === 'shift-in') probe.o -= 1;
  } else return null;
  const v = meta.trainScore(probe);
  return t(reg ? 'preview.reg' : 'preview.cls', { value: reg ? fmt(v, 1) : pct(v) });
}

// The idea behind each button, shown as its hover/focus description and in the guide.
const WHY = { 'slope-up': 'slope', 'slope-down': 'slope', 'icept-up': 'icept', 'icept-down': 'icept',
  'turn-left': 'turn', 'turn-right': 'turn', 'shift-in': 'shift', 'shift-out': 'shift',
  commit: 'commit', next: 'next', wait: 'wait' };
const whyKey = (id, R) => id === 'toggle-model' ? (R.model === 'line' ? 'why.model' : 'why.line') : 'why.' + WHY[id];

function controls(legal, R, S) {
  const budgetLeft = config.roundBudget - (R.ticks || 0);
  const buttons = legal.map(({ id, group, idle }) => {
    let label = t('act.' + id);
    if (idle) group = 'idle';
    if (id === 'toggle-model') label = t(R.model === 'line' ? 'act.toCurve' : 'act.toLine');
    if (id === 'next') label = t(S.round >= S.rounds.length - 1 ? 'act.end' : 'act.next');
    const button = node('button', undefined, 'ga-button control ' + group);
    button.append(node('span', label, 'label'));
    button.type = 'button';
    button.title = t(whyKey(id, R));
    button.dataset.gaAction = id;
    if (group === 'adjust') button.dataset.gaWorldObject = id;
    if (id === 'commit' || id === 'next') button.dataset.primary = '';
    // Previews: the training score a move leads to; a forecast adds 0-100 to the total; next names the round.
    const preview = id === 'commit' ? t('preview.commit')
      : id === 'next' ? t('preview.next', { round: Math.min(S.round + 2, S.rounds.length), rounds: S.rounds.length })
      : idle ? null : previewOf(id, R, S);
    if (preview) {
      const small = node('small', preview, 'preview');
      small.dataset.gaPreview = '';
      if (id === 'commit' || (S.phase === 'tune' && budgetLeft === 1 && !idle)) {
        const claim = node('span', t('preview.total'), 'claim');
        claim.dataset.gaDelta = 'total';
        claim.dataset.gaValue = '0..100';
        small.append(' ', claim);
      }
      button.append(small);
    }
    // Limits: one forecast per round, and the round's move budget near its end.
    if (id === 'commit') {
      const limit = node('span', '1/1', 'limit');
      limit.dataset.gaLimit = '1/1';
      button.append(' ', limit);
    } else if (S.phase === 'tune' && !idle && budgetLeft <= 5) {
      const limit = node('span', `${budgetLeft}/${config.roundBudget}`, 'limit');
      limit.dataset.gaLimit = `${budgetLeft}/${config.roundBudget}`;
      button.append(' ', limit);
    }
    button.onclick = () => {
      if (paused) return;
      const byKeyboard = button.matches(':focus-visible');
      if (!G.step(id)) return;
      if (byKeyboard) (stage.querySelector(`#controls [data-ga-action="${CSS.escape(id)}"]`) ||
        stage.querySelector('#controls button') || at('restart')).focus({ preventScroll: true });
    };
    return button;
  });
  const status = node('p', S.phase === 'tune' ? t('movesLeft', { n: budgetLeft, max: config.roundBudget }) : '', 'moves-left');
  status.setAttribute('role', 'status');
  at('controls').replaceChildren(...buttons, status);
}

// The lesson of the moment: the idea behind the move a newcomer meets next, and the button it belongs to.
// It lives in the coach line, in the page's own layout, so it never covers other words at any width.
function lesson(R, S) {
  const concept = tutorial?.concept();
  if (concept) return { key: concept };
  if (G.status() !== 'playing') return null;
  if (S.round === 0 && S.phase === 'tune' && R.moves >= 2) return { key: 'lesson.commit', target: 'commit' };
  if (S.round === 0 && S.phase === 'reveal') return { key: 'lesson.next', target: 'next' };
  if (S.round === 1 && S.phase === 'tune' && R.model === 'line') return { key: 'lesson.model', target: 'toggle-model' };
  if (S.round === 2 && S.phase === 'tune' && R.model === 'line') {
    if (R.a === 9) return { key: 'lesson.turn', target: 'turn-left' };
    if (R.o === 0) return { key: 'lesson.shift', target: 'shift-in' };
  }
  return null;
}

function coachLine() {
  const R = round(), S = kernel.S, reg = R.kind === 'reg';
  const now = lesson(R, S);
  at('coach').dataset.concept = now ? 'on' : 'off';
  content('coach', now ? t(now.key)
    : R.model === 'curve' && S.phase === 'tune' ? t(reg ? 'coach.curveReg' : 'coach.curveCls') : t('coach.' + R.key));
  for (const button of at('controls').querySelectorAll('[data-ga-action]')) {
    button.classList.toggle('lesson', button.dataset.gaAction === now?.target);
  }
}

function guidePanel(R) {
  const reg = R.kind === 'reg';
  const rows = (reg ? [['guide.slope', 'why.slope'], ['guide.icept', 'why.icept']]
    : [['guide.turn', 'why.turn'], ['guide.shift', 'why.shift']]).concat([
    ['act.toCurve', 'why.model'], ['act.toLine', 'why.line'], ['act.commit', 'why.commit'], ['act.wait', 'why.wait'], ['act.next', 'why.next'],
    [reg ? 'trainReg' : 'trainCls', reg ? 'guide.trainReg' : 'guide.trainCls'], [reg ? 'testReg' : 'testCls', 'guide.test']]);
  content('guide-title', t('guide.title'));
  content('guide-close', t('guide.close'));
  const list = at('guide-list');
  const signature = lang + R.kind;
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  list.replaceChildren(...rows.flatMap(([term, why]) => [node('dt', t(term)), node('dd', t(why))]));
}

// ---------------- start briefing ----------------
// The kernel's start dialog gets the mission first: the goal, the situation, and what every button does.
const SVG = 'http://www.w3.org/2000/svg';
function sketch(kind) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 120 72');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('brief-sketch');
  const add = (tag, attrs) => {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  };
  add('rect', { x: 1, y: 1, width: 118, height: 70, class: 'paper' });
  if (kind === 'reg') {
    for (const [x, y] of [[14, 58], [28, 50], [40, 46], [54, 38], [66, 36], [80, 26], [94, 22], [106, 14]]) add('circle', { cx: x, cy: y, r: 3.4, class: 'dot' });
    add('line', { x1: 6, y1: 64, x2: 114, y2: 10, class: 'fit' });
  } else {
    add('line', { x1: 20, y1: 68, x2: 100, y2: 4, class: 'fit dashed' });
    for (const [x, y] of [[16, 14], [30, 26], [44, 10], [26, 44], [56, 20]]) add('path', { d: `M${x} ${y - 4}l4 7h-8z`, class: 'rain' });
    for (const [x, y] of [[72, 56], [86, 40], [100, 58], [96, 26], [64, 64]]) add('circle', { cx: x, cy: y, r: 3.4, class: 'dot' });
  }
  return svg;
}

function briefing() {
  const start = document.querySelector('[data-ga-flow-controls] [data-ga-ui="start"]');
  const panel = start?.closest('dialog');
  if (!panel) return;
  panel.classList.add('briefing');
  panel.querySelector('h2 + p')?.classList.add('brief-goal');
  let box = panel.querySelector('.brief');
  if (box?.dataset.lang === lang) return;
  if (!box) {
    box = node('div', undefined, 'brief');
    panel.querySelector('h2 + p').after(box);
  }
  box.dataset.lang = lang;
  const chip = (text) => node('span', text, 'brief-chip');
  const list = (rows) => {
    const dl = node('dl', undefined, 'brief-keys');
    for (const [label, what] of rows) {
      const dt = node('dt'); dt.append(chip(label));
      dl.append(dt, node('dd', what));
    }
    return dl;
  };
  const stage = (kind, rows) => {
    const card = node('section', undefined, 'brief-stage');
    const head = node('div', undefined, 'brief-head');
    const words = node('div');
    words.append(node('h3', t(`brief.${kind}.title`)), node('p', t(`brief.${kind}.what`)));
    head.append(sketch(kind), words);
    card.append(head, list(rows));
    return card;
  };
  const stages = node('div', undefined, 'brief-stages');
  stages.append(
    stage('reg', [[t('guide.slope'), t('brief.slope')], [t('guide.icept'), t('brief.icept')]]),
    stage('cls', [[t('guide.turn'), t('brief.turn')], [t('guide.shift'), t('brief.shift')]]));
  const common = node('section', undefined, 'brief-stage brief-common');
  common.append(node('h3', t('brief.common')),
    list([[t('act.commit'), t('brief.commit')], [t('act.toCurve'), t('brief.model')], [t('act.wait'), t('why.wait')],
      [t('act.next'), t('brief.next')]]));
  box.replaceChildren(node('p', t('brief.rounds'), 'brief-rounds'), node('p', t('brief.story'), 'brief-story'),
    stages, common, node('p', t('brief.trap'), 'brief-trap'), node('p', t('brief.help'), 'brief-help'));
}

function scoresPanel(R, S) {
  const reg = R.kind === 'reg';
  const train = meta.trainScore(R);
  content('train-label', t(reg ? 'trainReg' : 'trainCls'));
  content('train-value', reg ? fmt(train, 2) : pct(train) + '%');
  const fb = feedback && feedback.round === S.round ? feedback : null;
  content('train-hint', fb ? t(fb.key) : t(reg ? 'hintReg' : 'hintCls'));
  at('train-card').dataset.tone = fb ? fb.tone : 'neutral';
  content('test-label', t(reg ? 'testReg' : 'testCls'));
  const revealed = S.phase === 'reveal';
  content('test-value', revealed ? (reg ? fmt(R.result.test, 2) : pct(R.result.test) + '%') : t('hidden'));
  content('test-hint', revealed ? t(reg ? 'testHintReg' : 'testHintCls') : t('hiddenHint'));
  at('test-card').dataset.state = revealed ? 'shown' : 'hidden';
  at('test-card').dataset.tone = !revealed ? 'neutral' : R.result.score >= 70 ? 'success' : 'danger';
}

function verdictOf(result, kind) {
  const gap = kind === 'reg' ? result.test - result.train : result.train - result.test;
  if (result.model === 'curve' || (kind === 'reg' ? gap > Math.max(4, result.train * 1.5) : gap >= .2)) return 'overfit';
  if (result.score >= 70) return 'good';
  return (kind === 'reg' ? result.train <= result.fitTrain * 1.3 + 0.5 : result.train >= .85) ? 'noise' : 'meh';
}

function revealPanel(R, S) {
  at('reveal').hidden = S.phase !== 'reveal';
  if (S.phase !== 'reveal') return;
  const r = R.result;
  content('reveal-title', t('revealHeading', { round: S.round + 1 }));
  const line = R.kind === 'reg'
    ? t('revealReg', { train: fmt(r.train, 2), test: fmt(r.test, 2), score: r.score })
    : t('revealCls', { train: pct(r.train), test: pct(r.test), score: r.score });
  content('reveal-copy', line + ' — ' + t('verdict.' + verdictOf(r, R.kind)));
  at('reveal').dataset.tone = r.score >= 70 ? 'success' : 'danger';
}

function showEnd(status, S) {
  const end = at('end');
  end.hidden = status === 'playing';
  if (end.hidden) return;
  content('result-title', t(status === 'won' ? 'win' : 'loss'));
  const cause = $('[data-ga-cause]');
  cause.dataset.gaCause = status === 'won' ? '' : 'total';
  cause.textContent = t(status === 'won' ? 'wonWhy' : 'lostWhy', { total: S.total, target: S.target, gap: Math.max(0, S.target - S.total) });
  const head = node('tr');
  for (const key of ['col.round', 'col.model', 'col.train', 'col.test', 'col.score']) head.append(node('th', t(key)));
  const rows = S.history.map((h) => {
    const tr = node('tr');
    const show = (v) => h.kind === 'reg' ? 'MSE ' + fmt(v, 1) : pct(v) + '%';
    tr.dataset.overfit = String(verdictOf(h, h.kind) === 'overfit');
    for (const text of [t('step.' + h.key), t('model.' + h.model), show(h.train), show(h.test), String(h.score)]) tr.append(node('td', text));
    return tr;
  });
  at('record').replaceChildren(head, ...rows);
  content('lesson', t('lesson'));
}

function draw() {
  const S = kernel.S;
  const R = round();
  const copy = dictionaries[lang];
  const status = G.status();
  const reg = R.kind === 'reg';
  document.documentElement.lang = lang;
  document.title = copy.title;
  $('#mast h1').textContent = copy.title;
  $('.goal').textContent = t('goal', S);
  for (const id of ['locale', 'sound', 'pause', 'pause-title', 'resume', 'restart', 'reset']) {
    const keys = { locale: 'language', sound: sound ? 'mute' : 'sound', 'pause-title': 'paused', reset: 'restart' };
    content(id, t(keys[id] ?? id));
  }
  at('sound').setAttribute('aria-pressed', String(sound));
  content('round', t('round', { round: Math.min(S.round + 1, S.rounds.length), rounds: S.rounds.length, stage: t(reg ? 'stageReg' : 'stageCls') }));
  // Total meter: the run's deadline is the last observation, its target the certification bar.
  const meter = at('meter');
  const cap = S.rounds.length * 100;
  const need = Math.max(0, S.target - S.total);
  const left = S.rounds.length - S.history.length;
  const level = need === 0 ? 'ok' : need > left * 100 ? 'danger' : need > left * 70 ? 'caution' : 'ok';
  content('meter-label', t('totalName'));
  content('total-label', t('total', { total: S.total, target: S.target, rounds: S.rounds.length }));
  $('#meter .bar > div').style.width = (S.total * 100 / cap) + '%';
  $('#meter .bar > i').style.left = (S.target * 100 / cap) + '%';
  Object.assign(meter.dataset, { gaMin: 0, gaMax: cap, gaDue: S.rounds.length, gaTarget: S.target, gaLevel: level });
  at('meter-warning').hidden = level === 'ok';
  content('meter-warning', level === 'ok' ? '' : t(level === 'danger' ? 'warn.danger' : 'warn.caution', { need, left }));
  for (const [key, value] of Object.entries({ label: t('totalName'), valuemin: 0, valuemax: cap, valuenow: S.total })) {
    meter.setAttribute('aria-' + key, String(value));
  }
  at('steps').replaceChildren(...S.rounds.map((r, i) => {
    const li = node('li', String(i + 1));
    li.title = t('step.' + r.key);
    li.dataset.state = i < S.round ? 'done' : i === S.round && status === 'playing' ? 'now' : 'later';
    return li;
  }));
  content('keys-help', t(reg ? 'keys.reg' : 'keys.cls'));
  content('subtitle', copy.subtitle);
  content('plot-title', copy['title.' + R.key]);
  content('legend', t(reg ? 'legendReg' : 'legendCls'));
  content('axis-note', reg ? t('axisReg', { slope: (R.k * R.slopeStep).toFixed(1), intercept: (R.m * R.icStep).toFixed(1) })
    : t('axisCls', { angle: R.a * config.angleStep, offset: (R.o * config.offsetStep).toFixed(2) }));
  at('axis-note').hidden = R.model === 'curve';
  at('plot').setAttribute('aria-label', copy['title.' + R.key] + ' · ' + t(reg ? 'legendReg' : 'legendCls'));
  scoresPanel(R, S);
  revealPanel(R, S);
  controls(G.legalActions(), R, S);
  coachLine();
  at('controls').inert = paused || status !== 'playing';
  stage.dataset.status = status;
  stage.dataset.stage = reg ? 'regression' : 'classification';
  stage.dataset.phase = S.phase;
  stage.dataset.model = R.model;
  at('menu').hidden = !paused || guideOpen;
  at('guide-dialog').hidden = !(paused && guideOpen);
  content('guide', t('guide'));
  guidePanel(R);
  briefing();
  showEnd(status, S);
  paintPlot(playTime());
}

function animate() {
  const now = playTime();
  if (!document.hidden && !paused && !motion.matches && !fast) {
    lastPaint = now;
    paintPlot(now);
  }
  requestAnimationFrame(animate);
}

kernel.on((kind, action) => {
  if (kind !== 'step') {
    feedback = null;
    revealAt = -10000;
    draw();
    if (kind === 'reset') tutorial?.start();
    else tutorial?.skip();
    coachLine();
    document.body.classList.toggle('past-tutorial', kernel.S.turn > 1);
    return;
  }
  const { S } = kernel;
  const ev = S.events.find((e) => e.kind === 'reveal') || S.events[0];
  if (ev?.kind === 'reveal') revealAt = playTime();
  if (ev?.kind === 'adjust') {
    const reg = round().kind === 'reg';
    feedback = { round: S.round, key: ev.better ? (reg ? 'better.reg' : 'better.cls') : ev.worse ? (reg ? 'worse.reg' : 'worse.cls') : 'same',
      tone: ev.better ? 'success' : ev.worse ? 'danger' : 'neutral' };
  } else if (action.id === 'wait') {
    // The do-nothing move changes no setting; it rings the days the model currently gets wrong.
    missesAt = playTime();
    feedback = { round: S.round, key: 'waited', tone: 'neutral' };
  } else feedback = null;
  draw();
  if (S.turn === 1 && action.id === 'slope-up') tutorial?.actionApplied(action.id);
  else if (S.turn === 2) {
    if (!tutorial?.actionApplied(action.id)) tutorial?.skip();
    setTimeout(() => document.body.classList.add('past-tutorial'), fast || motion.matches ? 0 : 600);
  } else if (S.turn === 1) tutorial?.skip();
  if (S.turn > 2) document.body.classList.add('past-tutorial');
  coachLine();
  if (sound) {
    if (G.status() === 'won') playCue('won');
    else if (ev?.kind === 'reveal') playCue(ev.score >= 70 ? 'good' : 'miss');
    else if (ev?.kind === 'adjust') playCue(ev.worse ? 'miss' : 'good');
  }
});

function pause(next, guide = false) {
  if (G.status() !== 'playing') return;
  paused = next;
  guideOpen = next && guide;
  draw();
  at(paused ? (guideOpen ? 'guide-close' : 'resume') : guide ? 'guide' : 'pause').focus();
}

// Each new run draws fresh observation days so a retry cannot replay memorized new days.
function restart() {
  paused = false;
  runs += 1;
  G.reset(seed + runs);
  stage.querySelector('#controls button')?.focus({ preventScroll: true });
}

at('locale').onclick = () => {
  params.set('lang', lang === 'en' ? 'ko' : 'en');
  lang = langCode();
  history.replaceState(null, '', '?' + params);
  draw();
  tutorial?.setStrings(tutorialStrings());
};
at('sound').onclick = () => {
  sound = !sound;
  if (sound) playCue('good');
  draw();
};
at('pause').onclick = () => pause(true);
at('guide').onclick = () => pause(true, true);
at('guide-close').onclick = () => pause(false, true);
at('resume').onclick = () => pause(false);
at('restart').onclick = at('reset').onclick = restart;

const keyMap = {
  reg: { ArrowRight: 'slope-up', ArrowLeft: 'slope-down', ArrowUp: 'icept-up', ArrowDown: 'icept-down' },
  cls: { ArrowLeft: 'turn-left', ArrowRight: 'turn-right', ArrowUp: 'shift-in', ArrowDown: 'shift-out' },
};
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { pause(!paused, guideOpen); return; }
  if (paused || G.status() !== 'playing' || event.ctrlKey || event.metaKey || event.altKey) return;
  const S = kernel.S;
  const onButton = event.target.closest?.('button');
  let id = null;
  if (S.phase === 'reveal') {
    if (event.key === 'Enter' && !onButton) id = 'next';
  } else {
    id = keyMap[round().kind][event.key] ?? null;
    if (event.key.toLowerCase() === 'm') id = 'toggle-model';
    if (event.key === 'Enter' && !onButton) id = 'commit';
  }
  if (id && G.step(id)) event.preventDefault();
});
window.addEventListener('resize', () => paintPlot(playTime()));

try {
  await Promise.all(LOCALES.map(async (locale) => {
    const response = await fetch('./i18n/' + locale + '.json');
    if (!response.ok) throw new Error('Locale could not load: ' + locale);
    dictionaries[locale] = await response.json();
  }));
  const tokens = getComputedStyle(document.documentElement);
  palette = Object.fromEntries(['sky', 'surface', 'ink', 'accent', 'on-accent', 'danger', 'success', 'mid', 'night', 'ground']
    .map((role) => [role, tokens.getPropertyValue('--ga-' + role).trim()]));
  stage.dataset.scene = presentation.art.scene;
  document.documentElement.dataset.gaTurn = 'round';
  G.reset(seed);
  tutorial = createTutorial({ script: presentation.tutorial, strings: tutorialStrings(), onReplay: restart });
  coachLine();
  window.__GA_READY__ = true;
  requestAnimationFrame(animate);
} catch (error) {
  at('reveal-copy').textContent = error.message;
  throw error;
}
