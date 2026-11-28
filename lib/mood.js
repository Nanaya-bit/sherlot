'use strict';
/**
 * 情绪读数：从一句话里读出「他现在什么状态、冲着什么、想被听见还是想要办法」
 *
 * 为什么不用模型做这件事：
 *   1. 情绪要当场接住。等一次模型往返（还可能超时）再说"我听见了"，那口气已经过去了；
 *   2. 危机识别不能被网络状况决定。断网、没配 Key、模型抽风时，兜底必须还在；
 *   3. 这件事得说得清。每条判断都要能指回原话里的哪个词，像侦探的笔录，而不是一团"感觉"。
 *
 * 所以这里是纯本地的词表 + 几条硬规矩；模型拿到的是结论（状态、指向、该说什么不该说什么），
 * 措辞由模型按人格去写。没模型时 local() 也能给出一段像人说的话。
 *
 * 三条设计红线：
 *   1. 不做诊断。只描述"听起来像什么"，绝不说"你这是焦虑症/抑郁"；
 *   2. 不把夸张当求救，也不把求救当夸张。"累死了"是累，"不想活了"是危机；
 *   3. 情绪是这一句的读数，不是这个人的标签。读完就放下，不写进性格档案。
 */

/* ─────────────── 一、词表 ─────────────── */

/**
 * 每条：id / label（给人看的两个字）/ valence 正负 / arousal 唤醒度 / base 基准强度
 * re 里把容易误伤的写法一并排掉：积累、困难、麻烦、哭笑不得、爽约……
 */
const LEX = [
  {
    id: 'exhausted', label: '疲惫', valence: -0.55, arousal: 0.22, base: 0.56,
    re: /(累死|累趴|累瘫|累垮|疲惫不堪|精疲力尽|心力交瘁|被掏空|透支|累(?!计|积|连|拖)|疲惫|疲乏|乏力|没力气|没劲儿?|没精神|提不起(?:力气|精神)|睁不开眼|困(?!难|惑|境|扰|住)|睡不够|睡不着|没睡好|睡不好|熬(?:夜|到)|通宵|连轴转|硬撑)/
  },
  {
    id: 'anxious', label: '焦虑', valence: -0.5, arousal: 0.76, base: 0.58,
    re: /(焦虑|紧张|心慌|慌(?!张)|担心|揪心|不安|压力(?:大|好大|山大)?|有压力|害怕|恐惧|发愁|愁(?!眉)|忐忑|七上八下|静不下心|坐立不安|心里没底)/
  },
  {
    id: 'low', label: '低落', valence: -0.72, arousal: 0.2, base: 0.6,
    re: /(难过|难受|伤心|想哭|哭(?!笑不得)|沮丧|低落|没意思|没意义|没劲|提不起兴趣|提不起劲|不想动|emo|丧(?!气)|郁闷|失落|空虚|抑郁|绝望|心里堵|堵得慌|不是滋味|心情(?:不太|不好|不爽|挺差|很差|差)|不高兴|开心不起来|高兴不起来)/
  },
  {
    id: 'irritable', label: '烦躁', valence: -0.5, arousal: 0.82, base: 0.56,
    re: /(烦(?!恼)|烦躁|火大|生气|气死|恼火|暴躁|抓狂|受不了|忍不了|想骂人|摔东西|炸毛|上头|憋屈)/
  },
  {
    id: 'lonely', label: '孤独', valence: -0.6, arousal: 0.24, base: 0.56,
    re: /(孤独|孤单|一个人(?:待|住|过|吃|扛|撑|熬)|没人(?:陪|理|懂|说话|管)|想家|没朋友|融不进去|说不上话|连个说话的人都没有)/
  },
  {
    id: 'wronged', label: '委屈', valence: -0.62, arousal: 0.55, base: 0.58,
    re: /(委屈|不公平|凭什么|背锅|冤枉|被骂|挨骂|被误解|没人理解|被针对|吃力不讨好|里外不是人)/
  },
  {
    id: 'overwhelmed', label: '被压住', valence: -0.7, arousal: 0.7, base: 0.74,
    re: /(崩溃|绷不住|顶不住|扛不住|撑不住|快疯了|要疯了|喘不过气|来不及|做不完|忙不过来|堆成山|压垮|压得|透不过气|想死(?!你|我)|分身乏术)/
  },
  {
    id: 'selfblame', label: '自责', valence: -0.66, arousal: 0.35, base: 0.58,
    re: /(自责|后悔|没用|废物|失败(?!率)|丢人|配不上|我不行|很差劲|真笨|太蠢|拖后腿|对不起|辜负|瞧不起自己)/
  },
  {
    id: 'numb', label: '麻木', valence: -0.4, arousal: 0.1, base: 0.5,
    re: /(麻木|无所谓|没感觉|空落落|行尸走肉|机械地|像个空壳)/
  },
  {
    id: 'calm', label: '平静', valence: 0.2, arousal: 0.28, base: 0.3,
    re: /(平静|还好|还行|踏实|放松|松了口气|缓过来|好多了|安心|稳住了)/
  },
  {
    id: 'happy', label: '开心', valence: 0.75, arousal: 0.62, base: 0.6,
    re: /(开心|高兴|太好了|爽(?!约)|舒服|满足|幸福|值得|兴奋|激动|惊喜|顺利|搞定|通过了|成了|交上去了)/
  },
  {
    id: 'hopeful', label: '期待', valence: 0.55, arousal: 0.5, base: 0.5,
    re: /(期待|盼着|等不及|有盼头|有希望|想试试|终于|有眉目)/
  }
];

