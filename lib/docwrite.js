'use strict';
/**
 * 把一份内容写成真正的 Office 文件（docx / xlsx / pptx）
 *
 * 为什么不走 COM 让 Word 自己写：
 *   生成一次 COM 要起一个 WINWORD.EXE，三秒起步，还容易留僵尸进程。
 *   我们自己拼 XML 只要几毫秒，生成了什么心里有数，断了网、没装 Office 也能出文件。
 *   真正需要 Word 的场合（打开窗口、数页数、导 PDF）再交给 office.js 走 COM。
 *
 * 统一的内容格式（normalize 会兜住缺字段）：
 *   {
 *     title, subtitle, intro,
 *     sections: [{ heading, blocks: [{t:'p'|'li'|'table', text?, rows?}] }],
 *     closing, sources: [], meta: { author }
 *   }
 */
const path = require('path');
const { zip } = require('./zip');

/* ─────────────── 公用小工具 ─────────────── */

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 去掉 markdown 的残余符号，正文里不该看到它们 */
function cleanInline(s) {
  return String(s == null ? '' : s)
    .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
    .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, (m, t, u) => (t ? t : u))
    .replace(/\*\*|__/g, '')
    .replace(/^\s*[>#]+\s*/, '')
    .replace(/\s+$/, '');
}

function normalize(spec) {
  const s = spec || {};
  const sections = [];
  for (const sec of (s.sections || [])) {
    const heading = cleanInline(sec.heading || sec.title || '').trim();
    const blocks = [];
    for (const b of (sec.blocks || [])) {
      if (b.t === 'table' && Array.isArray(b.rows) && b.rows.length) {
        blocks.push({ t: 'table', rows: b.rows.map(r => (Array.isArray(r) ? r : [r]).map(cleanInline)) });
      } else if (b.t === 'code' && String(b.text || '').trim()) {
        // 代码不洗：缩进和符号都得留着
        blocks.push({ t: 'code', text: String(b.text).replace(/\t/g, '    ') });
      } else {
        const text = cleanInline(b.text);
        if (text.trim()) blocks.push({ t: b.t === 'li' ? 'li' : 'p', text });
      }
    }
    if (heading || blocks.length) sections.push({ heading, blocks });
  }
  return {
    title: cleanInline(s.title || '').trim() || '未命名',
    subtitle: cleanInline(s.subtitle || '').trim(),
    intro: (Array.isArray(s.intro) ? s.intro : String(s.intro || '').split(/\n{2,}/))
      .map(cleanInline).filter(x => x.trim()),
    sections,
    closing: cleanInline(s.closing || '').trim(),
    sources: (s.sources || []).map(cleanInline).filter(Boolean),
    meta: s.meta || {}
  };
}

function allText(s) {
  const bits = [s.title, s.subtitle, s.intro.join(' '), s.closing, s.sources.join(' ')];
  for (const sec of s.sections) {
    bits.push(sec.heading);
    for (const b of sec.blocks) {
      if (b.t === 'table') bits.push(b.rows.map(r => r.join(' ')).join(' '));
      else bits.push(b.text);
    }
  }
  return bits.filter(Boolean).join('\n');
}

/** 字数（中文按字、英文按词，近似但稳定） */
function stats(spec) {
  const s = normalize(spec);
  const text = allText(s);
  const cn = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const en = (text.match(/[A-Za-z][A-Za-z'-]*/g) || []).length;
  const li = s.sections.reduce((n, sec) => n + sec.blocks.filter(b => b.t === 'li').length, 0);
  const tables = s.sections.reduce((n, sec) => n + sec.blocks.filter(b => b.t === 'table').length, 0);
  return {
    chars: text.length,
    words: cn + en,
    sections: s.sections.length,
    points: li,
    tables,
    // 一页按 900 字估，最少 1 页
    pages: Math.max(1, Math.ceil((cn + en * 1.6) / 900))
  };
}

/* ─────────────── Word ─────────────── */

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

const FONT_BODY = '等线';
const FONT_HEAD = '微软雅黑';

function wRun(text, o) {
  const opt = o || {};
  const rPr = [];
  if (opt.font) rPr.push(`<w:rFonts w:ascii="${opt.font}" w:hAnsi="${opt.font}" w:eastAsia="${opt.font}" w:cs="${opt.font}"/>`);
  if (opt.bold) rPr.push('<w:b/><w:bCs/>');
  if (opt.italic) rPr.push('<w:i/><w:iCs/>');
  if (opt.size) rPr.push(`<w:sz w:val="${opt.size}"/><w:szCs w:val="${opt.size}"/>`);
  if (opt.color) rPr.push(`<w:color w:val="${opt.color}"/>`);
  if (opt.spacing) rPr.push('<w:spacing w:val="' + opt.spacing + '"/>');
  const rp = rPr.length ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
  return `<w:r>${rp}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
}

/** 行内 **加粗** 拆成多段 */
function wRuns(text, base) {
  const out = [];
  const re = /\*\*([^*]+)\*\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(wRun(text.slice(last, m.index), base));
    out.push(wRun(m[1], Object.assign({}, base, { bold: true })));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(wRun(text.slice(last), base));
  if (!out.length) out.push(wRun('', base));
  return out.join('');
}

function wP(content, o) {
  const opt = o || {};
  const pPr = [];
  if (opt.style) pPr.push(`<w:pStyle w:val="${opt.style}"/>`);
  pPr.push(`<w:spacing w:before="${opt.before || 0}" w:after="${opt.after == null ? 120 : opt.after}"`
    + ` w:line="${opt.line || 320}" w:lineRule="auto"/>`);
  if (opt.ind != null) pPr.push(`<w:ind w:left="${opt.ind}" w:hanging="${opt.hanging || 0}"/>`);
  if (opt.align) pPr.push(`<w:jc w:val="${opt.align}"/>`);
  if (opt.numId) pPr.push(`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${opt.numId}"/></w:numPr>`);
  if (opt.border) pPr.push(`<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="6" w:color="DCDCDC"/></w:pBdr>`);
  if (opt.shade) pPr.push('<w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/>');
  const inner = `<w:pPr>${pPr.join('')}</w:pPr>`;
  const body = typeof content === 'string' ? content : (content || []).join('');
  return `<w:p>${inner}${body}</w:p>`;
}

function wCode(text) {
  const lines = String(text).split('\n').slice(0, 120);
  return lines.map(line => wP(
    wRun(line || ' ', { size: 18, font: 'Consolas', color: '3C3C3C' }),
    { after: 0, before: 0, line: 240, shade: true, ind: 120 }
  )).join('');
}

function wTable(rows) {
  const cols = Math.max.apply(null, rows.map(r => r.length).concat([1]));
  const total = 9026;
  const w = Math.floor(total / cols);
  const grid = new Array(cols).fill(`<w:gridCol w:w="${w}"/>`).join('');

  const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map(k => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="D9D9D9"/>`).join('');

  const trs = rows.map((row, ri) => {
    const head = ri === 0;
    const tcs = [];
    for (let i = 0; i < cols; i++) {
      const val = row[i] == null ? '' : row[i];
      tcs.push('<w:tc><w:tcPr>'
        + `<w:tcW w:w="${w}" w:type="dxa"/>`
        + (head ? '<w:shd w:val="clear" w:color="auto" w:fill="F3F4F4"/>' : '')
        + '<w:vAlign w:val="center"/></w:tcPr>'
        + wP(wRuns(val, { size: 20, font: FONT_BODY, bold: head, color: head ? '2F3B44' : '333333' }),
          { after: 40, before: 40, line: 260 })
        + '</w:tc>');
    }
    return `<w:tr><w:trPr><w:cantSplit/>${head ? '<w:tblHeader/>' : ''}</w:trPr>${tcs.join('')}</w:tr>`;
  }).join('');

  return '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>' + border + '</w:tblBorders>'
    + '<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/>'
    + '<w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar>'
    + '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>'
    + '</w:tblPr><w:tblGrid>' + grid + '</w:tblGrid>' + trs + '</w:tbl>'
    + wP('', { after: 80 });
}

function docxDocument(s) {
  const out = [];

  out.push(wP(wRuns(s.title, { size: 44, bold: true, font: FONT_HEAD, color: '1A1A1A' }),
    { after: s.subtitle ? 60 : 200, before: 240, line: 300 }));

  if (s.subtitle) {
    out.push(wP(wRuns(s.subtitle, { size: 21, font: FONT_BODY, color: '6E6E6E' }), { after: 200 }));
  }

  // 标题下的一条细线，比空行体面
  out.push(wP('', { after: 200, border: true }));

  for (const para of s.intro) {
    out.push(wP(wRuns(para, { size: 21, font: FONT_BODY, color: '333333' }), { after: 140 }));
  }

  for (const sec of s.sections) {
    if (sec.heading) {
      out.push(wP(wRuns(sec.heading, { size: 26, bold: true, font: FONT_HEAD, color: '2F3B44' }),
        { before: 240, after: 100, line: 300 }));
    }
    for (const b of sec.blocks) {
      if (b.t === 'table') {
        out.push(wTable(b.rows));
      } else if (b.t === 'code') {
        out.push(wCode(b.text));
      } else if (b.t === 'li') {
        out.push(wP(wRuns(b.text, { size: 21, font: FONT_BODY, color: '333333' }),
          { after: 60, numId: 1 }));
      } else {
        out.push(wP(wRuns(b.text, { size: 21, font: FONT_BODY, color: '333333' }), { after: 120 }));
      }
    }
  }

  if (s.closing) {
    out.push(wP(wRuns(s.closing, { size: 21, italic: true, font: FONT_BODY, color: '5A5A5A' }),
      { before: 280, after: 120, border: true }));
  }

  if (s.sources.length) {
    out.push(wP(wRuns('依据：' + s.sources.join(' · '), { size: 18, font: FONT_BODY, color: '8A8A8A' }),
      { before: 160, after: 0 }));
  }

  const sectPr = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
    + '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/>'
    + '<w:cols w:space="425"/><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>';

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<w:document ${W_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<w:body>${out.join('')}${sectPr}</w:body></w:document>`;
}

function docxStyles() {
  const rFonts = (f) => `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${f}" w:cs="${f}"/>`;
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<w:styles ${W_NS}>`
    + '<w:docDefaults><w:rPrDefault><w:rPr>'
    + rFonts(FONT_BODY) + '<w:sz w:val="21"/><w:szCs w:val="21"/>'
    + '<w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/>'
    + '</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>'
    + '<w:spacing w:line="320" w:lineRule="auto"/><w:jc w:val="both"/>'
    + '</w:pPr></w:pPrDefault></w:docDefaults>'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/>'
    + '<w:pPr><w:jc w:val="left"/></w:pPr><w:rPr>' + rFonts(FONT_HEAD) + '<w:b/><w:sz w:val="44"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>'
    + '<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="0"/><w:spacing w:before="280" w:after="120"/></w:pPr>'
    + '<w:rPr>' + rFonts(FONT_HEAD) + '<w:b/><w:sz w:val="30"/><w:color w:val="2F3B44"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>'
    + '<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="1"/><w:spacing w:before="240" w:after="100"/></w:pPr>'
    + '<w:rPr>' + rFonts(FONT_HEAD) + '<w:b/><w:sz w:val="26"/><w:color w:val="2F3B44"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/>'
    + '<w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="420" w:hanging="210"/></w:pPr></w:style>'
    + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/>'
    + '<w:tblPr><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>'
    + '<w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
    + '</w:styles>';
}

function docxNumbering() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<w:numbering ${W_NS}>`
    + '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>'
    + '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/>'
    + '<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="420" w:hanging="210"/></w:pPr>'
    + '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:hint="default"/><w:sz w:val="21"/></w:rPr></w:lvl>'
    + '</w:abstractNum>'
    + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
    + '</w:numbering>';
}

function docProps(s) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const title = esc(s.title);
  const author = esc(s.meta.author || 'Sherlot');
  return {
    core: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"'
      + ' xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"'
      + ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
      + `<dc:title>${title}</dc:title><dc:creator>${author}</dc:creator>`
      + `<cp:lastModifiedBy>${author}</cp:lastModifiedBy>`
      + `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>`
      + `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>`
      + '</cp:coreProperties>',
    app: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"'
      + ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
      + '<Application>Sherlot</Application><Company></Company>'
      + `<DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop>`
      + '</Properties>'
  };
}

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument';

function docx(spec) {
  const s = normalize(spec);
  const props = docProps(s);
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + `<Override PartName="/word/document.xml" ContentType="${CT}.wordprocessingml.document.main+xml"/>`
      + `<Override PartName="/word/styles.xml" ContentType="${CT}.wordprocessingml.styles+xml"/>`
      + `<Override PartName="/word/numbering.xml" ContentType="${CT}.wordprocessingml.numbering+xml"/>`
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
      + `<Override PartName="/docProps/app.xml" ContentType="${CT}.extended-properties+xml"/>`
      + '</Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + `<Relationships xmlns="${PKG_REL}">`
      + `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
      + `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/>`
      + '</Relationships>',
    'word/document.xml': docxDocument(s),
    'word/_rels/document.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + `<Relationships xmlns="${PKG_REL}">`
      + `<Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>`
      + `<Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/>`
      + '</Relationships>',
    'word/styles.xml': docxStyles(),
    'word/numbering.xml': docxNumbering(),
    'docProps/core.xml': props.core,
    'docProps/app.xml': props.app
  };
  return zip(files);
}

/* ─────────────── Excel ─────────────── */

function colName(n) {
  let s = '';
  let i = n;
  while (i >= 0) {
    s = String.fromCharCode(65 + (i % 26)) + s;
    i = Math.floor(i / 26) - 1;
  }
  return s;
}

function isNum(v) {
  if (typeof v === 'number') return isFinite(v);
  const t = String(v).trim();
  return t !== '' && /^-?\d+(\.\d+)?%?$/.test(t) && t.length < 16;
}

function cell(ref, value, style) {
  const v = value == null ? '' : value;
  const s = style != null ? ` s="${style}"` : '';
  if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`;
  if (isNum(v)) {
    const t = String(v).trim();
    if (t.endsWith('%')) return `<c r="${ref}"${s} t="inlineStr"><is><t>${esc(t)}</t></is></c>`;
    return `<c r="${ref}"${s}><v>${Number(t)}</v></c>`;
  }
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}

function sheetXml(table) {
  const header = table.header || [];
  const rows = table.rows || [];
  const cols = Math.max(header.length, ...rows.map(r => r.length), 1);
  const out = [];

  // 标题行（合并单元格）
  if (table.title) {
    out.push(`<row r="1" ht="30" customHeight="1">`
      + `<c r="A1" s="3" t="inlineStr"><is><t>${esc(table.title)}</t></is></c>`
      + Array.from({ length: cols - 1 }, (_, i) => `<c r="${colName(i + 1)}1" s="3"/>`).join('')
      + '</row>');
  }

  const startRow = table.title ? 2 : 1;
  let r = startRow;
  if (header.length) {
    out.push(`<row r="${r}" ht="24" customHeight="1">`
      + header.map((h, i) => cell(colName(i) + r, h, 1)).join('')
      + '</row>');
    r++;
  }
  for (const row of rows) {
    out.push(`<row r="${r}">` + row.map((v, i) => cell(colName(i) + r, v, 2)).join('') + '</row>');
    r++;
  }

  const widths = [];
  for (let i = 0; i < cols; i++) {
    const all = [header[i]].concat(rows.map(x => x[i]));
    const w = Math.min(60, Math.max(12, Math.max.apply(null, all.map(v => String(v == null ? '' : v).length * 1.9).concat([12]))));
    widths.push(`<col min="${i + 1}" max="${i + 1}" width="${Math.round(w)}" customWidth="1"/>`);
  }

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    + ` xmlns:r="${REL}">`
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="' + (table.title ? 2 : 1) + '" topLeftCell="A' + (table.title ? 3 : 2) + '" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + `<sheetFormatPr defaultRowHeight="18"/><cols>${widths.join('')}</cols>`
    + `<sheetData>${out.join('')}</sheetData>`
    + `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>`
    + '</worksheet>';
}

function xlsxStyles() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="3">'
    + `<font><sz val="11"/><color theme="1"/><name val="${FONT_BODY}"/></font>`
    + `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="${FONT_BODY}"/></font>`
    + `<font><b/><sz val="15"/><color rgb="FF2F3B44"/><name val="${FONT_HEAD}"/></font>`
    + '</fonts>'
    + '<fills count="3"><fill><patternFill patternType="none"/></fill>'
    + '<fill><patternFill patternType="gray125"/></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FF2F3B44"/><bgColor indexed="64"/></patternFill></fill></fills>'
    + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>'
    + '<border><left style="thin"><color rgb="FFE0E0E0"/></left><right style="thin"><color rgb="FFE0E0E0"/></right>'
    + '<top style="thin"><color rgb="FFE0E0E0"/></top><bottom style="thin"><color rgb="FFE0E0E0"/></bottom><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="4">'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">'
    + '<alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1">'
    + '<alignment vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1">'
    + '<alignment vertical="center"/></xf>'
    + '</cellXfs>'
    + '<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>'
    + '</styleSheet>';
}

function xlsxSheets(spec) {
  const s = normalize(spec);
  // 优先用调用方给的表格；没给就从小节里凑一张清单
  let sheets = Array.isArray(spec && spec.sheets) ? spec.sheets.filter(Boolean) : [];
  if (!sheets.length) {
    const table = (spec && spec.table) || fromSections(s);
    sheets = [Object.assign({ name: s.title }, table)];
  }
  return sheets.map((sh, i) => {
    const name = String(sh.name || ('Sheet' + (i + 1))).replace(/[\\/:*?[\]]/g, '').slice(0, 28) || ('Sheet' + (i + 1));
    return {
      name,
      title: sh.title || (i === 0 ? s.title : ''),
      header: Array.isArray(sh.header) ? sh.header : [],
      rows: (sh.rows || []).map(r => (Array.isArray(r) ? r : [r]))
    };
  });
}

/** 没有表格时，把「小节 + 条目」摊成两列，至少是张能用的清单 */
function fromSections(s) {
  const rows = [];
  for (const sec of s.sections) {
    if (!sec.blocks.length) continue;
    for (const b of sec.blocks) {
      if (b.t === 'table') {
        b.rows.forEach((r, i) => {
          if (i === 0) return;
          rows.push([sec.heading].concat(r));
        });
      } else {
        rows.push([sec.heading, b.text]);
      }
    }
  }
  return { header: ['小节', '内容'], rows };
}

function xlsx(spec) {
  const s = normalize(spec);
  const sheets = xlsxSheets(spec);
  const props = docProps(s);
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + `<Override PartName="/xl/workbook.xml" ContentType="${CT}.spreadsheetml.sheet.main+xml"/>`
      + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT}.spreadsheetml.worksheet+xml"/>`).join('')
      + `<Override PartName="/xl/styles.xml" ContentType="${CT}.spreadsheetml.styles+xml"/>`
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
      + `<Override PartName="/docProps/app.xml" ContentType="${CT}.extended-properties+xml"/>`
      + '</Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + `<Relationships xmlns="${PKG_REL}">`
      + `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>`
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
      + `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/>`
      + '</Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
      + ` xmlns:r="${REL}">`
      + '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="14000"/></bookViews>'
      + '<sheets>' + sheets.map((sh, i) =>
        `<sheet name="${esc(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
      + '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + `<Relationships xmlns="${PKG_REL}">`
      + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/>`
      + '</Relationships>',
    'xl/styles.xml': xlsxStyles(),
    'docProps/core.xml': props.core,
    'docProps/app.xml': props.app
  };
  sheets.forEach((sh, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(sh);
  });
  return zip(files);
}

/* ─────────────── PowerPoint ─────────────── */

const EMU = 914400;
const SLIDE_W = 12192000;
const SLIDE_H = 6858000;
const P_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
  + ` xmlns:r="${REL}"`
  + ' xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

function spTreeHead() {
  return '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
    + '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>'
    + '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
}

/** 一个文本框：x/y/w/h 单位是 EMU */
function pTextBox(id, name, box, paras) {
  return '<p:sp><p:nvSpPr>'
    + `<p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.w}" cy="${box.h}"/></a:xfrm>`
    + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>'
    + `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0"><a:normAutofit/></a:bodyPr>`
    + '<a:lstStyle/>' + paras + '</p:txBody></p:sp>';
}

/** 一根装饰细线（纯色矩形） */
function pBar(id, box, color) {
  return '<p:sp><p:nvSpPr>'
    + `<p:cNvPr id="${id}" name="accent"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.w}" cy="${box.h}"/></a:xfrm>`
    + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
    + `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>`
    + '</p:sp>';
}

const ACCENT = '2F6F6B';

function pPara(text, o) {
  const opt = o || {};
  // 元素顺序按 OOXML 的 schema 来：spcBef 必须在 buFont/buChar 前面，乱了 PowerPoint 会修文件
  let pPr = '<a:pPr algn="' + (opt.align || 'l') + '"'
    + (opt.bullet ? ' marL="285750" indent="-285750"' : '');
  pPr += opt.space ? `><a:spcBef><a:spcPts val="${opt.space}"/></a:spcBef>` : '>';
  pPr += opt.bullet ? '<a:buFont typeface="Arial"/><a:buChar char="•"/>' : '<a:buNone/>';
  pPr += '</a:pPr>';
  const rPr = `<a:rPr lang="zh-CN" altLang="en-US" sz="${opt.size || 1800}" b="${opt.bold ? 1 : 0}" dirty="0">`
    + `<a:solidFill><a:srgbClr val="${opt.color || '333333'}"/></a:solidFill>`
    + `<a:latin typeface="${FONT_HEAD}"/><a:ea typeface="${FONT_HEAD}"/></a:rPr>`;
  return `<a:p>${pPr}<a:r>${rPr}<a:t>${esc(text)}</a:t></a:r></a:p>`;
}

function pSlide(title, blocks, kind) {
  const shapes = [pBar(2, { x: 838200, y: 700000, w: 64008, h: 609600 }, ACCENT)];
  shapes.push(pTextBox(3, 'title', { x: 1051560, y: 640000, w: 10000000, h: 730000 },
    pPara(title, { size: 3000, bold: true, color: '1A1A1A' })));

  const body = [];
  for (const b of blocks) {
    if (b.t === 'code') {
      String(b.text).split('\n').slice(0, 8).forEach(line => {
        body.push(pPara(line || ' ', { size: 1150, color: '555555', space: 200 }));
      });
    } else if (b.t === 'table') {
      // 表格不进 PPT：行太多塞不下，转成「a ｜ b ｜ c」的紧凑行
      for (const row of b.rows.slice(0, 12)) body.push(pPara(row.join('  ｜  '), { size: 1300, color: '444444', space: 600 }));
    } else {
      body.push(pPara(b.text, {
        size: kind === 'quote' ? 2000 : 1700,
        color: '333333',
        bullet: b.t === 'li',
        space: 900
      }));
    }
  }
  if (body.length) {
    shapes.push(pTextBox(4, 'body', { x: 1051560, y: 1560000, w: 10280000, h: 4400000 }, body.join('')));
  }
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<p:sld ${P_NS}><p:cSld><p:spTree>${spTreeHead()}${shapes.join('')}</p:spTree></p:cSld>`
    + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';
}

function pCover(title, subtitle) {
  const shapes = [
    pBar(2, { x: 838200, y: 2280000, w: 914400, h: 64008 }, ACCENT),
    pTextBox(3, 'title', { x: 838200, y: 2500000, w: 10515600, h: 1500000 },
      pPara(title, { size: 4200, bold: true, color: '1A1A1A' })),
    pTextBox(4, 'sub', { x: 838200, y: 4000000, w: 10515600, h: 900000 },
      pPara(subtitle || '', { size: 1800, color: '6E6E6E' }))
  ];
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<p:sld ${P_NS}><p:cSld><p:spTree>${spTreeHead()}${shapes.join('')}</p:spTree></p:cSld>`
    + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';
}

function pTheme() {
  const solid = (c) => `<a:solidFill><a:schemeClr val="${c}"/></a:solidFill>`;
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Sherlot">'
    + '<a:themeElements>'
    + '<a:clrScheme name="Sherlot">'
    + '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>'
    + '<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>'
    + '<a:dk2><a:srgbClr val="2F3B44"/></a:dk2><a:lt2><a:srgbClr val="F5F2EC"/></a:lt2>'
    + '<a:accent1><a:srgbClr val="2F6F6B"/></a:accent1><a:accent2><a:srgbClr val="C08B5C"/></a:accent2>'
    + '<a:accent3><a:srgbClr val="8A9A5B"/></a:accent3><a:accent4><a:srgbClr val="6B7A8F"/></a:accent4>'
    + '<a:accent5><a:srgbClr val="B5651D"/></a:accent5><a:accent6><a:srgbClr val="4C6A92"/></a:accent6>'
    + '<a:hlink><a:srgbClr val="2F6F6B"/></a:hlink><a:folHlink><a:srgbClr val="6B7A8F"/></a:folHlink>'
    + '</a:clrScheme>'
    + '<a:fontScheme name="Sherlot">'
    + `<a:majorFont><a:latin typeface="${FONT_HEAD}"/><a:ea typeface="${FONT_HEAD}"/><a:cs typeface=""/></a:majorFont>`
    + `<a:minorFont><a:latin typeface="${FONT_BODY}"/><a:ea typeface="${FONT_BODY}"/><a:cs typeface=""/></a:minorFont>`
    + '</a:fontScheme>'
    + '<a:fmtScheme name="Sherlot">'
    + `<a:fillStyleLst>${solid('phClr')}${solid('phClr')}${solid('phClr')}</a:fillStyleLst>`
    + '<a:lnStyleLst>'
    + `<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr">${solid('phClr')}<a:prstDash val="solid"/></a:ln>`
    + `<a:ln w="12700" cap="flat" cmpd="sng" algn="ctr">${solid('phClr')}<a:prstDash val="solid"/></a:ln>`
    + `<a:ln w="19050" cap="flat" cmpd="sng" algn="ctr">${solid('phClr')}<a:prstDash val="solid"/></a:ln>`
    + '</a:lnStyleLst>'
    + '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle>'
    + '<a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
    + `<a:bgFillStyleLst>${solid('phClr')}${solid('phClr')}${solid('phClr')}</a:bgFillStyleLst>`
    + '</a:fmtScheme></a:themeElements>'
    + '<a:objectDefaults/><a:extraClrSchemeLst/></a:theme>';
}

function pMaster() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<p:sldMaster ${P_NS}><p:cSld>`
    + '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>'
    + `<p:spTree>${spTreeHead()}</p:spTree></p:cSld>`
    + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2"'
    + ' accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
    + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'
    + '<p:txStyles>'
    + '<p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="3000" b="1">'
    + `<a:solidFill><a:srgbClr val="1A1A1A"/></a:solidFill><a:latin typeface="${FONT_HEAD}"/></a:defRPr></a:lvl1pPr></p:titleStyle>`
    + '<p:bodyStyle><a:lvl1pPr marL="0" indent="0"><a:defRPr sz="1800">'
    + `<a:solidFill><a:srgbClr val="333333"/></a:solidFill><a:latin typeface="${FONT_BODY}"/></a:defRPr></a:lvl1pPr></p:bodyStyle>`
    + '<p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle>'
    + '</p:txStyles></p:sldMaster>';
}

function pLayout() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<p:sldLayout ${P_NS} type="blank" preserve="1"><p:cSld name="空白">`
    + `<p:spTree>${spTreeHead()}</p:spTree></p:cSld>`
    + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>';
}

function pptx(spec) {
  const s = normalize(spec);
  const slides = [];
  slides.push(pCover(s.title, s.subtitle || s.intro[0] || ''));

  // 一页放不下就拆页：每页最多 6 条
  const MAX_PER = 6;
  for (const sec of s.sections) {
    const head = sec.heading || '要点';
    const rest = sec.blocks.slice();
    if (!rest.length) { slides.push(pSlide(head, [], 'plain')); continue; }
    for (let i = 0; i < rest.length; i += MAX_PER) {
      const chunk = rest.slice(i, i + MAX_PER);
      slides.push(pSlide(i === 0 ? head : head + '（续）', chunk));
    }
  }
  if (s.closing) slides.push(pSlide('一句话', [{ t: 'p', text: s.closing }], 'quote'));

  const props = docProps(s);
  const n = slides.length;
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + `<Override PartName="/ppt/presentation.xml" ContentType="${CT}.presentationml.presentation.main+xml"/>`
      + `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT}.presentationml.slideMaster+xml"/>`
      + `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT}.presentationml.slideLayout+xml"/>`
      + slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${CT}.presentationml.slide+xml"/>`).join('')
      + '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
      + `<Override PartName="/docProps/app.xml" ContentType="${CT}.extended-properties+xml"/>`
      + '</Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + `<Relationships xmlns="${PKG_REL}">`
      + `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>`
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
      + `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/>`
      + '</Relationships>',
    'ppt/presentation.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + `<p:presentation ${P_NS} saveSubsetFonts="1">`
      + '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
      + '<p:sldIdLst>' + slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('') + '</p:sldIdLst>'
      + `<p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}"/><p:notesSz cx="6858000" cy="9144000"/>`
      + '<p:defaultTextStyle><a:defPPr><a:defRPr lang="zh-CN"/></a:defPPr></p:defaultTextStyle>'
      + '</p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + `<Relationships xmlns="${PKG_REL}">`
      + `<Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>`
      + slides.map((_, i) => `<Relationship Id="rId${i + 2}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${n + 2}" Type="${REL}/theme" Target="theme/theme1.xml"/>`
      + '</Relationships>',
    'ppt/slideMasters/slideMaster1.xml': pMaster(),
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + `<Relationships xmlns="${PKG_REL}">`
      + `<Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
      + `<Relationship Id="rId2" Type="${REL}/theme" Target="../theme/theme1.xml"/>`
      + '</Relationships>',
    'ppt/slideLayouts/slideLayout1.xml': pLayout(),
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + `<Relationships xmlns="${PKG_REL}">`
      + `<Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/>`
      + '</Relationships>',
    'ppt/theme/theme1.xml': pTheme(),
    'docProps/core.xml': props.core,
    'docProps/app.xml': props.app
  };
  slides.forEach((xml, i) => {
    files[`ppt/slides/slide${i + 1}.xml`] = xml;
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + `<Relationships xmlns="${PKG_REL}">`
      + `<Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
      + '</Relationships>';
  });
  return zip(files);
}

/* ─────────────── 出口 ─────────────── */

const BUILD = { word: docx, excel: xlsx, ppt: pptx };

function build(kind, spec) {
  const fn = BUILD[kind];
  if (!fn) throw new Error('不支持的格式：' + kind);
  return fn(spec);
}

/** 文件名：标题去脏字符 + 时间戳，撞名也不会覆盖 */
function fileName(kind, title, at) {
  const ext = { word: 'docx', excel: 'xlsx', ppt: 'pptx' }[kind] || 'bin';
  const t = String(title || '成果')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40) || '成果';
  const d = at || new Date();
  const p2 = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  return `${t}-${stamp}.${ext}`;
}

module.exports = { docx, xlsx, pptx, build, normalize, stats, fileName, cleanInline, fromSections };
