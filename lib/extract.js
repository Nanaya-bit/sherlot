'use strict';
/**
 * 文件提取（零依赖）
 *
 * 能读：纯文本 / 代码 / 日志 / csv / json
 *      docx、xlsx、pptx（本质是 zip，自己解）
 *      文本型 pdf（自己解 FlateDecode + 文字算子）
 *      图片（只读尺寸与格式，不做 OCR）
 *
 * 读不出来就明说读不出来——不猜内容。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.log', '.csv', '.tsv', '.json', '.jsonl', '.xml', '.yml', '.yaml',
  '.ini', '.conf', '.env', '.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx', '.py', '.java', '.c',
  '.h', '.cpp', '.cc', '.hpp', '.cs', '.go', '.rs', '.rb', '.php', '.swift', '.kt', '.sql',
  '.html', '.htm', '.css', '.scss', '.less', '.bat', '.cmd', '.ps1', '.sh', '.vue', '.srt', '.vtt'
]);
const MAX_CHARS = 20000;

/* ---------------- 文本解码 ---------------- */

function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }
  const utf8 = new TextDecoder('utf-8').decode(buf);
  const bad = (utf8.match(/\uFFFD/g) || []).length;
  if (bad > 0 && (bad >= 4 || bad >= utf8.length * 0.05)) {
    // 中文 Windows 上的 txt 十有八九是 GBK
    for (const enc of ['gb18030', 'big5']) {
      try {
        const alt = new TextDecoder(enc, { fatal: false }).decode(buf);
        if ((alt.match(/\uFFFD/g) || []).length < bad) return alt;
      } catch (_) { }
    }
  }
  return utf8;
}

function tidy(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\u0000/g, '')
    .trim();
}

function clip(text, max) {
  const t = String(text || '');
  const cap = max || MAX_CHARS;
  if (t.length <= cap) return { text: t, truncated: false, chars: t.length, total: t.length };
  const head = t.slice(0, Math.floor(cap * 0.75));
  const tail = t.slice(-Math.floor(cap * 0.2));
  return {
    text: head + '\n\n……（中间省略 ' + (t.length - head.length - tail.length) + ' 字）……\n\n' + tail,
    truncated: true, chars: t.length, total: t.length
  };
}

/* ---------------- ZIP（docx / xlsx / pptx） ---------------- */

function readZip(buf) {
  // End of central directory：从尾部往前找签名 0x06054b50
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip（找不到目录区）');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = new Map();

  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const size = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    entries.set(name, { method, compSize, size, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }

  return {
    names: () => Array.from(entries.keys()),
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const lh = e.localOff;
      if (buf.readUInt32LE(lh) !== 0x04034b50) return null;
      const nl = buf.readUInt16LE(lh + 26);
      const el = buf.readUInt16LE(lh + 28);
      const start = lh + 30 + nl + el;
      const raw = buf.subarray(start, start + e.compSize);
      if (e.method === 0) return raw;
      if (e.method === 8) return zlib.inflateRawSync(raw);
      return null; // 其它压缩方式（极少见）先不支持
    }
  };
}

/* ---------------- OOXML 文本 ---------------- */

function docxText(zip) {
  const xml = zip.read('word/document.xml');
  if (!xml) throw new Error('docx 里没有正文');
  let s = xml.toString('utf8');
  s = s.replace(/<w:tab[^>]*\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tc>/g, '\t')
    .replace(/<\/w:tr>/g, '\n');
  return tidy(s.replace(/<[^>]+>/g, ''));
}

