'use strict';
/** 极简 OpenAI 兼容客户端（DeepSeek / Kimi / 智谱 / 通义 / OpenAI / Ollama 通吃），零依赖 */
const store = require('./store');

function envKey() {
  const k = process.env.SHERLOT_API_KEY || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || '';
  return String(k || '').trim().length > 20 ? String(k).trim() : '';
}

function config() {
  const c = store.get().config || {};
  const apiKey = String(c.apiKey || '').trim() || envKey();
  return {
    baseUrl: String(c.baseUrl || 'https://api.deepseek.com/v1').replace(/\/+$/, ''),
    model: String(c.model || 'deepseek-chat').trim(),
    apiKey
  };
}
/**
 * 强制离线：演示与断网演练用。
 * 不是把 Key 删掉，而是让它「当这把 Key 不存在」——演练完取消变量就恢复。
 */
function offlineForced() {
  return process.env.SHERLOT_OFFLINE === '1';
}
const available = () => !offlineForced() && !!config().apiKey;

function endpoint(baseUrl) {
  const u = String(baseUrl || '').replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(u)) return u;
  if (/\/v\d+$/.test(u)) return u + '/chat/completions';
  return u + '/v1/chat/completions';
}

function parseJSON(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try { return JSON.parse(s); } catch (e) { return null; }
}

async function raw(body, opt) {
  /*
   * 默认用主连接的配置；看图模型这类"借用另一个连接"的调用把 cfg 传进来，
   * 于是同一个文件里能同时存在两套地址与 Key，不必为它再写一份客户端。
   */
  const cfg = (opt && opt.cfg) || config();
  if (!cfg.apiKey) throw new Error('NO_KEY');
  // 外面的 signal（首字超时 / 总超时）优先；没给就按 opt.timeout 自己兜底
  const signal = (opt && opt.signal) || AbortSignal.timeout(opt && opt.timeout ? opt.timeout : 90000);
  const res = await fetch(endpoint(cfg.baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
    body: JSON.stringify(Object.assign({ model: cfg.model }, body)),
    signal
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    const err = new Error('LLM_' + res.status + ': ' + t.slice(0, 240));
    err.status = res.status;
    throw err;
  }
  return res;
}

/** 一次性问答，json=true 时要求 JSON 输出（不支持时自动重试） */
async function chat(messages, opt = {}) {
  const body = { messages, temperature: opt.temperature == null ? 0.8 : opt.temperature, stream: false };
  if (opt.maxTokens) body.max_tokens = opt.maxTokens;
  if (opt.json) body.response_format = { type: 'json_object' };
  /*
   * 辅助调用（判要不要动手、拆词、挑一件、把话顺一遍）不值得先想一遍。
   *
   * 现在的模型是推理型的：思考也算进 max_tokens。这些调用只给几十上百 token，
   * 常常被思考吃得一点不剩，回来的是空串——看着"模型没给结果"，其实是话没说完，
   * 还要白等二十几秒。DeepSeek v4 这类网关认 reasoning_effort:"none"，直接答；
   * 不认的会在下面按 400 退回去重发一次，行为和以前一样。
   */
  if (opt.fast) body.reasoning_effort = 'none';

  let res;
  try {
    res = await raw(body, opt);
  } catch (e) {
    if (e.status !== 400) throw e;
    // 一次只退一步：先退"不要思考"，再退"必须是 JSON"，能省则省
    let again = false;
    if (body.reasoning_effort) { delete body.reasoning_effort; again = true; }
    if (body.response_format && opt.json) { delete body.response_format; again = true; }
    if (!again) throw e;
    res = await raw(body, opt);
  }
  const j = await res.json();
  return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
}

/**
 * 流式问答，逐段回调。
 *
 * firstByteMs：首字保险。到了这个点还一个字都没吐，就主动掐掉（code='FIRST_BYTE'），
 * 让上面换个更短的路子重试——总比让人对着空气泡干等到总超时强。
 * 档案越厚，模型想得越久，这条就越用得上。
 */
async function stream(messages, onDelta, opt = {}) {
  const o = opt || {};
  const body = { messages, temperature: o.temperature == null ? 0.85 : o.temperature, stream: true };
  if (o.maxTokens) body.max_tokens = o.maxTokens;

  const ctrl = new AbortController();
  const cut = code => { const e = new Error(code); e.code = code; return e; };
  const totalTimer = setTimeout(() => ctrl.abort(cut('LLM_TIMEOUT')), o.timeout || 120000);
  let firstTimer = o.firstByteMs
    ? setTimeout(() => ctrl.abort(cut('FIRST_BYTE')), o.firstByteMs)
    : null;
  const clearFirst = () => { if (firstTimer) { clearTimeout(firstTimer); firstTimer = null; } };

  try {
    const res = await raw(body, { timeout: o.timeout || 120000, signal: ctrl.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder('utf-8');
    let buf = '', full = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const j = JSON.parse(data);
          const d = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
          if (d) { clearFirst(); full += d; onDelta(d); }
        } catch (_) { /* 忽略心跳等非 JSON 行 */ }
      }
    }
    return full;
  } finally {
    clearTimeout(totalTimer);
    clearFirst();
  }
}

module.exports = { available, config, chat, stream, parseJSON, endpoint };
