// dsh-pet-bridge — 反向桥：桌面桌宠的「点触事件」→ DSH 会话里的一条用户消息。
//
// 桌宠外壳（whale-pet-shell）在 data/config.json 里配 bridgeUrl = http://127.0.0.1:61944/event，
// 每次主人点她（分区：头发/脑袋/脖子/胸口/腰/裙摆/腿/脚）都会 POST 一条事件过来。
//
// ── 两种模式（config.mode）─────────────────────────────────────────────
// pet（默认） **专用桌宠会话**。第一次点触时建一个固定会话（标题「桌宠互动」），
//             之后所有点触都投给它。主会话完全不参与——主人正在写代码时，
//             上下文里不会凭空多出一条「主人刚刚碰了你的胸口」。
// main        旧行为。投给当前最近活跃的会话（或 /bind 指定的会话），
//             followup 会排在主人当前这一轮之后，等于插进等候区。
//
// 投递通道（DSH 0.2.1-rc.2）：sessionController.prompt({ requestId, sessionId, mode:'queue', content })
//   → sessions.get(sid) → sessions.flush(session)。
// 0.2.1 的 Agent 只有 { id }，没有 followup / whenIdle / status / session，所以「等这一轮跑完」改成
// 「轮询新出现的 assistant 消息 + sessionController.list 的 running」。
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// 自带一件式日志：宿主那边的 console 很少能看到，出问题得能自己留痕
// 默认写 $DSH_HOME/logs/pet-bridge.log；也可以给 WHALE_PET_BRIDGE_LOG 一个绝对路径，留空则不写。
// 注意：Desktop 的宿主进程实测没有 DSH_HOME 环境变量，所以这里兜底到 ~/.dsh（和 DSH 自己的家目录一致）。
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
const LOG = process.env.WHALE_PET_BRIDGE_LOG !== undefined
  ? process.env.WHALE_PET_BRIDGE_LOG
  : join(DSH_HOME, 'logs', 'pet-bridge.log');
