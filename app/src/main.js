const { app, BrowserWindow, Menu, ipcMain, screen, shell, clipboard, globalShortcut, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn, execFile } = require('node:child_process');

// —— 配置：所有外部依赖（鲸语仓库 / 模型 / Python / 端口 / 可选集成）都在 data/config.json ——
const CFG = require('./config');
const petProfile = require('./pet-profile');
const PKG = require('../package.json');   // /status 报版本，桥用它判断要不要换新外壳（P3-10）
const DATA = CFG.DATA_DIR;
app.setPath('userData', DATA);
app.setAppUserModelId('com.whale.pet.shell');
if (!app.requestSingleInstanceLock()) app.quit();

const loadCfg = CFG.load;
const saveCfg = CFG.save;

// 运行时路径对象；改了配置就调 refreshPaths() 重新摊平
let R = CFG.resolve();
let BASE = R.repo;          // 鲸语仓库目录（含 server.py）
let MODEL = R.model;        // 模型目录
let PYTHON = R.python;      // Python 解释器
let PYTHON_ARGS = R.pythonArgs || [];
let PORT = R.stagePort;     // 鲸语舞台端口
let REPO = BASE;
let MOOD_PORT = R.moodPort; // 本壳子的控制端口（情绪 / 气泡 / 指针 / 尺寸）
// 模型适配档案：精标 / 内置 / 通用。所有部位表、换装菜单都从这里来（P1）。
let PROFILE = null;
const profileInfo = () => (PROFILE ? PROFILE.describe : { status: 'none', label: petProfile.STATUS_LABEL.none, note: '档案还没加载' });
function applyProfile() {
  const p = PROFILE && PROFILE.profile;
  if (!p) return;
  SPLIT_MENU = Array.isArray(p.splits) ? p.splits : [];
  SPLIT_NAMES = new Set(SPLIT_MENU.map(([k]) => k));
  PART_KIND = p.partKind || {};
  PAGE_GEN += 1;
  PART_HIT_JS = buildPartHitJs(p);
}
function reloadProfile() {
  PROFILE = petProfile.load(R.model);
  applyProfile();
  plog(`profile: ${PROFILE.describe.status} model3=${PROFILE.describe.model3 || '-'} zones=${PROFILE.describe.zones} parts=${PROFILE.describe.parts}${PROFILE.describe.note ? ' | ' + PROFILE.describe.note : ''}`);
  return PROFILE.describe;
}
function refreshPaths() {
  R = CFG.resolve();
  BASE = R.repo; MODEL = R.model; PYTHON = R.python; PYTHON_ARGS = R.pythonArgs || []; PORT = R.stagePort; REPO = BASE; MOOD_PORT = R.moodPort;
  reloadProfile();
  return R;
}
const stageUrl = (fit) => `http://127.0.0.1:${PORT}/?stage=1${fit === 'full' ? '&fit=full' : ''}&fps=${stageFpsOf()}`;
// 舞台帧率：高刷屏（144/165Hz）上 rAF 会跑满，Live2D 每帧要做参数求解+物理+蒙皮，白烧 CPU。
// 默认锁 60，0 = 不限。改完要重载舞台页面才生效。
const stageFpsOf = (cfg) => {
  const v = Number((cfg || loadCfg()).stageFps);
  return Number.isFinite(v) && v >= 0 ? v : 60;
};
// 存新的帧率并重载舞台（面板和 /fps 都走这里）。只重载页面，不动窗口也不重启。
function applyStageFps(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 240) return false;
  saveCfg({ stageFps: Math.round(n) });
  if (win && !win.isDestroyed()) win.loadURL(stageUrl(loadCfg().fit)).catch(() => {});
  return true;
}
const LOG_FILE = path.join(DATA, 'pet.log');
function plog(msg) {
  try { fs.mkdirSync(DATA, { recursive: true }); fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${msg}\n`); } catch {}
}

let win = null, panel = null, serverChild = null, spawnedServer = false;
let dragTimer = null, smart = true, alwaysOnTop = true, interactive = true, bridgeOn = true;
let watcherChild = null, autoMood = true, voicing = false;
// 心情接口接了外部插件（目前是 dsh-mood）时，外壳不再自己随机改情绪，
// 也不再用触摸/语音的临时表情盖掉插件给的心情；只认 DSH 插件 POST /mood。
function externalMoodActive() {
  try {
    const c = loadCfg();
    return c.autoMood !== false && c.externalMood === true && String(c.moodProvider || '') === 'dsh-mood';
  } catch { return false; }
}
let voiceVolume = 0.5;   // 0..1，持久化在 config.json 的 voiceVolume
// 动作（追加任务 · 动作）：外壳只认 key，中文措辞的唯一真源在桥的 ACTION_VERB。
// 加一个新动作 = 在这张表里加一行 + 桥里加一行；部位判定完全不受影响。
// 拆分 / 换装：模型靠 Clothes* / key* 参数切部件，这些名字都能被舞台「粘住」常驻。
// 只在菜单和桥的白名单里用；真正的参数表在鲸语 profile.expressions 里（见 engine.mjs 的 setSticky）。
// 拆分 / 换装菜单：出厂 10 项来自内置档案，运行时由 <模型目录>/pet-profile.json 覆盖（P1）
let SPLIT_MENU = [];
let SPLIT_NAMES = new Set();
// 只闪一下的临时表情（回话期间生效，说完自动回正常）
const TEMP_EXPRESSIONS = new Set(['脸红', '流泪', '黑脸', '爱心眼', '圈圈眼', '＞＜', '屑屑眼', '流冷汗', '前倾', '兔牙']);
const RANDOM_GESTURES = ['hand_on_chest', 'point', 'grass'];
const ACTION_MENU = [
  ['touch', '碰'], ['pet', '摸'], ['pinch', '捏'], ['scratch', '挠'], ['poke', '扣'], ['pat', '拍'],
  ['nip', '掐'], ['kiss', '亲'], ['lick', '舔'], ['suck', '吸'], ['rub', '揉'],
];
const ACTION_KEYS = ACTION_MENU.map((a) => a[0]);
const ACTION_LABEL = Object.fromEntries(ACTION_MENU);
const normAction = (v) => (ACTION_KEYS.includes(v) ? v : 'touch');
let action = 'touch';    // 当前动作，持久化在 config.json 的 action
let lastSay = null;   // 最近一次实时合成的结果（给演示脚本判断节奏用）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 资源目录：assets 在仓库根，也就是 src 的上一层；打包后可能被搬到 resources 下，几处都试一遍。
// 以前这里少了 '..'，createFromPath 找不到文件就返回空图（图标相关功能因此永远空白）。
function assetPath(name) {
  const cands = [
    path.join(__dirname, '..', 'assets', name),
    path.join(__dirname, 'assets', name),
    path.join(process.resourcesPath || '', 'assets', name),
  ];
  for (const p of cands) { try { if (fs.existsSync(p)) return p; } catch {} }
  return cands[0];
}

function ping() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/state', timeout: 800 }, (res) => { res.resume(); resolve(true); });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

// 首次运行写默认配置（P2）：把「功能键」先落盘，别让用户在一张白纸上猜。
// 只写功能键，窗口坐标/尺寸交给程序自己记住；已存在的配置一律不动。
function ensureFirstRunConfig() {
  if (fs.existsSync(CFG.CFG_FILE)) return false;
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const profile = process.env.DSH_PROFILE || 'desktop';
  const defaults = {
    jingyuRepo: '',
    modelDir: '',
    pythonPath: '',
    dshWatch: true,
    dshSessionsDir: path.join(home, '.dsh', 'profiles', profile, 'sessions'),
    voicePrepare: path.join(__dirname, '..', 'tools', 'tts-voice.mjs'),
    voiceWavDir: path.join(DATA, 'voice'),
    bridgeUrl: 'http://127.0.0.1:61944/event',
    action: 'pet',
    speakReplies: false,
    bubblePos: 'left',
  };
  try {
    const next = { ...CFG.DEFAULTS, ...defaults };
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(CFG.CFG_FILE, JSON.stringify(next, null, 2) + '\n');
    plog('first-run config written: ' + CFG.CFG_FILE);
    return true;
  } catch (e) {
    plog('first-run config failed: ' + e.message);
    return false;
  }
}

// P2 · 修 S4：不再依赖 PATH 里的 node —— Electron 二进制本身就是 node（ELECTRON_RUN_AS_NODE=1），
// 用它跑 .mjs 与 node 等价，用户不需要单独装 Node.js。
function spawnNode(args, opts = {}) {
  const { env: extraEnv, ...rest } = opts || {};
  const env = { ...process.env, ...(extraEnv || {}), ELECTRON_RUN_AS_NODE: '1' };
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  return spawn(process.execPath, args, { windowsHide: true, ...rest, env });
}

// P3 · 孤儿清理：外壳带 --parent-pid=<DSH/Host pid> 启动，每 5 秒自检父进程；
// 父死（DSH 崩溃/被强杀）就自杀。Windows 不会因为父进程退出就杀子进程，这一条补上了。
function parentPidFromArgs() {
  const hit = process.argv.find((a) => a.startsWith('--parent-pid='));
  const fromArg = hit ? Number(hit.split('=')[1]) : 0;
  const fromEnv = Number(process.env.WHALE_PET_PARENT_PID || 0);
  const n = Number.isFinite(fromArg) && fromArg > 0 ? fromArg : (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 0);
  return n;
}
function watchParent() {
  const pid = parentPidFromArgs();
  if (!pid) { plog('no --parent-pid: 独立运行（开发/手动启动）'); return; }
  const alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e && e.code === 'EPERM'; } };
  plog(`watching parent pid=${pid}`);
  setInterval(() => {
    if (!alive(pid)) { plog(`parent ${pid} gone -> quit`); app.quit(); }
  }, 5000).unref?.();
}

// P3 · TTS worker：由外壳（Host/父进程派生的正常令牌）拉起，不再依赖启动文件夹/计划任务。
// 不能放进 DSH 工具子进程：那里 SAPI 会报「没有当前安全设置可用的语音」。
let ttsChild = null;
function pingPort(port, pathname = '/health') {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathname, timeout: 900 }, (res) => { res.resume(); resolve(true); });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}
async function ensureTtsWorker() {
  const port = 61945;
  if (await pingPort(port)) { plog('tts worker already up'); return true; }
  try {
    ttsChild = spawnNode([path.join(__dirname, '..', 'tools', 'tts-worker.mjs')], {
      stdio: 'ignore',
      env: { WHALE_TTS_PORT: String(port), WHALE_PET_DATA: DATA },
    });
    ttsChild.on('error', (e) => { ttsChild = null; plog('tts worker error: ' + e.message); });
    ttsChild.on('exit', () => { ttsChild = null; });
    plog('tts worker spawned pid=' + (ttsChild.pid || '?'));
  } catch (e) { plog('tts worker spawn failed: ' + e.message); return false; }
  for (let i = 0; i < 20; i++) {
    if (await pingPort(port)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
function killTree(child) {
  if (!child || !child.pid) return;
  try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {}
}

function startServer() {
  if (serverChild) return;
  // P2 · 修 S3：没 Python 时子进程会立刻 error，这里必须接住并告诉人，不能静默空白窗
  try {
    serverChild = spawn(PYTHON, [...PYTHON_ARGS, '-u', 'server.py', '--port', String(PORT)], {
      cwd: REPO,
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, L2D_MODEL_DIR: MODEL, PYTHONIOENCODING: 'utf-8' },
    });
  } catch (e) {
    serverChild = null;
    plog('python spawn threw: ' + e.message);
    reportStageError(`启动鲸语失败：${e.message}（Python 探测来源：${R.pythonSource}）`);
    return;
  }
  spawnedServer = true;
  serverChild.on('error', (e) => {
    serverChild = null;
    plog('python spawn error: ' + e.message);
    reportStageError(`找不到能用的 Python（探测来源：${R.pythonSource}）。可以在「设置…」里填 pythonPath，或装 Python 3.10+。`);
  });
  serverChild.on('exit', () => { serverChild = null; });
}

// 后台拉起 trio 时出错：把原因同时写日志、抛到面板、挂到 /status.stageError
let stageError = '';
function reportStageError(msg) {
  stageError = String(msg || '');
  plog('stage-error: ' + stageError);
  try { if (panel && !panel.isDestroyed()) panel.webContents.send('cfg:stage-error', stageError); } catch {}
}

// 「空窗」兜底（P2 · 修 S1）：窗口开了但舞台没画面时，12 秒后把设置面板顶上来并说明原因。
function watchStageReady() {
  const started = Date.now();
  const timer = setInterval(async () => {
    if (win && !win.isDestroyed() && stageError) { clearInterval(timer); createPanel(); return; }
    const ok = await ping().catch(() => false);
    const up = ok || await ping().catch(() => false);
    if (up) { clearInterval(timer); return; }
    if (Date.now() - started > 12000) {
      clearInterval(timer);
      const why = stageError || `鲸语舞台（127.0.0.1:${PORT}）12 秒内没起来。常见原因：鲸语目录填错、模型目录不对、Python 起不来，或者 61942 端口被别的进程占了。`;
      reportStageError(why);
      createPanel();
    }
  }, 1000);
  setTimeout(() => clearInterval(timer), 20000);
}

const MOODS = {
  happy: [['expression', { at: 0, duration: 2.6, name: '爱心眼', strength: 0.85, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { LeanInput: 10, AngleZ: 7, PositionX: 4, AngleY: -4 } }, { time: 0.9, values: { LeanInput: 14, AngleZ: 9, PositionX: 6, AngleY: 3 } }, { time: 1.6, values: { LeanInput: 9, AngleZ: 6, PositionX: 3, AngleY: -2 } }, { time: 2.2, values: { LeanInput: 3, AngleZ: 2, PositionX: 1, AngleY: 0 } }] }]],
  shy: [['expression', { at: 0, duration: 2.6, name: '脸红', strength: 0.9, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { LeanInput: 12, AngleZ: 9, AngleX: -12 } }, { time: 0.9, values: { LeanInput: 9, AngleZ: 7, AngleX: -9 } }, { time: 1.6, values: { LeanInput: 7, AngleZ: 5, AngleX: -6 } }, { time: 2.2, values: { LeanInput: 2, AngleZ: 2, AngleX: -2 } }] }]],
  excited: [['expression', { at: 0, duration: 2.6, name: '兔牙', strength: 0.9, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { LeanInput: 14, AngleZ: 10, PositionX: 6, AngleY: -6 } }, { time: 0.7, values: { LeanInput: 20, AngleZ: 13, PositionX: 9, AngleY: 5 } }, { time: 1.4, values: { LeanInput: 13, AngleZ: 9, PositionX: 5, AngleY: -3 } }, { time: 2.2, values: { LeanInput: 3, AngleZ: 2, PositionX: 1, AngleY: 0 } }] }]],
  thinking: [['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.3, values: { AngleY: 9, AngleZ: 5, LeanInput: 5 } }, { time: 1.0, values: { AngleY: 7, AngleZ: 4, LeanInput: 4 } }, { time: 1.7, values: { AngleY: 6, AngleZ: 3, LeanInput: 3 } }, { time: 2.2, values: { AngleY: 2, AngleZ: 1, LeanInput: 1 } }] }]],
  // 注意：模型里没有「眯眼」这个 exp3（2026-11-08 实测每次 sleepy 都 400），只保留缓慢下垂的轨迹。
  sleepy: [['trajectory', { at: 0, duration: 3.2, frames: [{ time: 0.2, values: { LeanInput: 9, AngleZ: 7, AngleY: -7, PositionY: -2 } }, { time: 0.9, values: { LeanInput: 11, AngleZ: 9, AngleY: -9, PositionY: -3 } }, { time: 1.6, values: { LeanInput: 9, AngleZ: 7, AngleY: -7, PositionY: -2 } }, { time: 2.2, values: { LeanInput: 3, AngleZ: 2, AngleY: -2, PositionY: 0 } }] }]],
  proud: [['expression', { at: 0, duration: 2.6, name: '屑屑眼', strength: 0.9, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleY: -9, LeanInput: 6, AngleZ: -4 } }, { time: 0.9, values: { AngleY: -7, LeanInput: 5, AngleZ: -3 } }, { time: 1.6, values: { AngleY: -6, LeanInput: 4, AngleZ: -3 } }, { time: 2.2, values: { AngleY: -2, LeanInput: 1, AngleZ: -1 } }] }]],
  sad: [['expression', { at: 0, duration: 2.6, name: '流泪', strength: 0.75, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleY: 9, LeanInput: -6, AngleZ: -4, PositionY: -2 } }, { time: 0.9, values: { AngleY: 10, LeanInput: -7, AngleZ: -5, PositionY: -3 } }, { time: 1.6, values: { AngleY: 8, LeanInput: -5, AngleZ: -3, PositionY: -2 } }, { time: 2.2, values: { AngleY: 2, LeanInput: -1, AngleZ: -1, PositionY: 0 } }] }]],
  annoyed: [['expression', { at: 0, duration: 2.6, name: '屑屑眼', strength: 0.9, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleX: 9, LeanInput: 6, AngleZ: 4 } }, { time: 0.8, values: { AngleX: -9, LeanInput: 6, AngleZ: -4 } }, { time: 1.4, values: { AngleX: 7, LeanInput: 5, AngleZ: 3 } }, { time: 2.2, values: { AngleX: 0, LeanInput: 0, AngleZ: 0 } }] }]],
  surprised: [['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { LeanInput: -9, AngleZ: -7, AngleY: -9, PositionY: 3, ParamEyeLOpen: 1.35, ParamEyeROpen: 1.35, ParamBrowLY: 0.6, ParamBrowRY: 0.6 } }, { time: 0.9, values: { LeanInput: -6, AngleZ: -5, AngleY: -6, PositionY: 2, ParamEyeLOpen: 1.3, ParamEyeROpen: 1.3, ParamBrowLY: 0.5, ParamBrowRY: 0.5 } }, { time: 1.6, values: { LeanInput: -4, AngleZ: -3, AngleY: -4, PositionY: 1, ParamEyeLOpen: 1.15, ParamEyeROpen: 1.15, ParamBrowLY: 0.3, ParamBrowRY: 0.3 } }, { time: 2.2, values: { LeanInput: 0, AngleZ: 0, AngleY: 0, PositionY: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamBrowLY: 0, ParamBrowRY: 0 } }] }]],
  greeting: [['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleY: -9, LeanInput: 5 } }, { time: 0.7, values: { AngleY: 7, LeanInput: 7 } }, { time: 1.3, values: { AngleY: -5, LeanInput: 5 } }, { time: 2.2, values: { AngleY: 0, LeanInput: 0 } }] }]],
  playful: [['expression', { at: 0, duration: 2.6, name: '兔牙', strength: 0.85, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleZ: 12, LeanInput: 8, AngleX: 7 } }, { time: 0.9, values: { AngleZ: 10, LeanInput: 7, AngleX: 5 } }, { time: 1.6, values: { AngleZ: 8, LeanInput: 6, AngleX: 3 } }, { time: 2.2, values: { AngleZ: 2, LeanInput: 1, AngleX: 0 } }] }]],
  neutral: [['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.3, values: { AngleZ: 3, LeanInput: 2 } }, { time: 1.0, values: { AngleZ: 2, LeanInput: 2 } }, { time: 1.7, values: { AngleZ: 1, LeanInput: 1 } }, { time: 2.2, values: { AngleZ: 0, LeanInput: 0 } }] }]],
  flustered: [['expression', { at: 0, duration: 2.6, name: '流冷汗', strength: 0.8, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleX: -11, LeanInput: 8 } }, { time: 0.8, values: { AngleX: 11, LeanInput: 8 } }, { time: 1.4, values: { AngleX: -7, LeanInput: 6 } }, { time: 2.2, values: { AngleX: 0, LeanInput: 0 } }] }]],
  confused: [['expression', { at: 0, duration: 2.6, name: '圈圈眼', strength: 0.85, layer: 'exclusive' }], ['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { AngleZ: -12, LeanInput: 7 } }, { time: 0.9, values: { AngleZ: -10, LeanInput: 6 } }, { time: 1.6, values: { AngleZ: -8, LeanInput: 5 } }, { time: 2.2, values: { AngleZ: -2, LeanInput: 1 } }] }]],
  pout: [['trajectory', { at: 0, duration: 2.4, frames: [{ time: 0.2, values: { LeanInput: -10, AngleZ: -8, AngleX: -8, ParamEyeLOpen: 0.2, ParamEyeROpen: 0.2, BrowInnerUp: 0.7, ParamMouthForm: -0.7 } }, { time: 0.9, values: { LeanInput: -8, AngleZ: -7, AngleX: -6, ParamEyeLOpen: 0.25, ParamEyeROpen: 0.25, BrowInnerUp: 0.6, ParamMouthForm: -0.6 } }, { time: 1.6, values: { LeanInput: -6, AngleZ: -5, AngleX: -4, ParamEyeLOpen: 0.4, ParamEyeROpen: 0.4, BrowInnerUp: 0.4, ParamMouthForm: -0.4 } }, { time: 2.2, values: { LeanInput: -1, AngleZ: -1, AngleX: -1, ParamEyeLOpen: 1, ParamEyeROpen: 1, BrowInnerUp: 0, ParamMouthForm: 0 } }] }]],
};
let lastInteract = Date.now(), lastMood = 0, lastTap = 0;

const MOOD_SCALE = 1.9; // 身体/头部动作统一放大倍数（调幅度就改这里）
const SCALE_KEYS = new Set(['LeanInput', 'AngleX', 'AngleY', 'AngleZ', 'PositionX', 'PositionY', 'PositionZ']);
function scaleMoodAction(kind, opt) {
  const o = { kind, ...opt };
  if (kind === 'trajectory' && Array.isArray(o.frames)) {
    o.frames = o.frames.map((f) => ({
      time: f.time,
      values: Object.fromEntries(Object.entries(f.values).map(([p, v]) => [p, SCALE_KEYS.has(p) ? Math.max(-30, Math.min(30, +(v * MOOD_SCALE).toFixed(2))) : v])),
    }));
  }
  return o;
}
function moodPlan(name, k) {
  const actions = (MOODS[name] || MOODS.neutral).map(([kind, opt]) => {
    const o = scaleMoodAction(kind, opt);
    o.strength = Math.max(0.15, Math.min(1, (opt.strength || 0.5) * k));
    return o;
  });
  const m = Object.keys(MOODS).includes(name) ? name : 'neutral';
  return { version: 1, title: `情绪 · ${m}`, intent: `情绪 · ${m}`, summary: `情绪 · ${m}`, actions };
}

function postPlan(plan) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ plan, backend: 'web' });
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/execute', method: 'POST', timeout: 6000, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => { res.resume(); try { plog('postPlan status ' + res.statusCode + ' ' + String(plan && plan.title)); } catch {} resolve(res.statusCode === 200 || res.statusCode === 201); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.write(body); req.end();
  });
}

// ---- 节律摇摆（待机时自动左右轻摆；用户动作来了让路）----
let planBusyUntil = 0;
let lastUserPlanAt = 0;
let swayEnabled = true;   // POST :61943/sway {"on":false} 可关（录制/实验用）
let swayCfg = { phys: 0, tilt: 0.6, period: 4.0, pivot: 100, mix: 0.9 };  // mix=AngleZ/AngleX 比例：0.9 抵消头部摆动，0 以头部摆为主（物理更活）  // phys=物理摆动倍率（腿/髋会跟着动），tilt=渲染层倾斜角度（度），period=周期（秒）

function planDuration(plan) {
  return Math.max(1, ...plan.actions.map((a) => Number(a.at || 0) + Number(a.duration || 2.5)));
}

function stopPlan() {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/stop', method: 'POST', timeout: 3000, headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } }, (res) => { res.resume(); resolve(true); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.write('{}'); req.end();
  });
}

async function runPlan(plan, userAction, marginMs = 900) {
  if (userAction && Date.now() < planBusyUntil) { await stopPlan(); await sleep(140); }
  else { const w = planBusyUntil - Date.now(); if (w > 0) await sleep(w + 60); }
  let ok = await postPlan(plan);
  // 舞台被联动 watcher 的短动作占着时会 400：说话/情绪比它优先，抢几次
  for (let i = 0; i < 4 && !ok; i++) { await stopPlan(); await sleep(180); ok = await postPlan(plan); }
  const dur = planDuration(plan);
  planBusyUntil = Date.now() + (ok ? dur * 1000 + marginMs : 400);
  if (userAction) lastUserPlanAt = Date.now();
  return ok;
}

// 待机摇摆分两层，各管一段：
//   phys  —— 动作层小幅物理摆动：AngleX 带一点「头转」，但髋/腿会被物理带着真的动（主人要的腿上有动作）
//   tilt  —— 渲染层 canvas 微倾：只在需要额外幅度时补一点，纯倾斜、不会带来任何关节动作
// 标定参考（±18 单位，头/上身/腿三段质心位移）：
//   AngleX    头 22.1 / 上身 16.1 / 腿 8.0   ← 摇头也最大，所以基础幅度只给 6
//   AngleZ    头 22.0 / 上身 9.5 / 腿 −8.5   ← 歪头 + 腿反向，补一点拧身感
//   LeanInput 纵向 −16.2（前后探身）          ← 主人否掉，不用
//   PositionX 整体平移 0.9px/单位             ← 补一点重心位移
// 注：ParamBodyAngle* / HipAngle* 全是物理输出，接口直接拒（"归作者物理控制"），所以别想直接驱动身体角度。
// 关键：AngleX 与 AngleZ **同号**时头部横移互相抵消（头几乎不转），身体/腿的位移却叠加。
// 之前写成反号，头位移 16.9px、身体 9.9px，所以看着像「一直在左右摇头」。
const SWAY_BASE = { AngleX: 8, AngleZ: 7, PositionX: 3 };
const swayMix = () => (Number.isFinite(Number(swayCfg.mix)) ? Number(swayCfg.mix) : 0.9);

function swayPlan() {
  const CYCLE = Number(swayCfg.period) || 4.0;
  const CYCLES = 2;
  const N = 9 * CYCLES;
  const D = +(CYCLE * CYCLES + 0.4).toFixed(2);
  const k = Math.max(0, Number(swayCfg.phys) || 0);
  const start = 0.16;
  const step = (D - 0.34) / N;
  const frames = [];
  for (let i = 0; i <= N; i++) {
    const t = +(start + i * step).toFixed(2);
    const ph = (i / N) * Math.PI * 2 * CYCLES;
    const s = Math.sin(ph);
    frames.push({ time: t, values: {
      AngleX: +(SWAY_BASE.AngleX * k * s).toFixed(2),
      AngleZ: +(SWAY_BASE.AngleZ * k * swayMix() * s).toFixed(2),
      PositionX: +(SWAY_BASE.PositionX * k * s).toFixed(2),
    } });
  }
  return { version: 1, title: '待机 · 摇摆', intent: '待机 · 摇摆', summary: '待机 · 摇摆', actions: [{ kind: 'trajectory', at: 0, duration: D, frames }] };
}

function startSway() {
  syncSway();
  setInterval(async () => {
    if (!swayEnabled) return;
    if (!(Number(swayCfg.phys) > 0)) return;
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    if (Date.now() < planBusyUntil + 250) return;
    if (Date.now() - lastUserPlanAt < 1500) return;
    const ok = await runPlan(swayPlan(), false, 380).catch(() => false);
    // 渲染层倾斜跟着这一发计划重锚相位，两层才不会互相抵消
    if (ok && Number(swayCfg.tilt) > 0) syncSwayPhase();
  }, 600);
}

function syncSwayPhase() {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`window.__petSwaySync && window.__petSwaySync(${Number(swayCfg.tilt) || 0}, ${Number(swayCfg.period) || 3.6}, ${Number(swayCfg.pivot) || 100})`).catch(() => {});
}

function syncSway() {
  if (!win || win.isDestroyed()) return;
  const tilt = Number(swayCfg.tilt) || 0;
  win.webContents.executeJavaScript(`window.__petSwaySet && window.__petSwaySet(${swayEnabled ? 'true' : 'false'}, ${tilt}, ${Number(swayCfg.period) || 3.6}, ${Number(swayCfg.pivot) || 100})`).catch(() => {});
}

async function sendMood(name, intensity = 0.6) {
  const now = Date.now();
  if (now - lastMood < 1200) return { ok: false, reason: 'cooldown' };
  const mood = Object.prototype.hasOwnProperty.call(MOODS, name) ? name : 'neutral';
  lastMood = now; lastInteract = now;
  // 联动 watcher 可能正占着舞台（会回 400），重试几发，别让情绪静默丢掉
  let ok = false;
  for (let i = 0; i < 3 && !ok; i++) {
    ok = await runPlan(moodPlan(mood, intensity), true);
    if (!ok) await sleep(240);
  }
  return { ok, emotion: mood };
}

// ---- 常驻外观（拆分/换装）：直接调舞台里引擎的 sticky 层，不经过 /api/execute ----
// 可以叠加：脱鞋 + 换裙子 + 尾巴关 同时生效；同一参数上的两项（体型1 / 体型2 / 默认体型）自动顶替。
function stageRun(js) {
  if (!win || win.isDestroyed()) return Promise.resolve(null);
  return win.webContents.executeJavaScript(js, true).catch(() => null);
}
function splitList() {
  const c = loadCfg();
  const arr = Array.isArray(c.splits) ? c.splits : [];
  const out = arr.map((x) => String(x || '').trim()).filter((x) => SPLIT_NAMES.has(x));
  const legacy = String(c.split || '').trim();   // 旧配置迁移
  if (legacy && SPLIT_NAMES.has(legacy) && !out.includes(legacy)) out.push(legacy);
  return [...new Set(out)];
}
function saveSplits(list) {
  saveCfg({ splits: [...new Set(list)].filter((x) => SPLIT_NAMES.has(x)), split: '' });
}
async function applySplit(name) {
  const n = String(name || '').trim();
  if (!n) return clearSplit();
  if (!SPLIT_NAMES.has(n)) return { ok: false, error: 'unknown split: ' + n };
  const r = await stageRun('window.__stageEngine && window.__stageEngine.setSticky(' + JSON.stringify(n) + ')');
  if (r && r.ok) {
    const list = splitList().filter((x) => !(r.replaced || []).includes(x));
    if (!list.includes(n)) list.push(n);
    saveSplits(list);
    plog('split + ' + n + ' -> [' + list.join(',') + ']' + (r.replaced && r.replaced.length ? ' replaced ' + r.replaced.join(',') : ''));
  } else plog('split failed ' + JSON.stringify(r));
  return r || { ok: false, error: 'stage engine not ready' };
}
async function removeSplit(name) {
  const n = String(name || '').trim();
  if (!n) return { ok: false, error: 'empty name' };
  const r = await stageRun('window.__stageEngine && window.__stageEngine.clearSticky(' + JSON.stringify(n) + ')');
  saveSplits(splitList().filter((x) => x !== n));
  plog('split - ' + n + ' -> [' + splitList().join(',') + ']');
  return r || { ok: false, error: 'stage engine not ready' };
}
async function clearSplit() {
  const r = await stageRun('window.__stageEngine && window.__stageEngine.clearSticky()');
  saveSplits([]);
  plog('split cleared (all)');
  return r || { ok: false, error: 'stage engine not ready' };
}
// 舞台（重）加载后把上次的拆分重新粘上：引擎要等模型加载完才存在，所以轮询等它
async function restoreSplit() {
  const list = splitList();
  if (!list.length) return null;
  for (let i = 0; i < 40; i++) {
    const ready = await stageRun('!!(window.__stageEngine && window.__stageEngine.setSticky)');
    if (ready) {
      for (const n of list) await applySplit(n);
      plog('split restored [' + splitList().join(',') + ']');
      return true;
    }
    await sleep(500);
  }
  plog('split restore timeout: ' + list.join(','));
  return null;
}

// 回话时她带的「临时表情」→ 一个限定在说话时长内的 expression 动作
function expressionCueActions(expression, durSec) {
  const name = String(expression || '').trim();
  if (!name || !TEMP_EXPRESSIONS.has(name)) return [];
  return [{ kind: 'expression', name, strength: 1, layer: 'exclusive', at: 0.15, duration: Math.max(1.6, Math.min(20, Number(durSec) || 3)) }];
}
// 没有指定表情/拆分时的随机动作（按概率，默认 0.7）
function randomAction(durSec) {
  const chance = Number(loadCfg().randomActionChance);
  const p = Number.isFinite(chance) ? chance : 0.7;
  if (p <= 0 || Math.random() >= p) return null;
  const dur = Math.max(1.6, Math.min(3.4, Number(durSec) || 3));
  if (Math.random() < 0.72) {
    const g = RANDOM_GESTURES[Math.floor(Math.random() * RANDOM_GESTURES.length)];
    return { kind: 'gesture', name: g, at: 0, duration: Math.max(2.2, dur) };
  }
  const names = [...TEMP_EXPRESSIONS].filter(n => n !== '流泪' && n !== '黑脸');
  const name = names[Math.floor(Math.random() * names.length)];
  return { kind: 'expression', name, strength: 0.9, layer: 'exclusive', at: 0.15, duration: dur };
}

function startMoodServer() {
  const srv = http.createServer((req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET' && req.url === '/status') return send(200, { ok: true, pid: process.pid, version: PKG.version, appRoot: R.appRoot, moods: Object.keys(MOODS), port: MOOD_PORT, voicing, lastSay, volume: voiceVolume, interactive, bridge: bridgeOn, action: action, actionLabel: ACTION_LABEL[action] || '', fps: stageFpsOf(), dock: loadCfg().dock || 'none', dockTitle: loadCfg().dockTitle || '', lastTouch: touchRing.length ? touchRing[touchRing.length - 1] : null, selfTalk: normSelfTalk(loadCfg().selfTalk), screenLook: normScreenLook(loadCfg().screenLook), voice: { listening: voiceListening, last: voiceLast, tts: voiceEnabled(), engine: 'huilan-indexTTS2-8100', mode: voiceMode, speakReplies }, splits: splitList(), names: [...SPLIT_NAMES], profile: profileInfo(), stageError, parentPid: parentPidFromArgs() });
    if (req.method === 'POST' && req.url === '/shutdown') {
      plog('shutdown requested by DSH host');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, pid: process.pid, quitting: true }), () => setTimeout(() => app.quit(), 40));
      return;
    }
    // 模型适配档案（P1）：向导/doctor 用它判断「精标 / 通用 / 未标定」
    if (req.method === 'GET' && req.url === '/profile') return send(200, { ok: true, ...profileInfo() });
    if (req.method === 'POST' && req.url === '/profile/reload') {
      try { refreshPaths(); return send(200, { ok: true, ...profileInfo() }); } catch (e) { return send(500, { ok: false, error: e.message }); }
    }
    // 气泡量测：头顶 y / 气泡实际位置与高度（排查「气泡压模型」用）
    if (req.method === 'GET' && req.url === '/bubble') {
      if (!win || win.isDestroyed()) return send(200, { ok: false, error: 'no window' });
      win.webContents.executeJavaScript('window.__petBubbleInfo ? window.__petBubbleInfo() : null')
        .then((v) => send(200, { ok: !!v, ...(v || {}) }))
        .catch((e) => send(200, { ok: false, error: e.message }));
      return;
    }
    // 拆分 / 换装（常驻外观）：GET /split 查当前；POST /split {"name":"脱鞋"|""}
    if (req.url === '/split' && (req.method === 'GET' || req.method === 'POST')) {
      const json = (code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(b); };
      if (req.method === 'GET') {
        stageRun('window.__stageEngine && window.__stageEngine.getSticky && window.__stageEngine.getSticky()')
          .then((cur) => json(200, { ok: true, splits: splitList(), stage: cur || null, names: [...SPLIT_NAMES] }))
          .catch((e) => json(200, { ok: false, error: e.message }));
        return;
      }
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
      req.on('end', async () => {
        try {
          const j = JSON.parse(raw || '{}');
          let r;
          if (j.clear) r = await clearSplit();
          else if (typeof j.name === 'string') r = j.off ? await removeSplit(j.name) : await applySplit(j.name);
          else return json(400, { ok: false, error: 'name or clear required' });
          return json(200, { ok: !!(r && r.ok), result: r, splits: splitList() });
        } catch (e) { return json(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 调试：关掉菜单（等同于点别处）
    if (req.method === 'POST' && req.url === '/menu-close') {
      hideMenu();
      send(200, { ok: true });
      return;
    }
    // 调试：模拟点击某个菜单项（id 见 GET /menu），验「点完不收起、勾选刷新」
    if (req.method === 'POST' && req.url === '/menu-invoke') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2048) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const id = String(j.id || '');
          const node = menuModel ? findMenuNode(menuModel.items, id) : null;
          const fn = menuHandlers && menuHandlers.get(id);
          if (!node || typeof fn !== 'function') return send(400, { ok: false, error: 'no such item: ' + id });
          try { fn({ checked: j.checked !== undefined ? !!j.checked : !node.checked }); } catch (e) { plog('menu click failed: ' + e.message); }
          if (node.closeAfter) hideMenu();
          else setTimeout(() => { if (menuWin && !menuWin.isDestroyed()) { menuModel = buildMenuModel(); try { menuWin.webContents.send('menu:data', menuModel); } catch {} } }, 40);
          send(200, { ok: true, id, label: node.label, closeAfter: !!node.closeAfter });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 调试：在指定坐标弹一次菜单（验锚定位置，不会因为鼠标移动而漂）
    if (req.method === 'POST' && req.url === '/menu-popup') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2048) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const x = Number(j.x), y = Number(j.y);
          const path_ = Array.isArray(j.path) ? j.path.map((n) => String(n)) : null;
          showMenu(Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null, path_);
          send(200, { ok: true, anchor: menuAnchor, path: menuOpenIds, windowBounds: win && !win.isDestroyed() ? win.getBounds() : null });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 只在调试时用：在舞台页面里执行 JS（验 sticky 层、量参数）
    if (req.method === 'POST' && req.url === '/stage-eval') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 8192) req.destroy(); });
      req.on('end', async () => {
        try {
          const j = JSON.parse(raw || '{}');
          const js = String(j.js || 'typeof window.__stageEngine');
          const r = await stageRun('(function(){ try { return ' + js + '; } catch (e) { return "ERR " + e.message; } })()');
          send(200, { ok: true, result: r });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 调试：把右键菜单构建一遍并返回结构（验菜单不炸、看有哪些项）
    if (req.method === 'GET' && req.url === '/menu') {
      try {
        const m = buildMenu();
        const items = m.items.map((it) => ({ label: it.label, sub: it.submenu && it.submenu.items ? it.submenu.items.map((x) => (x.type === 'separator' ? '---' : (x.submenu && x.submenu.items ? x.label + ' {' + x.submenu.items.map((y) => (y.type === 'separator' ? '|' : y.label)).join(' / ') + '}' : x.label))) : null }));
        send(200, { ok: true, count: items.length, items });
      } catch (e) { send(500, { ok: false, error: e.message }); }
      return;
    }
    // 调试：把面板「真正渲染的那份模型」原样返回（含 id / checked / children）。
    // 和 /menu 的区别：/menu 是给人看的摘要，这个给自动化验收读勾选状态用
    // （验「点一下会话，小圆点有没有立刻跟过去」这种只能看界面的问题）。
    if (req.method === 'GET' && req.url === '/menu-json') {
      try {
        const m = buildMenuModel();
        send(200, { ok: true, model: { items: m.items, open: m.open } });
      } catch (e) { send(500, { ok: false, error: e.message }); }
      return;
    }
    // 开关指针追踪：POST /cursor {"on":false,"amp":1}
    if (req.method === 'POST' && req.url === '/cursor') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          if (typeof j.on === 'boolean') cursorTrack = j.on;
          if (j.spin) spinAdvance();                                   // 调试：手动推一节（不转圈也能验）
          if (Number.isFinite(Number(j.turns))) {                       // 调试：改「一节几圈」不用重启
            spinTurns = Math.min(20, Math.max(2, Math.round(Number(j.turns))));
            saveCfg({ spinTurns });
          }
          if (j.reset) { spinStage = 0; spinClear(); spinSuspendedUntil = 0; spinCooldownUntil = 0; }
          saveCfg({ cursorTrack });
          lastCursorKey = '';
          if (!cursorTrack && win && !win.isDestroyed()) { try { win.webContents.send('pet:cursor', null); } catch {} }
          send(200, { ok: true, track: cursorTrack, spin: { stage: spinStage, suspendedMs: Math.max(0, spinSuspendedUntil - Date.now()), cooldownMs: Math.max(0, spinCooldownUntil - Date.now()) } });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/sway') return send(200, { ok: true, on: swayEnabled, ...swayCfg });
    // 指针追踪排查：窗口位置、全局指针、显示器与缩放、最近一次送出的载荷
    if (req.method === 'GET' && req.url === '/cursor') {
      if (!win || win.isDestroyed()) return send(200, { ok: false, error: 'no window' });
      const [wx, wy] = win.getPosition(); const [ww, wh] = win.getSize();
      const p = screen.getCursorScreenPoint();
      const z = spinZone(ww, wh);
      const zdx = p.x - (wx + z.cx), zdy = p.y - (wy + z.cy);
      return send(200, { ok: true, track: cursorTrack, win: { x: wx, y: wy, w: ww, h: wh },
        cursor: p, lastKey: lastCursorKey,
        spinZone: { ...z, dx: zdx, dy: zdy, dist: Math.round(Math.hypot(zdx, zdy)), inZone: inSpinZone(zdx, zdy, ww, wh) },
        spin: { stage: spinStage, suspendedMs: Math.max(0, spinSuspendedUntil - Date.now()), cooldownMs: Math.max(0, spinCooldownUntil - Date.now()), hist: spinHist.length, turns: spinTurns, accum: Number(spinAccum.toFixed(3)), dir: spinDir },
        displays: screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, work: d.workArea, scale: d.scaleFactor })) });
    }
    if (req.method === 'GET' && req.url === '/sway/plan') return send(200, swayPlan());
    // 摇摆参数：phys=物理摆动倍率（腿/髋跟着动），tilt=渲染层倾斜角度，period=周期
    if (req.method === 'POST' && req.url === '/sway') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2048) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          if (typeof j.on === 'boolean') swayEnabled = j.on;
          if (Number.isFinite(j.phys)) swayCfg.phys = Math.max(0, Math.min(3, j.phys));
          if (Number.isFinite(j.tilt)) swayCfg.tilt = Math.max(0, Math.min(4, j.tilt));
          if (Number.isFinite(j.amp)) swayCfg.tilt = Math.max(0, Math.min(4, j.amp)); // 兼容旧字段
          if (Number.isFinite(j.period)) swayCfg.period = Math.max(1.2, j.period);
          if (Number.isFinite(j.pivot)) swayCfg.pivot = Math.max(50, Math.min(110, j.pivot));
          if (Number.isFinite(j.mix)) swayCfg.mix = Math.max(-1.5, Math.min(1.5, j.mix));
          syncSway();
          send(200, { ok: true, on: swayEnabled, ...swayCfg });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 语音音量：0..1，立刻生效并写进 config.json
    if (req.method === 'POST' && req.url === '/volume') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const v = setVolume(Number(j.volume));
          send(200, { ok: true, volume: v });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 动作选择：调试 / CLI 也能改，等价于右键菜单里点一下（会写回 config.json）
    if (req.url === '/action' && (req.method === 'POST' || req.method === 'GET')) {
      if (req.method === 'GET') return send(200, { ok: true, action, label: ACTION_LABEL[action] || '', keys: ACTION_KEYS });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 512) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          if (!ACTION_KEYS.includes(j.action)) return send(400, { ok: false, error: 'unknown action', keys: ACTION_KEYS });
          action = j.action;
          saveCfg({ action });
          send(200, { ok: true, action, label: ACTION_LABEL[action] });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 自己说话：查配置/进度 + 手动跑一次判定（force 用于验收，不干等）
    // 注意：这是外壳 61943 的口，别和桥 61944 的 /say-self 混了。
    if (req.url === '/selftalk' && req.method === 'GET') {
      const st = normSelfTalk(loadCfg().selfTalk);
      const now = Date.now();
      selfTalkSpoken = selfTalkSpoken.filter((t) => now - t < 3600000);
      return send(200, {
        ok: true, ...st, quietHours: [...st.quietHours],
        lastInteractAgoSec: Math.round((now - lastInteract) / 1000),
        spokenThisHour: selfTalkSpoken.length,
        nextCheckInSec: Math.max(0, Math.round((selfTalkNextAt - now) / 1000)),
        quietNow: inQuietHours(new Date(), st.quietHours),
      });
    }
    if (req.url === '/selftalk/tick' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 512) req.destroy(); });
      req.on('end', () => {
        let force = false;
        try { force = !!(JSON.parse(raw || '{}') || {}).force; } catch {}
        selfTalkTick(force)
          .then((r) => send(200, { ok: true, ...r }))
          .catch((e) => send(500, { ok: false, error: e.message }));
      });
      return;
    }
    // 看屏幕：查配置/进度 + 手动跑一次判定 + 只截图不投递（验收用）
    // 注意：这是外壳 61943 的口，别和桥 61944 的 /look 混了。
    if (req.url === '/screenlook' && req.method === 'GET') {
      const st = normScreenLook(loadCfg().screenLook);
      const now = Date.now();
      screenLookHour = screenLookHour.filter((t) => now - t < 3600000);
      screenLookSpoken = screenLookSpoken.filter((t) => now - t < 86400000);
      let lastShot = null;
      try {
        if (fs.existsSync(LOOK_PNG)) {
          const buf = fs.readFileSync(LOOK_PNG);
          lastShot = { file: LOOK_PNG, bytes: buf.length, ...pngSizeOf(buf) };
        }
      } catch {}
      return send(200, {
        ok: true, ...st, quietHours: [...st.quietHours],
        lookedThisHour: screenLookHour.length,
        lookedToday: screenLookSpoken.length,
        nextCheckInSec: Math.max(0, Math.round((screenLookNextAt - now) / 1000)),
        quietNow: inQuietHours(new Date(), st.quietHours),
        lastShot,
      });
    }
    if (req.url === '/screenlook/tick' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 512) req.destroy(); });
      req.on('end', () => {
        let force = false;
        try { force = !!(JSON.parse(raw || '{}') || {}).force; } catch {}
        screenLookTick(force, force ? 'force' : 'auto')
          .then((r) => send(200, { ok: true, ...r }))
          .catch((e) => send(500, { ok: false, error: e.message }));
      });
      return;
    }
    if (req.url === '/screenlook/shot' && req.method === 'POST') {
      // 只截图不投递：验收截图脚本 / 调 maxEdge 用，不消耗上限
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 512) req.destroy(); });
      req.on('end', () => {
        let maxEdge = normScreenLook(loadCfg().screenLook).maxEdge;
        try { const j = JSON.parse(raw || '{}') || {}; if (Number.isFinite(Number(j.maxEdge))) maxEdge = Number(j.maxEdge); } catch {}
        maxEdge = Math.min(2560, Math.max(480, Math.round(maxEdge)));
        captureScreen(maxEdge)
          .then((shot) => {
            const dims = pngSizeOf(shot.png);
            plog('screen-look: shot ' + dims.width + 'x' + dims.height + ' ' + shot.bytes + 'B (maxEdge=' + maxEdge + ')');
            send(200, { ok: true, file: shot.file, bytes: shot.bytes, ...dims, maxEdge });
          })
          .catch((e) => send(500, { ok: false, error: e.message }));
      });
      return;
    }
    // 分区点击：外部（CLI / 调试 / 测试）也能触发一次「主人点了这里」
    if (req.method === 'POST' && req.url === '/touch') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2048) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          lastTap = 0;   // 调试入口不去抖
          const ev = handleTouch(j);
          send(200, { ok: !!ev, event: ev || null });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 最近的点触事件：主人都点了哪儿、点了几下
    if (req.method === 'GET' && req.url.startsWith('/touches')) {
      let n = 20;
      try { n = Math.max(1, Math.min(200, Number(new URL('http://x' + req.url).searchParams.get('limit')) || 20)); } catch {}
      return send(200, { ok: true, items: touchRing.slice(-n) });
    }
    // 临时诊断：摆一个「可复现」的标定姿势（停动作 + 角度参数归零 + 冻结）
    // 单点标定（新方案）：点击 -> drawable/part 命中 -> 26 key；页面里没模型就退回剪影分带
    if (req.method === 'GET' && req.url.startsWith('/zone-part')) {
      if (!win || win.isDestroyed()) return send(400, { ok: false, error: 'no window' });
      let u;
      try { u = new URL('http://x' + req.url); } catch { return send(400, { ok: false, error: 'bad url' }); }
      const px = Number(u.searchParams.get('x')), py = Number(u.searchParams.get('y'));
      if (!Number.isFinite(px) || !Number.isFinite(py)) return send(400, { ok: false, error: 'need x&y' });
      requestPartHit(px, py).then(async (r) => {
        const pz = r && r.ok ? partZoneOf(r) : null;
        let fb = null;
        if (!pz) { try { fb = await requestZoneAt({ x: px, y: py }); } catch {} }
        send(200, {
          ok: true,
          source: pz ? 'part' : 'bbox',
          zone: pz ? pz.zone : (fb && fb.ok ? fb.zone : null),
          part: pz || null,
          hits: r && r.ok ? r.hits.slice(0, 6) : [],
          bbox: pz ? null : (fb || null),
          error: r && !r.ok ? r.error : null,
        });
      }).catch((e) => send(500, { ok: false, error: e.message }));
      return;
    }
    // 标定套件（P1）：工具先取这两样，再让用户涂色
    if (req.method === 'GET' && req.url.startsWith('/calib/kit')) {
      requestAffine().then((r) => {
        if (!r || !r.ok) return send(500, { ok: false, error: (r && r.error) || 'no window' });
        return send(200, { ok: true, ...r, palette: ZONE_COLORS, chars: zoneChars(), profile: profileInfo() });
      }).catch((e) => send(500, { ok: false, error: e.message }));
      return;
    }
    if (req.method === 'GET' && req.url.startsWith('/calib/base')) {
      if (!win || win.isDestroyed()) return send(400, { ok: false, error: 'no window' });
      win.capturePage().then((img) => {
        const png = img.toPNG();
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': 'no-store' });
        res.end(png);
      }).catch((e) => send(500, { ok: false, error: e.message }));
      return;
    }
    // 标定自检（P1）：每种区字母抽几格跑真实命中 → 哪些区点不中
    if (req.method === 'GET' && req.url.startsWith('/zone-selftest')) {
      let per = 24;
      try { per = Number(new URL('http://x' + req.url).searchParams.get('per')) || 24; } catch {}
      requestZoneProbe(per)
        .then((r) => send(200, r || { ok: false, error: 'no probe' }))
        .catch((e) => send(500, { ok: false, error: e.message }));
      return;
    }
    // 单点标定：GET /zone?x=&y=（窗口坐标）或 /zone?mx=&my=（剪影坐标，0..1）
    if (req.method === 'GET' && (req.url.startsWith('/zone?') || req.url === '/zone')) {
      let u;
      try { u = new URL('http://x' + req.url); } catch { return send(400, { ok: false, error: 'bad url' }); }
      const num = (k) => { const v = u.searchParams.get(k); return v === null ? null : Number(v); };
      const x = num('x'), y = num('y'), mx = num('mx'), my = num('my');
      const q = Number.isFinite(mx) && Number.isFinite(my) ? { mx, my }
        : (Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null);
      if (!q) return send(400, { ok: false, error: 'need x&y or mx&my' });
      requestZoneAt(q).then((r) => send(200, r)).catch((e) => send(500, { ok: false, error: e.message }));
      return;
    }
    // 分区标定：扫一遍透明轮廓，返回剪影包围盒 + 每行宽度 + 自动找到的脖子位置
    if (req.method === 'GET' && req.url.startsWith('/zones')) {
      const force = /scan/.test(req.url);
      const job = (force || !zoneScan) ? requestZoneScan() : Promise.resolve(zoneScan);
      job.then((r) => send(200, { ok: !!r.ok, cached: !force && !!zoneScan, zones: r })).catch((e) => send(500, { ok: false, error: e.message }));
      return;
    }
    if (req.method === 'POST' && req.url === '/say') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 20000) req.destroy(); });
      req.on('end', async () => {
        try {
          const j = JSON.parse(raw || '{}');
          const ms = Number(j.ms) || 6000;
          const text = String(j.text || '');
          // 她回话时带的两个通道：expression = 临时表情（说话期间），split = 永久换装
          const expression = String(j.expression || '').trim();
          const split = String(j.split || '').trim();
          if (split) applySplit(split).catch(() => {});
          if (j.voice && speakReplies) {
            if (voicing) { send(200, { ok: false, busy: true }); return; }
            send(200, { ok: true, queued: true, early: !!j.early });
            petWait();   // 气泡先变三个点（合成期间就是这个等待态，说好过）
            // early：表情和手势不用等合成，先把脸换过去、手抬起来，省得那几秒像块木头。
            // 正文仍然等合成好了一起出（气泡/口型/声音同帧），这点别再改。
            if (j.early) {
              const earlyMs = Math.max(6000, Math.min(20000, text.length * 320));
              runPlan({ version: 1, title: '说话', intent: '说话', summary: '说话', actions: sayActions(earlyMs, j.emotion, [0.05, 0.05], j.gesture) }, true).catch(() => {});
            }
            prepareAndSay(text, j.emotion, j.gesture, expression, split);
            return;
          }
          say(text, false, ms);
          if (j.audio && win && !win.isDestroyed()) { try { win.webContents.executeJavaScript('window.__petPlay && window.__petPlay(' + JSON.stringify(String(j.audio)) + ')').catch(() => {}); } catch {} }
          const durSec = Math.max(1, ms / 1000);
          const extra = expressionCueActions(expression, durSec);
          if (!extra.length) { const rnd = randomAction(durSec); if (rnd) extra.push(rnd); }
          if (extra.length) plog('cue: ' + extra.map((a) => a.kind + ':' + a.name).join(',') + (split ? ' split:' + split : ''));
          runPlan({ version: 1, title: '说话', intent: '说话', summary: '说话', actions: sayActions(ms, j.emotion, j.mouth, j.gesture, extra) }, true).catch(() => {});
          send(200, { ok: true, mouth: ms });
        }
        catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 语音对话：隐藏录音窗的页面 + 录音状态 + 音频上传（转交桥的 /listen）
    if (req.method === 'GET' && req.url.split('?')[0] === '/voice-ui') {
      try {
        const html = fs.readFileSync(path.join(__dirname, 'voice-ui.html'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('voice-ui missing: ' + e.message);
      }
      return;
    }
    if (req.method === 'POST' && req.url === '/voice/toggle') {
      voiceToggle('http').then((r) => send(200, r)).catch((e) => send(500, { ok: false, error: e.message }));
      return;
    }
    if (req.method === 'POST' && req.url === '/voice/mode') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', () => {
        let m = 'single';
        try { m = String((JSON.parse(raw || '{}') || {}).mode || 'single'); } catch {}
        setVoiceMode(m).then((r) => send(200, r)).catch((e) => send(500, { ok: false, error: e.message }));
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/voice/speak') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          speakReplies = !!j.on;
          saveCfg({ speakReplies });
          plog('voice: speakReplies -> ' + speakReplies);
          send(200, { ok: true, speakReplies });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/voice-state') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
      req.on('end', () => {
        let j = {};
        try { j = JSON.parse(raw || '{}'); } catch {}
        voiceListening = !!j.listening;
        if (j.device) plog('voice: input device "' + String(j.device).slice(0, 80) + '"');
        if (j.error) {
          plog('voice: stopped (' + j.error + (j.reason ? ', ' + j.reason : '') + ')');
          if (j.error === 'no speech') say('没听到…再说一次？', false, 2500);
        }
        send(200, { ok: true, listening: voiceListening });
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/voice/device') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2048) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          if (typeof j.device === 'string') saveCfg({ voiceInputDevice: j.device });
          if (typeof j.raw === 'boolean') saveCfg({ voiceInputRaw: j.raw });
          if (voiceWin && !voiceWin.isDestroyed()) { try { voiceWin.destroy(); } catch {} voiceWin = null; }
          createVoiceWindow();
          const c = loadCfg();
          plog('voice: device -> "' + String(c.voiceInputDevice || 'default') + '" raw=' + !!c.voiceInputRaw);
          send(200, { ok: true, device: c.voiceInputDevice || '', raw: !!c.voiceInputRaw });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/voice/devices') {
      if (!voiceWin || voiceWin.isDestroyed()) return send(200, { ok: false, error: 'no voice window' });
      voiceWin.webContents.executeJavaScript(`(async function(){
        try {
          var ds = await navigator.mediaDevices.enumerateDevices();
          return { ok: true, devices: ds.filter(function(d){ return d.kind === 'audioinput'; }).map(function(d){ return { id: d.deviceId, label: d.label, default: d.deviceId === 'default' }; }) };
        } catch (e) { return { ok: false, error: e.message }; }
      })()`, true).then((r) => send(200, r || { ok: false })).catch((e) => send(500, { ok: false, error: e.message }));
      return;
    }
    if (req.method === 'POST' && req.url === '/voice/eval') {
      if (!voiceWin || voiceWin.isDestroyed()) return send(200, { ok: false, error: 'no voice window' });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 8192) req.destroy(); });
      req.on('end', () => {
        let js = 'typeof window.__voiceToggle';
        try { js = String((JSON.parse(raw || '{}') || {}).js || js); } catch {}
        voiceWin.webContents.executeJavaScript(js, true)
          .then((r) => send(200, { ok: true, result: r }))
          .catch((e) => send(500, { ok: false, error: e.message }));
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/voice/level') {
      if (!voiceWin || voiceWin.isDestroyed()) return send(200, { ok: false, error: 'no voice window' });
      voiceWin.webContents.executeJavaScript('window.__voiceState ? window.__voiceState() : null', true)
        .then((r) => send(200, { ok: !!r, ...(r || {}) }))
        .catch((e) => send(500, { ok: false, error: e.message }));
      return;
    }
    if (req.method === 'POST' && req.url === '/voice') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 8 * 1024 * 1024) req.destroy(); });
      req.on('end', async () => {
        voiceListening = false;
        try {
          const j = JSON.parse(raw || '{}');
          const audio = String(j.audio || '');
          if (!audio) return send(400, { ok: false, error: 'empty audio' });
          plog('voice: upload ' + Math.round(audio.length / 1024) + 'KB, dur=' + (j.durationMs || '?') + 'ms peak=' + (j.peak != null ? j.peak : '?') + ' thr=' + (j.thr != null ? j.thr : '?'));
          if (!externalMoodActive()) sendMood('neutral', 0.2).catch(() => {});
          closeVoiceGate('utterance sent');   // 常开：发送后先关门，别把她自己的回复录进去
          // 桥调用本地 SenseVoice；首次加载模型可能要十几秒，给足时间。
          const r = await bridgeJson('/listen', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ audio, durationMs: j.durationMs || 0 }),
          }, 60000);
          if (!r || r.ok === false) {
            const why = (r && (r.error || r.skipped)) || 'bridge';
            plog('voice: listen failed ' + why);
            openVoiceGate('listen failed: ' + why);   // 这轮没投出去：立刻恢复听，别卡死
            return send(200, { ok: false, error: why });
          }
          voiceLast = { at: Date.now(), text: r.text || '', ms: r.ms || 0, chars: String(r.text || '').length };
          plog('voice: heard "' + String(r.text || '').slice(0, 60) + '" in ' + (r.ms || 0) + 'ms');
          waitTurnThenOpenGate('voice turn');   // 等模型回合 + 朗读结束再开下一轮
          send(200, { ok: true, text: r.text, ms: r.ms });
        } catch (e) {
          plog('voice: upload failed ' + e.message);
          send(500, { ok: false, error: e.message });
        }
      });
      return;
    }
    // Chromium 自带 speechSynthesis 探针：列出可用音色，可选试念一句。
    // 用于判断「渲染进程内朗读」能否作为 SAPI 子进程失败时的备用方案。
    if (req.method === 'POST' && req.url === '/tts-probe') {
      return send(410, { ok: false, error: '系统语音探针已移除：回澜桌宠只走自定义 IndexTTS2-8100' });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
      req.on('end', () => {
        let text = '';
        try { text = String((JSON.parse(raw || '{}') || {}).speak || ''); } catch {}
        if (!win || win.isDestroyed()) return send(200, { ok: false, error: 'no window' });
        const js = `(function(){
          return new Promise(function(resolve){
            var done = false;
            function finish(){
              if (done) return; done = true;
              var vs = (window.speechSynthesis ? speechSynthesis.getVoices() : []).map(function(v){ return v.name + '|' + v.lang; });
              resolve({ supported: !!window.speechSynthesis, voices: vs });
            }
            if (!window.speechSynthesis) return resolve({ supported: false, voices: [] });
            if (speechSynthesis.getVoices().length) finish();
            else { speechSynthesis.onvoiceschanged = finish; setTimeout(finish, 1500); }
          });
        })()`;
        win.webContents.executeJavaScript(js, true)
          .then((r) => {
            if (text && r && r.supported) {
              const safe = JSON.stringify(text);
              win.webContents.executeJavaScript(`(function(){ var u=new SpeechSynthesisUtterance(${safe}); u.lang='zh-CN'; u.rate=1.0; speechSynthesis.cancel(); speechSynthesis.speak(u); return true; })()`).catch(() => {});
            }
            send(200, { ok: true, ...(r || {}) });
          })
          .catch((e) => send(200, { ok: false, error: e.message }));
      });
      return;
    }
    // 试念并回报 speechSynthesis 的事件：用来区分「没播」和「播了但没声音」。
    if (req.method === 'POST' && req.url === '/tts-speak') {
      return send(410, { ok: false, error: '系统语音已移除：回澜桌宠只走自定义 IndexTTS2-8100' });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
      req.on('end', () => {
        let text = '你好呀，这是朗读测试。';
        let voice = '';
        try { const j = JSON.parse(raw || '{}') || {}; if (j.text) text = String(j.text); if (j.voice) voice = String(j.voice); } catch {}
        if (!win || win.isDestroyed()) return send(200, { ok: false, error: 'no window' });
        const js = `(function(){
          return new Promise(function(resolve){
            if (!window.speechSynthesis) return resolve({ supported: false });
            var t0 = Date.now(), events = [];
            var u = new SpeechSynthesisUtterance(${JSON.stringify(text)});
            u.lang = 'zh-CN'; u.rate = 1; u.volume = 1;
            var vs = speechSynthesis.getVoices();
            var want = ${JSON.stringify(voice)};
            var v = want ? vs.filter(function(x){ return x.name.indexOf(want) === 0; })[0] : null;
            if (v) u.voice = v;
            u.onstart = function(){ events.push({ ev: 'start', ms: Date.now() - t0 }); };
            u.onerror = function(e){ events.push({ ev: 'error', ms: Date.now() - t0, error: e.error }); };
            u.onend = function(){ events.push({ ev: 'end', ms: Date.now() - t0 }); };
            speechSynthesis.cancel();
            speechSynthesis.speak(u);
            setTimeout(function(){
              resolve({ supported: true, events: events, speaking: speechSynthesis.speaking, pending: speechSynthesis.pending, paused: speechSynthesis.paused,
                        voice: u.voice ? u.voice.name : null, volume: u.volume, rate: u.rate });
            }, 5000);
          });
        })()`;
        win.webContents.executeJavaScript(js, true)
          .then((r) => send(200, { ok: true, ...(r || {}) }))
          .catch((e) => send(500, { ok: false, error: e.message }));
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/mood') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 8192) req.destroy(); });
      req.on('end', async () => {
        try { const j = JSON.parse(raw || '{}'); const r = await sendMood(j.emotion, j.intensity); send(200, r); }
        catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 贴窗口：POST /dock {"mode":"left|right|none","title":"DeepSeek Harness"}
    if (req.method === 'POST' && req.url === '/dock') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', async () => {
        try {
          const j = JSON.parse(raw || '{}');
          const r = await applyDock(j.mode || loadCfg().dock, { title: j.title });
          send(r.ok ? 200 : 404, r);
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/size') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const w = Math.max(240, Math.min(1600, Number(j.width) || 380));
          const h = Math.max(360, Math.min(2000, Number(j.height) || 680));
          setSize(w, h);
          send(200, { ok: true, width: w, height: h });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 摆位置（和拖拽一样会记住，省得改尺寸后还得手动拖回去）
    if (req.method === 'POST' && req.url === '/position') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 512) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          if (!win || win.isDestroyed()) return send(400, { ok: false, error: 'no window' });
          const x = Math.round(Number(j.x)), y = Math.round(Number(j.y));
          if (!Number.isFinite(x) || !Number.isFinite(y)) return send(400, { ok: false, error: 'bad x/y' });
          win.setPosition(x, y);
          saveCfg({ x, y });
          send(200, { ok: true, x, y });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 分区互动总开关：GET 读、POST 设（不带 on 就是切换）
    if (req.url === '/interactive' && (req.method === 'GET' || req.method === 'POST')) {
      if (req.method === 'GET') return send(200, { ok: true, interactive });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 256) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const on = typeof j.on === 'boolean' ? j.on : !interactive;
          send(200, { ok: true, interactive: setInteractive(on, true) });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 模型桥接开关：点触要不要叫醒 DSH 会话
    if (req.url === '/bridge' && (req.method === 'GET' || req.method === 'POST')) {
      if (req.method === 'GET') return send(200, { ok: true, bridge: bridgeOn, url: String(loadCfg().bridgeUrl || '') });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 256) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const on = typeof j.on === 'boolean' ? j.on : !bridgeOn;
          send(200, { ok: true, bridge: setBridge(on, true) });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 舞台帧率：GET 读、POST 设（0 = 不限帧），改完重载舞台页面才生效
    if (req.url === '/fps' && (req.method === 'GET' || req.method === 'POST')) {
      if (req.method === 'GET') return send(200, { ok: true, fps: stageFpsOf() });
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 256) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const v = Number(j.fps);
          if (!applyStageFps(v)) throw new Error('fps 要在 0..240 之间（0 = 不限）');
          send(200, { ok: true, fps: stageFpsOf() });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    // 打开尺寸滑杆面板（右键菜单也是走这里）
    if (req.method === 'POST' && req.url === '/panel') { createPanel(); send(200, { ok: true }); return; }
    // 把窗口叫回来（隐藏后靠 Ctrl+Alt+P 或这个接口找回）
  if (req.method === 'POST' && req.url === '/show') {
    if (!win || win.isDestroyed()) createWindow();
    if (win && !win.isDestroyed()) { win.show(); win.focus(); }
    send(200, { ok: true, visible: !!(win && win.isVisible()) });
    return;
  }
  // 和右键「隐藏」同一件事：只收起角色窗口，不退出进程、不停 TTS。
  if (req.method === 'POST' && req.url === '/hide') {
    if (win && !win.isDestroyed()) win.hide();
    send(200, { ok: true, visible: !!(win && !win.isDestroyed() && win.isVisible()) });
    return;
  }
    // 全身 / 近景：换的是舞台的 fit 参数，不走窗口大小
    if (req.method === 'POST' && req.url === '/fit') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(raw || '{}');
          const fit = j.fit === 'portrait' ? 'portrait' : 'full';
          saveCfg({ fit });
          loadStage();
          send(200, { ok: true, fit });
        } catch (e) { send(400, { ok: false, error: e.message }); }
      });
      return;
    }
    send(404, { ok: false, error: 'not found' });
  });
  srv.on('error', () => {});
  srv.listen(MOOD_PORT, '127.0.0.1');
}

function idleTick() {
  if (externalMoodActive()) return;
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  if (Date.now() - lastInteract < 120000 || Date.now() - lastMood < 120000) return;
  const pick = ['sleepy', 'neutral', 'happy', 'thinking'];
  sendMood(pick[Math.floor(Math.random() * pick.length)], 0.35);
}

// ---- 自己说话（Step 4）----
// 静置时按配置概率自己冒一句。默认关；默认 model 模式（按当前选中会话的人设即兴），
// 也可以切 canned（本地台词池，0 token）。判定节奏：每隔 intervalMin 分钟看一次，每次按 chance 命中。
// 清单原文的「距上次互动 >= intervalMin」仍然成立——因为计数器从最后一次互动/发声重新开始。
const SELF_TALK = [
  { e: 'sleepy',    t: ['唔…主人好久没理我了', '（抱着膝盖发呆）', '有点困了…再撑一会儿'] },
  { e: 'proud',     t: ['我一个人也待得住哦', '哼，才没有在等你', '忙你的吧，我自己玩'] },
  { e: 'shy',       t: ['那个…主人，我在这儿呢', '偷偷看你一眼…', '（把裙角捏了捏）'] },
  { e: 'happy',     t: ['今天也是好天气呢', '嘿嘿，刚才想到一件开心的事', '桌面有点乱，我帮你看着'] },
  { e: 'thinking',  t: ['嗯…这个图标是什么意思呢', '我在想，主人现在在做什么', '（歪头）好像听到什么声音'] },
  { e: 'playful',   t: ['戳戳…主人不在，那我就自己玩了', '嘿嘿，找到了一个好玩的地方', '发呆也是正经事'] },
  { e: 'neutral',   t: ['安静一会儿也不错', '我就在这儿，不吵你', '（伸了个懒腰）'] },
  { e: 'annoyed',   t: ['主人再不出现，我就要生气了', '哼，晾我这么久', '算了，我自己找事做'] },
  { e: 'flustered', t: ['啊…刚才是不是被看到了', '没、没什么，我自言自语而已'] },
  { e: 'excited',   t: ['主人主人，我刚才发现…啊，算了', '有点想被摸摸头了…'] },
];

function normSelfTalk(raw) {
  const d = { enabled: false, intervalMin: 30, maxPerHour: 3, quietHours: [23, 8], chance: 0.6, style: 'model' };
  if (!raw || typeof raw !== 'object') return d;
  const out = { ...d, quietHours: [...d.quietHours] };
  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
  const iv = Number(raw.intervalMin);
  if (Number.isFinite(iv)) out.intervalMin = Math.min(240, Math.max(1, Math.round(iv)));
  const mp = Number(raw.maxPerHour);
  // -1 = 不限（不封顶）；0 = 不说；其余 1–20
  if (Number.isFinite(mp)) out.maxPerHour = mp === -1 ? -1 : Math.min(20, Math.max(0, Math.round(mp)));
  const ch = Number(raw.chance);
  if (Number.isFinite(ch)) out.chance = Math.min(1, Math.max(0, ch));
  const q = raw.quietHours;
  if (Array.isArray(q) && q.length === 2
    && q.every((n) => Number.isFinite(Number(n)) && Number(n) >= 0 && Number(n) <= 23)) {
    out.quietHours = [Math.round(Number(q[0])), Math.round(Number(q[1]))];
  }
  if (raw.style === 'canned' || raw.style === 'model') out.style = raw.style;
  return out;
}

// 安静时段跨零点：默认 [23, 8] = 23:00–07:59 不说
function inQuietHours(d, qh) {
  const h = d.getHours();
  const [a, b] = qh;
  return a <= b ? (h >= a && h < b) : (h >= a || h < b);
}

let selfTalkSpoken = [];    // 最近一小时的发声时间戳（滚动窗口，重启清零）
let selfTalkNextAt = 0;     // 下一次判定的最早时间；0 = 现在就可以
let selfTalkNextFor = 0;    // selfTalkNextAt 是按哪个 intervalMin 算的（改配置时用来作废旧节奏）
let selfTalkBusy = false;   // 判定/投递进行中，别叠第二轮

async function selfTalkTick(force) {
  if (selfTalkBusy) return { ok: false, why: 'busy-tick' };
  // 和看屏幕共用一把「一次只投一轮」的锁：两个定时器都是 60 秒，同一分钟都触发会投两轮、冒两个泡。
  if (screenLookBusy) return { ok: false, why: 'busy-tick' };
  selfTalkBusy = true;
  try {
    const st = normSelfTalk(loadCfg().selfTalk);
    const now = Date.now();
    // 间隔被改过：旧的「下次判定」按老间隔算的，直接作废，从现在重新起算。
    // 否则把 30 分钟改成 1 分钟，还得等满旧的 30 分钟才会第一次判定。
    if (selfTalkNextFor !== st.intervalMin) { selfTalkNextAt = 0; selfTalkNextFor = st.intervalMin; }
    // force 忽略：总开关 / 间隔 / 判定节奏 / 概率；仍然尊重安静时段、每小时上限、桥忙不忙
    if (!st.enabled && !force) return { ok: false, why: 'disabled' };
    if (!force) {
      if (now - lastInteract < st.intervalMin * 60000) return { ok: false, why: 'interval' };
      if (now < selfTalkNextAt) return { ok: false, why: 'wait' };
    }
    if (inQuietHours(new Date(), st.quietHours)) return { ok: false, why: 'quiet' };
    selfTalkSpoken = selfTalkSpoken.filter((t) => now - t < 3600000);
    if (st.maxPerHour !== -1 && (st.maxPerHour <= 0 || selfTalkSpoken.length >= st.maxPerHour)) return { ok: false, why: 'cap' };
    if (!force && Math.random() > st.chance) {
      // 这次没命中：等下一个判定周期，不是下一秒再掷
      selfTalkNextAt = now + st.intervalMin * 60000;
      selfTalkNextFor = st.intervalMin;
      plog('self-talk: chance missed');
      return { ok: false, why: 'chance' };
    }
    // 她还在跑上一轮就先别插话（桥断了当不忙：canned 照样能说）
    let busy = false;
    try { busy = !!(await bridgeJson('/busy')).busy; } catch (e) { plog('self-talk: busy check failed: ' + e.message); }
    if (busy) return { ok: false, why: 'busy' };

    let line = '';
    if (st.style === 'model') {
      try {
        // 把实际静置秒数带给桥：间隔 1 分钟时不能说「很久没理你」，提示词按真实时长分级。
        const idleSec = Math.max(0, Math.round((Date.now() - lastInteract) / 1000));
        const r = await bridgeJson('/say-self', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ idleSec }),
        }, 15000);
        if (r && (r.skipped || r.ok === false)) {
          plog('self-talk: say-self skipped ' + (r.skipped || r.error || 'unknown'));
          return { ok: false, why: String(r.skipped || 'error') };
        }
      } catch (e) {
        plog('self-talk: say-self failed: ' + e.message);
        return { ok: false, why: 'bridge' };
      }
    } else {
      const pick = SELF_TALK[Math.floor(Math.random() * SELF_TALK.length)];
      line = pick.t[Math.floor(Math.random() * pick.t.length)];
      say(line, false, 5000);
      if (!externalMoodActive()) sendMood(pick.e, 0.5).catch(() => {});
    }
    selfTalkSpoken.push(now);
    selfTalkNextAt = now + st.intervalMin * 60000;
    plog('self-talk: ' + st.style + (line ? ' "' + line + '"' : ''));
    return { ok: true, style: st.style, line: line || undefined };
  } finally {
    selfTalkBusy = false;
  }
}

// ---- 看屏幕（Step 5）：三档改成 off / auto 两档；「现在看一眼」是独立按钮，off 下也能手动看 ----
// 判定骨架照 selfTalkTick：判定周期 → 安静时段 → 每小时/每天上限 → 概率 → 桥忙不忙 → 截图 → 投 /look。
const CAPTURE_SCRIPT = path.join(__dirname, '..', 'tools', 'capture-screen.ps1');
const LOOK_PNG = path.join(DATA, 'look.png');
let screenLookSpoken = [];   // 最近 24h 的成功看屏幕时间戳（每天上限）
let screenLookHour = [];     // 最近 1h（每小时上限）
let screenLookNextAt = 0;    // 下一次判定的最早时间
let screenLookNextFor = 0;   // 这个时间按哪个 intervalMin 算的（改配置时作废旧节奏）
let screenLookBusy = false;  // 判定/截图/投递进行中

function normScreenLook(raw) {
  const d = { mode: 'off', intervalMin: 60, chance: 0.3, maxPerHour: 1, maxPerDay: 8, quietHours: [23, 8], maxEdge: 1280 };
  if (!raw || typeof raw !== 'object') return d;
  const out = { ...d, quietHours: [...d.quietHours] };
  // 主人 2026-11-07 拍板：只要两档。旧的 ondemand（只手动）等同 off——手动按钮本来就一直可用。
  if (raw.mode === 'auto') out.mode = 'auto';
  else if (raw.mode === 'off' || raw.mode === 'ondemand') out.mode = 'off';
  const iv = Number(raw.intervalMin);
  if (Number.isFinite(iv)) out.intervalMin = Math.min(480, Math.max(1, Math.round(iv)));
  const ch = Number(raw.chance);
  if (Number.isFinite(ch)) out.chance = Math.min(1, Math.max(0, ch));
  const mh = Number(raw.maxPerHour);
  // -1 = 不限（不封顶）；0 = 不看；其余 1–20
  if (Number.isFinite(mh)) out.maxPerHour = mh === -1 ? -1 : Math.min(20, Math.max(0, Math.round(mh)));
  const md = Number(raw.maxPerDay);
  // -1 = 不限（不封顶）；0 = 不看；其余 1–50
  if (Number.isFinite(md)) out.maxPerDay = md === -1 ? -1 : Math.min(50, Math.max(0, Math.round(md)));
  const q = raw.quietHours;
  if (Array.isArray(q) && q.length === 2
    && q.every((n) => Number.isFinite(Number(n)) && Number(n) >= 0 && Number(n) <= 23)) {
    out.quietHours = [Math.round(Number(q[0])), Math.round(Number(q[1]))];
  }
  const me = Number(raw.maxEdge);
  if (Number.isFinite(me)) out.maxEdge = Math.min(2560, Math.max(480, Math.round(me)));
  return out;
}

// PNG 前 24 字节就是 IHDR：宽高在 offset 16 / 20（大端）。不引第三方库。
function pngSizeOf(buf) {
  try {
    if (buf && buf.length >= 24 && buf.toString('ascii', 1, 4) === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
  } catch {}
  return { width: 0, height: 0 };
}

async function captureScreen(maxEdge) {
  if (!fs.existsSync(CAPTURE_SCRIPT)) throw new Error('capture-screen.ps1 missing: ' + CAPTURE_SCRIPT);
  await new Promise((resolve, reject) => {
    const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', CAPTURE_SCRIPT,
      '-Out', LOOK_PNG, '-MaxEdge', String(maxEdge)], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (c) => { err += c.toString(); });
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) return resolve();
      reject(new Error('capture exit ' + code + (err ? ': ' + err.trim().slice(0, 200) : '')));
    });
  });
  const buf = fs.readFileSync(LOOK_PNG);
  if (!buf.length) throw new Error('capture produced empty file');
  return { file: LOOK_PNG, bytes: buf.length, png: buf };
}

async function screenLookTick(force, source) {
  if (screenLookBusy) return { ok: false, why: 'busy-tick' };
  if (selfTalkBusy) return { ok: false, why: 'busy-tick' };   // 和自说话共用「一次只投一轮」
  screenLookBusy = true;
  let st = normScreenLook(loadCfg().screenLook);
  try {
    const now = Date.now();
    if (screenLookNextFor !== st.intervalMin) { screenLookNextAt = 0; screenLookNextFor = st.intervalMin; }
    // force（手动「现在看一眼」）忽略模式 / 判定节奏 / 概率，但保留安静时段、上限、会话忙不忙。
    if (st.mode !== 'auto' && !force) return { ok: false, why: 'mode' };
    if (!force && now < screenLookNextAt) return { ok: false, why: 'wait' };
    if (inQuietHours(new Date(), st.quietHours)) return { ok: false, why: 'quiet' };
    screenLookHour = screenLookHour.filter((t) => now - t < 3600000);
    screenLookSpoken = screenLookSpoken.filter((t) => now - t < 86400000);
    // 0 = 彻底不看（连手动也不看）；-1 = 不限（不封顶）；其余为滚动窗口上限
    if (st.maxPerHour !== -1 && (st.maxPerHour <= 0 || screenLookHour.length >= st.maxPerHour)) return { ok: false, why: 'cap-hour' };
    if (st.maxPerDay !== -1 && (st.maxPerDay <= 0 || screenLookSpoken.length >= st.maxPerDay)) return { ok: false, why: 'cap-day' };
    if (!force && Math.random() > st.chance) {
      // 这次没命中：等下一个判定周期，不是下一秒再掷
      screenLookNextAt = now + st.intervalMin * 60000;
      screenLookNextFor = st.intervalMin;
      plog('screen-look: chance missed');
      return { ok: false, why: 'chance' };
    }
    // 她还在跑上一轮就先别投：同一分钟两轮会把上下文和气泡搞乱。
    let busy = false;
    try { busy = !!(await bridgeJson('/busy')).busy; } catch (e) { plog('screen-look: busy check failed: ' + e.message); }
    if (busy) return { ok: false, why: 'busy' };

    const shot = await captureScreen(st.maxEdge);
    const dims = pngSizeOf(shot.png);
    const b64 = shot.png.toString('base64');   // 规范 base64，不带 data: 前缀
    // 图大：给足 30 秒；桥那边 /look 的 body 上限已单独放宽到 30MB。
    const r = await bridgeJson('/look', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaType: 'image/png', data: b64, note: 'screen' }),
    }, 30000);
    if (!r || r.ok === false || r.skipped) {
      const why = String((r && (r.skipped || r.error)) || 'bridge');
      plog('screen-look: look skipped ' + why);
      return { ok: false, why };
    }
    screenLookHour.push(now);
    screenLookSpoken.push(now);
    screenLookNextAt = now + st.intervalMin * 60000;
    screenLookNextFor = st.intervalMin;
    // 她的回复由桥的 echo 回气泡；这里绝对不要再 say()，否则双气泡。
    plog('screen-look: ' + (source || 'auto') + ' ' + dims.width + 'x' + dims.height + ' ' + shot.bytes + 'B -> ' + (r.sessionId || ''));
    return { ok: true, source: source || 'auto', file: shot.file, bytes: shot.bytes, width: dims.width, height: dims.height, sessionId: r.sessionId };
  } catch (e) {
    plog('screen-look: failed ' + e.message);
    // 投递/截图失败别每 60 秒重试：按「下一周期再说」处理，也不计入上限。
    if (!force) { screenLookNextAt = Date.now() + st.intervalMin * 60000; screenLookNextFor = st.intervalMin; }
    return { ok: false, why: 'error', error: e.message };
  } finally {
    screenLookBusy = false;
  }
}

// ---- 被摸到会说话：台词预合成缓存（点一下立刻出声，不用等 3~10 秒）----
const TAP_LINES = [
  { e: 'shy', t: ['呀…别、别突然碰我嘛', '唔…会不好意思的', '主、主人…太近啦'] },
  { e: 'happy', t: ['嘿嘿…被主人摸到了', '嗯！再来一下嘛', '主人的手好暖…'] },
  { e: 'playful', t: ['哼哼，抓到主人了', '诶嘿～', '主人的手指，我要咬一口'] },
  { e: 'proud', t: ['主人终于想起我了？', '我在这儿站好久了哦'] },
  { e: 'sleepy', t: ['唔…让我再眯一会儿', '（蹭了蹭）困…'] },
  { e: 'neutral', t: ['嗯？主人叫我？', '在的在的～'] },
];
// ---- 分区互动：22 条规则 / 26 个 key，点哪儿算哪儿，并把「主人碰了哪里」反推给 DSH ----
// 坐标全部相对剪影包围盒（preload.js 的 zoneOf 负责细分）；这里只给断桥时的本地台词。
const TOUCH_ZONES = {
  head:        { e: 'happy',     t: ['唔…主人的手好暖', '被摸头就会变乖', '再摸一会儿也可以'] },
  face:        { e: 'shy',       t: ['脸、脸被碰到了…', '别一直盯着我看啦'] },
  mouth:       { e: 'flustered', t: ['嘴、嘴巴不行…', '那里不能碰啦'] },
  hair:        { e: 'happy',     t: ['头发被拨到耳后了…', '发梢有点痒'] },
  ear:         { e: 'surprised', t: ['耳、耳朵不行！', '耳朵很敏感的…', '别揪耳朵啦'] },
  neck:        { e: 'shy',       t: ['脖、脖子很敏感的…', '那里好痒'] },
  shoulder_l:  { e: 'shy',       t: ['左肩被搭住了…', '肩膀麻了一下'] },
  shoulder_r:  { e: 'shy',       t: ['右肩也…', '你手放哪儿呢'] },
  chest:       { e: 'shy',       t: ['胸口…靠得好近', '心跳声听见了吗'] },
  breast_l:    { e: 'flustered', t: ['左、左边不行…', '那里真的不可以'] },
  breast_r:    { e: 'flustered', t: ['右边也…', '主人太坏了'] },
  nipple_l:    { e: 'flustered', t: ['呀！那里…', '别、别碰那么准'] },
  nipple_r:    { e: 'flustered', t: ['唔…不行啦', '那里最敏感了'] },
  waist:       { e: 'flustered', t: ['腰被搂住了…', '痒…别挠'] },
  belly:       { e: 'shy',       t: ['小腹…有点害羞', '别摸那里啦'] },
  crotch:      { e: 'flustered', t: ['那、那里不行！', '真的不可以…'] },
  thigh_up:    { e: 'flustered', t: ['大腿…你手往哪放', '裙子里不行哦'] },
  skirt:       { e: 'annoyed',   t: ['裙摆被掀起来了…', '主人，眼睛往哪看'] },
  thigh_in:    { e: 'flustered', t: ['大腿内侧…很敏感的', '别往里面摸啦'] },
  thigh_out:   { e: 'annoyed',   t: ['大腿外侧也摸…', '再摸就咬你'] },
  knee:        { e: 'shy',       t: ['膝盖被点了…', '腿有点软'] },
  calf:        { e: 'shy',       t: ['小腿…别挠', '有点痒啦'] },
  ankle:       { e: 'surprised', t: ['脚踝…！', '那里很怕痒的'] },
  foot:        { e: 'surprised', t: ['呀！脚也不放过吗', '脚趾会缩起来的'] },
  hand:        { e: 'happy',     t: ['手被牵住了…', '手指可以扣住吗'] },
  arm:         { e: 'shy',       t: ['手臂…贴着你了', '别捏啦'] },
  tail:        { e: 'surprised', t: ['尾、尾巴不行！', '尾巴很敏感的…'] },
  body:        { e: 'neutral',   t: ['嗯？', '在的哦'] },
};
const TOUCH_MANY = {
  head:       ['摸够了没', '再摸就要摆烂了'],
  face:       ['脸要捏红了…', '够、够了啦'],
  mouth:      ['嘴都麻了…', '不许再碰'],
  hair:       ['头发要乱了…', '别揪啦'],
  ear:        ['耳朵要掉了…', '别揪了啦'],
  neck:       ['脖子要断了…', '手拿开嘛'],
  shoulder_l: ['左肩酸了…', '搭够了没'],
  shoulder_r: ['右肩也是…', '手拿开'],
  chest:      ['主人，手。', '那里真的不行'],
  breast_l:   ['左边不行！', '手拿开'],
  breast_r:   ['右边也不行！', '主人今天很坏'],
  nipple_l:   ['呀！别按…', '那里真的不行'],
  nipple_r:   ['唔…过分…', '不许再碰'],
  waist:      ['腰要被搂断了…', '痒死了'],
  belly:      ['肚子都痒了…', '别戳啦'],
  crotch:     ['不行！真的不行！', '手拿开…'],
  thigh_up:   ['裙子里面不行…', '你手往哪放'],
  skirt:      ['手拿开。', '主人今天很坏'],
  thigh_in:   ['内侧不行…', '别往里摸'],
  thigh_out:  ['腿要麻了…', '再摸就咬主人'],
  knee:       ['膝盖都软了…', '别点了'],
  calf:       ['小腿抽筋了…', '别挠了'],
  ankle:      ['脚踝不行…', '别抓'],
  foot:       ['脚要缩起来了…', '够了啦'],
  hand:       ['手都牵出汗了…', '放开啦'],
  arm:        ['手臂要捏青了…', '松手'],
  tail:       ['尾巴不能一直摸…', '要甩你了'],
  body:       ['主人，手。', '摸够了没'],
  default:    ['主人，手。', '摸够了没'],
};
let touchSeq = 0;
const touchRing = [];
const touchFile = () => path.join(DATA, 'touch.jsonl');
const touchState = { zone: '', count: 0, at: 0 };
let bridgeWarned = false;

// ---- 接了 DSH 桥之后的手感（2026-11-04 主人要求）----
// 点一下 = 一次回复：不再弹外壳自己的固定台词，气泡只留给 DSH 的回复；
// 回复气泡还在显示时，后续点击一律不作数（桥那边另有「她还在回上一句就不排队」兜底）。
let bubbleUntil = 0;      // 当前气泡预计收起来的时间
let clickGuardUntil = 0;  // 「这一下已经在等她回」的窗口：从点击开始，到气泡出来（say() 会接长）
let bridgeDown = false;   // 桥发不出去（比如 DSH 关了）：退回本地台词，别让她变成哑巴
function bridgeActive() {
  if (!bridgeOn) return false;
  if (!String(loadCfg().bridgeUrl || '').trim()) return false;
  return !bridgeDown;
}

// ---- 分区标定：让 preload 扫一遍画布 alpha，量出模型自己的剪影 ----
// 分区必须相对模型算，不能相对窗口：窗口拉伸、缩放、换 fit、换装都会让写死的窗口比例漂。
let zoneScan = null;
let zonePending = null;
let zoneAtPending = null;
ipcMain.on('pet:zones-result', (_e, r) => {
  zoneScan = r && r.ok ? r : { ok: false };
  const done = zonePending;
  zonePending = null;
  if (done) done(zoneScan);
});
ipcMain.on('pet:zone-result', (_e, r) => {
  const done = zoneAtPending;
  zoneAtPending = null;
  if (done) done(r || { ok: false });
});
function requestZoneScan(timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) { resolve({ ok: false, error: 'no window' }); return; }
    if (zonePending) { resolve({ ok: false, error: 'busy' }); return; }
    zonePending = resolve;
    try { win.webContents.send('pet:zones-scan'); } catch { zonePending = null; resolve({ ok: false, error: 'send failed' }); return; }
    setTimeout(() => {
      if (zonePending === resolve) { zonePending = null; resolve({ ok: false, error: 'timeout' }); }
    }, timeoutMs);
  });
}
// 单点标定：x/y 是窗口坐标，mx/my 是剪影坐标（二选一）
function requestZoneAt(q, timeoutMs = 2500) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) { resolve({ ok: false, error: 'no window' }); return; }
    if (zoneAtPending) { resolve({ ok: false, error: 'busy' }); return; }
    zoneAtPending = resolve;
    const id = Date.now() + Math.random();
    try { win.webContents.send('pet:zone-at', { id, ...q }); } catch { zoneAtPending = null; resolve({ ok: false, error: 'send failed' }); return; }
    setTimeout(() => {
      if (zoneAtPending === resolve) { zoneAtPending = null; resolve({ ok: false, error: 'timeout' }); }
    }, timeoutMs);
  });
}

// 事件一条一行，超过 256KB 就轮转一份，避免无限长
function appendTouch(ev) {
  touchRing.push(ev);
  if (touchRing.length > 200) touchRing.shift();
  try {
    const f = touchFile();
    let size = 0;
    try { size = fs.statSync(f).size; } catch {}
    if (size > 256 * 1024) { try { fs.renameSync(f, f + '.1'); } catch {} }
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, JSON.stringify(ev) + '\n');
  } catch {}
}

// 反向桥：把事件 POST 给 DSH 侧的 dsh-pet-bridge（fire-and-forget，失败只记一次日志）
function forwardTouch(ev) {
  if (!bridgeOn) return;   // 模型桥接关了：本地反应照做，只是不叫醒会话
  const url = String(loadCfg().bridgeUrl || '').trim();
  if (!url) return;
  try {
    const u = new URL(url);
    const body = JSON.stringify(ev);
    const req = http.request({
      hostname: u.hostname,
      port: u.port || 80,
      path: (u.pathname || '/') + (u.search || ''),
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      timeout: 1500,
    }, (res) => {
      // 读一下桥的回复：它说 skipped（限流 / 她还在回）或报错，就说明这一下不会有气泡回来，
      // 立刻把「等她回」的窗口撤掉，别让主人白等。
      let out = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { out += c; if (out.length > 4000) out = out.slice(0, 4000); });
      res.on('end', () => {
        // 桥活着：本地台词继续保持静音（万一之前是因为 DSH 没开才退回去的，这里自动恢复）
        if (bridgeDown) { bridgeDown = false; plog('bridge is back'); }
        let j = null;
        try { j = JSON.parse(out || '{}'); } catch {}
        if (!res.statusCode || res.statusCode >= 400 || !j || j.skipped) {
          clickGuardUntil = 0;
          if (j && j.skipped) plog('bridge skipped this touch: ' + j.skipped);
        }
      });
    });
    req.on('error', (e) => {
      bridgeDown = true;   // 发不出去：让她退回本地台词，别点了没反应
      clickGuardUntil = 0;
      if (!bridgeWarned) { bridgeWarned = true; plog('bridge post failed: ' + e.message); }
    });
    req.on('timeout', () => { try { req.destroy(); } catch {} });
    req.end(body);
  } catch {}
}

function touchReaction(ev, now) {
  if (ev.zone === 'body') return;   // 兜底区交给 pet:tap 的旧台词池
  const z = TOUCH_ZONES[ev.zone] || TOUCH_ZONES.body;
  // 接了桥：台词交给 DSH 的回复（气泡只显示回复），本地只闪一下表情当「收到了」的反馈
  if (bridgeActive()) {
    touchState.zone = ev.zone; touchState.at = now; touchState.count = 1;
    if (!externalMoodActive()) sendMood(z.e, 0.55).catch(() => {});
    return;
  }
  if (touchState.zone === ev.zone && now - touchState.at < 1600) touchState.count++;
  else { touchState.zone = ev.zone; touchState.count = 1; }
  touchState.at = now;
  const many = touchState.count >= 3;
  // 第二下只换表情不出声，第三下才发火：避免连点把气泡刷屏
  if (touchState.count === 2 && !many) {
    if (!externalMoodActive()) sendMood(z.e, 0.55).catch(() => {});
    return;
  }
  const pool = many ? (TOUCH_MANY[ev.zone] || TOUCH_MANY.default) : z.t;
  const line = pool[Math.floor(Math.random() * pool.length)];
  const mood = many ? 'annoyed' : z.e;
  if (voicing) { say(line, false, 4200); return; }
  if (!many && speakCached(line, mood)) return;   // 命中预合成：气泡/口型/声音同帧
  say(line, false, 4200);
  if (!externalMoodActive()) sendMood(mood, many ? 0.9 : 0.65).catch(() => {});
}

// 分区互动总开关：关掉后点她等于点空气（不写日志、不通桥、不说话），光标回系统默认。
// 退出开关状态由 config.interactive 记住，面板 / 右键菜单 / CLI 都走这里，即时生效不用重启。
function setInteractive(on, save) {
  interactive = !!on;
  if (save) saveCfg({ interactive });
  if (win && !win.isDestroyed()) { try { win.webContents.send('pet:interactive', interactive); } catch {} }
  return interactive;
}

// 模型桥接开关：关掉只断「点触 → DSH 会话」那条线，本地表情/台词/记账照做。
// 想自己逗她玩、又不想每摸一下都叫醒会话时用这个。
function setBridge(on, save) {
  bridgeOn = !!on;
  bridgeWarned = false;
  if (save) saveCfg({ bridge: bridgeOn });
  return bridgeOn;
}

// 一次点击：去抖 → 落盘 → 反推给 DSH → 本地反应
function handleTouch(p) {
  if (!interactive) return null;
  const now = Date.now();
  if (now - lastTap < 220) return null;
  // 接了桥时的规则（主人 2026-11-04 要的）：一次回复没显示完之前，后面的点击一律不作数。
  // 两个窗口取并集：clickGuardUntil（点完到气泡出来之间的「她在想」）和 bubbleUntil（气泡显示期）。
  if (bridgeActive() && now < Math.max(bubbleUntil, clickGuardUntil)) {
    plog('touch ignored: reply still in flight or showing');
    return null;
  }
  // 这一下放行了：先把「她在想」的窗口占住，等 say() 把 bubbleUntil 接长到气泡真正收起
  if (bridgeActive()) clickGuardUntil = now + 8000;
  lastTap = now; lastInteract = now;
  const zone = TOUCH_ZONES[p && p.zone] ? p.zone : 'body';
  const nx = Number(p && p.nx), ny = Number(p && p.ny);
  // 动作：正常点击用全局选择；/touch 调试口可以按请求临时指定（方便不用鼠标验 11 个动作）
  const act = normAction((p && p.action) || action);
  const ev = {
    ts: new Date(now).toISOString(),
    seq: ++touchSeq,
    zone,
    action: act,
    nx: Number.isFinite(nx) ? nx : null,
    ny: Number.isFinite(ny) ? ny : null,
    // nx/ny 现在是「模型剪影比例」不是窗口比例；calibrated=false 表示轮廓还没标定出来
    calibrated: !!(p && p.calibrated),
  };
  appendTouch(ev);
  forwardTouch(ev);
  touchReaction(ev, now);
  return ev;
}

const vcacheFile = () => path.join(DATA, 'voice-cache.json');
// 语音是可选集成：config.voicePrepare 指向 TTS 脚本才启用，没给就纯文字气泡。
// 但这份配置里可能是**旧安装目录**的绝对路径（换 profile、装成 junction、重装过都会变），
// 文件不在了就退回本包自带的 tools/tts-voice.mjs —— 否则表现就是「菜单里开了朗读却一直没声音」。
const ownVoiceScript = path.join(__dirname, '..', 'tools', 'tts-voice.mjs');
// 回澜桌宠只认自己的 IndexTTS2 适配器，配置里指向别处也不再接受，避免误接回系统语音。
const voiceScript = () => ownVoiceScript;
const voiceEnabled = () => { const s = voiceScript(); return !!s && fs.existsSync(s) && !!((loadCfg().voiceWavDir || '').trim()); };
function loadVCache() { try { return JSON.parse(fs.readFileSync(vcacheFile(), 'utf8').replace(/^\uFEFF/, '')) || {}; } catch { return {}; } }
function saveVCache(o) { try { fs.mkdirSync(path.dirname(vcacheFile()), { recursive: true }); fs.writeFileSync(vcacheFile(), JSON.stringify(o, null, 1)); } catch {} }
function sayPlan(ms, emotion, env, gesture) {
  return { version: 1, title: '说话', intent: '说话', summary: '说话', actions: sayActions(ms, emotion, env, gesture) };
}
function playInPage(audioUrl) {
  try { if (win && !win.isDestroyed()) win.webContents.executeJavaScript('window.__petPlay && window.__petPlay(' + JSON.stringify(audioUrl) + ')').catch(() => {}); } catch {}
}
// 命中缓存 → 气泡、口型、声音同一帧出来
function speakCached(text, emotion) {
  const c = loadVCache()[text];
  if (!c || !c.job_id) return false;
  const ms = Math.round((Number(c.duration) + 0.3) * 1000);
  say(text, false, ms);
  playInPage('/audio/' + c.job_id + '.wav');
  runPlan(sayPlan(ms, emotion, c.env), true).catch(() => {});
  return true;
}
let warming = null;
function warmVoices() {
  if (warming) return warming;
  warming = (async () => {
    const cache = loadVCache();
    for (const pool of [...TAP_LINES, ...Object.values(TOUCH_ZONES)]) {
      for (const text of pool.t) {
        if (cache[text]) continue;
        try {
          await new Promise((res) => {
            const ch = spawnNode([voiceScript()], { env: { SAY_TEXT: text, WHALE_PET_DATA: DATA }, stdio: 'ignore' });
            ch.on('close', res); ch.on('error', res);
          });
          const info = JSON.parse(fs.readFileSync(path.join(DATA, 'voice-job.json'), 'utf8').replace(/^\uFEFF/, ''));
          if (!info.job_id) continue;
          const wav = path.join(loadCfg().voiceWavDir || '', info.job_id + '.wav');
          const n = Math.max(4, Math.min(58, Math.round(Number(info.duration) * 8)));
          const env = wavEnvelope(wav, n);
          const audioDir = path.join(BASE, 'web', 'audio');
          fs.mkdirSync(audioDir, { recursive: true });
          fs.copyFileSync(wav, path.join(audioDir, info.job_id + '.wav'));
          cache[text] = { job_id: info.job_id, duration: info.duration, env };
          saveVCache(cache);
          try { fs.appendFileSync(path.join(DATA, 'pet.log'), `${new Date().toISOString()} warm "${text}" ${info.job_id}\n`); } catch {}
        } catch {}
      }
    }
    try { fs.appendFileSync(path.join(DATA, 'pet.log'), `${new Date().toISOString()} warm done ${Object.keys(loadVCache()).length} lines\n`); } catch {}
  })();
  return warming;
}

ipcMain.on('pet:interact', () => { lastInteract = Date.now(); });
// 一次点击的本地反应（原来是 pet:tap 的全部内容，抽出来给「先查部件再反应」复用）
function doTap(p) {
  // 旧版 preload 只发空 payload：当作身体来一下，保持兼容
  const ev = handleTouch(p || { zone: 'body' });
  if (!ev) return;
  if (ev.zone !== 'body') return;   // 具体部位由 touchReaction 反应
  // 兜底区（身体/没量准的地方）：沿用原来 13 句台词池
  const pool = TAP_LINES[Math.floor(Math.random() * TAP_LINES.length)];
  const line = pool.t[Math.floor(Math.random() * pool.t.length)];
  if (voicing) { say(line, false, 5200); runPlan(sayPlan(5200, pool.e), true).catch(() => {}); return; }
  if (speakCached(line, pool.e)) return;
  say(line, false, 5200);
  runPlan(sayPlan(5200, pool.e), true).catch(() => {});
}

ipcMain.on('pet:tap', (_e, p) => {
  const tap = p || { zone: 'body' };
  const x = Number(tap.x), y = Number(tap.y);
  // 没有窗口坐标（老 preload / 兜底）就直接用剪影分带的结果
  if (!Number.isFinite(x) || !Number.isFinite(y)) { doTap(tap); return; }
  requestPartHit(x, y).then((r) => {
    const pz = r && r.ok ? partZoneOf(r) : null;
    // 命中不到（没模型 / 上面全是装饰件 / 超时）就仍按剪影分带走，行为不退化
    doTap(pz ? Object.assign({}, tap, { zone: pz.zone, part: pz.partId, partName: pz.partName, partKind: pz.kind }) : tap);
  }).catch(() => doTap(tap));
});

// ---- 部件命中（Live2D drawable/part）----
// 为什么必须放页面里算：壳子 contextIsolation:true，preload 读不到 window.__stageModel，
// 只有主进程 executeJavaScript 才碰得到（鲸语 app.mjs 第 213 行把模型挂在 window 上）。
// drawable 的顶点每帧跟着模型动，所以站直/弯腰/甩尾都不影响命中；剪影分带那套会漂。
// 页面侧只负责「点到了哪些 drawable」，语义归类放在 Node 侧（改映射不用重启就有新逻辑）。
// ---- 部件命中 + 26 key 归类：全部在页面里跑 ----
// 为什么必须放页面里：壳子 contextIsolation:true，preload 读不到 window.__stageModel，
// 只有主进程 executeJavaScript 才碰得到（鲸语 app.mjs 把模型挂在 window 上）。
// drawable 顶点每帧跟着模型动，所以站直/弯腰/甩尾都不影响命中；剪影分带那套会漂。
// 归类规则也放这儿：点击判定和「部位涂色图」共用同一份逻辑，图才和实际点击一致。
// ---- 部件命中 + 26 key 归类：全部在页面里跑 ----
// 为什么必须放页面里：壳子 contextIsolation:true，preload 读不到 window.__stageModel，
// 只有主进程 executeJavaScript 才碰得到（鲸语 app.mjs 把模型挂在 window 上）。
// drawable 顶点每帧跟着模型动，所以站直/弯腰/甩尾都不影响命中；剪影分带那套会漂。
//
// 关键经验：Live2D 的 mesh 是「整块四边形 + 贴图」，四边形里大片的贴图是透明的
// （头盖住脸、尾巴压着腿都是这种）。只看「点在三角形内」会把透明区也算成命中，
// 所以每个候选还要回采样贴图 alpha，透明的当它不存在。
const PART_HIT_TEMPLATE = `(() => {
  // 幂等守卫带「档案代次」：档案换了（重新标定）就要重新定义，不能沿用旧格表。
  if (window.__petPartHit && window.__petPartHit.__gen === __GEN__) return;
  const ptInTri = (px, py, ax, ay, bx, by, cx, cy) => {
    const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
    const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
    const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
    const neg = d1 < 0 || d2 < 0 || d3 < 0, pos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(neg && pos);
  };
  // 重心坐标：命中三角形内时用来插值 UV（贴图采样要用）
  const bary = (px, py, ax, ay, bx, by, cx, cy) => {
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (!d) return null;
    const w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / d;
    const w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / d;
    const w2 = 1 - w0 - w1;
    if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) return null;
    return [w0, w1, w2];
  };
  const relX = (nx, b) => (nx - b.nx0) / Math.max(1e-6, b.nx1 - b.nx0);
  const relY = (ny, b) => (b.ny1 - ny) / Math.max(1e-6, b.ny1 - b.ny0);

  // 贴图缩略图（只取 alpha）：整张 4096 贴图读进内存太凶，缩到 256 足够判透明
  const texCache = {};
  const texImage = (src) => {
    try {
      const w = 256, h = Math.max(1, Math.round(256 * src.height / src.width));
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const cx = cv.getContext('2d', { willReadFrequently: true });
      cx.drawImage(src, 0, 0, w, h);
      return { w: w, h: h, data: cx.getImageData(0, 0, w, h).data };
    } catch (e) { return null; }
  };

  // 部件内 2D 格表（10 行 x 8 列）：每格一个部位，直接从主人的涂色图标定出来。
  // 单靠纵向分带不够——头那块横跨「头/脸/嘴/脖子」，必须二维才分得开。

  const ZONE_BY_CH = __ZONE_BY_CH__
  // ── 涂色图直搬下来的部位表（模型坐标）──
  // 主人涂的那张图就是地面真值：这里把每个涂色像素换算成模型坐标后格点化，
  // 点击时先查这张表（查不到才退回部件规则）。表格跟着躯干整体平移，所以轻微摆动不会错位。
  const PMAP = __PMAP__
  const paintZone = (c, nx, ny) => {
    // 锚点用「脚」：外壳重启后身体在模型坐标里整体会漂，而脚几乎不动。
    // 只做平移不做缩放——之前按剪影范围缩放，尾巴/头发一摆就把下半身拉歪了。
    const v = c.visBox;
    if (!v) return null;
    // 通用模式（没有档案）：格表是空的，直接交给下面的「部件 kind + 几何」粗区
    if (!PMAP.rows_ || !PMAP.rows_.length || !PMAP.cols || !PMAP.rows) return null;
    const lx = nx - (v.feetX - PMAP.fx);
    const ly = ny - (v.y0 - PMAP.fy);
    const fx = (lx - PMAP.x0) / (PMAP.x1 - PMAP.x0);
    const fy = (PMAP.y1 - ly) / (PMAP.y1 - PMAP.y0);
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
    const cx = Math.min(PMAP.cols - 1, Math.floor(fx * PMAP.cols));
    const cy = Math.min(PMAP.rows - 1, Math.floor(fy * PMAP.rows));
    const row = PMAP.rows_[cy];
    const ch = row && row[cx];
    return (ch && ch !== '.') ? (ZONE_BY_CH[ch] || null) : null;
  };

  const PART_GRID = __PART_GRID__

  // 大类 + 部件内相对位置 -> 26 key。b=该部件 bbox，tc=躯干参考，th=头部 bbox
  const inBox = (nx, ny, b) => !!b && nx >= b.nx0 && nx <= b.nx1 && ny >= b.ny0 && ny <= b.ny1;
  window.__petCalc = function (kind, nx, ny, b, tc, th, reg) {
    if (!kind || !b) return null;
    const bx = (b.nx0 + b.nx1) / 2, by = (b.ny0 + b.ny1) / 2;
    const rx = relX(nx, b), ry = relY(ny, b);
    switch (kind) {
      // 这个模型的「头」mesh 盖住了整张脸（贴图在那里是皮肤色），所以脸要靠脸部件自己的区域来分
      case 'head':
        if (reg && inBox(nx, ny, reg.mouth)) return 'mouth';
        if (reg && inBox(nx, ny, reg.face)) return 'face';
        return 'head';
      case 'face': return 'face';
      case 'mouth': return 'mouth';
      case 'hair': return ny > th.y0 + 0.62 * (th.y1 - th.y0) ? 'head' : 'hair';
      case 'neck': return 'neck';
      case 'chest': return 'chest';
      case 'breast': {
        const suf = bx > tc.cx ? 'l' : 'r';
        const inX = Math.abs(nx - bx) < 0.22 * (b.nx1 - b.nx0);
        const inY = Math.abs(ny - by) < 0.22 * (b.ny1 - b.ny0);
        return (inX && inY) ? ('nipple_' + suf) : ('breast_' + suf);
      }
      case 'waist':
        if (ry < 0.34) return 'waist';
        if (ry < 0.62) return 'belly';
        if (ry < 0.86) return 'crotch';
        return 'thigh_up';
      case 'skirt':
        if (Math.abs(nx - tc.cx) <= 0.55 * tc.half) {
          if (ry < 0.35) return 'belly';
          if (ry < 0.65) return 'crotch';
          return 'thigh_up';
        }
        return 'skirt';
      case 'leg': {
        if (ry < 0.30) {
          const inner = bx > tc.cx ? rx < 0.5 : rx > 0.5;
          return inner ? 'thigh_in' : 'thigh_out';
        }
        if (ry < 0.55) return 'knee';
        if (ry < 0.78) return 'calf';
        if (ry < 0.90) return 'ankle';
        return 'foot';
      }
      case 'arm': return 'arm';
      case 'hand': return 'hand';
      case 'shoulder': return bx > tc.cx ? 'shoulder_l' : 'shoulder_r';
      case 'tail': return 'tail';
      case 'body':
        if (ry < 0.30) return 'chest';
        if (ry < 0.58) return 'waist';
        if (ry < 0.80) return 'belly';
        return 'crotch';
    }
    return null;
  };

  const boxesOf = (d) => {
    const bx = [];
    for (let i = 0; i < d.count; i++) {
      if ((d.opacities[i] || 0) <= 0.01) continue;
      const pi = d.parentPartIndices[i], vp = d.vertexPositions[i];
      if (!vp) continue;
      const b = bx[pi] || (bx[pi] = { nx0: 1e9, nx1: -1e9, ny0: 1e9, ny1: -1e9 });
      for (let v = 0; v < vp.length; v += 2) {
        const x = vp[v], y = vp[v + 1];
        if (x < b.nx0) b.nx0 = x;
        if (x > b.nx1) b.nx1 = x;
        if (y < b.ny0) b.ny0 = y;
        if (y > b.ny1) b.ny1 = y;
      }
    }
    return bx;
  };
  // 每个 drawable 自己的 bbox：命中前先粗筛，省掉逐三角形测试
  const drawBoxes = (d) => {
    const arr = [];
    for (let i = 0; i < d.count; i++) {
      const vp = d.vertexPositions[i];
      if (!vp) { arr.push(null); continue; }
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (let v = 0; v < vp.length; v += 2) {
        const x = vp[v], y = vp[v + 1];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
      arr.push({ x0: x0, x1: x1, y0: y0, y1: y1 });
    }
    return arr;
  };
  const indexByPartId = (parts) => {
    const m = {};
    for (let i = 0; i < parts.ids.length; i++) if (!(parts.ids[i] in m)) m[parts.ids[i]] = i;
    return m;
  };
  // 某一类部件的合并区域（脸/嘴这些「区域」要比「谁在上层」可靠）
  const unionKind = (kinds, idIdx, bx, want) => {
    let r = null;
    if (!kinds) return null;
    for (const pid in kinds) {
      if (kinds[pid][1] !== want) continue;
      const b = bx[idIdx[pid]];
      if (!b) continue;
      if (!r) { r = { nx0: b.nx0, nx1: b.nx1, ny0: b.ny0, ny1: b.ny1 }; continue; }
      if (b.nx0 < r.nx0) r.nx0 = b.nx0;
      if (b.nx1 > r.nx1) r.nx1 = b.nx1;
      if (b.ny0 < r.ny0) r.ny0 = b.ny0;
      if (b.ny1 > r.ny1) r.ny1 = b.ny1;
    }
    return r;
  };
  const torsoRef = (bx, idIdx) => {
    const cands = ['Part81', 'Part85', 'Part113'];
    for (let i = 0; i < cands.length; i++) {
      const b = bx[idIdx[cands[i]]];
      if (b) return { cx: (b.nx0 + b.nx1) / 2, half: (b.nx1 - b.nx0) / 2, x0: b.nx0, x1: b.nx1, y0: b.ny0, y1: b.ny1 };
    }
    return { cx: 0, half: 0.25, x0: -0.25, x1: 0.25, y0: 0, y1: 0 };
  };
  // 无语义的部件（文件夹N / 组N / 蒙皮件）自动归属：看它的 bbox 中心落在哪个语义部件里（取最小的那个）。
  // 这些件往往就是长发、腿的蒙皮之类，人工表里没法一个个点名。
  const autoKind = (kinds, idIdx, bx, parts) => {
    const out = {};
    if (!kinds) return out;
    const sem = [];
    for (const pid in kinds) {
      const b = bx[idIdx[pid]];
      if (!b) continue;
      sem.push({ b: b, kind: kinds[pid][1], area: (b.nx1 - b.nx0) * (b.ny1 - b.ny0) });
    }
    for (let pi = 0; pi < parts.ids.length; pi++) {
      const pid = parts.ids[pi];
      if (kinds[pid]) continue;
      const b = bx[pi];
      if (!b) continue;
      const cx = (b.nx0 + b.nx1) / 2, cy = (b.ny0 + b.ny1) / 2;
      let best = null, bestArea = 1e9;
      for (let i = 0; i < sem.length; i++) {
        const sb = sem[i].b;
        if (cx < sb.nx0 || cx > sb.nx1 || cy < sb.ny0 || cy > sb.ny1) continue;
        if (sem[i].area < bestArea) { bestArea = sem[i].area; best = sem[i]; }
      }
      if (!best) {
        let bd = 1e9;
        for (let i = 0; i < sem.length; i++) {
          const sb = sem[i].b;
          const dx = (sb.nx0 + sb.nx1) / 2 - cx, dy = (sb.ny0 + sb.ny1) / 2 - cy;
          const d = dx * dx + dy * dy;
          if (d < bd) { bd = d; best = sem[i]; }
        }
      }
      if (best) out[pid] = [pid, best.kind];
    }
    return out;
  };
  const ctxOf = (m, kinds) => {
    const im = m.internalModel, core = im && im.coreModel, raw = core && core._model;
    if (!raw || !raw.drawables || !raw.parts) return null;
    const d = raw.drawables, parts = raw.parts;
    const bx = boxesOf(d), idIdx = indexByPartId(parts);
    const hb = bx[idIdx['Part99']] || { nx0: -0.2, nx1: 0.2, ny0: 0.4, ny1: 0.75 };
    return {
      m: m, im: im, raw: raw, d: d, parts: parts,
      origW: im.originalWidth || 1, origH: im.originalHeight || 1,
      ppu: (raw.canvasinfo && raw.canvasinfo.PixelsPerUnit) || im.originalWidth || 1,
      bx: bx, idIdx: idIdx, dbx: drawBoxes(d),
      tc: torsoRef(bx, idIdx),
      th: { cx: (hb.nx0 + hb.nx1) / 2, half: (hb.nx1 - hb.nx0) / 2, x0: hb.nx0, x1: hb.nx1, y0: hb.ny0, y1: hb.ny1 },
      reg: {
        face: unionKind(kinds, idIdx, bx, 'face'),
        mouth: unionKind(kinds, idIdx, bx, 'mouth'),
      },
      kk: Object.assign({}, kinds || {}, autoKind(kinds, idIdx, bx, parts)),
      visBox: (() => {
        let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
        for (let i = 0; i < d.count; i++) {
          if ((d.opacities[i] || 0) <= 0.01) continue;
          const vp = d.vertexPositions[i];
          if (!vp) continue;
          for (let v = 0; v < vp.length; v += 2) {
            const x = vp[v], y = vp[v + 1];
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
        // 脚锚点：最靠下的那条带（脚几乎不动）
        let sx = 0, n = 0;
        const cut = y0 + 0.02;
        for (let i = 0; i < d.count; i++) {
          if ((d.opacities[i] || 0) <= 0.01) continue;
          const vp = d.vertexPositions[i];
          if (!vp) continue;
          for (let v = 0; v < vp.length; v += 2) {
            if (vp[v + 1] <= cut) { sx += vp[v]; n++; }
          }
        }
        return { x0: x0, x1: x1, y0: y0, y1: y1, feetX: n ? sx / n : (x0 + x1) / 2 };
      })(),
    };
  };

  // 某个 drawable 在某点是否「真的画出来」（贴图 alpha > 阈值）
  const drawableAlpha = (c, i, tri, w) => {
    const d = c.d;
    const uvs = d.vertexUvs && d.vertexUvs[i];
    if (!uvs) return null;
    const ti = (d.textureIndices && d.textureIndices[i]) || 0;
    const tex = c.m.textures && c.m.textures[ti];
    const src = tex && tex.baseTexture && tex.baseTexture.resource &&
      (tex.baseTexture.resource.source || tex.baseTexture.resource.image);
    if (!src) return null;
    let cache = texCache[ti];
    if (cache === undefined) { cache = texCache[ti] = texImage(src); }
    if (!cache) return null;
    const a = tri[0], b = tri[1], cc = tri[2];
    const u = uvs[a * 2] * w[0] + uvs[b * 2] * w[1] + uvs[cc * 2] * w[2];
    const v = uvs[a * 2 + 1] * w[0] + uvs[b * 2 + 1] * w[1] + uvs[cc * 2 + 1] * w[2];
    // 贴图上传时可能翻过 Y；cubism4 内部模型默认 true，按 shader 的 1-v 反推成图像坐标
    const flip = c.im.textureFlipY !== false;
    const iy = flip ? v : 1 - v;
    const px = Math.min(cache.w - 1, Math.max(0, Math.round(u * (cache.w - 1))));
    const py = Math.min(cache.h - 1, Math.max(0, Math.round(iy * (cache.h - 1))));
    const o = (py * cache.w + px) * 4;
    // 同时回传颜色：和屏幕实际颜色对比，就能验证 UV/翻转 有没有取错位置
    return { a: cache.data[o + 3] / 255, r: cache.data[o], g: cache.data[o + 1], b: cache.data[o + 2] };
  };

  const ALPHA_MIN = 0.06;
  // 点 (nx,ny) 命中什么：从最上层往下，跳过透明像素和无语义装饰件
  const hitAt = (c, nx, ny, kinds) => {
    const d = c.d, parts = c.parts;
    const hits = [];
    for (let i = 0; i < d.count; i++) {
      if ((d.opacities[i] || 0) <= 0.01) continue;
      const bb = c.dbx[i];
      if (!bb || nx < bb.x0 || nx > bb.x1 || ny < bb.y0 || ny > bb.y1) continue;
      const vp = d.vertexPositions[i], idx = d.indices[i], ic = d.indexCounts[i];
      if (!vp || !idx || ic < 3) continue;
      let tri = null, w = null;
      for (let k = 0; k < ic; k += 3) {
        const a = idx[k], b = idx[k + 1], cc = idx[k + 2];
        const ax = vp[a * 2], ay = vp[a * 2 + 1], bx = vp[b * 2], by = vp[b * 2 + 1], cx = vp[cc * 2], cy = vp[cc * 2 + 1];
        if (!ptInTri(nx, ny, ax, ay, bx, by, cx, cy)) continue;
        tri = [a, b, cc];
        w = bary(nx, ny, ax, ay, bx, by, cx, cy) || [0.34, 0.33, 0.33];
        break;
      }
      if (!tri) continue;
      const al = drawableAlpha(c, i, tri, w);
      // 贴图在这里是透明的：它不挡视线，也不算命中
      if (al && al.a < ALPHA_MIN) continue;
      const pi = d.parentPartIndices[i];
      hits.push({ drawable: d.ids[i], partIndex: pi, partId: parts.ids[pi], renderOrder: d.renderOrders[i],
        alpha: al ? +al.a.toFixed(3) : null, tex: al ? [al.r, al.g, al.b] : null });
    }
    hits.sort((a, b) => b.renderOrder - a.renderOrder);
    const kk = c.kk || kinds;
    let pick = null, via = 'stack';
    for (let i = 0; i < hits.length; i++) {
      const info = kk && kk[hits[i].partId];
      if (info) { pick = { hit: hits[i], kind: info[1], rank: i }; break; }
    }
    // 上面全是装饰件 / 蒙皮件（它们确实盖在最上层，但没有语义）：
    // 退一步看这个点落在哪些语义部件的包围盒里，取面积最小的那个来定性。
    if (!pick && kk) {
      let best = null, bestArea = 1e9;
      for (const pid in kk) {
        const b = c.bx[c.idIdx[pid]];
        if (!b) continue;
        if (nx < b.nx0 || nx > b.nx1 || ny < b.ny0 || ny > b.ny1) continue;
        const area = (b.nx1 - b.nx0) * (b.ny1 - b.ny0);
        if (area < bestArea) { bestArea = area; best = pid; }
      }
      if (best) {
        pick = { hit: { partId: best, partIndex: c.idIdx[best], drawable: null, renderOrder: -1, alpha: null }, kind: kk[best][1], rank: -1 };
        via = 'box';
      }
    }
    let zone = paintZone(c, nx, ny);
    if (pick && !zone) {
      const bb = c.bx[pick.hit.partIndex];
      const rows = PART_GRID[pick.hit.partId];
      if (rows && bb) {
        const rx = (nx - bb.nx0) / Math.max(1e-6, bb.nx1 - bb.nx0);
        const ry = (bb.ny1 - ny) / Math.max(1e-6, bb.ny1 - bb.ny0);
        const cx = Math.max(0, Math.min(9, Math.floor(rx * 10)));
        const cy = Math.max(0, Math.min(11, Math.floor(ry * 12)));
        zone = ZONE_BY_CH[rows[cy][cx]] || null;
      }
      if (!zone) zone = window.__petCalc(pick.kind, nx, ny, bb, c.tc, c.th, c.reg);
    }
    return {
      zone: zone, kind: pick ? pick.kind : null, rank: pick ? pick.rank : -1,
      partId: pick ? pick.hit.partId : null, drawable: pick ? pick.hit.drawable : null,
      renderOrder: pick ? pick.hit.renderOrder : null,
      box: pick ? c.bx[pick.hit.partIndex] : null, via: via,
      hits: hits.slice(0, 16),
    };
  };

  window.__petPartHit = function (clientX, clientY, kinds) {
    const m = window.__stageModel;
    if (!m || !window.PIXI) return { ok: false, error: 'no model' };
    const c = ctxOf(m, kinds);
    if (!c) return { ok: false, error: 'no raw model' };
    const p = m.toModelPosition(new PIXI.Point(clientX, clientY));
    // 模型像素 -> drawable 顶点单位（Cubism4InternalModel.getDrawableVertices 的逆变换）
    const nx = (p.x - c.origW / 2) / c.ppu;
    const ny = -(p.y - c.origH / 2) / c.ppu;
    const r = hitAt(c, nx, ny, kinds);
    r.ok = true;
    r.nx = +nx.toFixed(5);
    r.ny = +ny.toFixed(5);
    r.torso = c.tc;
    r.head = c.th;
    // 屏幕实际颜色（对照贴图采样，验证 UV 没取错）
    try {
      const cv = document.getElementById('model-canvas');
      const rect = cv.getBoundingClientRect();
      const sc = document.createElement('canvas');
      sc.width = 1; sc.height = 1;
      const sctx = sc.getContext('2d');
      const sx = Math.min(cv.width - 1, Math.max(0, Math.round((clientX - rect.left) / rect.width * cv.width)));
      const sy = Math.min(cv.height - 1, Math.max(0, Math.round((clientY - rect.top) / rect.height * cv.height)));
      sctx.drawImage(cv, sx, sy, 1, 1, 0, 0, 1, 1);
      const sd = sctx.getImageData(0, 0, 1, 1).data;
      r.screen = [sd[0], sd[1], sd[2], sd[3]];
    } catch (e) { r.screen = null; }
    return r;
  };

  // 部位涂色图：每个可见像素只涂一个颜色 = 点到这儿会判成的部位。
  // 直接对每种格子中心跑一次真实命中（含贴图 alpha），所以图上不会重叠、和点击完全一致。
  // 标定用：所有部件的几何包围盒（模型单位）。标定和运行时必须用同一个参考系，

  // 标定用：每个格子最上层「真正画出来」的部件下标（-1 = 没有）。

  // 标定自检（P1）：把格表里每种字母抽几格，换算回模型坐标跑一次真实命中（含贴图 alpha），
  // 看这个区到底能不能点中。向导 / doctor / 模型适配教程的「怎么验」都调它。
  window.__petZoneProbe = function (kinds, perZone) {
    const m = window.__stageModel;
    if (!m || !window.PIXI) return { ok: false, error: 'no model' };
    const c = ctxOf(m, kinds);
    if (!c) return { ok: false, error: 'no raw model' };
    const v = c.visBox;
    if (!v || !PMAP.rows_ || !PMAP.rows_.length) return { ok: false, error: 'no pmap' };
    const cap = Math.max(4, Math.min(120, Number(perZone) || 24));
    const cells = new Map();
    for (let cy = 0; cy < PMAP.rows_.length; cy++) {
      const row = PMAP.rows_[cy] || '';
      for (let cx = 0; cx < row.length; cx++) {
        const ch = row[cx];
        if (!ch || ch === '.') continue;
        const z = ZONE_BY_CH[ch];
        if (!z) continue;
        if (!cells.has(ch)) cells.set(ch, []);
        cells.get(ch).push([cx, cy]);
      }
    }
    const zones = {}, missing = [];
    for (const [ch, list] of cells) {
      const z = ZONE_BY_CH[ch];
      const step = Math.max(1, Math.floor(list.length / cap));
      let hit = 0, total = 0, sample = null;
      for (let i = 0; i < list.length && total < cap; i += step) {
        const cell = list[i];
        const fx = (cell[0] + 0.5) / PMAP.cols, fy = (cell[1] + 0.5) / PMAP.rows;
        const lx = PMAP.x0 + fx * (PMAP.x1 - PMAP.x0);
        const ly = PMAP.y1 - fy * (PMAP.y1 - PMAP.y0);
        const nx = lx + (v.feetX - PMAP.fx);
        const ny = ly + (v.y0 - PMAP.fy);
        const r = hitAt(c, nx, ny, kinds);
        total++;
        if (r && r.zone === z) { hit++; if (!sample) sample = { cx: cell[0], cy: cell[1] }; }
      }
      zones[z] = { hit: hit, total: total, sample: sample };
      if (!hit) missing.push(z);
    }
    return { ok: true, zones: zones, missing: missing, chars: cells.size };
  };
  try { window.__petPartHit.__gen = __GEN__; } catch (e) {}

  // 标定套件（P1）：给三个画布点，返回它们在模型坐标里的位置。
  // 标定工具用这三点解出「画布像素 → 模型坐标」的仿射，和 make-paint-map 用的是同一套换算。
  window.__petAffine = function (kinds) {
    const m = window.__stageModel;
    if (!m || !window.PIXI) return { ok: false, error: 'no model' };
    const c = ctxOf(m, kinds);
    if (!c) return { ok: false, error: 'no raw model' };
    const w = window.innerWidth, h = window.innerHeight;
    const pts = [[w * 0.2, h * 0.2], [w * 0.8, h * 0.2], [w * 0.2, h * 0.8]];
    const out = pts.map(function (p) {
      const q = m.toModelPosition(new PIXI.Point(p[0], p[1]));
      return { cx: p[0], cy: p[1], nx: (q.x - c.origW / 2) / c.ppu, ny: -(q.y - c.origH / 2) / c.ppu };
    });
    return { ok: true, points: out, view: { w: w, h: h }, model: { origW: c.origW, origH: c.origH, ppu: c.ppu }, visBox: c.visBox || null };
  };

  const hexToRgb = (h) => {
    const s = String(h || '#222222').replace('#', '');
    const v = parseInt(s.length === 3 ? s[0] + s[0] + s[1] + s[1] + s[2] + s[2] : s, 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  };
})();`

// 注入完成后的页面脚本（applyProfile() 把档案填进占位符）。
// 必须在 PROFILE 加载之后才有值；调用点都在 whenReady 之后。
// __GEN__ 是「档案代次」：换档案就 +1，页面里的旧脚本因此自动作废。
let PART_HIT_JS = '';
let PAGE_GEN = 0;
function buildPartHitJs(profile) {
  const p = profile || {};
  return PART_HIT_TEMPLATE
    .split('__ZONE_BY_CH__').join(JSON.stringify(p.zones || {}))
    .split('__PMAP__').join(JSON.stringify(p.pmap || petProfile.EMPTY_PMAP))
    .split('__PART_GRID__').join(JSON.stringify(p.partGrid || {}))
    .split('__GEN__').join(String(PAGE_GEN));
}


// 部件档案（partId → [显示名, kind]）：由 <模型目录>/pet-profile.json 或内置档案填充（P1）
let PART_KIND = {};

function partKindOf(partId) {
  const v = PART_KIND[partId];
  return v ? v[1] : null;
}

// 部位涂色图用：26 key 各一个颜色（只给图上色，不参与判定）
const ZONE_COLORS = {
  head: '#ff4d4d', face: '#ffb3b3', mouth: '#b3005e', hair: '#ffb300',
  neck: '#00c2a8', shoulder_l: '#7a5cff', shoulder_r: '#5c8aff', chest: '#4d79ff',
  breast_l: '#cc66ff', breast_r: '#9933ff', nipple_l: '#ff9ecb', nipple_r: '#ff4da6',
  waist: '#8cff66', belly: '#3ddc84', crotch: '#ff66d9', thigh_up: '#ff8fd9',
  skirt: '#e60073', thigh_in: '#66d9ff', thigh_out: '#2b8cff', knee: '#00e5ff',
  calf: '#00b3cc', ankle: '#8fdcff', foot: '#4d4dff', hand: '#ffd966',
  arm: '#ff8a33', tail: '#00ff88', ear: '#b3ff00', body: '#999999',
};

function partNameOf(partId) {
  const v = PART_KIND[partId];
  return v ? v[0] : partId;
}

function requestPartHit(x, y, timeoutMs = 2500) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve({ ok: false, error: 'no window' });
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), timeoutMs);
    // 每次调用都带上注入脚本：页面刷新后不用等别的钩子，脚本自带幂等守卫
    const expr = PART_HIT_JS + ';window.__petPartHit(' + Number(x) + ', ' + Number(y) + ', ' + JSON.stringify(PART_KIND) + ')';
    win.webContents.executeJavaScript(expr)
      .then((r) => { clearTimeout(timer); finish(r || { ok: false, error: 'empty result' }); })
      .catch((e) => { clearTimeout(timer); finish({ ok: false, error: String((e && e.message) || e) }); });
  });
}

// 标定自检：先注入页面脚本（含 __petZoneProbe），再跑探针
// 标定套件（P1）：把「截图 + 画布→模型」的换算交给页面算，工具只管取。
function requestAffine() {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve({ ok: false, error: 'no window' });
    const expr = PART_HIT_JS + ';window.__petAffine ? window.__petAffine(' + JSON.stringify(PART_KIND) + ') : {ok:false,error:"no affine in page"}';
    win.webContents.executeJavaScript(expr)
      .then((r) => resolve(r || { ok: false, error: 'empty result' }))
      .catch((e) => resolve({ ok: false, error: String((e && e.message) || e) }));
  });
}
// 区名 ↔ 字母：从当前档案反查，标定工具据此给调色板
function zoneChars() {
  const out = {};
  const zones = (PROFILE && PROFILE.profile && PROFILE.profile.zones) || {};
  for (const [ch, z] of Object.entries(zones)) out[z] = ch;
  return out;
}

function requestZoneProbe(per) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve({ ok: false, error: 'no window' });
    const expr = PART_HIT_JS + ';window.__petZoneProbe ? window.__petZoneProbe(' + JSON.stringify(PART_KIND) + ',' + Number(per || 24) + ') : {ok:false,error:"no probe in page"}';
    win.webContents.executeJavaScript(expr).then((r) => resolve(r || { ok: false, error: 'empty result' })).catch((e) => resolve({ ok: false, error: String((e && e.message) || e) }));
  });
}

// 页面已经算好了 kind + zone（同一套规则也用来画涂色图，保证图和点击一致）
function partZoneOf(hit) {
  if (!hit || !hit.ok || !hit.zone) return null;
  return {
    zone: hit.zone, kind: hit.kind,
    partId: hit.partId, partName: partNameOf(hit.partId),
    drawable: hit.drawable, renderOrder: hit.renderOrder, rank: hit.rank,
    nx: hit.nx, ny: hit.ny, box: hit.box,
  };
}

const BUBBLE_JS = `(() => {
  if (window.__petSay) return;
  const style = document.createElement('style');
  style.textContent = '#pet-bubble{position:fixed;width:max-content;max-width:62%;padding:10px 15px;border-radius:16px;background:#ffffff;border:3px solid #203170;color:#536ba9;font:20px/1.45 system-ui,"Microsoft YaHei";font-weight:500;box-shadow:0 8px 20px rgba(32,49,112,.16);opacity:0;transform:scale(.72);transform-origin:50% 100%;transition:opacity .18s ease,transform .22s cubic-bezier(.2,.9,.3,1.4);pointer-events:none;z-index:99999;white-space:pre-wrap;word-break:break-word}' +
    // 小尾巴 + 一颗小泡泡：照着 dsh-whale-widget 的经典泡泡（白底、#203170 粗描边、下方两颗小圆）
    '#pet-bubble::after{content:"";position:absolute;width:12px;height:12px;background:#fff;border-right:3px solid #203170;border-bottom:3px solid #203170;transform:rotate(45deg)}' +
    '#pet-bubble::before{content:"";position:absolute;width:9px;height:9px;background:#fff;border:3px solid #203170;border-radius:50%}' +
    '#pet-bubble.show{transform:none}' +
    '#pet-bubble.pos-bottom{left:0;right:0;bottom:20px;margin:0 auto}' +
    '#pet-bubble.pos-bottom::after{top:-8px;left:50%;margin-left:-7px;transform:rotate(225deg)}' +
    '#pet-bubble.pos-bottom::before{top:-26px;left:calc(50% + 16px)}' +
    '#pet-bubble.pos-top{left:0;right:0;top:12px;margin:0 auto}' +
    '#pet-bubble.pos-top::after{bottom:-8px;left:50%;margin-left:-7px}' +
    '#pet-bubble.pos-top::before{bottom:-28px;left:calc(50% + 16px)}' +
    '#pet-bubble.pos-left{left:14px;top:50%;max-width:46%;max-height:66vh;writing-mode:vertical-rl;text-orientation:upright;letter-spacing:.06em;line-height:1.35}' +
    '#pet-bubble.pos-right{right:14px;left:auto;top:50%;max-width:46%;max-height:66vh;writing-mode:vertical-rl;text-orientation:upright;letter-spacing:.06em;line-height:1.35}' +
    // 左右两颗小泡泡 + 三角尾巴：朝向脸的一侧（左气泡朝右、右气泡朝左）。
    // 尾巴固定在距顶 30px 处（不是边居中），字多时气泡往下长，尾巴和小圆泡不动。
    '#pet-bubble.pos-left::after{right:-8px;top:30px;margin-top:0;border:0;border-top:3px solid #203170;border-right:3px solid #203170;transform:rotate(45deg)}' +
    '#pet-bubble.pos-right::after{left:-8px;top:30px;margin-top:0;border:0;border-top:3px solid #203170;border-left:3px solid #203170;transform:rotate(-45deg)}' +
    // 小圆泡放在「三角尾巴与模型之间」：比尾巴再往模型侧探出去一点，略低
    '#pet-bubble.pos-left::before{right:-30px;top:56px;left:auto;bottom:auto}' +
    '#pet-bubble.pos-right::before{left:-30px;top:56px;right:auto;bottom:auto}' +
    '#pet-bubble .dot{display:inline-block;width:5px;height:5px;margin:0 2px;border-radius:50%;background:#536ba9;opacity:.3;animation:petDot 1.1s infinite}' +
    '#pet-bubble .dot:nth-child(2){animation-delay:.15s}#pet-bubble .dot:nth-child(3){animation-delay:.3s}@keyframes petDot{0%,60%,100%{opacity:.25;transform:translateY(0)}30%{opacity:1;transform:translateY(-2px)}}';
  document.head.appendChild(style);
  const el = document.createElement('div');
  el.id = 'pet-bubble';
  el.className = 'pos-bottom';
  document.body.appendChild(el);
  let timer = null, typer = null;
  window.__petPlay = (url) => { try { const a = new Audio(url); a.volume = (typeof window.__petVol === 'number' ? window.__petVol : 1); a.play().catch(() => {}); window.__petAudio = a; return true; } catch { return false; } };
  window.__petVol = 1;
  window.__petSetVol = (v) => { const n = Math.max(0, Math.min(1, Number(v))); if (Number.isFinite(n)) window.__petVol = n; if (window.__petAudio) { try { window.__petAudio.volume = window.__petVol; } catch {} } return window.__petVol; };
  window.__petPos = (pos) => {
    const p = ['bottom', 'top', 'left', 'right'].includes(pos) ? pos : 'bottom';
    el.className = 'pos-' + p;
    fitTop();
    return p;
  };
  // 顶部气泡贴模型头顶。头顶以前是写死的 168（只对 380×680 成立），换窗口大小后模型跟着缩放、
  // 168 不动 → 小尺寸时气泡压头发/脸。现在直接从 canvas 的 alpha 轮廓量头顶：
  // stage 模式给 PIXI 开了 preserveDrawingBuffer，可以把画面缩到 96 宽读像素。
  const GAP = 12, EDGE = 6, SAFETY = 6, BASE_FS = 22;
  const boxInfo = { key: '', at: 0, top: 0 };
  const measureHeadTop = (force) => {
    const c = document.getElementById('model-canvas');
    const W = window.innerWidth || 380, H = window.innerHeight || 680;
    if (!c || !c.width || !c.height) return 0;
    const key = W + 'x' + H;
    if (!force && boxInfo.key === key && performance.now() - boxInfo.at < 900) return boxInfo.top;
    try {
      const sw = 96, sh = Math.max(24, Math.round(sw * H / W));
      boxInfo.cv = boxInfo.cv || document.createElement('canvas');
      boxInfo.cv.width = sw; boxInfo.cv.height = sh;
      const ctx = boxInfo.cv.getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, sw, sh);
      ctx.drawImage(c, 0, 0, sw, sh);
      const d = ctx.getImageData(0, 0, sw, sh).data;
      let t = -1;
      for (let y = 0; y < sh && t < 0; y++) {
        for (let x = 0; x < sw; x++) { if (d[(y * sw + x) * 4 + 3] > 12) { t = y; break; } }
      }
      boxInfo.top = t < 0 ? 0 : (t / sh) * H;
      boxInfo.key = key; boxInfo.at = performance.now();
      return boxInfo.top;
    } catch (e) { return boxInfo.top || 0; }
  };
  // 头顶上方空间不够时先缩字号（最小 13px）再放开宽度，保证气泡整块落在头发上面
  // 头部包围盒：取剪影最上面一段（约 8% 窗口高）的左右边界，用来把左右气泡贴到脸边
  const headBox = { key: '', at: 0, box: null };
  const measureHeadBox = (force) => {
    const c = document.getElementById('model-canvas');
    const W = window.innerWidth || 380, H = window.innerHeight || 680;
    const fallback = { top: Math.round(H * 0.12), left: Math.round(W * 0.3), right: Math.round(W * 0.7) };
    if (!c || !c.width || !c.height) return fallback;
    const key = W + 'x' + H;
    if (!force && headBox.key === key && headBox.box && performance.now() - headBox.at < 900) return headBox.box;
    try {
      const sw = 96, sh = Math.max(24, Math.round(sw * H / W));
      boxInfo.cv = boxInfo.cv || document.createElement('canvas');
      boxInfo.cv.width = sw; boxInfo.cv.height = sh;
      const ctx = boxInfo.cv.getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, sw, sh);
      ctx.drawImage(c, 0, 0, sw, sh);
      const d = ctx.getImageData(0, 0, sw, sh).data;
      let top = -1, left = sw, right = -1;
      const bandEnd = Math.round(sh * 0.09);
      for (let y = 0; y < sh; y++) {
        let l = -1, r = -1;
        for (let x = 0; x < sw; x++) if (d[(y * sw + x) * 4 + 3] > 12) { l = x; break; }
        if (l < 0) continue;
        for (let x = sw - 1; x >= 0; x--) if (d[(y * sw + x) * 4 + 3] > 12) { r = x; break; }
        if (top < 0) top = y;
        if (y - top <= bandEnd) { if (l < left) left = l; if (r > right) right = r; }
        if (y - top > bandEnd) break;
      }
      if (top < 0 || right < 0) return fallback;
      const box = { top: (top / sh) * H, left: (left / sw) * W, right: (right / sw) * W };
      headBox.key = key; headBox.at = performance.now(); headBox.box = box;
      return box;
    } catch { return fallback; }
  };

  // 左右模式：气泡贴着脸的左侧/右侧，竖直居中在「脸」的高度
  const placeBubble = (force) => {
    const m = /pos-(bottom|top|left|right)/.exec(el.className || '');
    const pos = m ? m[1] : 'bottom';
    const W = window.innerWidth || 380, H = window.innerHeight || 680;
    if (pos !== 'left' && pos !== 'right') { el.style.left = ''; el.style.right = ''; return; }
    const head = measureHeadBox(force);
    const faceY = Math.max(40, Math.min(H - 40, head.top + H * 0.10));   // 头顶往下 10% 窗口高 ≈ 眼睛的位置
    const h = el.offsetHeight || 0;
    // 顶边固定在「脸高度 - 30」，也就是尾巴正好指着脸；字多时只往下长，尾巴和小圆泡不动。
    const TAIL_AT = 30;
    let top = Math.round(faceY - TAIL_AT);
    top = Math.max(EDGE, Math.min(top, H - h - EDGE));   // 太长时整块上移，别出窗口
    el.style.top = top + 'px';
    if (pos === 'left') { el.style.left = 'auto'; el.style.right = Math.round(Math.max(6, W - head.left + 14)) + 'px'; }
    else { el.style.right = 'auto'; el.style.left = Math.round(Math.min(W - 40, head.right + 14)) + 'px'; }
  };

  const fitTop = (force) => {
    placeBubble(force);
    if (!/pos-top/.test(el.className)) { el.style.fontSize = ''; el.style.maxWidth = ''; el.style.padding = ''; el.style.lineHeight = ''; if (!/pos-(left|right)/.test(el.className)) el.style.top = ''; return; }
    const H = window.innerHeight || 680;
    const headTop = measureHeadTop(!!force) || Math.round(H * 0.247);
    const avail = Math.max(44, headTop - SAFETY - GAP - EDGE);
    el.style.fontSize = ''; el.style.maxWidth = ''; el.style.padding = ''; el.style.lineHeight = '';
    let h = el.offsetHeight || 0;
    if (h > avail) {
      // 先放宽 + 收紧行距/内边距，再缩字号（最小 14px：再小就看不清了）。
      // 窄窗口实在装不下时只允许压住头顶那撮头发，不会到脸。
      el.style.maxWidth = '92%'; el.style.padding = '7px 9px'; el.style.lineHeight = '1.32';
      let fs = BASE_FS, guard = 0;
      while ((h = el.offsetHeight || 0) > avail && fs > 14 && guard++ < 8) {
        fs = Math.max(14, Math.floor(fs * Math.max(0.82, avail / h)));
        el.style.fontSize = fs + 'px';
      }
    }
    el.style.top = Math.max(EDGE, headTop - SAFETY - GAP - (el.offsetHeight || 0)) + 'px';
  };
  window.addEventListener('resize', () => { fitTop(); setTimeout(fitTop, 400); setTimeout(fitTop, 1200); });
  // 量出来的东西给外面看（排查用）
  window.__petBubbleInfo = () => ({
    pos: String(el.className || '').replace(/^pos-/, ''),
    headTop: Math.round(measureHeadTop(true) * 10) / 10,
    top: el.style.top || null, height: el.offsetHeight || 0,
    gap: GAP, fontSize: el.style.fontSize || null, maxWidth: el.style.maxWidth || null,
    winW: window.innerWidth, winH: window.innerHeight, opacity: el.style.opacity || null, text: String(el.textContent || '').slice(0, 80),
  });
  window.__petSay = (text, ms) => {
    const full = String(text || '');
    clearInterval(typer); clearTimeout(timer);
    el.textContent = '';
    el.style.opacity = '1';
    el.classList.add('show');
    let i = 0;
    const step = () => {
      i++;
      el.textContent = full.slice(0, i);
      fitTop(i === 1);
      placeBubble();
      if (i >= full.length) { clearInterval(typer); typer = null; }
    };
    typer = setInterval(step, 34);
    step();
    timer = setTimeout(() => { el.style.opacity = '0'; el.classList.remove('show'); }, Math.max(Number(ms) || 6000, full.length * 34 + 1400));
  };
  window.__petWait = (label) => {
    clearInterval(typer); typer = null;
    clearTimeout(timer);
    const txt = document.createElement('span');
    txt.textContent = label ? String(label) + ' ' : '';
    el.textContent = '';
    if (label) el.appendChild(txt);
    for (let i = 0; i < 3; i++) { const d = document.createElement('span'); d.className = 'dot'; el.appendChild(d); }
    el.style.opacity = '1';
    el.classList.add('show');
    fitTop(true);
  };
  // ---- 待机摇摆：整幅画面以脚为支点微倾 ----
  // 为什么不用动作接口：模型的身体角度是物理输出（ParamBodyAngle* / HipAngle*），
  // 语义接口只放 AngleX(摇头)/AngleZ(歪头)/AngleY/LeanInput(前后)/PositionX 几个输入，
  // 做不出「头不动的侧腰」，所以改在渲染层给 canvas 加一点点旋转，视觉上就是身体轻轻左右摆。
  window.__petSway = { on: true, amp: 0, period: 3.6, pivot: 100 };
  let swayT0 = performance.now();
  window.__petSwaySet = (on, amp, period, pivot) => {
    if (typeof on === 'boolean') window.__petSway.on = on;
    if (Number.isFinite(amp)) window.__petSway.amp = Math.max(0, Math.min(4, amp));
    if (Number.isFinite(period)) window.__petSway.period = Math.max(1.2, period);
    if (Number.isFinite(pivot)) window.__petSway.pivot = Math.max(50, Math.min(110, pivot));
    return window.__petSway;
  };
  // 让渲染层倾斜的相位跟动作层计划对齐（每发一次摇摆计划就重锚一次）
  window.__petSwaySync = (amp, period, pivot) => {
    if (Number.isFinite(amp)) window.__petSway.amp = Math.max(0, Math.min(4, amp));
    if (Number.isFinite(period)) window.__petSway.period = Math.max(1.2, period);
    if (Number.isFinite(pivot)) window.__petSway.pivot = Math.max(50, Math.min(110, pivot));
    swayT0 = performance.now();
    return window.__petSway;
  };
  (() => {
    const frame = (now) => {
      const s = window.__petSway;
      const c = document.getElementById('model-canvas');
      if (c) {
        if (s.on && s.amp > 0) {
          const a = s.amp * Math.sin(((now - swayT0) / 1000 / s.period) * Math.PI * 2);
          c.style.transformOrigin = '50% ' + s.pivot + '%';
          c.style.transform = 'rotate(' + a.toFixed(3) + 'deg)';
        } else if (c.style.transform) {
          c.style.transform = '';
        }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  })();
})()`;
// 气泡走紧凑排版：段间空行压成一个换行（2026-11-01 主人：一整行空的太松散）。
// 只影响显示，语音那边照旧用原文。
function compactBubble(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
function say(text, voice, ms) {
  if (!win || win.isDestroyed()) return;
  const t = compactBubble(text).slice(0, 300);
  const life = Number(ms) || 6000;
  bubbleUntil = Date.now() + life;   // 这条气泡收起来之前，不接新的点触
  win.webContents.executeJavaScript(`window.__petSay && window.__petSay(${JSON.stringify(t)}, ${life})`).catch(() => {});
  if (voice) {
    try { spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', loadCfg().notifyVoice, '-Text', t], { windowsHide: true, stdio: 'ignore' }); } catch {}
  }
}
function petWait() {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript('window.__petWait && window.__petWait()').catch(() => {});
}
function applyBubblePos(pos) {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`window.__petPos && window.__petPos(${JSON.stringify(pos)})`).catch(() => {});
}
// 音量只作用于页面内的 Web Audio（实时语音 + 预合成台词都走这条）
function syncVolume() {
  if (!win || win.isDestroyed()) return;
  win.webContents.executeJavaScript(`window.__petSetVol && window.__petSetVol(${Number(voiceVolume) || 0})`).catch(() => {});
}
function setVolume(v) {
  const n = Math.max(0, Math.min(1, Number(v)));
  if (!Number.isFinite(n)) return voiceVolume;
  voiceVolume = n;
  saveCfg({ voiceVolume: n });
  syncVolume();
  return n;
}
function sayActions(ms, emotion, env, gesture, extra) {
  const dur = Math.min(20, Math.max(1, Number(ms) / 1000));
  const frames = [];
  if (Array.isArray(env) && env.length >= 2) {
    const n = Math.min(58, env.length);
    const span = Math.max(0.24, dur - 0.34);
    const step = span / (n - 1);
    for (let i = 0; i < n; i++) frames.push({ time: +(0.15 + i * step).toFixed(2), values: { ParamMouthOpenY: Math.max(0.05, Math.min(1, Number(env[i]) || 0)) } });
  } else {
    for (let t = 0.15, k = 0; t <= dur - 0.15 && frames.length < 58; t += 0.12, k++) frames.push({ time: +t.toFixed(2), values: { ParamMouthOpenY: k % 2 === 0 ? 0.95 : 0.1 } });
  }
  const actions = [{ kind: 'trajectory', at: 0, duration: dur, frames }];
  if (emotion && MOODS[emotion]) for (const [kind, opt] of MOODS[emotion]) actions.push(scaleMoodAction(kind, opt));
  // 手势和口型可以同帧下发（不同参数），这样「说话时手放胸前」不需要排队等半天
  if (gesture) actions.push({ kind: 'gesture', name: String(gesture), at: 0, duration: Math.max(1.4, Math.min(dur, 2.6)) });
  if (Array.isArray(extra)) for (const a of extra) actions.push(a);
  return actions;
}
// 从合成出来的 WAV 算音量包络（每窗 RMS → 0.05..0.95），给口型用
function wavEnvelope(file, n) {
  const buf = fs.readFileSync(file);
  let pos = 12, bits = 16, dataOff = 0, dataSize = 0;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') bits = buf.readUInt16LE(pos + 22);
    if (id === 'data') { dataOff = pos + 8; dataSize = size; break; }
    pos += 8 + size + (size % 2);
  }
  const step = bits / 8;
  const total = Math.floor(dataSize / step);
  const win = Math.max(1, Math.floor(total / n));
  const rms = [];
  for (let i = 0; i < n; i++) {
    let sum = 0, cnt = 0;
    for (let j = i * win; j < Math.min(total, (i + 1) * win); j++) {
      const v = bits === 16 ? buf.readInt16LE(dataOff + j * 2) / 32768 : buf[dataOff + j] / 128;
      sum += v * v; cnt++;
    }
    rms.push(Math.sqrt(sum / Math.max(1, cnt)));
  }
  const sm = rms.map((v, i) => (rms[i - 1] ?? v) * 0.25 + v * 0.5 + (rms[i + 1] ?? v) * 0.25);
  const mx = Math.max(...sm, 1e-4);
  return sm.map((v) => +(0.05 + Math.min(1, Math.pow(v / mx, 0.75)) * 0.9).toFixed(3));
}

// 渲染进程内朗读：Chromium 的 speechSynthesis 用系统音色，但走浏览器进程，不会撞上
// SAPI 子进程在受限令牌下「没有可用语音」的问题。音色用名字前缀匹配。
function speakText(text) {
  if (!win || win.isDestroyed() || !text) return;
  const cfg = loadCfg();
  const voice = String(cfg.ttsVoice || 'Microsoft Huihui');
  const rate = Math.max(0.5, Math.min(2, Number(cfg.ttsRate) || 1));
  const vol = Math.max(0, Math.min(1, Number(voiceVolume) || 0.5));
  const js = `(function(){
    if (!window.speechSynthesis) return false;
    var u = new SpeechSynthesisUtterance(${JSON.stringify(String(text))});
    u.lang = 'zh-CN'; u.rate = ${rate}; u.volume = ${vol};
    var want = ${JSON.stringify(voice)};
    var vs = speechSynthesis.getVoices();
    var v = vs.filter(function(x){ return x.name.indexOf(want) === 0; })[0]
         || vs.filter(function(x){ return x.lang && x.lang.indexOf('zh') === 0; })[0];
    if (v) u.voice = v;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    return true;
  })()`;
  win.webContents.executeJavaScript(js).catch(() => {});
}
// 按字数估个时长（中文约 220ms/字），给气泡和口型用
function estimateSpeechMs(text) {
  const s = String(text || '');
  let ms = 500;
  for (const ch of s) ms += /[\u4e00-\u9fff]/.test(ch) ? 220 : 90;
  return Math.max(1200, Math.min(15000, Math.round(ms)));
}
// 没有真实音频包络时，用文本生成一个像在说话的口型序列（0.05..1）
function fakeMouthEnv(text, n) {
  const s = String(text || '');
  const out = [];
  let seed = 7;
  for (let i = 0; i < s.length; i++) seed = (seed * 31 + s.charCodeAt(i)) >>> 0;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const base = 0.35 + ((seed >>> 16) % 1000) / 1000 * 0.6;
    // 句读处闭一下嘴，别一直张着
    const ch = s[Math.floor((i / Math.max(1, n - 1)) * Math.max(0, s.length - 1))] || '';
    const pause = /[，。！？、,.!?…；;：:]/.test(ch) ? 0.15 : 1;
    out.push(+(Math.max(0.05, Math.min(1, base * pause))).toFixed(3));
  }
  if (out.length) { out[0] = 0.2; out[out.length - 1] = 0.1; }
  return out;
}
function speakBrowser(text, emotion, gesture, expression) {
  voicing = true;
  try {
    const ms = estimateSpeechMs(text);
    const env = fakeMouthEnv(text, Math.max(6, Math.min(58, Math.round(ms / 125))));
    voiceSpeakUntil = Date.now() + ms + 600;
    gateCloseForSpeech();
    gateReopenAfterSpeech();
    say(text, false, ms);
    speakText(text);
    runPlan(sayPlan(ms, emotion, env, gesture, expressionCueActions(expression, ms / 1000)), true).catch(() => {});
    lastSay = { text, ms, mode: 'browser', at: Date.now() };
    plog('voice: browser tts ' + ms + 'ms "' + String(text).slice(0, 24) + '"');
  } finally { voicing = false; }
}

// 实时链路：现场合成 → 包络口型 → 页面内 Web Audio 播放 + 气泡 + 口型同帧
// 旧实现用 SoundPlayer（启动偏 1~2s）且口型恒定开合，主人要的是真实效果，所以全换掉。
// 合成期间气泡停在省略号（/say 里先调 petWait），别先漏正文——这是说好的。
function prepareAndSay(text, emotion, gesture, expression, split) {
  // 语音输出固定走自定义接口（IndexTTS2 · 8100），不再切到浏览器/Windows 的默认语音。
  if (!voiceEnabled()) {   // 没配 TTS 就只出气泡，不要把 /say 变成报错
    say(text, false, Math.max(2500, Math.min(9000, text.length * 260)));
    return;
  }
  voicing = true;
  const t0 = Date.now();
  const child = spawnNode([voiceScript()], { env: { SAY_TEXT: text, WHALE_PET_DATA: DATA } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', () => {
    const synthMs = Date.now() - t0;
    try {
      const info = JSON.parse(fs.readFileSync(path.join(DATA, 'voice-job.json'), 'utf8').replace(/^\uFEFF/, ''));
      if (!info.job_id) throw new Error(info.error || 'prepare failed');
      const wav = path.join(loadCfg().voiceWavDir || '', info.job_id + '.wav');
      const dur = Math.min(20, Math.max(1, Number(info.duration) + 0.35));
      const ms = Math.round(dur * 1000);
      const n = Math.max(4, Math.min(58, Math.round(dur * 8)));
      let env = null;
      try { env = wavEnvelope(wav, n); } catch {}
      // 放进页面能取的目录，用 Web Audio 播（延迟 ~80ms，而不是 SoundPlayer 的 1~2s）
      // 注意：BASE 已经是 ...\tools\jingyu，所以这里**不能**再拼 '..'，否则会落到
      //      ...\tools\jingyu-live2d-agent-main\web\audio（页面取不到的错目录）→ 404 静音。
      const audioDir = path.join(BASE, 'web', 'audio');
      const audioUrl = '/audio/' + info.job_id + '.wav';
      let audioReady = false;
      try {
        fs.mkdirSync(audioDir, { recursive: true });
        fs.copyFileSync(wav, path.join(audioDir, info.job_id + '.wav'));
        audioReady = true;
      } catch (e) {
        try { fs.appendFileSync(path.join(DATA, 'pet.log'), `${new Date().toISOString()} audio-copy-fail ${audioDir} ${String(e.message).slice(0, 120)}\n`); } catch {}
      }
      // 常开门控要看的是「音频真的放完」：用真实时长 + 起播延迟（IPC ~80-150ms），
      // 不要再拿带 0.35s 余量的 ms 去加，否则开门会被白白拖后近 1 秒（主人反馈太迟钝）。
      voiceSpeakUntil = Date.now() + Math.round(Number(info.duration) * 1000) + 250;
      gateCloseForSpeech();
      gateReopenAfterSpeech();
      say(text, false, ms);
      if (audioReady) {
        if (win && !win.isDestroyed()) {
          try { win.webContents.executeJavaScript('window.__petPlay && window.__petPlay(' + JSON.stringify(audioUrl) + ')').catch(() => {}); } catch {}
        }
      } else {
        // 兜底：页面取不到文件时用系统播放器，慢一点但保证有声音
        try { spawn('powershell', ['-NoProfile', '-Command', `(New-Object System.Media.SoundPlayer '${wav}').PlaySync()`], { windowsHide: true, stdio: 'ignore' }); } catch {}
      }
      lastSay = { text, jobId: info.job_id, synthMs, dur: +dur.toFixed(2), mouth: env ? env.length : 0, at: Date.now() };
      const durSec = ms / 1000;
      const extra = expressionCueActions(expression, durSec);
      if (!extra.length) { const rnd = randomAction(durSec); if (rnd) extra.push(rnd); }
      if (extra.length) plog('cue: ' + extra.map((a) => a.kind + ':' + a.name).join(','));
      runPlan({ version: 1, title: '说话', intent: '说话', summary: '说话', actions: sayActions(ms, emotion, env, gesture, extra) }, true).catch(() => {});
      try { fs.appendFileSync(path.join(DATA, 'pet.log'), `${new Date().toISOString()} realtime say synth=${synthMs}ms dur=${dur.toFixed(2)}s mouth=${env ? env.length : 0} ${info.job_id}\n`); } catch {}
    } catch (e) {
      try { fs.appendFileSync(path.join(DATA, 'pet.log'), `${new Date().toISOString()} prep-error ${String(e.message).slice(0, 160)}\n`); } catch {}
      say(text, false, 6000);
      postPlan({ version: 1, title: '说话', intent: '说话', summary: '说话', actions: sayActions(6000, emotion) });
    } finally { voicing = false; }
  });
}
function startWatcher() {
  if (watcherChild) return;
  if (externalMoodActive()) return;   // 情绪交给外部心情接口，不再派旧的 DSH 回复观察器
  if (!loadCfg().dshWatch || !R.sessions) return;   // 可选集成：默认关，没配会话目录也不启动
  try {
    watcherChild = spawnNode([path.join(__dirname, '..', 'integ', 'dsh-watch.mjs')], {
      stdio: 'ignore',
      env: {
        DSH_SESSIONS_DIR: R.sessions,
        WHALE_PET_DATA: DATA,
        WHALE_PET_STAGE: `http://127.0.0.1:${PORT}`,
        WHALE_PET_SHELL: `http://127.0.0.1:${MOOD_PORT}`,
        WHALE_PET_MOOD: (loadCfg().moodJson || '').trim(),
      },
    });
    watcherChild.on('exit', () => { watcherChild = null; });
  } catch {}
}
function stopWatcher() {
  if (watcherChild) {
    try { spawn('taskkill', ['/PID', String(watcherChild.pid), '/T', '/F'], { windowsHide: true }); } catch {}
    watcherChild = null;
  }
}
async function ensureServerThenLoad() {
  if (!(await ping())) {
    startServer();
    for (let i = 0; i < 40 && !(await ping()); i++) await sleep(500);
  }
  loadStage();
}

