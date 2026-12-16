const { ipcRenderer, contextBridge } = require('electron');

// 主进程每 ~33ms 送来全局指针（相对窗口归一化 -1..1，指针不在桌宠所在屏幕时送 null）
const cursorListeners = new Set();
let lastPointer = null;   // 主进程轮询到的指针（用它做命中判定，见下面 evaluatePointer）
ipcRenderer.on('pet:cursor', (_e, c) => {
  for (const fn of cursorListeners) { try { fn(c); } catch {} }
});
// 命中判定专用通道：主进程 33ms 送真实指针位置，与「指针追踪」开关解耦
ipcRenderer.on('pet:pointer', (_e, c) => {
  lastPointer = c || null;
  evaluatePointer();
});
contextBridge.exposeInMainWorld('petCursor', {
  on(fn) { if (typeof fn === 'function') cursorListeners.add(fn); },
  off(fn) { cursorListeners.delete(fn); },
});

let smart = true;
let interactive = true;   // 分区互动开关：关掉后点她不会再触发反应，光标也回到系统默认
let overNow = null;
let ignored = null;
let dragging = false;
let dragPress = null;             // 左键按下时的屏幕坐标；移动超过阈值才开始拖动
let suppressClickUntil = 0;       // 拖动松手后浏览器还会补一个 click，不能把它当成触摸
const DRAG_THRESHOLD_PX = 4;
let alphaBroken = false;

// 悬停在她身上时的光标：一个蓝色软点 + 白描边，热点在正中。比手型光标柔和，也不抢她。
const PET_CURSOR_SVG = "<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32'>"
  + "<circle cx='16' cy='16' r='10' fill='#5aa9ff' fill-opacity='0.28'/>"
  + "<circle cx='16' cy='16' r='5.5' fill='#2a7fff' fill-opacity='0.95' stroke='#ffffff' stroke-width='2'/></svg>";
const PET_CURSOR = 'url("data:image/svg+xml;utf8,' + encodeURIComponent(PET_CURSOR_SVG) + '") 16 16, pointer';

function applyCursor(over) {
  if (over === overNow) return;
  overNow = over;
  // 互动关掉时一律默认光标；开着且压在她身上才换，离开立刻复原
  document.documentElement.style.cursor = (interactive && over) ? PET_CURSOR : 'default';
}

function sendIgnore(v) {
  if (v === ignored) return;
  ignored = v;
  ipcRenderer.send('pet:ignore', v);
}

function hitRect() {
  const el = document.getElementById('scene');
  if (!el || !el.dataset.hit) return null;
  const [x, y, w, h] = el.dataset.hit.split(',').map(Number);
  if (![x, y, w, h].every(Number.isFinite) || w <= 2 || h <= 2) return null;
  return { x, y, w, h };
}

// —— 画布 alpha 快照 ——
// 以前直接用 gl.readPixels 读主画布：Live2D 渲染完会把遮罩用的 FBO 留在绑定状态，
// 于是同一个点一会儿读到 255、一会儿读到 0（默认帧缓冲 vs 遮罩缓冲），命中判定就时灵时不灵：
// 光标不变蓝点、点击穿透、Alt 拖拽也起不来。
// 现在改成把 WebGL 画布 drawImage 到一张 2D 画布再读像素 —— 与当前绑定的 framebuffer 无关。
// 前提是补丁给 PIXI 开了 preserveDrawingBuffer（?stage=1 时），画布内容随时可读。
const snapCache = new Map();   // maxW -> { cv, ctx, data, w, h, key, at }
function snapshot(maxW, force) {
  const c = document.getElementById('model-canvas');
  if (!c || !c.width || !c.height) return null;
  const key = c.width + 'x' + c.height;
  let s = snapCache.get(maxW);
  if (!s) { s = { cv: document.createElement('canvas'), ctx: null, data: null, w: 0, h: 0, key: '', at: 0 }; snapCache.set(maxW, s); }
  if (!force && s.data && s.key === key && performance.now() - s.at < 60) return s;
  const w = Math.max(8, Math.min(maxW, c.width));
  const h = Math.max(8, Math.round((w * c.height) / c.width));
  try {
    s.cv.width = w; s.cv.height = h;
    s.ctx = s.ctx || s.cv.getContext('2d', { willReadFrequently: true });
    if (!s.ctx) { alphaBroken = true; return s.data ? s : null; }
    s.ctx.clearRect(0, 0, w, h);
    s.ctx.drawImage(c, 0, 0, w, h);
    s.data = s.ctx.getImageData(0, 0, w, h).data;
    s.w = w; s.h = h; s.key = key; s.at = performance.now();
    alphaBroken = false;
    return s;
  } catch {
    alphaBroken = true;
    return s.data ? s : null;
  }
}

