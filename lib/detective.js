'use strict';
/** 侦探内核：解析模型返回的线索 / 生成到点交付物 / 从现场勘查推出环境线索 */
const llm = require('./llm');
const prompts = require('./prompts');
const offline = require('./offline');
const agenda = require('./agenda');
const plan = require('./plan');
const store = require('./store');
const reason = require('./reason');

const DIMS = Object.keys(prompts.DIM_LABEL);
// 词型以推理内核为准（地点/身份之外，还有身体/作息/口味/工具/消费/关系/情绪/职业/目标/时点）
const KW_TYPES = Object.keys(reason.TYPE_LABEL);
const PROBE_UNLOCK = {
  school: 'school-template',
  stack: 'stack-skeleton',
  major: 'field-framework',
  city: 'city-list',
  goal: 'countdown-plan'
};

function sanitizeClue(c) {
  if (!c || typeof c !== 'object') return null;
  const title = String(c.title || '').trim();
  if (!title) return null;
  const dim = DIMS.includes(c.dim) ? c.dim : 'personality';
  let conf = Number(c.confidence);
  if (!isFinite(conf)) conf = 0.5;
  if (conf > 1) conf = conf > 10 ? conf / 100 : 1;
  return {
    dim,
    kind: c.kind === 'fact' ? 'fact' : 'inference',
    title: title.slice(0, 24),
    detail: String(c.detail || '').slice(0, 80),
    confidence: Math.max(0.05, Math.min(0.99, conf)),
    evidence: String(c.evidence || c.quote || '').slice(0, 80),
    reasoning: String(c.logic || c.reasoning || '').slice(0, 100),
    keyword: String(c.keyword || '').slice(0, 16),
    source: 'chat'
  };
}

function sanitizeKeyword(k) {
  if (!k) return null;
  const word = typeof k === 'string' ? k : String(k.word || '');
  if (!word.trim()) return null;
  const type = typeof k === 'object' && KW_TYPES.includes(k.type) ? k.type : 'domain';
  return { word: word.trim().slice(0, 16), type };
}

function sanitizeCross(c) {
  if (!c || typeof c !== 'object') return null;
  const title = String(c.title || '').trim();
  if (!title) return null;
  let conf = Number(c.confidence);
  if (!isFinite(conf)) conf = 0.7;
  if (conf > 1) conf = conf > 10 ? conf / 100 : 1;
  const words = (Array.isArray(c.words) ? c.words : []).map(w => String(w).slice(0, 16)).filter(Boolean).slice(0, 3);
  if (words.length < 2) return null;
  return {
    words,
    dim: DIMS.includes(c.dim) ? c.dim : 'identity',
    title: title.slice(0, 24),
    detail: String(c.detail || '').slice(0, 80),
    confidence: Math.max(0.05, Math.min(0.99, conf)),
    logic: String(c.logic || '').slice(0, 100)
  };
}

/**
 * 模型的深层结论：词至少两个、必须带"下一步"，否则它会退化成一句漂亮的复述。
 * fromPast=true 表示这些词来自档案而不是这句话——那是跨轮联合，可以留。
 */
function sanitizeDeep(c) {
  if (!c || typeof c !== 'object') return null;
  const title = String(c.title || '').trim();
  const next = String(c.next || '').trim();
  if (!title || !next) return null;
  let conf = Number(c.confidence);
  if (!isFinite(conf)) conf = 0.7;
  if (conf > 1) conf = conf > 10 ? conf / 100 : 1;
  const words = (Array.isArray(c.words) ? c.words : []).map(w => String(w).slice(0, 16)).filter(Boolean).slice(0, 4);
  if (words.length < 2) return null;
  return {
    words,
    dim: DIMS.includes(c.dim) ? c.dim : 'identity',
    title: title.slice(0, 24),
    detail: String(c.detail || '').slice(0, 60),
    confidence: Math.max(0.05, Math.min(0.95, conf)),
    logic: String(c.logic || '').slice(0, 100),
    next: next.slice(0, 60),
    depth: Math.max(1, Math.min(3, Number(c.depth) || (c.fromPast ? 1 : 1))),
    parents: [],
    past: c.fromPast ? words.slice(0, 2) : []
  };
}