let loadAttempts = 0;
// P4：GPU/沙箱环境起不来窗口时，自动带 --no-sandbox 重启自己一次（只一次，防循环）。
// 这台机器上 --no-sandbox 是必须的；别的机器上不该无脑加，所以只在「加载失败」时退一步。
function retryWithNoSandbox(why) {
  if (process.argv.includes('--no-sandbox')) return false;
  if (process.env.WHALE_PET_NO_SANDBOX_RETRY === '1') return false;
  plog('load failed (' + why + ') -> relaunch with --no-sandbox');
  try {
    app.relaunch({ args: process.argv.slice(1).concat(['--no-sandbox']) });
    app.exit(0);
  } catch { return false; }
  return true;
}

function loadStage() {
  if (!win || win.isDestroyed()) return;
  loadAttempts++;
  win.loadURL(stageUrl(loadCfg().fit)).catch(() => {
    if (loadAttempts >= 3 && retryWithNoSandbox('loadURL rejected')) return;
    if (loadAttempts < 60) setTimeout(loadStage, 1500);
  });
}

// ---- 贴窗口：启动时把自己摆到目标窗口旁边（默认找 DSH 那个浏览器窗口）----
// 窗口矩形靠 scripts/find-window.ps1 枚举顶层窗口拿到（纯 ASCII JSON，不碰编码）。
function findDockTarget(title) {
  return new Promise((resolve) => {
    const script = path.join(__dirname, '..', 'scripts', 'find-window.ps1');
    if (!fs.existsSync(script) || !title) return resolve(null);
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Title', title],
      { timeout: 8000, windowsHide: true }, (err, stdout) => {
        if (err) return resolve(null);
        try {
          const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop();
          const j = JSON.parse(line);
          if (!j || j.ok === false || !Number.isFinite(j.w) || j.w < 100) return resolve(null);
          resolve(j);
        } catch { resolve(null); }
      });
  });
}