// 读画布该点 alpha：透明像素 = 点击穿透，角色像素 = 可交互
function alphaAt(x, y) {
  const c = document.getElementById('model-canvas');
  if (!c) return 0;
  const r = c.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return 0;
  const s = snapshot(320);
  if (!s || !s.data) { alphaBroken = true; return 0; }
  // client 坐标 → 画布归一化（注意 canvas 的 rect 不一定从 0 开始）
  const nx = (x - r.left) / r.width;
  const ny = (y - r.top) / r.height;
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return 0;
  const px = Math.min(s.w - 1, Math.max(0, Math.round(nx * (s.w - 1))));
  const py = Math.min(s.h - 1, Math.max(0, Math.round(ny * (s.h - 1))));
  return s.data[(py * s.w + px) * 4 + 3];
}

function overPet(x, y) {
  const a = alphaAt(x, y);
  if (a > 12) return true;
  if (!alphaBroken) return false;
  const r = hitRect();
  if (!r) return false;
  return x >= r.x - 4 && x <= r.x + r.w + 4 && y >= r.y - 4 && y <= r.y + r.h + 4;
}

let lastInteractSent = 0;
let lookConfirmed = null;   // 已生效的「指针在她身上」状态（滞回后的值）
let lookPending = null;
let lookCount = 0;

// 用主进程轮询到的指针做命中判定。
// 为什么不能只靠 DOM mousemove：Windows 上 setIgnoreMouseEvents(true,{forward:true}) 一旦把窗口
// 设成穿透，页面就收不到 mousemove 了（实测 0 条），于是「判定 → 解除穿透」这一步永远不会发生，
// 窗口会卡在穿透状态：光标不变、点击穿到桌面、Alt 拖拽也起不来。
// 主进程的 pet:cursor 是全局轮询，不受穿透影响，拿它算最稳。
function pointerAt() {
  if (!lastPointer || !lastPointer.inside) return null;
  const x = ((lastPointer.x + 1) / 2) * (window.innerWidth || 1);
  const y = ((1 - lastPointer.y) / 2) * (window.innerHeight || 1);
  return { x, y };
}

function evaluatePointer() {
  if (!smart) { applyCursor(false); return; }
  // 拖动期间不判定：窗口跟着指尖走，指针相对窗口一直在抖，命中会在「身上/透明」之间来回切，
  // 每次切换都要改一次 WS_EX_TRANSPARENT —— 屏幕上就是整窗闪一下。拖动时直接保持可交互。
  if (dragging) { sendIgnore(false); applyCursor(true); return; }
  const p = pointerAt();
  if (!p) { sendIgnore(true); applyCursor(false); lookConfirmed = null; return; }
  const raw = overPet(p.x, p.y);
  // 滞回：连续 2 次同向才真的切换，避免模型摆动/窗口微动在轮廓边缘抖出穿透闪烁。
  if (raw === lookConfirmed) { lookPending = raw; lookCount = 0; }
  else if (raw === lookPending) { if (++lookCount >= 2) lookConfirmed = raw; }
  else { lookPending = raw; lookCount = 1; }
  if (lookConfirmed === null) lookConfirmed = raw;
  const over = lookConfirmed;
  sendIgnore(!over);
  applyCursor(over);
  const now = Date.now();
  if (over && now - lastInteractSent > 2500) { lastInteractSent = now; ipcRenderer.send('pet:interact'); }
}

document.addEventListener('mousemove', (e) => {
  if (!smart) { applyCursor(false); return; }
  if (dragging) { sendIgnore(false); applyCursor(true); return; }
  const over = overPet(e.clientX, e.clientY);
  sendIgnore(!over);
  applyCursor(over);
  const now = Date.now();
  if (over && now - lastInteractSent > 2500) { lastInteractSent = now; ipcRenderer.send('pet:interact'); }
}, true);