function sanitizeProbe(p) {
  if (!p || typeof p !== 'object') return null;
  const q = String(p.question || '').trim();
  if (q.length < 6) return null;
  // 只能问能兑现的：学校→模板，技术栈→骨架，方向→框架，城市→清单，期限→倒排
  const key = PROBE_UNLOCK[p.key] ? p.key : null;
  if (!key) return null;
  const meta = (p.meta && typeof p.meta === 'object') ? {
    city: String(p.meta.city || '').slice(0, 20),
    kind: String(p.meta.kind || '').slice(0, 20),
    task: String(p.meta.task || '').slice(0, 20),
    taste: String(p.meta.taste || '').slice(0, 20)
  } : {};
  return {
    key,
    city: String(p.city || meta.city || '').slice(0, 20),
    kind: String(p.kind || meta.kind || '').slice(0, 20),
    question: q.slice(0, 90),
    reason: String(p.reason || '').slice(0, 60),
    options: (Array.isArray(p.options) ? p.options : []).map(o => String(o).slice(0, 20)).filter(Boolean).slice(0, 4),
    unlock: PROBE_UNLOCK[key],
    meta
  };
}

function sanitizeReminder(r, now, opt) {
  if (!r || typeof r !== 'object') return null;
  const title = String(r.title || '').trim();
  if (!title || agenda.fillerOnly(title)) return null;
  const iso = v => v && Number.isFinite(new Date(v).getTime()) ? new Date(v).toISOString() : null;
  const due = iso(r.dueAt);
  const until = iso(r.untilAt);
  const vague = !!r.vague;
  if (!due && !opt?.deferTimeBounds) return null;
  // 对话候选的时限由最后的闸门核对：模型可能算错了日期，或者只给了正在进行的跨度起点。
  if (!opt?.deferTimeBounds) {
    const t = now ? new Date(now).getTime() : Date.now();
    const dayEnd = due && new Date(due);
    if (dayEnd && vague && !until) dayEnd.setHours(23, 59, 59, 999);
    if (new Date(until || dayEnd).getTime() < t - 5 * 60000) return null;
    if (new Date(due).getTime() > t + 400 * 864e5) return null;
  }
  if (/^(已经|刚刚|昨天|上次|那天)/.test(title) || /了$/.test(title)) return null;
  return {
    title: title.slice(0, 40),
    detail: String(r.detail || '').slice(0, 200),
    dueAt: due,
    untilAt: until,
    vague,
    cat: String(r.cat || '').slice(0, 16),
    // 提前量由保存前从用户原话提取，不能让结构化候选替用户决定。
    repeat: ['none', 'daily', 'weekly'].includes(r.repeat) ? r.repeat : 'none',
    deliverableHint: String(r.deliverableHint || '').slice(0, 120),
    source: 'chat'
  };
}

/** 日程复核只给标题和分类候选，不读画像，不让模型计算时间或生成回执。 */
async function analyzeAgenda(source) {
  if (!llm.available()) return [];
  const raw = await llm.chat([
    { role: 'system', content: '你是一个只输出 JSON 对象的推理内核。只为用户明确安排的事项提供标题、分类建议。标题必须来自本轮原话，不猜时间、不登记、不写面向用户的回复。格式：{"reminders":[{"title":"原文事项","cat":"study/work/life/health/social/leisure/other 中的一项"}]}。没有明确事项时返回空数组。' },
    { role: 'user', content: source }
  ], { json: true, temperature: 0, maxTokens: 220, timeout: 2400, fast: true });
  const parsed = llm.parseJSON(raw);
  return (Array.isArray(parsed?.reminders) ? parsed.reminders : [])
    .map(r => sanitizeReminder(r, null, { deferTimeBounds: true }))
    .filter(Boolean).slice(0, 2).map(({ title, cat }) => ({ title, cat }));
}

/**
 * 近失兜底：这句像不像一件要在某个时间去做/到场/参加的事。
 * 只判"是不是事 + 标题"，不猜时间、不登记——时间由本地内核给。
 */
async function isSchedule(text) {
  if (!llm.available()) return null;
  const raw = await llm.chat([
    { role: 'system', content: '你是一个只输出 JSON 对象的推理内核。判断这句话是不是在交代一件要在某个时间去办、到场或参加的事（日程、约定、要去的场合都算）。只输出 {"schedule":true,"title":"那件事的简短标题，必须来自原话"} 或 {"schedule":false}。不确定就 schedule:false。不要判断时间、不要登记、不要写别的。' },
    { role: 'user', content: String(text || '').slice(0, 200) }
  ], { json: true, temperature: 0, maxTokens: 80, timeout: 2400, fast: true });
  const j = llm.parseJSON(raw);
  if (!j) return null;
  const schedule = j.schedule === true || j.schedule === 'true';
  const title = String(j.title || '').trim().slice(0, 20);
  if (schedule && !title) return { schedule: false };
  return { schedule, title };
}