// 贴着目标窗口外侧放：right = 它的右边，left = 它的左边；垂直居中对齐
function dockRect(t, mode) {
  const [ww, wh] = win.getSize();
  const gap = Math.max(0, Math.min(80, Number(loadCfg().dockGap ?? 8)));
  let x = mode === 'left' ? t.x - ww - gap : t.x + t.w + gap;
  let y = t.y + Math.round((t.h - wh) / 2);
  const pt = { x: Math.max(t.x, Math.min(t.x + t.w, x + Math.round(ww / 2))), y: y + Math.round(wh / 2) };
  const d = screen.getDisplayNearestPoint(pt).workArea;
  x = Math.max(d.x - Math.round(ww * 0.25), Math.min(x, d.x + d.width - Math.round(ww * 0.75)));
  y = Math.max(d.y, Math.min(y, d.y + d.height - wh));
  return { x: Math.round(x), y: Math.round(y) };
}

// 返回 {ok, x, y, title?}；找不到窗口就保持原位（别把她甩到屏幕外）
async function applyDock(mode, opts = {}) {
  const m = mode === 'left' || mode === 'right' ? mode : 'none';
  if (opts.persist !== false) saveCfg({ dock: m });
  if (!win || win.isDestroyed() || m === 'none') return { ok: true, dock: m, moved: false };
  // 目标窗口名一定来自配置（或这次调用传的），代码里不写死任何人的窗口
  const title = String(opts.title || loadCfg().dockTitle || '').trim();
  if (!title) return { ok: false, dock: m, moved: false, error: '还没设 dockTitle：要贴哪个窗口，填它标题里的一段' };
  const t = await findDockTarget(title);
  if (!t) return { ok: false, dock: m, error: `没找到标题含「${title}」的窗口`, moved: false };
  const p = dockRect(t, m);
  win.setPosition(p.x, p.y);
  saveCfg({ x: p.x, y: p.y });
  return { ok: true, dock: m, moved: true, x: p.x, y: p.y, target: { x: t.x, y: t.y, w: t.w, h: t.h } };
}