// ---- 剪影标定 ----
// 分区比例必须相对「模型自己」而不是窗口：窗口拉伸、Ctrl+滚轮缩放、换 fit、换模型或换装，
// 模型在画布里的位置和大小都会变，写死窗口比例就会像「点胸判成脖子」这样漂。
// 所以启动后扫一遍 canvas 的 alpha 轮廓，量出剪影包围盒，之后点击都换算成模型比例。
let profile = null;        // { bbox:{top,bottom,left,right}, rows:[{y,l,r,w}], at, canvasH }

function modelCanvas() {
  const c = document.getElementById('model-canvas');
  if (!c) return null;
  let gl = null;
  try { gl = c.getContext('webgl2') || c.getContext('webgl'); } catch { return null; }
  return gl ? { gl, c } : null;
}

// 逐行读 alpha，得到剪影轮廓（canvas 归一化，y 向下）。
// 每行除了最左/最右，还记录连续的 alpha 段（segs）：尾巴、左右腿、抬起的手都靠它区分。
const LIMB_MIN_W = 0.005;   // 段最小宽度（画布比例），抗锯齿毛刺直接丢
function scanProfile() {
  const c = document.getElementById('model-canvas');
  if (!c) return null;
  const s = snapshot(384, true);   // 强制取一张新快照，别拿 60ms 内的旧数据
  if (!s || !s.data) return null;
  const W = s.w, H = s.h;
  if (W < 8 || H < 8) return null;
  const step = Math.max(1, Math.ceil(H / 192));
  const rows = [];
  for (let yy = 0; yy < H; yy += step) {
    const off = yy * W * 4;
    const col = (x) => s.data[off + x * 4 + 3];
    const segs = [];
    let start = -1;
    for (let x = 0; x < W; x++) {
      if (col(x) > 12) { if (start < 0) start = x; continue; }
      if (start >= 0) {
        const l = start / Math.max(1, W - 1), r = (x - 1) / Math.max(1, W - 1);
        if (r - l >= LIMB_MIN_W) segs.push({ l, r });
        start = -1;
      }
    }
    if (start >= 0) {
      const l = start / Math.max(1, W - 1), r = 1;
      if (r - l >= LIMB_MIN_W) segs.push({ l, r });
    }
    if (!segs.length) continue;
    const l = segs[0].l, r = segs[segs.length - 1].r;
    rows.push({ y: yy / Math.max(1, H - 1), l, r, w: r - l, segs });
  }
  if (rows.length < 4) return null;
  let left = 1, right = 0;
  for (const row of rows) { if (row.l < left) left = row.l; if (row.r > right) right = row.r; }
  return {
    bbox: { top: rows[0].y, bottom: rows[rows.length - 1].y, left, right },
    rows,
    at: Date.now(),
    canvasH: c.height,
  };
}

// 脖子 = 头下方最窄的那一段，用轮廓宽度曲线自动找，不靠硬编码
function detectNeck(p) {
  if (!p || !p.rows || p.rows.length < 12) return null;
  const h = p.bbox.bottom - p.bbox.top;
  if (h <= 0.05) return null;
  const from = p.bbox.top + h * 0.12;
  const to = p.bbox.top + h * 0.40;
  let best = null;
  for (const row of p.rows) {
    if (row.y < from || row.y > to) continue;
    if (!best || row.w < best.w) best = row;
  }
  if (!best) return null;
  return { y: (best.y - p.bbox.top) / h, w: best.w };
}

// 点击坐标 → 模型比例（剪影左上角为 0,0）；没有轮廓时退回 canvas 比例
function toModelXY(clientX, clientY) {
  const c = document.getElementById('model-canvas');
  if (!c) return null;
  const r = c.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return null;
  const cx = (clientX - r.left) / r.width;
  const cy = (clientY - r.top) / r.height;
  const p = profile;
  if (!p) return { mx: cx, my: cy, calibrated: false };
  const bh = Math.max(0.01, p.bbox.bottom - p.bbox.top);
  const bw = Math.max(0.01, p.bbox.right - p.bbox.left);
  return { mx: (cx - p.bbox.left) / bw, my: (cy - p.bbox.top) / bh, calibrated: true };
}