/** 这些字面上带情绪、其实不是的写法，先等长遮掉，免得误报 */
const MASKS = [/积累|累计|累积|连累|拖累|麻烦|困难|困惑|困境|困住|困扰|哭笑不得|爽约|妈呀|我的妈|压力测试/g];

function mask(text) {
  let s = String(text || '');
  for (const re of MASKS) {
    re.lastIndex = 0;
    s = s.replace(re, m => '\u3000'.repeat(m.length));
  }
  return s;
}

/* ─────────────── 二、修饰：否定 / 程度 / 反复 ─────────────── */

/* 这些词里的"不/没/别"不表否定，别把"忍不住哭"读成"不哭"、"特别累"读成不累 */
const NEG_OK = /(不断|不仅|不但|不只|不过|不得不|忍不住|受不了|无不|无比|非常|特别|没想到|差点没|分别|区别)/;
const NEG = /(不|没|别|无|未|甭)/;

/**
 * 前面三四字里有没有否定。
 * 先按标点断开——"没事，还行"里的"没"管不到"还行"，
 * 不然一句"我还行"会被读成"不行"。
 */
function negated(text, start) {
  const pre = text.slice(Math.max(0, start - 5), start).split(/[，。！？；、,.!?;\s]/).pop();
  if (!pre) return false;
  if (NEG_OK.test(pre)) return false;
  return NEG.test(pre.slice(-3));
}

const DEG_LOW = /(有点|有些|稍微|略微|一点儿?|不太|没那么|还算|稍稍)/;
const DEG_HIGH = /(超级|特别|非常|极其|极度|太|好|很|真|巨|贼|越来越|更|最|相当|异常)/;
const DEG_SUF = /(死了|死了|爆了|坏了|到不行|得不行|极了|透了|疯了|得慌)/;

function degree(text, start, end, word) {
  // 只看本小句里的修饰："好烦啊，静不下心"里的"好"管不到后半句
  const pre = text.slice(Math.max(0, start - 6), start).split(/[，。！？；、,.!?;\s]/).pop();
  const suf = text.slice(end, end + 4);
  let mul = 1;
  if (DEG_LOW.test(pre)) mul = 0.72;
  else if (DEG_HIGH.test(pre)) mul = 1.28;
  // "累"+"死了"已经是一个词，别再叠一次
  if (DEG_SUF.test(suf) && !DEG_SUF.test(word)) mul *= 1.3;
  return mul;
}

/* ─────────────── 三、指向：这件事冲着谁、冲哪儿 ─────────────── */

const ABOUT = [
  { id: 'study', label: '学业', re: /(论文|作业|考试|考研|保研|考公|答辩|开题|组会|导师|绩点|挂科|课程|实验|报告|毕业|文献|复习|期末|期中|上课|留学|申请|offer|雅思|托福|竞赛|大创)/ },
  { id: 'work', label: '工作', re: /(加班|实习|项目|同事|老板|领导|KPI|绩效|裁员|面试|简历|上班|打工|客户|甲方|跳槽|试用期|工位)/ },
  { id: 'family', label: '家庭', re: /(爸妈|父母|家里|家人|奶奶|爷爷|外婆|外公|姥姥|姥爷|亲戚|回家|原生家庭|催婚|弟弟|妹妹|哥哥|姐姐|我爸|我妈)/ },
  { id: 'relation', label: '关系', re: /(室友|舍友|女朋友|男朋友|对象|恋人|朋友|分手|吵架|暗恋|结婚|闺蜜|兄弟|冷战|拉黑)/ },
  { id: 'health', label: '身体', re: /(头疼|头痛|失眠|胃疼|胃痛|胃不舒服|发烧|生病|医院|痛经|颈椎|腰疼|腰酸|体检|吃药|感冒|嗓子|口腔溃疡)/ },
  { id: 'sleep', label: '睡眠', re: /(熬夜|通宵|三点|两点|凌晨|睡不着|早醒|睡不好|睡不够|作息|黑白颠倒)/ },
  { id: 'money', label: '钱', re: /(房租|工资|生活费|穷|没钱|预算|花呗|贷款|还款|兼职|欠款|月光)/ },
  { id: 'self', label: '自己', re: /(我这个人|我自己|我是不是|配不上|没用|很差|不适合|怀疑自己|活着为什么)/ }
];

