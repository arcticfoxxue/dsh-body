#!/usr/bin/env node
// 给鲸语仓库打「桌宠舞台」补丁。
// 为什么需要：壳子要的东西原版鲸语没有 —— ?stage=1 的无 UI 舞台、preserveDrawingBuffer（像素级穿透要读 alpha）、
// 场景命中框 data-hit、把 engine/model 暴露到 window 给壳子接管、指针追踪、常驻外观（拆分/换装）层，
// 以及 model_profile.py 里给舞台用的「表情名 → 参数」表。
// 设计原则：只做最小插入，跑两遍结果一样（幂等）；先全部试算，任何一处锚点对不上就整体不写（绝不半打）。
//
//   node patch/apply-jingyu.mjs --repo "D:/jingyu-live2d-agent"            # 打补丁（自动备份）
//   node patch/apply-jingyu.mjs --repo "..." --check                      # 逐项 ok/fail，不写
//   node patch/apply-jingyu.mjs --repo "..." --revert                     # 逐项撤回（9 处全覆盖）
//   另加 --json 结构化输出（向导/doctor 用）；--force 跳过版本校验。
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const getArg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
const CHECK = args.includes('--check');
const REVERT = args.includes('--revert');
const JSON_OUT = args.includes('--json');
const FORCE = args.includes('--force');
const repo = getArg('--repo') || process.env.WHALE_PET_REPO || '';
const EXPECTED_VERSION = '1.4.0-beta.3';

if (!repo) {
  console.error('用法：node patch/apply-jingyu.mjs --repo <鲸语仓库目录> [--check|--revert] [--json] [--force]');
  process.exit(2);
}

const webDir = path.join(repo, 'web');
const files = {
  app: path.join(webDir, 'app.mjs'),
  engine: path.join(webDir, 'engine.mjs'),
  modelProfile: path.join(repo, 'model_profile.py'),
};
for (const [k, f] of Object.entries(files)) {
  if (!fs.existsSync(f)) {
    const where = k === 'modelProfile' ? '（鲸语根目录）' : '（--repo 要指到含 server.py 和 web/ 的那一层）';
    console.error(`找不到 ${k}: ${f} ${where}`);
    process.exit(2);
  }
}

// —— 鲸语版本 ——
function readVersion() {
  try {
    const beta = JSON.parse(fs.readFileSync(path.join(repo, 'beta.json'), 'utf8'));
    if (beta && typeof beta.version === 'string') return beta.version;
  } catch { /* 没有 beta.json 就按未知处理 */ }
  return '';
}
const VERSION = readVersion();
const VERSION_OK = VERSION === EXPECTED_VERSION;

const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, s) => fs.writeFileSync(f, s, 'utf8');
const MARK = 'whale-pet-patch';
const bak = (f) => f + '.whale-pet-bak';
function backupOnce(f) { if (!fs.existsSync(bak(f))) fs.copyFileSync(f, bak(f)); }

// 只替换一次；锚点不在就抛错（绝不静默跳过写坏文件）
function insertAfter(s, anchor, text, what) {
  if (!s.includes(anchor)) throw new Error(`${what}：找不到锚点 ${JSON.stringify(anchor.slice(0, 60))}，鲸语版本可能变了`);
  return s.replace(anchor, () => anchor + text);
}
function insertBefore(s, anchor, text, what) {
  if (!s.includes(anchor)) throw new Error(`${what}：找不到锚点 ${JSON.stringify(anchor.slice(0, 60))}，鲸语版本可能变了`);
  return s.replace(anchor, () => text + anchor);
}
function replaceOnce(s, anchor, text, what) {
  if (!s.includes(anchor)) throw new Error(`${what}：找不到锚点 ${JSON.stringify(anchor.slice(0, 60))}，鲸语版本可能变了`);
  return s.replace(anchor, () => text);
}
function removeText(s, text, what) {
  if (!s.includes(text)) return s; // 已经没了（例如手改版注释不同），当无事
  return s.replace(text, () => '');
}

