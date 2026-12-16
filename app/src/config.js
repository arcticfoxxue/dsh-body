'use strict';
// 配置层：所有路径都不写死在代码里，全部来自 data/config.json。
// 这个文件是所有"别人装得上"的前提：壳子只负责窗口、穿透、面板和玩法，
// 鲸语、模型、TTS 全是外部依赖，缺了就要能跑（或者能明确告诉人缺什么）。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const APP_ROOT = path.join(__dirname, '..');
const PROFILE = process.env.DSH_PROFILE || 'desktop';
const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const LEGACY_DATA = path.join(APP_ROOT, 'data');
// 首启下载的 Electron 单独放一个稳定位置：数据目录可能被换掉，Electron 不该跟着丢
const ELECTRON_DIR = path.join(LOCAL, 'whale-pet', 'electron');

// P4-0：运行期数据必须外置（装成插件后 APP_ROOT 在 node_modules 里，插件一升级全丢）。
//   顺序：WHALE_PET_DATA → ~/.dsh/pets/<profile> → %LOCALAPPDATA%/whale-pet/<profile> → APP_ROOT/data
// 为什么要探测可写：2026-11-14 实测，本机 DSH 用受限环境起的子进程写 ~/.dsh/pets 会 0x5，
// 外壳因此连日志都写不出来、20 秒内起不来。路径存在但写不了时必须自动退到可写目录，而不是崩。
function canWrite(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    return true;
  } catch { return false; }
}
function candidateDataDirs() {
  const out = [];
  const env = (process.env.WHALE_PET_DATA || '').trim();
  if (env) out.push(['WHALE_PET_DATA', env]);
  out.push(['~/.dsh/pets', path.join(HOME, '.dsh', 'pets', PROFILE)]);
  out.push(['%LOCALAPPDATA%/whale-pet', path.join(LOCAL, 'whale-pet', PROFILE)]);
  out.push(['app/data', LEGACY_DATA]);
  return out;
}
const _picked = (() => {
  const list = candidateDataDirs();
  for (const [source, dir] of list) if (canWrite(dir)) return { source, dir };
  return { source: list[list.length - 1][0] + '(不可写)', dir: list[list.length - 1][1] };
})();
const DATA_DIR = _picked.dir;
const DATA_SOURCE = _picked.source;
const CFG_FILE = path.join(DATA_DIR, 'config.json');

// 老位置里的 config.json：第一次换目录时搬过来（只搬一次，不覆盖新配置）
function migrateLegacyData() {
  try {
    if (fs.existsSync(CFG_FILE)) return;
    const dirs = candidateDataDirs().map(([, d]) => d);
    for (const dir of dirs) {
      if (path.resolve(dir) === path.resolve(DATA_DIR)) continue;
      const old = path.join(dir, 'config.json');
      if (!fs.existsSync(old)) continue;
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.copyFileSync(old, CFG_FILE);
      const oldVoice = path.join(dir, 'voice');
      if (fs.existsSync(oldVoice)) { try { fs.cpSync(oldVoice, path.join(DATA_DIR, 'voice'), { recursive: true }); } catch {} }
      return;
    }
  } catch {}
}
migrateLegacyData();