/**
 * 情绪词前面出现人称、而且中间没有别的动词，说明说的是别人的状态。
 * "我朋友最近很低落" → 说的是朋友；"我妈又催婚，烦死了" → 烦的是他自己。
 * 差别就在"那个人是不是这句话的主语"，所以要求人称紧贴着情绪词。
 */
const OTHER = /(他|她|室友|舍友|朋友|同学|同事|对象|男朋友|女朋友|我妈|我爸|导师|老板|家里人?)(最近|现在|一直|也|总是|老是|都|还|很|挺|特别|有点|有些|情绪|状态|整个人|这阵子){0,3}$/;

function aboutOf(text) {
  const out = [];
  for (const a of ABOUT) {
    const re = new RegExp(a.re.source, 'g');
    let n = 0;
    while (re.exec(text)) { n++; if (re.lastIndex === 0) break; }
    if (n) out.push({ id: a.id, label: a.label, hits: n });
  }
  return out.sort((x, y) => y.hits - x.hits);
}

/* ─────────────── 四、危机 ─────────────── */

/**
 * 危机只认"明确的"说法。夸张语（累死、笑死、想死你了）走的是重情绪，不是危机。
 * 宁可把"作业多到想死"当重压，也不把它当轻生——但两者的回复都要认真。
 */
const CRISIS = [
  /(想|要|准备|打算|计划)(去)?(自杀|轻生|结束(自己|生命|这一切)?|了结)/,
  /(不想|不愿|不想再|不想继续)(活|活着|活下去|醒过来|过下去)/,
  /(活着|生活|人生)(真|太|一点|也|都)?(没|没有|毫无)(意思|意义|希望|盼头|劲)/,
  /(不如|干脆|还是)(去)?死(了|掉)?(算了|吧)/,
  /(割腕|自残|跳楼|上吊|吞药|烧炭|卧轨)/,
  /(我)?(想|要)(彻底)?(消失|蒸发)(掉|了)?(算了|吧)?/,
  /(活不下去|不想撑了|到此为止吧)/
];

function crisisOf(text, now) {
  for (const re of CRISIS) {
    const m = re.exec(text);
    if (!m) continue;
    const pre = text.slice(Math.max(0, m.index - 10), m.index);
    return {
      hit: true,
      subject: OTHER.test(pre) ? 'other' : 'self',
      phrase: m[0].slice(0, 30),
      at: (now || new Date()).toISOString()
    };
  }
  return { hit: false, subject: 'self', phrase: '', at: null };
}

/* ─────────────── 五、读数 ─────────────── */

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/**
 * @param {string} text 用户这句话
 * @param {{now?:Date}} opts
 * @returns 读数，永远是同一个形状（没读到时 hit=false）
 */
