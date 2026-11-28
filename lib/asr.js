'use strict';
/**
 * 语音转写（ASR）：把一小段录音交给 OpenAI 兼容的 /audio/transcriptions
 *
 * 为什么要有这一层：
 *   浏览器自带的语音识别（Edge / Chrome 的 SpeechRecognition）是"免费、边说边出字"，
 *   但它连的是浏览器厂商的语音服务——网络不通、被墙、或者浏览器不提供，界面就会一个字都不出。
 *   用户明明对着麦克风说话了，这时候总得有条后路：把录下来的音频交给用户自己配的转写接口
 *   （OpenAI whisper-1、硅基流动、Groq、通义、讯飞等，只要兼容这个形状）。
 *
 * 零依赖：multipart 自己拼 Buffer，不引 form-data。
 * 不 require store：配置由调用方传进来，这样整个模块在测试里可以脱开档案目录跑。
 */

const MAX_BYTES = 12 * 1024 * 1024;   // 12MB。60 秒 opus 一般只有 200~500KB，给足余量

/** 音频 MIME → 文件后缀。转写服务靠后缀认格式，名字给错会直接 400 */
const MIME_EXT = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/amr': 'amr'
};

/**
 * 哪些地址"多半真的提供转写接口"。
 * 只在用户一个语音配置都没填的时候用来判断——免得每次识别失败都往 DeepSeek 发一个必然 404 的请求。
 * 用户只要显式填了地址/模型/Key 中任何一个，就按他填的来，不再猜。
 */
const AUDIO_HOST = /openai\.com|azure\.com|siliconflow|groq\.com|dashscope|bigmodel|moonshot|volces\.com|whisper|speech|sensevoice|funasr/i;

function envKey() {
  return String(process.env.SHERLOT_ASR_KEY || '').trim();
}

/** 去掉参数与空白，'audio/webm;codecs=opus' → 'audio/webm' */
function mimeOf(v) {
  return String(v || '').split(';')[0].trim().toLowerCase();
}

function audioExt(mime, name) {
  const m = mimeOf(mime);
  if (MIME_EXT[m]) return MIME_EXT[m];
  const fromName = String(name || '').split('.').pop().toLowerCase();
  if (fromName && fromName.length <= 5 && /^[a-z0-9]+$/.test(fromName)) return fromName;
  return 'webm';
}

/**
 * 转写地址：和 llm.endpoint 一样的容错，用户填到哪一层都能接上
 *   https://api.openai.com/v1                      → …/v1/audio/transcriptions
 *   https://api.openai.com/v1/audio/transcriptions → 原样
 *   https://xxx.com                                → …/v1/audio/transcriptions
 */
function transcribeUrl(baseUrl) {
  const u = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!u) return '';
  if (/\/audio\/transcriptions$/.test(u)) return u;
  if (/\/v\d+$/.test(u)) return u + '/audio/transcriptions';
  return u + '/v1/audio/transcriptions';
}

/**
 * 决定"这次转写用什么"。
 * 顺序：语音专用配置 → 主连接的 Key → 环境变量 SHERLOT_ASR_KEY。
 * 主连接只借 Key 和地址，不强迫用户再填一遍——但地址不像能转写时就不硬发。
 */
function pick(cfg) {
  const c = cfg || {};
  const explicit = !!(String(c.asrBaseUrl || '').trim() || String(c.asrModel || '').trim() || String(c.asrKey || '').trim());
  const baseUrl = String(c.asrBaseUrl || '').trim() || String(c.baseUrl || '').trim();
  const model = String(c.asrModel || '').trim() || 'whisper-1';
  const ownKey = String(c.asrKey || '').trim();
  const key = ownKey || envKey() || String(c.apiKey || '').trim();
  const source = ownKey ? 'asr' : (envKey() ? 'env' : (String(c.apiKey || '').trim() ? 'main' : 'none'));

  let ready = false, why = '';
  if (!key) { why = 'no-key'; }
  else if (!baseUrl) { why = 'no-url'; }
  else if (explicit) { ready = true; }
  else if (AUDIO_HOST.test(baseUrl)) { ready = true; }
  else { why = 'not-audio'; }

  return { ready, why, baseUrl, model, key, source, url: transcribeUrl(baseUrl) };
}