function log(msg) {
  if (!LOG) return;
  try {
    mkdirSync(join(LOG, '..'), { recursive: true });
    appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`);
  } catch {}
}
log('module imported');

export const name = 'pet-bridge';
export const inject = ['sessions', 'sessionController'];

const DEFAULTS = {
  port: 61944,
  mode: 'pet',                 // 'pet' = 专用桌宠会话；'main' = 投主会话（旧行为）
  sessionId: '',               // mode=main 时钉死一个会话；留空就自动跟最近活跃的
  petSessionId: '',            // mode=pet 的固定会话 id；留空自动生成，落盘复用
  petSessionTitle: '桌宠互动',
  agentPreset: '',             // 新建桌宠会话用的预设；本机 profile 没有 bigfish，留空走默认预设
  // 「桌宠」专用工作区：DSH 的「未分组」是给不属于任何工作区的会话兜底的，不能建会话也不能改名。
  // 这里给桌宠会话的 cwd 建一个真工作区（标题只在新建立时生效，之后用户改名不会被覆盖）。
  petWorkspacePath: join(DSH_HOME, 'profiles', 'desktop'),
  petWorkspaceTitle: '桌宠',
  fallbackToMain: false,       // 桌宠会话建不起来时，要不要退回投主会话
  echoToPet: true,             // 会话里说完的话回送到桌宠气泡（不然只能在聊天窗里干看着）
  echoAnyReply: true,          // 主人自己在那会话里打字，回复也冒泡（false = 只对点触引起的回合冒泡）
  petSayUrl: 'http://127.0.0.1:61943/say',
  echoMaxChars: 180,           // 气泡装不下长篇，超了截断
  echoDelayMs: 900,            // 一轮里可能有好几条 assistant 消息，等最后一条再出气泡
  echoSettleMs: 15000,         // 出过一条气泡后，再等这么久没有新回复就收工（期间来的新回合仍会进同一轮循环）
  echoVoice: false,            // true = 气泡同时走 TTS（3~10 秒，会跟点触本地的语音撞车）
  echoVoiceMaxChars: 40,       // 只有这么短的回复才念出声：长句合成慢、还会念到一半就断
  minIntervalMs: 1200,         // 同一部位在这个间隔内只投一次
  globalMinIntervalMs: 2000,   // 任意两次投递的最小间隔。外壳那边已经按「气泡显示期间不收点击」把节奏卡住了，
                               // 这里只留一个防抖底，避免点得太快时在她「还没开始跑」的空档排队
  skipWhileBusy: true,         // 她还在回上一句时不排队：否则连点的每一下都会排一轮，停手后还在冒泡
  maxPerMinute: 12,            // 每分钟最多投递几条，防止连点刷屏
  quiet: false,
  // —— 生命周期（P3）：桌宠跟着插件走，没有开机自启 ——
  autoShell: true,            // 插件启用就异步拉起外壳；禁用/退出时收尸
  shellPort: 61943,           // 外壳控制口：端口在就说明已经起来了，不重复拉
  shellVersion: '',           // 非空时：外壳 /status.version 不一致就换新外壳（插件升级）
  shellDir: '',               // 外壳目录；留空按包内 shell/ 或开发期目录找
  electronPath: '',           // electron.exe；留空找首启下载位置 / node_modules/electron
  shellDataDir: '',           // 传 WHALE_PET_DATA；留空 = 外壳自己挑可写目录（~/.dsh/pets 写不了就退 LOCALAPPDATA）
};

const ZONE_LABEL = {
  head: '脑袋', face: '脸', mouth: '嘴', hair: '头发', ear: '耳朵', neck: '脖子',
  shoulder_l: '左肩', shoulder_r: '右肩', chest: '胸口',
  breast_l: '左边胸口', breast_r: '右边胸口', nipple_l: '左边乳尖', nipple_r: '右边乳尖',
  waist: '腰', belly: '小腹', crotch: '小穴', thigh_up: '臀部', skirt: '裙摆',
  thigh_in: '大腿内侧', thigh_out: '大腿外侧',
  knee: '膝盖', calf: '小腿', ankle: '脚踝', foot: '脚',
  hand: '手', arm: '手臂', tail: '尾巴', body: '身子',
};

// 动作措辞的唯一真源：外壳只传 key（碰/摸/捏…），中文句子在这里拼。
// 新增动作只要在这里加一行，外壳那边加一行菜单即可；没有 action 的老请求回落成「碰了」。
const ACTION_VERB = {
  touch: '碰了', pet: '摸了摸', pinch: '捏了捏', scratch: '挠了挠', poke: '扣了一下',
  pat: '拍了拍', nip: '掐了一下', kiss: '亲了亲', lick: '舔了舔', suck: '吸了一下', rub: '揉了揉',
};

function pickSession(items) {
  for (const it of items || []) {
    if (!it) continue;
    if (it.subagent || it.parentSessionId || it.origin === 'subagent' || it.delegationDepth > 0) continue;
    const id = it.id || it.sessionId || (it.meta && it.meta.id);
    if (id) return id;
  }
  return null;
}

// ── 生命周期（P3）：桌宠的生死 = 这个插件的生死 ──────────────────────────
// 插件启用 → apply() 被调到 → 异步拉起外壳（不阻塞 DSH 启动）；插件禁用/DSH 退出 → disposer 收尸。
// 没有任何自启：不写启动文件夹、不建计划任务。
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { existsSync } from 'node:fs';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const fileExists = (p) => existsSync(p);

function resolveShellDir(cfg) {
  const explicit = String(cfg.shellDir || '').trim();
  if (explicit && fileExists(join(explicit, 'src', 'main.js'))) return explicit;
  const envDir = String(process.env.WHALE_PET_SHELL_DIR || '').trim();
  if (envDir && fileExists(join(envDir, 'src', 'main.js'))) return envDir;
  // 从桥的 lib/ 往上找：既能命中开发布局（whale-pet-shell/bridge/dsh-pet-bridge/lib），
  // 也能命中打包布局（<plugin>/lib + <plugin>/shell）
  let d = LIB_DIR;
  for (let i = 0; i < 5; i++) {
    const cand = join(d, 'shell');
    if (fileExists(join(cand, 'src', 'main.js'))) return cand;
    if (fileExists(join(d, 'src', 'main.js')) && fileExists(join(d, 'package.json'))) return d;
    d = join(d, '..');
  }
  return join(LIB_DIR, '..');   // 兜底：外壳目录 = 桥包根（开发期布局）
}

function findElectron(cfg) {
  const explicit = String(cfg.electronPath || '').trim();
  const shellDir = resolveShellDir(cfg);
  const dataDirs = [
    String(cfg.shellDataDir || '').trim(),
    String(process.env.WHALE_PET_DATA || '').trim(),
  ].filter(Boolean);
  const local = process.env.LOCALAPPDATA || join(DSH_HOME, '..', 'AppData', 'Local');
  const candidates = [
    explicit,
    String(process.env.WHALE_PET_ELECTRON || '').trim(),
    // 首启下载的稳定位置（tools/install-electron.mjs 的默认目标）
    join(local, 'whale-pet', 'electron', 'electron.exe'),
    ...dataDirs.map((d) => join(d, 'electron', 'electron.exe')),
    join(shellDir, 'data', 'electron', 'electron.exe'),
    join(shellDir, 'node_modules', 'electron', 'dist', 'electron.exe'),
    join(LIB_DIR, '..', 'node_modules', 'electron', 'dist', 'electron.exe'),
  ].filter(Boolean);
  for (const c of candidates) if (fileExists(c)) return c;
  return '';
}

async function httpOk(url, timeoutMs = 1500) {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    const r = await fetch(url, { signal: ac.signal });
    const j = await r.json().catch(() => null);
    clearTimeout(t);
    return r.ok ? (j || {}) : null;
  } catch { return null; }
}

// 起外壳：幂等（端口在就跳过）、版本不对就换新、失败只记状态不抛
function startDesktop(ctx, cfg) {
  const st = { status: 'idle', pid: 0, error: '', version: '', at: 0 };
  let child = null;
  let watchdog = null;

  function killTree(pid) {
    if (!pid) return;
    try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }); } catch {}
  }
  function stop() {
    if (watchdog) { clearInterval(watchdog); watchdog = null; }
    if (child && child.pid) killTree(child.pid);
    else if (st.pid) killTree(st.pid);
    child = null;
    st.status = 'stopped';
    st.pid = 0;
  }
  async function up() {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 1500);
    try {
      const r = await fetch(`http://127.0.0.1:${cfg.shellPort}/status`, { signal: ac.signal });
      const j = await r.json().catch(() => null);
      return r.ok ? (j || {}) : null;
    } catch { return null; } finally { clearTimeout(t); }
  }
  async function start() {
    if (cfg.autoShell === false) { st.status = 'disabled'; log('lifecycle: autoShell=false，不拉起外壳'); return st; }
    st.status = 'starting';
    try {
      const cur = await up();
      if (cur) {
        // 上次 DSH 的残留：外壳还在、但它的 --parent-pid 指向的是**别的**进程（旧 DSH）。
        // 这种外壳会在 5 秒内因父进程消失而自杀；直接复用会得到「刚起来又没了」，所以先收掉再拉新的。
        const curParent = Number(cur.parentPid) || 0;
        if (curParent && curParent !== process.pid) {
          log(`lifecycle: stale shell (parent=${curParent} != ${process.pid}) -> kill & respawn`);
          killTree(Number(cur.pid) || 0);
          await new Promise((r) => setTimeout(r, 1200));
        } else if (!cfg.shellVersion || !cur.version || cur.version === cfg.shellVersion) {
          st.status = 'running'; st.pid = Number(cur.pid) || 0; st.version = cur.version || '';
          log(`lifecycle: shell already running (pid=${st.pid}, version=${st.version})`);
          return st;
        } else {
          log(`lifecycle: shell version ${cur.version} != ${cfg.shellVersion} -> restart`);
          killTree(Number(cur.pid) || 0);
          await new Promise((r) => setTimeout(r, 1200));
        }
      }
      const shellDir = resolveShellDir(cfg);
      const exe = findElectron(cfg);
      if (!exe) {
        st.status = 'no-electron';
        st.error = '找不到 Electron：首次使用要下载一次（向导的第 7 步），或配置 electronPath';
        log('lifecycle: ' + st.error);
        return st;
      }
      const env = { ...process.env, WHALE_PET_PARENT_PID: String(process.pid) };
      if (cfg.shellDataDir) env.WHALE_PET_DATA = cfg.shellDataDir;
      delete env.ELECTRON_RUN_AS_NODE;   // 必须以 GUI 形态起，不能继承成 node 模式
      // 把 Electron 的 stderr 收进内存（最后 4KB）：起不来的时候，原因就在这几行里，
      // 不然只剩一句「20 秒内没起来」，排障全靠猜。
      let errTail = '';
      child = spawn(exe, ['--no-sandbox', `--parent-pid=${process.pid}`, shellDir], {
        detached: false, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env,
      });
      try {
        child.stderr?.on('data', (d) => { errTail = (errTail + String(d)).slice(-4096); });
      } catch {}
      child.on('error', (e) => { st.status = 'failed'; st.error = String(e.message || e); log('lifecycle: spawn error ' + st.error); });
      child.on('exit', (code) => { if (child) log(`lifecycle: shell exited code=${code}`); child = null; if (st.status === 'running') st.status = 'down'; });
      st.pid = child.pid || 0;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const s = await up();
        if (s) { st.status = 'running'; st.version = s.version || ''; st.pid = Number(s.pid) || st.pid; log(`lifecycle: shell up pid=${st.pid}`); break; }
      }
      if (st.status !== 'running') {
        st.status = 'failed';
        const tail = errTail.split('\n').map((x) => x.trim()).filter(Boolean).slice(-3).join(' | ');
        st.error = st.error || ('外壳 20 秒内没起来' + (tail ? '：' + tail.slice(0, 500) : '（没有 stderr，看 <data>/pet.log）'));
        log('lifecycle: ' + st.error);
      }
    } catch (e) {
      st.status = 'failed'; st.error = String(e.message || e); log('lifecycle: start threw ' + st.error);
    }
    st.at = Date.now();
    return st;
  }
  return { start, stop, state: st };
}