/** 工作表的名字与文件路径：优先按 workbook 里的顺序和 sheet 名 */
function xlsxSheets(zip) {
  const rels = zip.read('xl/_rels/workbook.xml.rels');
  const relMap = {};
  if (rels) {
    const s = rels.toString('utf8');
    const re = /<Relationship\b[^>]*>/g;
    let m;
    while ((m = re.exec(s))) {
      const tag = m[0];
      const id = (tag.match(/Id="([^"]+)"/) || [])[1];
      const target = (tag.match(/Target="([^"]+)"/) || [])[1];
      if (!id || !target) continue;
      const t = target.replace(/^\.?\//, '');
      relMap[id] = t.startsWith('xl/') ? t : 'xl/' + t;
    }
  }
  const named = [];
  const wb = zip.read('xl/workbook.xml');
  if (wb) {
    const s = wb.toString('utf8');
    const re = /<sheet\b[^>]*>/g;
    let m;
    while ((m = re.exec(s))) {
      const tag = m[0];
      const name = (tag.match(/name="([^"]*)"/) || [])[1];
      const rid = (tag.match(/r:id="([^"]+)"/) || [])[1];
      const path = rid ? relMap[rid] : '';
      if (name && path && zip.read(path)) named.push({ path, label: name });
    }
  }
  if (named.length) return named;
  // 老文件没 workbook 或关系表损坏：退回按文件名排序
  return zip.names().filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => (parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10)))
    .map(p => ({ path: p, label: p.replace(/^xl\/worksheets\//, '').replace(/\.xml$/, '') }));
}

function xlsxText(zip) {
  const shared = [];
  const ssXml = zip.read('xl/sharedStrings.xml');
  if (ssXml) {
    const s = ssXml.toString('utf8');
    const items = s.match(/<si>[\s\S]*?<\/si>/g) || [];
    for (const it of items) {
      const parts = it.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || [];
      shared.push(parts.map(p => p.replace(/<[^>]+>/g, '')).join(''));
    }
  }
  const out = [];
  for (const sheet of xlsxSheets(zip).slice(0, 3)) {
    const xml = zip.read(sheet.path);
    if (!xml) continue;
    const s = xml.toString('utf8');
    const rows = s.match(/<row[\s\S]*?<\/row>/g) || [];
    out.push('【' + sheet.label + '】');
    for (const row of rows.slice(0, 400)) {
      const cells = row.match(/<c[^>]*>[\s\S]*?<\/c>/g) || [];
      const vals = cells.map(c => {
        const t = (c.match(/t="([^"]+)"/) || [])[1];
        const v = (c.match(/<v[^>]*>([\s\S]*?)<\/v>/) || [])[1];
        if (v == null) {
          const inline = (c.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/) || [])[1];
          return inline || '';
        }
        if (t === 's') return shared[Number(v)] || '';
        if (t === 'b') return v === '1' ? 'TRUE' : 'FALSE';
        return v;
      });
      const line = vals.join('\t').replace(/\s+$/, '');
      if (line.trim()) out.push(line);
    }
  }
  return tidy(out.join('\n'));
}

function pptxText(zip) {
  const slides = zip.names().filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => (parseInt(a.match(/slide(\d+)/)[1], 10) - parseInt(b.match(/slide(\d+)/)[1], 10)));
  if (!slides.length) throw new Error('pptx 里没有幻灯片');
  const out = [];
  slides.slice(0, 40).forEach((name, i) => {
    const xml = zip.read(name);
    if (!xml) return;
    const s = xml.toString('utf8')
      .replace(/<a:br[^>]*\/>/g, '\n')
      .replace(/<\/a:p>/g, '\n');
    const text = tidy(s.replace(/<[^>]+>/g, ''));
    if (text) out.push('【第 ' + (i + 1) + ' 页】\n' + text);
  });
  return out.join('\n\n');
}

/* ---------------- PDF 文本 ---------------- */

function pdfUnescape(s) {
  return s
    .replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t')
    .replace(/\\b/g, '\b').replace(/\\f/g, '\f')
    .replace(/\\([()\\])/g, '$1')
    .replace(/\\([0-7]{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
}

function pdfText(buf) {
  const raw = buf.toString('latin1');
  const pieces = [];
  const re = /stream\r?\n?/g;
  let m;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    const chunk = buf.subarray(start, end);
    let data = null;
    try { data = zlib.inflateSync(chunk); } catch (_) {
      try { data = zlib.inflateRawSync(chunk); } catch (__) { data = null; }
    }
    // 没压缩的流（少见但合法）直接当文本读
    const text = data ? data.toString('latin1')
      : (/(Tj|TJ)/.test(chunk.toString('latin1', 0, Math.min(chunk.length, 4000))) ? chunk.toString('latin1') : null);
    if (!text || !/(Tj|TJ)/.test(text)) continue;

    // 文本算子：(...)Tj 与 [...]TJ，按出现顺序取
    const ops = text.match(/\((?:\\.|[^\\()])*\)\s*Tj|\[(?:[^\][]|\\.)*\]\s*TJ/g) || [];
    for (const op of ops) {
      const strs = op.match(/\((?:\\.|[^\\()])*\)/g) || [];
      for (const s of strs) {
        const body = pdfUnescape(s.slice(1, -1));
        if (body.trim()) pieces.push(body);
      }
      pieces.push(' ');
    }
    pieces.push('\n');
  }
  const out = tidy(pieces.join(''));
  // 没有 ToUnicode 表时，中文 PDF 会是一堆 CID（不可读），宁可返回空
  const weird = (out.match(/[\u0000-\u0008\uE000-\uF8FF]/g) || []).length;
  if (!out || weird > out.length * 0.3) return '';
  return out;
}

/* ---------------- 图片元信息 ---------------- */

function imageMeta(buf, ext) {
  try {
    if (ext === '.png' && buf.toString('ascii', 1, 4) === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), format: 'PNG' };
    }
    if (ext === '.gif') {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), format: 'GIF' };
    }
    if (ext === '.bmp') {
      return { width: buf.readInt32LE(18), height: Math.abs(buf.readInt32LE(22)), format: 'BMP' };
    }
    if (ext === '.jpg' || ext === '.jpeg') {
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), format: 'JPEG' };
        }
        i += 2 + len;
      }
      return { format: 'JPEG' };
    }
    if (ext === '.webp') {
      const fmt = buf.toString('ascii', 12, 16);
      return { format: 'WebP', variant: fmt };
    }
  } catch (_) { }
  return { format: (ext || '').replace('.', '').toUpperCase() || '未知' };
}