function read(text, opts) {
  const o = opts || {};
  const now = o.now || new Date();
  const raw = String(text || '').slice(0, 600);
  const s = mask(raw);
  const crisis = crisisOf(s, now);

  // 收集命中：长的优先，同一段不重复计
  const hits = [];
  for (const e of LEX) {
    const re = new RegExp(e.re.source, 'g');
    let m;
    while ((m = re.exec(s))) {
      const start = m.index, end = start + m[0].length;
      if (m[0].length === 0) { re.lastIndex++; continue; }
      if (negated(s, start)) continue;
      // "累死"比"累"重，"烦爆了"比"烦"重——词本身已经带了力道，再补一档
      let v = e.base * degree(s, start, end, m[0]);
      if (/(死|爆|垮|瘫|趴|透顶)/.test(m[0])) v *= 1.28;
      hits.push({
        id: e.id, label: e.label, word: m[0], start, end,
        valence: e.valence, arousal: e.arousal,
        v: clamp(v, 0.05, 0.95)
      });
    }
  }
  hits.sort((a, b) => (b.end - b.start) - (a.end - a.start));
  const picked = [];
  for (const h of hits) {
    if (picked.some(p => h.start < p.end && p.start < h.end)) continue;
    picked.push(h);
  }
  // 同一类命中不止一次，按"独立事件"叠加；不同类取最高的那一类
  const byId = new Map();
  for (const h of picked) {
    const cur = byId.get(h.id) || { id: h.id, label: h.label, valence: h.valence, arousal: h.arousal, words: [], v: 0 };
    cur.v = 1 - (1 - cur.v) * (1 - h.v);
    cur.words.push(h.word);
    byId.set(h.id, cur);
  }
  const ranked = Array.from(byId.values()).sort((a, b) => b.v - a.v);
  const top = ranked[0] || null;

  let intensity = top ? top.v : 0;
  if (ranked.length > 1 && ranked[1].v >= 0.4) intensity = Math.min(0.95, intensity + 0.12);

  // 语气的力道：连打感叹号、句子很短，都是"顶到头了"的样子
  // "有点累"这种已经自己降过调的，不再因为句子短而加码
  const hedged = /(有点|有些|稍微|略微|一点儿?|不太|没那么|还算)/.test(s);
  const bangs = (s.match(/[！!]/g) || []).length;
  if (bangs >= 2) intensity = Math.min(0.95, intensity + 0.04);
  if (picked.length && !hedged && s.trim().length <= 8) intensity = Math.min(0.95, intensity + 0.02);
  intensity = clamp(intensity, 0, 0.95);

  const valence = ranked.length
    ? ranked.reduce((sum, x) => sum + x.valence * x.v, 0) / ranked.reduce((sum, x) => sum + x.v, 0)
    : 0;
  const arousal = ranked.length
    ? ranked.reduce((sum, x) => sum + x.arousal * x.v, 0) / ranked.reduce((sum, x) => sum + x.v, 0)
    : 0;

  const positive = valence > 0.15 && intensity >= 0.25;
  let level = 'light';
  if (crisis.hit) level = 'crisis';
  else if (intensity >= 0.7 || (top && top.id === 'overwhelmed')) level = 'heavy';
  else if (intensity >= 0.42) level = 'clear';
  if (positive) level = 'bright';

  const about = aboutOf(s);
  const need = detectNeed(raw, { intensity, level, positive });
  const subjHits = otherSubject(s, picked, raw);
  // 危机那句本身未必带人称（"…很低落，不想活了"），前面读到的对象更可信
  const subject = crisis.hit ? (subjHits === 'other' ? 'other' : crisis.subject) : subjHits;
  crisis.subject = subject;

  // 情绪词只留证据，不搬运整句话
  const evidence = picked.slice(0, 4).map(h => h.word);

  return {
    hit: !!top || crisis.hit,
    label: crisis.hit ? '危险' : (top ? top.label : ''),
    id: crisis.hit ? 'crisis' : (top ? top.id : ''),
    labels: ranked.map(x => ({ id: x.id, label: x.label, v: round2(x.v), words: x.words.slice(0, 3) })).slice(0, 3),
    valence: crisis.hit ? -1 : round2(valence),
    arousal: round2(arousal),
    intensity: crisis.hit ? 1 : round2(intensity),
    level,
    positive,
    about: about.slice(0, 3),
    need,
    subject,
    crisis,
    evidence,
    quote: raw.trim().slice(0, 60),
    text: raw.trim(),
    at: now.toISOString()
  };
}

function round2(v) { return Math.round(v * 100) / 100; }

/**
 * 他要什么：先被听见，还是想要办法。
 * 情绪重又没问"怎么办"的时候，默认先听——这时候递方案是打断。
 */
function detectNeed(text, st) {
  const ask = /(怎么办|咋办|怎么(办|才能|弄|做|调整|办才好)|如何|该不该|要不要|有什么(办法|建议)|能不能|帮我想|给我(个)?建议|出个主意|你说我)/;
  const listen = /(听我说|想说(说)?|陪我|聊聊|说说话|不想听建议|别给建议|安慰|就想发泄)/;
  if (listen.test(text)) return 'listen';
  if (ask.test(text)) return 'solve';
  if (st.level === 'heavy' || st.level === 'crisis') return 'listen';
  return st.positive ? 'none' : 'listen';
}

/** 说的是别人的事时，关怀对象是"你怎么应对"，不是给那个人下诊断 */
function otherSubject(text, hits, raw) {
  for (const h of hits) {
    const pre = text.slice(Math.max(0, h.start - 10), h.start);
    if (OTHER.test(pre)) return 'other';
  }
  return 'self';
}

/* ─────────────── 六、这几天的走势 ─────────────── */

const DAY = 864e5;

/**
 * 拿历史读数做对比：不是"情绪曲线"这种玄东西，只回答一句
 * "他这几天是一直在低位，还是今天偶尔掉一下"。
 */
function trend(history, now) {
  const nowT = (now || new Date()).getTime();
  const list = (history || []).filter(h => h && h.at && !h.crisis);
  const recent = list.filter(h => nowT - new Date(h.at).getTime() <= 3 * DAY);
  const before = list.filter(h => {
    const d = nowT - new Date(h.at).getTime();
    return d > 3 * DAY && d <= 10 * DAY;
  });
  const avg = arr => arr.length ? arr.reduce((s, h) => s + (Number(h.valence) || 0), 0) / arr.length : null;
  const ra = avg(recent), ba = avg(before);
  if (ra == null) return { dir: 'new', recent: null, before: ba, days: 0, line: '' };
  const days = new Set(recent.map(h => String(h.at).slice(0, 10))).size;
  let dir = 'flat';
  if (ba == null) dir = 'new';
  else if (ra - ba < -0.12) dir = 'worse';
  else if (ra - ba > 0.12) dir = 'better';

  const line = dir === 'worse'
    ? `近 ${days} 天一直在低位（出现过 ${recent.length} 次），不是今天偶发`
    : dir === 'better'
      ? `比前一周缓过来一些（近 ${days} 天 ${recent.length} 次）`
      : (recent.length >= 3 ? `这几天情绪起落都不小（近 ${days} 天 ${recent.length} 次）` : '');
  return { dir, recent: ra == null ? null : round2(ra), before: ba == null ? null : round2(ba), days, line };
}