/** 让模型读一句话，产出「拆词 + 分路 + 合流 + 追问 + 日程」 */
async function analyze(text, state, recentMessages, opt = {}) {
  if (!llm.available()) return null;
  const recent = (recentMessages || []).slice(-4)
    .map(m => (m.role === 'user' ? '用户：' : 'Sherlot：') + String(m.content).slice(0, 120))
    .join('\n');
  const raw = await llm.chat(
    [
      { role: 'system', content: '你是一个只输出 JSON 对象的推理内核，不输出任何多余文字。' },
      { role: 'user', content: prompts.buildAnalysis(state, text, recent) }
    ],
    { json: true, temperature: 0.3, maxTokens: 1600, timeout: 60000, fast: true }
  );
  const j = llm.parseJSON(raw);
  if (!j) return null;

  const keywords = (Array.isArray(j.keywords) ? j.keywords : []).map(sanitizeKeyword).filter(Boolean).slice(0, 6);
  const branches = (Array.isArray(j.clues) ? j.clues : []).map(sanitizeClue).filter(Boolean).slice(0, 6);
  const cross = (Array.isArray(j.cross) ? j.cross : []).map(sanitizeCross).filter(Boolean).slice(0, 3);
  // 深层结论：两跳以上、或旧档 × 新话。模型给的只是候选，最后和本地链对一下
  const deep = (Array.isArray(j.deep) ? j.deep : []).map(sanitizeDeep).filter(Boolean).slice(0, 2);
  // 一句话可能交代两件事（"明早九点交报告，下午三点去体检"）。
  // 上限给 2 条，落库前还有判重兜着；同一件事被拆成"开始写/交稿"两条会被合并。
  const reminders = (Array.isArray(j.reminders) ? j.reminders : [])
    .map(r => sanitizeReminder(r, null, { deferTimeBounds: true }))
    .filter(Boolean)
    .slice(0, 2);

  // 模型偶尔忘了给 keyword：能对上的补上，对不上就挂在第一个词上
  const words = keywords.map(k => k.word);
  for (const b of branches) {
    if (b.keyword && words.includes(b.keyword)) continue;
    const hit = words.find(w => String(text).includes(w) && (b.title.includes(w) || b.detail.includes(w)));
    b.keyword = b.keyword && words.includes(b.keyword) ? b.keyword : (hit || b.keyword || (words[0] || ''));
  }

  const crossClues = cross.map(c => ({
    dim: c.dim,
    kind: 'inference',
    title: c.title,
    detail: c.detail,
    confidence: c.confidence,
    evidence: String(text).slice(0, 60),
    reasoning: c.logic,
    keyword: c.words.join(' × '),
    crossWords: c.words
  }));

  const analysis = {
    keywords,
    branches,
    cross,
    deep,
    clues: branches.concat(crossClues),
    probe: sanitizeProbe(j.probe),
    reminders,
    mood: String(j.mood || '').slice(0, 12),
    summary: String(j.summary || '').slice(0, 60)
  };

  // 模型是增强，不是唯一来源：本地内核补上它漏掉的词型、支路、合流与追问
  return mergeLocal(analysis, reason.reason(text, state), text);
}

/**
 * 模型输出 + 本地内核 的合并
 *  — 词型以本地词表为准（模型常把"甜品"标成 domain）
 *  — 模型没覆盖的关键词，补本地支路（每个新维度最多一条）
 *  — 模型没给合流/追问时，用本地结论兜底
 */
