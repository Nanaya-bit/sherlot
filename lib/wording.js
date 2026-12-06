'use strict';

/**
 * 措辞层（wording）：把"本地定下的事实"交给模型，让它换个说法说出来。
 *
 * 注意别和 public/js/voice.js 混了——那个是语音输入，这个是"怎么把话说出口"。
 *
 * 为什么要有这一层：
 * 日程、日期、该问哪一句，这些必须由本地内核定死（模型会把"不是明天"读成"明天"，
 * 会顺手把周末记成周六）。可是以前这些轮次连话都交给模板念——
 * 「记下了：11/28 周六 09:00 · 去爬山。」这种句子念多了，人听得出是机器。
 *
 * 所以拆成两件事：
 *   事实（说什么）——本地算，一个字都不许改；
 *   说法（怎么说）——模型写，按人格那一档的语气来。
 *
 * 模型改写完之后必须过一遍 lint：日期、钟点、星期、天数只能出现事实里有的那些，
 * 问句不能多也不能凭空冒出来，禁用词一个不许有。过了才发出去，没过就退回模板——
 * 宁可听起来机械，也不能把时间说错。
 */

const llm = require('./llm');
const persona = require('./persona');

/* ------------------------------------------------------------------ */
/* 一、把句子里的"硬事实"抠出来，比得上就放行                           */
/* ------------------------------------------------------------------ */

