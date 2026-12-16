'use strict';
// 模型适配档案（P1）：把「外壳怎么认这个模型的部位」从代码里搬出来。
//
// 档案文件：<模型目录>/pet-profile.json
// 三种状态：
//   calibrated 精标   —— 档案存在且有效（涂色卡标定过）；28 部位按档案命中
//   builtin    精标   —— 没档案，但模型就是内置的大肥鱼；用内置档案（等价于出厂精标）
//   generic    通用   —— 没档案、也不是大肥鱼；退化为「通用粗区」（按部件包围盒 + 部件 kind），
//                        能点、能分「头/胸/腰/腿/脚」，但不保证 28 部位全中，界面上要明说
//   none       未标定 —— 模型目录没填/不存在/没有 *.model3.json
//
// 缺什么都不能崩：读不到、解析失败、字段不全，一律回退，并把原因写进 note。
const fs = require('node:fs');
const path = require('node:path');
const BUILTIN = require('./pet-profile-builtin.json');

const FILE_NAME = 'pet-profile.json';
const STATUS_LABEL = {
  calibrated: '精标',
  builtin: '精标（内置大肥鱼档案）',
  generic: '通用粗区（未标定）',
  none: '未标定（没有可用模型）',
};

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function findModel3(dir) {
  try {
    return fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith('.model3.json')) || '';
  } catch { return ''; }
}

// 粗略校验：格表尺寸自洽 + 部件表是对象。不追求完美，能把坏档案挡在门外就够。
function validate(raw) {
  const errs = [];
  if (!isObj(raw)) return ['不是 JSON 对象'];
  const pm = raw.pmap;
  if (!isObj(pm)) errs.push('缺 pmap');
  else {
    if (!Number.isFinite(pm.cols) || !Number.isFinite(pm.rows)) errs.push('pmap.cols/rows 不是数字');
    if (!Array.isArray(pm.rows_)) errs.push('pmap.rows_ 不是数组');
    else {
      if (pm.rows_.length !== pm.rows) errs.push(`pmap.rows_.length=${pm.rows_.length} ≠ pmap.rows=${pm.rows}`);
      const bad = pm.rows_.findIndex((r) => typeof r !== 'string' || r.length !== pm.cols);
      if (bad >= 0) errs.push(`pmap.rows_[${bad}] 长度不是 ${pm.cols}`);
    }
    for (const k of ['x0', 'x1', 'y0', 'y1']) if (!Number.isFinite(pm[k])) errs.push(`pmap.${k} 不是数字`);
  }
  if (raw.partGrid !== undefined && !isObj(raw.partGrid)) errs.push('partGrid 不是对象');
  if (raw.partKind !== undefined && !isObj(raw.partKind)) errs.push('partKind 不是对象');
  if (raw.splits !== undefined && !Array.isArray(raw.splits)) errs.push('splits 不是数组');
  return errs;
}

// 空格表：paintZone 直接判不中，让页面退回「部件 kind + 几何」的通用粗区
const EMPTY_PMAP = { x0: 0, x1: 1, y0: 0, y1: 1, cols: 0, rows: 0, ax: 0, ay: 0, fx: 0, fy: 0, rows_: [] };

function load(modelDir) {
  const dir = String(modelDir || '').trim();
  const model3 = dir ? findModel3(dir) : '';
  const file = dir ? path.join(dir, FILE_NAME) : '';
  let raw = null;
  let note = '';

  if (!dir) note = '还没填模型目录';
  else if (!model3) note = `模型目录里没有 *.model3.json：${dir}`;
  else if (fs.existsSync(file)) {
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { note = `档案解析失败：${e.message}`; }
    if (raw) {
      const errs = validate(raw);
      if (errs.length) { note = `档案无效（${errs.join('；')}），已回退`; raw = null; }
    }
  }

  let status;
  if (!dir || !model3) status = 'none';
  else if (raw) status = 'calibrated';
  else if (model3 === BUILTIN.model3) status = 'builtin';
  else status = 'generic';

  const base = raw || (status === 'builtin' ? BUILTIN : null);
  const profile = base
    ? {
        version: base.version || 1,
        name: base.name || (model3 ? model3.replace(/\.model3\.json$/i, '') : ''),
        model3,
        zones: isObj(base.zones) && Object.keys(base.zones).length ? base.zones : BUILTIN.zones,
        pmap: base.pmap || EMPTY_PMAP,
        partGrid: base.partGrid || {},
        partKind: base.partKind || {},
        splits: Array.isArray(base.splits) && base.splits.length ? base.splits : [],
        tempExpressions: Array.isArray(base.tempExpressions) ? base.tempExpressions : [],
        gestures: Array.isArray(base.gestures) ? base.gestures : [],
      }
    : {
        version: 1, name: '', model3,
        zones: BUILTIN.zones, pmap: EMPTY_PMAP, partGrid: {}, partKind: {}, splits: [], tempExpressions: [], gestures: [],
      };

  const describe = {
    status,
    label: STATUS_LABEL[status],
    file,
    model3,
    note: note || (status === 'generic' ? '这个模型没有 pet-profile.json，按通用粗区跑；想要 28 部位全中请标定一次' : ''),
    zones: Object.keys(profile.zones || {}).length,
    parts: Object.keys(profile.partGrid || {}).length,
    kinds: Object.keys(profile.partKind || {}).length,
    splits: (profile.splits || []).length,
  };

  return { status, describe, profile, builtin: BUILTIN };
}

module.exports = { load, validate, FILE_NAME, STATUS_LABEL, BUILTIN, EMPTY_PMAP };