const DEFAULTS = {
  // —— 必需：鲸语仓库（含 server.py / launch.py 的那个目录）——
  jingyuRepo: '',
  // —— 必需：模型目录（含 *.model3.json、moc3、贴图、physics）——
  modelDir: '',
  // —— 可选：Python 解释器；留空自动探测 python / py -3 ——
  pythonPath: '',
  // —— 端口 ——
  stagePort: 61942,
  moodPort: 61943,
  // —— 可选集成：默认全关 ——
  dshWatch: false,          // DSH 会话联动（需要 DSH 的会话目录）
  dshSessionsDir: '',
  moodJson: '',             // 可选：外部心情文件（DSH 的 mood.json），没有就跳过
  voicePrepare: '',         // 外部 TTS 桥脚本，给了才有语音
  voiceWavDir: '',          // TTS 输出目录
  notifyVoice: '',          // 一次性播报脚本（可留空）
  bridgeUrl: '',            // 反向桥：把「主人点了哪里」POST 给它（DSH 侧的 dsh-pet-bridge）
  // —— 运行状态（程序自己写回）——
  x: null, y: null, width: 531, height: 950,
  fit: 'portrait',
  smart: true,
  onTop: true,
  cursorTrack: true,
  autoMood: true,
  bridge: true,             // 模型桥接：点触要不要 POST 给 DSH 会话（关掉只留本地反应）
  interactive: true,        // 分区互动总开关
  action: 'touch',          // 点她时用的动作 key（碰 / 摸 / 捏 …，措辞在桥的 ACTION_VERB 里）
  splits: [],               // 常驻外观（拆分/换装），可叠加：['脱鞋','裙子切换']；空数组 = 默认
  split: '',                // 旧字段（单个名字），只用来迁移，读的时候会并进 splits
  randomActionChance: 0.7,  // 她回话没指定表情或拆分时，随机来个手势的概率（0 = 不随机）
  spinTurns: 6,             // 绕她转几圈才算一节（2~20）：晕 → 嫌弃 → 生气
  stageFps: 60,             // 舞台帧率上限（0 = 不限）：高刷屏满帧会白烧 CPU
  dock: 'none',             // 启动时贴到某个窗口旁：none | left | right（默认关，谁想用谁自己开）
  dockTitle: '',            // 目标窗口标题里的一段（留空 = 不贴）。各人用自己的窗口名，别写死在代码里
  dockGap: 8,               // 和目标窗口留多少像素
  voiceVolume: 0.5,
  // —— 语音对话：voiceMode = single（按热键说一句）/ always（常开，回复完自动继续听）——
  voiceChat: true,
  voiceMode: 'single',
  speakReplies: true,       // 关闭 = 她只出气泡，不朗读
  ttsMode: 'script',        // 只走回澜自定义语音：61945 worker → IndexTTS2-8100（没有系统语音兜底）
  ttsVoice: 'huilan-indexTTS2-8100',
  ttsRate: 1,
  voiceInputDevice: '',     // 空 = 系统默认输入设备；可填 /voice/devices 里的 id
  voiceInputRaw: false,     // true = 关掉回声消除/降噪/自动增益（某些机器上会把声音抹成 0）
  bubblePos: 'bottom',
  // —— 自己说话（Step 4）：静置时按配置概率冒一句；默认关 ——
  // intervalMin 是「多久判定一次」，chance 是「每次判定的命中概率」，两者相乘才是实际节奏。
  // style: 'model' = 投给当前选中的桌宠会话，按那个会话的人设即兴（约 200–500 token/次）；
  //        'canned' = 本地台词池，0 token。default 是 model（主人 2026-11-07 拍板）。
  selfTalk: {
    enabled: false,
    intervalMin: 30,          // 1–240
    maxPerHour: 3,            // 1–20，-1 = 不限，0 = 闭嘴
    quietHours: [23, 8],      // 跨零点：23:00–07:59 不说
    chance: 0.6,              // 0–1
    style: 'model',
  },
  // —— 看屏幕（Step 5）：默认关，她完全不知道屏幕长什么样 ——
  // mode: 'off' = 不自动看（右键「现在看一眼」仍可手动看）；
  //       'auto' = 每 intervalMin 分钟判定一次，每次按 chance 命中。
  // 看完由模型按画面自由说一句，回复走桥的 echo 回气泡（外壳不要再 say，否则双气泡）。
  // intervalMin 是「多久判定一次」，和 selfTalk 同构，不是硬最小间隔。
  screenLook: {
    mode: 'off',
    intervalMin: 60,          // 1–480
    chance: 0.3,              // 0–1
    maxPerHour: 1,            // 0–20，-1 = 不限，0 = 不看
    maxPerDay: 8,             // 0–50 硬顶，-1 = 不限，0 = 不看
    quietHours: [23, 8],      // 跨零点：23:00–07:59 不看
    maxEdge: 1280,            // 截图长边上限，越小越省 token
  },
};

function load() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8').replace(/^\uFEFF/, '')); } catch {}
  return { ...DEFAULTS, ...raw };
}

