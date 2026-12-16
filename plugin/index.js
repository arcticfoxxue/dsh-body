import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export const name = 'huilan-pet';
export const inject = ['agents'];

const ZONE_ZH = {
  face: '脸', head: '头', hair: '头发', hand: '手', arm: '手臂', shoulder: '肩膀',
  chest: '胸口', belly: '肚子', thigh: '大腿', leg: '腿', foot: '脚', feet: '脚', tail: '尾巴',
};
const ACTION_ZH = {
  touch: '碰了碰', pet: '摸了摸', pat: '拍了拍', pinch: '捏了捏', scratch: '挠了挠',
  poke: '戳了戳', rub: '揉了揉', kiss: '亲了亲', lick: '舔了舔', suck: '吸了一下',
  nip: '掐了一下', drag: '拖动了一下', tap: '点了点',
};

// 身体不自己发明作息和心情：接口按提供方注册，显示哪家就读哪家。
const PROVIDER_DEFS = {
  schedule: {
    'dsh-world': { id: 'dsh-world', kind: 'schedule', plugin: 'dsh-world', pluginName: '世界插件', label: 'dsh-world · 世界插件', description: '作息取自世界插件的 world.json（wakeTime / reviewTime）' },
    'custom-json': { id: 'custom-json', kind: 'schedule', plugin: '', pluginName: '自定义作息文件', label: 'custom-json · 自定义作息文件', description: '从自定义 JSON 读取 wakeTime / reviewTime（world.json 同款格式）' },
  },
  mood: {
    'dsh-mood': { id: 'dsh-mood', kind: 'mood', plugin: 'dsh-mood', pluginName: '心情插件', label: 'dsh-mood · 心情插件', description: '心情取自 dsh-mood 的当前心情，并映射到身体的 15 种表现' },
    'custom-json': { id: 'custom-json', kind: 'mood', plugin: '', pluginName: '自定义心情文件', label: 'custom-json · 自定义心情文件', description: '从自定义 JSON 读取 current / values / lastSwitchAt（dsh-mood 同款格式）' },
  },
};
const VOICE_PROVIDER_DEFS = {
  'huilan-indexTTS2-8100': { id: 'huilan-indexTTS2-8100', pluginName: '回澜自定义', label: '回澜自定义 · IndexTTS2', description: '默认本地 IndexTTS2 服务（OpenAI 兼容 /v1/audio/speech）' },
  'custom-index-tts': { id: 'custom-index-tts', pluginName: '自定义语音接口', label: '自定义 · IndexTTS2 兼容地址', description: '使用下面的 HTTP 地址（仍需 /health 与 /v1/audio/speech）' },
};
const DSH_MOOD_ZH = {
  calm: '平静', happy: '开心', curious: '好奇', focused: '专注', excited: '兴奋', tired: '疲惫', annoyed: '烦躁',
  down: '低落', sulk: '生闷气', hurt: '委屈', proud: '得意', gloomy: '消沉', anxious: '焦虑', numb: '麻木',
  lonely: '孤单', flutter: '心动', love: '恋慕', jealous: '吃醋', burnout: '内耗', cracked: '破防', checkedout: '摆烂',
  hyper: '上头', fear: '恐惧', disgust: '厌恶', surprise: '惊讶', shame: '羞耻', guilt: '内疚', awkward: '尴尬',
  sympathy: '同情', disappointed: '失望', nostalgia: '怀旧', coy: '撒娇', conflict: '矛盾',
};
const MOOD_TO_BODY = {
  calm: 'neutral', happy: 'happy', curious: 'thinking', focused: 'thinking', excited: 'excited', tired: 'sleepy',
  annoyed: 'annoyed', down: 'sad', sulk: 'pout', hurt: 'sad', proud: 'proud', gloomy: 'sad', anxious: 'flustered',
  numb: 'neutral', lonely: 'sad', flutter: 'shy', love: 'shy', jealous: 'pout', burnout: 'sleepy', cracked: 'flustered',
  checkedout: 'pout', hyper: 'excited', fear: 'flustered', disgust: 'annoyed', surprise: 'surprised', shame: 'shy',
  guilt: 'shy', awkward: 'flustered', sympathy: 'sad', disappointed: 'sad', nostalgia: 'neutral', coy: 'shy', conflict: 'confused',
};
const BODY_MOOD_ZH = {
  happy: '开心', shy: '害羞', excited: '兴奋', thinking: '思考', sleepy: '困', proud: '得意', sad: '低落',
  annoyed: '烦躁', surprised: '惊讶', greeting: '打招呼', playful: '玩闹', neutral: '平静', flustered: '慌乱',
  confused: '困惑', pout: '嘟嘴',
};

