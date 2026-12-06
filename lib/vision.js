'use strict';
/**
 * 一张图，三种下场。
 *
 *  ① 主模型自己就能看（GLM-4V / Qwen-VL / GPT-4o 这类）：
 *     把原图作为多模态消息一起发过去，让它直接看；
 *  ② 主模型看不了，但配了一个"看图模型"：
 *     先让它把图里的文字、表格、报错原样转出来，再把这段文字交给主模型；
 *  ③ 两样都没有：
 *     老实说"这张图我读不到内容"，并告诉他能怎么办——绝不假装看过。
 *
 * 为什么不看网关报不报错：DeepSeek 这类纯文本模型收下 image_url 照样回 200，
 * 心里却在想"图片不受支持"，然后把答案编出来。看着没报错，其实一个字都没看见。
 * 所以"能不能看图"只有两种可靠来源：模型名字认得出来，或者拿一张已知颜色的图真问一次。
 */

const llm = require('./llm');
const attach = require('./attach');
const zlib = require('zlib');

/* 名字里就写着"我是视觉模型"的 */
const NAME_YES = /(?:gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-5|chatgpt-4o|claude-(?:3|4|sonnet|opus|haiku)|gemini|glm-4(?:\.\d)?v|glm-4v|qwen-?vl|qwen2\.5-vl|qwen3-vl|qvq|internvl|llava|pixtral|minicpm-v|step-1v|step-2v|doubao[^,]*vision|moonshot[^,]*vision|kimi[^,]*vision|ernie[^,]*vl)/i;

/* 名字里就写着"我只认字"的：文本模型收图不会报错，但什么也看不见 */
const NAME_NO = /(?:deepseek-(?:chat|flash|coder|reasoner|v\d)|moonshot-v1-(?!vision)|glm-4-(?:flash|plus|air|long)|qwen-(?:plus|max|turbo|long)|qwen2\.5(?!-vl)|qwen3(?!-vl)|gpt-3\.5|yi-|baichuan|hunyuan-(?:lite|standard|pro))/i;

const PROMPT = '把这张图里的内容当场转成文字，给一个看不了图的模型用：\n'
  + '1) 所有可见文字按原顺序逐行抄下来，一个字都不要改写，也不要总结；\n'
  + '2) 表格按行列抄，单元格之间用制表符；\n'
  + '3) 公式写成 LaTeX，代码和报错原样抄，保留缩进；\n'
  + '4) 界面截图就写清每个区块在说什么、按钮上写的是什么；\n'
  + '5) 完全没有文字的图，客观描述画面里有什么、在哪个位置。\n'
  + '只输出转写结果，不要加"这张图显示"这类开场白。';

const MAX_TEXT = 4000;

function modelOf(cfg) {
  return String((cfg && cfg.model) || '').trim();
}

/** 这个名字的模型，按名字能不能看出来 */
function byName(model) {
  const m = String(model || '');
  if (!m) return null;
  if (NAME_YES.test(m)) return true;
  if (NAME_NO.test(m)) return false;
  return null;
}

/** 上次真问过没有（换了模型或换了地址就作废） */
function cached(cfg) {
  const p = cfg && cfg.visionProbe;
  if (!p || typeof p.ok !== 'boolean') return null;
  if (String(p.model || '') !== modelOf(cfg)) return null;
  if (String(p.baseUrl || '') !== String((cfg && cfg.baseUrl) || '')) return null;
  return p.ok;
}

/**
 * 同步判断：这张图能不能直接发给主模型。
 *
 * 名字认不出、又没探测过时给 false——宁可说"我看不到"，
 * 也不要发过去让它对着空气编一段。探测在后台跑，下一次就准了。
 */
function canSee(cfg) {
  const c = cached(cfg);
  if (c !== null) return c;
  return byName(modelOf(cfg)) === true;
}

