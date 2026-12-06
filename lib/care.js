'use strict';
/**
 * 他要的是一句人话，不是搜索结果。
 *
 * 「你不问问我哪天体测吗？我很伤心，你不关心我」——这句话里有个问号，
 * 联网判定就按"问句"把它算成"可能要用外面"，搜索词还是他自己的原话：
 * 搜「不问问我哪天体测 我很伤心 你不关心我」没有结果。
 * 他要的从来不是这个结果，他要的是有人问一句"哪天体测"。
 *
 * 所以单独认一层：
 *   askMe —— 「你不问问我X吗」「你怎么不问我X」：他要的就是被问 X
 *   crave —— 「你不关心我」「你都不理我」「你不在乎我」：关系上要一句回应
 *   listen —— 「陪我说会儿话」「就想找人说说」：要人陪着
 *
 * 认出来之后整条链路都让开：不联网（lib/need）、不记日程、不挂三问，
 * 先用一句人话接住，再把他要问的那句真的问出来。
 */

/* 「你不问问我哪天体测吗」——"问"字后面那截就是他要被问的东西 */
const ASK_ME = /(?:你|您)(?:都|又|怎么|咋|为什么|为啥|到底|是不是|从来|总是|就|也)?(?:不|没)(?:问问|问一句|问一下|问我|问)\s*([^，。！!？?吗嘛\s]{0,14})/;

/*
 * 关系上的委屈：他说的不是事实，是"你有没有把我放在心上"。
 *
 * 但"陪我"后面跟的是谁，差别很大：「陪我说说话」是在要一句人话，
 * 「陪我妈去医院复查」是在交代一件安排——后半句要是"我妈/我朋友"，
 * 那是陪着某个人去办事，不是要人陪他。这一层认错了，日程就会被一句
 * "是我没接住"顶掉（嘴上问了句情绪，日历上什么都没记）。
 */
const CRAVE = /(?:关心|在乎|在意|心疼|安慰|陪(?![\u4e00-\u9fa5]{0,2}(?:妈|爸|哥|姐|弟|妹|爷|奶|姥|朋友|同学|同事|室友|对象|孩子|家人))|理|抱|懂)(?:一下|一句|一会儿|会儿)?我|(?:你|您)(?:都|又|怎么|为啥|为什么|总是|从来|是不是)?(?:不|没)(?:关心|在乎|在意|理|管|懂|陪我?|听我|喜欢我|爱我)/;

/* 只想被听见：这类连"你不"都没有 */
const LISTEN = /陪我说|说说话|说会儿话|听我说|想说说|就想说说|别给建议|不想听建议|先别劝/;

/* 反问里的"我"是累赘（"你都不问问我哪天体测"→"哪天体测"） */
function cleanWord(x) {
  return String(x || '')
    .replace(/^(?:我|一句|一下|一句我|一下我)/, '')
    .replace(/(?:的|啊|呀|呢|吧|呗)$/, '')
    .trim();
}

/**
 * 把"他那件事"翻成一句问句。
 * 「体测」→「体测是哪天？」；「哪天体测」→「哪天体测？」；
 * 「考试时间」→「考试时间是哪天？」；「吃没吃饭」→「吃没吃饭？」
 */
function askOf(word) {
  const w = cleanWord(word);
  if (!w) return { q: '', dateish: false };
  if (/^(?:哪天|哪一天|几号|什么时候|啥时候|多少号|哪个)/.test(w)) {
    return { q: w.replace(/[?？]+$/, '') + '？', dateish: true };
  }
  // 「你都不问我今天怎么样」——他问的是"过得如何"，不是某个日子
  if (/^(?:今天|昨天|现在|最近|这几天|近来)|怎么样|如何|好不好|行不行/.test(w)) {
    return { q: w.replace(/[?？]+$/, '') + '？', dateish: false };
  }
  // 「吃没吃饭」这种本来就是问句，别再加"是哪天"
  if (/[没不]|什么|啥|多少|几/.test(w)) {
    return { q: w.replace(/[?？]+$/, '') + '？', dateish: false };
  }
  if (/(?:了没|了没有|没有|没|吗)$/.test(w)) {
    return { q: w.replace(/[?？]+$/, '') + '？', dateish: false };
  }
  if (/(?:时间|日期|日子|安排|计划)$/.test(w)) {
    return { q: w + '是哪天？', dateish: true };
  }
  return { q: w + '是哪天？', dateish: true };
}

