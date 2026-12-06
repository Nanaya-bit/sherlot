'use strict';
/**
 * 一键打包 data/：赛前按一下，手里有份能带走的档案
 *
 * 为什么不是"再拷一份 state.json"：
 *   真档案 488KB，里面有线索、消息、日程、几个助手各自的档案、按天留底。
 *   散着拷，早晚漏一个；漏的那个恰好是评委要看的那个。
 *   所以这里只做一件事——把整个 data/ 收进一个 zip，附一份说明，落成一次下载。
 *
 * 三条底线：
 *   ① 包里不能有 Key。apiKey / searchKey / asrKey / lanKey 全抹成空字符串，
 *      这样这个包可以直接发给评委、发到群里，不会把自己的账号带出去。
 *      代价是恢复之后要重填一次 Key，README 里写明。
 *   ② 只收档案，不默认收附件。docs/（生成的 Word/PDF）、files/、wallpaper.jpg
 *      体积大且能重建，默认跳过；?files=1 才带上。
 *   ③ 读不动、太大的文件跳过并记进清单，不许因为一个文件把整次导出搞黄。
 *
 * 不碰内存里的 store：只读磁盘上已经落好的那份。调用方要保证先 flush。
 */
const fs = require('fs');
const path = require('path');
const { zip } = require('./zip');

const MAX_FILE = 32 * 1024 * 1024;
const MAX_TOTAL = 96 * 1024 * 1024;

/** 这几把钥匙抹成空串；名字本身留在原处，恢复后一看就知道缺哪个 */
const SECRET_KEYS = ['apiKey', 'searchKey', 'asrKey', 'lanKey'];
const SECRET_SET = new Set(SECRET_KEYS);

/** 整个不收的目录 / 文件 */
const SKIP_DIRS = new Set(['.trash']);
const HEAVY_DIRS = new Set(['docs', 'files']);
const SKIP_FILE_RE = [/^\.DS_Store$/, /\.tmp$/i, /\.bak-\d+$/i, /\.crdownload$/i];

const HEAVY_WHY = '附件/成品，能重建；勾"连附件一起"才打包';

const p2 = n => String(n).padStart(2, '0');

function stamp(d) {
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate())
    + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
}

function fileName(d) {
  return 'sherlot-data-' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate())
    + '-' + p2(d.getHours()) + p2(d.getMinutes()) + '.zip';
}

/** 主档案先、全局配置次之、其余按路径排：人解开包第一眼看到的是最要紧的那份 */
function rank(rel) {
  if (rel === 'state.json') return 0;
  if (rel === 'assistants.json') return 1;
  if (rel === 'config.json') return 2;
  if (rel.startsWith('backups/')) return 3;
  return 4;
}

function walk(dir, root, includeFiles, out, skipped) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const ent of ents) {
    const abs = path.join(dir, ent.name);
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) { skipped.push({ name: rel + '/', why: '删掉的东西的临时堆' }); continue; }
      if (!includeFiles && HEAVY_DIRS.has(ent.name)) { skipped.push({ name: rel + '/', why: HEAVY_WHY }); continue; }
      walk(abs, root, includeFiles, out, skipped);
      continue;
    }
    if (!ent.isFile()) continue;
    if (SKIP_FILE_RE.some(re => re.test(ent.name))) { skipped.push({ name: rel, why: '临时文件/旧版散备份' }); continue; }
    if (!includeFiles && ent.name === 'wallpaper.jpg') { skipped.push({ name: rel, why: '背景图，能重新选；勾"连附件一起"才打包' }); continue; }
    let size = 0;
    try { size = fs.statSync(abs).size; } catch (e) { continue; }
    out.push({ rel, abs, size });
  }
}

/**
 * 把 JSON 里那几把钥匙抹掉，别的一律不动。
 * 不认识的形状原样返回——这里不是校验器，只负责"别把 Key 带出去"。
 */
function redact(v, hit) {
  if (Array.isArray(v)) return v.map(x => redact(x, hit));
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) {
      if (SECRET_SET.has(k)) {
        if (typeof v[k] === 'string' && v[k]) hit.add(k);
        out[k] = '';
      } else {
        out[k] = redact(v[k], hit);
      }
    }
    return out;
  }
  return v;
}

/** 解不开就按原样带出去（坏了也是证据），只是不在里面抹 Key */
function jsonOf(buf, hit) {
  let obj;
  try { obj = JSON.parse(buf.toString('utf8')); } catch (e) { return buf; }
  return Buffer.from(JSON.stringify(redact(obj, hit), null, 2), 'utf8');
}

function countsOf(dir) {
  const n = { messages: 0, clues: 0, cluesAll: 0, reminders: 0, assistants: 1 };
  try {
    const st = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    n.messages = (st.messages || []).length;
    // 和档案页同一个口径：只数还作数的那些；改口掉的单列，别让两处报两个数
    n.cluesAll = (st.clues || []).length;
    n.clues = (st.clues || []).filter(c => c && !c.supersededAt).length;
    n.reminders = (st.reminders || []).length;
  } catch (e) { /* 没有主档案就数不出来，按 0 算 */ }
  try {
    const reg = JSON.parse(fs.readFileSync(path.join(dir, 'assistants.json'), 'utf8'));
    if (Array.isArray(reg.list) && reg.list.length) n.assistants = reg.list.length;
  } catch (e) { }
  return n;
}