/** 有没有配"看图模型"（模型名必填；Key 留空就借主连接的） */
function proxyOf(cfg) {
  const v = (cfg && cfg.vision) || {};
  const model = String(v.model || '').trim();
  if (!model) return null;
  /*
   * Key 可能是环境变量给的（SHERLOT_API_KEY），这时 cfg.apiKey 是空的。
   * 借主连接就要真的借得到，否则"配了看图模型"会静默不生效。
   */
  const key = String(v.key || '').trim() || String((cfg && cfg.apiKey) || '').trim()
    || String(llm.config().apiKey || '');
  if (!key) return null;
  return {
    baseUrl: String(v.baseUrl || '').trim() || String((cfg && cfg.baseUrl) || '') || llm.config().baseUrl,
    model,
    apiKey: key
  };
}

function hasProxy(cfg) {
  return !!proxyOf(cfg);
}

/* ── 一张已知颜色的图，用来问模型"你到底看不看得见" ───────────── */

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      CRC_TABLE[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** 纯色小图（不依赖任何第三方库） */
function solidPng(size, rgb) {
  const w = size || 24;
  const raw = Buffer.alloc((w * 3 + 1) * w);
  for (let y = 0; y < w; y++) {
    const off = y * (w * 3 + 1);
    raw[off] = 0;
    for (let x = 0; x < w; x++) {
      raw[off + 1 + x * 3] = rgb[0];
      raw[off + 2 + x * 3] = rgb[1];
      raw[off + 3 + x * 3] = rgb[2];
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td), 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(w, 4);
  ihdr[8] = 8;   // 位深
  ihdr[9] = 2;   // 真彩 RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const RED_PNG = (() => {
  try { return solidPng(24, [220, 20, 30]); } catch (_) { return Buffer.alloc(0); }
})();

/**
 * 真问一次：发一张纯红小图，问"什么颜色"。
 *
 *  · 报 400 或说"图片不受支持" → 看不了；
 *  · 答得出红/red            → 看得见；
 *  · 答别的、或者说不知道    → 当作看不了（保守）；
 *  · 401 / 402 / 网络错       → 结论不可信，这次不写缓存。
 */
async function probe(cfg) {
  const model = modelOf(cfg);
  if (!model) return { ok: null, reason: '没配模型' };
  if (!RED_PNG || !RED_PNG.length) return { ok: null, reason: '探测图没生成' };

  const url = 'data:image/png;base64,' + RED_PNG.toString('base64');
  let reply;
  try {
    reply = await llm.chat([{
      role: 'user',
      content: [
        { type: 'text', text: '这张图是什么颜色？只回答一个颜色词，不要解释。' },
        { type: 'image_url', image_url: { url } }
      ]
    }], {
      cfg: {
        baseUrl: cfg.baseUrl || llm.config().baseUrl,
        model,
        apiKey: cfg.apiKey || llm.config().apiKey
      },
      maxTokens: 32, temperature: 0.1, timeout: 25000
    });
  } catch (e) {
    const s = String(e && e.message || '');
    if (/^LLM_(?:401|403|402)/.test(s)) return { ok: null, reason: 'Key 或额度有问题，探测不了' };
    if (/^LLM_400/.test(s)) {
      // 400 里分两种：不收图（结论可信）／别的参数问题（结论不可信）
      if (/image|vision|multimodal|content|variant/i.test(s)) return { ok: false, reason: '网关不收图片输入' };
      return { ok: null, reason: '网关拒了这个请求：' + s.slice(0, 80) };
    }
    return { ok: null, reason: '没连上：' + s.slice(0, 60) };
  }

  const t = String(reply || '');
  if (/不支持|无法(?:查看|识别|读取|处理)?(?:图片|图像)|不能看|看不到|看不见|没有(?:视觉|图像)|不知道|无法确定/.test(t)) {
    return { ok: false, reason: '模型说它看不到图' };
  }
  if (/红|red|scarlet|crimson/i.test(t)) return { ok: true, reason: '它能说出颜色' };
  return { ok: false, reason: '问了颜色，它没答对' };
}

/* ── 看图模型：把图转成文字 ─────────────────────────────── */

/**
 * 让"看图模型"读一遍，交出可读的文字。
 * 返回 { ok, text, reason }；失败时 reason 是给人看的一句话。
 */
async function transcribe(file, cfg, opt) {
  if (!attach.isImage(file)) return { ok: false, reason: '这不是图片' };
  if (!attach.visionReady(file)) return { ok: false, reason: attach.reasonOf(file) };

  const api = proxyOf(cfg);
  if (!api) return { ok: false, reason: '没配看图模型' };

  const url = attach.dataUrl(file);
  if (!url) return { ok: false, reason: '图片读不出来' };

  const o = opt || {};
  try {
    const text = await llm.chat([{
      role: 'user',
      content: [
        { type: 'text', text: PROMPT },
        { type: 'image_url', image_url: { url } }
      ]
    }], {
      cfg: api,
      maxTokens: o.maxTokens || 1600,
      temperature: 0.1,
      timeout: o.timeout || 60000,
      fast: true
    });
    const t = String(text || '').trim();
    if (!t) return { ok: false, reason: '看图模型没说出内容' };
    return {
      ok: true,
      text: t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) + '\n……（后面的转写被截断）' : t,
      model: api.model
    };
  } catch (e) {
    const s = String(e && e.message || '');
    if (/^LLM_400/.test(s) && /image|vision|multimodal/i.test(s)) {
      return { ok: false, reason: '配的这个看图模型也收不了图' };
    }
    if (/^LLM_(?:401|403)/.test(s)) return { ok: false, reason: '看图模型的 Key 不对' };
    if (/^LLM_402/.test(s)) return { ok: false, reason: '看图模型那边额度不够' };
    return { ok: false, reason: '看图模型没接上：' + s.slice(0, 60) };
  }
}