/** 中文数字 → 阿拉伯数字（只处理"到三十一"这一档，够用了） */
const CN = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function cn2num(s) {
  const t = String(s || '').trim();
  if (!t) return NaN;
  if (/^\d+$/.test(t)) return Number(t);
  if (t === '十') return 10;
  let m = t.match(/^([一二两三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) return (m[1] ? CN[m[1]] : 1) * 10 + (m[2] ? CN[m[2]] : 0);
  m = t.match(/^([一二两三四五六七八九])$/);
  if (m) return CN[m[1]];
  return NaN;
}

const WEEK_CN = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };

/**
 * 一句话里的硬事实，做成可比较的集合。
 * 键写成 `date:11/28` `hour:9` `week:6` `days:2` 这种，比较时只按键比，
 * 于是"周六"和"星期六"、"九点"和"9:00"、"11月28日"和"11/28"都算同一件事。
 */
function factsIn(text) {
  const t = String(text || '');
  const set = new Set();

  // 11/28、11月28日、11 月 28 号
  let m;
  const reDate = /(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*[日号]?/g;
  while ((m = reDate.exec(t))) set.add('date:' + Number(m[1]) + '/' + Number(m[2]));

  // 单说"28 号"（不写月份）：只记日子，比的时候认"有没有这一天"
  // （"11月28日"里那个 28 日不算"只给日子"，前面已经有月份了）
  const reDom = /(?<![\d月\/])(\d{1,2})\s*[日号]/g;
  while ((m = reDom.exec(t))) set.add('dom:' + Number(m[1]));

  // 09:00
  const reClock = /(\d{1,2})\s*[:：]\s*(\d{2})/g;
  while ((m = reClock.exec(t))) {
    set.add('hour:' + Number(m[1]));
    set.add('min:' + Number(m[2]));
  }

  // 九点、九点半、9 点 30 分
  // 前面挡一下"周六/星期天"：不然"周六十点"会被读成"六十点"，整句就漏了这个钟点
  const reHour = /(?<![周星期礼拜])(\d{1,2}|[零一二两三四五六七八九十]{1,3})\s*点\s*(半|(\d{1,2})\s*分)?/g;
  while ((m = reHour.exec(t))) {
    let h = cn2num(m[1]);
    if (isNaN(h) || h < 0 || h > 24) continue;
    /*
     * "下午一点半"就是 13:30：不换算的话，它和事实里的 "13:30" 对不上，
     * 一句好端端的人话会被当成改错时间退回去。
     */
    const before = t.slice(0, m.index);
    if (h <= 12 && /(?:下午|晚上|傍晚|晚间|夜里|夜间|中午|午后)$/.test(before)) h = h === 12 ? 12 : h + 12;
    set.add('hour:' + h);
    if (m[2]) set.add('min:' + (m[2] === '半' ? 30 : Number(m[3])));
  }

  // 周六 / 星期六 / 下礼拜天
  const reWeek = /(?:周|星期|礼拜)([一二三四五六日天])/g;
  while ((m = reWeek.exec(t))) set.add('week:' + WEEK_CN[m[1]]);

  // 三天、2 天
  const reDays = /(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*天/g;
  while ((m = reDays.exec(t))) {
    const d = cn2num(m[1]);
    if (!isNaN(d)) set.add('days:' + d);
  }
  return set;
}

/** 模型不许自己带进来的词：一说出来就露馅，或者干脆是在拿系统当挡箭牌 */
const BANNED = /系统|后台|档案|画像|模型|卡片|接口|数据库|根据记录|数据表|算法/;

/** 模型的话里出现了事实里没有的东西、或者多嘴问了不该问的，就挑出来 */
function lint(out, source, opt) {
  const o = opt || {};
  const text = String(out || '').trim();
  if (!text) return 'empty';
  if (text.length < 4) return 'too-short';
  const max = o.max || 200;
  if (text.length > max) return 'too-long';
  if (BANNED.test(text)) return 'banned-word';

  // 日期、钟点、星期、天数：只能出现事实里有的
  const allow = factsIn(source);
  const twelve = !/凌晨/.test(text);   // 说了"凌晨"就不许拿十二小时制来蒙
  for (const k of factsIn(text)) {
    if (allow.has(k)) continue;
    // "28 号"这种只给日子的，只要事实里有同一天就放过
    if (k.startsWith('dom:') && [...allow].some(x => x === 'dom:' + k.slice(4) || x.endsWith('/' + k.slice(4)))) continue;
    /*
     * 13:30 说成"下午一点半"、"一点半"：十二小时制的两种读法，算同一时刻。
     * （"凌晨一点半"不算——那时候它明说了是半夜。）
     */
    if (twelve && k.startsWith('hour:')) {
      const h = Number(k.slice(5));
      if (allow.has('hour:' + (h + 12)) || (h > 12 && allow.has('hour:' + (h - 12)))) continue;
    }
    return 'fact:' + k;
  }
  /*
   * 事实里有"哪一天"（日期/星期/几号），改写就不许一句都不提——
   * 说了"记下了"却不说哪天，等于没记。
   * 但钟点不算：模板里的钟点常常只是举例（"比如下午三点"），照着它要求反而逼模型念例子。
   */
  const dayKeys = s => [...factsIn(s)].filter(k => /^(date|dom|week):/.test(k));
  if (dayKeys(source).length && !dayKeys(text).length) return 'lost-when';

  // 问句数量不能超过事实里的：事实里没问，就不许自己开问
  const asks = (s) => (String(s).match(/[？?]/g) || []).length;
  if (asks(text) > asks(source)) return 'extra-ask';

  // 一堆省略号和"哈哈"不算说话
  if (/^(\.{3,}|…+|哈{3,}|。+)$/.test(text)) return 'noise';
  return null;
}

/* ------------------------------------------------------------------ */
/* 二、让模型改写                                                       */
/* ------------------------------------------------------------------ */

/** 同一句话不重复问模型：他说"九点"答了三次，不该三次都等一遍 */
const cache = new Map();
const CACHE_MAX = 60;

function cacheGet(k) {
  if (!cache.has(k)) return null;
  const v = cache.get(k);
  cache.delete(k);
  cache.set(k, v);
  return v;
}
/** 清缓存：测试用，也免得改了人格之后还念旧说法 */
function reset() {
  cache.clear();
  // 冷却也要一起清：reset 就是"当我没试过"，测试和切模型都靠它
  cooldownUntil = 0;
}

function cacheSet(k, v) {
  cache.set(k, v);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

function enabled(opt) {
  if (opt && opt.force === false) return false;
  if (opt && opt.force === true) return true;
  return llm.available();
}

/** 改写用的提示词：只给"怎么说话"，不给"说什么" */
function prompt(src, st, opt) {
  const o = opt || {};
  const me = persona.normalize((st && st.persona) || {});
  const style = persona.styleOf(me.style);
  const max = o.max || 200;
  const facts = (o.facts && o.facts.length) ? o.facts : [src];
  // 他这一句原话：只用来知道"在聊什么"，不许从里面拿日期数字补进事实
  const about = String(o.about || '').slice(0, 120);
  // 生活 / 健康 / 社交：在人格之上再放软一层（口气判定见 kind.toneOf，由调用方传 o.tone）
  const toneNote = persona.catToneNote(o.tone);
  return `你是 ${me.name}，一个住在小盒子里的记事兼侦探助手。${style.beat}
这一轮的事实已经定死了，你只负责把它说成人话——说得像你，不像一份回执。
${about ? `\n他这一句说的是：「${about}」——只用来知道在聊什么。里面要是提到了别的日子或安排，**一律不许写进你这句话**，事实只有下面这一条。\n` : ''}
【事实（一个字都不许改）】
${facts.map(f => '- ' + f).join('\n')}

【硬规矩】
- 日期、钟点、星期、天数不许换：说的是同一天、同一个时刻，就照它来。
  但**怎么念随你**——"11/28 周六 09:00"就说"周六早上九点"，"12/5–12/6"就说"下周末两天"。
  说钟点时要带上"上午/下午/晚上"这一层，别只说"一点半"——他会当成半夜。
  唯一不许的是换算错、挪一天、加"大概""左右"。
- 上面问了几处，你最多问几处；上面没问，你就不许开问（尤其别问"要不要我…"）。
- 不许加上面没有的地点、人物、承诺、数字。
- 不许提"系统""档案""记录""卡片"这类词，也不许说"根据你的情况"。
- **不许把上面那行原样抄一遍**——抄下来它就还是回执。必须换成人话。

【怎么说】
- 开头先有一个人的反应（半句也行），再接事实；别一上来就念账。
- 同一个意思只说一遍，不复述他刚说的话，不总结，不喊口号。
- 语气按你那一档来（${style.name}）：${style.len}
${toneNote ? '- ' + toneNote + '\n' : ''}- 整段不超过 ${max} 字，一段话，不要分行，不要小标题，不要表情符号。

【例子】
事实：记下了：11/28 周六 09:00 · 去爬山。
你：行，周六早上九点，爬山。到时候我提你一声。

事实：这周末（11/28–11/29） · 去爬山。周六还是周日？几点？
你：周末去爬山，挺好。周六还是周日？几点，你说一声我就记上。

事实：撤掉了：今天 08:00 · 体测。
你：体测那条撤了，今天不用跑了。

事实：好，这条不往档案里记。
你：行，那这条就算了，本子上不留。

只输出你要说的那一句话。不要引号，不要"你："，不要解释。`;
}

/** 模型爱把话包在引号里、或者写成"你：…"：都剥掉，只留那句话 */
function tidy(out) {
  return String(out || '')
    .replace(/^```[a-z]*\s*/i, '').replace(/```$/, '')
    .replace(/^["'「『（(]+/, '').replace(/["'」』）)]+$/, '')
    .replace(/^你[:：]\s*/, '')
    .replace(/\s*\n+\s*/g, ' ')
    .trim();
}

/** 只比字，不比标点：判断模型是不是把原句原样抄了一遍 */
function sameWords(a, b) {
  const f = s => String(s || '').replace(/[\s，。、？！：；,.?!:;"'「」『』（）()—-]/g, '');
  const x = f(a), y = f(b);
  if (!x || !y) return false;
  return x === y;
}

/**
 * 把一句事实说成人话。
 * 任何一步不对（没模型、超时、改错了事实、多问了）都退回原句——
 * 这一层的承诺是"更自然"，不是"更聪明"，绝不能拿准确性去换。
 */
/*
 * 改写是"好看一点"的服务，不是他等的那句话。
 * 以前这里最坏要等两轮 × 6 秒（第一轮照抄还要再来一轮）——一句"记下了"要等十秒，
 * 人早就以为卡死了。现在：只求一轮、到点就走（模板本身也是人话），
 * 而且刚超时过就在一分钟内不再试——别每句话都陪着等两秒。
 */
let cooldownUntil = 0;

async function say(src, st, opt) {
  const line = String(src || '').trim();
  const o = opt || {};
  if (!line) return line;
  // 多段（工具话术 + 正文）、太长的（清单/交付物）、带换行的：都不改，格式一乱反而糟
  if (line.length > 160 || /\n/.test(line)) return line;
  if (!enabled(o)) return line;
  if (Date.now() < cooldownUntil) return line;

  /*
   * 上下文只给"他这一句"，不给整段历史。
   * 给过历史就会出事：上一轮说过"13:30 有考试"，这一轮"周末去爬山"它顺手把考试写进去，
   * 时间对不上被拦下，于是又退回模板——本来想让它说人话，反倒白等两秒。
   */
  const about = String(o.about || '').slice(0, 120);
  const key = [persona.normalize((st && st.persona) || {}).style, line, about, o.tone || ''].join('###');
  const hit = cacheGet(key);
  if (hit) return hit;

  const max = Math.max(80, Math.min(200, Math.round(line.length * 2.4) + 40));
  const sys = prompt(line, st, Object.assign({}, o, { max, about }));
  /*
   * 等多久由这里定死：默认 2.2 秒，调用方要更短就听调用方的。
   * 到点没回，先照模板发——他等的是"有人接住我"，不是一句更顺的措辞。
   */
  const deadline = Math.max(600, Math.min(2200, o.deadline || 2200));
  try {
    const ask = '（把上面那条事实说给我听）';
    let timer = null;
    // 定时器 unref：模型很快就回时，不让这个 2.2 秒的计时器把进程拖着不退出（测试里尤其明显）
    const clock = new Promise(r => { timer = setTimeout(() => r(null), deadline); if (timer.unref) timer.unref(); });
    let out;
    try {
      out = await Promise.race([
        llm.chat(
          [{ role: 'system', content: sys }, { role: 'user', content: ask }],
          { temperature: 0.95, maxTokens: 200, timeout: deadline, fast: true }
        ),
        clock
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (out == null) {
      // 到点了：这一分钟别再试，把每一句的等待压在 0
      cooldownUntil = Date.now() + 60e3;
      if (process.env.SHERLOT_VOICE_DEBUG) console.warn('[voice] 超时，先用模板');
      return line;
    }
    const text = tidy(out);
    const bad = lint(text, line, { max });
    if (bad) {
      if (process.env.SHERLOT_VOICE_DEBUG) console.warn('[voice] 退回模板：' + bad + '｜' + text);
      return line;
    }
    // 模型照抄了一遍：那不是改写，别发出去
    if (sameWords(text, line)) return line;
    cacheSet(key, text);
    return text;
  } catch (e) {
    /*
     * 连不上、Key 错、网关抽风：不是"这一句没改成"，是这条服务现在不通。
     * 记一分钟，后面几十句就别再各等一遍了。
     */
    cooldownUntil = Date.now() + 60e3;
    if (process.env.SHERLOT_VOICE_DEBUG) console.warn('[voice] 模型没接上：' + e.message);
    return line;
  }
}

/** 这一分钟里改写服务还通不通（测试用：把冷却清掉） */
function resetCooldown() { cooldownUntil = 0; }

module.exports = { say, lint, factsIn, prompt, enabled, reset, resetCooldown, cn2num, BANNED };