// ---- 语音对话（Step 7）：隐藏录音窗 + 16k WAV → 桥 /listen（本地 SenseVoice）→ 桌宠会话 ----
// 录音窗是不可见的 BrowserWindow，加载 http://127.0.0.1:61943/voice-ui；
// 它的页面负责 getUserMedia、静音检测、16 kHz PCM16 WAV 编码，然后把 base64 POST 回 /voice。
let voiceWin = null;
let voiceListening = false;
let voiceLast = null;
let voiceLastToggleAt = 0;
let voiceWinReady = null;   // 页面加载完成的 promise：设备切换后要等它，否则 executeJavaScript 会拿到 no-ui
let voiceMode = 'single';   // single | always（常开）
let speakReplies = true;    // 模型回复要不要朗读
let voiceSpeakUntil = 0;    // 当前朗读预计结束时间（常开门控用）
let voiceGateTimer = null;
// 录音设备：空 = 系统默认；voiceInputRaw = 关掉回声消除/降噪/自动增益（某些机器上会把声音抹成 0）

function createVoiceWindow() {
  if (voiceWin && !voiceWin.isDestroyed()) return voiceWin;
  const w = new BrowserWindow({
    show: false, width: 2, height: 2, frame: false, skipTaskbar: true, focusable: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  voiceWin = w;
  const cfg = loadCfg();
  const dev = String(cfg.voiceInputDevice || '');
  const qs = [];
  if (dev) qs.push('device=' + encodeURIComponent(dev));
  if (cfg.voiceInputRaw) qs.push('raw=1');
  const url = `http://127.0.0.1:${MOOD_PORT}/voice-ui` + (qs.length ? ('?' + qs.join('&')) : '');
  voiceWinReady = new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(true); } };
    w.webContents.once('did-finish-load', finish);
    w.webContents.once('did-fail-load', finish);
    setTimeout(finish, 6000);
  });
  w.loadURL(url).catch((e) => {
    plog('voice window load failed: ' + e.message);
    if (!w.isDestroyed()) setTimeout(() => { try { w.loadURL(url).catch(() => {}); } catch {} }, 1500);
  });
  w.on('closed', () => { if (voiceWin === w) { voiceWin = null; voiceListening = false; } });
  return w;
}