/* ---------------- 入口 ---------------- */

function kindOf(ext, buf) {
  if (TEXT_EXT.has(ext)) return 'text';
  if (ext === '.docx') return 'docx';
  if (ext === '.xlsx' || ext === '.xlsm') return 'xlsx';
  if (ext === '.pptx') return 'pptx';
  if (ext === '.pdf') return 'pdf';
  if (['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'].includes(ext)) return 'image';
  if (ext === '.doc' || ext === '.xls' || ext === '.ppt') return 'legacy-office';
  return 'binary';
}

const KIND_LABEL = {
  text: '文本', docx: 'Word 文档', xlsx: 'Excel 表格', pptx: 'PPT 演示',
  pdf: 'PDF', image: '图片', 'legacy-office': '旧版 Office', binary: '二进制'
};

/**
 * 从缓冲区提取（upload 与测试共用）
 * @returns {{ok:boolean,name:string,ext:string,kind:string,label:string,bytes:number,text:string,chars:number,truncated:boolean,meta:object,note:string}}
 */
function extractBuffer(buf, name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  const kind = kindOf(ext, buf);
  const base = {
    ok: true, name: String(name || '未命名'), ext, kind, label: KIND_LABEL[kind] || '文件',
    bytes: buf.length, text: '', chars: 0, truncated: false, meta: {}, note: ''
  };

  try {
    if (kind === 'text') {
      const t = clip(tidy(decodeText(buf)));
      return Object.assign(base, t, { chars: t.total });
    }
    if (kind === 'docx' || kind === 'xlsx' || kind === 'pptx') {
      const zip = readZip(buf);
      const text = kind === 'docx' ? docxText(zip) : kind === 'xlsx' ? xlsxText(zip) : pptxText(zip);
      const t = clip(text);
      return Object.assign(base, t, {
        chars: t.total,
        meta: kind === 'pptx' ? { slides: zip.names().filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length } : {}
      });
    }
    if (kind === 'pdf') {
      const text = pdfText(buf);
      if (!text) {
        return Object.assign(base, {
          ok: false,
          note: '这份 PDF 的文字是图形或缺少字体映射表，读不出正文。把关键几页截图或复制文字给我，我照样能看。'
        });
      }
      const t = clip(text);
      return Object.assign(base, t, { chars: t.total });
    }
    if (kind === 'image') {
      const meta = imageMeta(buf, ext);
      return Object.assign(base, {
        ok: true,
        meta,
        note: '图片只读尺寸与格式；图里的内容交给多模态模型直接看。'
      });
    }
    if (kind === 'legacy-office') {
      return Object.assign(base, {
        ok: false,
        note: '旧版 .doc/.xls/.ppt 是二进制格式，零依赖读不了。另存成 .docx/.xlsx/.pptx 再给我。'
      });
    }
    return Object.assign(base, {
      ok: false,
      note: '这个格式我不认识。文本、代码、csv、docx、xlsx、pptx、pdf 都能读。'
    });
  } catch (e) {
    return Object.assign(base, { ok: false, note: '解析失败：' + e.message });
  }
}

function extractFile(filePath) {
  const buf = fs.readFileSync(filePath);
  return extractBuffer(buf, path.basename(filePath));
}

module.exports = {
  extractFile, extractBuffer, decodeText, MAX_CHARS, KIND_LABEL, TEXT_EXT
};