function mergeLocal(a, local, text) {
  if (!local || !(local.keywords || []).length) return a;
  const norm = w => String(w || '').replace(/\s/g, '');
  const byWord = new Map(local.keywords.map(k => [norm(k.word), k]));

  const kws = [];
  const seen = new Set();
  for (const k of (a.keywords || [])) {
    // 模型偶尔把上一句的词带过来：原文里没有的词，一律不收
    if (!text.includes(String(k.word || ''))) continue;
    const hit = byWord.get(norm(k.word))
      || local.keywords.find(l => norm(k.word).includes(norm(l.word)) || norm(l.word).includes(norm(k.word)));
    const word = String(hit ? hit.word : k.word).slice(0, 16);
    if (!word || seen.has(word)) continue;
    seen.add(word);
    kws.push({ word, type: hit ? hit.type : k.type, meta: (hit && hit.meta) || k.meta || {} });
  }
  for (const k of local.keywords) {
    if (kws.length >= 6) break;
    if (seen.has(k.word)) continue;
    seen.add(k.word);
    kws.push({ word: k.word, type: k.type, meta: k.meta });
  }
  const words = kws.map(k => k.word);

  const branches = (a.branches || [])
    .filter(b => words.includes(b.keyword) || text.includes(String(b.keyword || '')))
    .map(b => Object.assign({}, b, { logic: b.logic || b.reasoning || '' }));
  const coveredWords = new Set(branches.map(b => b.keyword));
  const coveredDims = new Set(branches.map(b => b.dim));
  const extra = [];
  for (const b of (local.branches || [])) {
    if (extra.length >= 3 || branches.length + extra.length >= 7) break;
    if (!words.includes(b.keyword) || coveredWords.has(b.keyword)) continue;
    if (coveredDims.has(b.dim)) continue;
    extra.push(Object.assign({}, b));
    coveredWords.add(b.keyword);
    coveredDims.add(b.dim);
  }

  // 合流里的词也必须在原文里出现，否则就是串味
  let cross = (a.cross || []).filter(c => (c.words || []).every(w => text.includes(String(w))));
  const usedFallbackCross = !cross.length && local.cross.length;
  if (usedFallbackCross) cross = local.cross.slice(0, 2);

  const clues = (a.clues || []).map(c => Object.assign({}, c, { reasoning: c.reasoning || c.logic || '' }));
  const dims = new Set(clues.map(c => c.dim));
  for (const b of extra) {
    clues.push({
      dim: b.dim, kind: b.kind, title: b.title, detail: b.detail,
      confidence: b.confidence, evidence: String(text).slice(0, 40),
      reasoning: b.logic, keyword: b.keyword
    });
    dims.add(b.dim);
  }
  if (usedFallbackCross) {
    for (const c of cross) {
      if (dims.has(c.dim)) continue;
      clues.push({
        dim: c.dim, kind: 'inference', title: c.title, detail: c.detail,
        confidence: c.confidence, evidence: String(text).slice(0, 40),
        reasoning: c.logic, keyword: c.words.join(' × '), crossWords: c.words
      });
      dims.add(c.dim);
    }
  }

  // 深层结论以本地链为准：它跑的是可验证的规则，模型那边容易把"猜测"写成"结论"。
  // 本地一条都没推出来时，才用模型给的那份（且仍要过原文校验）。
  const localDeep = (local.deep || []).slice(0, 3);
  const modelDeep = (a.deep || []).filter(c => (c.words || []).some(w => text.includes(String(w)))).slice(0, 3);
  const deep = localDeep.length ? localDeep : modelDeep;

  const deepClues = deep.map(c => ({
    dim: c.dim, kind: 'inference',
    title: c.title, detail: c.detail, confidence: c.confidence,
    evidence: String(text).slice(0, 40),
    reasoning: c.logic, keyword: (c.words || []).join(' × '),
    crossWords: (c.words || []).slice(0, 4),
    depth: c.depth || 1, via: c.via || '',
    parents: (c.parents || []).slice(0, 2),
    pastWords: (c.past || []).slice(0, 3),
    next: c.next || '', source: 'chain'
  }));

  return Object.assign({}, a, {
    keywords: kws,
    branches: branches.concat(extra),
    cross,
    deep,
    // 深层结论排在最前：一句话里拆得太多时，先保推理链的结论。
    // 一轮最多收 40 条——不是"档案有上限"，是防一句话胡说八道刷屏；
    // 以前这里是 9，一句攒了十二三件事时后半句直接被砍掉。
    clues: deepClues.concat(clues).slice(0, Math.max(9, Number(process.env.SHERLOT_TURN_CLUES || 40))),
    // 追问以本地内核为准：它知道每个问题该兑现成什么，选项也不会答非所问
    probe: local.probe || (a.probe && optionsFit(a.probe.key, a.probe.options) ? a.probe : null)
  });
}