async function voiceToggle(source) {
  const w = createVoiceWindow();
  if (w.isDestroyed()) return { ok: false, error: 'no voice window' };
  try { await (voiceWinReady || Promise.resolve(true)); } catch {}
  // 全局热键没有 keyup，长按会连发：800ms 内的重复触发直接丢掉
  const now = Date.now();
  if (now - voiceLastToggleAt < 800) return { ok: false, skipped: 'debounce' };
  voiceLastToggleAt = now;
  try {
    const state = await w.webContents.executeJavaScript('window.__voiceToggle ? window.__voiceToggle() : "no-ui"', true);
    voiceListening = state === 'started' || state === 'busy';
    if (state === 'started') {
      // 正在朗读时开始听：先掐掉，别把她的声音录进去（回声消除之外的保险）
      try { if (win && !win.isDestroyed()) win.webContents.executeJavaScript('window.speechSynthesis && speechSynthesis.cancel()').catch(() => {}); } catch {}
      if (!externalMoodActive()) sendMood('thinking', 0.35).catch(() => {});
      say('（我在听…）', false, 2500);   // 让主人知道麦克风已经开了
    }
    plog('voice: toggle via ' + (source || 'menu') + ' -> ' + state);
    if (state === 'mic-error') return { ok: false, error: 'microphone unavailable' };
    return { ok: true, state };
  } catch (e) {
    plog('voice: toggle failed ' + e.message);
    return { ok: false, error: e.message };
  }
}