/**
 * 这句话是不是在要一句人话。
 * @param {string} text
 * @returns {{hit:boolean, kind:''|'askMe'|'crave'|'listen', word:string, ask:string, dateish:boolean, craving:boolean}}
 */
function read(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const miss = { hit: false, kind: '', word: '', ask: '', dateish: false, craving: false };
  if (!t) return miss;

  const m = t.match(ASK_ME);
  const word = m ? cleanWord(m[1]) : '';
  const craving = CRAVE.test(t);
  const listening = LISTEN.test(t);
  // 「你不问问我吗」也算 askMe：他说了"问问我"，只是没说是哪件事
  const askMe = !!m;
  if (!askMe && !craving && !listening) return miss;

  const a = askOf(word);
  return {
    hit: true,
    kind: askMe && (word || !craving) ? 'askMe' : (craving ? 'crave' : 'listen'),
    word,
    ask: a.q,
    dateish: a.dateish,
    craving
  };
}

/**
 * 他要被问的那件事，去掉问句的壳：「哪天体测」→「体测」，
 * 「考试时间」→「考试时间」。取不出来就返回空（那就不挂起）。
 */
function titleOf(r) {
  if (!r || !r.hit) return '';
  let w = cleanWord(r.word || '');
  w = w
    .replace(/^(?:哪天|哪一天|几号|什么时候|啥时候|多少号|哪个)/, '')
    .replace(/(?:是|在)?(?:哪天|哪一天|几号|什么时候)$/, '')
    .trim();
  return /^[\u4e00-\u9fa5A-Za-z0-9]{1,14}$/.test(w) ? w : '';
}

/**
 * 本地引擎的这几句：先认，再问，不解释、不辩解。
 * 简洁那一档只留两句——它本来就话少。
 */
function line(r, opt) {
  if (!r || !r.hit) return '';
  const tone = (opt && opt.tone) || {};
  const concise = tone.id === 'concise';
  if (concise) {
    // 话少那一档：一句认、一句问，承诺压进问句尾巴里，不另起一行
    const head = r.ask ? '是我不好，光顾着给你办法了。' : '是我没接住。';
    const q = r.ask ? r.ask + (r.dateish ? '说了我记着。' : '') : '你想说的是哪件？';
    return head + '\n' + q;
  }
  const head = r.ask
    ? '是我不好——刚才只顾着给你办法，没顾上问你。'
    : '是我没接住。';
  const q = r.ask || '现在想说的是哪一件？';
  const tail = r.ask
    ? (r.dateish ? '说了我就记着，到时候提醒你。' : '你说，我在。')
    : '你说，我在——从哪句说起都行。';
  return head + '\n' + q + '\n' + tail;
}

/** 给提示词的一段：告诉模型他这句要的是什么，以及该问哪一句 */
function block(r) {
  if (!r || !r.hit) return '';
  const ask = r.ask
    ? '他要你问的就是「' + r.ask + '」'
    : '他没说具体哪件事，只是要人接住';
  return `【他在要一句人话，不是在要资料】
这一句是关系上的诉求：${ask}。
- 不要联网、不要给建议清单、不要把它转成日程管理，也不要说"我查一下"；
- 先认一句（"是我不好，刚才只顾着给你办法"），再把他要问的那句**原样问出来**；
- 一句认、一句问就够${r.ask && r.dateish ? '，最多再加半句"说了我记着，到时候提醒你"' : ''}；别道歉三遍，也别解释你为什么没问。`;
}

module.exports = { read, line, block, askOf, titleOf, cleanWord, ASK_ME, CRAVE, LISTEN };