// ── 部位细分（2026-11-05 定稿：22 条规则 / 26 个 key）───────────────
// 坐标口径：mx/my 都相对「剪影包围盒」(0=左/上, 1=右/下)。行里的 segs 是画布坐标，
// 用 boxX() 换算过来再比较。先判独立段（尾巴/手/手臂），再在本体段里按 y 分带、按 dx 细分。
// 分带常量：按 2026-11-05 的实际截图 + /zone 热力图重标（文档表里的数值偏高，别照抄）。
const FACE_TOP = 0.13;       // 这条线以上（含帽顶/头顶头发）整块算 head
const FACE_BOTTOM = 0.24;    // 下巴
const FACE_HALF = 0.16;
const MOUTH_HALF = 0.05;
const MOUTH_Y0 = 0.175, MOUTH_Y1 = 0.21;
const NECK_BOTTOM = 0.285;
const NECK_HALF = 0.10;
const SHOULDER_BOTTOM = 0.35;
const SHOULDER_HALF = 0.055;
const BREAST_BOTTOM = 0.44;
const NIPPLE_Y0 = 0.38, NIPPLE_Y1 = 0.41;
const WAIST_BOTTOM = 0.475;
const SKIRT_BOTTOM = 0.60;
const BELLY_BOTTOM = 0.51;
const CROTCH_BOTTOM = 0.56;
const THIGH_BOTTOM = 0.72;
const KNEE_BOTTOM = 0.76;
const CALF_BOTTOM = 0.86;
const ANKLE_BOTTOM = 0.90;
const BREAST_OFFSET = 0.075;
const NIPPLE_R = 0.03;