function versionOf() {
  try { return require('../package.json').version || ''; } catch (e) { return ''; }
}

function readme(m) {
  const c = m.counts || {};
  const lines = [
    'Sherlot 档案包',
    '',
    '打包时间   ' + stamp(new Date(m.at)),
    '来自       ' + m.dir,
    '版本       ' + (m.version || '—'),
    '里面是     ' + c.clues + ' 条线索 / ' + c.messages + ' 条消息 / '
      + c.reminders + ' 条日程 / ' + c.assistants + ' 个助手'
      + (c.cluesAll > c.clues ? '（线索另有 ' + (c.cluesAll - c.clues) + ' 条已改口，也一并带着）' : ''),
    '',
    '怎么用',
    '  1. 先关掉正在运行的 Sherlot（黑色窗口按 Ctrl+C）',
    '  2. 把包里这些文件按同名覆盖回项目的 data/ 目录：',
    '       state.json        主档案：线索、消息、日程',
    '       assistants.json   助手清单',
    '       backups/…         按天留底，只读，用来回退',
    '       assistants/…      其他助手各自的档案',
    '  3. 重新启动，在设置里重填一次 API Key',
    '',
    '关于 Key',
    '  包里所有 apiKey / searchKey / asrKey / lanKey 都已经抹成空字符串，',
    '  所以这个包可以放心发给别人看。代价是恢复之后要重填一次 Key。',
    '  config.redacted.json 只是给你看看当时的模型设置，别直接改名覆盖——',
    '  它里面没有 Key。',
    '',
    '没带的东西',
    '  · docs/、files/、wallpaper.jpg：体积大、能重建（导出时勾选就会带上）',
    '  · .trash/：删掉的东西的临时堆',
    '  · *.bak-*：旧版本留下的散备份，已经不再使用',
    ''
  ];
  if ((m.skipped || []).length) {
    lines.push('这次跳过的');
    for (const s of m.skipped.slice(0, 40)) lines.push('  · ' + s.name + ' — ' + s.why);
    if (m.skipped.length > 40) lines.push('  · …还有 ' + (m.skipped.length - 40) + ' 项');
    lines.push('');
  }
  return lines.join('\r\n');
}

/** 只数一遍，不打包：给设置里那行说明用 */
function info(o) {
  const dir = o && o.dir;
  if (!dir) throw new Error('不知道要打包哪个目录');
  const includeFiles = !!(o && o.includeFiles);
  const now = (o && o.now) || new Date();
  const picked = [];
  const skipped = [];
  walk(dir, dir, includeFiles, picked, skipped);
  return {
    name: fileName(now),
    at: now.toISOString(),
    dir,
    includeFiles,
    files: picked.length,
    bytes: picked.reduce((s, f) => s + f.size, 0),
    counts: countsOf(dir),
    skipped,
    secrets: SECRET_KEYS.slice()
  };
}

/**
 * @param {{dir:string, includeFiles?:boolean, now?:Date}} o
 * @returns {{name:string, buffer:Buffer, manifest:Object}}
 */
function make(o) {
  const dir = o && o.dir;
  if (!dir) throw new Error('不知道要打包哪个目录');
  const includeFiles = !!(o && o.includeFiles);
  const now = (o && o.now) || new Date();

  const picked = [];
  const skipped = [];
  walk(dir, dir, includeFiles, picked, skipped);
  picked.sort((a, b) => rank(a.rel) - rank(b.rel) || a.rel.localeCompare(b.rel));

  const hit = new Set();
  const files = {};
  const entries = [];
  let total = 0;

  for (const f of picked) {
    if (f.size > MAX_FILE) { skipped.push({ name: f.rel, why: '单个文件超过 32MB' }); continue; }
    if (total + f.size > MAX_TOTAL) { skipped.push({ name: f.rel, why: '包已经够大，后面的没带上' }); continue; }
    let buf;
    try { buf = fs.readFileSync(f.abs); } catch (e) { skipped.push({ name: f.rel, why: '读不出来：' + e.message }); continue; }
    if (/\.json$/i.test(f.rel)) buf = jsonOf(buf, hit);
    // 配置改名：解开时不会顺手盖掉真配置，Key 也就不会莫名其妙没了
    const name = f.rel === 'config.json' ? 'config.redacted.json' : f.rel;
    files[name] = buf;
    total += f.size;
    entries.push({ name, bytes: buf.length });
  }

  const manifest = {
    app: 'Sherlot',
    version: versionOf(),
    at: now.toISOString(),
    dir,
    includeFiles,
    counts: countsOf(dir),
    files: entries,
    skipped,
    redacted: Array.from(hit)
  };

  // 说明放最前面：解开包的人先看到"怎么用"，再看到一堆 json
  const ordered = Object.assign({
    'README.txt': readme(manifest),
    'manifest.json': JSON.stringify(manifest, null, 2)
  }, files);

  return { name: fileName(now), buffer: zip(ordered, now), manifest };
}

module.exports = { make, info, SECRET_KEYS };
