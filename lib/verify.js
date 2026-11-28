'use strict';
/**
 * verify —— 解题的"复核"环节
 *
 * 为什么需要：模型写解答时是一口气写下来的，长题、多步变形、矩阵，
 * 中途错一位，后面全跟着错，而它自己读一遍还觉得挺顺。
 *
 * 这里做三件事：
 *   1. audit()   —— 用 mathkit 把答案里所有能算的等式**真算一遍**（不信模型的嘴）
 *   2. review    —— 让模型**先独立重算**，再回头逐步核对，只交结构化结论（温度 0）
 *   3. merge()   —— 三路证据合成一个判定：ok / fixed / unsure / none
 *
 * 一条底线：**宁说"没验住"，不说"没问题"**。判不出来就标 unsure，
 * 不能拿"看起来对"冒充"算过对"。
 */
const mathkit = require('./mathkit');

/* ────────────────────────── 答案抽取 ────────────────────────── */

const ANSWER_MARK = /^[\s>*\-]*(?:\*\*)?\s*(?:最终答案|正确答案|答案|答)\s*(?:\*\*)?\s*[:：]\s*(.*)$/;

/** 把一行答案洗成可比较的样子：去装饰、去句末标点、压空白 */
function normalizeAnswer(s) {
  let t = String(s == null ? '' : s).trim();
  // 只剥引用符与列表符；**不能**顺手吞掉负号（-25 是答案，不是列表项）
  t = t.replace(/^>\s*/, '').replace(/^[-*+]\s+/, '');
  t = t.replace(/\*\*|__/g, '');
  t = t.replace(/\\boxed\s*\{([^{}]*)\}/g, '$1');
  t = t.replace(/\$+/g, '');
  t = t.replace(/^[：:，,。；;\s]+/, '');
  t = t.replace(/[，,。；;：:\s]+$/, '');
  t = t.replace(/\s+/g, ' ');
  return t.slice(0, 160);
}

/**
 * 从整段回答里取"他到底给了个什么答案"
 * 取**最后一次**出现的那条——模型常在中途说"答案是…"，末尾再定稿一次。
 */
function extractAnswer(text) {
  const src = String(text || '');
  const lines = src.split(/\r?\n/);
  let hit = null;
  for (const line of lines) {
    const m = line.match(ANSWER_MARK);
    if (m && m[1].trim()) hit = m[1];
  }
  if (hit) return { answer: normalizeAnswer(hit), raw: hit.trim(), from: 'mark' };
  // 没有"答案："这行，退而求其次找 \boxed{} 或正文最后推出的那个数
  const boxed = lastBoxed(src);
  const boxedAt = boxed ? src.lastIndexOf('\\boxed') : -1;
  const tail = tailValue(src);
  if (boxed && (!tail || boxedAt > tail.at)) {
    return { answer: normalizeAnswer(boxed), raw: boxed, from: 'boxed' };
  }
  if (tail) return { answer: normalizeAnswer(tail.value), raw: tail.value, from: 'tail' };
  if (boxed) return { answer: normalizeAnswer(boxed), raw: boxed, from: 'boxed' };
  return { answer: '', raw: '', from: 'none' };
}

/** 取最后一个 \boxed{…} 的内容（里面可能还嵌花括号，要配平） */
function lastBoxed(src) {
  const s = String(src || '');
  let from = 0, found = null;
  for (;;) {
    const i = s.indexOf('\\boxed', from);
    if (i < 0) break;
    let j = i + 6;
    while (s[j] === ' ' || s[j] === '\t') j++;
    if (s[j] !== '{') { from = j; continue; }
    let depth = 0, end = -1;
    for (let k = j; k < s.length; k++) {
      if (s[k] === '\\') { k++; continue; }
      if (s[k] === '{') depth++;
      else if (s[k] === '}') { depth--; if (!depth) { end = k; break; } }
    }
    if (end < 0) break;
    found = s.slice(j + 1, end);
    from = end + 1;
  }
  return found;
}

/* ─────────────────── 答案唯一性：一份解答只留一个答案 ─────────────────── */
/*
 * 最常出的事不是"算错"，是"改了口却没收回去"：
 * 开头先报一个答案，推到后面发现不对、重新算出一个，末尾那个是对的，
 * 开头那句却留在原地。复核再准也没用——它抓的是"答案行"，而正文里
 * 那个更靠后的结果根本没被当成答案。
 *
 * 所以复核之前先做一次归位：
 *   1. 找出所有答案行（行首"答案："）
 *   2. 看答案行之后正文最后推出的数；两者不一致，以正文的为准（那是他真正算出来的）
 *   3. 删掉所有答案行，在末尾补唯一一条
 * 值改没改、从什么改到什么，都如实报出去，不偷偷改。
 */