// —— app.mjs 片段 ——
const STAGE_CSS = `// ${MARK}:stage-mode — 桌宠/直播舞台：无 UI、可读像素、暴露 engine
const stageMode=search.get('stage')==='1'||search.get('stage')==='true'||search.get('view')==='stage';
if(stageMode){
  document.documentElement.classList.add('stage-mode');
  // beta.3 的 style.css 里已经没有任何 .stage-mode 规则（beta.2 时代有），
  // 只加 class 等于没加：外壳透明窗里会看到整个网页。所以这里自带一段样式。
  const st=document.createElement('style');
  st.textContent=\`
    html.stage-mode,html.stage-mode body{background:transparent!important;overflow:hidden!important;margin:0!important}
    html.stage-mode .topbar,html.stage-mode .director,html.stage-mode .score,
    html.stage-mode .transport,html.stage-mode .stage-options,html.stage-mode .stage-heading,
    html.stage-mode .stage-caption,html.stage-mode .view-switch,html.stage-mode .scene-grid,
    html.stage-mode .orbit,html.stage-mode .orbit-two,html.stage-mode .scene-word,
    html.stage-mode .stage-halo,html.stage-mode .backend-controls,html.stage-mode .export-controls,
    html.stage-mode .stage-panel footer,html.stage-mode .live-pill{display:none!important}
    html.stage-mode .workspace{display:block!important;min-height:0!important;max-width:none!important;margin:0!important}
    html.stage-mode .stage-panel{padding:0!important;background:transparent!important;height:100vh;display:block!important}
    html.stage-mode .scene{height:100vh!important;min-height:0!important;max-height:none!important;border-radius:0!important;
      background:transparent!important;box-shadow:none!important}\`;
  document.head.appendChild(st);
}
`;
const SEARCH_LINE = 'const search=new URLSearchParams(location.search);\n';

const APP_ANCHOR_BETA3 = "const comparisonMode=new URLSearchParams(location.search).get('comparison')==='1';";
const APP_ANCHOR_BETA2 = "const comparisonMode=search.get('comparison')==='1';";
const APP_ANCHOR3 = "const comparisonMode=new URLSearchParams(location.search).get('comparison')==='1';";

const PRESERVE_BLOCK = `// ${MARK}:preserve — 像素级穿透要能读 canvas alpha
powerPreference:'high-performance',preserveDrawingBuffer:!!(search.get('stage'))`;

const FPS_BLOCK = `  // ${MARK}:fps — 高刷屏 rAF 会跑满 144/165Hz，而 Live2D 每帧要参数求解+物理+蒙皮；
  // 桌宠没有 144fps 的需求，默认锁 60。?fps=0 不限，?fps=90 可单独放宽。
  {
    const raw = search.get('fps');
    const tf = raw === null ? 60 : Number(raw);
    pixi.ticker.maxFPS = Number.isFinite(tf) && tf >= 0 ? tf : 60;
  }
`;

const CLIP_BLOCK = `
  // ${MARK}:clip-mask — 遮罩缓冲默认 256×256，还要被 49 个遮罩上下文瓜分
  // （每份约 32×32 再放大到整屏），蓝色叠加层被尾巴网格裁出来时边缘糊成毛边。
  // 提到 2048 后边缘干净，帧率仍是锁 60。
  (function boostClippingMask(){
    let tries=0;
    const step=()=>{
      const cm=model.internalModel.renderer&&model.internalModel.renderer._clippingManager;
      if(cm&&typeof cm.setClippingMaskBufferSize==='function'){
        if(cm.getClippingMaskBufferSize()<2048){cm.setClippingMaskBufferSize(2048);cm._maskTexture=null;cm._colorBuffer=null;cm._currentFrameNo=0;}
        return;
      }
      if(tries++<180)requestAnimationFrame(step);
    };
    step();
  })();`;

const EXPOSE_BLOCK = `
  if(stageMode){// ${MARK}:expose — 壳子从这里接管：指针、命中框
    $('gaze-toggle')&&($('gaze-toggle').checked=true);window.__stageEngine=engine;window.__stageModel=model;
    if(window.petCursor&&typeof window.petCursor.on==='function')window.petCursor.on(c=>{if(!engine)return;engine.pointer=c?{x:c.x,y:c.y}:null;engine.gaze=c?{x:c.x,y:c.y}:null;});
    setInterval(()=>{try{const b=model.getBounds();$('scene').dataset.hit=[b.x,b.y,b.width,b.height].map(n=>n.toFixed(1)).join(',');}catch{}},200);}`;

const FIT_ANCHOR = ",view='portrait',ready=false";
const FIT_REPLACEMENT = `,// ${MARK}:fit — 外壳 ?fit=full 要全身，默认仍是近景
  view=(search.get('fit')==='full'?'full':'portrait'),ready=false`;