/* ─────────────── 七、从档案里取旧事 ─────────────── */

const DIM_DOMAIN = {
  identity: 'study', skill: 'study', routine: 'life', health: 'life',
  interest: 'life', finance: 'life', social: 'family', personality: 'life',
  location: 'life', environment: null
};

/** 情绪指向 → 哪几维度的旧事最相关 */
const REL = {
  study: ['identity', 'skill', 'routine'],
  work: ['identity', 'skill', 'routine'],
  family: ['social'],
  relation: ['social'],
  health: ['health', 'routine'],
  sleep: ['routine', 'health'],
  money: ['finance'],
  self: ['personality']
};

/**
 * 只从已经归档的线索里取，不新造判断。
 * 返回按"跟这次情绪的相关度"排好的三组：学习 / 生活 / 家庭。
 */
function facts(state, m) {
  // 改口过的旧账不当证据：安慰他的时候引用一条他早就否掉的事，比不引用更伤人
  const clues = ((state && state.clues) || []).filter(c =>
    c && c.title && c.dim !== 'environment' && !c.supersededAt && (c.confidence || 0) >= 0.55);
  const relDims = new Set();
  for (const a of ((m && m.about) || [])) {
    for (const d of (REL[a.id] || [])) relDims.add(d);
  }
  const scored = clues.map(c => ({
    title: String(c.title).slice(0, 24),
    detail: String(c.detail || '').slice(0, 40),
    dim: c.dim,
    kind: c.kind,
    conf: c.confidence || 0,
    domain: DIM_DOMAIN[c.dim] || 'life',
    // 只有"能推出动作"的那几维才拿去做建议；"本科在读"这种身份摆进去只会显得像查户口
    actionable: ['routine', 'health', 'social', 'finance', 'interest', 'skill'].includes(c.dim),
    rel: relDims.has(c.dim) ? 1 : 0
  })).sort((x, y) => (y.rel - x.rel) || (y.conf - x.conf));

  const out = { study: [], life: [], family: [] };
  for (const c of scored) {
    if (!c.domain || !out[c.domain]) continue;
    if (out[c.domain].length >= 2) continue;
    if (out[c.domain].some(x => x.title === c.title)) continue;
    out[c.domain].push(c);
  }
  return out;
}

/* ─────────────── 八、给提示词的块 ─────────────── */

const LEVEL_WORD = { light: '轻', clear: '明显', heavy: '很重', crisis: '危险', bright: '不错' };

function aboutText(m) {
  return (m.about || []).map(a => a.label).join('、');
}

function needText(m) {
  return { listen: '先被听见（不是要方案）', solve: '想要办法', none: '只是说说' }[m.need] || '';
}

/** 旧事压成两行，够用就行；写成清单会让模型一条条念出来 */
function factLine(f) {
  const one = (list, tag) => list.slice(0, 1).map(c => `[${tag} ${Math.round(c.conf * 100)}%] ${c.title}${c.detail ? '：' + c.detail : ''}`).join('');
  return [one(f.study, '学习'), one(f.life, '生活'), one(f.family, '家庭')].filter(Boolean);
}

/**
 * 这一段是"这一轮的语气总闸"。风格管话怎么摆，这里管"先做人再做事"。
 */