const TAIL_STRONG = /答案|乘积|结果|所以|因此|故|综上|总之|即|一共|合计|总和|最后/;
/* 行末那个"= 数字"，允许 \mathbf{} / \boxed{} / $…$ / \(…\) 的包装与句末标点 */
const EQ_TAIL = /=\s*\$?\s*(?:\\mathbf|\\mathrm|\\boxed|\\text)?\s*\{?\s*(-?\d+(?:\.\d+)?)\s*\}?\s*(?:\\\)|\\\]|\$)?\s*[。.．，,；;、)）]?\s*$/;

/** 小问标号：（1）/ 第2问 / ① —— 只在答案行自己或紧邻的短行上认 */
const SUB_HEAD = /^(?:第\s*)?([1-9]|[①②③④⑤⑥⑦⑧⑨])\s*(?:小?问|题|小题)?\s*[）).、:：]/;

function subLabel(line) {
  const t = String(line || '').trim().replace(/^[>*#\-]+\s*/, '');
  let m = t.match(/^[（(]\s*([1-9]|[①②③④⑤⑥⑦⑧⑨])\s*[）)]/);
  if (m) return m[1];
  m = t.match(SUB_HEAD);
  if (m) return m[1];
  const v = t.replace(ANSWER_MARK, '$1').trim();
  const m2 = v.match(/^[（(]\s*([1-9])\s*[）)]/);
  return m2 ? m2[1] : '';
}

/** 这一行是不是"答案：…"（允许小问标号在前面：（1）答案：3） */
function answerLineOf(line) {
  const t = String(line || '');
  const m = t.match(ANSWER_MARK);
  if (m && m[1].trim()) return { value: normalizeAnswer(m[1]), label: subLabel(t) };
  const stripped = t.replace(/^[\s>*#\-]*[（(]\s*([1-9])\s*[）)]\s*/, '');
  const m2 = stripped.match(ANSWER_MARK);
  if (m2 && m2[1].trim()) return { value: normalizeAnswer(m2[1]), label: subLabel(t) };
  return null;
}

/** 所有"答案行"：起止位置、值、小问标号 */
function answerLines(text) {
  const s = String(text || '');
  const out = [];
  let start = 0;
  for (;;) {
    let nl = s.indexOf('\n', start);
    if (nl < 0) nl = s.length;
    const line = s.slice(start, nl).replace(/\r$/, '');
    const hit = answerLineOf(line);
    if (hit) out.push({ start, end: nl, value: hit.value, label: hit.label, line });
    if (nl >= s.length) break;
    start = nl + 1;
  }
  return out;
}

/** 这一行上面最近的一个标题，是不是"答案"那一段 */
function inAnswerSection(src, at) {
  const lines = String(src || '').slice(0, at).split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (/^#{1,6}\s*/.test(l)) return /答案/.test(l);
  }
  return false;
}

/** 纯数值（允许 1/2）：只有这种才敢拿来互相替换 */
function isNum(s) {
  return /^-?(?:\d+(?:\.\d+)?|\d+\/\d+)$/.test(String(s || '').replace(/\s+/g, ''));
}

/**
 * 正文里最后一条"以数字收尾"的等式——那是他真正算到最后的东西。
 * 不数第几行：解答末尾常常还跟着"验算/易错点"，真正的结果在倒数第五六行很常见。
 * 但跳过"易错点/反例"那类行：那里的数多半是举例，不是结论。
 */
function tailValue(text) {
  const s = String(text || '');
  const lines = s.split(/\r?\n/);
  let cand = null;
  let at = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed && !/易错|注意|不要|错误|反例|误以为|别把/.test(trimmed)) {
      const m = trimmed.match(EQ_TAIL);
      if (m) {
        cand = {
          value: m[1],
          at: at + line.length,
          line: trimmed.slice(0, 120),
          strong: TAIL_STRONG.test(trimmed)
        };
      }
    }
    at += line.length + 1;
  }
  return cand;
}

/**
 * 答案归位：删掉所有答案行，末尾补唯一一条。
 * 值什么时候会改：答案行之后正文又算出一个**纯数值**、且与答案行不同——
 * 说明他后面改了主意却没有回去改开头，这时候以正文末尾为准。
 * 小问各自一行答案的，是合法结构，不动。
 */
function unifyAnswer(text) {
  const src = String(text || '');
  const marks = answerLines(src);
  if (!marks.length) return { text: src, changed: false, value: '', dropped: 0 };

  if (marks.length >= 2) {
    const labels = marks.map(m => m.label);
    if (labels.every(Boolean) && new Set(labels).size === marks.length) {
      return { text: src, changed: false, multi: true, values: marks.map(m => m.value), dropped: 0 };
    }
  }

  const keep = marks[marks.length - 1];
  const after = src.slice(keep.end);
  const tv = tailValue(after);

  let value = keep.value;
  let corrected = false;
  if (tv && isNum(value) && isNum(tv.value) && !sameAnswer(tv.value, value)) {
    value = tv.value;
    corrected = true;
  }

  // 本来就在最后、值也没变、而且只有这一处：不用动
  if (!after.trim() && !corrected && marks.length === 1) {
    return { text: src, changed: false, value, dropped: 0 };
  }
  // 正规的「## 答案」段（虽然后面还有易错点）不搬家：搬了会把段落结构拆散
  if (!corrected && marks.length === 1 && inAnswerSection(src, keep.start)) {
    return { text: src, changed: false, value, dropped: 0 };
  }

  const drop = new Set(marks.map(m => m.start));
  const lines = [];
  let start = 0;
  for (;;) {
    let nl = src.indexOf('\n', start);
    if (nl < 0) nl = src.length;
    if (!drop.has(start)) lines.push(src.slice(start, nl).replace(/\r$/, ''));
    if (nl >= src.length) break;
    start = nl + 1;
  }
  const body = lines.join('\n')
    .replace(/[ \t]+$/gm, '')
    // 答案段被整体搬走后，别留一个空标题在那儿
    .replace(/^#{1,6}\s*答案[^\n]*\n+(?=#{1,6}\s|$)/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');

  return {
    text: (body ? body + '\n\n' : '') + '> 答案：' + value,
    changed: true,
    value,
    from: marks.map(m => m.value).join(' / '),
    corrected,
    dropped: marks.length
  };
}

/** 一句话里像不像"给出了一个答案"（防止把"这个答案是不是对的"当成答案主张） */
function looksLikeAnswer(v) {
  const t = String(v || '').trim();
  if (!t) return false;
  if (/^(不|没|否|非|是|对|错|应该|可能)/.test(t)) return false;
  return /^[-+±]?\d|^\\|^\(|^\$|^[A-Za-z]\s*[=≈≠<>]|^(不存在|无解|不能|无法|证毕)/.test(t);
}

/**
 * 同一份解答里有没有"打架的答案"：答案行 + 正文里的"答案是/答案为"。
 * 小问各自有标号且互不相同 → 合法的多问，不算打架。
 */
function conflictOf(text) {
  const s = String(text || '');
  const lineClaims = answerLines(s);
  const items = lineClaims.map(m => ({
    value: m.value, label: m.label, at: m.start, kind: 'line', end: m.end
  }));
  const re = /(?:所以|因此|故|综上|总之)?\s*答案(?:应该)?\s*(?:是|为|[:：])\s*[:：]?\s*([^\n。；;！!]{1,60})/g;
  let m;
  while ((m = re.exec(s))) {
    // 落在答案行里的，上面已经收过了，别收第二遍（会把"小问各自一行"判成打架）
    if (items.some(x => m.index >= x.at && m.index <= x.end)) continue;
    const v = normalizeAnswer(m[1]);
    if (v && looksLikeAnswer(v)) items.push({ value: v, label: '', at: m.index, kind: 'inline', end: m.index });
  }
  const labelled = items.filter(x => x.label);  const multi = labelled.length >= 2 && labelled.length === items.length &&
    new Set(labelled.map(x => x.label)).size === labelled.length;
  const values = [];
  for (const it of items) if (!values.some(v => sameAnswer(v, it.value))) values.push(it.value);
  return { conflict: !multi && values.length > 1, multi, values, items };
}

function numbersOf(s) {
  const t = String(s || '').replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)');
  const out = [];
  const re = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  let m;
  while ((m = re.exec(t))) out.push(parseFloat(m[0]));
  return out;
}

/** 两个答案是不是同一个（先整体求值比数，再比归一字符串，最后比数字串） */
function sameAnswer(a, b) {
  const A = normalizeAnswer(a), B = normalizeAnswer(b);
  if (!A || !B) return false;
  // 能算就先算：\frac{1}{2} 与 0.5 是同一个答案
  const ea = mathkit.evalExpr(A), eb = mathkit.evalExpr(B);
  if (ea.ok && eb.ok) {
    return Math.abs(ea.value - eb.value) <= 1e-6 * Math.max(1, Math.abs(ea.value), Math.abs(eb.value));
  }
  const squash = s => s.replace(/[\s\\*$_`{}\[\]]/g, '').replace(/[，,。；;]/g, '').replace(/≈|约等于|约/g, '').toLowerCase();
  if (squash(A) === squash(B)) return true;
  const na = numbersOf(A), nb = numbersOf(B);
  if (na.length && na.length === nb.length &&
    na.every((v, i) => Math.abs(v - nb[i]) <= 1e-9 * Math.max(1, Math.abs(v)))) return true;
  return false;
}

/* ────────────────────────── 本地算术审计 ────────────────────────── */

/** 把 scan 的结果整理成人话 + 给提示词用的紧凑块 */
function audit(text) {
  let raw;
  try {
    raw = mathkit.scan(text);
  } catch (e) {
    return { total: 0, pass: 0, fail: 0, skip: 0, hardFail: 0, softFail: 0, failures: [], error: e.message };
  }
  const failures = (raw.fails || []).map(f => ({ eq: f.eq, detail: f.detail, hard: f.hard !== false }));
  return {
    total: raw.total,
    pass: raw.pass,
    fail: raw.fail,
    skip: raw.skip,
    // 硬错：纯数字都算不对，一定有问题。软错：含变量的式子对不上，可能只是写法差异
    hardFail: raw.hardFail || 0,
    softFail: raw.softFail || 0,
    failures,
    passes: (raw.checked || []).filter(c => c.status === 'pass').map(c => c.eq).slice(0, 12)
  };
}

/** 给复核提示词看的审计摘要（几行，不塞满 token） */
function auditBrief(a) {
  if (!a || !a.total) return '机器这次没能从解答里抽出可计算的等式（可能全是符号推导或矩阵记号）。';
  const head = `共查 ${a.total} 条等式：通过 ${a.pass}、不成立 ${a.fail}、算不了 ${a.skip}。`;
  if (!a.fail) return head;
  const hard = (a.failures || []).filter(f => f.hard);
  const soft = (a.failures || []).filter(f => !f.hard);
  let out = head;
  if (hard.length) {
    out += '\n**确定算错的**（纯数字，代进去就对不上）：\n'
      + hard.map(f => `- ${f.eq}\n  ${f.detail}`).join('\n');
  }
  if (soft.length) {
    out += '\n**对不上的代入式**（可能只是把已知量代进去了，未必真错，请你判断）：\n'
      + soft.map(f => `- ${f.eq}\n  ${f.detail}`).join('\n');
  }
  return out;
}

/* ────────────────────────── 复核提示词 ────────────────────────── */

/**
 * 复核：先独立重算，再逐步对照。刻意不提"请检查是否正确"这类空话，
 * 而是给动作顺序——模型按动作走，比按形容词走靠谱。
 */
function reviewPrompt(opts) {
  const o = opts || {};
  const question = String(o.question || '').slice(0, 4000);
  const draft = String(o.draft || '').slice(0, 12000);
  const a = o.audit || null;

  return `你是阅卷人，不是写手。下面这道题已经有一份写好的解答，你的唯一任务是判断它**对不对**，并给出正确的最终答案。

【题目】
${question || '（题目在解答里）'}

【待复核的解答】
${draft || '（空）'}

【机器先算过一遍】
${auditBrief(a)}
注意：机器只认纯算术与恒等式，抓不住"用错定理""条件漏了""答非所问"这类错。它报"算不了"不代表对。

【按这个顺序做，不许跳步】
1. **先别看解答**，把题目重新读一遍，自己在心里完整算一遍，得到你自己的答案。
2. 再把那份解答从头到尾逐步核对，重点看四处：
   - 已知条件有没有漏（定义域、范围、正负、单位、互异、非零）；
   - 每步变形是否等价（两边同乘/同除的东西能不能为零，平方有没有增根）；
   - 用的定理/公式前提是否满足；
   - 最后一步有没有回答"所求"（求的是值、范围、还是证明）。
   另外单看一件事：**这份解答里有没有出现过两个不同的最终答案**（开头报一个、结尾又改口，或者正文里另说一个）。有，就算题面是同一问，也判 wrong，并在 issues 里写明哪一处要删掉。
3. 验算：把答案代回原题/原式；或者换一种方法再算一遍。
4. 只输出一个 JSON 对象，不要任何解释文字、不要代码围栏。

【JSON 格式】
{
  "answer": "你自己算出的最终答案（只写结果本身，能化简就化简）",
  "verdict": "correct" | "wrong" | "uncertain",
  "issues": [
    { "where": "第几步 / 哪一句", "what": "错在哪", "fix": "应该改成什么", "machine_false_alarm": false }
  ],
  "checks": [
    { "name": "代回原式", "pass": true, "detail": "左边=…，右边=…" }
  ],
  "confidence": 0.0
}

【判定规则】
- answer 必须是**你独立算出来的**，不许照抄待复核解答里的答案。
- verdict=wrong 时，issues 里必须写清错在第几步、正确值是多少；只有"感觉不对"不算。
- 机器报的不成立项，如果你确认是机器不认某个记号（比如把矩阵行列式当成了未知量），把那一条 issue 的 machine_false_alarm 设为 true，并在 what 里说明。
- 题目缺数据、有歧义、或你自己也算不出来：verdict=uncertain，在 issues 里写清缺什么，不要硬判。
- confidence 是你对 verdict 的把握，0 到 1。`;
}

/** 重写：带着"错在哪"回去重做，产出可以直接交的完整解答 */
function rewritePrompt(opts) {
  const o = opts || {};
  const question = String(o.question || '').slice(0, 4000);
  const draft = String(o.draft || '').slice(0, 10000);
  const review = o.review || {};
  const a = o.audit || null;
  const format = String(o.format || '').trim();

  const issueText = (review.issues || []).filter(x => x && (x.what || x.fix))
    .map((x, i) => `${i + 1}. ${x.where ? '【' + x.where + '】' : ''}${x.what || ''}${x.fix ? ' → ' + x.fix : ''}`)
    .join('\n');

  return `你刚才那份解答被复核出问题了。现在**重做一遍**，交一份能直接抄的。

【题目】
${question || '（见下）'}

【原来那份（有错，别照抄）】
${draft || '（空）'}

【复核意见：必须逐条改掉】
${issueText || '（复核没给出具体条目，但结论是原答案不正确）'}

【机器算出来的硬错误】
${a && a.fail ? a.failures.map(f => `- ${f.eq}：${f.detail}`).join('\n') : '（无）'}

【复核者独立算出的答案】
${review.answer ? review.answer : '（复核者未给出，你自己算）'}

【这一遍的要求】
- 从头推，不要在原稿上打补丁；原稿里错的步骤整段换掉，不要留着再"解释一下"。
- 每一步只做一次等价变形，写清"做了什么 + 凭什么"。
- 每个数字、每个等号都要能算得上；拿不准就重算一遍再写。
- **整份只能出现一个答案，而且必须在最后一行**。开头、中间都不许再写"答案是…"；原稿里那个被推翻的数一句话都不要留，也不要用"修正为"的方式并排摆两个。
- 最终答案单独一行，写成：\`> 答案：<结果>\`（这一行是给程序抓的，格式必须一字不差）。
- 除了答案行，其余照常分节写，不要输出 JSON，不要提"复核""机器"这些字。

${format ? '【版式】\n' + format : ''}`;
}

/* ────────────────────────── 解析与合并 ────────────────────────── */

function parseReview(raw) {
  const j = typeof raw === 'object' && raw ? raw : null;
  if (j) return normalizeReview(j);
  let s = String(raw || '').trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    return normalizeReview(JSON.parse(s.slice(a, b + 1)));
  } catch (e) {
    return null;
  }
}

function normalizeReview(j) {
  const verdictRaw = String(j.verdict || j.result || '').toLowerCase();
  const verdict = /wrong|bad|incorrect|错|不对|有误/.test(verdictRaw) ? 'wrong'
    : /correct|ok|right|对|无误|正确/.test(verdictRaw) ? 'correct'
      : 'uncertain';
  const issues = (Array.isArray(j.issues) ? j.issues : []).slice(0, 8).map(x => ({
    where: String((x && (x.where || x.step)) || '').slice(0, 60),
    what: String((x && (x.what || x.issue || x.detail)) || '').slice(0, 300),
    fix: String((x && (x.fix || x.correct)) || '').slice(0, 300),
    falseAlarm: !!(x && x.machine_false_alarm)
  })).filter(x => x.what || x.fix);
  const checks = (Array.isArray(j.checks) ? j.checks : []).slice(0, 8).map(x => ({
    name: String((x && x.name) || '').slice(0, 60),
    pass: !!(x && (x.pass === true || x.pass === 'true' || x.ok === true || x.result === 'pass')),
    detail: String((x && x.detail) || '').slice(0, 200)
  })).filter(x => x.name);
  const conf = Number(j.confidence);
  return {
    answer: normalizeAnswer(j.answer || ''),
    rawAnswer: String(j.answer || '').slice(0, 200),
    verdict,
    issues,
    checks,
    confidence: Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0.6
  };
}

/**
 * 三路证据取一个结论：
 *   audit（本地真算）· review（独立重算）· draft（原答案里的"答案："行）
 *
 * status:
 *   ok        —— 验住了：本地算术全过，且复核独立答案与原答案一致
 *   fixed     —— 复核判错（或答案不一致），已重写
 *   unsure    —— 判不出来（模型说不确定 / 没抽到答案 / 复核失败）
 *   none      —— 没做复核（本地模式、非解题模块）
 */
function merge(opts) {
  const o = opts || {};
  const auditRes = o.audit || null;
  const review = o.review || null;
  const draftAnswer = normalizeAnswer(o.draftAnswer || '');
  // 同一份解答里出现互不相同的答案：这本身就是错，不用等复核
  const conflict = !!(o.conflict && o.conflict.conflict);
  const conflictValues = (o.conflict && o.conflict.values) || [];
  const unified = o.unified || null;

  // 只有"纯数字都算不对"才算硬错；含变量的对不上交给复核模型判断
  const hardFail = !!(auditRes && (auditRes.hardFail || 0) > 0);
  const reviewWrong = !!(review && review.verdict === 'wrong');
  const reviewOk = !!(review && review.verdict === 'correct');
  const answerMismatch = !!(review && review.answer && draftAnswer && !sameAnswer(review.answer, draftAnswer));

  let status = 'unsure';
  if (hardFail || reviewWrong || conflict) status = 'bad';
  else if (reviewOk && !answerMismatch) status = 'ok';
  else if (reviewOk && answerMismatch) status = 'bad';
  else status = 'unsure';

  const issues = review ? review.issues.filter(x => !x.falseAlarm) : [];
  if (conflict) {
    issues.unshift({
      where: '整份解答',
      what: '同一道题前后给了不同的答案：' + conflictValues.join(' / '),
      fix: '只保留一个答案；正文里对不上的那一处也要改掉，不要另起"修正"把旧答案留在上面'
    });
  }

  return {
    status,
    answer: (review && review.answer) || draftAnswer || '',
    draftAnswer,
    reviewAnswer: (review && review.answer) || '',
    answerMismatch,
    conflict,
    conflictValues,
    unified,
    verdict: review ? review.verdict : 'none',
    confidence: review ? review.confidence : 0,
    issues,
    checks: review ? review.checks : [],
    local: auditRes ? {
      total: auditRes.total, pass: auditRes.pass, fail: auditRes.fail, skip: auditRes.skip,
      hardFail: auditRes.hardFail || 0, softFail: auditRes.softFail || 0,
      failures: auditRes.failures
    } : null
  };
}

/** 给前端的一句话（落到验算卡标题上） */
function headline(v) {
  if (!v) return '';
  if (v.status === 'ok') {
    return v.answer ? '复核通过 · 答案 ' + v.answer : '复核通过';
  }
  if (v.status === 'bad') {
    if (v.conflict) return '同一份解答里出现了不同答案';
    return v.answerMismatch ? '复核发现答案不一致' : '复核发现错误';
  }
  if (v.status === 'fixed') return '已按复核意见重写';
  return '未能完成复核';
}

module.exports = {
  extractAnswer, normalizeAnswer, sameAnswer, numbersOf,
  answerLines, tailValue, unifyAnswer, conflictOf, isNum, subLabel,
  audit, auditBrief, reviewPrompt, rewritePrompt,
  parseReview, normalizeReview, merge, headline
};
