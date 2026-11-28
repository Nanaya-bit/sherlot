'use strict';
/**
 * Office 这一层：生成文件、把文件交给 Word/Excel/PowerPoint、顺手数一下成果
 *
 * 分工：
 *   docwrite.js —— 拼 XML，几毫秒出一份文件，不依赖装没装 Office
 *   这里       —— 只做三件事：落盘、调 COM 打开、导 PDF
 *
 * 安全边界：只跑三段写死的 PowerShell（打开 / 数数 / 导 PDF），
 * 不接受任何外部传进来的脚本片段；文件只落在 data/docs 里。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const store = require('./store');
const docwrite = require('./docwrite');
const outline = require('./outline');
const platform = require('./platform');

const IS_WIN = platform.IS_WIN;
// 成果文件跟着助手走：每个助手一个 docs 目录，互相看不见做过什么
function docsDir() { return path.join(store.dirOf(store.curId()), 'docs'); }

const KIND = {
  word: { key: 'word', ext: 'docx', label: 'Word', prog: 'Word.Application', exe: 'WINWORD.EXE', icon: 'W' },
  excel: { key: 'excel', ext: 'xlsx', label: 'Excel', prog: 'Excel.Application', exe: 'EXCEL.EXE', icon: 'X' },
  ppt: { key: 'ppt', ext: 'pptx', label: 'PowerPoint', prog: 'PowerPoint.Application', exe: 'POWERPNT.EXE', icon: 'P' }
};

const KIND_BY_EXT = { docx: 'word', doc: 'word', xlsx: 'excel', xls: 'excel', csv: 'excel', pptx: 'ppt', ppt: 'ppt' };

function ensure() {
  try { fs.mkdirSync(docsDir(), { recursive: true }); } catch (_) { }
}

function psArgs(script) {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

function ps(script, timeout) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', psArgs(script), {
      timeout: timeout || 25000,
      windowsHide: true,
      maxBuffer: 512 * 1024,
      encoding: 'utf8'
    }, (err, stdout, stderr) => {
      if (err && !String(stdout || '').trim()) {
        return reject(new Error((String(stderr || '').trim() || err.message || '调用失败').slice(0, 200)));
      }
      resolve(String(stdout || '').trim());
    });
  });
}

/** 错误信息对人说：别把 base64 命令行喷到界面上 */
function shortErr(e) {
  const m = String((e && e.message) || e || '').replace(/\s+/g, ' ').trim();
  if (!m) return '没有返回';
  if (/CLIXML|EncodedCommand|Command failed/i.test(m)) return '调用没有正常返回';
  return m.slice(0, 60);
}