function brief(m, state, opts) {
  if (!m || !m.hit) return '';
  const o = opts || {};
  const f = facts(state, m);
  const tr = o.trend || null;

  if (m.crisis.hit) {
    return `【安全优先：这句话里有轻生的意思】
他说的原话：「${m.quote}」
${m.crisis.subject === 'other' ? '他说的是别人的状态——他要的是"我该怎么帮这个人"，不是给那个人下判断。' : '这是他自己。'}

这一轮放下全部风格、侦探腔和玩笑，按下面做，一句都不要偏：
1. 第一句先落在人身上：承认他现在很难，不追问细节，不讲道理，不分析原因，不评判对错。
2. 不诊断、不贴标签：不说"你这是抑郁""你有心理问题"；也不替他保证"睡一觉就好了"。
3. 给一条能立刻用的路，写清号码：全国心理援助热线 12356（24 小时）；如果有立刻伤害自己的危险，拨 120，或叫身边的人过来陪他。
4. 不说"想开点""很多人都这样""你要为家人想想"；不承诺"我保证""我永远不会离开"。
5. 短：五句以内。最后一句留一个出口——"你想说就说，不想说也行，我在这儿。"
6. 不要在这条回复里推荐书、课程、计划表，也不要转到"那我们来看看怎么安排"。

${m.crisis.subject === 'other' ? '给他的建议围绕"怎么陪、怎么劝他去求助、什么时候该叫急救"，别教他给那个人做心理评估。' : ''}`;
  }

  const lines = f.study.length || f.life.length || f.family.length ? factLine(f) : [];

  if (m.positive) {
    return `【他这句话的情绪】${m.label}（${LEVEL_WORD[m.level] || ''}）
他心情不错。别把好情绪当病例来分析：接一句就好——最好接在他具体说的那件事上，然后正常把事办了。
不许说"看来你心情很好""你终于开心了"这种把人当观察对象的句子。
${lines.length ? '\n可以顺手带一句旧事（只带一条，别列清单）：\n' + lines.join('\n') : ''}`;
  }

  return `【他这句话的情绪】${m.label}（${LEVEL_WORD[m.level] || ''}）${m.intensity >= 0.55 ? `，强度 ${m.intensity}` : ''}
${aboutText(m) ? '冲着：' + aboutText(m) + '\n' : ''}他要的：${needText(m)}
${m.subject === 'other' ? '注意：他说的是别人的状态（家人/朋友/室友）。要接的是"你被这件事拖着"的累，不是给那个人下诊断。\n' : ''}${tr && tr.line ? '这几天：' + tr.line + '\n' : ''}他说的原话：「${m.quote}」

怎么接（这一条压过风格里的其他规矩）：
1. 第一句必须落在他的具体处境上——点出是什么事、什么时间，让他知道你听清了。不能是"我理解你""听起来你很累"这种谁都能说的句子。
2. ${m.need === 'solve' ? '他要办法：可以给，但先一句接住，再给办法；办法最多两条，要具体到今晚能做。' : m.level === 'heavy' ? '他很重：先不给方案，最多给一个今晚能做的小动作。别列三条建议，那是把他当项目管。' : '先接住，再给一个动作；他要更多再往下说。'}
3. 不许出现：加油／会好的／想开点／别想太多／我懂你／你要相信自己／很多人都这样／至少你还有……
4. 不诊断、不贴标签、不解释病因（不说"你这是焦虑""可能是抑郁"）。只说"听起来像……"，不往下定性。
5. 情绪重的时候篇幅反而要短：两到四句，比平时更短。轻的时候一句带过，别把人当病人。
6. 建议最多跨两个领域（学习/工作、生活、家庭里挑），每条都要能今天就做；宁可少给，不要凑满三条。
${lines.length ? '\n可以顺手用上的旧事（最多挑一条，自然地用，绝不说"根据你的档案"、也不要罗列）：\n' + lines.join('\n') : '\n档案里没有能接得上的旧事。那就只谈这一句，不要编造他以前说过什么。'}`;
}

/* ─────────────── 九、没有模型时，也得说句人话 ─────────────── */

const SAFETY = {
  hotline: '12356',
  text: '全国心理援助热线 12356（24 小时，免费）；如果有立刻伤害自己的危险，拨 120，或者叫身边的人先过来陪你。'
};

const ACK = {
  exhausted: ['连着这么耗，身体先替你喊停了。', '累到这个份上，不是你还不够努力，是电真的用完了。'],
  anxious: ['这事一直悬着没落地，人就松不下来。', '心提着的时候，比事情本身更耗人。'],
  low: ['这种提不起劲的时候，先别逼自己振作。', '听起来像是心里那口气一直没缓过来。'],
  irritable: ['烦到坐不住的时候，讲道理是没有用的。', '这口气憋着，谁劝都像风凉话。'],
  lonely: ['一个人扛这些，确实沉。', '这种没人可说的感觉，比事情本身更难受。'],
  wronged: ['被这么对待，觉得委屈是应该的。', '这口气不是你想多了，是真的不公平。'],
  overwhelmed: ['事情一起压过来的时候，谁都顶不住。', '不是你扛不住，是这一刻堆得太多了。'],
  selfblame: ['把错都往自己身上揽，是这种时候最容易做的事。', '你现在这些话，更像在怪自己，不是在描述事实。'],
  numb: ['什么都感觉不到，也是累到头的一种样子。', '麻了不代表没事，是撑太久了。']
};