/** 给人看的一句话：现在语音走哪条路 */
function hint(cfg) {
  const p = pick(cfg);
  if (p.ready) {
    return {
      ready: true,
      text: '已接好转写：' + p.model + (p.source === 'main' ? '（借用主连接的 Key，地址 ' + p.baseUrl + '）' : ''),
      pick: p
    };
  }
  const why = {
    'no-key': '还没有 Key。语音先用浏览器自带的识别；要留一条后路，就在下面填一个转写服务的 Key。',
    'no-url': '还缺一个转写地址。',
    'not-audio': '当前的模型地址（' + p.baseUrl + '）通常没有转写接口。语音可以先用浏览器自带的识别；要兜底就在下面单独填一个转写地址。'
  }[p.why] || '';
  return { ready: false, text: why, pick: p };
}

/** 表单字段里不能出现裸引号或换行 */
function escq(v) {
  return String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').replace(/"/g, '%22');
}

/**
 * 拼 multipart/form-data。
 * 只支持"一堆文本字段 + 一个文件"，正好是转写接口要的形状。
 */
function buildMultipart(opt) {
  const boundary = String((opt && opt.boundary) || '')
    || ('----sherlot' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const chunks = [];
  ((opt && opt.fields) || []).forEach(pair => {
    const k = pair[0], v = pair[1];
    if (v == null || v === '') return;
    chunks.push(Buffer.from(
      '--' + boundary + '\r\n'
      + 'Content-Disposition: form-data; name="' + escq(k) + '"\r\n\r\n'
      + String(v) + '\r\n', 'utf8'));
  });
  const file = opt && opt.file;
  if (file && file.data && file.data.length) {
    const name = escq(file.name || 'speech.webm');
    const type = mimeOf(file.type) || 'application/octet-stream';
    chunks.push(Buffer.from(
      '--' + boundary + '\r\n'
      + 'Content-Disposition: form-data; name="file"; filename="' + name + '"\r\n'
      + 'Content-Type: ' + type + '\r\n\r\n', 'utf8'));
    chunks.push(Buffer.from(file.data));
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from('--' + boundary + '--\r\n', 'utf8'));
  return { boundary, body: Buffer.concat(chunks) };
}

/** 有些服务在最后一句上会重复一遍，剪掉 */
function dedupeTail(s) {
  const n = s.length;
  if (n < 8) return s;
  const cut = Math.floor(n / 2);
  const a = s.slice(0, cut).trim();
  const b = s.slice(cut).trim();
  return a && a === b ? a : s;
}

/**
 * 把转写结果收拾成"可以直接发出去的一句话"：
 * 去掉字幕时间戳、合并空白、折叠重复标点、剪掉末尾重复，剥掉开头的语气词。
 * 只做保守清洗——改语义的事一律不做。
 */
function clean(raw) {
  let s = String(raw == null ? '' : raw).replace(/^\uFEFF/, '');
  s = s.replace(/\[\d{1,2}:\d{2}(?::\d{2})?\]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/([，。！？、,.!?；;])(?:\s*\1)+/g, '$1');
  s = dedupeTail(s);
  s = s.replace(/^(?:嗯+|呃+|啊+|哦+|唉+|那个|就是)[，,、\s]+/, m => (s.length > m.length + 3 ? '' : m));
  return s.trim();
}

function parseTranscript(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (s[0] === '{' || s[0] === '[') {
    try {
      const j = JSON.parse(s);
      const t = j.text || j.transcript || j.result || (j.data && j.data.text) || '';
      return clean(t);
    } catch (_) { /* 不是 JSON，往下当纯文本处理 */ }
  }
  return clean(s);
}

/** 从错误响应里挖一句能看懂的原因 */
function detailOf(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  try {
    const j = JSON.parse(s);
    const d = (j.error && (j.error.message || j.error.code)) || j.message || j.msg || '';
    return String(d).slice(0, 200);
  } catch (_) {
    return s.slice(0, 200);
  }
}

/** 状态码 → 人话。这里的每条都对应一个真实会遇到的坑 */
function explain(status, raw) {
  const d = detailOf(raw);
  const tail = d ? '（' + d + '）' : '';
  if (status === 401 || status === 403) return '转写服务的 Key 不对或没有权限' + tail;
  if (status === 404) return '这个地址没有转写接口（/audio/transcriptions）——是不是该填 OpenAI 或别的语音服务？' + tail;
  if (status === 413) return '这段录音太大了，转写服务不收';
  if (status === 429) return '转写请求太频繁，稍等一下再说';
  if (status === 400) {
    if (/model/i.test(d)) return '这个模型不支持转写，换一个（比如 whisper-1）' + tail;
    return '转写服务没听懂这个请求' + tail;
  }
  if (status >= 500) return '转写服务自己出错了，过会儿再试' + tail;
  return '转写失败（HTTP ' + status + '）' + tail;
}

function errOf(code, message, extra) {
  const e = new Error(message || code);
  e.code = code;
  if (extra) Object.assign(e, extra);
  return e;
}

/**
 * 真正发出去。
 * @param {Buffer} buf   音频字节
 * @param {string} mime  浏览器给的 Content-Type
 * @param {object} opt   { cfg, lang, timeout, name, fetchImpl }
 * @returns {Promise<{text:string, model:string, ms:number, source:string}>}
 */
async function transcribe(buf, mime, opt = {}) {
  const p = pick(opt.cfg);
  if (!p.ready) throw errOf('NO_ASR', hint(opt.cfg).text || '没有可用的转写服务', { why: p.why });
  if (!buf || !buf.length) throw errOf('EMPTY_AUDIO', '这段录音是空的');
  if (buf.length > MAX_BYTES) throw errOf('TOO_LARGE', '这段录音太大了');

  const ext = audioExt(mime, opt.name);
  const fields = [
    ['model', p.model],
    ['response_format', 'json']
  ];
  // 'auto' 或者空 = 不指定语种，让模型自己判
  const lang = String(opt.lang || 'zh').trim();
  if (lang && lang !== 'auto') fields.push(['language', lang]);

  const mp = buildMultipart({
    fields,
    file: { name: 'speech.' + ext, type: mimeOf(mime) || 'audio/' + ext, data: buf }
  });

  const doFetch = opt.fetchImpl || fetch;
  const t0 = Date.now();
  let res;
  try {
    res = await doFetch(p.url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + p.key,
        'Content-Type': 'multipart/form-data; boundary=' + mp.boundary
      },
      body: mp.body,
      signal: AbortSignal.timeout(opt.timeout || 60000)
    });
  } catch (e) {
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw errOf('ASR_TIMEOUT', '转写等太久了（超过 ' + Math.round((opt.timeout || 60000) / 1000) + ' 秒）');
    }
    throw errOf('ASR_NET', '连不上转写服务：' + String(e && e.message || e).slice(0, 120));
  }

  const raw = await res.text().catch(() => '');
  if (!res.ok) {
    throw errOf('ASR_' + res.status, explain(res.status, raw), { status: res.status, detail: detailOf(raw) });
  }
  const text = parseTranscript(raw);
  if (!text) throw errOf('ASR_SILENT', '转写服务返回了空内容，没听清');
  return { text, model: p.model, ms: Date.now() - t0, source: p.source };
}

module.exports = {
  MAX_BYTES, MIME_EXT, AUDIO_HOST,
  mimeOf, audioExt, transcribeUrl, pick, hint,
  escq, buildMultipart, clean, parseTranscript, detailOf, explain,
  transcribe
};
