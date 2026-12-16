// tts-voice.mjs -- 回澜桌宠的唯一语音出口。
// 只用本机的 IndexTTS2-8100 自定义语音链路（经 61945 worker）；这里没有 SAPI，也没有浏览器系统音色兜底。
// 外壳调用：SAY_TEXT + WHALE_PET_DATA；成功后写 <data>/voice-job.json 和 voice/<id>.wav。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const text = String(process.env.SAY_TEXT || '').trim();
const dataDir = String(process.env.WHALE_PET_DATA || path.join(here, '..', 'data'));

function readCfg() {
  try { return JSON.parse(readFileSync(path.join(dataDir, 'config.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
}

function wavDurationSec(file) {
  try {
    const b = readFileSync(file);
    if (b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') return 0;
    let off = 12, byteRate = 0, dataSize = 0;
    while (off + 8 <= b.length) {
      const id = b.toString('ascii', off, off + 4);
      const size = b.readUInt32LE(off + 4);
      const body = off + 8;
      if (id === 'fmt ' && body + 16 <= b.length) byteRate = b.readUInt32LE(body + 8);
      if (id === 'data') { dataSize = Math.min(size, b.length - body); break; }
      off = body + size + (size % 2);
    }
    return byteRate > 0 ? dataSize / byteRate : 0;
  } catch { return 0; }
}

const failFile = path.join(dataDir, 'voice-job.json');
function fail(error) {
  try { writeFileSync(failFile, JSON.stringify({ error: String(error || 'tts failed'), source: 'huilan-indexTTS2-8100', at: new Date().toISOString() }, null, 1)); } catch {}
  console.error(String(error || 'tts failed'));
  process.exit(1);
}
function finish(jobId, wav, extra = {}) {
  const duration = wavDurationSec(wav);
  if (!(duration > 0.05)) fail('TTS 返回了空音频：' + jobId);
  const info = { job_id: jobId, duration: +duration.toFixed(3), wav, source: 'huilan-indexTTS2-8100', ...extra, at: new Date().toISOString() };
  writeFileSync(failFile, JSON.stringify(info, null, 1));
  process.stdout.write(JSON.stringify(info) + '\n');
}

const cfg = readCfg();
const wavDir = String(cfg.voiceWavDir || path.join(dataDir, 'voice'));
const voice = String(cfg.ttsVoice || 'huilan-indexTTS2-8100');
const rate = Number.isFinite(Number(cfg.ttsRate)) ? Number(cfg.ttsRate) : 1;
mkdirSync(wavDir, { recursive: true });
if (!text) fail('empty text');

// 同一个文本 -> 同一个文件，重复台词直接命中缓存。
const jobId = 'huilan-tts-' + createHash('sha1').update(voice + '|' + rate + '|' + text).digest('hex').slice(0, 16);
const wav = path.join(wavDir, jobId + '.wav');
if (existsSync(wav) && wavDurationSec(wav) > 0.1) {
  finish(jobId, wav, { cached: true });
  process.exit(0);
}

// 61945 是我们自己的 worker；它会管 8100 的按需拉起。这里只等它，绝不换一份别的声音。
const workerUrl = String(process.env.WHALE_TTS_URL || 'http://127.0.0.1:61945').replace(/\/+$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function health() {
  try {
    const r = await fetch(workerUrl + '/health', { signal: AbortSignal.timeout(1200) });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    return j && j.ok ? j : null;
  } catch { return null; }
}
async function callWorker() {
  const r = await fetch(workerUrl + '/tts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, voice, rate }),
    // 首次唤醒 8100 要加载模型，再算上这轮推理：给足 4 分钟。
    signal: AbortSignal.timeout(240000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j || !j.ok || !j.job_id) throw new Error((j && j.error) || ('TTS worker HTTP ' + r.status));
  return j;
}

try {
  if (!(await health())) {
    const workerPath = path.join(here, 'tts-worker.mjs');
    if (!existsSync(workerPath)) throw new Error('TTS worker 不存在：' + workerPath);
    const child = spawn(process.execPath, [workerPath], {
      detached: true, stdio: 'ignore', windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', WHALE_PET_PORT: String(process.env.WHALE_TTS_PORT || 61945), WHALE_TTS_PORT: String(process.env.WHALE_TTS_PORT || 61945) },
    });
    child.on('error', () => {});
    child.unref();
    for (let i = 0; i < 40; i++) { await sleep(300); if (await health()) break; }
    if (!(await health())) throw new Error('TTS worker 61945 没起来');
  }
  const j = await callWorker();
  finish(j.job_id, j.wav, j.cached ? { cached: true } : {});
  process.exit(0);
} catch (e) {
  fail(e && e.message ? e.message : e);
}