const ACT = {
  exhausted: '今晚十一点半关灯，手机放到够不着的地方；明天的事写一行字就收工。',
  anxious: '把担心的事写成一句话，再写下一步最小的动作——只写一个，写完就停。',
  low: '出门走十分钟，不用带目的，走到路口回来也算。',
  irritable: '先离开这个环境十分钟，回来再处理那件事。',
  lonely: '给一个你信得过的人发条消息，不用说大事，说句"在干嘛"就行。',
  wronged: '先把这件事原样写下来，别急着反思自己哪里做错了。',
  overwhelmed: '只留一件今天必须做完的，其余全推到明天，推掉的写下来就不算丢。',
  selfblame: '把"我没用"改成具体的一句：这件事我还没做完。差别很大。',
  numb: '先做一件有身体感觉的事：洗把脸、下楼走一圈、把窗户打开。'
};

/**
 * 建议按领域给，只用档案里真有的东西。
 * 顺序有讲究：先给他正在烦的那一块，再补一块最容易被拖垮的；
 * 两条封顶——情绪重的时候列三条，是在把他当项目管。
 */
function adviceFor(m, f) {
  const about = new Set((m.about || []).map(a => a.id));
  const pick = list => (list || []).find(c => c.actionable);

  const studyAdvice = () => {
    if (about.has('work')) return { domain: '工作', text: '明天上班先把最烦的那件排在第一件做，做完再开消息。' };
    if (about.has('study')) return { domain: '学习', text: '论文/复习先只切半小时的一段，今天只做这一段，做完就停。' };
    const c = pick(f.study);
    return c ? { domain: '学习', text: `「${c.title}」这条还在，今天先按半小时切一刀，只做第一刀。` } : null;
  };

  const lifeAdvice = () => {
    // 疲惫那一档的动作本身就是作息建议，别再说一遍"早点睡"
    if (m.id === 'exhausted') return null;
    if (about.has('sleep') || about.has('health') || m.id === 'exhausted') {
      return { domain: '生活', text: '今晚别碰咖啡和浓茶，睡前一小时把屏幕放下；睡不着也别起来刷。' };
    }
    const c = pick(f.life);
    if (c) return { domain: '生活', text: `你之前那条「${c.title}」，今天别再往上加负荷了，先顾一头。` };
    return { domain: '生活', text: '今天先把吃饭和睡觉这两件小事守住，别的都可以往后放。' };
  };

  const familyAdvice = () => {
    if (about.has('family')) return { domain: '家庭', text: '家里那通电话可以晚两天再打，等你缓过来再说，不必今晚硬撑着聊。' };
    if (about.has('relation')) return { domain: '家庭', text: '把规矩摆到桌面上说一次就够：几点后戴耳机、灯几点关，不用忍到炸。' };
    const c = pick(f.family);
    return c ? { domain: '家庭', text: `「${c.title}」不用一次解决，这周挑一件最小的做了就行。` } : null;
  };

  const order = (about.has('family') || about.has('relation'))
    ? [familyAdvice, lifeAdvice, studyAdvice]
    : (about.has('health') || about.has('sleep'))
      ? [lifeAdvice, studyAdvice, familyAdvice]
      : [studyAdvice, lifeAdvice, familyAdvice];

  const out = [];
  const maxAdvice = m.level === 'heavy' ? 2 : 1;
  for (const fn of order) {
    const item = fn();
    if (item) out.push(item);
    if (out.length >= maxAdvice) break;
  }
  return out;
}

function hash(s) {
  let h = 0;
  const t = String(s || '');
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 9973;
  return h;
}

/**
 * 同一类情绪，轻重两套说法。
 * "有点累"和"撑不住了"用同一句"电用完了"，前者会觉得你夸张，后者会觉得你不懂。
 */
const ACK_SOFT = {
  exhausted: ['看着是有点乏了。', '这段时间耗得有点多。'],
  anxious: ['心里有点悬着，是吧。', '这事有点放不下。'],
  low: ['听着情绪不太高。', '有点提不起劲。'],
  irritable: ['这事确实让人上火。', '换谁都得烦一下。'],
  lonely: ['有点闷，是吧。', '这种时候容易觉得没人可说。'],
  wronged: ['这事搁谁身上都不舒服。'],
  overwhelmed: ['事情有点挤在一起了。'],
  selfblame: ['先别急着把账都算在自己头上。'],
  numb: ['有点提不起感觉。']
};

const POSITIVE = {
  study: '这一关过了，先让自己歇半小时，别立刻接下一件。',
  work: '这一段忙完了，今天别再往回找事做。',
  family: '家里这边顺了，心里就松一块。',
  relation: '这种事值得高兴一下，别急着往下赶。',
  health: '身体缓过来比什么都强，今天就别再加码了。',
  default: '听着不错。'
};

/** 心情好的时候不"关怀"，就接一句，别把人当观察对象 */
function positiveLine(m) {
  if (!m || !m.positive) return '';
  const about = (m.about || [])[0];
  if (about && POSITIVE[about.id]) return POSITIVE[about.id];
  if (m.label === '期待') return '那就往前推一步，别只停在想。';
  return POSITIVE.default;
}