// ---- 常开语音：麦克风常开，按 VAD 切句；发送后「关门」，等她回复 + 朗读结束再自动「开门」----
let voiceGateGen = 0;   // 每次开关门 +1，用来作废过期的等待链
function voiceRun(js) {
  if (!voiceWin || voiceWin.isDestroyed()) return Promise.resolve(null);
  return voiceWin.webContents.executeJavaScript(js, true).catch(() => null);
}
function openVoiceGate(reason) {
  if (voiceMode !== 'always') return;
  voiceGateGen++;
  if (voiceGateTimer) { clearTimeout(voiceGateTimer); voiceGateTimer = null; }
  voiceRun('window.__voiceGate && window.__voiceGate(true)');
  plog('voice: gate open (' + (reason || '?') + ')');
}
function closeVoiceGate(reason) {
  voiceGateGen++;   // 作废正在等的开门链
  if (voiceGateTimer) { clearTimeout(voiceGateTimer); voiceGateTimer = null; }
  voiceRun('window.__voiceGate && window.__voiceGate(false)');
  if (voiceMode === 'always') plog('voice: gate closed (' + (reason || '?') + ')');
}
// 发送之后：等「回合真的跑起来 → 跑完 → 朗读结束 → 冷却」再开门。
// 旧实现只看 /busy 和上一次 voiceSpeakUntil，实测回合还没开始就开了门（会把她自己的回复录进去）。
// trusted=true：调用方已经确认「朗读结束」，不需要再等 seenBusy / 2.5 秒的起始宽限。
function waitTurnThenOpenGate(why, trusted) {
  if (voiceMode !== 'always') return;
  const gen = ++voiceGateGen;
  const t0 = Date.now();
  let seenBusy = false;
  const needWaited = trusted ? 100 : 2500;
  const minWait = trusted ? 100 : 1500;
  const tick = async () => {
    if (voiceMode !== 'always' || gen !== voiceGateGen) return;
    const waited = Date.now() - t0;
    let busy = null;
    try { busy = !!(await bridgeJson('/busy')).busy; } catch { busy = null; }
    if (busy === true) seenBusy = true;
    const settled = busy === false || (busy === null && waited > 8000);
    const idle = Date.now() > voiceSpeakUntil + (trusted ? 80 : 150);
    if (settled && (seenBusy || waited > needWaited) && idle && waited > minWait) {
      // 回合结束到桥 echo /say 之间还有空档：再等一会儿让朗读先开声；
      // 万一朗读仍然晚到，朗读开始时的 gateCloseForSpeech 会再关一次（双保险）。
      voiceGateTimer = setTimeout(() => {
        if (voiceMode !== 'always' || gen !== voiceGateGen) return;
        openVoiceGate('turn done' + (why ? ' / ' + why : ''));
      }, trusted ? 150 : 900);
      return;
    }
    if (waited > 120000 && settled) return openVoiceGate('timeout');
    if (waited > 180000) return openVoiceGate('hard-timeout');
    voiceGateTimer = setTimeout(tick, trusted ? 150 : 500);
  };
  setTimeout(tick, trusted ? 100 : 800);
}
// 朗读开始：常开模式下顺手关门，别让她自己的声音进麦克风
function gateCloseForSpeech() {
  if (voiceMode !== 'always') return;
  closeVoiceGate('speech start');
}
// 朗读结束：等这一轮彻底结束再开门
function gateReopenAfterSpeech() {
  if (voiceMode !== 'always') return;
  const gen = ++voiceGateGen;
  const poll = () => {
    if (voiceMode !== 'always' || gen !== voiceGateGen) return;
    if (Date.now() <= voiceSpeakUntil + 80) { voiceGateTimer = setTimeout(poll, 150); return; }
    waitTurnThenOpenGate('speech end', true);
  };
  voiceGateTimer = setTimeout(poll, 150);
}
async function startAlwaysVoice() {
  const w = createVoiceWindow();
  await (voiceWinReady || Promise.resolve(true)).catch(() => {});
  const r = await voiceRun('window.__voiceAlwaysStart ? window.__voiceAlwaysStart() : "no-ui"');
  voiceListening = r === 'started' || r === 'already';
  plog('voice: always-on start -> ' + r);
  return { ok: r === 'started' || r === 'already', state: r };
}
async function stopAlwaysVoice() {
  await voiceRun('window.__voiceAlwaysStop ? window.__voiceAlwaysStop() : 0');
  voiceListening = false;
  if (voiceGateTimer) { clearTimeout(voiceGateTimer); voiceGateTimer = null; }
  plog('voice: always-on stopped');
}
async function setVoiceMode(mode) {
  const m = mode === 'always' ? 'always' : 'single';
  saveCfg({ voiceMode: m });
  voiceMode = m;
  // 录音途中的单次采集先收掉，别和常开引擎抢麦克风
  await voiceRun('window.__voiceStopSingle && window.__voiceStopSingle()');
  if (m === 'always') {
    await startAlwaysVoice();
    say('（常开语音：说完停顿就会发出去）', false, 3000);
  } else {
    await stopAlwaysVoice();
    say('（已切到单次语音：按 Ctrl+Alt+Space 说话）', false, 3000);
  }
  return { ok: true, mode: m };
}