function rowAt(my, p) {
  if (!p || !p.rows || !p.rows.length) return null;
  const h = Math.max(0.01, p.bbox.bottom - p.bbox.top);
  const y = p.bbox.top + my * h;
  let best = p.rows[0], bd = Math.abs(best.y - y);
  for (const row of p.rows) {
    const d = Math.abs(row.y - y);
    if (d < bd) { bd = d; best = row; }
  }
  return best;
}
function boxX(x, p) {
  const bw = Math.max(0.01, p.bbox.right - p.bbox.left);
  return (x - p.bbox.left) / bw;
}
function rowSegs(row, p) {
  const raw = (row && row.segs && row.segs.length) ? row.segs : (row ? [{ l: row.l, r: row.r }] : []);
  return raw.map((s) => ({ l: boxX(s.l, p), r: boxX(s.r, p) }));
}
function segAt(mx, row, p) {
  for (const s of rowSegs(row, p)) if (mx >= s.l - 0.004 && mx <= s.r + 0.004) return s;
  return null;
}
function bodySegOf(row, p) {
  const segs = rowSegs(row, p);
  if (!segs.length) return null;
  let best = null;
  for (const s of segs) {
    if (s.l <= 0.5 && s.r >= 0.5) { if (!best || (s.r - s.l) > (best.r - best.l)) best = s; }
  }
  if (best) return best;
  return segs.reduce((a, b) => ((b.r - b.l) > (a.r - a.l) ? b : a), segs[0]);
}
function coreHalfOf(p) {
  if (p._coreHalf != null) return p._coreHalf;
  // 裙摆宽、尾巴又会把整行并进来，所以核心半宽不能直接取整段宽度；按截图量到 0.20 上下。
  p._coreHalf = 0.20;
  return p._coreHalf;
}
// 躯干中心：不能每行取「该行段中心」——尾巴/裙摆会把中心拉右。
// 用胸口高度（0.33）那一行的本体段中心做固定中线。
function bodyCenterOf(p) {
  if (p._bodyCenter != null) return p._bodyCenter;
  const row = rowAt(0.33, p);
  const b = bodySegOf(row, p);
  p._bodyCenter = b ? (b.l + b.r) / 2 : 0.5;
  return p._bodyCenter;
}
// 独立段：尾巴（最右、宽大）、手（小段）、手臂（细长）。贴着躯干的段不会走到这里。
function limbZone(mx, my, row, body, p) {
  if (!body) return null;
  const seg = segAt(mx, row, p);
  if (!seg || seg === body) return null;
  const w = seg.r - seg.l;
  const rightOfBody = seg.l >= body.r - 0.012;
  if (my >= 0.25 && my <= 0.70 && rightOfBody && w >= 0.09) return 'tail';
  // 裙摆以下尾巴绕到最右侧；右腿在 0.45–0.65，不会碰到 0.80 以外
  if (my > 0.70 && my <= 0.95 && seg.l >= 0.80 && w >= 0.05) return 'tail';
  if (my >= 0.70) return null;
  if (my >= 0.36 && my <= 0.70 && w >= 0.008 && w <= 0.065) return 'hand';
  if (my >= 0.18 && my <= 0.75 && w > 0.02 && w <= 0.095) return 'arm';
  return null;
}
function zoneOf(mx, my, p) {
  if (!p) return 'body';
  const row = rowAt(my, p);
  const body = bodySegOf(row, p);
  const limb = limbZone(mx, my, row, body, p);
  if (limb) return limb;
  const center = bodyCenterOf(p);
  const dx = mx - center;
  const adx = Math.abs(dx);

  if (my < FACE_TOP) return 'head';
  if (my < FACE_BOTTOM) {
    if (adx <= FACE_HALF) {
      if (my >= MOUTH_Y0 && my <= MOUTH_Y1 && adx < MOUTH_HALF) return 'mouth';
      return 'face';
    }
    return 'hair';
  }
  if (my < NECK_BOTTOM) return adx > NECK_HALF ? 'hair' : 'neck';
  if (my < SHOULDER_BOTTOM) return adx > SHOULDER_HALF ? (dx < 0 ? 'shoulder_l' : 'shoulder_r') : 'chest';
  if (my < BREAST_BOTTOM) {
    if (my >= NIPPLE_Y0 && my <= NIPPLE_Y1 && Math.abs(adx - BREAST_OFFSET) < NIPPLE_R) {
      return dx < 0 ? 'nipple_l' : 'nipple_r';
    }
    return dx < 0 ? 'breast_l' : 'breast_r';
  }
  if (my < WAIST_BOTTOM) return 'waist';
  if (my < SKIRT_BOTTOM) {
    if (adx > coreHalfOf(p)) return 'skirt';
    if (my < BELLY_BOTTOM) return 'belly';
    if (my < CROTCH_BOTTOM) return 'crotch';
    return 'thigh_up';
  }
  if (my < THIGH_BOTTOM) {
    const segs = rowSegs(row, p);
    const leg = segAt(mx, row, p) || body;
    if (leg && segs.length >= 2) {
      const rel = (mx - leg.l) / Math.max(0.0001, leg.r - leg.l);
      const leftLeg = ((leg.l + leg.r) / 2) < 0.5;
      const inner = leftLeg ? rel > 0.5 : rel < 0.5;
      return inner ? 'thigh_in' : 'thigh_out';
    }
    return Math.abs(mx - 0.5) < 0.12 ? 'thigh_in' : 'thigh_out';
  }
  if (my < KNEE_BOTTOM) return 'knee';
  if (my < CALF_BOTTOM) return 'calf';
  if (my < ANKLE_BOTTOM) return 'ankle';
  if (my < 1.020) return 'foot';
  return 'body';
}

// 右键：不再弹菜单，直接和左键一样触发一次触摸互动（透明区仍穿透到下层窗口）
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (!interactive || dragging || performance.now() < suppressClickUntil) return;
  if (!(alphaAt(e.clientX, e.clientY) > 12)) return;
  if (!profile) { const p0 = scanProfile(); if (p0) profile = p0; }
  const p = profile;
  const at = toModelXY(e.clientX, e.clientY);
  if (!at) return;
  const clamp = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
  ipcRenderer.send('pet:tap', {
    nx: clamp(at.mx),
    ny: clamp(at.my),
    x: Math.round(e.clientX),
    y: Math.round(e.clientY),
    zone: zoneOf(at.mx, at.my, p),
    calibrated: !!at.calibrated,
  });
}, true);

// 左键只负责拖动：不再触发触摸互动。右键的 contextmenu 仍按上面的逻辑触发触摸。

