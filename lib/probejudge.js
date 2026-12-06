'use strict';
/**
 * 追问卡收答案：规则认不出来的，让模型读一遍意思（lib/probejudge.js）
 *
 * 以前只靠 lib/reason.js 的 matchProbeAnswer：一张词表 + 长度 + 几个正则。
 * 那套能认出"上海"「Python」这种光秃秃的词，却认不出"我主要练力量，一周三次"
 * 这种**整句在回答**的话——它被打上新话头，于是追问卡一直挂着，
 * 后面每一句都得先过它一遍，像 AI 老想着把新话当成答案。
 *
 * 这里只干一件事：给他这句话和那张卡，判"是在回答，还是换了话头"。
 * 规矩只有一条——**宁可判成新话头**：
 *   认错了，他的新话会被吞成某个格子的答案（档案里多一条莫名其妙的账）；
 *   不认，顶多是这一问再挂一会儿，下一句还有机会。
 *
 * 成本也很小：只在"上一问还新鲜 + 这句话不长"时才问一次，限时两秒上下。
 */

const llm = require('./llm');

/** 一问过了这么久还没等到答案，就不再拿它去拦新的话（和 matchProbeAnswer 同一个口径） */
const FRESH = 30 * 60 * 1000;
/** 超过这个长度多半是一整段叙事，不是填一个格子的答案 */
const MAX_LEN = 60;

function openOf(probes) {
  return (probes || []).filter(p => p && p.status === 'open' && p.question);
}

function freshOf(open, now) {
  const t = now ? new Date(now).getTime() : Date.now();
  return open.filter(p => {
    if (!p.at) return true;
    const at = new Date(p.at).getTime();
    return !Number.isFinite(at) || t - at < FRESH;
  });
}

/**
 * @returns {Promise<{probe, answer, why}|{miss, why}|null>}
 *   probe  — 这句话是在回答它
 *   miss   — 换了话头（连着两次就由调用方把卡收起来）
 *   null   — 没判（没模型 / 没在等答案 / 太长 / 超时）
 */
async function judge(text, probes, opt) {
  const t = String(text || '').trim();
  if (!t || t.length > MAX_LEN) return null;
  if (!llm.available()) return null;
  const open = openOf(probes);
  if (!open.length) return null;

  const now = (opt && opt.now) ? new Date(opt.now) : new Date();
  const list = freshOf(open, now).slice(-3);
  if (!list.length) return null;

  const lines = list.map((p, i) => {
    const opts = (p.options || []).filter(Boolean).slice(0, 4);
    return `${i + 1}. 「${String(p.question).slice(0, 80)}」`
      + (opts.length ? '（可以点的：' + opts.join('、') + '）' : '');
  }).join('\n');

  const ask = `我刚问过、还没等到回答的问题：\n${lines}\n\n他刚说：「${t.slice(0, 120)}」\n\n`
    + '判断：这句话是不是在回答上面某一问？\n'
    + '- 只有他确实在给那一问的答案，才算「回答」；含糊应一声、反问、说别的事、讲自己的情绪，都算「换了话头」。\n'
    + '- 是回答：pick 填那一问的编号，value 填他那句话里的答案要点（不超过十二个字，用他自己的词，别加解释）。\n'
    + '- 换了话头：pick 填 0，value 留空。\n'
    + '- 别为了接上话而硬认。认错了会把他的新话吞掉。\n\n'
    + '只输出 JSON：{"pick": 1, "value": "偏动手实践", "why": "不超过二十个字的理由"}';

  let j = null;
  try {
    const raw = await llm.chat(
      [
        { role: 'system', content: '你只输出 JSON 对象，不输出任何多余文字。' },
        { role: 'user', content: ask }
      ],
      {
        json: true, temperature: 0, maxTokens: 160,
        timeout: (opt && opt.timeout) || 2200, fast: true
      }
    );
    j = llm.parseJSON(raw);
  } catch (e) {
    // 判定不是主线：超时、网关不认 JSON 都不该让这一轮受影响
    return null;
  }
  if (!j) return null;

  const pick = Number(j.pick);
  const why = String(j.why || '').slice(0, 40);
  if (pick >= 1 && pick <= list.length) {
    /*
     * value 是他那句话里的答案要点（模型摘的，≤12 字）。
     * 交付物模板会把它拼进句子里（"按 X 方向给你"），所以不能拿整句话去填——
     * 「主要是力量训练，一周去三次方向」这种读起来像复读半个句子。
     */
    const value = String(j.value || '').trim().slice(0, 16);
    return { probe: list[pick - 1], answer: value || t, said: t, why };
  }
  // 0 或者给了个乱七八糟的数：都按"换了话头"算——宁可不认
  return { miss: list[list.length - 1], why };
}

module.exports = { judge, FRESH, MAX_LEN };