/** 单引号包路径：PowerShell 里单引号内的单引号要写两遍 */
function q(p) {
  return "'" + String(p).replace(/'/g, "''") + "'";
}

function guessKind(file) {
  const ext = String(file || '').split('.').pop().toLowerCase();
  return KIND_BY_EXT[ext] || 'word';
}

/* ---------------- 有没有装 ---------------- */

let cached = null;
let cachedAt = 0;

async function detect(force) {
  if (!force && cached && Date.now() - cachedAt < 5 * 60e3) return cached;
  const fallback = {
    available: false, mode: 'system', word: { ok: false }, excel: { ok: false }, ppt: { ok: false },
    dir: docsDir(), note: ''
  };
  if (!IS_WIN) {
    cached = Object.assign({}, fallback, {
      note: '这台机器不走 Office 自动化：文件照样生成（原生 OOXML，不依赖装没装 Office），打开交给系统默认程序。'
    });
    cachedAt = Date.now();
    return cached;
  }
  let out = '';
  try {
    out = await ps(
      '$r=@();'
      + "foreach($p in @('Word.Application','Excel.Application','PowerPoint.Application')){"
      + '$ok=$false;'
      + 'try{ if([Type]::GetTypeFromProgID($p) -ne $null){$ok=$true} }catch{};'
      + '$r += ($p.Split(".")[0] + "=" + $ok) };'
      + '$r -join ";"', 12000);
  } catch (e) {
    out = '';
  }
  const map = {};
  for (const part of String(out).split(';')) {
    const [k, v] = part.split('=');
    if (k) map[k.trim()] = /true/i.test(v || '');
  }
  const res = {
    available: !!(map.Word || map.Excel || map.PowerPoint),
    mode: 'office',
    word: { ok: !!map.Word, label: 'Word', prog: KIND.word.prog },
    excel: { ok: !!map.Excel, label: 'Excel', prog: KIND.excel.prog },
    ppt: { ok: !!map.PowerPoint, label: 'PowerPoint', prog: KIND.ppt.prog },
    dir: docsDir(),
    note: map.Word || map.Excel || map.PowerPoint ? '' : '这台机器上没找到 Office（WPS 也能用，走的是系统关联）'
  };
  cached = res;
  cachedAt = Date.now();
  return res;
}

/* ---------------- 生成 ---------------- */

/**
 * @param {'word'|'excel'|'ppt'} kind
 * @param {Object} spec 统一内容格式
 * @param {{name?:string}} [opts]
 */
function save(kind, spec, opts) {
  const o = opts || {};
  const k = KIND[kind] || KIND.word;
  const buf = docwrite.build(k.key, spec);
  ensure();
  const name = o.name || docwrite.fileName(k.key, (spec && spec.title) || '成果');
  // 同名文件正被 Word 开着时会写不进去（EPERM），换个编号就是了，别覆盖他的东西
  let abs = path.join(docsDir(), name);
  if (fs.existsSync(abs)) {
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    for (let i = 2; i < 50 && fs.existsSync(abs); i++) {
      abs = path.join(docsDir(), `${stem}-${i}${ext}`);
    }
  }
  fs.writeFileSync(abs, buf);
  return {
    kind: k.key,
    label: k.label,
    icon: k.icon,
    name: path.basename(abs),
    path: abs,
    bytes: buf.length,
    stats: docwrite.stats(spec)
  };
}

/* ---------------- 交给 Office ---------------- */

function scriptOpen(kind, abs) {
  const p = q(abs);
  if (kind === 'excel') {
    return '$ErrorActionPreference="Stop";'
      + '$app = New-Object -ComObject Excel.Application;'
      + '$app.Visible = $true; $app.DisplayAlerts = $false;'
      + `$wb = $app.Workbooks.Open(${p});`
      + '$stats = "";'
      + 'try { $u = $wb.Worksheets.Item(1).UsedRange;'
      + ' $stats = "$($wb.Worksheets.Count)|$($u.Rows.Count)|$($u.Columns.Count)" } catch {};'
      + '"OPEN|" + $stats';
  }
  if (kind === 'ppt') {
    return '$ErrorActionPreference="Stop";'
      + '$app = New-Object -ComObject PowerPoint.Application;'
      + '$app.Visible = 1;'
      + `$pres = $app.Presentations.Open(${p}, $false, $false, $true);`
      + '$stats = "";'
      + 'try { $stats = "$($pres.Slides.Count)" } catch {};'
      + '"OPEN|" + $stats';
  }
  return '$ErrorActionPreference="Stop";'
    + '$app = New-Object -ComObject Word.Application;'
    + '$app.Visible = $true; $app.DisplayAlerts = 0;'
    + `$d = $app.Documents.Open(${p}, $false, $false);`
    + '$d.Activate();'
    + '$stats = "";'
    + 'try { $stats = "$($d.ComputeStatistics(0))|$($d.ComputeStatistics(2))|$($d.ComputeStatistics(4))" } catch {};'
    + '"OPEN|" + $stats';
}

function parseOpen(kind, out) {
  const line = String(out || '').split(/\r?\n/).filter(Boolean).pop() || '';
  if (!/^OPEN\|/.test(line)) return { stats: {}, ok: false };
  const bits = line.slice(5).split('|').map(x => Number(x) || 0);
  if (kind === 'excel') return { ok: true, stats: { sheets: bits[0] || 0, rows: bits[1] || 0, cols: bits[2] || 0 } };
  if (kind === 'ppt') return { ok: true, stats: { slides: bits[0] || 0 } };
  return { ok: true, stats: { words: bits[0] || 0, pages: bits[1] || 0, paragraphs: bits[2] || 0 } };
}

/** 用系统关联程序打开（没装 Office 时的退路，也是最快的那条；三个系统通用） */
function shellOpen(abs) {
  return new Promise((resolve, reject) => {
    try {
      platform.openExternal(abs);
    } catch (e) {
      return reject(e);
    }
    setTimeout(() => resolve(true), 120);
  });
}

/**
 * 用对应的 Office 软件打开（窗口给用户看），顺带把页数/字数读回来——这就是"成果反馈"
 * @returns {Promise<{ok:boolean, app:string, note:string, ms:number, stats:Object}>}
 */
async function openFile(abs, kind) {
  const k = KIND[kind || guessKind(abs)] || KIND.word;
  const started = Date.now();
  if (!fs.existsSync(abs)) {
    return { ok: false, app: k.label, note: '文件不见了：' + abs, ms: 0, stats: {} };
  }
  // Windows 之外没有 COM：不假装，直接交给系统默认程序（Pages / WPS / LibreOffice 都行）
  if (!IS_WIN) {
    try {
      await shellOpen(abs);
      return {
        ok: true, app: '系统默认程序',
        note: '这台机器没有 Office 自动化，已用默认程序打开',
        ms: Date.now() - started, stats: {}
      };
    } catch (e) {
      return { ok: false, app: k.label, note: '打不开：' + shortErr(e), ms: Date.now() - started, stats: {} };
    }
  }
  try {
    const out = await ps(scriptOpen(k.key, abs), 25000);
    const r = parseOpen(k.key, out);
    return { ok: true, app: k.label, note: '', ms: Date.now() - started, stats: r.stats };
  } catch (e) {
    // COM 不通（没装 Office / 组件被禁）就交给系统关联，别让用户在这儿卡住
    try {
      await shellOpen(abs);
      return {
        ok: true, app: '系统默认程序',
        note: '没连上 ' + k.label + '（' + shortErr(e) + '），改用默认程序打开',
        ms: Date.now() - started, stats: {}
      };
    } catch (e2) {
      return { ok: false, app: k.label, note: '打不开：' + shortErr(e), ms: Date.now() - started, stats: {} };
    }
  }
}

/** 另存一份 PDF（Word/Excel/PPT 各自的原生导出；mac/Linux 走 LibreOffice） */
async function toPdf(abs, kind) {
  const k = KIND[kind || guessKind(abs)] || KIND.word;
  if (!fs.existsSync(abs)) throw new Error('文件不见了：' + abs);

  if (!IS_WIN) {
    const bin = platform.caps().soffice;
    if (!bin) {
      throw new Error('这台机器上没有能导 PDF 的 Office：Windows 用 Office，macOS / Linux 装个 LibreOffice 就行');
    }
    const out = abs.replace(/\.[^.]+$/, '') + '.pdf';
    try { if (fs.existsSync(out)) fs.unlinkSync(out); } catch (_) { }
    await platform.run(bin, ['--headless', '--norestore', '--convert-to', 'pdf', '--outdir', path.dirname(abs), abs], 90000);
    if (!fs.existsSync(out)) throw new Error('LibreOffice 没导出成功（文件可能正被别的程序占着，关掉再试）');
    return { path: out, name: path.basename(out), bytes: fs.statSync(out).size, warn: '' };
  }
  const out = abs.replace(/\.[^.]+$/, '') + '.pdf';
  // 文件多半正被 Word 开着（我们刚刚就是用它打开的），有的版本会拒绝再导一次。
  // 复制一份临时文件去转，稳当，也不打扰用户手上的窗口。
  const tmp = abs.replace(/\.[^.]+$/, '') + '.pdfsrc-' + Date.now() + path.extname(abs);
  fs.copyFileSync(abs, tmp);
  const p = q(tmp);
  const o = q(out);
  const head = '$ProgressPreference="SilentlyContinue"; $ErrorActionPreference="Stop";';
  const scripts = {
    word: head + '$app = New-Object -ComObject Word.Application; $app.Visible=$false; $app.DisplayAlerts=0;'
      + `$d = $app.Documents.Open(${p}, $false, $true);`
      + `$d.ExportAsFixedFormat(${o}, 17); $d.Close(0);`
      + 'try { $app.Quit(0) } catch {}',
    excel: head + '$app = New-Object -ComObject Excel.Application; $app.Visible=$false; $app.DisplayAlerts=$false;'
      + `$wb = $app.Workbooks.Open(${p});`
      + `$wb.ExportAsFixedFormat(0, ${o}); $wb.Close($false);`
      + 'try { $app.Quit() } catch {}',
    ppt: head + '$app = New-Object -ComObject PowerPoint.Application;'
      + `$pres = $app.Presentations.Open(${p}, $true, $false, $false);`
      + `$pres.SaveAs(${o}, 32); $pres.Close();`
      + 'try { $app.Quit() } catch {}'
  };
  let warn = '';
  try {
    await ps(scripts[k.key], 45000);
  } catch (e) {
    warn = shortErr(e);
  } finally {
    try { fs.unlinkSync(tmp); } catch (_) { }
  }
  if (!fs.existsSync(out)) {
    throw new Error('导出没成功' + (warn ? '（' + warn + '）' : '，也许是 ' + k.label + ' 弹了对话框'));
  }
  return { path: out, name: path.basename(out), bytes: fs.statSync(out).size, warn };
}

/* ---------------- 该不该做成文件 ---------------- */

const MAKE = /做成|做一份|做一(个|张|份)|做个|做张|做份|生成一?份?|导出|输出|整理成|整理一份|存成|存为|另存|转成|转为|搞成|来一份|出一份|写一(篇|份|个)?|写个|拟一(篇|份|个)?|给我一(份|个)|拉个|列个|列一(个|张|份)/;

const FORMAT = [
  { kind: 'ppt', re: /(ppt|pptx|幻灯片|演示文稿|演示片|汇报材料|汇报稿)/i },
  { kind: 'excel', re: /(excel|xlsx|电子表格|表格|数据表|统计表|预算表|清单表|台账|报表)/i },
  { kind: 'word', re: /(word|docx|文档|报告|方案|提纲|总结|简历|合同|计划书|纪要|说明书|申请书|材料)/i }
];

/**
 * 这句话是不是在要一份文件？
 * 只认「做/生成/导出…」这类明确动作，光说"写报告"不算（那可能只是让你提醒他写）
 */
/**
 * 这句话是不是在要一份文件？
 * 只认「做/生成/导出/转成」这类明确动作，光说"写报告"不算
 * （那可能只是让你提醒他去写）
 */
function wanted(text) {
  const t = String(text || '');
  if (!t || t.length > 400) return null;
  if (!MAKE.test(t)) return null;
  for (const f of FORMAT) {
    if (!f.re.test(t)) continue;
    // 指代"前面那份"的三种说法：
    //   把刚才那份做成 PPT  ← 有"刚才/那份" + "把"
    //   转成 word 格式       ← 压根没提新内容，只说要换格式
    //   把这个导出成表格     ← 有"这个"
    const hasRef = /(刚才|上一条|上面|上一份|那份|这份|这个|它)/.test(t) && /(把|将|拿|就)/.test(t);
    // 光说"转成 word 格式"、一个字的新内容都没提 → 指的就是上一份
    const convert = /(转成|换成|存成|另存|导出成|改成|变成)/.test(t)
      && !/[把将]/.test(t)
      && t.replace(/\s/g, '').length <= 12
      && !/(写一|写个|拟一|做一份|来一份)/.test(t);
    return { kind: f.kind, fromPrevious: hasRef || convert };
  }
  return null;
}

/* ---------------- 一条龙：从内容到打开的窗口 ---------------- */

function specFrom(src, kind) {
  const s = src || {};
  if (s.payload && (s.payload.sections || []).length) {
    return outline.fromPayload(s.payload, { title: s.payload.title });
  }
  const spec = outline.fromReply(s.text, { title: s.title });
  // 要 Excel 但正文里没表：把小节摊成两列，至少是一张能用的清单
  if (kind === 'excel') {
    const hasTable = spec.sections.some(sec => sec.blocks.some(b => b.t === 'table'));
    if (!hasTable) spec.table = docwrite.fromSections(docwrite.normalize(spec));
  }
  return spec;
}

/**
 * @param {{kind:string, spec:Object, messageId?:string, open?:boolean}} o
 */
async function produce(o) {
  const saved = save(o.kind, o.spec, { name: o.name });
  let opened = { ok: false, app: '', note: '没有自动打开', stats: {} };
  if (o.open !== false) opened = await openFile(saved.path, saved.kind);
  const rec = store.addDoc(Object.assign({}, saved, {
    opened: !!opened.ok,
    app: opened.app || '',
    openNote: opened.note || '',
    messageId: o.messageId || null,
    stats: Object.assign({}, saved.stats, opened.stats || {})
  }));
  return Object.assign({}, rec, { ms: opened.ms || 0 });
}

/** 给前端的瘦身版 */
function pub(d) {
  if (!d) return null;
  return {
    id: d.id, kind: d.kind, label: d.label, icon: KIND[d.kind] ? KIND[d.kind].icon : 'F',
    name: d.name, path: d.path, bytes: d.bytes, stats: d.stats || {},
    opened: !!d.opened, app: d.app || '', note: d.openNote || '', at: d.at,
    url: '/api/office/file?id=' + d.id
  };
}

/** 一句话成果，给反馈条用 */
function line(d) {
  if (!d) return '';
  const st = d.stats || {};
  const bits = [];
  if (d.kind === 'word') {
    if (st.pages) bits.push(st.pages + ' 页');
    if (st.words) bits.push(st.words + ' 字');
  } else if (d.kind === 'excel') {
    if (st.rows) bits.push(st.rows + ' 行');
    if (st.sheets) bits.push(st.sheets + ' 张表');
  } else if (d.kind === 'ppt') {
    if (st.slides) bits.push(st.slides + ' 页');
  }
  const size = d.bytes ? Math.max(1, Math.round(d.bytes / 1024)) + ' KB' : '';
  const tail = bits.length ? bits.join(' · ') : size;
  return '做了一份《' + d.name + '》' + (tail ? '（' + tail + '）' : '')
    + (d.opened ? '，已经用 ' + (d.app || d.label) + ' 打开' : '');
}

module.exports = {
  KIND, docsDir, detect, save, openFile, toPdf, wanted, produce, pub, line,
  specFrom, guessKind, shellOpen, IS_WIN,
  // 这台机器能做什么：前端据此决定显不显示"导 PDF"
  caps: () => {
    const c = platform.caps();
    return { os: c.os, name: c.name, officeAuto: c.officeAuto, pdf: c.pdf, generated: true };
  }
};