function save(patch) {
  const next = { ...load(), ...patch };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CFG_FILE, JSON.stringify(next, null, 2) + '\n');
  return next;
}

const exists = (p) => { try { return !!p && fs.existsSync(p); } catch { return false; } };

// Python 探测（P2 · 修 S3）：依次试
//   1) 配置里手填的 pythonPath
//   2) 环境变量 WHALE_PET_PYTHON（向导/桥可以传）
//   3) DSH 自带 runtime（~/.dsh/dsh-runtimes/*/dependencies/python/python.exe）
//   4) 插件自带（首次运行下载的 PSF embeddable，<data>/python/python.exe）
//   5) PATH 里的 python
//   6) Windows 的 py -3
// 全都没有也不报错，交给调用方提示「去装 Python」或跑 tools/install-python.mjs。
function findPython(explicit) {
  const hand = String(explicit || '').trim();
  if (hand && exists(hand)) return { cmd: hand, args: [], source: 'pythonPath' };
  const envPy = String(process.env.WHALE_PET_PYTHON || '').trim();
  if (envPy && exists(envPy)) return { cmd: envPy, args: [], source: 'WHALE_PET_PYTHON' };
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const runtimes = home ? path.join(home, '.dsh', 'dsh-runtimes') : '';
  try {
    for (const d of fs.readdirSync(runtimes)) {
      const p = path.join(runtimes, d, 'dependencies', 'python', 'python.exe');
      if (exists(p)) return { cmd: p, args: [], source: 'dsh-runtime' };
    }
  } catch {}
  const bundled = path.join(DATA_DIR, 'python', 'python.exe');
  if (exists(bundled)) return { cmd: bundled, args: [], source: 'plugin-python' };
  // PATH 里的 python / py：这里不各自执行 --version，交给 spawn 的 error 事件报
  return { cmd: hand || 'python', args: [], source: hand ? 'pythonPath(未找到，按名字找)' : 'PATH' };
}
function findPyLauncher() {
  return { cmd: 'py', args: ['-3'], source: 'py-launcher' };
}

// 把配置摊平成运行时用的路径对象，同时收集"缺什么"
function resolve(cfg = load()) {
  const repo = (cfg.jingyuRepo || '').trim();
  const model = ((cfg.modelDir || '').trim()) || (repo ? path.join(repo, 'model', 'DeepSeek') : '');
  const py = findPython(cfg.pythonPath);
  const sessions = (cfg.dshSessionsDir || '').trim();

  const problems = [];
  if (!repo) problems.push('还没填鲸语目录（含 server.py 的文件夹）');
  else if (!exists(path.join(repo, 'server.py'))) problems.push(`鲸语目录里找不到 server.py：${repo}`);
  if (!model) problems.push('还没填模型目录');
  else if (!exists(model)) problems.push(`模型目录不存在：${model}`);
  else {
    let hasModel3 = false;
    try { hasModel3 = fs.readdirSync(model).some((f) => f.toLowerCase().endsWith('.model3.json')); } catch {}
    if (!hasModel3) problems.push(`模型目录里没有 *.model3.json：${model}`);
  }
  if (cfg.dshWatch && !sessions) problems.push('开了 DSH 联动但没填会话目录');

  return {
    appRoot: APP_ROOT,
    dataDir: DATA_DIR,
    dataSource: DATA_SOURCE,
    electronDir: ELECTRON_DIR,
    cfgFile: CFG_FILE,
    repo, model, python: py.cmd, pythonArgs: py.args, pythonSource: py.source,
    sessions,
    stagePort: Number(cfg.stagePort) || 61942,
    moodPort: Number(cfg.moodPort) || 61943,
    voiceReady: !!(cfg.voicePrepare && cfg.voiceWavDir),
    problems,
    ok: problems.length === 0,
  };
}

module.exports = { APP_ROOT, DATA_DIR, DATA_SOURCE, ELECTRON_DIR, LEGACY_DATA, CFG_FILE, DEFAULTS, load, save, resolve, findPython, findPyLauncher, exists };