/** 模型自己写的选项，得能直接当答案用（问语言就不能给"链表/递推"这种选项） */
function optionsFit(key, options) {
  const s = (options || []).join(' ');
  if (!s) return false;
  if (key === 'stack') return /python|c\+\+|cpp|java|javascript|node|typescript|go\b|rust|语言/i.test(s);
  if (key === 'school') return /大学|学院|学校|其他/.test(s);
  if (key === 'city') return /上海|北京|成都|广州|深圳|杭州|南京|武汉|西安|重庆|苏州|天津|长沙|合肥|别的|其他/.test(s);
  if (key === 'major') return /经管|工科|文科|理科|社科|人文|医|方向|其他/.test(s);
  if (key === 'goal') return /天|周|月|说不准|其他/.test(s);
  return false;
}

/** 到点交付物：模板 / 清单 / 资料 */
async function buildDeliverable(reminder, state) {
  if (!llm.available()) return offline.pickTemplate(reminder);
  try {
    const raw = await llm.chat(
      [
        { role: 'system', content: '你只输出 JSON 对象，不要 markdown 代码块。' },
        { role: 'user', content: prompts.buildDeliverable(reminder, state) }
      ],
      { json: true, temperature: 0.7, maxTokens: 1200, timeout: 60000, fast: true }
    );
    const j = llm.parseJSON(raw);
    if (!j || !Array.isArray(j.sections) || !j.sections.length) return offline.pickTemplate(reminder);
    const out = {
      from: 'llm',
      title: String(j.title || '交付物').slice(0, 30),
      intro: String(j.intro || '').slice(0, 90),
      sections: j.sections.slice(0, 4).map(s => ({
        heading: String(s.heading || '').slice(0, 20),
        items: (Array.isArray(s.items) ? s.items : []).slice(0, 6).map(x => String(x).slice(0, 120))
      })),
      closing: String(j.closing || '').slice(0, 60),
      sources: (Array.isArray(j.sources) ? j.sources : []).slice(0, 3).map(x => String(x).slice(0, 40))
    };
    /*
     * 模型也会跑偏：给「考排球垫球」写一份"先把手机静音"的专注清单。
     * 所以回来先验一下——通篇不提这件事，就丢掉，用本地那份按类拆的。
     */
    if (!onTopic(reminder.title, out)) {
      console.warn('[detective] 交付物与「' + reminder.title + '」无关，改用本地模板');
      return offline.pickTemplate(reminder);
    }
    return out;
  } catch (e) {
    console.warn('[detective] 交付物生成失败，回退模板：', e.message);
    return offline.pickTemplate(reminder);
  }
}

/** 只要还提得到这件事，就算没跑偏；一句都提不到，多半是套话 */
function onTopic(title, payload) {
  const core = plan.coreOf(title);
  const all = [payload.title, payload.intro, payload.closing].concat(
    (payload.sections || []).map(s => s.heading),
    ...(payload.sections || []).map(s => s.items || [])
  ).join(' ');
  if (!core) return true;
  if (all.includes(core)) return true;
  // 整词没出现，就按两字切片看有没有沾边（"排球垫球" → "排球""球垫""垫球"）
  const grams = [];
  for (let i = 0; i + 2 <= core.length; i++) grams.push(core.slice(i, i + 2));
  if (!grams.length) return all.includes(core.slice(0, 1));
  const hit = grams.filter(g => all.includes(g)).length;
  return hit >= Math.max(1, Math.ceil(grams.length / 3));
}

/* ---------------- 现场勘查 ---------------- */