/* ── 给界面的一句话 ─────────────────────────────────────── */

function summary(cfg, opt) {
  const model = modelOf(cfg) || '当前模型';
  if (canSee(cfg)) {
    return { level: 'see', canSee: true, hasProxy: hasProxy(cfg), text: model + ' 能直接看图，图会原样发给它。' };
  }
  if (hasProxy(cfg)) {
    return {
      level: 'proxy', canSee: false, hasProxy: true,
      text: model + ' 看不了图；已经配了看图模型「' + proxyOf(cfg).model + '」，图会先由它转成文字再交过来。'
    };
  }
  /*
   * 第三条：模型看不见，但本机已经把图里的字认出来了（lib/ocr.js）。
   * 这条路完全不依赖模型——纯文本模型也能照着认出来的文字回答。
   */
  if (opt && opt.ocr) {
    const n = Number(opt.chars) || 0;
    return {
      level: 'ocr', canSee: false, hasProxy: false, ocr: true,
      text: model + ' 看不了图，但这张图已经在本机认出了' + (n ? ' ' + n + ' 字' : '文字')
        + '（Windows 自带识别，不经过任何模型）。发出去它照着这段文字答。'
    };
  }
  const blindText = model + ' 看不了图（它是纯文本模型），这张图本机也没认出字来。要么换成能看图的模型，要么在下面填一个看图模型，'
    + '要么把图里的文字直接贴出来——三条路都行，但别让我对着看不见的图编答案。';
  /*
   * 这台机器带系统识别：纯文本模型也能读图里的字，只是读不了画面。
   * 设置页那句提示得把这条说出去，否则他会以为除了换模型没别的办法。
   */
  const ocrNote = (opt && opt.ocrReady)
    ? '\n不过这台机器带了系统自带的识别引擎：你发的截图，我会先在本机把字认出来（不联网、不花额度），'
      + '纯文本模型也能照着文字答——只是版式和画面它看不到。'
    : '';
  return {
    level: 'blind', canSee: false, hasProxy: false,
    text: blindText + ocrNote
  };
}

module.exports = {
  PROMPT, byName, canSee, hasProxy, proxyOf, probe, transcribe, summary, solidPng, MAX_TEXT
};
