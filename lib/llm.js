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
  const cfg = config();
  if (!cfg.apiKey) throw new Error('NO_KEY');
  const res = await fetch(endpoint(cfg.baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
    body: JSON.stringify(Object.assign({ model: cfg.model }, body)),
    signal: AbortSignal.timeout(opt && opt.timeout ? opt.timeout : 90000)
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

  let res;
  try {
    res = await raw(body, opt);
  } catch (e) {
    if (opt.json && e.status === 400) {
      delete body.response_format;
      res = await raw(body, opt);
    } else throw e;
  }
  const j = await res.json();
  return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
}

/** 流式问答，逐段回调 */
async function stream(messages, onDelta, opt = {}) {
  const body = { messages, temperature: opt.temperature == null ? 0.85 : opt.temperature, stream: true };
  const res = await raw(body, opt);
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
        if (d) { full += d; onDelta(d); }
      } catch (_) { /* 忽略心跳等非 JSON 行 */ }
    }
  }
  return full;
}

module.exports = { available, config, chat, stream, parseJSON, endpoint };