// —— engine.mjs 片段 ——
const PTR_BLOCK = `// ${MARK}:pointer — 指针追踪幅度（参数刻度）：AngleX 转头/上身，AngleY 俯仰，LeanInput 前后探身
const PTR={x:18,y:12,z:14,lean:26,px:4};
`;
const POINTER_STAGE = ".add('pointer',15,c=>this.applyPointer(c))";
const POINTER_METHOD = `  // ${MARK}:pointer 留三成待机底噪，头和上身跟着指针走；指针靠下时 LeanInput 让身子前探，髋腿由作者物理带着弯
  applyPointer({set,target}){
    const p=this.pointer;if(!p)return;
    const x=Math.max(-1,Math.min(1,p.x)),y=Math.max(-1,Math.min(1,p.y));
    const add=(id,v,keep=0.35)=>set(id,(target.get(id)??0)*keep+v);
    add('AngleX',x*PTR.x);add('AngleY',y*PTR.y);add('AngleZ',x*PTR.z,0.3);
    add('LeanInput',y*PTR.lean,0.2);add('PositionX',x*PTR.px,0.3);
  }
`;

const STICKY_INIT_ANCHOR = "this.current=new Map();this.clock=0;this.elapsed=0;this.job=null;this.paused=false;this.idle=true;this.amplitude=1;this.gaze=null;this.frames=0;this.lastStatus='idle';";
const STICKY_INIT_BLOCK = `
    // ${MARK}:sticky -- 常驻外观（拆分/换装）。表达式本身是「淡出回 0」的，这里另开一层，
    // 每帧把参数重新写成目标值，直到 clearSticky()。按参数 id 存，所以脱鞋 + 换裙子可以共存；
    // 同一个参数上的两项（体型1 / 体型2 / 默认体型）会互相顶替。
    this.sticky=new Map();this.stickyStrength=1;`;

const STICKY_STAGE_ANCHOR = "      .add('expression',50,c=>this.applyExpressions(c)).add('commit',60,c=>this.commit(c));";
const STICKY_STAGE_LINE = "      .add('sticky',45,c=>this.applySticky(c))\n";

const STICKY_METHODS = `  // ${MARK}:sticky（多槽位：不同参数共存，同参数顶替）
  stickyNames(){return [...new Set([...this.sticky.values()].map(v=>v.name))];}
  setSticky(name,strength=1){
    const table=this.profile.expressions||{};
    if(name===null||name===undefined||name===''){return this.clearSticky();}
    const exp=table[name];
    if(!exp)return {ok:false,error:'未知外观 ' + name};
    const str=Math.max(0,Math.min(1,Number(strength)||1));
    const replaced=[];
    for(const it of exp){
      const cur=this.sticky.get(it.Id);
      if(cur&&cur.name!==name&&!replaced.includes(cur.name))replaced.push(cur.name);
      this.sticky.set(it.Id,{value:it.Value,blend:it.Blend||'Add',name,strength:str});
      this.managed.add(it.Id);
    }
    for(const r of replaced)this._dropStickyName(r);
    return {ok:true,name,replaced,names:this.stickyNames(),params:[...this.sticky.keys()],strength:str};
  }
  _dropStickyName(name){
    for(const [id,v] of [...this.sticky])if(v.name===name)this.sticky.delete(id);
  }
  clearSticky(name){
    if(name===null||name===undefined||name===''){this.sticky.clear();return {ok:true,cleared:'all',names:[]};}
    this._dropStickyName(name);
    return {ok:true,cleared:name,names:this.stickyNames()};
  }
  getSticky(){return {ok:true,names:this.stickyNames(),params:[...this.sticky.entries()].map(([id,v])=>({id,...v}))};}
  applySticky({target,set}){
    if(!this.sticky.size)return;
    for(const [id,v] of this.sticky){
      const p=this.params.get(id);if(!p)continue;
      const base=target.get(id)??p.default;
      set(id,blendExpression(base,v.value,v.strength,v.blend));
    }
  }
`;
const STICKY_START_ANCHOR = '  start(job){';

// —— model_profile.py 片段 ——
const PY_ANCHOR = "'idleMotion':MOTIONS['IDLE'],\n";
const PY_BLOCK = `${PY_ANCHOR}               # ${MARK}:expressions -- 表情名 → 参数表，供舞台的「粘住外观」用（拆分/换装要常驻）
               'expressions':{name:e['Parameters'] for name,e in EXPRESSIONS.items()},
`;
const PY_PROBE = "'expressions':{name:e['Parameters']";