// 标定接口：给一组窗口坐标（x/y）或模型坐标（mx/my），回 zone + 该行的分段
ipcRenderer.on('pet:zone-at', (_e, req) => {
  const id = req && req.id;
  const reply = (obj) => ipcRenderer.send('pet:zone-result', { id, ...obj });
  try {
    const p = profile || scanProfile();
    if (!p) return reply({ ok: false, error: 'no profile' });
    if (!profile) profile = p;
    let mx, my, calibrated = true;
    if (req && Number.isFinite(req.mx) && Number.isFinite(req.my)) {
      mx = req.mx; my = req.my;
    } else {
      const at = toModelXY(Number(req && req.x), Number(req && req.y));
      if (!at) return reply({ ok: false, error: 'bad coords' });
      mx = at.mx; my = at.my; calibrated = !!at.calibrated;
    }
    const row = rowAt(my, p);
    const segs = rowSegs(row, p);
    const body = bodySegOf(row, p);
    reply({
      ok: true, zone: zoneOf(mx, my, p),
      mx: +mx.toFixed(4), my: +my.toFixed(4), calibrated,
      segs: segs.map((s) => ({ l: +s.l.toFixed(4), r: +s.r.toFixed(4) })),
      segCount: segs.length,
      body: body ? { l: +body.l.toFixed(4), r: +body.r.toFixed(4) } : null,
      rowWidth: row ? +(row.w / Math.max(0.01, p.bbox.right - p.bbox.left)).toFixed(4) : 0,
      coreHalf: +coreHalfOf(p).toFixed(4),
    });
  } catch (e) { reply({ ok: false, error: String(e && e.message ? e.message : e) }); }
});

// 主进程要轮廓：扫一遍回传（一次性，用来标定分区 / 换模型后重标）
ipcRenderer.on('pet:zones-scan', () => {
  const p = scanProfile();
  if (p) profile = p;
  const neck = detectNeck(p);
  ipcRenderer.send('pet:zones-result', p ? { ok: true, bbox: p.bbox, rows: p.rows, neck, at: p.at } : { ok: false });
});

ipcRenderer.on('pet:zones-prime', () => {
  if (profile) return;
  const p = scanProfile();
  if (p) profile = p;
});

// 窗口尺寸 / fit 变了：模型在画布里的位置和大小都变了，剪影必须重扫，否则分区跟着漂
ipcRenderer.on('pet:zones-reset', () => {
  profile = null;
  setTimeout(() => { const p = scanProfile(); if (p) profile = p; }, 600);
});

// 左键按住拖动：从鼠标按下处起算位移，超过阈值才真正开始拖。
// 这样单击仍然只是触摸，拖完松手时浏览器补发的 click 也会被 suppressClickUntil 吃掉。
window.addEventListener('mousedown', (e) => {
  // 左键+左Alt 留给角色的服装交互（袜口拖拽），外壳不接管。
  if (e.button !== 0 || e.altKey) return;
  dragPress = { x: e.screenX, y: e.screenY };
  e.preventDefault();
}, true);

window.addEventListener('mousemove', (e) => {
  if (!dragPress || dragging) return;
  if (Math.hypot(e.screenX - dragPress.x, e.screenY - dragPress.y) < DRAG_THRESHOLD_PX) return;
  dragging = true;
  lookConfirmed = null; lookPending = null; lookCount = 0;
  ipcRenderer.send('pet:drag-start', dragPress);
}, true);

window.addEventListener('mouseup', () => {
  const pressed = !!dragPress;
  dragPress = null;
  if (!dragging) return;
  dragging = false;
  if (pressed) suppressClickUntil = performance.now() + 350;
  ipcRenderer.send('pet:drag-end');
  setTimeout(() => { lookConfirmed = null; evaluatePointer(); }, 60);
}, true);

window.addEventListener('blur', () => {
  dragPress = null;
  if (dragging) {
    dragging = false;
    suppressClickUntil = performance.now() + 350;
    ipcRenderer.send('pet:drag-end');
  }
});

ipcRenderer.on('pet:smart', (_e, on) => {
  smart = !!on;
  sendIgnore(true);
  if (!smart) { applyCursor(false); sendIgnore(false); }
});

// 分区互动总开关：面板 / 右键菜单 / CLI 都能改，即时生效，不用重启
ipcRenderer.on('pet:interactive', (_e, on) => {
  interactive = !!on;
  overNow = null;
  applyCursor(false);
  document.documentElement.style.cursor = 'default';
});

// Ctrl + 滚轮 = 微调桌宠尺寸（主进程改窗口，比例不变）
window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  ipcRenderer.send('pet:wheel-resize', e.deltaY > 0 ? -1 : 1);
}, { passive: false });

window.addEventListener('DOMContentLoaded', () => {
  sendIgnore(true);
  ipcRenderer.send('pet:need-smart');
});