function createWindow() {
  const cfg = loadCfg();
  const area = screen.getPrimaryDisplay().workArea;
  const width = cfg.width || 380, height = cfg.height || 680;
  const x = Number.isFinite(cfg.x) ? cfg.x : area.x + area.width - width - 40;
  const y = Number.isFinite(cfg.y) ? cfg.y : area.y + area.height - height - 40;
  smart = cfg.smart !== false; alwaysOnTop = cfg.onTop !== false;

  win = new BrowserWindow({
    x, y, width, height, show: false, transparent: true, frame: false, hasShadow: false,
    // 关掉「拖边框改尺寸」：透明窗没有可见边框，模型又贴到窗口边缘，
    // 从边缘按住拖会被系统当成缩放 → 就是「拖到边缘自己变大」。
    // 尺寸仍可由右键菜单/面板/Ctrl+滚轮 走 applySize() 改，那条路不受影响。
    resizable: false, movable: true, minimizable: true, maximizable: false, skipTaskbar: true,
    alwaysOnTop: true, roundedCorners: false, backgroundColor: '#00000000',
    icon: assetPath('icon-256.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false, spellcheck: false },
  });
  win.setAlwaysOnTop(alwaysOnTop, 'screen-saver');
  win.webContents.on('did-finish-load', async () => {
    loadAttempts = 0;
    win.webContents.executeJavaScript(BUBBLE_JS).then(() => { applyBubblePos(loadCfg().bubblePos || 'bottom'); syncSway(); syncVolume(); }).catch(() => {});
    // 第一次露脸前先贴到目标窗口旁边（设置里的 dock），找不到就还按上次的坐标站
    const dm = loadCfg().dock;
    if ((dm === 'left' || dm === 'right') && !win.isVisible()) {
      try { await applyDock(dm, { persist: false }); } catch {}
    }
    if (!win.isVisible()) win.show();
    // 页面刚加载时模型还没画出来，等它站稳再量剪影，这样第一次点击就不用现场扫
    setTimeout(() => { try { win.webContents.send('pet:zones-reset'); } catch {} }, 2500);
    // 舞台（重）加载后把上次的拆分/换装重新粘上
    setTimeout(() => { restoreSplit().catch(() => {}); }, 2200);
  });
  let boundsTimer = null;
  const saveBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      const [x, y] = win.getPosition();
      const [w, h] = win.getSize();
      saveCfg({ x, y, width: w, height: h });
    }, 400);
  };
  win.on('moved', saveBounds);
  win.on('resized', () => {
    const [w, h] = win.getSize();
    plog(`win resized -> ${w}x${h} (dragging=${!!dragTimer})`);
    saveBounds();
  });
  win.on('closed', () => { win = null; });
  ensureServerThenLoad();
}

function stopDrag() { if (dragTimer) { clearInterval(dragTimer); dragTimer = null; } }

ipcMain.on('pet:ignore', (_e, ignore) => { if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(!!ignore, { forward: true }); });
ipcMain.on('pet:drag-start', (_e, at) => {
  if (!win || dragTimer) return;
  // 渲染层在左键位移超过阈值时才发这个事件，并带上按下时的屏幕坐标；
  // 用它当起点，窗口才能把越过阈值前的那几像素也一起补上。
  const cursorNow = screen.getCursorScreenPoint();
  const start = (at && Number.isFinite(at.x) && Number.isFinite(at.y))
    ? { x: at.x, y: at.y }
    : cursorNow;
  const [wx, wy] = win.getPosition();
  const [sw, sh] = win.getSize();
  plog(`drag start at ${wx},${wy} size ${sw}x${sh} cursor ${start.x},${start.y}`);
  dragTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return stopDrag();
    const p = screen.getCursorScreenPoint();
    // 用 setBounds 把尺寸钉死：拖动只改位置，任何外部因素想改尺寸都改不动。
    win.setBounds({ x: wx + p.x - start.x, y: wy + p.y - start.y, width: sw, height: sh });
  }, 16);
});
ipcMain.on('pet:drag-end', stopDrag);
ipcMain.on('pet:need-smart', (e) => {
  try {
    e.sender.send('pet:smart', smart);
    e.sender.send('pet:interactive', interactive);
  } catch {}
});

// ---- 指针追踪：主进程轮询全局鼠标，窗口穿透也照样能看 ----
// 归一化到桌宠窗口：x/y ∈ -1..1（右/上为正）；指针离开桌宠所在屏幕时送 null，模型自然回到待机
let cursorTrack = true, cursorTimer = null, lastCursorKey = '', lastCursorSentAt = 0;

// 绕着她转圈 → 眩晕 → 嫌弃 → 黑脸生气 → 冷却（2026-11-01 主人点的玩法）
// 判据：以**头部**为圆心（不是模型中心：头在窗口约 22% 高处），指针到头的半径 > 55px 时累计有向转角。
// 2026-11-01 主人反馈「两圈太灵敏」→ 一节改成攒满 turnsPerStage 圈（默认 6，config.spinTurns 可调 2~20），
// 不再用「时间窗内凑够一圈」那种判法：手一停（gapMs）、离开调戏区、或明确反向就清零重来。
const SPIN = { gapMs: 700, minR: 55, headX: 0.503, headY: 0.22, zoneR: 0.27, stageGap: 900, turnsPerStage: 6 };
let spinHist = [], spinStage = 0, spinSuspendedUntil = 0, spinCooldownUntil = 0, spinLastStageAt = 0;
let spinAccum = 0, spinDir = 0, spinLastA = null, spinAccumAt = 0;
let spinTurns = SPIN.turnsPerStage;   // 一节要转几圈：启动时从 config.spinTurns 读（2~20）
const COOLDOWN_MS = 26000;

function exprPlan(name, secs, strength) {
  return { version: 1, title: 'pet · ' + name, intent: 'pet · ' + name, summary: 'pet · ' + name,
    actions: [{ kind: 'expression', name, strength: Number.isFinite(strength) ? strength : 1, layer: 'exclusive', at: 0.12, duration: secs }] };
}

// 第三节用的一套：黑脸 + 手放胸前（模型自带 hand_on_chest 手势）
function angerPlan() {
  return { version: 1, title: 'pet · 生气', intent: 'pet · 生气', summary: 'pet · 生气',
    actions: [
      { kind: 'expression', name: '黑脸', strength: 1, layer: 'exclusive', at: 0.12, duration: 5 },
      { kind: 'gesture', name: 'hand_on_chest', at: 0.3, duration: 4.6 },
    ] };
}

// 抢一下舞台：先停掉联动的短动作，再重试着把这一发塞进去（引擎同时只收一个计划）
function pushPetPlan(plan, ms) {
  return (async () => {
    await stopPlan(); await sleep(150);
    let ok = false;
    for (let i = 0; i < 6 && !ok; i++) { ok = await postPlan(plan); if (!ok) await sleep(280); }
    if (ok) planBusyUntil = Date.now() + Math.max(1200, Number(ms) || 3000);
    return ok;
  })().catch(() => false);
}

function spinAdvance() {
  const now = Date.now();
  if (now < spinCooldownUntil || now - spinLastStageAt < SPIN.stageGap) return;
  spinLastStageAt = now; spinStage++; spinClear();
  if (spinStage === 1) {
    // 第一节：转晕了，眼睛成漩涡，暂时不理鼠标
    spinSuspendedUntil = now + 3600;
    pushPetPlan(exprPlan('圈圈眼', 3.2), 3800);
  } else if (spinStage === 2) {
    // 第二节：嫌弃（整身预设），被围着转已经开始不耐烦
    spinSuspendedUntil = now + 4000;
    if (!externalMoodActive()) sendMood('annoyed', 0.8).catch(() => {});
  } else {
    // 第三节：真生气了——黑脸 + 手放胸前，彻底不看鼠标，进冷却；冷却结束才恢复
    spinSuspendedUntil = now + COOLDOWN_MS;
    spinCooldownUntil = now + COOLDOWN_MS;
    pushPetPlan(angerPlan(), 6200);
  }
}

// 调戏区：以头部为圆心的圆（跟着窗口尺寸缩放）
function spinZone(ww, wh) {
  return {
    cx: Math.round(ww * SPIN.headX),
    cy: Math.round(wh * SPIN.headY),
    r: Math.max(120, Math.round(wh * SPIN.zoneR)),
  };
}
function inSpinZone(dx, dy, ww, wh) {
  return Math.hypot(dx, dy) <= spinZone(ww, wh).r;
}

function spinClear() { spinAccum = 0; spinDir = 0; spinLastA = null; spinHist = []; }

function spinDetect(p, wx, wy, ww, wh) {
  const now = Date.now();
  if (spinStage >= 3 && now >= spinCooldownUntil) { spinStage = 0; spinClear(); }
  if (now < spinCooldownUntil || now < spinSuspendedUntil) { spinClear(); return; }
  const z = spinZone(ww, wh);
  const dx = p.x - (wx + z.cx), dy = p.y - (wy + z.cy);   // 相对头部，不是窗口中心
  const dist = Math.hypot(dx, dy);
  if (dist < SPIN.minR || dist > z.r) { spinClear(); return; }   // 手离开调戏区：之前的都不算
  // 手停了：断档超过 gapMs 就作废，别让好几段零碎的转合成一节
  if (now - spinAccumAt > SPIN.gapMs) { spinAccum = 0; spinDir = 0; spinLastA = null; }
  const a = Math.atan2(dy, dx);
  spinHist.push({ t: now, a });
  if (spinHist.length > 240) spinHist.shift();   // 只留作调试回看
  if (spinLastA === null) { spinLastA = a; spinAccumAt = now; return; }
  let d = a - spinLastA;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  spinLastA = a;
  if (Math.abs(d) < 0.002) return;   // 抖动/停手不算转角，也不刷新断档计时
  spinAccumAt = now;
  const dir = d > 0 ? 1 : -1;
  if (spinDir === 0) { spinDir = dir; spinAccum = 0; }
  else if (dir !== spinDir && Math.abs(d) > 0.35) { spinDir = dir; spinAccum = 0; }   // 明确反手：重新数
  spinAccum += d;
  const need = Math.PI * 2 * spinTurns;
  if (Math.abs(spinAccum) >= need) spinAdvance();
}

function startCursorTrack() {
  if (cursorTimer) return;
  cursorTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    const p = screen.getCursorScreenPoint();
    const [wx, wy] = win.getPosition();
    const [ww, wh] = win.getSize();
    const display = screen.getDisplayNearestPoint(p);
    const petDisplay = screen.getDisplayNearestPoint({ x: wx + Math.round(ww / 2), y: wy + Math.round(wh / 2) });
    let pos = null;       // 命中判定用：真实位置，不做死区、不受「生气不看鼠标」影响
    let payload = null;   // 引擎用（视线/身体跟随）
    if (display.id === petDisplay.id) {
      const cx = (p.x - wx) / Math.max(1, ww), cy = (p.y - wy) / Math.max(1, wh);
      const rx = Math.max(-1, Math.min(1, cx * 2 - 1));
      const ry = Math.max(-1, Math.min(1, 1 - cy * 2));
      pos = { x: +rx.toFixed(4), y: +ry.toFixed(4), inside: cx >= 0 && cx <= 1 && cy >= 0 && cy <= 1 };
      if (cursorTrack) {
        let x = rx, y = ry;
        if (Math.abs(x) < 0.04 && Math.abs(y) < 0.04) { x = 0; y = 0; }   // 死区，正中间不抖
        payload = { x: +x.toFixed(3), y: +y.toFixed(3), inside: pos.inside };
        spinDetect(p, wx, wy, ww, wh);
        if (Date.now() < spinSuspendedUntil) payload = null;   // 生气/发晕期间不看鼠标
      }
    }
    // 命中判定必须一直送：窗口穿透后页面收不到 mousemove，只有这条能把它判回可交互。
    // 它与「指针追踪」开关解耦 —— 关掉视线跟随后她仍然可以点。
    try { win.webContents.send('pet:pointer', pos); } catch {}
    if (!cursorTrack) return;
    const key = payload ? `${payload.x},${payload.y}` : 'null';
    if (key !== lastCursorKey || Date.now() - lastCursorSentAt > 400) {
      lastCursorKey = key; lastCursorSentAt = Date.now();
      try { win.webContents.send('pet:cursor', payload); } catch {}
    }
  }, 33);
}

// ---- 尺寸面板 ----
ipcMain.handle('size:get', () => {
  const [w, h] = win && !win.isDestroyed() ? win.getSize() : [380, 680];
  return { w, h, min: SIZE_MIN, max: SIZE_MAX, aspect: w / Math.max(1, h) };
});

// ---- 配置面板：路径 / 端口 / 可选集成 ----
ipcMain.handle('cfg:get', () => ({ cfg: loadCfg(), resolved: R, stageError, profile: profileInfo() }));
ipcMain.handle('cfg:save', (_e, patch) => {
  saveCfg(patch || {});
  if (patch && typeof patch.interactive === 'boolean') setInteractive(patch.interactive, false);   // 存过了，只广播
  if (patch && typeof patch.bridge === 'boolean') setBridge(patch.bridge, false);
  if (patch && ACTION_KEYS.includes(patch.action)) action = patch.action;
  // 帧率改了要重载舞台才生效（只重载页面，不动窗口）
  if (patch && patch.stageFps !== undefined) applyStageFps(patch.stageFps);
  const r = refreshPaths();
  plog('config saved: ' + JSON.stringify(patch || {}));
  return { resolved: r, stageError, profile: profileInfo() };
});
ipcMain.handle('cfg:pick', async (_e, kind) => {
  const { dialog } = require('electron');
  const wantFile = kind === 'pythonPath';
  const res = await dialog.showOpenDialog(panel && !panel.isDestroyed() ? panel : undefined, {
    title: wantFile ? '选择 Python 解释器' : '选择目录',
    properties: wantFile ? ['openFile'] : ['openDirectory'],
    filters: wantFile ? [{ name: 'Python', extensions: ['exe'] }] : undefined,
  });
  return res.canceled || !res.filePaths.length ? '' : res.filePaths[0];
});
ipcMain.handle('cfg:restart', () => { app.relaunch(); app.exit(0); });
ipcMain.on('size:preview', (_e, p) => { if (p) applySize(p.w, p.h, false); });
ipcMain.on('size:commit', (_e, p) => {
  if (!p) return;
  const r = applySize(p.w, p.h, true);
  if (r && panel && !panel.isDestroyed()) { try { panel.webContents.send('size:changed', r); } catch {} }
});
ipcMain.on('size:close', () => { if (panel && !panel.isDestroyed()) panel.close(); });
// Ctrl + 滚轮：每档 40px（按高度），比例保持
ipcMain.on('pet:wheel-resize', (_e, dir) => {
  if (!win || win.isDestroyed()) return;
  const [w, h] = win.getSize();
  const nh = Math.max(SIZE_MIN, Math.min(SIZE_MAX, Math.round(h + (Number(dir) > 0 ? 40 : -40))));
  applySize(Math.round(nh * (w / Math.max(1, h))), nh, true);
});

// P3：开机自启整体删除（setAutostart / shortcutFile / 启动文件夹 lnk）。
// 桌宠由 DSH 插件拉起、DSH 退出时一起收尸；不再有任何「登录即启动」的入口。

// 尺寸：滑杆按「高度」调，宽度跟着当前比例走；脚底为锚，往上长
const SIZE_MIN = 420, SIZE_MAX = 1400;
function applySize(w, h, save) {
  if (!win || win.isDestroyed()) return null;
  const W = Math.max(240, Math.min(1600, Math.round(Number(w) || 380)));
  const H = Math.max(360, Math.min(2000, Math.round(Number(h) || 680)));
  const [ox, oy] = win.getPosition();
  const [ow, oh] = win.getSize();
  plog(`applySize ${ow}x${oh} -> ${W}x${H} (save=${!!save}, dragging=${!!dragTimer})`);
  const d = screen.getDisplayNearestPoint({ x: ox + Math.round(ow / 2), y: oy + Math.round(oh / 2) }).workArea;
  let nx = Math.round(ox + ow / 2 - W / 2);
  let ny = Math.round(oy + oh - H);
  nx = Math.min(Math.max(nx, d.x - Math.round(W * 0.3)), d.x + d.width - Math.round(W * 0.7));
  ny = Math.min(Math.max(ny, d.y), d.y + d.height - 80);
  // 一次性 setBounds：位置+尺寸同一帧生效。以前是 setSize + setPosition 两步，
  // 中间会有一帧「新尺寸 + 旧位置」，视觉上就是缩放时闪一下。
  win.setBounds({ x: nx, y: ny, width: W, height: H });
  if (Math.abs(win.getSize()[0] - W) > 1) {
    // 兜底：极少数情况下不可缩放窗口会忽略 setBounds，这时才临时开 resizable。
    const wasResizable = win.isResizable();
    if (!wasResizable) win.setResizable(true);
    win.setBounds({ x: nx, y: ny, width: W, height: H });
    if (!wasResizable) win.setResizable(false);
  }
  if (save) saveCfg({ width: W, height: H });
  // 剪影缓存在 preload 里，尺寸一变就得重扫，不然点哪儿都会跟着旧比例漂
  try { win.webContents.send('pet:zones-reset'); } catch {}
  return { width: W, height: H };
}
function setSize(w, h) { return applySize(w, h, true) || { width: w, height: h }; }

// 设置面板（小程序窗）：尺寸滑杆 + 依赖路径
function createPanel() {
  if (panel && !panel.isDestroyed()) { panel.show(); panel.focus(); return panel; }
  const area = screen.getPrimaryDisplay().workArea;
  const PW = 396, PH = 760; // 高度贴着内容，不留空白（内容约 736，留 24 余量）
  panel = new BrowserWindow({
    width: PW, height: PH,
    x: area.x + Math.round((area.width - PW) / 2), y: area.y + Math.round((area.height - PH) / 2),
    frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false,
    alwaysOnTop: true, skipTaskbar: true, show: false, backgroundColor: '#00000000', roundedCorners: true,
    icon: assetPath('icon-256.png'),
    webPreferences: { preload: path.join(__dirname, 'panel-preload.js'), contextIsolation: true, sandbox: false, spellcheck: false },
  });
  panel.setAlwaysOnTop(true, 'screen-saver');
  panel.loadFile(path.join(__dirname, 'panel.html')).catch(() => {});
  panel.once('ready-to-show', () => { if (panel && !panel.isDestroyed()) panel.show(); });
  panel.on('closed', () => { panel = null; });
  return panel;
}

// —— 会话菜单（追加任务 A）——
// 每次现查桥的 /sessions，所以 DSH 里新建的对话会立刻出现在这里，不用改代码或重启。
let menuState = { items: [], current: '', workspace: null, error: '正在连接桥…' };

function bridgeOrigin() {
  const raw = String(loadCfg().bridgeUrl || '').trim();
  try { return new URL(raw).origin; } catch { return 'http://127.0.0.1:61944'; }
}

async function bridgeJson(pathname, init, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs || 1800);
  try {
    const res = await fetch(bridgeOrigin() + pathname, { ...(init || {}), signal: ac.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    return data;
  } finally { clearTimeout(timer); }
}

async function refreshMenuState() {
  try {
    const data = await bridgeJson('/sessions');
    menuState = {
      items: Array.isArray(data.items) ? data.items : [],
      current: data.current || '',
      workspace: data.workspace || null,
      error: '',
    };
  } catch (e) {
    menuState = { items: [], current: '', workspace: null, error: String(e && e.message ? e.message : e) };
  }
  return menuState;
}

function switchPetSession(it) {
  // 先把勾选就地跳过去，再发请求。
  // /select 要往返桥、桥还要 inspect + 附着工作区（几百 ms 起），等它回来才重绘的话
  // 面板上那个小圆点会停在旧会话上——主人得点第二下（第二次点击触发的那次重绘才看到真相）。
  // 所以这里乐观更新 + 立刻重绘；请求回来再按服务端的真值同步一次，失败就退回去。
  const prev = menuState.current;
  const applyCurrent = (id) => {
    menuState.current = id;
    menuState.items = menuState.items.map((x) => ({ ...x, current: x.id === id }));
  };
  applyCurrent(it.id);
  if (menuVisible()) pushMenuModel();
  bridgeJson('/select', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: it.id }),
  }, 4000)
    .then(() => {
      say('切到「' + it.title + '」啦', false, 2600);
      return refreshMenuState().then(() => { if (menuVisible()) pushMenuModel(); });
    })
    .catch((e) => {
      applyCurrent(prev);                       // 切失败：别留一个假的勾选
      if (menuVisible()) pushMenuModel();
      say('切不过去：' + String(e && e.message ? e.message : e), false, 3500);
    });
}

function sessionMenuItems() {
  if (menuState.error) return [{ label: '桥未连接：' + menuState.error, enabled: false }];
  const groupTitle = (menuState.workspace && menuState.workspace.title) || '桌宠';
  if (!menuState.items.length) {
    return [{ label: groupTitle + '：还没有会话（在 DSH 里新建一个并说句话）', enabled: false }];
  }
  const items = [
    { label: groupTitle + '（' + menuState.items.length + '）', enabled: false },
    { type: 'separator' },
    ...menuState.items.map((it) => ({
      label: it.title + (it.agentPreset === 'pet' ? '（无工具）' : '') + (it.running ? '  ●' : ''),
      type: 'radio',
      checked: !!it.current,
      click: () => switchPetSession(it),
    })),
  ];
  items.push({ type: 'separator' }, { label: '刷新列表', click: () => { refreshMenuState().then(() => { if (menuVisible()) pushMenuModel(); }); } });
  return items;
}

// 菜单开着的时候把最新状态推回面板：会话名（DSH 里重命名）、运行中标记、勾选都靠它刷新。
function pushMenuModel() {
  if (!menuWin || menuWin.isDestroyed()) return;
  menuModel = buildMenuModel();
  try { menuWin.webContents.send('menu:data', menuModel); } catch {}
}

