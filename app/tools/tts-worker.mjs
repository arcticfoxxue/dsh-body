// 回澜桌宠 · TTS worker（隔离测试版）
// 协议照原 whale-pet-shell 的 61945：“GET /health”“POST /tts -> { ok, job_id, duration, wav }”。
// 合成器不再走 Windows SAPI，改成找鲸伴的声音：8100 的 IndexTTS2。
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, renameSync, openSync, closeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = String(process.env.WHALE_PET_DATA || path.join(here, '..', 'data'));
const port = Number(process.env.WHALE_TTS_PORT || 61945);
const upstream = String(process.env.HUILAN_TTS_URL || 'http://127.0.0.1:8100').replace(/\/+$/, '');
// 8100 是 工作间的 TTS 常驻服务；它按需起、也可能自己退。这里不能假设它一直活着，
// 否则上游一断，鲸壳就会静默回退到 Windows SAPI（声音突然变成微软自带）。
const upstreamPy = String(process.env.HUILAN_TTS_PYTHON || 'python');
const upstreamScript = String(process.env.HUILAN_TTS_SERVER || path.join(here, '..', '..', '..', 'tts', 'tts_server.py'));
const parentFlag = process.argv.find(a => a.startsWith('--parent-pid='));
const parentPid = Number((parentFlag && parentFlag.split('=')[1]) || process.env.WHALE_PET_PARENT_PID || 0) || 0;
let upstreamChild = null;
let shuttingDown = false;
let reviving = null;
function note(line) {
  try { appendFileSync(path.join(dataDir, 'tts-worker.log'), new Date().toISOString() + ' ' + line + '\n'); } catch {}
}
async function probeUpstream(timeoutMs = 1500) {
  try {
    const r = await fetch(upstream + '/health', { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return 'down';
    const j = await r.json().catch(() => null);
    // 8100 活着但 loaded:false 有两种情况：正在加载，或已因全屏/空闲释放了模型。
    // 后者不会自己再加载，必须让真正的合成请求进去触发 ensure_model()；不能在这里干等 ready。
    return j && j.ok ? (j.loaded ? 'ready' : 'idle') : 'down';
  } catch { return 'down'; }
}
async function ensureUpstream(timeoutMs = 150000) {
  let state = await probeUpstream();
  if (state === 'ready') return;
  if (state === 'idle') { note('upstream 8100 alive but model unloaded -> request will reload'); return; }
  if (state === 'down') {
    if (!reviving) {
      reviving = (async () => {
        try {
          // 必须给它真实的文件句柄：stdio:'ignore' 时模型加载线程的 tqdm 写 stderr 会失败，
          // HTTP 端口虽然活着，loaded 却永远停在 false。
          const outFd = openSync(path.join(dataDir, 'tts8100.out.log'), 'a');
          const errFd = openSync(path.join(dataDir, 'tts8100.err.log'), 'a');
          let child;
          try {
            child = spawn(upstreamPy, [upstreamScript], {
              cwd: path.dirname(upstreamScript), detached: true, stdio: ['ignore', outFd, errFd], windowsHide: true,
            });
          } finally { closeSync(outFd); closeSync(errFd); }
          upstreamChild = child;
          child.on('error', e => { if (upstreamChild === child) upstreamChild = null; note('spawn upstream error: ' + e.message); });
          child.on('exit', (code, signal) => {
            if (upstreamChild === child) upstreamChild = null;
            note('upstream 8100 exited pid=' + child.pid + ' code=' + code + ' signal=' + signal + ' shuttingDown=' + shuttingDown);
          });
          child.unref();
          note('upstream down -> spawned 8100 pid=' + child.pid);
        } catch (e) { note('spawn upstream failed: ' + e.message); }
      })().finally(() => { reviving = null; });
    }
    await reviving;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1500));
    state = await probeUpstream();
    if (state === 'ready') { note('upstream 8100 ready'); return; }
    if (state === 'down' && !reviving) {
      // 起来过程中又掉了：再补一次。
      return ensureUpstream(Math.max(30000, deadline - Date.now()));
    }
  }
  throw new Error('8100 TTS 没能在 ' + Math.round(timeoutMs / 1000) + ' 秒内就绪');
}