function clampReply(text, max) {
  let out = String(text || '')
    .replace(/（[^（）]{0,30}）/g, '')
    .replace(/\([^()]{0,30}\)/g, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (out.length > max) out = out.slice(0, max).replace(/[，,；;、：:\s]+$/, '') + '…';
  return out;
}

export function visibleReply(messages, sinceIndex = 0) {
  const replies = [];
  for (const m of messages.slice(Math.max(0, sinceIndex))) {
    if (m?.role !== 'assistant') continue;
    const blocks = Array.isArray(m.content) ? m.content : [];
    const text = blocks.filter(b => b?.type === 'text').map(b => b.text || '').join('');
    if (text.trim()) replies.push(text);
  }
  return replies.at(-1) || '';
}

export function touchPrompt(event) {
  const zone = ZONE_ZH[event?.zone] || String(event?.zone || '身边');
  const action = ACTION_ZH[event?.action] || String(event?.action || '碰了碰');
  return `【桌宠互动】主人在桌面上刚用鼠标${action}你的${zone}。只回一句很短、自然的口语（20个汉字以内），不要括号动作、不要列表、不要使用任何工具；直接输出这一句话。`;
}

export function voicePrompt(text) {
  return `【桌宠互动】主人在桌面上用语音对我说：“${text}”。只回一句很短、自然的口语（30个汉字以内），不要括号动作、不要列表、不要使用任何工具；直接输出这一句话。`;
}

export function apply(ctx, config = {}) {
  if (config.enabled === false) return;
  const cfg = {
    port: 61944,
    sayUrl: 'http://127.0.0.1:61943/say',
    dataDir: join(homedir(), '.dsh', 'huilan-body-data'),
    workspace: join(homedir(), '.dsh', 'huilan-body-data', 'pet-session'),
    agentPreset: 'standard',
    autoCreateSession: true,
    minIntervalMs: 1100,
    replyTimeoutMs: 45000,
    maxReplyChars: 120,
    autoStartSidecars: true,
    electronExe: process.env.HUILAN_BODY_ELECTRON_EXE || join(homedir(), '.dsh', 'huilan-body-app', 'node_modules', 'electron', 'dist', 'electron.exe'),
    petDir: process.env.HUILAN_BODY_PET_DIR || join(homedir(), '.dsh', 'huilan-body-app'),
    ttsPort: 61945,
    ttsUrl: 'http://127.0.0.1:8100',
    // 绑定主会话，覆盖文件留在身体自己的 dataDir。
    bindMainSession: true,
    sessionOverrideFile: join(homedir(), '.dsh', 'huilan-body-data', 'session-override.txt'),
    // 和 dsh-world 同一套作息：睡时收起桌宠、不回声；醒来再放出来。
    followSchedule: true,
    worldFile: join(homedir(), '.dsh', 'worlds', 'default', 'world.json'),
    shellUrl: 'http://127.0.0.1:61943',
    defaultWakeMin: 9 * 60,
    defaultReviewMin: 23 * 60,
    sleepAfterReviewMin: 30,
    scheduleTickMs: 15000,
    scheduleProvider: 'dsh-world',
    followMood: true,
    moodProvider: 'dsh-mood',
    moodFile: join(homedir(), '.dsh', 'dsh-mood.json'),
    moodTickMs: 5000,
    voiceProvider: 'huilan-indexTTS2-8100',
    ...config,
  };
  mkdirSync(cfg.dataDir, { recursive: true });
  mkdirSync(cfg.workspace, { recursive: true });
  // 可切换的接口（作息 / 心情 / 语音）另存一份轻量偏好，改完重启 DSH 也还在。
  // 这是本插件自己的 dataDir，不碰 DSH profile 或外壳的 config.json。
  const interfaceCfgFile = join(cfg.dataDir, 'interfaces.json');
  const INTERFACE_KEYS = ['scheduleProvider', 'worldFile', 'moodProvider', 'moodFile', 'voiceProvider', 'ttsUrl'];
  try {
    const saved = JSON.parse(readFileSync(interfaceCfgFile, 'utf8').replace(/^\uFEFF/, ''));
    if (saved && typeof saved === 'object') {
      if (typeof saved.scheduleProvider === 'string' && PROVIDER_DEFS.schedule[saved.scheduleProvider]) cfg.scheduleProvider = saved.scheduleProvider;
      if (typeof saved.moodProvider === 'string' && PROVIDER_DEFS.mood[saved.moodProvider]) cfg.moodProvider = saved.moodProvider;
      if (typeof saved.voiceProvider === 'string' && VOICE_PROVIDER_DEFS[saved.voiceProvider]) cfg.voiceProvider = saved.voiceProvider;
      for (const k of ['worldFile', 'moodFile', 'ttsUrl']) {
        if (typeof saved[k] === 'string' && saved[k].trim()) cfg[k] = saved[k].trim();
      }
    }
  } catch {}
  const saveInterfaceCfg = () => {
    try {
      const out = {}; for (const k of INTERFACE_KEYS) out[k] = cfg[k];
      writeFileSync(interfaceCfgFile, JSON.stringify(out, null, 2), 'utf8');
    } catch {}
  };
  const logFile = join(cfg.dataDir, 'bridge.log');
  const sidecarLogFile = join(cfg.dataDir, 'sidecar.log');
  const stateFile = join(cfg.dataDir, 'bridge-state.json');
  const log = (...parts) => {
    try { appendFileSync(logFile, new Date().toISOString() + ' ' + parts.join(' ') + '\n'); } catch {}
  };
  const sideLog = (...parts) => {
    try { appendFileSync(sidecarLogFile, new Date().toISOString() + ' ' + parts.join(' ') + '\n'); } catch {}
  };
  const saveState = (extra = {}) => {
    try { writeFileSync(stateFile, JSON.stringify({ agentId, ...extra }, null, 2)); } catch {}
  };
  let savedId = '';
  try { savedId = JSON.parse(readFileSync(stateFile, 'utf8')).agentId || ''; } catch {}

  let agent = null;
  let agentId = cfg.bindMainSession ? null : (savedId || null);
  let creating = null;
  let server = null;
  let closed = false;
  let active = false;
  let generation = 0;
  let lastAccepted = 0;
  let lastReply = null;
  let lastError = null;
  let lastEvent = null;
  let acceptedCount = 0;
  let skippedCount = 0;
  let seenCount = 0;
  let watcherReady = false;
  let watcherBusy = false;
  let watcherTimer = null;
  let scheduleTimer = null;
  let moodTimer = null;
  let scheduleBusy = false;
  let moodBusy = false;
  let moodSyncState = { key: '', lastAppliedAt: null, lastError: null };
  let scheduleOverride = null;
  let manualVisibility = null;
  let scheduleState = {
    sleeping: null, wakeMin: null, sleepMin: null, wake: '', sleep: '',
    hiddenBySchedule: false, lastChange: null, lastError: null,
  };
  const scheduleFile = join(cfg.dataDir, 'schedule-state.json');
  try {
    const saved = JSON.parse(readFileSync(scheduleFile, 'utf8'));
    if (saved && typeof saved === 'object') scheduleState = { ...scheduleState, ...saved };
  } catch {}

  const sleep = (ms) => new Promise(resolve => { const t = setTimeout(resolve, ms); t.unref?.(); });

  const clockMinutes = (text, fallback) => {
    const hit = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? ''));
    return hit === null ? fallback : Number(hit[1]) * 60 + Number(hit[2]);
  };
  const clockLabel = (min) => String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
  const scheduleProviderDef = () => PROVIDER_DEFS.schedule[cfg.scheduleProvider] || PROVIDER_DEFS.schedule['dsh-world'];
  const voiceProviderDef = () => VOICE_PROVIDER_DEFS[cfg.voiceProvider] || VOICE_PROVIDER_DEFS['huilan-indexTTS2-8100'];
  const voiceProviderInfo = (worker) => ({
    ...voiceProviderDef(),
    ok: !!(worker && worker.ok),
    url: cfg.ttsUrl,
    workerPort: cfg.ttsPort,
    workerPid: worker?.pid || null,
    upstream: worker?.upstream || cfg.ttsUrl,
    options: Object.values(VOICE_PROVIDER_DEFS).map(x => ({ id: x.id, label: x.label, description: x.description })),
  });
  const readWorldSchedule = () => {
    try {
      const raw = JSON.parse(readFileSync(cfg.worldFile, 'utf8').replace(/^\uFEFF/, ''));
      return {
        wake: clockMinutes(raw.wakeTime, cfg.defaultWakeMin),
        sleep: Math.min(clockMinutes(raw.reviewTime, cfg.defaultReviewMin) + cfg.sleepAfterReviewMin, 24 * 60 - 1),
        ok: true,
        error: null,
        running: raw.running !== false,
      };
    } catch (error) {
      return {
        wake: cfg.defaultWakeMin,
        sleep: Math.min(cfg.defaultReviewMin + cfg.sleepAfterReviewMin, 24 * 60 - 1),
        ok: false,
        error: String(error?.message || error),
        running: false,
      };
    }
  };
  const asleepAt = (now, schedule) => {
    const minutes = now.getHours() * 60 + now.getMinutes();
    return minutes < schedule.wake || minutes >= schedule.sleep;
  };
  const saveSchedule = () => {
    try { writeFileSync(scheduleFile, JSON.stringify(scheduleState, null, 2)); } catch {}
  };
  const scheduleProviderInfo = () => ({
    ...scheduleProviderDef(),
    ok: scheduleState.providerOk === true,
    file: cfg.worldFile,
    wake: scheduleState.wake,
    sleep: scheduleState.sleep,
    sleeping: scheduleState.sleeping,
    error: scheduleState.providerError || null,
    options: Object.values(PROVIDER_DEFS.schedule).map(x => ({ id: x.id, label: x.label, description: x.description })),
  });
  const publicSchedule = () => ({
    provider: scheduleProviderInfo(),
    sleeping: scheduleState.sleeping, wake: scheduleState.wake, sleep: scheduleState.sleep,
    hiddenBySchedule: scheduleState.hiddenBySchedule, lastChange: scheduleState.lastChange,
    lastError: scheduleState.lastError, override: scheduleOverride, manualVisibility,
  });
  async function getShellVisible() {
    try {
      const res = await fetch(cfg.shellUrl + '/menu-json', { signal: AbortSignal.timeout(1200) });
      if (!res.ok) return null;
      const data = await res.json();
      const label = String(data?.model?.items?.[0]?.label || '');
      if (label === '隐藏') return true;
      if (label === '显示') return false;
      return null;
    } catch { return null; }
  }
  async function setShellVisible(want) {
    const before = await getShellVisible();
    if (before === null) return null;
    if (before === want) return before;
    if (want) {
      const res = await fetch(cfg.shellUrl + '/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(2500) });
      if (!res.ok) return null;
    } else {
      const res = await fetch(cfg.shellUrl + '/hide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(2500) });
      if (!res.ok) return null;
    }
    await sleep(280);
    return await getShellVisible();
  }
  async function manualSetVisible(want, reason = 'manual') {
    const before = await getShellVisible();
    if (before === null) throw new Error('桌宠外壳还没就绪');
    let after = before;
    if (before !== want) {
      after = await setShellVisible(want);
      if (after !== want) throw new Error(want ? '显示桌宠失败' : '隐藏桌宠失败');
    }
    manualVisibility = want ? 'shown' : 'hidden';
    scheduleState.hiddenBySchedule = false;
    saveSchedule();
    log('manual visibility', manualVisibility, 'had=' + before, 'now=' + after, 'reason=' + reason, 'asleep=' + scheduleState.sleeping);
    return { visible: after, manualVisibility, schedule: publicSchedule() };
  }
  async function toggleShellVisible(reason = 'manual') {
    const before = await getShellVisible();
    if (before === null) throw new Error('桌宠外壳还没就绪');
    return manualSetVisible(!before, reason);
  }
  async function applyScheduleState(asleep, reason = 'auto') {
    if (closed || !cfg.followSchedule) return;
    let visible = await getShellVisible();
    if (visible === null) return; // 壳还没就绪或菜单暂时不可读，下一拍再来。
    if (manualVisibility !== null) {
      const want = manualVisibility === 'shown';
      if (visible !== want) {
        visible = await setShellVisible(want);
        if (visible !== want) throw new Error(want ? 'pet show failed' : 'pet hide failed');
      }
      if (scheduleState.sleeping !== asleep) {
        scheduleState.sleeping = asleep;
        scheduleState.lastChange = new Date().toISOString();
        log('schedule', asleep ? 'asleep' : 'awake', 'reason=' + reason, 'manual=' + manualVisibility);
      }
      saveSchedule();
      return;
    }
    if (asleep) {
      if (visible) {
        visible = await setShellVisible(false);
        if (visible !== false) throw new Error('pet hide failed');
      }
      scheduleState.hiddenBySchedule = true;
    } else if (scheduleState.hiddenBySchedule) {
      if (!visible) {
        visible = await setShellVisible(true);
        if (visible !== true) throw new Error('pet show failed');
      }
      scheduleState.hiddenBySchedule = false;
    }
    if (scheduleState.sleeping !== asleep) {
      scheduleState.sleeping = asleep;
      scheduleState.lastChange = new Date().toISOString();
      log('schedule', asleep ? 'asleep' : 'awake', 'reason=' + reason,
        'wake=' + clockLabel(scheduleState.wakeMin) + ' sleep=' + clockLabel(scheduleState.sleepMin),
        'visible=' + visible, 'hiddenBySchedule=' + scheduleState.hiddenBySchedule);
    } else {
      saveSchedule();
    }
  }
  async function runScheduleTick() {
    if (!cfg.followSchedule || closed || scheduleBusy) return;
    scheduleBusy = true;
    try {
      const schedule = readWorldSchedule();
      scheduleState.wakeMin = schedule.wake;
      scheduleState.sleepMin = schedule.sleep;
      scheduleState.wake = clockLabel(schedule.wake);
      scheduleState.sleep = clockLabel(schedule.sleep);
      scheduleState.providerOk = schedule.ok;
      scheduleState.providerError = schedule.error || null;
      const asleep = scheduleOverride === null ? asleepAt(new Date(), schedule) : scheduleOverride;
      if (scheduleState.sleeping !== null && scheduleState.sleeping !== asleep) {
        // 到了睡/醒的边界，手动显隐让位给作息；醒来时一定要把她叫出来。
        manualVisibility = null;
        if (!asleep) scheduleState.hiddenBySchedule = true;
      }
      await applyScheduleState(asleep, scheduleOverride === null ? 'auto' : 'test');
      scheduleState.lastError = null;
      saveSchedule();
    } catch (error) {
      scheduleState.lastError = String(error?.message || error);
      log('schedule error', error?.stack || String(error));
      saveSchedule();
    } finally {
      scheduleBusy = false;
    }
  }
  const sleepingNow = () => scheduleState.sleeping === true;

  // ── 心情接口：从 dsh-mood 读当前心情，映射成身体的 15 种表现 ─────────────
  const moodProviderDef = () => PROVIDER_DEFS.mood[cfg.moodProvider] || PROVIDER_DEFS.mood['dsh-mood'];
  function readMoodProvider() {
    const provider = { ...moodProviderDef(), file: cfg.moodFile, ok: false, error: null };
    try {
      const raw = JSON.parse(readFileSync(cfg.moodFile, 'utf8').replace(/^\uFEFF/, ''));
      const current = String(raw.current || '').trim();
      if (!current) throw new Error('心情插件状态里没有 current');
      const bodyMood = MOOD_TO_BODY[current] || 'neutral';
      const rawScore = Number(raw.values?.[current]);
      const score = Number.isFinite(rawScore) ? Math.round(rawScore * 10) / 10 : null;
      const intensity = Number.isFinite(rawScore) ? Math.max(0.25, Math.min(0.95, rawScore / 100)) : 0.6;
      return {
        provider: { ...provider, ok: true },
        ok: true,
        current,
        label: DSH_MOOD_ZH[current] || current,
        bodyMood,
        bodyLabel: BODY_MOOD_ZH[bodyMood] || bodyMood,
        intensity,
        score,
        lastSwitchAt: raw.lastSwitchAt ?? null,
        updatedAt: raw.updatedAt ?? null,
        error: null,
      };
    } catch (error) {
      const message = String(error?.message || error);
      return {
        provider: { ...provider, error: message }, ok: false, current: '', label: '',
        bodyMood: '', bodyLabel: '', intensity: null, score: null, lastSwitchAt: null, updatedAt: null, error: message,
      };
    }
  }
  function publicMoodStatus() {
    const mood = readMoodProvider();
    let enabled = true;
    try { enabled = readPetCfg().autoMood !== false; } catch {}
    return {
      ...mood,
      provider: {
        ...(mood.provider || {}),
        options: Object.values(PROVIDER_DEFS.mood).map(x => ({ id: x.id, label: x.label, description: x.description })),
      },
      enabled,
      applied: enabled && mood.ok && !!moodSyncState.lastAppliedAt && moodSyncState.key === (mood.current + '|' + (mood.lastSwitchAt ?? '')),
      appliedAt: moodSyncState.lastAppliedAt,
      lastError: moodSyncState.lastError || mood.error || null,
    };
  }
  async function applyMoodFromProvider(reason = 'poll', force = false) {
    if (!cfg.followMood || closed || moodBusy) return null;
    let enabled = true;
    try { enabled = readPetCfg().autoMood !== false; } catch {}
    const mood = readMoodProvider();
    if (!mood.ok || !enabled || sleepingNow()) {
      if (!mood.ok) moodSyncState.lastError = mood.error;
      return { ...mood, enabled, applied: false, deferred: sleepingNow() ? 'asleep' : null };
    }
    const key = mood.current + '|' + (mood.lastSwitchAt ?? '');
    if (!force && key === moodSyncState.key) {
      return { ...mood, enabled, applied: true, cached: true, appliedAt: moodSyncState.lastAppliedAt };
    }
    moodBusy = true;
    try {
      const r = await petHttp('POST', '/mood', { emotion: mood.bodyMood, intensity: mood.intensity }, 6000);
      if (r.ok && r.data?.ok !== false) {
        moodSyncState = { key, lastAppliedAt: new Date().toISOString(), lastError: null };
        log('mood sync', JSON.stringify({
          provider: mood.provider.id, current: mood.current, label: mood.label,
          bodyMood: mood.bodyMood, bodyLabel: mood.bodyLabel,
          intensity: Number(mood.intensity.toFixed(2)), reason,
        }));
        return { ...mood, enabled, applied: true, appliedAt: moodSyncState.lastAppliedAt };
      }
      moodSyncState.lastError = r.error || (r.data?.error ? String(r.data.error) : ('HTTP ' + r.status));
    } catch (error) {
      moodSyncState.lastError = String(error?.message || error);
    } finally {
      moodBusy = false;
    }
    return { ...mood, enabled, applied: false, lastError: moodSyncState.lastError };
  }
  function pickBodyMood(fallback = 'happy') {
    let enabled = true;
    try { enabled = readPetCfg().autoMood !== false; } catch {}
    if (!enabled) return { emotion: fallback, intensity: undefined, source: 'local', mood: null, moodLabel: null };
    const mood = readMoodProvider();
    if (!mood.ok) return { emotion: fallback, intensity: undefined, source: 'local', mood: null, moodLabel: null, error: mood.error };
    return {
      emotion: mood.bodyMood, intensity: mood.intensity, source: mood.provider?.id || 'dsh-mood',
      mood: mood.current, moodLabel: mood.label, bodyLabel: mood.bodyLabel,
    };
  }

  async function probeJson(url, timeout = 900) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
      if (!res.ok) return null;
      const data = await res.json();
      return data && typeof data === 'object' ? data : null;
    } catch { return null; }
  }

  const ownedSidecars = new Map(); // kind -> { pid, child?, adopted? }
  function pidAlive(pid) {
    if (!(pid > 0)) return false;
    try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
  }
  function killPidTree(pid) {
    if (!(pid > 0) || pid === process.pid) return;
    try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch {}
  }
  function spawnSidecar(kind, exe, args, cwd, env) {
    try {
      const child = spawn(exe, args, { cwd, detached: true, stdio: 'ignore', windowsHide: true, env });
      const entry = { pid: child.pid || null, child, adopted: false };
      ownedSidecars.set(kind, entry);
      child.on('error', error => {
        if (ownedSidecars.get(kind)?.child === child) ownedSidecars.delete(kind);
        sideLog(kind, 'child error', error?.message || String(error));
      });
      child.on('exit', (code, signal) => {
        if (ownedSidecars.get(kind)?.child === child) ownedSidecars.delete(kind);
        sideLog(kind, 'exited pid=' + child.pid, 'code=' + code, 'signal=' + signal);
      });
      child.unref();
      sideLog(kind, 'spawned pid=' + child.pid, 'exe=' + exe, 'args=' + args.join(' '));
      return entry;
    } catch (error) {
      sideLog(kind, 'spawn failed', error?.stack || String(error));
      return null;
    }
  }
  async function stopSidecarPid(kind, pid, baseUrl, timeoutMs = 5000) {
    if (!(pid > 0) || pid === process.pid) return true;
    if (pidAlive(pid)) {
      try {
        await fetch(baseUrl + '/shutdown', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(1500) }).catch(() => {});
      } catch {}
      const deadline = Date.now() + timeoutMs;
      while (pidAlive(pid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 150));
    }
    if (pidAlive(pid)) {
      sideLog(kind, 'shutdown timeout -> taskkill pid=' + pid);
      killPidTree(pid);
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    const ok = !pidAlive(pid);
    sideLog(kind, ok ? 'stopped pid=' + pid : 'STOP FAILED pid=' + pid);
    for (const [entryKind, entry] of [...ownedSidecars.entries()]) {
      if (entry.pid === pid) ownedSidecars.delete(entryKind);
    }
    return ok;
  }
  async function stopOwnedSidecars(reason = 'stop') {
    const entries = [...ownedSidecars.entries()];
    for (const [kind, entry] of entries) {
      if (!(entry.pid > 0)) { ownedSidecars.delete(kind); continue; }
      const baseUrl = kind === 'tts' ? `http://127.0.0.1:${cfg.ttsPort}` : cfg.shellUrl;
      sideLog(kind, 'stopping owned pid=' + entry.pid, 'reason=' + reason, 'adopted=' + !!entry.adopted);
      await stopSidecarPid(kind, entry.pid, baseUrl, entry.child ? 5000 : 3500);
    }
    ownedSidecars.clear();
  }

  let startingSidecars = null;
  async function ensureSidecars() {
    if (!cfg.autoStartSidecars) { sideLog('autostart disabled'); return; }
    if (startingSidecars) return startingSidecars;
    startingSidecars = (async () => {
      const ttsHealth = `http://127.0.0.1:${cfg.ttsPort}/health`;
      const shellStatus = 'http://127.0.0.1:61943/status';
      let tts = await probeJson(ttsHealth, 700);
      if (tts?.ok && Number(tts.parentPid) !== process.pid) {
        sideLog('tts stale pid=' + tts.pid, 'parentPid=' + tts.parentPid, 'want=' + process.pid, '-> replace');
        await stopSidecarPid('tts', Number(tts.pid), `http://127.0.0.1:${cfg.ttsPort}`, 3500);
        tts = null;
      }
      if (tts?.ok) {
        ownedSidecars.set('tts', { pid: Number(tts.pid), adopted: true });
        sideLog('tts already running pid=' + (tts.pid || '?'), 'engine=' + (tts.engine || '?'), 'parent=ok');
      } else {
        const env = {
          ...process.env,
          WHALE_PET_DATA: cfg.dataDir,
          WHALE_TTS_PORT: String(cfg.ttsPort),
          HUILAN_TTS_URL: cfg.ttsUrl,
          WHALE_PET_PARENT_PID: String(process.pid),
          ELECTRON_RUN_AS_NODE: '1',
        };
        delete env.ELECTRON_NO_ATTACH_CONSOLE;
        spawnSidecar('tts', cfg.electronExe, [join(cfg.petDir, 'tools', 'tts-worker.mjs'), '--parent-pid=' + process.pid], cfg.petDir, env);
        for (let i = 0; i < 30; i++) {
          await sleep(300);
          tts = await probeJson(ttsHealth, 700);
          if (tts?.ok) break;
        }
        if (!tts?.ok) { sideLog('tts FAILED: port ' + cfg.ttsPort + ' not healthy after spawn'); return; }
        sideLog('tts ready pid=' + (tts.pid || '?'), 'engine=' + (tts.engine || '?'), 'parentPid=' + tts.parentPid);
      }

      let shell = await probeJson(shellStatus, 900);
      if (shell?.ok && Number(shell.parentPid) !== process.pid) {
        sideLog('shell stale pid=' + shell.pid, 'parentPid=' + shell.parentPid, 'want=' + process.pid, '-> replace');
        await stopSidecarPid('shell', Number(shell.pid), cfg.shellUrl, 4000);
        shell = null;
      }
      if (shell?.ok) {
        ownedSidecars.set('shell', { pid: Number(shell.pid), adopted: true });
        sideLog('shell already running pid=' + (shell.pid || '?'), 'version=' + (shell.version || '?'), 'parent=ok');
        return;
      }
      const env = {
        ...process.env,
        WHALE_PET_DATA: cfg.dataDir,
        WHALE_PET_PARENT_PID: String(process.pid),
        // tools/tts-voice.mjs 把 WHALE_TTS_URL 当作“本地 worker”地址（默认 61945），
        // 不是 8100 上游；上游地址由 worker 自己从 HUILAN_TTS_URL 读。
        WHALE_TTS_URL: `http://127.0.0.1:${cfg.ttsPort}`,
        HUILAN_TTS_URL: cfg.ttsUrl,
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_NO_ATTACH_CONSOLE;
      spawnSidecar('shell', cfg.electronExe, [cfg.petDir, '--parent-pid=' + process.pid], cfg.petDir, env);
      for (let i = 0; i < 50; i++) {
        await sleep(400);
        shell = await probeJson(shellStatus, 900);
        if (shell?.ok) break;
      }
      if (shell?.ok) {
        sideLog('shell ready pid=' + (shell.pid || '?'), 'version=' + (shell.version || '?'), 'parentPid=' + shell.parentPid);
      } else {
        sideLog('shell FAILED: port 61943 not healthy after spawn');
      }
    })().catch(error => sideLog('ensureSidecars failed', error?.stack || String(error)))
      .finally(() => { startingSidecars = null; });
    return startingSidecars;
  }

  function agentOptions() {
    const defaults = ctx.get('agentDefaultModel')?.currentSelection?.();
    if (!defaults) return {};
    return {
      provider: defaults.provider,
      model: defaults.model,
      ...(defaults.reasoningEffort === undefined ? {} : { reasoningEffort: defaults.reasoningEffort }),
    };
  }

  async function presetSetup() {
    const presets = ctx.get('agentPresets');
    if (!presets) return { presetId: undefined, setup: undefined };
    const resolved = await presets.resolve(cfg.agentPreset || undefined);
    return {
      presetId: resolved.id,
      setup: async (agentCtx) => { await presets.mount(agentCtx, resolved.id); },
    };
  }

  function readBoundMainId() {
    try {
      const fromFile = readFileSync(cfg.sessionOverrideFile, 'utf8').trim();
      if (fromFile) return fromFile;
    } catch {}
    return String(cfg.sessionId || process.env.DSH_SESSION_ID || '').trim();
  }

  // ── 会话桥：给外壳右键菜单、设置页、DSH 工具和外部 API 共用的一份真源 ──
  const PET_API_COMMANDS = ['speak', 'show_message', 'perform', 'mood', 'action', 'pet', 'show', 'hide', 'stockings', 'chat', 'stop'];
  const PET_EXPRESSIONS = ['happy', 'shy', 'excited', 'thinking', 'sleepy', 'proud', 'sad', 'annoyed', 'surprised', 'greeting', 'playful', 'neutral', 'flustered', 'confused', 'pout'];
  const PET_CLICK_ACTIONS = ['touch', 'pet', 'pinch', 'scratch', 'poke', 'pat', 'nip', 'kiss', 'lick', 'suck', 'rub'];
  const integrationTokenFile = join(cfg.dataDir, 'integration-token');
  function getIntegrationToken() {
    try {
      const old = readFileSync(integrationTokenFile, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(old)) return old;
    } catch {}
    const token = randomBytes(32).toString('hex');
    writeFileSync(integrationTokenFile, token + '\n', { encoding: 'utf8', mode: 0o600 });
    sideLog('integration token created at ' + integrationTokenFile);
    return token;
  }
  function apiAuthorized(req) {
    const token = getIntegrationToken();
    const raw = String(req.headers?.authorization || '');
    const got = raw.toLowerCase().startsWith('bearer ') ? raw.slice(7).trim() : '';
    if (!got || got.length !== token.length) return false;
    try { return timingSafeEqual(Buffer.from(got), Buffer.from(token)); } catch { return false; }
  }
  function errorText(error) {
    if (typeof error === 'string') return error;
    return String(error?.message || error?.code || JSON.stringify(error) || 'unknown error');
  }
  async function listDshSessions() {
    const sc = typeof ctx.get === 'function' ? ctx.get('sessionController') : null;
    if (!sc || typeof sc.list !== 'function') throw new Error('sessionController 服务不可用（DSH 版本接口可能变了）');
    const res = await sc.list({}, AbortSignal.timeout(5000));
    const items = [];
    const workspaceRegistry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : null;
    const archived = new Set((workspaceRegistry?.archivedSessionIds || []).map(String));
    let archivedFiltered = 0;
    for (const row of Array.isArray(res?.items) ? res.items : []) {
      if (!row || typeof row.sessionId !== 'string') continue;
      if (row.blank || row.parentSessionId) continue;
      if (archived.has(row.sessionId)) { archivedFiltered++; continue; }
      const pv = row.projections?.values || {};
      const title = String(pv.title || '').trim() || '(未命名会话)';
      items.push({
        id: row.sessionId,
        title,
        agentPreset: pv.agentPreset || null,
        running: !!row.running,
        agentAvailable: !!row.agentAvailable,
        updatedAt: Number(row.updatedAt) || 0,
        cwd: row.cwd || '',
        current: row.sessionId === (cfg.bindMainSession ? readBoundMainId() : agentId),
      });
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    const current = cfg.bindMainSession ? readBoundMainId() : (agentId || '');
    const shown = items.slice(0, 30);
    if (current && !shown.some(x => x.id === current)) {
      const me = items.find(x => x.id === current);
      if (me) shown.push(me);
    }
    return { ok: true, items: shown, total: items.length, current, archivedFiltered, workspace: { title: 'DSH 会话' } };
  }
  function attachBoundAgent(target, id, why) {
    if (!target) return null;
    generation++;
    active = false;
    watcherBusy = false;
    agent = target;
    agentId = id;
    lastError = null;
    try {
      seenCount = target.session.deriveMessages().length;
      watcherReady = true;
    } catch (error) {
      watcherReady = false;
      seenCount = 0;
      log('bound session init messages failed', error?.message || error);
    }
    log(why, id, 'status=' + target.status, 'messages=' + seenCount);
    saveState({ boundAt: new Date().toISOString(), mode: cfg.bindMainSession ? 'main' : 'dedicated', selectedBy: why });
    return target;
  }
  let resolvingMain = null;
  let mainRetryAt = 0;
  async function resolveMainAgent(wantId) {
    const live = ctx.agents.get(wantId);
    if (live) return live;
    const sc = typeof ctx.get === 'function' ? ctx.get('sessionController') : null;
    if (sc && typeof sc.resolveAgent === 'function') {
      const result = await sc.resolveAgent(wantId);
      if (result && result.error) throw new Error('resolve failed: ' + errorText(result.error));
      const resolved = result?.agent || (ctx.agents.get(wantId) ?? null);
      if (resolved) return resolved;
    }
    if (typeof ctx.agents.resume === 'function') {
      const { presetId, setup } = await presetSetup();
      const handle = await ctx.agents.resume({ resumeSessionId: wantId, agentOptions: agentOptions(), ...(setup ? { setup } : {}) });
      const resumed = handle?.agent ?? handle;
      if (resumed) { log('resumed bound main', wantId, 'preset=' + presetId, 'status=' + resumed.status); return resumed; }
    }
    return null;
  }
  let selectingSession = null;
  async function selectDshSession(sessionId) {
    const id = String(sessionId || '').trim();
    if (!id) { const error = new Error('缺 sessionId'); error.statusCode = 400; throw error; }
    if (selectingSession) {
      const error = new Error('上一次切换还没完成'); error.statusCode = 409; throw error;
    }
    selectingSession = (async () => {
      const listed = await listDshSessions();
      const found = listed.items.find(x => x.id === id);
      if (!found) { const error = new Error('会话不存在、已归档或不可见'); error.statusCode = 404; throw error; }
      if (cfg.bindMainSession) {
        mkdirSync(join(cfg.sessionOverrideFile, '..'), { recursive: true });
        writeFileSync(cfg.sessionOverrideFile, id + '\n', 'utf8');
      }
      const oldId = agentId;
      if (oldId && oldId !== id) generation++;
      const live = ctx.agents.get(id);
      if (live) attachBoundAgent(live, id, 'selected');
      else {
        // 冷会话先切绑定再在后台唤醒，别把外壳菜单的 4 秒请求超时卡死。
        generation++;
        active = false;
        watcherBusy = false;
        agent = null;
        agentId = id;
        watcherReady = false;
        seenCount = 0;
        lastError = null;
        const token = ++generation;
        const wake = (async () => {
          try {
            const target = await resolveMainAgent(id);
            if (!target){ const e = new Error('会话无法唤醒'); e.statusCode = 409; throw e; }
            if (generation !== token || agentId !== id) return;
            attachBoundAgent(target, id, 'selected-cold');
            saveState({ selectedAt: new Date().toISOString(), mode: cfg.bindMainSession ? 'main' : 'dedicated' });
          } catch (error) {
            if (agentId === id) { lastError = 'selected session wake failed: ' + errorText(error); }
            log('select wake failed', id, error?.stack || String(error));
          }
        })();
        await Promise.race([wake, sleep(1800)]);
      }
      const after = await listDshSessions().catch(() => listed);
      const title = found.title;
      log('selected', id, JSON.stringify(title));
      return { ok: true, id, current: id, title, sessions: after };
    })().finally(() => { selectingSession = null; });
    return selectingSession;
  }

  async function ensureAgent() {
    if (closed) return null;
    if (cfg.bindMainSession) {
      const wantId = readBoundMainId();
      if (!wantId) {
        if (lastError !== 'main session is not configured') log('main session is not configured');
        lastError = 'main session is not configured';
        return null;
      }
      const live = ctx.agents.get(wantId);
      if (live) {
        if (agentId !== wantId || agent !== live) attachBoundAgent(live, wantId, 'bound main');
        return live;
      }
      if (resolvingMain) return resolvingMain;
      if (Date.now() < mainRetryAt) return null;
      mainRetryAt = Date.now() + 5000;
      resolvingMain = (async () => {
        try {
          const target = await resolveMainAgent(wantId);
          if (!target) throw new Error('会话无法唤醒');
          if (readBoundMainId() !== wantId) return null;
          return attachBoundAgent(target, wantId, 'bound main-resolved');
        } catch (error) {
          lastError = 'bound session not live or resolvable: ' + wantId + ' (' + errorText(error) + ')';
          log('bound session resolve failed:', error?.stack || error);
          return null;
        } finally {
          resolvingMain = null;
        }
      })();
      return resolvingMain;
    }
    if (agentId) {
      const live = ctx.agents.get(agentId);
      if (live) { agent = live; return live; }
    }
    if (creating) return creating;
    creating = (async () => {
      const { presetId, setup } = await presetSetup();
      const options = agentOptions();
      if (agentId && cfg.autoCreateSession !== false) {
        try {
          const handle = await ctx.agents.resume({ resumeSessionId: agentId, agentOptions: options, setup });
          agent = handle?.agent ?? handle;
          log('resumed', agentId, 'preset=' + presetId, 'status=' + agent?.status);
          if (agent) return agent;
        } catch (error) {
          log('resume failed, will create fresh:', error?.message || String(error));
        }
      }
      if (cfg.autoCreateSession === false) return null;
      const id = 'session-' + randomUUID();
      const handle = await ctx.agents.create({
        sessionId: id,
        agentOptions: options,
        meta: { cwd: cfg.workspace, ...(presetId ? { agentPreset: presetId } : {}) },
        ...(setup ? { setup } : {}),
      });
      agent = handle?.agent ?? handle;
      agentId = id;
      saveState({ createdAt: new Date().toISOString(), model: options });
      log('created', id, 'preset=' + presetId, 'model=' + JSON.stringify(options), 'status=' + agent?.status);
      return agent;
    })().catch(error => {
      lastError = String(error?.message || error);
      log('ensureAgent failed:', error?.stack || error);
      return null;
    }).finally(() => { creating = null; });
    return creating;
  }

  async function awaitReply(target, before, version) {
    const deadline = Date.now() + cfg.replyTimeoutMs;
    while (Date.now() < deadline && !closed && version === generation && active) {
      let messages = [];
      try { messages = target.session.deriveMessages(); } catch (error) { log('deriveMessages failed', error?.message || error); }
      const reply = visibleReply(messages, before);
      if (reply && target.status === 'idle' && messages.length > before) return reply;
      await sleep(180);
    }
    return '';
  }

  async function callSay(body) {
    if (sleepingNow()) {
      log('say skipped: asleep');
      return null;
    }
    let last;
    for (let attempt = 0; attempt < 4 && !closed; attempt++) {
      try {
        const res = await fetch(cfg.sayUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(12000),
        });
        const text = await res.text();
        let json; try { json = JSON.parse(text); } catch { json = text; }
        log('say attempt', attempt + 1, 'status', res.status, JSON.stringify(json).slice(0, 300));
        if (res.ok && !(json && json.busy)) {
          lastError = null;
          return json;
        }
        last = new Error('say status ' + res.status);
      } catch (error) {
        last = error;
        log('say attempt', attempt + 1, 'failed', error?.message || String(error));
      }
      await sleep(500 + attempt * 350);
    }
    lastError = 'say failed: ' + (last?.message || 'unknown');
    return null;
  }

  async function produceReply(event, target, before, version) {
    let text = '';
    try {
      const raw = await awaitReply(target, before, version);
      if (raw) text = clampReply(raw, cfg.maxReplyChars);
      if (!text) {
        lastError = 'reply timeout or empty';
        text = '嗯…';
        log('fallback empty reply event seq=' + event.seq);
      }
    } catch (error) {
      lastError = String(error?.message || error);
      text = '嗯…';
      log('reply failed', error?.stack || error);
    }
    if (closed || version !== generation) return;
    try {
      seenCount = target.session.deriveMessages().length;
      watcherReady = true;
    } catch {}
    active = false;
    const gentle = ['face', 'head', 'hair'].includes(event.zone);
    const localEmotion = event.zone === 'voice' ? 'happy' : (gentle ? 'shy' : (event.zone === 'foot' || event.zone === 'feet' ? 'surprised' : 'happy'));
    const picked = pickBodyMood(localEmotion);
    const emotion = picked.emotion;
    const ms = Math.max(5500, Math.min(16000, 2200 + text.length * 260));
    lastReply = {
      text, at: new Date().toISOString(), event, emotion, ms, raw: !text.startsWith('嗯'),
      emotionSource: picked.source, sourceMood: picked.mood || null, sourceMoodLabel: picked.moodLabel || null,
    };
    log('reply', JSON.stringify(lastReply));
    if (sleepingNow()) {
      log('reply voice suppressed: asleep');
      saveState({ lastReply, lastError, agentId });
      return;
    }
    await callSay({ text, voice: true, early: true, emotion, ms });
    saveState({ lastReply, lastError, agentId });
  }

  function replyJson(res, status, body) {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data) });
    res.end(data);
  }

  async function readBody(req, limit = 64 * 1024) {
    let size = 0; const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error('body too large');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  }

  function liveAgent() {
    if (!agentId) return null;
    const live = ctx.agents.get(agentId);
    if (!live) return null;
    agent = live;
    return live;
  }

  async function speakAsPet(text, event, fallbackEmotion = 'happy') {
    const clean = clampReply(text, cfg.maxReplyChars);
    if (!clean || sleepingNow()) {
      if (clean) log('echo suppressed: asleep');
      return;
    }
    const picked = pickBodyMood(fallbackEmotion);
    const emotion = picked.emotion;
    const ms = Math.max(5500, Math.min(16000, 2200 + clean.length * 260));
    const reply = {
      text: clean, at: new Date().toISOString(), event, emotion, ms, raw: !clean.startsWith('嗯'),
      emotionSource: picked.source, sourceMood: picked.mood || null, sourceMoodLabel: picked.moodLabel || null,
    };
    lastReply = reply;
    log('reply', JSON.stringify(reply));
    await callSay({ text: clean, voice: true, early: true, emotion, ms });
    saveState({ lastReply, lastError, agentId });
  }

  function messageText(message) {
    const blocks = Array.isArray(message?.content) ? message.content : [];
    return blocks.filter(b => b?.type === 'text').map(b => b.text || '').join('');
  }

  // 主人手动在桌宠会话里打字，或用语音转写后投进来：回复同样要回到桌宠气泡和嘴里。
  async function echoNewTurn(target) {
    if (watcherBusy || closed) return;
    let messages;
    try { messages = target.session.deriveMessages(); } catch { return; }
    if (!watcherReady) {
      watcherReady = true;
      seenCount = messages.length;
      return;
    }
    if (messages.length <= seenCount || active || target.status !== 'idle') return;
    let raw = '';
    for (const message of messages.slice(seenCount)) {
      if (message?.role === 'assistant') {
        const text = messageText(message);
        if (text.trim()) raw = text;
      }
    }
    seenCount = messages.length;
    if (!raw.trim()) return;
    watcherBusy = true;
    try {
      await speakAsPet(raw, { zone: 'chat', action: 'message' }, 'happy');
    } finally {
      watcherBusy = false;
    }
  }

  async function onListen(req, res) {
    let body;
    try { body = await readBody(req, 30 * 1024 * 1024); } catch { return replyJson(res, 400, { ok: false, error: 'bad json or too large' }); }
    try {
      const b64 = String(body.audio || '');
      if (!b64) return replyJson(res, 400, { ok: false, error: 'empty audio' });
      if (b64.startsWith('data:')) return replyJson(res, 400, { ok: false, error: 'data URL prefix is not allowed' });
      const audio = Buffer.from(b64, 'base64');
      if (audio.length < 400) return replyJson(res, 400, { ok: false, error: 'audio too short' });
      const stt = typeof ctx.get === 'function' ? ctx.get('speechToText') : undefined;
      if (!stt) {
        lastError = 'speechToText service is not available';
        log('listen failed: speechToText service not available');
        return replyJson(res, 503, { ok: false, error: 'speechToText service not available' });
      }
      const snap = stt.snapshot();
      const sel = (snap && snap.selection) || {};
      if (!sel.providerId) {
        lastError = 'no speech provider selected';
        log('listen failed: no speech provider selected');
        return replyJson(res, 503, { ok: false, error: 'no speech provider selected' });
      }
      const spec = stt.resolve({ audio, providerId: sel.providerId, language: sel.language });
      const started = Date.now();
      const tr = await stt.transcribe(spec, AbortSignal.timeout(60000));
      const ms = Date.now() - started;
      const text = String((tr && tr.text) || '').trim();
      if (!text) return replyJson(res, 200, { ok: false, error: 'empty transcript', ms });
      if (sleepingNow()) {
        skippedCount++;
        log('listen skipped asleep', JSON.stringify({ text, ms }));
        return replyJson(res, 200, { ok: false, skipped: 'asleep', text, ms });
      }
      const target = liveAgent();
      if (!target) return replyJson(res, 200, { ok: false, skipped: 'not-ready', text, ms });
      const now = Date.now();
      if (active || target.status !== 'idle' || now - lastAccepted < cfg.minIntervalMs) {
        skippedCount++;
        log('listen skipped busy', JSON.stringify({ text, ms }));
        return replyJson(res, 200, { ok: false, skipped: 'busy', text, ms });
      }
      lastAccepted = now;
      active = true;
      acceptedCount++;
      const version = ++generation;
      let before = 0;
      try {
        before = target.session.deriveMessages().length;
        const message = {
          id: randomUUID(), role: 'user', source: { kind: 'user' },
          content: [{ type: 'text', text: voicePrompt(text) }],
        };
        target.followup(message);
        const event = { zone: 'voice', action: 'said', seq: 'voice', text };
        lastEvent = event;
        log('listen accepted', JSON.stringify({ text, ms }), 'before=' + before, 'status=' + target.status);
        replyJson(res, 200, { ok: true, text, ms, accepted: true });
        void produceReply(event, target, before, version);
      } catch (error) {
        active = false;
        lastError = String(error?.message || error);
        log('listen followup failed', error?.stack || error);
        return replyJson(res, 500, { ok: false, error: 'followup failed' });
      }
    } catch (error) {
      lastError = String(error?.message || error);
      log('listen failed', error?.stack || error);
      return replyJson(res, 500, { ok: false, error: lastError });
    }
  }

  async function onEvent(req, res) {
    let event;
    try { event = await readBody(req); } catch (error) { return replyJson(res, 400, { ok: false, error: 'bad json' }); }
    lastEvent = event;
    if (sleepingNow()) {
      skippedCount++;
      log('skip asleep', JSON.stringify(event));
      return replyJson(res, 200, { ok: false, skipped: 'asleep' });
    }
    const target = liveAgent();
    const now = Date.now();
    if (!target) {
      skippedCount++;
      log('skip not-ready', JSON.stringify(event));
      return replyJson(res, 200, { ok: false, skipped: 'not-ready' });
    }
    if (active || target.status !== 'idle') {
      skippedCount++;
      log('skip busy', 'active=' + active, 'status=' + target.status);
      return replyJson(res, 200, { ok: false, skipped: 'busy' });
    }
    if (now - lastAccepted < cfg.minIntervalMs) {
      skippedCount++;
      log('skip cooldown', now - lastAccepted);
      return replyJson(res, 200, { ok: false, skipped: 'cooldown' });
    }
    lastAccepted = now;
    active = true;
    acceptedCount++;
    const version = ++generation;
    let before = 0;
    try {
      before = target.session.deriveMessages().length;
      const message = {
        id: randomUUID(), role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: touchPrompt(event) }],
      };
      target.followup(message);
      log('accepted', JSON.stringify(event), 'before=' + before, 'status=' + target.status);
      replyJson(res, 200, { ok: true, accepted: true, zone: event.zone, action: event.action });
    } catch (error) {
      active = false;
      lastError = String(error?.message || error);
      log('followup failed', error?.stack || error);
      return replyJson(res, 500, { ok: false, error: 'followup failed' });
    }
    void produceReply(event, target, before, version);
  }

  // ── 仿鲸伴的本地 HTTP API：`/v1/commands` + Bearer token ───────────────
  // token 在 <dataDir>/integration-token，只监听 127.0.0.1:61944。
  function apiError(message, statusCode = 400) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
  }
  function apiString(value, label, min = 1, max = 2000) {
    if (typeof value !== 'string') throw apiError(label + ' 必须是字符串');
    const text = value.trim();
    if (text.length < min) throw apiError('缺 ' + label);
    if (text.length > max) throw apiError(label + ' 太长（最多 ' + max + ' 字）');
    return text;
  }
  async function apiCapabilities() {
    const shell = await petHttp('GET', '/status', undefined, 1500);
    const s = shell.ok ? shell.data : null;
    const boundId = agentId || (cfg.bindMainSession ? readBoundMainId() : '');
    let boundTitle = '';
    try { boundTitle = (await listDshSessions()).items.find(x => x.id === boundId)?.title || ''; } catch {}
    return {
      ok: true, name: 'huilan-pet', protocol: 'huilan-pet-v1',
      commands: PET_API_COMMANDS,
      moods: Array.isArray(s?.moods) ? s.moods : [],
      actions: PET_CLICK_ACTIONS, expressions: PET_EXPRESSIONS,
      stockings: { interaction: 'left-mouse + left-alt drag on stocking cuff', ops: ['state', 'reset', 'on', 'off', 'progress'] },
      voice: { ...voiceProviderInfo(null), engine: 'huilan-indexTTS2-8100', upstreamPort: 8100, workerPort: cfg.ttsPort, customOnly: true },
      providers: { schedule: scheduleProviderInfo(), mood: publicMoodStatus(), voice: voiceProviderInfo(null) },
      model: s?.profile || null,
      binding: { mode: cfg.bindMainSession ? 'main' : 'dedicated', sessionId: boundId, title: boundTitle, linked: !!liveAgent() },
      dshTool: 'huilan_pet', api: { base: '/v1', auth: 'Authorization: Bearer <token>', tokenFile: integrationTokenFile },
      docs: { commands: { speak: '/v1/commands', show_message: '/v1/commands', chat: '/v1/commands', state: '/v1/state', sessions: '/v1/sessions' }, example: { command: 'speak', text: '把碗放窗边，洗手吃饭。' } },
    };
  }
  async function apiState() {
    const [caps, shell, worker] = await Promise.all([
      apiCapabilities(),
      petHttp('GET', '/status', undefined, 1500),
      probeJson(`http://127.0.0.1:${cfg.ttsPort}/health`, 1200),
    ]);
    const live = liveAgent();
    const s = shell.ok ? shell.data : null;
    return {
      ...caps,
      ready: !!live,
      session: {
        ...caps.binding,
        dshStatus: live ? live.status ?? null : null,
        active, watcherBusy, doneCount: acceptedCount, skipped: skippedCount,
        lastEvent, lastReply, lastError,
      },
      shell: s ? { ok: true, pid: s.pid, visible: await getShellVisible(), fps: s.fps, voicing: s.voicing, lastSay: s.lastSay, interactive: s.interactive, bridge: s.bridge, voice: s.voice } : { ok: false, error: shell.error || ('HTTP ' + shell.status) },
      worker: worker || { ok: false },
    };
  }
  async function apiCommand(command, body) {
    if (command === 'say') command = 'speak';
    if (command === 'animate') command = 'mood';
    if (!PET_API_COMMANDS.includes(command)) throw apiError('未知命令：' + command + '（可用：' + PET_API_COMMANDS.join(', ') + '）');
    if (command === 'speak' || command === 'show_message') {
      const text = apiString(body.text, 'text', 1, 4000);
      const payload = { text, voice: command === 'speak', early: true };
      if (typeof body.emotion === 'string' && body.emotion.trim()) payload.emotion = body.emotion.trim().slice(0, 24);
      if (body.ms !== undefined) payload.ms = Math.max(1500, Math.min(16000, Number(body.ms) || 5500));
      const r = await petHttp('POST', '/say', payload, 15000);
      if (!r.ok || r.data?.busy) return { status: 409, body: { ok: false, busy: true, error: r.data?.busy ? '她正在说话，稍后再试' : (r.error || '说不了：HTTP ' + r.status) } };
      if (r.data?.ok === false) return { status: 400, body: { ok: false, error: r.data?.error || 'say failed' } };
      return { status: 202, body: { ok: true, accepted: true, command, data: r.data } };
    }
    if (command === 'perform') {
      const expression = apiString(body.expression ?? body.name ?? body.emotion, 'expression', 1, 32);
      if (!PET_EXPRESSIONS.includes(expression)) throw apiError('expression 只支持：' + PET_EXPRESSIONS.join(' / '));
      const payload = { emotion: expression };
      if (body.intensity !== undefined) payload.intensity = Math.max(0, Math.min(1, Number(body.intensity) || 0));
      const r = await petHttp('POST', '/mood', payload, 8000);
      if (!r.ok || r.data?.ok === false) return { status: 400, body: { ok: false, error: r.data?.error || r.error || 'perform failed' } };
      return { status: 200, body: { ok: true, command, expression, data: r.data } };
    }
    if (command === 'mood') {
      const emo = apiString(body.mood ?? body.emotion ?? body.value, 'mood', 1, 32);
      const payload = { emotion: MOOD_ALIASES[emo] || emo };
      if (body.intensity !== undefined) payload.intensity = Math.max(0, Math.min(1, Number(body.intensity) || 0));
      const r = await petHttp('POST', '/mood', payload, 8000);
      if (!r.ok || r.data?.ok === false) return { status: 400, body: { ok: false, error: r.data?.error || r.error || 'mood failed' } };
      return { status: 200, body: { ok: true, command, mood: payload.emotion, data: r.data } };
    }
    if (command === 'action') {
      const value = apiString(body.action ?? body.value, 'action', 1, 32);
      if (!PET_CLICK_ACTIONS.includes(value)) throw apiError('action 只支持：' + PET_CLICK_ACTIONS.join(' / '));
      const r = await petHttp('POST', '/action', { action: value }, 8000);
      if (!r.ok || r.data?.ok === false) return { status: 400, body: { ok: false, error: r.data?.error || r.error || 'action failed' } };
      return { status: 200, body: { ok: true, command, action: value, data: r.data } };
    }
    if (command === 'pet') {
      if (typeof body.visible !== 'boolean') throw apiError('pet 需要 visible: true/false');
      try {
        const r = await manualSetVisible(body.visible, 'api');
        return { status: 200, body: { ok: true, command, visible: r.visible, manualVisibility: r.manualVisibility } };
      } catch (error) { return { status: 502, body: { ok: false, error: errorText(error) } }; }
    }
    if (command === 'show' || command === 'hide') {
      try {
        const r = await manualSetVisible(command === 'show', 'api');
        return { status: 200, body: { ok: true, command, visible: r.visible, manualVisibility: r.manualVisibility } };
      } catch (error) { return { status: 502, body: { ok: false, error: errorText(error) } }; }
    }
    if (command === 'stop') {
      const wasActive = active;
      active = false;
      generation++;
      if (wasActive && agent) { try { agent.cancel({ kind: 'user' }); } catch {} }
      const audio = await petHttp('POST', '/stage-eval', { js: "(function(){try{if(window.__petAudio){window.__petAudio.pause();window.__petAudio.currentTime=0;}}catch(e){};return true;})()" }, 3000);
      return { status: 200, body: { ok: true, command, stopped: true, cancelledGeneration: wasActive, audioPaused: audio.ok } };
    }
    if (command === 'stockings') {
      const op = apiString(body.op ?? body.value ?? body.text ?? 'state', 'stockings op', 1, 24).toLowerCase();
      let js;
      if (['state', 'status'].includes(op)) js = "window.__huilanStockings ? window.__huilanStockings.getState() : null";
      else if (['reset', 'restore', '恢复'].includes(op)) js = "window.__huilanStockings ? window.__huilanStockings.reset() : null";
      else if (['on', 'enable'].includes(op)) js = "window.__huilanStockings ? window.__huilanStockings.setEnabled(true) : null";
      else if (['off', 'disable'].includes(op)) js = "window.__huilanStockings ? window.__huilanStockings.setEnabled(false) : null";
      else if (op === 'progress') {
        const leg = Math.max(0, Math.min(1, Number(body.leg) || 0));
        const value = Math.max(0, Math.min(1, Number(body.value) || 0));
        js = `window.__huilanStockings ? window.__huilanStockings.setProgress(${leg},${value}) : null`;
      } else throw apiError('stockings op 只支持：state / reset / on / off / progress');
      const r = await petHttp('POST', '/stage-eval', { js }, 5000);
      if (!r.ok || !r.data?.ok) return { status: 502, body: { ok: false, command, error: r.error || ('HTTP ' + r.status) } };
      return { status: 200, body: { ok: r.data.result !== null, command, op, state: r.data.result } };
    }
    if (command === 'chat') {
      const text = apiString(body.text, 'text', 1, 2000);
      const target = liveAgent();
      if (!target) return { status: 503, body: { ok: false, error: '会话尚未连接', sessionId: agentId || (cfg.bindMainSession ? readBoundMainId() : '') } };
      if (sleepingNow()) return { status: 200, body: { ok: false, skipped: 'asleep' } };
      if (active || watcherBusy || target.status !== 'idle') return { status: 409, body: { ok: false, busy: true, error: '她正在忙（active/status=' + target.status + '）' } };
      const now = Date.now();
      if (now - lastAccepted < cfg.minIntervalMs) return { status: 429, body: { ok: false, error: 'too fast', retryAfterMs: cfg.minIntervalMs - (now - lastAccepted) } };
      lastAccepted = now;
      active = true;
      acceptedCount++;
      const version = ++generation;
      const event = { zone: 'chat', action: 'message', seq: 'api-' + acceptedCount, source: 'api' };
      let before;
      try {
        before = target.session.deriveMessages().length;
        target.followup({ id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
      } catch (error) {
        active = false;
        lastError = errorText(error);
        log('api chat followup failed', error?.stack || error);
        throw apiError('发送到会话失败：' + lastError, 502);
      }
      lastEvent = event;
      log('api chat accepted', JSON.stringify(event), 'before=' + before, 'status=' + target.status);
      void produceReply(event, target, before, version);
      return { status: 202, body: { ok: true, accepted: true, command, sessionId: agentId } };
    }
    throw apiError('unsupported');
  }
  async function onV1(req, res, url) {
    if (!apiAuthorized(req)) {
      res.setHeader?.('www-authenticate', 'Bearer realm="huilan-pet"');
      return replyJson(res, 401, { ok: false, error: 'unauthorized: Authorization: Bearer <token>' });
    }
    const sub = url.pathname.replace(/^\/v1\/?/, '') || '';
    if (req.method === 'GET' && (sub === '' || sub === 'capabilities' || sub === 'health')) {
      return replyJson(res, 200, await apiCapabilities());
    }
    if (req.method === 'GET' && sub === 'state') return replyJson(res, 200, await apiState());
    if (req.method === 'GET' && sub === 'sessions') {
      return replyJson(res, 200, await listDshSessions());
    }
    if (req.method === 'POST' && (sub === 'commands' || sub === 'command')) {
      let body;
      try { body = await readBody(req, 64 * 1024); } catch { return replyJson(res, 400, { ok: false, error: 'bad json or body too large' }); }
      const command = String(body.command || body.action || '').trim().toLowerCase();
      try {
        const result = await apiCommand(command, body);
        return replyJson(res, result.status, { ...result.body, requestId: body.requestId ?? null });
      } catch (error) {
        return replyJson(res, error?.statusCode || 400, { ok: false, error: errorText(error), requestId: body.requestId ?? null });
      }
    }
    if (req.method === 'POST' && sub === 'chat') {
      const body = await readBody(req, 16 * 1024);
      try {
        const result = await apiCommand('chat', body);
        return replyJson(res, result.status, result.body);
      } catch (error) {
        return replyJson(res, error?.statusCode || 400, { ok: false, error: errorText(error) });
      }
    }
    return replyJson(res, 404, { ok: false, error: 'unknown /v1/' + sub });
  }

  async function start() {
    server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (url.pathname === '/v1' || url.pathname.startsWith('/v1/')) return await onV1(req, res, url);
        if (req.method === 'GET' && url.pathname === '/sessions') {
          try { return replyJson(res, 200, await listDshSessions()); }
          catch (error) { return replyJson(res, 500, { ok: false, error: errorText(error), items: [], current: agentId || '', workspace: { title: 'DSH 会话' } }); }
        }
        if (req.method === 'POST' && url.pathname === '/select') {
          let body;
          try { body = await readBody(req, 4096); } catch { return replyJson(res, 400, { ok: false, error: 'bad json' }); }
          try { return replyJson(res, 200, await selectDshSession(body.sessionId)); }
          catch (error) { return replyJson(res, error?.statusCode || 500, { ok: false, error: errorText(error) }); }
        }
        if (req.method === 'GET' && url.pathname === '/health') {
          const readyLive = liveAgent();
          return replyJson(res, 200, {
            ok: true, pid: process.pid, port: cfg.port, ready: !!readyLive,
            agentId, status: readyLive ? readyLive.status ?? null : null, mode: cfg.bindMainSession ? 'main' : 'dedicated',
            active, accepted: acceptedCount, skipped: skippedCount, lastEvent, lastReply, lastError,
            schedule: publicSchedule(),
            mood: publicMoodStatus(),
            sayUrl: cfg.sayUrl, workspace: cfg.workspace,
          });
        }
        if (req.method === 'GET' && url.pathname === '/schedule') {
          return replyJson(res, 200, { ok: true, ...publicSchedule() });
        }
        if (req.method === 'POST' && url.pathname === '/schedule/test') {
          let body;
          try { body = await readBody(req, 2048); } catch { return replyJson(res, 400, { ok: false, error: 'bad json' }); }
          if (body.asleep === null) scheduleOverride = null;
          else if (typeof body.asleep === 'boolean') scheduleOverride = body.asleep;
          else return replyJson(res, 400, { ok: false, error: 'asleep must be boolean or null' });
          await runScheduleTick();
          return replyJson(res, 200, { ok: true, ...publicSchedule() });
        }
        if (req.method === 'GET' && url.pathname === '/busy') {
          const live = liveAgent();
          return replyJson(res, 200, { ok: true, busy: !!active || !!watcherBusy || (live ? live.status === 'running' : false) });
        }
        if (req.method === 'POST' && url.pathname === '/event') return await onEvent(req, res);
        if (req.method === 'POST' && url.pathname === '/listen') return await onListen(req, res);
        return replyJson(res, 404, { ok: false, error: 'not found' });
      } catch (error) {
        lastError = String(error?.message || error);
        log('http error', error?.stack || error);
        try { replyJson(res, 500, { ok: false, error: 'internal' }); } catch {}
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(cfg.port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
    log('listening', 'pid=' + process.pid, 'port=' + cfg.port, 'existing=' + (agentId || ''));
    void ensureAgent();
    try {
      const shellCfg = readPetCfg();
      const provider = String(cfg.moodProvider || 'dsh-mood');
      const external = !!cfg.followMood && provider === 'dsh-mood';
      if (shellCfg.externalMood !== external || shellCfg.moodProvider !== provider) {
        writePetCfg({ ...shellCfg, externalMood: external, moodProvider: provider });
        log('shell mood provider', provider, 'external=' + external);
      }
    } catch (error) { log('seed external mood flag failed', error?.stack || String(error)); }
    void ensureSidecars().then(async () => {
      await runScheduleTick();
      if (cfg.followMood) await applyMoodFromProvider('startup', true);
    }).catch(error => log('schedule start failed', error?.stack || String(error)));
    if (cfg.followSchedule) {
      scheduleTimer = setInterval(() => void runScheduleTick(), Math.max(2000, cfg.scheduleTickMs));
      scheduleTimer.unref?.();
    }
    if (cfg.followMood) {
      moodTimer = setInterval(() => void applyMoodFromProvider('poll'), Math.max(2000, cfg.moodTickMs));
      moodTimer.unref?.();
    }
    watcherTimer = setInterval(() => {
      if (closed) return;
      if (!liveAgent() && cfg.bindMainSession) { void ensureAgent(); return; }
      if (active || watcherBusy) return;
      const target = liveAgent();
      if (target) void echoNewTurn(target);
    }, 350);
    watcherTimer.unref?.();
  }

  async function stop() {
    closed = true;
    ++generation;
    if (active && agent) { try { agent.cancel({ kind: 'user' }); } catch {} }
    active = false;
    if (watcherTimer) clearInterval(watcherTimer);
    watcherTimer = null;
    if (scheduleTimer) clearInterval(scheduleTimer);
    scheduleTimer = null;
    if (moodTimer) clearInterval(moodTimer);
    moodTimer = null;
    if (startingSidecars) { try { await startingSidecars; } catch {} }
    await stopOwnedSidecars('plugin-stop');
    if (server) await new Promise(resolve => server.close(() => resolve()));
    server = null;
    log('stopped pid=' + process.pid);
  }

  // ── DSH 工具层：把桌宠右键菜单里的互动 / 语音 / 外观 / 情绪 / 会话 / 更多接进 DSH ──
  const petCfgFile = join(cfg.dataDir, 'config.json');
  const shellBase = () => String(cfg.shellUrl || 'http://127.0.0.1:61943').replace(/\/+$/, '');
  function readPetCfg() {
    try { return JSON.parse(readFileSync(petCfgFile, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
  }
  function writePetCfg(next) {
    const tmp = petCfgFile + '.tool-tmp';
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
    renameSync(tmp, petCfgFile);
  }
  async function petHttp(method, pathname, body, timeout = 8000) {
    try {
      const init = { method, signal: AbortSignal.timeout(timeout), headers: {} };
      if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
      const res = await fetch(shellBase() + pathname, init);
      const raw = await res.text();
      let data = raw;
      try { data = JSON.parse(raw); } catch {}
      return { ok: res.ok, status: res.status, data };
    } catch (error) { return { ok: false, error: String(error?.message || error) }; }
  }
  function parseToolValue(raw) {
    if (typeof raw !== 'string') return raw;
    const s = raw.trim();
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (s === 'null') return null;
    if (s !== '' && Number.isFinite(Number(s)) && /^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    if ((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('{') && s.endsWith('}')) || (s.startsWith('"') && s.endsWith('"'))) {
      try { return JSON.parse(s); } catch {}
    }
    return s;
  }
  function normaliseSetting(key, raw) {
    const v = parseToolValue(raw);
    const bools = new Set(['interactive', 'bridge', 'cursorTrack', 'smart', 'autoMood', 'onTop', 'speakReplies',
      'selfTalk.enabled', 'voiceChat', 'voiceInputRaw']);
    if (bools.has(key)) {
      if (typeof v !== 'boolean') throw new Error(key + ' 要 true / false');
      return v;
    }
    const enums = {
      voiceMode: ['single', 'always'],
      fit: ['portrait', 'full'],
      bubblePos: ['bottom', 'top', 'left', 'right'],
      dock: ['none', 'left', 'right'],
      action: ['touch', 'pet', 'pinch', 'scratch', 'poke', 'pat', 'nip', 'kiss', 'lick', 'suck', 'rub'],
      'selfTalk.style': ['model', 'canned'],
      'screenLook.mode': ['off', 'auto'],
    };
    if (enums[key]) {
      if (!enums[key].includes(v)) throw new Error(key + ' 只能是 ' + enums[key].join(' / '));
      return v;
    }
    const ranges = {
      voiceVolume: [0, 1], ttsRate: [0.5, 2], width: [180, 800], height: [260, 1400],
      stageFps: [0, 144], spinTurns: [2, 20], randomActionChance: [0, 1], dockGap: [0, 64],
      'selfTalk.intervalMin': [1, 240], 'selfTalk.chance': [0, 1], 'selfTalk.maxPerHour': [-1, 20],
      'screenLook.intervalMin': [1, 480], 'screenLook.chance': [0, 1], 'screenLook.maxPerHour': [-1, 20],
      'screenLook.maxPerDay': [-1, 50], 'screenLook.maxEdge': [480, 2560],
    };
    if (ranges[key]) {
      const n = Number(v);
      const [lo, hi] = ranges[key];
      if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(key + ' 要在 ' + lo + '..' + hi + ' 之间');
      return n;
    }
    if (key === 'ttsMode') {
      if (v !== 'script') throw new Error('语音接口已固定为回澜自定义 IndexTTS2-8100，不能再切成 browser / SAPI');
      return 'script';
    }
    if (key === 'ttsVoice') {
      if (!['huilan-indexTTS2-8100', 'default'].includes(v)) throw new Error('ttsVoice 只接受回澜自定义音色，不接受系统音色');
      return v;
    }
    if (key === 'scheduleProvider') {
      if (!Object.prototype.hasOwnProperty.call(PROVIDER_DEFS.schedule, v)) throw new Error('scheduleProvider 只能选 ' + Object.keys(PROVIDER_DEFS.schedule).join(' / '));
      return v;
    }
    if (key === 'moodProvider') {
      if (!Object.prototype.hasOwnProperty.call(PROVIDER_DEFS.mood, v)) throw new Error('moodProvider 只能选 ' + Object.keys(PROVIDER_DEFS.mood).join(' / '));
      return v;
    }
    if (key === 'voiceProvider') {
      if (!Object.prototype.hasOwnProperty.call(VOICE_PROVIDER_DEFS, v)) throw new Error('voiceProvider 只能选 ' + Object.keys(VOICE_PROVIDER_DEFS).join(' / '));
      return v;
    }
    if (key === 'worldFile' || key === 'moodFile') {
      if (typeof v !== 'string' || !v.trim()) throw new Error(key + ' 要填文件路径');
      return v.trim().slice(0, 1000);
    }
    if (key === 'ttsUrl') {
      if (typeof v !== 'string' || !v.trim()) throw new Error('ttsUrl 要填语音服务地址');
      let u;
      try { u = new URL(v.trim()); } catch { throw new Error('ttsUrl 不是合法地址，例如 http://127.0.0.1:8100'); }
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('ttsUrl 只支持 http:// 或 https://');
      return v.trim().replace(/\/+$/, '');
    }
    if (key === 'splits') {
      let arr = v;
      if (typeof v === 'string') arr = v.trim() === '' ? [] : v.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
      if (!Array.isArray(arr) || arr.some(x => typeof x !== 'string')) throw new Error('splits 要是字符串数组或逗号分隔的名字');
      return arr;
    }
    if (key === 'split') {
      if (typeof v !== 'string') throw new Error('split 要是字符串');
      return v;
    }
    if (key === 'dockTitle') {
      if (typeof v !== 'string') throw new Error('dockTitle 要是字符串');
      return v.slice(0, 200);
    }
    if (key === 'selfTalk.quietHours' || key === 'screenLook.quietHours') {
      let arr = v;
      if (typeof v === 'string') { try { arr = JSON.parse(v); } catch { arr = v.split(/[,，]/).map(Number); } }
      if (!Array.isArray(arr) || arr.length !== 2 || arr.some(n => !Number.isInteger(Number(n)) || Number(n) < 0 || Number(n) > 23)) {
        throw new Error(key + ' 要是两个 0..23 的整点，例如 [23,8]');
      }
      return [Number(arr[0]), Number(arr[1])];
    }
    throw new Error('没有这个可调项：' + key + '。可用：互动 interactive/bridge/cursorTrack/smart/autoMood/selfTalk.*/screenLook.*；语音 voiceMode/speakReplies/voiceVolume/ttsRate；外观 fit/width/height/bubblePos/dock/dockTitle/onTop/splits/randomActionChance/stageFps；动作 action；接口 scheduleProvider/worldFile/moodProvider/moodFile/voiceProvider/ttsUrl');
  }
  function setPetCfgPath(key, value) {
    const next = readPetCfg();
    const bits = key.split('.');
    if (bits.length === 1) next[key] = value;
    else if (bits.length === 2 && (bits[0] === 'selfTalk' || bits[0] === 'screenLook')) {
      if (!next[bits[0]] || typeof next[bits[0]] !== 'object') next[bits[0]] = {};
      next[bits[0]] = { ...next[bits[0]], [bits[1]]: value };
    } else throw new Error('不支持的配置路径：' + key);
    // 语音链固定走自定义，不让旧配置或手滑把系统声音放回来。
    next.ttsMode = 'script';
    next.ttsVoice = 'huilan-indexTTS2-8100';
    writePetCfg(next);
  }
  async function restartPetShell() {
    const old = await petHttp('GET', '/status', undefined, 1200);
    const pid = Number(old?.ok ? old.data?.pid : (ownedSidecars.get('shell')?.pid || 0));
    if (pid > 0 && pid !== process.pid) {
      await stopSidecarPid('shell', pid, cfg.shellUrl, 4000);
    }
    ownedSidecars.delete('shell');
    await ensureSidecars();
    if (cfg.followSchedule) { try { await runScheduleTick(); } catch {} }
    for (let i = 0; i < 20; i++) {
      const st = await petHttp('GET', '/status', undefined, 800);
      if (st.ok) {
        if (cfg.followMood) {
          moodSyncState.key = '';
          try { await applyMoodFromProvider('shell-restart', true); } catch {}
        }
        return st;
      }
      await new Promise(r => setTimeout(r, 300));
    }
    return { ok: false, error: '桌宠外壳重启后没有在 61943 就绪' };
  }
  async function restartTtsWorker(reason = 'config') {
    const healthUrl = `http://127.0.0.1:${cfg.ttsPort}/health`;
    const old = await probeJson(healthUrl, 900);
    if (old?.ok) {
      sideLog('tts restart requested by ' + reason, 'pid=' + old.pid, 'oldUpstream=' + (old.upstream || '?'));
      await stopSidecarPid('tts', Number(old.pid), `http://127.0.0.1:${cfg.ttsPort}`, 3500);
      ownedSidecars.delete('tts');
    }
    await ensureSidecars();
    for (let i = 0; i < 25; i++) {
      const now = await probeJson(healthUrl, 800);
      if (now?.ok) return now;
      await sleep(250);
    }
    throw new Error('语音 worker 重载后没有就绪');
  }
  async function petToolStatus() {
    const [shell, worker, bridge] = await Promise.all([
      petHttp('GET', '/status', undefined, 1500),
      probeJson(`http://127.0.0.1:${cfg.ttsPort}/health`, 1200),
      probeJson(`http://127.0.0.1:${cfg.port}/health`, 1200),
    ]);
    const c = readPetCfg();
    let override = '';
    try { override = readFileSync(cfg.sessionOverrideFile, 'utf8').trim(); } catch {}
    const s = shell.ok ? shell.data : null;
    let listed = null;
    try { listed = await listDshSessions(); } catch (error) { listed = { ok: false, items: [], current: bridge?.agentId || '', error: errorText(error) }; }
    const linkedId = bridge?.agentId || '';
    const linkedRow = (listed.items || []).find(x => x.id === linkedId) || null;
    return {
      ok: !!shell.ok,
      visible: await getShellVisible(),
      shell: s ? {
        pid: s.pid, parentPid: s.parentPid, version: s.version, voicing: s.voicing, lastSay: s.lastSay, volume: s.volume,
        interactive: s.interactive, bridge: s.bridge, action: s.action, actionLabel: s.actionLabel, fps: s.fps,
        dock: s.dock, dockTitle: s.dockTitle, voice: s.voice, selfTalk: s.selfTalk, screenLook: s.screenLook,
        splits: s.splits, profile: s.profile, stageError: s.stageError || '',
      } : { error: shell.error || ('HTTP ' + shell.status) },
      plugin: bridge ? { ok: bridge.ok, pid: bridge.pid, status: bridge.status, mode: bridge.mode, agentId: bridge.agentId, schedule: bridge.schedule, managed: { ttsPid: ownedSidecars.get('tts')?.pid || null, shellPid: ownedSidecars.get('shell')?.pid || null } } : null,
      worker: worker || null,
      providers: {
        schedule: scheduleProviderInfo(),
        mood: publicMoodStatus(),
        voice: voiceProviderInfo(worker),
      },
      interfaces: {
        scheduleProvider: cfg.scheduleProvider, worldFile: cfg.worldFile,
        moodProvider: cfg.moodProvider, moodFile: cfg.moodFile,
        voiceProvider: cfg.voiceProvider, ttsUrl: cfg.ttsUrl,
      },
      session: {
        mode: cfg.bindMainSession ? 'main' : 'dedicated', overrideFile: cfg.sessionOverrideFile, override,
        linkedAgentId: linkedId, linked: !!(bridge?.ok && bridge?.ready && linkedId),
        title: linkedRow?.title || '', available: !!listed?.ok, error: listed?.ok ? '' : (listed?.error || ''),
        count: Array.isArray(listed?.items) ? listed.items.length : 0,
      },
      api: {
        baseUrl: `http://127.0.0.1:${cfg.port}/v1`, tokenFile: integrationTokenFile,
        commands: PET_API_COMMANDS, dshTool: 'huilan_pet',
      },
      config: {
        interactive: c.interactive, bridge: c.bridge, cursorTrack: c.cursorTrack, smart: c.smart, autoMood: c.autoMood,
        selfTalk: c.selfTalk, screenLook: c.screenLook, action: c.action,
        voiceMode: c.voiceMode, speakReplies: c.speakReplies, voiceVolume: c.voiceVolume, ttsMode: 'script', ttsVoice: c.ttsVoice, ttsRate: c.ttsRate,
        fit: c.fit, width: c.width, height: c.height, bubblePos: c.bubblePos, onTop: c.onTop, dock: c.dock, dockTitle: c.dockTitle, splits: c.splits || [],
        randomActionChance: c.randomActionChance, stageFps: c.stageFps,
      },
    };
  }
  const MOOD_ALIASES = { 开心: 'happy', 害羞: 'shy', 兴奋: 'excited', 思考: 'thinking', 困: 'sleepy', 得意: 'proud', 烦: 'annoyed', 吃惊: 'surprised' };
  ctx.inject(['tools'], (toolCtx) => {
    toolCtx.tools.register({
      name: 'huilan_pet',
      description: '调整回澜的身体（61943 外壳，已正式启用）：status 查状态与当前配置；set 改互动/语音/外观/情绪相关配置（key=配置项，value 可写 true/false/数字/JSON/字符串，改完自动重启外壳生效）；mood 切情绪（happy/shy/excited/thinking/sleepy/proud/annoyed/surprised 或中文别名，intensity 0..1）；action 改点击动作；say 让她用自定义 IndexTTS2 说话；stockings 查看/恢复服装互动（value=state/reset/on/off，或 progress:腿:进度）；menu_list/menu_click 读或点右键菜单（id/checked）；sessions 列出可绑定的 DSH 会话；select 立即把身体切到指定 DSH 会话（value=sessionId，冷会话会后台唤醒）；chat 直接把文字发给当前绑定会话并等她的回复冒泡朗读；api 查看供外部程序调用的 HTTP API 地址与 Bearer token（/v1/commands）；bind 写入旧式会话覆盖（下次重载生效）；reload/restart 重载外壳。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'set', 'mood', 'action', 'say', 'stockings', 'show', 'hide', 'menu_list', 'menu_click', 'sessions', 'select', 'chat', 'api', 'bind', 'reload', 'restart'], description: '要做的操作' },
          key: { type: 'string', description: 'set 的配置项，如 interactive、voiceMode、speakReplies、fit、width、bubblePos、selfTalk.enabled、screenLook.mode' },
          value: { type: 'string', description: 'set / action / bind 的值；select 时填 sessionId；复杂值可用 JSON，例如 [23,8]' },
          emotion: { type: 'string', description: 'mood / say 的情绪' },
          intensity: { type: 'number', description: 'mood 强度 0..1' },
          text: { type: 'string', description: 'say / chat 要说的话' },
          id: { type: 'string', description: 'menu_click 的菜单项 id' },
          checked: { type: 'boolean', description: 'menu_click 勾选框时的新勾选状态' },
        },
        required: ['action'],
      },
      output: {
        schema: { type: 'object', required: ['ok', 'text'], properties: { ok: { type: 'boolean' }, text: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
      },
      execute: async (args) => {
        try {
          const act = String(args?.action || '');
          if (act === 'status') {
            const st = await petToolStatus();
            return { ok: st.ok, text: JSON.stringify(st, null, 2) };
          }
          if (act === 'set') {
            const key = String(args?.key || '').trim();
            if (!key) return { ok: false, text: '缺 key：要改哪一项？' };
            const value = normaliseSetting(key, args?.value);
            const applied = await applySettings({ [key]: value });
            const st = await petToolStatus();
            const how = applied.restarted ? '桌宠外壳已重载' : (applied.interfacesChanged ? '接口已切换并立即生效' : '已热应用');
            return { ok: st.ok, text: (st.ok ? `已把 ${key} 设为 ${JSON.stringify(value)}，${how}。` : `配置已保存，但外壳状态异常：${st.shell?.error || '未知'}`) + '\n' + JSON.stringify({ config: { [key]: key.includes('.') ? st.config?.[key.split('.')[0]] : st.config?.[key] }, interfaces: st.interfaces, shellPid: st.shell?.pid, actionLabel: st.shell?.actionLabel, voice: st.worker?.engine, fit: st.config?.fit }, null, 2) };
          }
          if (act === 'mood') {
            let emo = String(args?.emotion || args?.value || '').trim();
            emo = MOOD_ALIASES[emo] || emo;
            if (!emo) return { ok: false, text: '缺 emotion' };
            const body = { emotion: emo };
            if (args?.intensity !== undefined) body.intensity = Math.max(0, Math.min(1, Number(args.intensity)));
            const r = await petHttp('POST', '/mood', body);
            return { ok: r.ok && r.data?.ok !== false, text: JSON.stringify(r.data ?? r) };
          }
          if (act === 'action') {
            const v = normaliseSetting('action', args?.value ?? args?.action);
            const r = await petHttp('POST', '/action', { action: v });
            return { ok: r.ok && r.data?.ok !== false, text: JSON.stringify(r.data ?? r) + '（动作 ' + v + '）' };
          }
          if (act === 'say') {
            const text = String(args?.text || '').trim();
            if (!text) return { ok: false, text: '缺 text' };
            const r = await petHttp('POST', '/say', { text, voice: true, early: true, ...(args?.emotion ? { emotion: args.emotion } : {}) }, 20000);
            return { ok: r.ok && r.data?.ok !== false, text: JSON.stringify(r.data ?? r) };
          }
          if (act === 'stockings') {
            const op = String(args?.value || 'state').trim().toLowerCase();
            let js;
            if (op === 'state' || op === 'status') js = "window.__huilanStockings ? window.__huilanStockings.getState() : null";
            else if (op === 'reset' || op === 'restore' || op === '恢复') js = "window.__huilanStockings ? window.__huilanStockings.reset() : null";
            else if (op === 'on' || op === 'enable') js = "window.__huilanStockings ? window.__huilanStockings.setEnabled(true) : null";
            else if (op === 'off' || op === 'disable') js = "window.__huilanStockings ? window.__huilanStockings.setEnabled(false) : null";
            else if (op.startsWith('progress:')) {
              const p = op.split(':'); const leg = Math.max(0, Math.min(1, Number(p[1]) || 0)); const value = Math.max(0, Math.min(1, Number(p[2]) || 0));
              js = `window.__huilanStockings ? window.__huilanStockings.setProgress(${leg},${value}) : null`;
            } else return { ok: false, text: 'stockings value 用 state / reset / on / off，或 progress:腿:进度（如 progress:0:0.5）' };
            const r = await petHttp('POST', '/stage-eval', { js }, 5000);
            return { ok: r.ok && r.data?.ok && r.data?.result !== null, text: JSON.stringify(r.data?.result ?? r.data ?? r) };
          }
          if (act === 'show' || act === 'hide') {
            try {
              const r = await manualSetVisible(act === 'show', 'dsh-tool');
              return { ok: true, text: `已${act === 'show' ? '显示' : '隐藏'}回澜的桌宠（现在 visible=${r.visible}）。这个手动状态到下一次睡/醒切换前有效。` };
            } catch (error) { return { ok: false, text: '显示/隐藏失败：' + errorText(error) }; }
          }
          if (act === 'menu_list') {
            const r = await petHttp('GET', '/menu-json', undefined, 5000);
            if (!r.ok) return { ok: false, text: JSON.stringify(r) };
            const slim = (items) => (items || []).map(it => ({ id: it.id, label: it.label, type: it.type, checked: it.checked, enabled: it.enabled, ...(it.children ? { children: slim(it.children) } : {}) }));
            return { ok: true, text: JSON.stringify(slim(r.data?.items || r.data), null, 1) };
          }
          if (act === 'menu_click') {
            const id = String(args?.id || '').trim();
            if (!id) return { ok: false, text: '缺菜单项 id，先用 action=menu_list 看' };
            const body = { id };
            if (args?.checked !== undefined) body.checked = !!args.checked;
            const r = await petHttp('POST', '/menu-invoke', body);
            return { ok: r.ok, text: JSON.stringify(r.data ?? r) || ('HTTP ' + r.status) };
          }
          if (act === 'sessions') {
            const listed = await listDshSessions();
            const slim = { ok: true, current: listed.current, items: listed.items.map(x => ({ id: x.id, title: x.title, running: x.running, agentAvailable: x.agentAvailable, current: x.current, updatedAt: x.updatedAt })) };
            return { ok: true, text: JSON.stringify(slim, null, 2) };
          }
          if (act === 'select') {
            const sid = String(args?.value ?? args?.sessionId ?? args?.text ?? '').trim();
            if (!sid) return { ok: false, text: '缺 sessionId：先用 action=sessions 看列表' };
            const r = await selectDshSession(sid);
            return { ok: true, text: `已把桌宠会话切到「${r.title}」(${r.id})，外壳右键菜单会同步显示。\n` + JSON.stringify({ current: r.current, linked: true }, null, 2) };
          }
          if (act === 'chat') {
            const result = await apiCommand('chat', { text: args?.text });
            const ok = result.status === 202 || result.status === 200;
            return { ok, text: JSON.stringify(result.body) };
          }
          if (act === 'api') {
            const token = getIntegrationToken();
            return { ok: true, text: JSON.stringify({ baseUrl: `http://127.0.0.1:${cfg.port}/v1`, token, tokenFile: integrationTokenFile, commands: PET_API_COMMANDS, headers: { Authorization: 'Bearer ' + token }, example: `POST /v1/commands {"command":"speak","text":"你好"}` }, null, 2) };
          }
          if (act === 'bind') {
            const sid = String(args?.value ?? '').trim();
            mkdirSync(join(cfg.sessionOverrideFile, '..'), { recursive: true });
            writeFileSync(cfg.sessionOverrideFile, sid ? sid + '\n' : '', 'utf8');
            log('tool bind ->', sid || '(cleared)');
            return { ok: true, text: (sid ? '已把桌宠会话覆盖写成 ' + sid : '已清除会话覆盖，回到插件/环境默认') + '；下次重载插件或重启 DSH 时生效。' };
          }
          if (act === 'reload' || act === 'restart') {
            const st = await restartPetShell();
            return { ok: st.ok, text: st.ok ? '桌宠外壳已重载，pid=' + st.data?.pid : ('重载失败：' + (st.error || JSON.stringify(st))) };
          }
          return { ok: false, text: '未知 action：' + act };
        } catch (error) {
          return { ok: false, text: 'huilan_pet 出错：' + (error?.message || String(error)) };
        }
      },
    });
  });

  // ── DSH 设置页「桌宠」的后端接口 ───────────────────────────────────────────
  // 能热改的走外壳自己的 HTTP 接口（它们自己会写 config.json）；其余外观/闲时设置
  // 写入同一份 config.json 后只重启一次外壳，不用重启 DSH。
  const hotApply = {
    interactive: v => ['/interactive', { on: v }],
    bridge: v => ['/bridge', { on: v }],
    cursorTrack: v => ['/cursor', { on: v }],
    action: v => ['/action', { action: v }],
    speakReplies: v => ['/voice/speak', { on: v }],
    voiceMode: v => ['/voice/mode', { mode: v }],
    voiceVolume: v => ['/volume', { volume: v }],
    fit: v => ['/fit', { fit: v }],
  };
  const PET_CFG_DEFAULTS = {
    interactive: true, bridge: true, cursorTrack: true, smart: true, autoMood: true,
    action: 'pet', voiceMode: 'single', speakReplies: true, voiceVolume: 0.7, ttsRate: 1,
    fit: 'portrait', bubblePos: 'top', dock: 'none', dockTitle: '', onTop: true,
    randomActionChance: 0.7, stageFps: 0, splits: [], split: '', width: 380, height: 680,
    selfTalk: { enabled: false, intervalMin: 30, maxPerHour: 3, quietHours: [23, 8], chance: 0.6, style: 'model' },
    screenLook: { mode: 'off', intervalMin: 60, chance: 0.3, maxPerHour: 1, maxPerDay: 8, quietHours: [23, 8], maxEdge: 1280 },
  };
  function petUiStatus() {
    const raw = readPetCfg();
    const merged = {
      ...PET_CFG_DEFAULTS, ...raw,
      ttsMode: 'script', ttsVoice: 'huilan-indexTTS2-8100',
      selfTalk: { ...PET_CFG_DEFAULTS.selfTalk, ...(raw.selfTalk || {}) },
      screenLook: { ...PET_CFG_DEFAULTS.screenLook, ...(raw.screenLook || {}) },
    };
    return petToolStatus().then(st => ({ ...st, config: merged }));
  }
  async function applySettings(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('要提交一组 配置项:值');
    const clean = {};
    for (const [key, raw] of Object.entries(patch)) clean[key] = normaliseSetting(key, raw);
    const petPatch = {};
    const ifacePatch = {};
    for (const [key, value] of Object.entries(clean)) {
      if (INTERFACE_KEYS.includes(key)) ifacePatch[key] = value;
      else petPatch[key] = value;
    }
    // 先落盘再热应用。外壳的各个接口自己也会 saveCfg（读同一份 config.json），所以不冲突。
    for (const [key, value] of Object.entries(petPatch)) {
      if (!(key in hotApply)) setPetCfgPath(key, value);
    }
    for (const [key, value] of Object.entries(petPatch)) {
      const hot = hotApply[key];
      if (!hot) continue;
      const [pathname, body] = hot(value);
      const r = await petHttp('POST', pathname, body, 8000);
      if (!r.ok || r.data?.ok === false) throw new Error(`${key} 热应用失败：${r.error || JSON.stringify(r.data)}`);
    }
    let interfacesChanged = false;
    if (Object.keys(ifacePatch).length) {
      Object.assign(cfg, ifacePatch);
      saveInterfaceCfg();
      interfacesChanged = true;
      if (('scheduleProvider' in ifacePatch) || ('worldFile' in ifacePatch)) {
        scheduleState.providerOk = undefined;
        scheduleState.providerError = null;
        try { await runScheduleTick(); } catch (error) { scheduleState.lastError = errorText(error); }
      }
      if (('moodProvider' in ifacePatch) || ('moodFile' in ifacePatch)) {
        moodSyncState.key = '';
        moodSyncState.lastAppliedAt = null;
        moodSyncState.lastError = null;
        try { await applyMoodFromProvider('settings', true); } catch {}
      }
      if (('voiceProvider' in ifacePatch) || ('ttsUrl' in ifacePatch)) {
        await restartTtsWorker('settings');
      }
    }
    const needRestart = Object.keys(petPatch).some(k => !(k in hotApply));
    if (needRestart) {
      const r = await restartPetShell();
      if (!r.ok) throw new Error('配置已保存，但桌宠外壳重载失败：' + (r.error || JSON.stringify(r)));
    }
    return { changed: Object.keys(clean), restarted: needRestart, interfacesChanged };
  }
  ctx.inject(['webServer'], (webCtx) => {
    const server = webCtx.webServer || (typeof webCtx.get === 'function' ? webCtx.get('webServer') : undefined);
    if (!server || typeof server.register !== 'function') return;
    const handler = async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = url.pathname.replace(/^\/api\/huilan-pet/, '') || '/';
        if (req.method === 'GET' && (pathname === '/' || pathname === '/status')) {
          const st = await petUiStatus();
          let sessions;
          try { sessions = await listDshSessions(); } catch (error) { sessions = { ok: false, items: [], error: errorText(error) }; }
          return replyJson(res, 200, {
            ok: true, ...st, sessions,
            externalApi: { baseUrl: `http://127.0.0.1:${cfg.port}/v1`, token: getIntegrationToken(), tokenFile: integrationTokenFile, commands: PET_API_COMMANDS, dshTool: 'huilan_pet' },
          });
        }
        if (req.method === 'GET' && pathname === '/sessions') {
          try { return replyJson(res, 200, await listDshSessions()); }
          catch (error) { return replyJson(res, 500, { ok: false, error: errorText(error), items: [] }); }
        }
        if (req.method === 'POST' && pathname === '/select') {
          const body = await readBody(req, 4096);
          try {
            const result = await selectDshSession(body?.sessionId);
            const st = await petUiStatus();
            let sessions; try { sessions = await listDshSessions(); } catch { sessions = { ok: false, items: [] }; }
            return replyJson(res, 200, { ...result, ...st, sessions });
          } catch (error) {
            return replyJson(res, error?.statusCode || 500, { ok: false, error: errorText(error) });
          }
        }
        if (req.method === 'GET' && pathname === '/visibility') {
          return replyJson(res, 200, { ok: true, visible: await getShellVisible(), ...publicSchedule() });
        }
        if (req.method === 'POST' && pathname === '/visibility') {
          const body = await readBody(req, 4096);
          try {
            let result;
            if (typeof body?.visible === 'boolean') result = await manualSetVisible(body.visible, 'settings');
            else if (body?.toggle === true) result = await toggleShellVisible('settings');
            else return replyJson(res, 400, { ok: false, error: '要传 visible: true/false 或 toggle: true' });
            return replyJson(res, 200, { ok: true, ...result });
          } catch (error) {
            return replyJson(res, 409, { ok: false, error: errorText(error), visible: await getShellVisible(), ...publicSchedule() });
          }
        }
        if (req.method === 'POST' && pathname === '/config') {
          const body = await readBody(req, 65536);
          const result = await applySettings(body);
          return replyJson(res, 200, { ok: true, ...result, ...(await petUiStatus()) });
        }
        if (req.method === 'POST' && pathname === '/say') {
          const body = await readBody(req, 8192);
          const text = String(body?.text || '').trim();
          if (!text) return replyJson(res, 400, { ok: false, error: '没有要她说的话' });
          const r = await petHttp('POST', '/say', { text, voice: true, early: true, ...(body?.emotion ? { emotion: String(body.emotion) } : {}) }, 20000);
          return replyJson(res, r.ok ? 200 : 500, r.data ?? { ok: false, error: r.error || ('HTTP ' + r.status) });
        }
        if (req.method === 'POST' && pathname === '/stockings') {
          const body = await readBody(req, 1024);
          const op = String(body?.op ?? 'state').trim().toLowerCase();
          let js;
          if (op === 'state' || op === 'status') js = "window.__huilanStockings ? window.__huilanStockings.getState() : null";
          else if (op === 'reset' || op === 'restore' || op === '恢复') js = "window.__huilanStockings ? window.__huilanStockings.reset() : null";
          else if (op === 'on' || op === 'enable') js = "window.__huilanStockings ? window.__huilanStockings.setEnabled(true) : null";
          else if (op === 'off' || op === 'disable') js = "window.__huilanStockings ? window.__huilanStockings.setEnabled(false) : null";
          else return replyJson(res, 400, { ok: false, error: 'op 只支持 state / reset / on / off' });
          const r = await petHttp('POST', '/stage-eval', { js }, 5000);
          return replyJson(res, r.ok ? 200 : 502, { ok: !!(r.ok && r.data?.ok && r.data?.result !== null), state: r.data?.result ?? null, error: r.error });
        }
        if (req.method === 'POST' && pathname === '/restart') {
          const r = await restartPetShell();
          return replyJson(res, r.ok ? 200 : 500, { ok: !!r.ok, ...(r.ok ? { pid: r.data?.pid } : { error: r.error || '重载失败' }), ...(await petUiStatus()) });
        }
        return replyJson(res, 404, { ok: false, error: 'unknown ' + req.method + ' ' + pathname });
      } catch (error) {
        log('settings api error', error?.stack || String(error));
        try { replyJson(res, 500, { ok: false, error: String(error?.message || error) }); } catch {}
      }
    };
    try {
      webCtx.effect(() => server.register({
        kind: 'prefix', path: '/api/huilan-pet',
        handler: (req, res) => { Promise.resolve(handler(req, res)).catch(() => {}); },
      }), 'dsh-huilan-pet: /api/huilan-pet');
      log('settings api mounted /api/huilan-pet');
    } catch (error) {
      log('mount /api/huilan-pet failed', error?.stack || String(error));
    }
  });

  ctx.effect(() => {
    void start().catch(error => { lastError = String(error?.message || error); log('listen failed', error?.stack || error); });
    return () => { void stop(); };
  });

  // Exposed only on the plugin object for local diagnostics; no routes depend on it.
  return { get agentId() { return agentId; }, ensureAgent, ensureSidecars, log };
}