// ---- 自绘右键菜单（多级面板同时显示，点完不收起）----
// 原生 Menu 一次只能开一层、点完必关，没法满足「主菜单 + 子菜单都留在原位」，
// 所以改成一个小窗自己画：渲染进程画面板，主进程负责建模型、执行动作、定位和关闭。
const MENU_CLOSE_LABELS = new Set(['隐藏', '显示', '设置…（尺寸 / 鲸语 / 模型 / 端口）', '重新载入', '打开鲸语工作台', '全部恢复默认']);
let menuWin = null;
let menuAnchor = null;       // 宠物窗内的右键坐标（窗口内 DIP）
let menuOpenIds = [];        // 展开路径，例如 ['6', '6.5']（模板下标 id）
let menuModel = null;
let menuHandlers = null;
let menuCloseTimer = null;
let menuActive = false;      // 菜单是不是「打开」状态（窗口本身常驻、停在屏幕外）
let menuShownAt = 0;         // 本次打开的时间（用于躲开刚打开时的焦点竞争）
let menuPending = false;     // 已经推了菜单数据、正在等 renderer 报尺寸（只认这一发）
// 固定尺寸：菜单窗一次开够大（最多 3 级面板），之后再也不改大小 —— 改大小会闪、会让面板看起来在动
const MENU_WIN_W = 6 * 2 + 248 * 3 + 2 * 2;
const MENU_WIN_H = 620;

function findMenuNode(items, id) {
  for (const it of items) {
    if (it.id === id) return it;
    if (it.children) { const r = findMenuNode(it.children, id); if (r) return r; }
  }
  return null;
}

// 模板 → 可序列化的菜单模型（click 存进 handlers，路径 id 用下标拼）
function menuSerialize(tpl, prefix, handlers) {
  const items = [];
  tpl.forEach((t, i) => {
    const id = prefix ? prefix + '.' + i : String(i);
    if (!t || t.type === 'separator') { items.push({ id, type: 'separator' }); return; }
    const label = String(t.label == null ? '' : t.label);
    const node = {
      id,
      label,
      type: t.type === 'checkbox' ? 'checkbox' : (t.type === 'radio' ? 'radio' : 'normal'),
      checked: !!t.checked,
      enabled: t.enabled !== false,
      closeAfter: MENU_CLOSE_LABELS.has(label),
    };
    if (Array.isArray(t.submenu)) node.children = menuSerialize(t.submenu, id, handlers).items;
    if (typeof t.click === 'function') handlers.set(id, t.click);
    items.push(node);
  });
  return { items };
}

function buildMenuModel() {
  const handlers = new Map();
  const { items } = menuSerialize(menuTemplate(), '', handlers);
  menuHandlers = handlers;
  return { items, open: menuOpenIds.slice() };
}

function createMenuWindow() {
  const w = new BrowserWindow({
    width: MENU_WIN_W, height: MENU_WIN_H, frame: false, transparent: true, backgroundColor: '#00000000',
    roundedCorners: false, resizable: false, movable: false, skipTaskbar: true, hasShadow: false,
    show: false, alwaysOnTop: true, focusable: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  });
  w.loadFile(path.join(__dirname, 'menu-ui.html'));
  // 窗口一直可见（停在屏幕外），移动进来时已经合成好，不会有一帧空白/闪。
  w.webContents.once('did-finish-load', () => {
    try {
      const p = parkedPos();
      w.setBounds({ x: p.x, y: p.y, width: MENU_WIN_W, height: MENU_WIN_H });
      w.showInactive();
    } catch {}
  });
  // 失焦 = 点到别处，关掉；延迟一点，好让「再点一次右键」被识别成关闭而不是关完又开。
  // 刚打开 300ms 内的失焦多半是焦点竞争（宠物窗/系统抢焦点），忽略并抢回来，避免菜单一闪就没。
  w.on('blur', () => {
    if (menuActive && Date.now() - menuShownAt < 300) { try { w.focus(); } catch {} return; }
    menuCloseTimer = setTimeout(() => { menuCloseTimer = null; hideMenu(); }, 150);
  });
  w.on('closed', () => { menuWin = null; });
  return w;
}

function placeMenu(w, h) {
  if (!menuWin || menuWin.isDestroyed()) return;
  const b = win && !win.isDestroyed() ? win.getBounds() : { x: 0, y: 0 };
  const ax = menuAnchor ? menuAnchor.x : 0;
  const ay = menuAnchor ? menuAnchor.y : 0;
  let x = b.x + ax;
  let y = b.y + ay;
  w = MENU_WIN_W; h = MENU_WIN_H;
  let wa = { x: 0, y: 0, width: 1920, height: 1080 };
  try { wa = screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) }).workArea; } catch {}
  x = Math.max(wa.x, Math.min(x, wa.x + wa.width - w));
  y = Math.max(wa.y, Math.min(y, wa.y + wa.height - h));
  menuWin.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.max(60, Math.round(w)), height: Math.max(40, Math.round(h)) });
}

// 菜单窗不走 hide()：一直可见、平时停在屏幕外，打开时只 setBounds 移动过去。
// 原因：隐藏窗口重新 show 时 Chromium 要重新合成首帧，透明窗会闪一下。
function parkedPos() {
  let wa = { x: 0, y: 0, width: 1920, height: 1080 };
  try { wa = screen.getPrimaryDisplay().workArea; } catch {}
  return { x: Math.round(wa.x + wa.width + 2000), y: Math.round(wa.y) };
}
function hideMenu() {
  menuOpenIds = [];
  menuActive = false;
  menuPending = false;
  if (menuCloseTimer) { clearTimeout(menuCloseTimer); menuCloseTimer = null; }
  if (menuWin && !menuWin.isDestroyed()) {
    // 挪回屏幕外之前先清空内容：下次移进来时不会先闪过上一次的面板
    try { menuWin.webContents.send('menu:data', { items: [], open: [] }); } catch {}
    try { const p = parkedPos(); menuWin.setBounds({ x: p.x, y: p.y, width: MENU_WIN_W, height: MENU_WIN_H }); } catch {}
  }
}
function menuVisible() { return !!(menuActive && menuWin && !menuWin.isDestroyed()); }

function showMenu(anchor, path_) {
  if (!win || win.isDestroyed()) return;
  if (menuCloseTimer) { clearTimeout(menuCloseTimer); menuCloseTimer = null; }
  if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)) {
    menuAnchor = { x: Math.round(anchor.x), y: Math.round(anchor.y) };
    menuOpenIds = [];
  }
  if (Array.isArray(path_)) menuOpenIds = path_.map(String);
  refreshMenuState().then(() => {
    if (!win || win.isDestroyed()) return;
    menuModel = buildMenuModel();
    if (!menuWin || menuWin.isDestroyed()) menuWin = createMenuWindow();
    const push = () => {
      menuPending = true;   // 只认这一发尺寸消息，避免关闭时清空内容的那次也来插一脚
      try { menuWin.webContents.send('menu:data', menuModel); } catch {}
    };
    if (menuWin.webContents.isLoading()) menuWin.webContents.once('did-finish-load', push);
    else push();
  }).catch(() => {});
}

ipcMain.on('menu:size', (e) => {
  if (!menuWin || e.sender !== menuWin.webContents) return;
  if (!menuPending) return;               // 关闭后清空内容也会报一次尺寸，这里直接忽略
  menuPending = false;
  menuActive = true;
  menuShownAt = Date.now();
  placeMenu(MENU_WIN_W, MENU_WIN_H);      // 只移动位置，不 show/hide（躲开重新合成的那一帧闪）
  if (menuWin.setAlwaysOnTop) menuWin.setAlwaysOnTop(true, 'screen-saver');
  if (!menuWin.isFocused()) menuWin.focus();
});
ipcMain.on('menu:open', (e, ids) => {
  if (!menuWin || e.sender !== menuWin.webContents) return;
  menuOpenIds = Array.isArray(ids) ? ids.map(String) : [];
});
ipcMain.on('menu:close', (e) => {
  if (menuWin && e.sender === menuWin.webContents) hideMenu();
});
ipcMain.on('menu:invoke', (e, p) => {
  if (!menuWin || e.sender !== menuWin.webContents || !p) return;
  const fn = menuHandlers && menuHandlers.get(String(p.id));
  const node = menuModel ? findMenuNode(menuModel.items, String(p.id)) : null;
  try { if (typeof fn === 'function') fn({ checked: !!p.checked }); } catch (err) { plog('menu click failed: ' + err.message); }
  if (node && node.closeAfter) { hideMenu(); return; }
  // 动作可能改了配置/勾选状态：重建模型保展开路径，刷新面板
  setTimeout(() => {
    if (!menuWin || menuWin.isDestroyed()) return;
    menuModel = buildMenuModel();
    try { menuWin.webContents.send('menu:data', menuModel); } catch {}
  }, 40);
});
ipcMain.on('pet:menu', (_e, p) => {
  const fresh = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
  // 已经开着 → 这一次右键就是「关掉」；否则在新位置打开
  if (menuVisible()) { hideMenu(); return; }
  showMenu(fresh);
});
// 兼容旧的调试口名字
function popupMenu(anchor) { showMenu(anchor); }

function menuTemplate() {
  const fitNow = loadCfg().fit === 'full' ? 'full' : 'portrait';
  const bubbleNow = loadCfg().bubblePos || 'bottom';
  const dockNow = loadCfg().dock || 'none';
  const dockClick = (mode) => { applyDock(mode).then((r) => { if (!r.ok) say(r.error || '没找到窗口', false, 4000); }).catch(() => {}); };
  return [
    { label: win && win.isVisible() ? '隐藏' : '显示', closeMenu: true, click: () => { if (!win) return createWindow(); win.isVisible() ? win.hide() : win.show(); } },
    { label: '会话', submenu: sessionMenuItems() },
    // 动作：选完再点她，桥就用这个动词（高频操作，紧跟会话）
    { label: `动作（${ACTION_LABEL[action] || '碰'}）`, submenu: ACTION_MENU.map(([k, label]) => ({ label, type: 'radio', checked: action === k, click: () => { action = k; saveCfg({ action: k }); } })) },
    { type: 'separator' },
    // 顶层只留 5 组：互动 / 外观 / 情绪 / 设置 / 更多。开关类都收进「互动」，别越铺越长。
    { label: '互动', submenu: [
      { label: '分区互动（点她按部位反应，光标变软点）', type: 'checkbox', checked: interactive, click: (item) => setInteractive(item.checked, true) },
      { label: '模型桥接（点她会叫醒 DSH 会话）', type: 'checkbox', checked: bridgeOn, click: (item) => setBridge(item.checked, true) },
      { label: '指针追踪（视线与身体跟着鼠标）', type: 'checkbox', checked: cursorTrack, click: (item) => { cursorTrack = item.checked; saveCfg({ cursorTrack }); lastCursorKey = ''; if (!cursorTrack && win && !win.isDestroyed()) { try { win.webContents.send('pet:cursor', null); } catch {} } } },
      { label: '智能穿透（只在角色身上响应）', type: 'checkbox', checked: smart, click: (item) => { smart = item.checked; saveCfg({ smart }); if (win) win.webContents.send('pet:smart', smart); } },
      { label: '自动情绪（跟随 DSH 回复）', type: 'checkbox', checked: autoMood, click: (item) => { autoMood = item.checked; saveCfg({ autoMood }); autoMood ? startWatcher() : stopWatcher(); } },
      // 自己说话：开关 / 判定间隔 / 命中概率 / 每小时上限 / 模式。saveCfg 是浅合并，改 selfTalk 必须整段写回。
      ...(() => {
        const st = normSelfTalk(loadCfg().selfTalk);
        const put = (patch) => saveCfg({ selfTalk: { ...normSelfTalk(loadCfg().selfTalk), ...patch } });
        const now = Date.now();
        selfTalkSpoken = selfTalkSpoken.filter((t) => now - t < 3600000);
        const spoken = selfTalkSpoken.length;
        const capText = (n) => (n === -1 ? '不限' : `${n} 次`);
        return [
          { type: 'separator' },
          // 开关从关→开 = 从现在重新开始：本小时计数清零、判定节奏清零，免得「刚打开却因为旧计数闭嘴」。
          { label: `自己说话（本小时 ${spoken}/${capText(st.maxPerHour)}）`, type: 'checkbox', checked: st.enabled, click: (item) => {
            if (item.checked) { selfTalkSpoken = []; selfTalkNextAt = 0; selfTalkNextFor = 0; }
            put({ enabled: item.checked });
          } },
          { label: `自己说话 · 间隔（每 ${st.intervalMin} 分钟判定一次）`, submenu: [1, 3, 5, 15, 30, 60, 120].map((m) => ({ label: `${m} 分钟`, type: 'radio', checked: st.intervalMin === m, click: () => { selfTalkNextAt = 0; put({ intervalMin: m }); } })) },
          { label: `自己说话 · 概率（每次 ${Math.round(st.chance * 100)}%）`, submenu: [10, 20, 30, 50, 70, 90, 100].map((p) => ({ label: `${p}%`, type: 'radio', checked: Math.round(st.chance * 100) === p, click: () => put({ chance: p / 100 }) })) },
          { label: `自己说话 · 每小时上限（${capText(st.maxPerHour)}）`, submenu: [
            { label: '不限（不封顶）', type: 'radio', checked: st.maxPerHour === -1, click: () => put({ maxPerHour: -1 }) },
            ...[0, 1, 2, 3, 5, 10].map((n) => ({ label: n === 0 ? '0 次（不说）' : `${n} 次`, type: 'radio', checked: st.maxPerHour === n, click: () => put({ maxPerHour: n }) })),
            { type: 'separator' },
            { label: '到上限后等滚动窗口过去', enabled: false },
            { label: '关掉再打开可立刻清零', enabled: false },
          ] },
          { label: `自己说话 · 模式（${st.style === 'model' ? '按会话人设' : '本地台词'}）`, submenu: [
            { label: '按当前选中会话的人设即兴', type: 'radio', checked: st.style === 'model', click: () => put({ style: 'model' }) },
            { label: '本地台词池（0 token）', type: 'radio', checked: st.style === 'canned', click: () => put({ style: 'canned' }) },
          ] },
        ];
      })(),
      // 看屏幕（Step 5）：模式只有 off / auto 两档；「现在看一眼」独立于模式，off 下也能手动看。
      // 和自说话一样，改动整段写回（saveCfg 是浅合并）。
      ...(() => {
        const sl = normScreenLook(loadCfg().screenLook);
        const put = (patch) => saveCfg({ screenLook: { ...normScreenLook(loadCfg().screenLook), ...patch } });
        const now = Date.now();
        screenLookHour = screenLookHour.filter((t) => now - t < 3600000);
        screenLookSpoken = screenLookSpoken.filter((t) => now - t < 86400000);
        const auto = sl.mode === 'auto';
        const capText = (n) => (n === -1 ? '不限' : `${n} 次`);
        return [
          { type: 'separator' },
          { label: `看屏幕（本小时 ${screenLookHour.length}/${capText(sl.maxPerHour)} · 今天 ${screenLookSpoken.length}/${capText(sl.maxPerDay)}）`, submenu: [
            { label: '关（不自动看；手动仍可看）', type: 'radio', checked: !auto, click: () => put({ mode: 'off' }) },
            { label: '自动（每隔一段时间判定一次）', type: 'radio', checked: auto, click: () => {
              if (!auto) { screenLookHour = []; screenLookSpoken = []; screenLookNextAt = 0; screenLookNextFor = 0; }
              put({ mode: 'auto' });
            } },
          ] },
          { label: `看屏幕 · 间隔（每 ${sl.intervalMin} 分钟判定一次）`, submenu: [1, 5, 15, 30, 60, 120].map((m) => ({ label: `${m} 分钟`, type: 'radio', checked: sl.intervalMin === m, click: () => { screenLookNextAt = 0; put({ intervalMin: m }); } })) },
          { label: `看屏幕 · 概率（每次 ${Math.round(sl.chance * 100)}%）`, submenu: [10, 20, 30, 50, 70, 100].map((p) => ({ label: `${p}%`, type: 'radio', checked: Math.round(sl.chance * 100) === p, click: () => put({ chance: p / 100 }) })) },
          { label: `看屏幕 · 每小时上限（${capText(sl.maxPerHour)}）`, submenu: [
            { label: '不限（不封顶）', type: 'radio', checked: sl.maxPerHour === -1, click: () => put({ maxPerHour: -1 }) },
            ...[0, 1, 2, 3, 5].map((n) => ({ label: n === 0 ? '0 次（不看）' : `${n} 次`, type: 'radio', checked: sl.maxPerHour === n, click: () => put({ maxPerHour: n }) })),
          ] },
          { label: `看屏幕 · 每天上限（${capText(sl.maxPerDay)}）`, submenu: [
            { label: '不限（不封顶）', type: 'radio', checked: sl.maxPerDay === -1, click: () => put({ maxPerDay: -1 }) },
            ...[0, 2, 4, 8, 12].map((n) => ({ label: n === 0 ? '0 次（不看）' : `${n} 次`, type: 'radio', checked: sl.maxPerDay === n, click: () => put({ maxPerDay: n }) })),
          ] },
          { label: '现在看一眼', click: () => {
            screenLookTick(true, 'menu')
              .then((r) => {
                if (r && r.ok) return;   // 回复走 echo，气泡由桥负责
                const why = r && r.why;
                const map = { quiet: '现在是安静时段', 'cap-hour': '这一小时看够啦', 'cap-day': '今天看够啦', busy: '我还在想上一件事', 'busy-tick': '等一下，我还没说完' };
                say(map[why] || '现在看不了屏幕…', false, 4000);
              })
              .catch(() => {});
          } },
        ];
      })(),
    ] },
    // 语音：独立一组。模式二选一；语音输出开关独立控制「回复时要不要朗读」。
    { label: `语音（${voiceMode === 'always' ? '常开' : '单次'}${speakReplies ? '' : ' · 静音'}）`, submenu: [
      { label: '单次语音（按热键说一句）', type: 'radio', checked: voiceMode === 'single', click: () => { setVoiceMode('single').catch(() => {}); } },
      { label: '常开语音（自动听，回复完继续）', type: 'radio', checked: voiceMode === 'always', click: () => { setVoiceMode('always').catch(() => {}); } },
      { type: 'separator' },
      ...(voiceMode === 'always'
        ? [{ label: '常开状态：' + (voiceListening ? '运行中' : '已暂停'), enabled: false }]
        : [{ label: voiceLast && voiceLast.text ? `现在说话（上次听到：${String(voiceLast.text).slice(0, 14)}）` : '现在说话（Ctrl+Alt+Space）', click: () => { voiceToggle('menu').catch(() => {}); } }]),
      { label: `语音输出（回复时朗读）${speakReplies ? '：开' : '：关'}`, type: 'checkbox', checked: speakReplies, click: (item) => {
        speakReplies = item.checked;
        saveCfg({ speakReplies });
        plog('voice: speakReplies -> ' + speakReplies);
      } },
      { type: 'separator' },
      { label: '语音接口：回澜自定义（IndexTTS2 · 本地 8100）', enabled: false },
      { label: `语速（${Number(loadCfg().ttsRate) || 1}×）`, submenu: [0.8, 0.9, 1, 1.1, 1.2].map((r) => ({ label: `${r}×`, type: 'radio', checked: Math.abs((Number(loadCfg().ttsRate) || 1) - r) < 0.01, click: () => saveCfg({ ttsRate: r }) })) },
    ] },
    { label: '外观', submenu: [
      { label: '全身 / 近景', submenu: [
        { label: '近景（默认）', type: 'radio', checked: fitNow !== 'full', click: () => { saveCfg({ fit: 'portrait' }); loadStage(); } },
        { label: '全身', type: 'radio', checked: fitNow === 'full', click: () => { saveCfg({ fit: 'full' }); loadStage(); } },
      ] },
      { label: '尺寸', submenu: [
        { label: '小（300 × 520）', click: () => setSize(300, 520) },
        { label: '中（380 × 680）', click: () => setSize(380, 680) },
        { label: '大（480 × 860）', click: () => setSize(480, 860) },
        { type: 'separator' },
        { label: '滑杆微调…', click: () => createPanel() },
        { label: '也可 Ctrl + 滚轮（角色身上）', enabled: false },
      ] },
      { label: '气泡位置', submenu: [['bottom','底部'],['top','顶部'],['left','左侧（竖排）'],['right','右侧（竖排）']].map(([p,label]) => ({ label, type: 'radio', checked: bubbleNow === p, click: () => { saveCfg({ bubblePos: p }); applyBubblePos(p); } })) },
      { label: '贴窗口（启动时）', submenu: [
        { label: '贴在它左边', type: 'radio', checked: dockNow === 'left', click: () => dockClick('left') },
        { label: '贴在它右边', type: 'radio', checked: dockNow === 'right', click: () => dockClick('right') },
        { label: '不贴（记住上次位置）', type: 'radio', checked: dockNow === 'none', click: () => dockClick('none') },
        { type: 'separator' },
        { label: '现在就贴一次', click: () => dockClick(dockNow === 'none' ? 'right' : dockNow) },
        { label: `目标窗口：${loadCfg().dockTitle || '（没设，改 config.json 的 dockTitle）'}`, enabled: false },
      ] },
      ...(voiceEnabled() ? [{ label: `语音音量（${Math.round(voiceVolume * 100)}%）`, submenu: [[1,'100%'],[0.7,'70%'],[0.55,'55%'],[0.4,'40%'],[0.25,'25%'],[0.1,'10%']].map(([v,label]) => ({ label, type: 'radio', checked: Math.abs(voiceVolume - v) < 0.01, click: () => setVolume(v) })) }] : []),
      { label: `拆分 / 换装（${splitList().join(' + ') || '默认'}）`, submenu: [
        ...SPLIT_MENU.map(([key, label]) => ({ label, type: 'checkbox', checked: splitList().includes(key), click: (item) => { (item.checked ? applySplit(key) : removeSplit(key)).catch(() => {}); } })),
        { type: 'separator' },
        { label: '全部恢复默认', closeMenu: true, click: () => { clearSplit().catch(() => {}); } },
        { label: '（体型类互斥，其余可叠加）', enabled: false },
      ] },
      { type: 'separator' },
      { label: '置顶显示', type: 'checkbox', checked: alwaysOnTop, click: (item) => { alwaysOnTop = item.checked; saveCfg({ onTop: alwaysOnTop }); if (win) win.setAlwaysOnTop(alwaysOnTop, 'screen-saver'); } },
    ] },
    { label: '情绪', submenu: [
      ...[['happy','开心'],['shy','害羞'],['excited','兴奋'],['thinking','思考'],['sleepy','困'],['proud','得意'],['annoyed','嫌弃'],['surprised','吃惊']].map(([e, label]) => ({ label, click: () => sendMood(e, 0.7) })),
      { type: 'separator' },
      { label: '随机来一个', click: () => { const ks = Object.keys(MOODS); sendMood(ks[Math.floor(Math.random() * ks.length)], 0.7); } },
    ] },
    { label: '设置…（尺寸 / 鲸语 / 模型 / 端口）', closeMenu: true, click: () => createPanel() },
    { type: 'separator' },
    { label: '更多', submenu: [
      { label: '重新载入', closeMenu: true, click: () => loadStage() },
      { label: '打开鲸语工作台', closeMenu: true, click: () => shell.openExternal(`http://127.0.0.1:${PORT}/`) },
      { label: '复制舞台地址（OBS 用）', click: () => clipboard.writeText(stageUrl('portrait')) },
      // P3：开机自启已删除 —— 桌宠的生死跟 DSH 插件的生死走，不再注册任何自启/计划任务。
    ] },
  ];
}
function buildMenu() { return Menu.buildFromTemplate(menuTemplate()); }

app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
app.on('window-all-closed', (e) => e.preventDefault());
app.on('before-quit', () => {
  stopDrag();
  // P3 · 进程树单一根：外壳退出时把鲸语、TTS、watcher 一起收掉，不留孤儿占端口
  killTree(serverChild);
  killTree(ttsChild);
  killTree(watcherChild);
});

app.whenReady().then(() => {
  refreshPaths();   // 先摊平配置，才知道鲸语在哪、模型在哪
  smart = loadCfg().smart !== false;
  alwaysOnTop = loadCfg().onTop !== false;
  interactive = loadCfg().interactive !== false;
  bridgeOn = loadCfg().bridge !== false;
  voiceMode = loadCfg().voiceMode === 'always' ? 'always' : 'single';
  speakReplies = loadCfg().speakReplies !== false;
  action = normAction(loadCfg().action);
  autoMood = loadCfg().autoMood !== false;
  cursorTrack = loadCfg().cursorTrack !== false;
  { const st = Number(loadCfg().spinTurns); spinTurns = Number.isFinite(st) ? Math.min(20, Math.max(2, Math.round(st))) : SPIN.turnsPerStage; }
  const vv = Number(loadCfg().voiceVolume);
  voiceVolume = Number.isFinite(vv) ? Math.max(0, Math.min(1, vv)) : 0.5;
  ensureFirstRunConfig();
  saveCfg({ autoMood, voiceVolume, action, voiceMode, speakReplies });
  startMoodServer();   // 控制端口先起：配置没填好也能用面板改
  // 语音对话：允许隐藏录音窗申请麦克风（只放行 media，其它权限仍走默认拒绝）
  try {
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media'));
    session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media');
  } catch (e) { plog('voice: permission handler failed ' + e.message); }
  if (R.ok) {
    createWindow();
    createVoiceWindow();   // 隐藏录音窗，别等第一次按热键才建
    watchStageReady();     // P2 · 修 S1：舞台 12 秒起不来就把面板顶上来，不许空白窗
    ensureTtsWorker().catch(() => {});   // P3：TTS 由外壳派生（不阻塞启动）
    watchParent();                        // P3：父进程死了就自杀，避免孤儿占 61942–61945
  } else {
    // 第一次跑 / 配置不完整：直接开设置面板，让人填鲸语和模型目录
    plog('config incomplete: ' + R.problems.join(' | '));
    reportStageError('配置还不完整：' + R.problems.join('；'));
    createPanel();
  }
  refreshMenuState();
  // 每 8 秒同步一次会话列表；菜单开着就顺手重绘，这样 DSH 里重命名后名字会自己跟上。
  setInterval(() => { refreshMenuState().then(() => { if (menuVisible()) pushMenuModel(); }); }, 8000);
  // 隐藏后的救命快捷键：Ctrl+Alt+P 显示/隐藏（没有托盘图标，这是唯一的叫回来入口）
  try {
    const okHotkey = globalShortcut.register('CommandOrControl+Alt+P', () => {
      if (!win || win.isDestroyed()) { createWindow(); return; }
      win.isVisible() ? win.hide() : win.show();
    });
    plog('hotkey Ctrl+Alt+P registered: ' + okHotkey);
  } catch (e) { plog('hotkey register failed: ' + e.message); }
  // 语音热键只服务「单次语音」；常开模式不需要按
  try {
    const okVoiceHotkey = globalShortcut.register('CommandOrControl+Alt+Space', () => {
      if (voiceMode === 'always') { plog('voice: hotkey ignored (always-on)'); return; }
      voiceToggle('hotkey').catch(() => {});
    });
    plog('hotkey Ctrl+Alt+Space registered: ' + okVoiceHotkey);
  } catch (e) { plog('voice hotkey register failed: ' + e.message); }
  app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch {} });
  if (R.ok) {
    startSway();
    startCursorTrack();
    if (autoMood && !externalMoodActive()) startWatcher();
    setTimeout(() => { if (voiceEnabled()) warmVoices().catch(() => {}); }, 9000);   // 舞台起来后再预合成台词
    setInterval(idleTick, 45000);
    // 右键菜单窗预热：常驻 + 停屏外，第一次打开也不会有「新建窗口再合成」的闪
    setTimeout(() => { if (!menuWin || menuWin.isDestroyed()) menuWin = createMenuWindow(); }, 2500);
    // 自己说话：每 60 秒醒一次，真正的「多久判定一次」由 selfTalk.intervalMin 决定
    setInterval(() => { selfTalkTick(false).catch(() => {}); }, 60000);
    // 看屏幕：同样每 60 秒醒一次；auto 模式下由 intervalMin / chance / 上限 / 安静时段决定这次看不看
    setInterval(() => { screenLookTick(false, 'auto').catch(() => {}); }, 60000);
    // 常开语音：外壳起来后自动开麦（录音窗就绪后再启动）
    if (voiceMode === 'always') setTimeout(() => { startAlwaysVoice().catch(() => {}); }, 6000);
  }
});