function readCfg() {
  try { return JSON.parse(readFileSync(path.join(dataDir, 'config.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
}
const cfg = readCfg();
const wavDir = String(cfg.voiceWavDir || path.join(dataDir, 'voice'));
mkdirSync(wavDir, { recursive: true });

function wavInfo(file) {
  try {
    const b = readFileSync(file);
    if (b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') return { duration: 0, rate: 0 };
    let off = 12, byteRate = 0, dataSize = 0;
    while (off + 8 <= b.length) {
      const id = b.toString('ascii', off, off + 4);
      const size = b.readUInt32LE(off + 4);
      const body = off + 8;
      if (id === 'fmt ') byteRate = b.readUInt32LE(body + 8);
      if (id === 'data') { dataSize = Math.min(size, b.length - body); break; }
      off = body + size + (size % 2);
    }
    return { duration: byteRate > 0 ? dataSize / byteRate : 0, rate: byteRate };
  } catch { return { duration: 0, rate: 0 }; }
}

const inflight = new Map();
function synthesize(text, voice, rate) {
  const jobId = 'huilan-tts-' + createHash('sha1').update(voice + '|' + rate + '|' + text).digest('hex').slice(0, 16);
  const wav = path.join(wavDir, jobId + '.wav');
  if (existsSync(wav) && wavInfo(wav).duration > 0.1) {
    return Promise.resolve({ job_id: jobId, duration: +wavInfo(wav).duration.toFixed(3), wav, cached: true });
  }
  if (inflight.has(jobId)) return inflight.get(jobId);
  const p = (async () => {
    if (!text) throw new Error('empty text');
    // 同一时刻只给 8100 发一个请求；它的服务端本来也是串行合成。
    // 8100 若中途退场，先把它拉起来再重试一次；不让上层静默回退到 SAPI。
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await ensureUpstream();
        const r = await fetch(upstream + '/v1/audio/speech', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ input: text, voice: 'default', response_format: 'wav' }),
          signal: AbortSignal.timeout(180000),
        });
        const buf = Buffer.from(await r.arrayBuffer());
        if (!r.ok) {
          let msg = buf.toString('utf8').slice(0, 300);
          try { const j = JSON.parse(msg); msg = j.error || j.message || msg; } catch {}
          throw new Error('8100 HTTP ' + r.status + ': ' + msg);
        }
        if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('8100 返回的不是 WAV（' + buf.length + 'B）');
        const tmp = wav + '.part-' + process.pid;
        writeFileSync(tmp, buf);
        renameSync(tmp, wav);
        const d = wavInfo(wav).duration;
        if (!(d > 0.05)) throw new Error('8100 返回了空音频');
        return { job_id: jobId, duration: +d.toFixed(3), wav };
      } catch (e) {
        lastErr = e;
        note('synthesize attempt ' + attempt + ' failed: ' + (e && e.message || e));
        if (attempt === 2) throw e;
      }
    }
    throw lastErr;
  })().finally(() => inflight.delete(jobId));
  inflight.set(jobId, p);
  return p;
}

let queue = Promise.resolve();
const server = createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true, port, pid: process.pid, parentPid, ownsUpstream: !!upstreamChild, ownedUpstreamPid: upstreamChild?.pid || null, wavDir, engine: 'huilan-indexTTS2-8100', upstream });
  if (req.method === 'POST' && req.url === '/shutdown') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, pid: process.pid, shuttingDown: true }), () => setTimeout(() => shutdown('http'), 40));
    return;
  }
  if (req.method !== 'POST' || req.url !== '/tts') return send(404, { ok: false, error: 'not found' });
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 20000) req.destroy(); });
  req.on('end', () => {
    queue = queue.catch(() => {}).then(async () => {
      try {
        const j = JSON.parse(raw || '{}');
        const text = String(j.text || '').trim();
        if (!text) return send(400, { ok: false, error: 'empty text' });
        const conf = readCfg();
        const voice = String(j.voice || conf.ttsVoice || 'default');
        const rate = Number.isFinite(Number(j.rate)) ? Number(j.rate) : 1;
        const r = await synthesize(text, voice, rate);
        send(200, { ok: true, ...r, engine: 'huilan-indexTTS2-8100' });
      } catch (e) { note('tts error: ' + (e && e.stack || e)); send(500, { ok: false, error: e.message }); }
    });
  });
});
server.listen(port, '127.0.0.1', () => {
  console.log('huilan tts worker (IndexTTS2 8100) listening on 127.0.0.1:' + port);
  try { writeFileSync(path.join(dataDir, 'tts-worker.log'), new Date().toISOString() + ' listening on ' + port + ' upstream=' + upstream + '\n'); } catch {}
});

function pidAlive(pid) {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}
function killUpstreamTree() {
  const child = upstreamChild;
  upstreamChild = null;
  if (!child || !child.pid) return;
  try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (e) { note('kill upstream failed: ' + e.message); }
}
function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  note('shutdown reason=' + reason + ' pid=' + process.pid + ' parentPid=' + parentPid + ' ownedUpstream=' + (upstreamChild?.pid || 'none'));
  killUpstreamTree();
  try { server.closeAllConnections?.(); } catch {}
  try { server.close(); } catch {}
  setTimeout(() => process.exit(0), 40).unref?.();
}
if (parentPid > 0) {
  note('watching parent pid=' + parentPid);
  setInterval(() => {
    if (!pidAlive(parentPid)) shutdown('parent-gone');
  }, 2000).unref?.();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGHUP', () => shutdown('SIGHUP'));
