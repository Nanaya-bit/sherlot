'use strict';
/**
 * 把一段回复（或一份交付物）拆成「标题 / 小节 / 条目 / 表格」
 *
 * 为什么不在工具里让模型直接吐 JSON：
 *   模型写正文时最自然的是 markdown，让它再吐一遍结构化 JSON 就是二道加工，
 *   既费 token 又容易截断。这里直接把已经写好的正文读成结构，文件内容和
 *   用户屏幕上看到的一字不差。
 */
const { cleanInline } = require('./docwrite');

const HEAD_CN = /^([一二三四五六七八九十]{1,3})\s*[、.．]\s*(.+)$/;
const HEAD_MD = /^(#{1,6})\s+(.+)$/;
const BOLD_ONLY = /^\*\*(.+?)\*\*[：:]?$/;
const LI = /^(?:[-*•·—]|(\d{1,2})[.、)）])\s+(.+)$/;
const RULE = /^\s*([-*_])\1{2,}\s*$/;
const TABLE_ROW = /^\s*\|(.+)\|\s*$/;
const TABLE_SEP = /^\s*\|?[\s:|-]+\|[\s:|-]*$/;

/** 结尾是句号/问号的长句不当标题 */
function looksLikeHeading(s) {
  return s.length <= 24 && !/[。，；、]$/.test(s);
}

function splitRow(line) {
  const m = line.match(TABLE_ROW);
  if (!m) return null;
  return m[1].split('|').map(x => cleanInline(x.trim()));
}

/**
 * @param {string} text 正文
 * @param {{title?:string}} [opts]
 */
function fromReply(text, opts) {
  const o = opts || {};
  const src = String(text || '').replace(/\r/g, '').slice(0, 12000);
  const lines = src.split('\n');

  const sections = [];
  let cur = { heading: '', blocks: [] };
  let buf = [];        // 段落缓冲
  let code = null;     // 代码块缓冲
  let table = null;    // 表格缓冲
  let quote = [];      // 引用块：模型爱用它收尾，正好当结语
  let autoTitle = '';

  const flushPara = () => {
    const t = cleanInline(buf.join(' ')).trim();
    buf = [];
    if (t) cur.blocks.push({ t: 'p', text: t });
  };
  const flushTable = () => {
    if (table && table.length) cur.blocks.push({ t: 'table', rows: table });
    table = null;
  };
  const flushCode = () => {
    if (code && code.length) {
      cur.blocks.push({ t: 'code', text: code.join('\n') });
      code = null;
    }
  };
  const closeSection = () => {
    flushPara(); flushTable(); flushCode();
    if (cur.heading || cur.blocks.length) sections.push(cur);
    cur = { heading: '', blocks: [] };
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    const t = line.trim();

    if (/^```/.test(t)) {
      flushPara(); flushTable();
      if (code) flushCode(); else code = [];
      continue;
    }
    if (code) { code.push(raw); continue; }

    if (!t) { flushPara(); flushTable(); continue; }
    if (/^>\s?/.test(t)) { flushPara(); flushTable(); quote.push(t.replace(/^>\s?/, '')); continue; }
    if (RULE.test(t)) { flushPara(); flushTable(); continue; }

    const row = splitRow(t);
    if (row) {
      flushPara();
      if (TABLE_SEP.test(t)) continue;          // 分隔行不要
      if (row.some(x => x)) (table = table || []).push(row);
      continue;
    }
    flushTable();

    const md = t.match(HEAD_MD);
    if (md) {
      closeSection();
      cur.heading = cleanInline(md[2]);
      if (+md[1] === 1 && !autoTitle) autoTitle = cur.heading;
      continue;
    }

    const cn = t.match(HEAD_CN);
    if (cn && looksLikeHeading(cn[2])) {
      closeSection();
      cur.heading = cleanInline(cn[2]);
      continue;
    }

    const bold = t.match(BOLD_ONLY);
    if (bold && looksLikeHeading(bold[1]) && !/[，。]/.test(bold[1])) {
      closeSection();
      cur.heading = cleanInline(bold[1]);
      continue;
    }

    const li = t.match(LI);
    if (li) {
      flushPara();
      cur.blocks.push({ t: 'li', text: cleanInline(li[2]) });
      continue;
    }

    // 纯数字开头的短句当小节标题（「1. 现状」），长句还是正文
    const numHead = t.match(/^(\d{1,2})[.、]\s*(.+)$/);
    if (numHead && looksLikeHeading(numHead[2]) && !cur.blocks.length && !cur.heading) {
      cur.heading = cleanInline(numHead[2]);
      continue;
    }

    buf.push(t);
  }
  closeSection();

  // 标题：优先用调用方指定的，其次正文里的 H1
  let title = cleanInline(o.title || '').trim() || autoTitle;
  if (!title) {
    const first = sections.find(s => s.heading);
    title = first ? first.heading : '成果';
    if (first && first.heading === title) first.heading = '';
  }
  // 标题里不该带"一、""1."这种小节编号
  title = title.replace(/^[（(]?[一二三四五六七八九十\d]{1,3}[）)、.．]\s*/, '').trim() || '成果';

  // 第一段如果只是复述标题，去掉，别在文件里重复两遍
  if (sections.length && sections[0].blocks.length && sections[0].blocks[0].t === 'p'
    && sections[0].blocks[0].text.replace(/[《》「」]/g, '').trim() === title) {
    sections[0].blocks.shift();
  }

  const body = sections.filter(s => s.heading || s.blocks.length);
  // 首节没标题就当引言
  let intro = [];
  if (body.length && !body[0].heading) {
    intro = body[0].blocks.filter(b => b.t === 'p').map(b => b.text).slice(0, 3);
    body[0] = { heading: '', blocks: body[0].blocks.filter(b => b.t !== 'p') };
    if (!body[0].blocks.length) body.shift();
  }

  return {
    title,
    subtitle: o.subtitle || '',
    intro,
    sections: body,
    closing: quote.join(' ').trim(),
    sources: o.sources || [],
    meta: o.meta || {}
  };
}

/** 交付物（追问兑现的那一份）本来就有结构，直接搬 */
function fromPayload(p, opts) {
  const o = opts || {};
  const sections = (p && p.sections || []).map(s => ({
    heading: cleanInline(s.heading || ''),
    blocks: (s.items || []).map(i => ({ t: 'li', text: cleanInline(i) }))
  }));
  return {
    title: cleanInline(o.title || (p && p.title) || '成果'),
    subtitle: o.subtitle || '',
    intro: p && p.intro ? [cleanInline(p.intro)] : [],
    sections,
    closing: p && p.closing ? cleanInline(p.closing) : '',
    sources: (p && p.sources) || [],
    meta: o.meta || {}
  };
}

/** 表格数据（追问的清单类交付物、日程、线索）也能进 Excel */
function fromRows(title, header, rows, opts) {
  const o = opts || {};
  return {
    title: title || '表格',
    subtitle: o.subtitle || '',
    intro: o.intro ? [o.intro] : [],
    sections: [],
    table: { header: header || [], rows: rows || [] },
    sheets: [{ name: title || 'Sheet1', title: title || '', header: header || [], rows: rows || [] }],
    closing: '',
    sources: o.sources || [],
    meta: o.meta || {}
  };
}

module.exports = { fromReply, fromPayload, fromRows };