// —— 9 处逻辑补丁 ——
const PATCHES = [
  {
    id: 'app:stage-mode',
    title: '无 UI 舞台（?stage=1）+ search 定义 + 舞台 CSS',
    probe: (s) => s.includes('const stageMode='),
    apply(s) {
      if (s.includes('const stageMode=')) return s;
      const anchor = s.includes(APP_ANCHOR_BETA3) ? APP_ANCHOR_BETA3 : s.includes(APP_ANCHOR_BETA2) ? APP_ANCHOR_BETA2 : null;
      if (!anchor) throw new Error("app.mjs 锚点 1 缺失（comparisonMode 行），鲸语版本可能变了");
      // beta.3 没有 search 变量，而本补丁后面几处都用了 search，必须在这里补一个
      const needsSearch = !/const\s+search\s*=/.test(s);
      return replaceOnce(s, anchor, (needsSearch ? SEARCH_LINE : '') + STAGE_CSS + anchor, 'app:stage-mode');
    },
    revert(s) {
      // beta.3 形态（comparisonMode 用内联 URLSearchParams）说明 search 是我们加的，一起撤掉
      if (s.includes(APP_ANCHOR_BETA3)) s = removeText(s, SEARCH_LINE + STAGE_CSS, 'app:stage-mode');
      return removeText(s, STAGE_CSS, 'app:stage-mode');
    },
  },
  {
    id: 'app:preserve',
    title: 'preserveDrawingBuffer（像素级穿透读 alpha）',
    probe: (s) => s.includes('preserveDrawingBuffer'),
    apply(s) {
      if (s.includes('preserveDrawingBuffer')) return s;
      const anchor = "powerPreference:'high-performance'";
      return replaceOnce(s, anchor, PRESERVE_BLOCK, 'app:preserve');
    },
    revert(s) {
      // 插入体里带着原锚点，撤回时要把它还回去，而不是整段删掉
      const anchor = "powerPreference:'high-performance'";
      if (s.includes(PRESERVE_BLOCK)) return s.replace(PRESERVE_BLOCK, () => anchor);
      // 手改版可能是 marker 行 + 行内 anchor 的写法
      return s.replace(/\/\/ whale-pet-patch:preserve[^\n]*\n(?=powerPreference:'high-performance',preserveDrawingBuffer)/, () => '');
    },
  },
  {
    id: 'app:fps',
    title: '锁帧（默认 60fps，?fps= 可调）',
    probe: (s) => s.includes('pixi.ticker.maxFPS'),
    apply(s) {
      if (s.includes('pixi.ticker.maxFPS')) return s;
      const anchor = '  PIXI.live2d.Live2DModel.registerTicker(PIXI.Ticker);';
      return insertBefore(s, anchor, FPS_BLOCK, 'app:fps');
    },
    revert(s) { return removeText(s, FPS_BLOCK, 'app:fps'); },
  },
  {
    id: 'app:clip-mask',
    title: '遮罩缓冲 256 → 2048（修尾巴蓝边毛边）',
    probe: (s) => s.includes('boostClippingMask'),
    apply(s) {
      if (s.includes('boostClippingMask')) return s;
      const anchor = 'pixi.stage.addChild(model);';
      return replaceOnce(s, anchor, anchor + CLIP_BLOCK, 'app:clip-mask');
    },
    revert(s) { return removeText(s, CLIP_BLOCK, 'app:clip-mask'); },
  },
  {
    id: 'app:expose',
    title: '暴露 __stageEngine / 指针订阅 / data-hit 命中框',
    probe: (s) => s.includes('__stageEngine'),
    apply(s) {
      if (s.includes('__stageEngine')) return s;
      const anchor = "$('scene').dataset.ready='true';";
      return replaceOnce(s, anchor, anchor + EXPOSE_BLOCK, 'app:expose');
    },
    revert(s) { return removeText(s, EXPOSE_BLOCK, 'app:expose'); },
  },
  {
    id: 'app:fit',
    title: '支持 ?fit=full（外壳的全身/近景开关）',
    probe: (s) => s.includes("view=(search.get('fit')"),
    apply(s) {
      if (s.includes("view=(search.get('fit')")) return s;
      return replaceOnce(s, FIT_ANCHOR, FIT_REPLACEMENT, 'app:fit');
    },
    revert(s) { return replaceOnce(s, FIT_REPLACEMENT, FIT_ANCHOR, 'app:fit（撤回）'); },
  },
  {
    id: 'engine:pointer',
    title: '指针阶段（头/上身/前探/侧移）',
    probe: (s) => s.includes('applyPointer'),
    apply(s) {
      if (s.includes('applyPointer')) return s;
      const clsAnchor = 'export class MotionEngine{';
      s = replaceOnce(s, clsAnchor, PTR_BLOCK + clsAnchor, 'engine:pointer(PTR)');
      const idleAnchor = ".add('idle',10,c=>this.applyIdle(c))";
      s = replaceOnce(s, idleAnchor, idleAnchor + POINTER_STAGE, 'engine:pointer(stage)');
      const motionAnchor = '  applyMotion(';
      s = insertBefore(s, motionAnchor, POINTER_METHOD, 'engine:pointer(method)');
      return s;
    },
    revert(s) {
      s = removeText(s, PTR_BLOCK, 'engine:pointer(PTR)');
      s = removeText(s, POINTER_STAGE, 'engine:pointer(stage)');
      return removeText(s, POINTER_METHOD, 'engine:pointer(method)');
    },
  },
  {
    id: 'engine:sticky',
    title: '常驻外观层（多槽位：不同参数共存，同参数顶替）',
    probe: (s) => s.includes('applySticky'),
    apply(s) {
      if (s.includes('applySticky')) return s;
      s = insertAfter(s, STICKY_INIT_ANCHOR, STICKY_INIT_BLOCK, 'engine:sticky(init)');
      s = insertBefore(s, STICKY_STAGE_ANCHOR, STICKY_STAGE_LINE, 'engine:sticky(stage)');
      s = replaceOnce(s, STICKY_START_ANCHOR, STICKY_METHODS + STICKY_START_ANCHOR, 'engine:sticky(methods)');
      return s;
    },
    revert(s) {
      s = removeText(s, STICKY_INIT_BLOCK, 'engine:sticky(init)');
      s = removeText(s, STICKY_STAGE_LINE, 'engine:sticky(stage)');
      if (s.includes(STICKY_METHODS)) s = removeText(s, STICKY_METHODS, 'engine:sticky(methods)');
      // 手改版注释措辞可能不同：兜底按 marker 行整段撤
      else s = s.replace(/ {2}\/\/ whale-pet-patch:sticky（[^\n]*\n[\s\S]*?\n  }\n(?=  start\()/, () => '');
      return s;
    },
  },
  {
    id: 'model-profile:expressions',
    title: 'profile.expressions（表情名 → 参数，23 项）',
    probe: (s) => s.includes(PY_PROBE),
    apply(s) {
      if (s.includes(PY_PROBE)) return s;
      return insertAfter(s, PY_ANCHOR, PY_BLOCK.slice(PY_ANCHOR.length), 'model_profile:expressions');
    },
    revert(s) {
      // 优先按「我们插入的两行」撤；注释措辞不同则只撤 expressions 行
      if (s.includes(PY_BLOCK)) return s.replace(PY_BLOCK, () => PY_ANCHOR);
      return s.replace(/^ *#[^\n]*whale-pet-patch[^\n]*\n(?= *'expressions':\{name:e\['Parameters'\])/m, () => '')
              .replace(/^ *'expressions':\{name:e\['Parameters'\][^\n]*\n/m, () => '');
    },
  },
];

const fileKey = (id) => (id.startsWith('app:') ? 'app' : id.startsWith('engine:') ? 'engine' : 'modelProfile');

// —— 版本校验（其它版本先警告再问）——
function versionGate() {
  if (VERSION_OK) return true;
  const msg = VERSION
    ? `鲸语版本 ${VERSION} ≠ 期望 ${EXPECTED_VERSION}，补丁锚点可能对不上`
    : `读不到鲸语版本（beta.json 缺失），期望 ${EXPECTED_VERSION}`;
  if (CHECK || JSON_OUT) { console.error('⚠ ' + msg); return true; }
  if (FORCE) { console.error('⚠ ' + msg + '（--force，继续）'); return true; }
  if (!process.stdin.isTTY) {
    console.error('⚠ ' + msg);
    console.error('非交互环境已中止：确认要打就加 --force；或先升级/降级鲸语到 ' + EXPECTED_VERSION + '。');
    return false;
  }
  process.stderr.write('⚠ ' + msg + '\n继续打补丁吗？其他版本的锚点可能已经变了。[y/N] ');
  const ans = (readSyncStdin() || '').trim().toLowerCase();
  return ans === 'y' || ans === 'yes';
}
function readSyncStdin() {
  const buf = Buffer.alloc(64);
  try {
    const n = fs.readSync(0, buf, 0, buf.length, null);
    return n > 0 ? buf.slice(0, n).toString('utf8') : '';
  } catch { return ''; }
}

const results = [];
function out(line) { if (!JSON_OUT) console.log(line); }

if (REVERT) {
  for (const p of [...PATCHES].reverse()) {
    const key = fileKey(p.id);
    const s = read(files[key]);
    let next;
    try { next = p.revert(s); } catch (e) { results.push({ id: p.id, ok: false, note: e.message }); continue; }
    if (next !== s) { write(files[key], next); results.push({ id: p.id, ok: true, note: '已撤回' }); }
    else results.push({ id: p.id, ok: true, note: '本来就没打' });
  }
  const failed = results.filter((r) => !r.ok);
  if (JSON_OUT) console.log(JSON.stringify({ repo, version: VERSION, mode: 'revert', items: results }, null, 2));
  else {
    for (const r of results) console.log(`${r.ok ? '✔' : '✘'} ${r.id.padEnd(28)} ${r.note}`);
    console.log(`\n撤回完成：${results.length - failed.length}/${results.length}`);
  }
  process.exit(failed.length ? 1 : 0);
}

if (CHECK) {
  for (const p of PATCHES) {
    const s = read(files[fileKey(p.id)]);
    const ok = p.probe(s);
    results.push({ id: p.id, ok, title: p.title });
  }
  const okCount = results.filter((r) => r.ok).length;
  if (JSON_OUT) {
    console.log(JSON.stringify({ repo, version: VERSION, expectedVersion: EXPECTED_VERSION, versionOk: VERSION_OK, mode: 'check', ok: okCount === PATCHES.length, items: results }, null, 2));
  } else {
    console.log(`鲸语版本 ${VERSION || '(未知)'}${VERSION_OK ? ' ✔' : ` ✘ 期望 ${EXPECTED_VERSION}`}`);
    for (const r of results) console.log(`${r.ok ? '✔ ok  ' : '✘ fail'} ${r.id.padEnd(28)} ${r.title}`);
    console.log(`\n${okCount}/${PATCHES.length} ok${okCount === PATCHES.length ? '' : '  ← 不完整，换装/表情会缺功能'}`);
  }
  process.exit(okCount === PATCHES.length && VERSION_OK ? 0 : 1);
}

// —— 打补丁：先在内存里全部试算，全成功才落盘（绝不半打）——
if (!versionGate()) process.exit(1);
const sources = {};
for (const [k, f] of Object.entries(files)) sources[k] = read(f);
const next = { ...sources };
const notes = [];
const errors = [];
for (const p of PATCHES) {
  const key = fileKey(p.id);
  try {
    const after = p.apply(next[key]);
    if (after === next[key]) notes.push({ id: p.id, note: '已打过，跳过' });
    else { next[key] = after; notes.push({ id: p.id, note: '+ 已打' }); }
  } catch (e) {
    errors.push({ id: p.id, note: e.message });
  }
}
if (errors.length) {
  if (JSON_OUT) console.log(JSON.stringify({ repo, version: VERSION, mode: 'apply', ok: false, errors }, null, 2));
  else {
    for (const e of errors) console.error(`✘ ${e.id}: ${e.note}`);
    console.error('\n补丁失败，没有写入任何文件。请检查鲸语版本（期望 ' + EXPECTED_VERSION + '），或手动对照 README 的「补丁清单」。');
  }
  process.exit(1);
}
const changed = Object.keys(files).filter((k) => next[k] !== sources[k]);
for (const k of changed) { backupOnce(files[k]); write(files[k], next[k]); }

if (JSON_OUT) {
  console.log(JSON.stringify({ repo, version: VERSION, mode: 'apply', ok: true, changed: changed.map((k) => files[k]), items: notes }, null, 2));
} else {
  for (const n of notes) console.log(`${n.note.startsWith('+') ? ' +' : ' ='} ${n.id.padEnd(28)} ${n.note.replace('+ ', '')}`);
  console.log(changed.length ? `\n打完 ${PATCHES.filter((p) => !notes.find((n) => n.id === p.id && n.note.startsWith('='))).length} 处。重启鲸语（server.py）后生效。` : '\n没有改动任何文件（已经是最新状态）。');
  console.log('还原：node patch/apply-jingyu.mjs --repo "<同一个目录>" --revert');
}