// ── 同进程单例守卫（HMR 启用/禁用会复用同一个模块实例）────────────────
const GLOBAL_ACTIVE = { server: null, desktop: null };
function teardownActive() {
  if (GLOBAL_ACTIVE.server) {
    try { GLOBAL_ACTIVE.server.close(); GLOBAL_ACTIVE.server.closeAllConnections?.(); } catch {}
    log('previous bridge instance -> server closed');
    GLOBAL_ACTIVE.server = null;
  }
  if (GLOBAL_ACTIVE.desktop) {
    try { GLOBAL_ACTIVE.desktop.stop(); } catch {}
    log('previous desktop controller -> stopped');
    GLOBAL_ACTIVE.desktop = null;
  }
}

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...config };
  log(`apply called (port=${cfg.port}, mode=${cfg.mode}, hasSessionController=${!!ctx.sessionController}, hasSessions=${!!ctx.sessions})`);
  // 先把「上一个实例」收干净（禁用→启用的 HMR 路径），再建新的桌面/服务器。
  // 顺序很关键：必须先停旧的，否则新实例会认领旧外壳，紧接着又被旧的 disposer 杀掉。
  teardownActive();
  // —— P3：桌宠随插件启停；异步拉起，绝不卡 DSH 启动 ——
  const desktop = startDesktop(ctx, cfg);
  const stopDesktop = () => { try { desktop.stop(); } catch {} };
  try {
    if (typeof ctx.effect === 'function') ctx.effect(() => () => stopDesktop());
    else ctx.on('dispose', stopDesktop);
  } catch { try { ctx.on('dispose', stopDesktop); } catch {} }
  // 进程级兜底：dispose 没跑到（DSH 被强杀/崩溃）也要把外壳树收掉
  try { process.once('exit', () => { try { spawnSync('taskkill', ['/PID', String(desktop.state.pid || 0), '/T', '/F'], { windowsHide: true, timeout: 3000 }); } catch {} }); } catch {}
  setTimeout(() => { desktop.start().catch(() => {}); }, 0);
  const statePath = cfg.statePath || join(DSH_HOME, 'pet-bridge.json');
  let bound = cfg.sessionId || '';
  let petSid = cfg.petSessionId || '';
  let petReady = false;        // 本进程里已经确认这个会话能投（create 幂等，但别每次点都问一遍）
  let petCreating = null;
  let lastAt = 0;
  let lastZone = '';
  let zoneCount = 0;
  let windowStart = Date.now();
  let windowCount = 0;
  const recent = [];

  if (statePath) {
    try {
      const st = JSON.parse(readFileSync(statePath, 'utf8'));
      if (!bound && st.sessionId) bound = st.sessionId;
      if (!petSid && st.petSessionId) petSid = st.petSessionId;
    } catch {}
  }
  function persist() {
    if (!statePath) return;
    try { writeFileSync(statePath, JSON.stringify({ sessionId: bound, petSessionId: petSid, at: new Date().toISOString() }, null, 1)); } catch {}
  }

  // ---- 主会话（mode=main 才用）----
  async function currentSession() {
    let listed = null;
    try {
      const res = await ctx.sessionController.list({});
      listed = pickSession(res && res.items);
    } catch (e) {
      ctx.logger?.warn?.('pet-bridge: list failed: ' + e.message);
    }
    if (listed && listed !== bound) { bound = listed; persist(); }
    return bound;
  }

  // ---- 专用桌宠会话（mode=pet）----
  // create() 的语义是「建一个或幂等收养一个」：同一个 id 重复调用就是找回原会话，
  // 所以这里可以放心地在每次启动后第一次点触时再建，不用记「建过没有」。
  //
  // 但归档过的会话也被「收养」得回来：create() 不报错，followup 也照样 accept，
  // 而那个会话根本不会再跑一轮 → 桌宠一声不响。所以用之前必须先确认它没被归档。
  function archivedIds() {
    try {
      const ids = ctx.workspaceRegistry && ctx.workspaceRegistry.archivedSessionIds;
      if (Array.isArray(ids)) return ids;
    } catch {}
    try {
      const p = join(DSH_HOME, 'storages', 'workspace.json');
      if (!p) return null;
      const st = JSON.parse(readFileSync(p, 'utf8'));
      const ids = st && st.global && st.global.archivedSessionIds;
      return Array.isArray(ids) ? ids : null;
    } catch { return null; }
  }
  function isArchived(sid) {
    if (!sid) return false;
    const ids = archivedIds();
    return Array.isArray(ids) && ids.includes(sid);
  }

  async function ensurePetSession(forceNew = false, retried = false) {
    if (petSid && isArchived(petSid)) {
      log('pet session is archived, minting a new one: ' + petSid);
      petSid = ''; petReady = false; persist();
    }
    if (petSid && petReady && !forceNew) return petSid;
    if (!petCreating) {
      petCreating = (async () => {
        if (typeof ctx.sessionController.create !== 'function') throw new Error('sessionController.create 不可用');
        const wanted = forceNew || !petSid ? randomUUID() : petSid;
        let sid = wanted;
        let existed = false;
        let preset = cfg.agentPreset || '-';
        // 重启后 petSid 是个冷会话：先 inspect 一下还在不在。
        // 0.2.1 的 create() 只复用「空白且未归档」的会话，已经有对话的会话会被判为不可复用，
        // 于是直接 create 的话每次重启都会换一个新 id，桌宠会话会越散越多。
        try {
          await ctx.sessionController.inspect(wanted, AbortSignal.timeout(8000));
          existed = true;
        } catch {}
        if (!existed) {
          const created = await ctx.sessionController.create({
            sessionId: wanted,
            ...(cfg.agentPreset ? { agentPreset: cfg.agentPreset } : {}),
            ...(cfg.petWorkspacePath ? { cwd: cfg.petWorkspacePath } : {}),
          });
          sid = (created && created.sessionId) || wanted;
          preset = (created && created.agentPreset) || preset;
        }
        if (isArchived(sid)) throw new Error('adopted session is archived: ' + sid);
        const reused = existed;
        petSid = sid; petReady = true; persist();
        log(`pet session ready: ${sid} preset=${preset} reused=${reused}`);
        try { await attachPetSessionToWorkspace(sid); } catch (e) { log('attach after create failed: ' + e.message); }
        // 会话列表里能一眼认出来；改名失败不影响投递（复用的会话标题早就改好了，不用再改一次）
        if (!reused) {
          try { await ctx.sessionController.rename({ sessionId: sid, title: cfg.petSessionTitle }); } catch (e) { log('rename failed: ' + e.message); }
        }
        return sid;
      })().finally(() => { petCreating = null; });
    }
    try {
      return await petCreating;
    } catch (e) {
      // 旧 id 收养不上（被归档/删了）：换一个新 id 再试一次
      if (!retried && petSid) {
        log('pet session unusable, minting a new one: ' + e.message);
        petSid = ''; petReady = false; persist();
        return ensurePetSession(true, true);
      }
      petReady = false;
      throw e;
    }
  }

  // ---- 回流：会话里说的话 → 桌宠气泡 ----
  // 没有这一段，点触的结果只会躺在那个会话窗口里，主人在桌面上什么都看不到。
  // 做法：投完消息后等这一轮跑完（0.2.1 没有 agent.whenIdle，改看新 assistant 消息 + list 的 running），
  // 再从会话里读**本轮新增的** assistant 消息。
  // 早先试过监听 ctx.on('session/event') 的 assistant/message，实测一条都没触发（日志里 4 次点触 0 次回流），
  // 所以不再依赖事件派发，直接读 session.deriveMessages()。
  let echoLastAt = 0;

  function bubbleText(blocks) {
    let t = (blocks || [])
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
    t = t
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')        // 贴纸 / 图片
      .replace(/```[\s\S]*?```/g, '')               // 代码块
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')            // 粗体
      .replace(/~~([^~]+)~~/g, '$1')                // 删除线
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2')    // 斜体
      .replace(/^\s{0,3}[>#]+\s*/gm, '')            // 标题 / 引用记号
      .replace(/^\s*[-*+]\s+/gm, '')                // 列表记号
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')      // 链接只留文字
      .replace(/^\s*---+\s*$/gm, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return t;
  }

  // 一轮可能有好几条 assistant 消息（边说边调工具）：只用最后一条，
  // 前面的多是「我先看看」这类过程话，拼起来气泡会变成刷屏。
  // 表情/手势用 [emotion:shy] [gesture:hand_on_chest] 写在开头，这里摘出来并剥掉。
  const EMOTIONS = new Set(['happy', 'shy', 'excited', 'thinking', 'sleepy', 'proud', 'sad', 'annoyed', 'surprised', 'greeting', 'playful', 'neutral', 'flustered', 'confused', 'pout']);
  const GESTURES = new Set(['hand_on_chest', 'point', 'grass']);
  // 临时表情：只在这一次回话期间生效，说完自动回正常
  const EXPRESSIONS = new Set(['脸红', '流泪', '黑脸', '爱心眼', '圈圈眼', '＞＜', '屑屑眼', '流冷汗', '前倾', '兔牙']);
  // 永久换装：切了就保持，直到下一次换（对应外壳的 /split 与「外观 → 拆分/换装」）
  const SPLITS = new Set(['脱鞋', '裙子切换', '尾巴开关', '胸口衣服', '体型1', '体型2', '默认体型', '钢盆', '黑框眼镜', '单片眼镜']);
  // 表情/手势是 ASCII，表情名/换装名是中文，所以值用「非 ] 字符」
  const CUE_RE = /\[\s*(emotion|gesture|expression|split)\s*[:：]\s*([^\]]+?)\s*\]/g;

  function takeCues(t) {
    const cues = { emotion: null, gesture: null, expression: null, split: null };
    const clean = String(t).replace(CUE_RE, (_m, k, v) => {
      const key = String(k).toLowerCase();
      const raw = String(v).trim();
      const val = key === 'emotion' || key === 'gesture' ? raw.toLowerCase() : raw;
      if (key === 'emotion' && EMOTIONS.has(val)) cues.emotion = val;
      if (key === 'gesture' && GESTURES.has(val)) cues.gesture = val;
      if (key === 'expression' && EXPRESSIONS.has(val)) cues.expression = val;
      if (key === 'split' && SPLITS.has(val)) cues.split = val;
      return '';
    });
    return { clean: clean.replace(/^[\s,，、。:：]+/, '').trim(), cues };
  }

  function replyTextOf(blocksList) {
    const texts = blocksList.map((bl) => bubbleText(bl)).filter(Boolean);
    if (!texts.length) return { text: '', emotion: null, gesture: null, expression: null, split: null };
    const last = takeCues(texts[texts.length - 1]);
    let t = last.clean;
    if (!t) return { text: '', emotion: null, gesture: null, expression: null, split: null };
    if (t.length > cfg.echoMaxChars) t = t.slice(0, Math.max(1, cfg.echoMaxChars - 1)).trimEnd() + '…';
    return { text: t, emotion: last.cues.emotion, gesture: last.cues.gesture, expression: last.cues.expression, split: last.cues.split };
  }

  async function sayOnPet(text, cues = {}) {
    const ms = Math.min(24000, Math.max(3000, 1800 + text.length * 140));   // 口型时长跟着字数走
    const body = { text, ms };
    if (cues.emotion) body.emotion = cues.emotion;     // 让这句话配着脸，不只是字幕
    if (cues.gesture) body.gesture = cues.gesture;
    if (cues.expression) body.expression = cues.expression;   // 临时表情，随这一句说完就恢复
    if (cues.split) body.split = cues.split;                  // 永久换装，切了就保持
    // 短回复念出来：early 让壳子先把气泡放出来，合成完再补声音，别让人干等三秒。
    // 超过 echoVoiceMaxChars 的只出文字——合成慢，而且一口气念长了不好听。
    const cap = Number(cfg.echoVoiceMaxChars) || 40;
    if (cfg.echoVoice && text.length <= cap) { body.voice = true; body.early = true; }
    const res = await fetch(cfg.petSayUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('say HTTP ' + res.status);
    return true;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function assistantMessages(session) {
    try {
      const msgs = typeof session.deriveMessages === 'function' ? session.deriveMessages() : [];
      return (msgs || []).filter((m) => m && m.role === 'assistant');
    } catch (e) {
      log('deriveMessages failed: ' + e.message);
      return [];
    }
  }

  // 0.2.1 的 Agent 只有 { id }，没有 whenIdle / status：等「这一轮跑完」得自己想办法。
  // 一轮里可能有好几条 assistant 消息（边说边调工具），所以：先等新消息出现，再等 running 变 false，
  // 最后只取最后一条。running 拿不到（list 失败）时不硬等，最多问两次就放手。
  async function petRunning(sid) {
    try {
      const res = await ctx.sessionController.list({}, AbortSignal.timeout(5000));
      const row = ((res && res.items) || []).find((it) => it && it.sessionId === sid);
      return row ? !!row.running : null;
    } catch (e) {
      log('list failed: ' + e.message);
      return null;
    }
  }

  // ── 回流：一条回复只冒一次泡 ──────────────────────────────────────────
  // 之前每次投递都起一个 watcher，每人都读「最新那条 assistant 消息」，于是三次连点 =
  // 三个一模一样的泡泡（日志里 13:03:54.019/.931/.932 就是）。现在改成：
  //   · 每个会话同时只有一个回流循环（echoBusy）
  //   · 已经冒过泡的消息 id 记在 echoedIds 里，永远不再冒第二次
  //   · 一批新消息只取最后一条（前面多是「我先看看」这类过程话）
  const echoedIds = new Set();
  const echoedOrder = [];
  function rememberEchoed(id) {
    if (!id || echoedIds.has(id)) return;
    echoedIds.add(id);
    echoedOrder.push(id);
    if (echoedOrder.length > 500) echoedIds.delete(echoedOrder.shift());
  }
  function unseenAssistant(sid) {
    const s = ctx.sessions.get(sid);
    if (!s) return [];
    return assistantMessages(s).filter((m) => !echoedIds.has(m.id));
  }

  const echoBusy = new Set();
  // 每个会话第一次被盯上时，把它当时已有的回复标记成「已冒过」，避免重启/换绑后把旧话再弹一遍。
  const echoSeededSids = new Set();
  function seedEcho(sid) {
    if (!sid || echoSeededSids.has(sid)) return;
    echoSeededSids.add(sid);
    for (const m of assistantMessages(ctx.sessions.get(sid))) rememberEchoed(m.id);
  }

  async function echoLoop(sid) {
    if (echoBusy.has(sid)) return;   // 已经有循环在跑：它会顺带把这次的新回复捡走
    echoBusy.add(sid);
    const settle = Number(cfg.echoSettleMs) || 15000;
    let idleSince = Date.now();
    let sawAny = false;
    try {
      while (true) {
        const fresh = unseenAssistant(sid);
        if (fresh.length) {
          // 这一轮还在跑就先别动：等它把最后一条吐出来，避免把过程话当回复
          const running = await petRunning(sid);
          if (running === true) { idleSince = Date.now(); await sleep(600); continue; }
          const reply = replyTextOf(fresh.map((m) => m.content));
          for (const m of fresh) rememberEchoed(m.id);   // 整批标记，下一圈不会再冒
          if (reply.text) {
            const wait = cfg.echoDelayMs || 0;
            const gap = Date.now() - echoLastAt;
            if (gap < wait) await sleep(wait - gap);   // 连着两轮时别把气泡叠在一起
            echoLastAt = Date.now();
            try {
              await sayOnPet(reply.text, reply);
              log(`echoed to pet (${reply.text.length} chars${reply.emotion ? ', ' + reply.emotion : ''}${reply.gesture ? ', ' + reply.gesture : ''})`);
            } catch (e) {
              log('echo to pet failed: ' + e.message);
            }
          } else {
            log('echo: assistant batch had no text');
          }
          idleSince = Date.now(); sawAny = true;
          continue;
        }
        // 还没等到第一条回复时给足时间（一轮可能跑几分钟）；出过气泡后只等 echoSettleMs
        if (Date.now() - idleSince > (sawAny ? settle : 300000)) break;
        await sleep(400);
      }
    } catch (e) {
      log('echo loop failed: ' + e.message);
    } finally {
      echoBusy.delete(sid);
    }
  }

  // 投完就挂上回流，不阻塞投递本身
  function scheduleEcho(sid) {
    if (!cfg.echoToPet) return;
    seedEcho(sid);
    echoLoop(sid).catch((e) => log('echo pipeline failed: ' + e.message));
  }

  if (cfg.echoToPet) log('echo to pet enabled -> ' + cfg.petSayUrl);

  // 主人直接在 DSH 里对着桌宠会话打字时，回复也该有气泡（和朗读）。
  // 桥原来只在「投递之后」挂回流循环，手动聊天时没人听 —— 表现就是「我在那个会话里打字，她什么都不冒」。
  // 这里每 2.5 秒巡检一次绑定的会话：有新的 assistant 消息就挂一次回流（echoedIds 去重，
  // 与投递路径不会重复冒泡）。换绑会话的那一拍只「认账」（把历史标成已冒过），不补冒旧话。
  let echoPoll = null;
  function startEchoPoll() {
    if (echoPoll || !cfg.echoToPet || cfg.echoAnyReply === false) return;
    seedEcho(petSid);
    let polledSid = petSid;
    echoPoll = setInterval(() => {
      try {
        const sid = petSid;
        if (!sid) return;
        if (sid !== polledSid) { polledSid = sid; seedEcho(sid); return; }
        if (echoBusy.has(sid)) return;
        if (!unseenAssistant(sid).length) return;
        scheduleEcho(sid);
      } catch {}
    }, 2500);
    if (echoPoll.unref) echoPoll.unref();
  }
  const stopEchoPoll = () => { if (echoPoll) { clearInterval(echoPoll); echoPoll = null; } };
  startEchoPoll();

  // ---- 投递 ----
  // 桌面会话的口径（2026-11-02 主人要的）：话要短、别排版，顺带把表情/手势交给她自己挑。
  const PET_HINT = '\n（这是在桌面上说话：一句就够，20～40 字，别用列表 / 标题 / 代码块。'
    + '想让她带着脸说话，就在最前面写 [emotion:shy]；想加手势再写 [gesture:hand_on_chest]；'
    + '想临时换个表情（说完就恢复）写 [expression:脸红]；想永久换装（以后一直保持）写 [split:脱鞋]。'
    + '情绪可用：' + [...EMOTIONS].join(' / ') + '；手势可用：' + [...GESTURES].join(' / ') + '。'
    + '临时表情可用：' + [...EXPRESSIONS].join(' / ') + '；永久换装可用：' + [...SPLITS].join(' / ') + '。'
    + '这些标记会被摘掉，不会出现在气泡里。只有在对话内容确实需要时才用；'
    + '主人提到换装/脱鞋/裙子/眼镜这类外观时才用 split，其余情况宁可不写。）';

  // 自己说话（Step 4，model 模式）：外壳的定时器调 POST /say-self，这里投一条轻提示。
  // 「按这个会话的身份」= 提示词交给会话自己的预设/人设去塑造，桥不注入额外人设。
  // 静置时长由外壳按实际秒数传进来（body.idleSec），别一律说「很久」——
  // 间隔调到 1 分钟时，一开口就「很久没理你」很出戏。
  function selfTalkHint(idleSec) {
    const m = Math.max(0, Math.round((Number(idleSec) || 0) / 60));
    let when;
    if (!Number.isFinite(Number(idleSec))) when = '主人这会儿没在理你';
    else if (m <= 3) when = '主人只是安静了一小会儿';
    else if (m <= 15) when = `主人大概 ${m} 分钟没理你了`;
    else if (m <= 60) when = '主人有一阵子没理你了';
    else when = '主人已经很久没理你了';
    return `（桌宠｜${when}。按你现在这个会话的身份，自己找一句话说，20～40 字，`
      + '可以带一点小情绪或小动作；别提问、别要回复、别列清单、别说这是提示。）';
  }

  // 看屏幕（Step 5）：把主屏截图投给桌宠会话，让她按画面说一句。
  // 图片格式已从 app.asar 核实：{ type:'image', mediaType, data, name? }，data 是规范 base64（不能带 data: 前缀）。
  const LOOK_HINT = '（桌宠｜主人让你看了一眼他现在的屏幕，图上就是主人此刻的桌面。'
    + '用一句 20～40 字说说你看到了什么、或者想对主人说什么；别念窗口标题和菜单文字，'
    + '别复述屏幕上的隐私内容，别说这是提示。）';

  // 语音对话（Step 7）：外壳把 16 kHz 单声道 PCM16 WAV 发过来，用 Host 的本地
  // speechToText（SenseVoice）转成文字，再当普通用户消息投给桌宠会话。
  const VOICE_HINT = '（桌宠｜主人刚刚是开口对你说的，不是打字。按你现在这个会话的身份自然接一句，'
    + '20～40 字；别提问、别列清单、别说这是提示。）\n';

  async function deliverTo(sid, textOrContent, echo = false) {
    if (!sid) throw new Error('no session to wake');
    // 兼容两种调用：老调用传字符串，看屏幕传 [text, image] 内容数组。
    const content = Array.isArray(textOrContent)
      ? textOrContent
      : [{ type: 'text', text: String(textOrContent) }];
    // 0.2.1 的投递：prompt(request, signal) —— signal 是 Remote 方法的取消载体，进程内调用也得给一个。
    await ctx.sessionController.prompt(
      {
        requestId: randomUUID(),
        sessionId: sid,
        mode: 'queue',
        content,
      },
      AbortSignal.timeout(60000),
    );
    // flush 只是持久化检查点：拿不到热会话或 flush 失败都不影响投递本身
    let flushed = false;
    try {
      const live = ctx.sessions.get(sid);
      if (live) flushed = !!(await ctx.sessions.flush(live));
      else log('flush skipped: no live session object for ' + sid);
    } catch (e) { log('flush failed (ignored): ' + e.message); }
    if (echo) scheduleEcho(sid);
    return { sessionId: sid, flushed };
  }

  async function deliver(text) {
    if (cfg.mode === 'pet') {
      try {
        const sid = await ensurePetSession();
        // 她还在回上一句就别再排一条：0.2.1 的 queue 是「排进收件箱，一轮一条」，
        // 连点时每一下都排一轮，于是主人停手之后还要慢慢跑完、慢慢冒泡。
        if (cfg.skipWhileBusy !== false) {
          const running = await petRunning(sid);
          if (running === true) {
            log('skipped: pet session is still running a turn');
            return { sessionId: sid, target: 'pet', skipped: 'busy' };
          }
        }
        return { ...(await deliverTo(sid, text + PET_HINT, true)), target: 'pet' };   // 只有投桌宠会话才回气泡
      } catch (e) {
        petReady = false;   // 下一次点触重新建
        if (!cfg.fallbackToMain) throw e;
        log('pet session unavailable, falling back to main: ' + e.message);
      }
    }
    const sid = await currentSession();
    return { ...(await deliverTo(sid, text)), target: 'main' };
  }

  function describe(ev) {
    const label = ZONE_LABEL[ev.zone] || ev.zone || '身子';
    const verb = ACTION_VERB[ev.action] || ACTION_VERB.touch;
    const where = (ev.nx != null && ev.ny != null) ? `（位置 ${ev.nx}, ${ev.ny}）` : '';
    const nth = zoneCount >= 2 ? `，第 ${zoneCount} 下` : '';
    return `（桌宠｜主人刚刚${verb}你的${label}${nth}${where}）`;
  }

  function shouldWake(ev) {
    const now = Date.now();
    if (now - windowStart > 60000) { windowStart = now; windowCount = 0; }
    if (windowCount >= cfg.maxPerMinute) return 'rate-limited';
    // 全局最小间隔：连点的时候她本地照样有一句反应，但别每一下都叫醒模型
    // （每叫醒一次 = 一轮对话 = 一次费用 + 挂件弹一次「每轮消耗」+ 响一声）
    if (now - lastAt < (Number(cfg.globalMinIntervalMs) || 0)) { zoneCount++; return 'merged'; }
    if (ev.zone === lastZone && now - lastAt < cfg.minIntervalMs) { zoneCount++; return 'merged'; }
    zoneCount = 1;
    return 'ok';
  }

  // ── 会话列表 / 切会话（追加任务 A）────────────────────────────────────
  // 右键菜单用它列出 DSH 里的全部会话；标题读投影缓存（和 dsh-prompt-lab 同一套）。
  const PROJECTION_DIR = join(DSH_HOME, 'storages', 'session_projcache', 'sessions');
  // 缓存以「文件戳（mtime+size）」为准，不再按秒数过期：DSH 里重命名后投影文件会立刻重写，
  // 用 15 秒 TTL 的话菜单里的名字要等十几秒才变（主人报的就是这个）。stat 一次比读 + parse 便宜得多。
  const projectionCache = new Map();   // id -> { stamp, meta }
  function readProjectionMeta(id) {
    const file = join(PROJECTION_DIR, id + '.json');
    let stamp = null;
    try { const st = statSync(file); stamp = st.mtimeMs + ':' + st.size; } catch {}
    const hit = projectionCache.get(id);
    if (hit && stamp !== null && hit.stamp === stamp) return hit.meta;
    let meta = null;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      const rows = (parsed && parsed.record && parsed.record.rows) || parsed.rows || parsed;
      const value = (key) => {
        const row = rows && rows[key];
        if (row === undefined) return undefined;
        return row !== null && typeof row === 'object' && 'val' in row ? row.val : row;
      };
      const title = value('title');
      const metadata = value('sessionListMetadata');
      const stats = value('sessionStats');
      const inputs = value('titleInput');
      const preset = value('agentPreset');
      meta = {
        title: typeof title === 'string' && title.trim() !== '' ? title.trim() : null,
        blank: metadata && metadata.blank === true,
        turns: stats && typeof stats.turns === 'number' ? stats.turns : null,
        agentPreset: typeof preset === 'string' ? preset : null,
        firstPrompt: inputs && inputs.first && typeof inputs.first.text === 'string' ? inputs.first.text : null,
      };
    } catch { meta = null; }
    projectionCache.set(id, { stamp, meta });
    return meta;
  }
  function summarize(text) {
    const flat = String(text || '').replace(/\s+/g, ' ').trim();
    if (!flat) return null;
    return flat.length > 32 ? flat.slice(0, 32) + '…' : flat;
  }

  // 「桌宠」工作区：建一次，之后 DSH 侧会按 cwd 把会话自动归进去。
  let petWorkspace = null;
  let petWorkspaceBusy = null;
  let petWorkspaceAt = 0;
  async function ensurePetWorkspace() {
    if (petWorkspace) return petWorkspace;
    if (petWorkspaceBusy) return petWorkspaceBusy;
    if (Date.now() - petWorkspaceAt < 30000) return null;   // 失败后别每次开菜单都重试
    petWorkspaceAt = Date.now();
    petWorkspaceBusy = (async () => {
      try {
        const wr = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
        if (!wr) return null;
        const path = String(cfg.petWorkspacePath || '').trim();
        if (!path) return null;
        let ws = null;
        try { ws = await wr.resolveByPath(path); } catch { ws = null; }
        if (!ws) ws = await wr.create(path, cfg.petWorkspaceTitle || '桌宠');
        petWorkspace = ws;
        log(`pet workspace ready: ${ws.id} title=${ws.title} path=${ws.path}`);
        // 老会话可能没进会话路径索引（于是 DSH 侧栏把它留在「未分组」）：显式挂一次。
        if (petSid && typeof ws.attachSession === 'function') {
          try { await ws.attachSession(petSid); log('pet session attached to workspace: ' + petSid); }
          catch (e) { log('attach pet session failed: ' + petSid + ' — ' + e.message); }
        }
        return ws;
      } catch (e) {
        log('ensure pet workspace failed: ' + e.message);
        return null;
      }
    })().finally(() => { petWorkspaceBusy = null; });
    return petWorkspaceBusy;
  }

  async function attachPetSessionToWorkspace(sid) {
    if (!sid) return;
    const ws = await ensurePetWorkspace();
    if (!ws || typeof ws.attachSession !== 'function') return;
    try { await ws.attachSession(sid); log('pet session attached to workspace: ' + sid); }
    catch (e) { log('attach pet session failed: ' + sid + ' — ' + e.message); }
  }

  async function listSessions() {
    const ws = await ensurePetWorkspace();
    const res = await ctx.sessionController.list({}, AbortSignal.timeout(8000));
    let wsIds = null;
    let wsPath = '';
    if (ws) {
      try { wsIds = new Set((ws.sessionIds || []).map((x) => String(x))); } catch { wsIds = null; }
      wsPath = String(ws.path || '').toLowerCase().replace(/[\\/]+$/, '');
    }
    const rows = [];
    for (const it of (res && res.items) || []) {
      if (!it) continue;
      if (it.subagent || it.parentSessionId || it.origin === 'subagent' || it.delegationDepth > 0) continue;
      const id = it.sessionId || it.id || (it.meta && it.meta.id);
      if (!id) continue;
      if (isArchived(id)) continue;   // 归档会话在 DSH 里也看不到，别列出来
      // 只列「桌宠」工作区里的会话；建了工作区就按 workspace.sessionIds / cwd 过滤
      if (ws) {
        const inIds = wsIds ? wsIds.has(String(id)) : false;
        const cwd = String(it.cwd || '').toLowerCase().replace(/[\\/]+$/, '');
        if (!inIds && !(wsPath && cwd === wsPath)) continue;
      }
      const meta = readProjectionMeta(id);
      const blank = !!(it.blank || (meta && meta.blank));
      if (blank) continue;   // 没发过消息的草稿会话：DSH 自己也会丢，别列出来
      const title = (meta && meta.title) || summarize(meta && meta.firstPrompt) || '新对话';
      const at = Number(it.updatedAt) || Date.parse(it.updatedAt) || 0;
      rows.push({
        id,
        title,
        agentPreset: (meta && meta.agentPreset) || it.agentPreset || null,
        updatedAt: at,
        running: !!it.running,
        blank,
        current: id === petSid,
      });
    }
    rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return { items: rows, workspace: ws ? { id: ws.id, title: ws.title, path: ws.path } : null };
  }

  async function sessionExists(id) {
    try { await ctx.sessionController.inspect(id, AbortSignal.timeout(8000)); return true; } catch {}
    try {
      const res = await ctx.sessionController.list({}, AbortSignal.timeout(8000));
      return ((res && res.items) || []).some((it) => it && (it.sessionId || it.id) === id);
    } catch { return false; }
  }

  // ── 「桌宠（无工具）」预设：把宿主级 / agent 级工具都屏蔽掉 ─────────────
  // 预设只能决定「预设里挂不挂工具插件」，但 dsh-ops 这类宿主插件还会给每个 agent
  // 注册自己的工具（ops_bash、ops_discover_tools 是 agent scope 的），tools.restrict()
  // 只能挡全局工具、挡不住 scope 里的。所以在 system-prompt/assemble 瀑布里把 tools
  // 整个清空——这是模型唯一能看到工具列表的地方，比逐名 deny 可靠。
  const petToolRestrictions = new WeakMap();   // agent -> disposer（全局工具 deny）
  const petAssemblyFilters = new WeakMap();    // agent -> disposer（装配时 tools=[]）
  function installPetNoTools(agent) {
    if (!agent || !agent.ctx || petAssemblyFilters.has(agent)) return;
    try {
      const off = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
        const result = await next();
        return { ...result, tools: [] };
      });
      petAssemblyFilters.set(agent, off);
      log('pet no-tools assembly filter installed: ' + agent.id);
    } catch (e) { log('pet assembly filter failed: ' + e.message); }
  }
  function applyPetToolRestriction(agent) {
    if (!agent) return;
    installPetNoTools(agent);
    if (petToolRestrictions.has(agent)) return;
    try {
      const agentTools = agent.ctx && (agent.ctx.tools || (typeof agent.ctx.get === 'function' ? agent.ctx.get('tools') : undefined));
      const hostTools = typeof ctx.get === 'function' ? ctx.get('tools') : undefined;
      if (!agentTools || typeof agentTools.restrict !== 'function') return;
      const names = hostTools && typeof hostTools.schemas === 'function'
        ? hostTools.schemas().map((t) => t && t.name).filter(Boolean)
        : [];
      if (!names.length) { log('pet tool restriction: no global tools to deny'); return; }
      const dispose = agentTools.restrict({ deny: names });
      petToolRestrictions.set(agent, dispose);
      log('pet tool restriction applied: ' + agent.id + ' deny=' + names.join(','));
    } catch (e) { log('pet tool restriction failed: ' + e.message); }
  }
  function applyPetRestrictionIfPet(agent) {
    try {
      const ap = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined;
      let preset = ap && typeof ap.composedPreset === 'function' ? ap.composedPreset(agent.ctx) : undefined;
      if (preset !== 'pet' && agent.session) {
        // 冷恢复时 composition 可能还没就位，退回看会话投影里的 agentPreset 行
        const proj = typeof ctx.get === 'function' ? ctx.get('sessionProjections') : undefined;
        const row = proj && typeof proj.stateOf === 'function' ? proj.stateOf(agent.session, 'agentPreset') : undefined;
        if (row === 'pet') preset = 'pet';
      }
      if (preset === 'pet') applyPetToolRestriction(agent);
    } catch (e) { log('pet preset lookup failed: ' + e.message); }
  }
  ctx.on('agent/created', ({ agent }) => { applyPetRestrictionIfPet(agent); });
  ctx.on('session/event', (session, event) => {
    if (!event || event.type !== 'agent-preset/selected') return;
    if (!event.data || event.data.agentPreset !== 'pet') return;
    const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
    const agent = agents && typeof agents.get === 'function' ? agents.get(session.id) : undefined;
    if (agent) applyPetToolRestriction(agent);
  });

  function send(res, code, obj) {
    try {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    } catch {}
  }

  const server = createServer((req, res) => {
    const url = new URL('http://x' + (req.url || '/'));
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, {
        ok: true, port: cfg.port, mode: cfg.mode,
        sessionId: bound, petSessionId: petSid, petSessionTitle: cfg.petSessionTitle,
        petArchived: isArchived(petSid),
        echo: { on: !!cfg.echoToPet, url: cfg.petSayUrl, voice: !!cfg.echoVoice, maxChars: cfg.echoMaxChars },
        desktop: { status: desktop.state.status, pid: desktop.state.pid, version: desktop.state.version, error: desktop.state.error },
        recent: recent.slice(-10),
      });
    }
    if (req.method === 'GET' && url.pathname === '/recent') {
      return send(res, 200, { ok: true, items: recent.slice(-30) });
    }
    // 她忙不忙：外壳的「自己说话」用它来避开正在跑的回合。petSid 为空 = 还没建会话，当然不忙。
    if (req.method === 'GET' && url.pathname === '/busy') {
      const sid = petSid;
      if (!sid) return send(res, 200, { ok: true, busy: false, running: null, sessionId: null });
      return petRunning(sid)
        .then((running) => send(res, 200, { ok: true, busy: running === true, running, sessionId: sid }))
        .catch((e) => send(res, 200, { ok: true, busy: false, running: null, sessionId: sid, error: e.message }));
    }
    if (req.method === 'GET' && url.pathname === '/sessions') {
      return listSessions()
        .then((data) => send(res, 200, { ok: true, items: data.items, workspace: data.workspace, current: petSid }))
        .catch((e) => send(res, 500, { ok: false, error: e.message }));
    }
    if (req.method === 'GET' && url.pathname === '/presets') {
      let ap;
      try { ap = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined; } catch {}
      if (!ap) return send(res, 200, { ok: true, items: [], note: 'agentPresets unavailable' });
      return ap.list()
        .then((list) => send(res, 200, { ok: true, items: (list || []).map((p) => ({ id: p.id, name: p.name, description: p.description, broken: p.broken })) }))
        .catch((e) => send(res, 500, { ok: false, error: e.message }));
    }
    if (req.method !== 'POST') return send(res, 404, { ok: false, error: 'not found' });

    let raw = '';
    // 图片/音频请求走 base64，4096 会直接掐断；按路径给上限。
    const bodyLimit = (url.pathname === '/look' || url.pathname === '/listen') ? 30 * 1024 * 1024 : 4096;
    req.on('data', (c) => { raw += c; if (raw.length > bodyLimit) req.destroy(); });
    req.on('end', async () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { return send(res, 400, { ok: false, error: 'bad json' }); }

      // 手动钉主会话（mode=main 时有用）
      if (url.pathname === '/bind') {
        const id = String(body.sessionId || '').trim();
        if (!id) return send(res, 400, { ok: false, error: 'sessionId required' });
        bound = id; persist();
        return send(res, 200, { ok: true, sessionId: bound });
      }
      // 桌宠会话被聊脏了 / 想换新的：下一次点触重建一个
      if (url.pathname === '/reset-pet-session') {
        petSid = ''; persist();
        return send(res, 200, { ok: true, petSessionId: '', note: 'next touch creates a new pet session' });
      }
      // 切会话：之后点触 / 回流都只走这一个，上下文和提示词也用它自己的
      if (url.pathname === '/select') {
        const id = String(body.sessionId || '').trim();
        if (!id) return send(res, 400, { ok: false, error: 'sessionId required' });
        const exists = await sessionExists(id);
        if (!exists) return send(res, 404, { ok: false, error: 'session not found', sessionId: id });
        petSid = id; petReady = true; persist();
        log('pet session selected: ' + id + ' (exists=' + exists + ')');
        try { await attachPetSessionToWorkspace(id); } catch (e) { log('attach after select failed: ' + e.message); }
        try {
          const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
          const live = agents && typeof agents.get === 'function' ? agents.get(id) : undefined;
          if (live) applyPetRestrictionIfPet(live);
        } catch {}
        return send(res, 200, { ok: true, current: petSid, sessionId: id });
      }
      if (cfg.quiet) return send(res, 200, { ok: true, skipped: 'quiet' });

      // 替她说一句（model 模式）：投一条轻提示，回复走现有 echo 回气泡。
      // 外壳那边不要再 say() 一次，否则双气泡。
      if (url.pathname === '/say-self') {
        try {
          const sid = await ensurePetSession();
          const running = await petRunning(sid);
          if (running === true) {
            log('say-self skipped: pet session is running a turn');
            return send(res, 200, { ok: true, skipped: 'busy', sessionId: sid });
          }
          const r = await deliverTo(sid, selfTalkHint(body.idleSec) + PET_HINT, true);
          recent.push({ at: new Date().toISOString(), zone: 'self', action: 'say-self', verdict: 'ok' });
          if (recent.length > 60) recent.shift();
          log('say-self delivered to ' + sid);
          return send(res, 200, { ok: true, ...r, sessionId: sid });
        } catch (e) {
          log('say-self failed: ' + e.message);
          return send(res, 500, { ok: false, error: e.message });
        }
      }

      // 看屏幕（Step 5）：投 [提示词, 图片]；回复走 echo 回气泡，外壳不要再 say() 一次。
      if (url.pathname === '/look') {
        try {
          const mediaType = String(body.mediaType || 'image/png');
          const data = String(body.data || '');
          if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mediaType)) {
            return send(res, 400, { ok: false, error: 'unsupported mediaType' });
          }
          if (!data) return send(res, 400, { ok: false, error: 'empty image' });
          // 规范 base64：不能带 data:image/png;base64, 前缀（适配器会直接当数据解，前缀会让这轮失败）
          if (data.startsWith('data:')) return send(res, 400, { ok: false, error: 'data URL prefix is not allowed' });
          const sid = await ensurePetSession();
          const running = await petRunning(sid);
          if (running === true) {
            log('look skipped: pet session is running a turn');
            return send(res, 200, { ok: true, skipped: 'busy', sessionId: sid });
          }
          const content = [
            { type: 'text', text: LOOK_HINT + PET_HINT },
            { type: 'image', mediaType, data, name: 'screen.png' },
          ];
          const r = await deliverTo(sid, content, true);
          recent.push({ at: new Date().toISOString(), zone: 'screen', action: 'look', verdict: 'ok' });
          if (recent.length > 60) recent.shift();
          log('look delivered to ' + sid + ' (' + Math.round(data.length / 1024) + 'KB base64)');
          return send(res, 200, { ok: true, ...r, sessionId: sid });
        } catch (e) {
          log('look failed: ' + e.message);
          return send(res, 500, { ok: false, error: e.message });
        }
      }

      // 语音对话：本地 STT 转写 → 当用户消息投给桌宠会话；回复走 echo（气泡 + TTS）。
      if (url.pathname === '/listen') {
        try {
          const b64 = String(body.audio || '');
          if (!b64) return send(res, 400, { ok: false, error: 'empty audio' });
          if (b64.startsWith('data:')) return send(res, 400, { ok: false, error: 'data URL prefix is not allowed' });
          const audio = Buffer.from(b64, 'base64');
          if (audio.length < 400) return send(res, 400, { ok: false, error: 'audio too short' });
          const stt = typeof ctx.get === 'function' ? ctx.get('speechToText') : undefined;
          if (!stt) return send(res, 503, { ok: false, error: 'speechToText service not available' });
          const snap = stt.snapshot();
          const sel = (snap && snap.selection) || {};
          if (!sel.providerId) {
            return send(res, 503, {
              ok: false, error: 'no speech provider selected',
              providers: (snap && snap.providers || []).map((p) => ({ id: p.id, name: p.name, phase: p.preparation && p.preparation.phase })),
            });
          }
          const spec = stt.resolve({ audio, providerId: sel.providerId, language: sel.language });
          const t0 = Date.now();
          const tr = await stt.transcribe(spec, AbortSignal.timeout(60000));
          const ms = Date.now() - t0;
          const text = String((tr && tr.text) || '').trim();
          if (!text) return send(res, 200, { ok: false, error: 'empty transcript', ms });
          const sid = await ensurePetSession();
          const running = await petRunning(sid);
          if (running === true) {
            log('listen skipped: pet session is running a turn (heard: ' + text.slice(0, 40) + ')');
            return send(res, 200, { ok: false, skipped: 'busy', text, ms, sessionId: sid });
          }
          const r = await deliverTo(sid, VOICE_HINT + text + PET_HINT, true);
          recent.push({ at: new Date().toISOString(), zone: 'voice', action: 'listen', verdict: 'ok', text: text.slice(0, 80) });
          if (recent.length > 60) recent.shift();
          log('voice heard in ' + ms + 'ms (' + text.length + ' chars): ' + text.slice(0, 60));
          return send(res, 200, { ok: true, text, ms, ...r, sessionId: sid });
        } catch (e) {
          log('listen failed: ' + e.message);
          return send(res, 500, { ok: false, error: e.message });
        }
      }

      const isEvent = url.pathname === '/event';
      const text = isEvent ? describe(body) : String(body.text || '').trim();
      if (!text) return send(res, 400, { ok: false, error: 'empty' });

      if (isEvent) {
        const verdict = shouldWake(body);
        recent.push({ at: new Date().toISOString(), zone: body.zone || '', action: body.action || 'touch', verdict });
        if (recent.length > 60) recent.shift();
        if (verdict !== 'ok') return send(res, 200, { ok: true, skipped: verdict, zone: body.zone || '' });
      }
      // 限流位必须在 await 之前占掉：连点时两个请求会同时在 deliver() 里等模型，
      // 若等投完才写 lastAt，第二个请求看到的还是旧值，两下就都放行了（实测 1ms 内投了两条）。
      const now = Date.now();
      lastAt = now;
      if (isEvent) lastZone = body.zone || '';
      windowCount++;
      try {
        const r = await deliver(text);
        if (r && r.skipped) {
          // 忙碌时跳过：不记 delivered，/recent 里也只留 ok/merged，避免把「没投」记成投递
          if (isEvent) {
            const last = recent[recent.length - 1];
            if (last && last.verdict === 'ok') last.verdict = r.skipped;
          }
          return send(res, 200, { ok: true, ...r, text });
        }
        log(`delivered zone=${body.zone || '-'} target=${r.target} session=${r.sessionId} flushed=${r.flushed}`);
        return send(res, 200, { ok: true, ...r, text });
      } catch (e) {
        log('deliver failed: ' + e.message);
        ctx.logger?.warn?.('pet-bridge: deliver failed: ' + e.message);
        return send(res, 500, { ok: false, error: e.message });
      }
    });
  });

  server.on('error', (e) => { log('server error: ' + e.message); ctx.logger?.warn?.('pet-bridge: server error: ' + e.message); });
  server.listen(cfg.port, '127.0.0.1', () => log(`listening on 127.0.0.1:${cfg.port} (mode=${cfg.mode})`));
  // 不让这个 HTTP server 拖住宿主进程的退出：DSH 关闭时若 dispose 没跑到，进程会变成
  // 「还占着 61944 但 ctx 已失效」的僵尸，下一次启动就 EADDRINUSE、菜单永远「桥未连接」。
  try { server.unref(); } catch {}
  // 启动后把「桌宠」工作区准备好（幂等；失败会在下次 /sessions 时重试）
  setTimeout(() => { ensurePetWorkspace().catch(() => {}); }, 2500);
  ctx.logger?.info?.(`pet-bridge listening on 127.0.0.1:${cfg.port} (mode=${cfg.mode})`);
  GLOBAL_ACTIVE.server = server;
  GLOBAL_ACTIVE.desktop = desktop;
  const shutdown = () => {
    stopEchoPoll();
    try { server.close(); server.closeAllConnections?.(); } catch {}
    try { desktop.stop(); } catch {}
    if (GLOBAL_ACTIVE.server === server) GLOBAL_ACTIVE.server = null;
    if (GLOBAL_ACTIVE.desktop === desktop) GLOBAL_ACTIVE.desktop = null;
  };
  // 两条路都要收：ctx.effect 的 disposer（插件禁用/重载）+ 旧式 dispose 事件
  try { if (typeof ctx.effect === 'function') ctx.effect(() => () => shutdown()); } catch {}
  ctx.on('dispose', shutdown);
}