function parseUA(ua) {
  const s = String(ua || '');
  let os = '未知设备';
  if (/Windows NT 1[0-9]/.test(s)) os = 'Windows 10/11';
  else if (/Windows NT 6/.test(s)) os = 'Windows 7/8';
  else if (/Mac OS X/.test(s) && !/iPhone|iPad/.test(s)) os = 'macOS';
  else if (/Android/.test(s)) os = 'Android';
  else if (/iPhone|iPad|iOS/.test(s)) os = 'iOS';
  else if (/Linux/.test(s)) os = 'Linux';
  let browser = '浏览器';
  if (/MicroMessenger/i.test(s)) browser = '微信内置浏览器';
  else if (/Edg\//.test(s)) browser = 'Edge';
  else if (/QQBrowser/.test(s)) browser = 'QQ 浏览器';
  else if (/Chrome\//.test(s)) browser = 'Chrome';
  else if (/Firefox\//.test(s)) browser = 'Firefox';
  else if (/Safari\//.test(s)) browser = 'Safari';
  return { os, browser };
}

const TZ_REGION = {
  'Asia/Shanghai': { region: '中国大陆（UTC+8）', city: null, conf: 0.82 },
  'Asia/Chongqing': { region: '中国大陆（UTC+8）', conf: 0.82 },
  'Asia/Urumqi': { region: '中国大陆西部（UTC+6）', conf: 0.75 },
  'Asia/Hong_Kong': { region: '中国香港（UTC+8）', conf: 0.8 },
  'Asia/Taipei': { region: '中国台湾（UTC+8）', conf: 0.78 },
  'Asia/Tokyo': { region: '日本（UTC+9）', conf: 0.7 },
  'Asia/Seoul': { region: '韩国（UTC+9）', conf: 0.7 },
  'Asia/Singapore': { region: '新加坡（UTC+8）', conf: 0.7 },
  'Europe/London': { region: '英国（UTC+0/1）', conf: 0.65 },
  'America/New_York': { region: '美国东部', conf: 0.6 },
  'America/Los_Angeles': { region: '美国西部', conf: 0.6 }
};

/** 根据浏览器上报的环境生成"现场勘查"线索（不走模型，秒出） */
function envClues(report) {
  const r = report || {};
  const { os, browser } = parseUA(r.ua);
  const clues = [];
  const now = new Date();
  const hour = now.getHours();

  clues.push({
    dim: 'environment', kind: 'fact', title: `${os} · ${browser}`,
    detail: `${r.screen || '未知分辨率'}${r.cores ? ' · ' + r.cores + ' 核' : ''}`,
    confidence: 0.98, evidence: '浏览器 UA 与屏幕参数自报', reasoning: 'UA 串 + screen 属性'
  });

  if (r.tz) {
    const off = typeof r.tzOffset === 'number' ? `UTC${r.tzOffset >= 0 ? '+' : ''}${r.tzOffset}` : '';
    clues.push({
      dim: 'environment', kind: 'fact', title: `时区 ${r.tz}`, detail: `本地时间 ${off}`,
      confidence: 0.96, evidence: 'Intl.DateTimeFormat().resolvedOptions()', reasoning: '浏览器时区 API'
    });
    const reg = TZ_REGION[r.tz];
    if (reg) {
      clues.push({
        dim: 'location', kind: 'inference', title: `大致位置：${reg.region}`,
        detail: `时区 ${r.tz} + 语言 ${r.lang || '未知'}，推测所在区域（非精确定位）`,
        confidence: reg.conf, evidence: '时区与语言组合', reasoning: '时区是最便宜的地理信号'
      });
    }
  }

  if (/zh/i.test(r.lang || '')) {
    clues.push({
      dim: 'identity', kind: 'inference', title: '中文母语使用者',
      detail: `浏览器语言 ${r.lang}`,
      confidence: 0.8, evidence: 'navigator.language', reasoning: '语言偏好通常等于母语'
    });
  }

  if (Number(r.touch) === 0 && Number(r.cores) >= 4) {
    clues.push({
      dim: 'environment', kind: 'inference', title: '在桌面电脑前',
      detail: '无触控点 + 多核 CPU，不是手机',
      confidence: 0.9, evidence: 'maxTouchPoints=0', reasoning: '触控点与核心数组合'
    });
  }

  if (hour >= 0 && hour < 5) {
    clues.push({
      dim: 'routine', kind: 'inference', title: '深夜仍在活动',
      detail: `现在是 ${hour} 点，作息偏晚`,
      confidence: 0.7, evidence: '来访时间戳', reasoning: '凌晨访问是强作息信号'
    });
  }

  clues.push({
    dim: 'environment', kind: 'fact', title: `来访 IP ${r.ip || '未知'}`,
    detail: r.ip && /^(127\.|::1|localhost)/.test(r.ip) ? '本机回环地址（本地运行的 Sherlot）' : '服务端记录的来源地址',
    confidence: 0.99, evidence: 'HTTP 连接来源', reasoning: 'TCP 层信息'
  });

  return clues.map(c => Object.assign({ source: 'env' }, c));
}

function saveEnvReport(report) {
  const st = store.get();
  st.env = st.env || { reports: [] };
  st.env.reports = [report].concat((st.env.reports || []).filter(x => x.at !== report.at)).slice(0, 10);
  store.save();
}

module.exports = { analyze, analyzeAgenda, isSchedule, buildDeliverable, onTopic, envClues, saveEnvReport, parseUA, sanitizeClue, sanitizeReminder };