/** 本地引擎的关怀回复：接住一句 + 一个动作 + 最多两条跨领域建议 */
function local(m, state, opts) {
  if (!m || !m.hit) return null;
  const o = opts || {};
  const tone = o.tone || {};
  if (m.crisis.hit) {
    const other = m.crisis.subject === 'other';
    const body = other
      ? `你说的是别人的状态，我听出来了。这件事压在你身上也不轻。\n` +
        `如果他已经在说不想活、或者有具体的做法，别一个人劝——打 ${SAFETY.hotline}（全国心理援助热线，24 小时），问接线员这种情况该怎么处理；有立刻的危险就拨 120，别让他独处。\n` +
        `你也不用把所有责任都接到自己身上。`
      : `这句话我认真接住了。你现在很难，这不是你的错，也不该一个人扛。\n` +
        `${SAFETY.text}\n` +
        `你想说就说，不想说也行，我在这儿。`;
    return { text: body, acts: [], advice: [], crisis: true };
  }

  // 好情绪不需要"关怀"，交给正常流程接一句就行
  if (m.positive) return null;

  /*
   * 他说的是别人的状态：接的是"你被这件事拖着"，
   * 不是替他分析那个人。所以不给那个人下判断，也不教他做心理评估。
   */
  if (m.subject === 'other') {
    const body = `你说的是他，不是你——可这件事也压在你身上。\n`
      + `先别急着把他拉出来：问一句"最近是不是特别难"，他愿意说就听，不想说就陪着，别急着给办法。\n`
      + `如果他一直是这个状态，劝他去看看医生，或者你打 12356 问一句"这种情况该怎么陪"。`;
    return { text: body, acts: [], advice: [], crisis: false };
  }

  const f = facts(state, m);
  const soft = (m.level === 'light' || m.level === 'clear') && ACK_SOFT[m.id];
  const pool = soft ? ACK_SOFT[m.id] : (ACK[m.id] || ACK.low);
  const ack = pool[hash(m.text) % pool.length];
  const about = (m.about || [])[0];

  // 第二句：把"冲什么"点出来——这是"听清了"和"听见了"的区别。
  // 只在很重的时候加，轻的时候加这句就成了夸张。
  const where = about
    ? ({ study: '学业', work: '工作', family: '家里', relation: '关系', health: '身体', sleep: '作息', money: '钱', self: '你自己' })[about.id] || ''
    : '';
  const head = where && m.level === 'heavy' ? `${ack}${where}那边，一件压着一件。` : ack;

  const acts = [];
  if (m.level === 'light') {
    // 轻的时候别上纲上线，给一个动作就够
    acts.push(ACT[m.id] || ACT.low);
  } else {
    acts.push(ACT[m.id] || ACT.overwhelmed);
  }

  // 只有很重的时候才跨领域给建议：轻的时候给一条就成了"你怎么这么多事"
  const advice = m.level === 'heavy' ? adviceFor(m, f) : [];
  // 接住的那句和动作并成一段：读起来是"我听见了，你先这样做"，不是四条并列的指令
  const parts = [head + '\n' + acts[0]].concat(advice.map(a => a.text));
  const keep = m.level === 'light' ? (tone.quietTail ? 1 : 2) : (tone.quietTail ? 3 : 4);
  const text = parts.slice(0, keep).join('\n');

  return { text, acts, advice, crisis: false };
}

/** 危机兜底：模型漏了求助渠道时，服务端补一条，不让它只停在"我很难过" */
function ensureSafety(text) {
  const s = String(text || '');
  if (!s) return s;
  if (/12356|120|110|心理援助|求助热线/.test(s)) return s;
  return s + '\n\n' + SAFETY.text;
}

/**
 * 每轮贴在最后的那一行锚点。
 * 系统提示太长，聊到第五六轮就淡了；紧挨着要生成的那句话再提一次"他这个状态该怎么接"。
 */
function anchorLine(m) {
  if (!m || !m.hit) return '';
  if (m.crisis.hit) return '放下风格，先接住人，给 12356，别给方案';
  if (m.positive) return `${m.label}——接一句就够，别分析他`;
  const short = m.intensity >= 0.7 ? '话少一点' : '一句带过';
  return `${m.label}${m.about && m.about[0] ? '·' + m.about[0].label : ''}——先接住，${m.need === 'solve' ? '再接办法' : short}`;
}

module.exports = {
  read, trend, facts, brief, local, ensureSafety, anchorLine, positiveLine,
  SAFETY, LEX, ABOUT, CRISIS, LEVEL_WORD, POSITIVE,
  mask, negated, degree, aboutOf, crisisOf, detectNeed,
  labelOf: id => (LEX.find(x => x.id === id) || {}).label || '',
  levelOf: m => (m && LEVEL_WORD[m.level]) || ''
};
