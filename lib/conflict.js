'use strict';
/**
 * Sherlot · 改口（同维度 · 同话题 · 取值相反）
 *
 * 档案是"它心里的你"。这个"你"一定会猜错——人本来就会变：
 * 去年在上海，今年搬到北京；上个月还熬到两点，这个月十一点就睡了。
 *
 * 以前遇到这种情况，它只是默默再记一条。于是档案里"本科在读"和"研究生在读"
 * 并排放着，两条都算数，推理链随手挑一条用，结论就跟着歪——
 * 而它自己一句都不提，你还以为它记对了。
 *
 * 这里做三件事，一件都不少：
 *   1) 认出来：同一维度、同一话题、两个取值互斥（不能同时成立）；
 *   2) 说出来：「这跟你之前不一样：我这儿记的是「本科在读」，你刚说的是
 *      「研究生在读」。是升学了，还是我记岔了？」——它是猜的，猜错就得自己开口问；
 *   3) 改账：旧的那条不删（删了就没有"它曾经怎么以为"的证据），标成"被改口"，
 *      从此不参与推理、不进提示词；新的那条写进去，并记着它是从哪条改过来的。
 *
 * 为什么不用"字符串不一样"来判断：那不是"取值相反"，是"说了别的话"。
 * 「喜欢甜」和「喜欢猫」都在兴趣维度，但它们不打架。所以每个话题都要有
 * 明确的取值域（本科 / 硕士 / 博士 这种），才有资格叫"相反"。
 * 一个话题都认不出来的句子，这里一句都不说——宁可不提，也不冤枉他。
 */

/*
 * 说的是别人，不是他：「我室友不吃辣」「他最近搬到北京了」——
 * 这些话里也有取值，但改的不是他自己的账。
 * 只在句首认（"我室友…""他…"），不整句扫，免得"我"和"他"一块出现时误杀。
 */
const OTHER_SUBJECT = /^(?:我们?)?(?:的)?(?:室友|舍友|同学|朋友|同事|导师|老板|男友|女友|对象|老公|老婆|妈|爸|爸妈|哥哥|姐姐|弟弟|妹妹|他|她)/;

/** 同一话题的取值：key 用来比，label 说给人听，title 写进档案 */
function V(key, label, title, re) {
  return { key, label, title, re };
}

/*
 * 判"否定"：取值前面挂着"不/没"，这个取值就不算说过。
 * 「我不是本科生，我读研一了」——本科生被否掉，读研才是现在的事。
 *
 * 这里必须按"小句"判，不能只看紧挨着的几个字：
 * 「我不喜欢吃辣」里"不"和"吃辣"隔着一个"喜欢"，
 * 「我没说自己能吃辣」里隔着"说自己能"——只盯结尾的话，这两句都会被读成
 * "他能吃辣"，于是它一边说"这跟你之前不一样"，一边把档案改反。
 * 所以规则是：同一小句里、否定词之后 6 个字以内、中间没有转折，就算被否定；
 * 逗号/句号/但/不过另起一截，前一截的否定不往后传染。
 */
const CLAUSE_BREAK = /[，,。；;！!？?、\n]/;
const TURN_WORD = /但|不过|可是|其实|只是|而是|却|反而/;
const NEG_CHAR = /[不没别未非甭否]/;
/** 「忍不住/不得不」里的"不"不是否定，先摘掉免得误判 */
const FAKE_NEG = /不但|不仅|不光|忍不住|不得不|不禁|不由得|差点|好不容易/g;
/** 不只是"不"：讨厌/拒绝/怕 这类明确排斥的说法同样算否掉 */
const NEG_WORD = /讨厌|拒绝|受不了|吃不消|过敏|忌口/;
/** 否定跑到后面去了：「我吃辣不太行」「吃辣我受不了」 */
const NEG_AFTER = /^[^，,。；;！!？?、\n]{0,5}?(?:不了|不太行|不行|吃不消|受不了|过敏|难受|胃疼|拉肚子|伤胃)/;

/** 取值所在的那一小句，从上一个标点之后算起 */
function headOf(t, index) {
  let start = 0;
  for (let k = index - 1; k >= 0; k--) {
    if (CLAUSE_BREAK.test(t[k])) { start = k + 1; break; }
  }
  // 转折词之后另算一截：「我不饿但是能吃辣」说的是能吃辣
  const head = t.slice(start, index).replace(FAKE_NEG, '');
  const parts = head.split(TURN_WORD);
  return parts[parts.length - 1] || '';
}

/** 这个取值在这句话里是不是被否掉了 */
function negated(t, index, len) {
  const head = headOf(t, index);
  if (NEG_WORD.test(head)) return true;
  let at = -1;
  for (let k = 0; k < head.length; k++) if (NEG_CHAR.test(head[k])) at = k;
  // 否定与取值之间只允许夹几个修饰词（太/怎么/喜欢/能/会/吃…）
  if (at >= 0 && head.length - at - 1 <= 6) return true;
  const tail = t.slice(index + (len || 0), index + (len || 0) + 8);
  return NEG_AFTER.test(tail);
}

const ASK = '是这阵子变了，还是我记岔了？';

/** 学历的高低：只用来决定问"是升学了吗"还是问"是不是变了"，不做别的判断 */
const DEGREE_RANK = { bachelor: 1, master: 2, phd: 3 };

const SLOTS = [
  {
    id: 'degree',
    dim: 'identity',
    topic: '学历阶段',
    // 往上走就是升学；往回说（研一 → 本科）不能问"是升学了吗"，
    // 那是替他把话往一个方向拧
    ask: h => (DEGREE_RANK[h.now.key] || 0) > (DEGREE_RANK[h.old.was.key] || 0)
      ? '是升学了，还是我记岔了？'
      : ASK,
    values: [
      V('phd', '在读博士', '博士在读', /博士/),
      V('master', '在读硕士', '研究生在读', /硕士|研究生|研[一二三]|读研/),
      V('bachelor', '本科在读', '本科在读', /本科|大[一二三四]/)
    ]
  },
  {
    id: 'major',
    dim: 'identity',
    topic: '学科方向',
    ask: '是换方向了，还是我记岔了？',
    values: [
      V('econ', '经管方向', '经管方向', /经管|经济|金融|管理|商科|会计|政策/),
      V('eng', '工科方向', '工科方向', /工科|计算机|软件工程|自动化|机械|电子|土木|材料/),
      V('sci', '理科方向', '理科方向', /理科|数学|物理|化学|生物/),
      V('arts', '文科方向', '文科方向', /文科|文学|历史|哲学|新闻|法学/),
      V('med', '医学方向', '医学方向', /医学|临床|药学/),
      V('art', '艺术方向', '艺术方向', /艺术|美术|设计|音乐/)
    ]
  },
  {
    id: 'city',
    dim: 'location',
    topic: '常驻地',
    ask: '是搬了家，还是我记岔了？',
    read: readCity,
    values: CITIES().map(c => V(c, c, '常驻地：' + c, new RegExp(c)))
  },
  {
    id: 'sleep',
    dim: 'routine',
    topic: '作息',
    ask: '是这阵子作息变了，还是我记岔了？',
    read: readSleep,
    values: [
      V('early', '睡得挺早（十一点前后）', '作息偏早（23 点前睡）', /不熬夜|早睡|按时睡/),
      V('late', '熬到很晚', '作息偏晚（凌晨才睡）', /熬夜|通宵|晚睡|睡得晚|夜型|作息偏晚/)
    ]
  },
  {
    id: 'spicy',
    dim: 'interest',
    topic: '吃辣',
    values: [
      // "不"和"辣"之间常隔着"喜欢/太能/怎么"——不带上这几个字，
      // 「我不喜欢吃辣」就只剩后半截"吃辣"能匹配，等于把话听反
      V('no', '不太吃辣', '不吃辣', /(?:不|没|别|忌|怕|讨厌|拒绝)(?:太|怎么|多|大|很|是|喜欢|爱|能|会|可以|敢|碰|沾|吃|要|想|习惯|算)?[^，,。；;！!？?、\n]{0,3}?辣|吃不了辣/),
      V('yes', '能吃辣', '能吃辣', /吃辣|无辣不欢|爱吃辣/)
    ]
  },
  {
    id: 'sweet',
    dim: 'interest',
    topic: '甜食',
    values: [
      V('no', '不太吃甜', '控糖·不吃甜', /(?:不|没|别|戒|控|怕|讨厌|拒绝)(?:太|怎么|多|大|很|是|喜欢|爱|能|吃|喝|碰|沾|想)?[^，,。；;！!？?、\n]{0,3}?(?:甜|糖)/),
      V('yes', '喜欢甜食', '喜欢甜食', /吃甜|爱吃甜|喜欢甜|甜食|甜品|甜党/)
    ]
  },
  {
    id: 'coffee',
    dim: 'interest',
    topic: '咖啡',
    values: [
      V('no', '不喝咖啡', '不喝咖啡', /(?:不|没|别|戒|怕|讨厌|拒绝)(?:太|怎么|多|大|很|是|喜欢|爱|能|喝|碰|沾|想)?[^，,。；;！!？?、\n]{0,3}?咖啡/),
      V('yes', '喝咖啡', '喝咖啡', /喝咖啡|每天一杯|咖啡/)
    ]
  },
  {
    id: 'exercise',
    dim: 'routine',
    topic: '运动',
    values: [
      V('no', '基本不运动', '基本不运动', /(?:不|没|别|很少|懒得|从不|不再)(?:太|怎么|多|大|很|是|喜欢|爱|能|会|去|想)?[^，,。；;！!？?、\n]{0,3}?(?:运动|跑步|健身|锻炼)|懒得动/),
      V('yes', '有运动习惯', '有运动习惯', /运动|跑步|健身|锻炼|打球|游泳/)
    ]
  },
  {
    id: 'stack',
    dim: 'skill',
    topic: '主力语言',
    values: [
      V('python', '主力用 Python', '主力 Python', /Python|python/),
      V('cpp', '主力用 C/C++', '主力 C/C++', /C\+\+|C\/C\+\+|C语言/),
      V('java', '主力用 Java', '主力 Java', /Java(?!Script)/),
      V('js', '主力用 JavaScript', '主力 JavaScript', /JavaScript|Node\.?js|\bJS\b/)
    ]
  }
];

function CITIES() {
  return ['上海', '北京', '深圳', '杭州', '成都', '广州', '武汉', '南京',
    '西安', '天津', '重庆', '苏州', '厦门', '长沙', '合肥', '青岛', '大连', '哈尔滨'];
}

/**
 * 说的话里认不出"人在哪"就不算：「下周去北京开会」「回老家」都不是搬家。
 * 只有"搬/定居/住在"这种明说是常驻的说法才算；档案里的标题
 * （「活动半径在上海」「在北京活动」）没有动词，就直接认城市名。
 */
function readCity(s) {
  const t = String(s || '');
  if (!t) return null;
  const NAME = '(上海|北京|深圳|杭州|成都|广州|武汉|南京|西安|天津|重庆|苏州|厦门|长沙|合肥|青岛|大连|哈尔滨)';
  // 明说搬过去：句子里同时提到"开会"也照样算搬家
  const moved = t.match(new RegExp('(?:搬到|搬去|搬来|搬家到|定居在?|落户)' + NAME));
  if (moved) return moved[1];
  // 只是去一趟：出差、旅游、开会、面试，都不是常驻地变了
  if (/老家|出差|旅游|去玩|玩几天|路过|开会|面试|探亲|[去到飞往]/.test(t)) return null;
  const live = t.match(new RegExp('(?:住在|常驻|人在|现在在|最近在|一直在)' + NAME));
  if (live) return live[1];
  const hit = t.match(new RegExp(NAME));
  return hit ? hit[1] : null;
}

/**
 * 作息：先看"不熬夜了"这类改口的说法，再看钟点。
 * 「两点才睡」是晚，「十一点就睡」是早；「十二点睡」是零点，仍算晚。
 */
function readSleep(s) {
  const t = String(s || '');
  if (!t) return null;
  if (/作息偏早|不熬夜|早睡|按时睡|作息规律/.test(t)) return 'early';
  // 「不怎么熬夜」「不想熬夜了」也是早睡——不能因为句子里有"熬夜"两个字就判晚
  if (/(?:不|没|别|很少|不再|不怎么|戒了)[^，,。；;！!？?、\n]{0,6}?(?:熬夜|晚睡|通宵)/.test(t)) return 'early';
  if (/作息偏晚|熬夜|通宵|晚睡|睡得晚|夜型/.test(t)) return 'late';
  if (/(?:凌晨|半夜)?\s*[一二两三四1-4]\s*点(?:多|半)?\s*(?:才|以后|之后|左右)?\s*睡/.test(t)) return 'late';
  if (/(?:十二点|0点|零点)\s*(?:才|以后|之后)?\s*睡/.test(t)) return 'late';
  if (/(?:十点|十一点|10\s*点|11\s*点)\s*(?:就|之前|前|半)?\s*睡/.test(t)) return 'early';
  return null;
}

/**
 * 从一段话里读出这个话题的取值。
 * 一句话里出现两个取值（"我不是本科生，我读研一了"）：被否定的不算，剩下最后说的那个算。
 */
function readValue(slot, str) {
  const t = String(str || '');
  if (!t) return null;
  if (slot.read) {
    const key = slot.read(t);
    return key ? (slot.values.find(v => v.key === key) || null) : null;
  }
  let best = null;
  let at = -1;
  for (const v of slot.values) {
    const re = new RegExp(v.re.source, v.re.flags.includes('g') ? v.re.flags : v.re.flags + 'g');
    let m;
    while ((m = re.exec(t))) {
      // 被否掉的那半句不算说过：「我不喜欢吃辣」里的"吃辣"不是取值
      if (!negated(t, m.index, m[0].length) && m.index >= at) { best = v; at = m.index; }
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  return best;
}

function slotOf(id) {
  return SLOTS.find(s => s.id === id) || null;
}

/**
 * 旧账说的是哪个取值。
 * 改口写下的那条自带 slot/value，直接信它；别再去标题里猜——
 * 「否认能吃辣」这种标题里有个"能吃辣"，纯按文字读会读成反面。
 */
function valueOfClue(slot, c) {
  if (c && c.slot === slot.id && c.value) {
    const v = slot.values.find(x => x.key === c.value);
    if (v) return v;
  }
  return readValue(slot, c && c.title);
}

/** 他是在说"我什么时候说过这话"，不是在新报一个取值 */
const META_TALK = /(?:没|不)(?:说|讲|提|表示|承认)(?:过|自己|我|他|她)|我(?:什么|啥|哪|几)(?:时候|会儿|时)(?:说|讲|提)|记错了|记岔了|你记错|你别乱/;

/** 刚刚同一个话题已经问过一遍：他回一句澄清的话，不该被同一句反问再堵一次 */
const REPEAT_MS = 10 * 60 * 1000;
function justAsked(clues, slot, nowV, now) {
  const at = now ? new Date(now).getTime() : Date.now();
  return clues.some(c => c && c.slot === slot.id && c.value === nowV.key && c.replaces
    && c.at && at - new Date(c.at).getTime() < REPEAT_MS);
}

/**
 * 这一句是不是在改口。
 * 返回 null 表示没事发生——认不出话题、档案里没有旧账、旧账取值一样，都不算。
 */
function detect(text, state, now) {
  const t = String(text || '').trim();
  if (!t || t.length > 80) return null;
  // 提问、假设、转述别人的情况，都不是在说他自己
  if (/[?？]\s*$|[吗么]\s*[。！]?$|如果|假如|假设|要是|据说|听说/.test(t)) return null;
  // 主语是室友/他/我妈，说的是别人：不改他自己的账
  if (OTHER_SUBJECT.test(t)) return null;
  // 「我没说自己能吃辣啊」「我什么时候说过」是在纠正它，不是改口——
  // 再顺着这句话改账，就成了"他说他没说过，于是记成他说过"
  if (META_TALK.test(t)) return null;
  const clues = (state && state.clues) || [];
  if (!clues.length) return null;

  let best = null;
  for (const slot of SLOTS) {
    const nowV = readValue(slot, t);
    if (!nowV) continue;
    if (justAsked(clues, slot, nowV, now)) continue;
    const olds = [];
    for (const c of clues) {
      if (!c || !c.title || c.supersededAt) continue;
      if (c.dim !== slot.dim) continue;
      if ((c.confidence || 0) < 0.5) continue;
      const was = valueOfClue(slot, c);
      if (!was || was.key === nowV.key) continue;
      olds.push({ id: c.id, title: c.title, confidence: c.confidence || 0, was });
    }
    if (!olds.length) continue;
    // 旧账常常不止一条（同一件事被记过两三遍）：报最硬的那条，其余一起改
    olds.sort((a, b) => b.confidence - a.confidence);
    /*
     * 他绕了一圈又回来说"还是老样子"：之前被改口掉、取值正好等于新说法的那条，
     * 该重新算数——不然档案里会一直躺着一张"已改口"的旧卡，说的正是现在的事。
     */
    const revives = [];
    for (const c of clues) {
      if (!c || !c.supersededAt || c.dim !== slot.dim) continue;
      const was = valueOfClue(slot, c);
      if (was && was.key === nowV.key) revives.push(c.id);
    }
    const hit = {
      slot: slot.id,
      dim: slot.dim,
      topic: slot.topic,
      at: (now ? new Date(now) : new Date()).toISOString(),
      old: olds[0],
      olds,
      revives,
      now: nowV,
      text: t.slice(0, 80)
    };
    if (!best || hit.old.confidence > best.old.confidence) best = hit;
  }
  if (best) best.line = lineOf(best);
  return best;
}

/** 说出来那一句：先承认"跟你之前不一样"，再问哪个算 */
function lineOf(hit) {
  const slot = slotOf(hit.slot);
  const ask = typeof slot === 'object' && slot
    ? (typeof slot.ask === 'function' ? slot.ask(hit) : (slot.ask || ASK))
    : ASK;
  return '这跟你之前不一样：我这儿记的是「' + hit.old.title + '」，'
    + '你刚说的是「' + hit.now.title + '」。' + ask;
}

/**
 * 要写进新档案的那条线索。
 * replaces 交给 store.mergeClue 处理：它会把旧账标成"被改口"，并 save。
 */
function clueFor(hit, text) {
  return {
    dim: hit.dim,
    kind: 'fact',
    title: hit.now.title,
    detail: '改口自「' + hit.old.title + '」',
    confidence: 0.86,
    evidence: String(text || hit.text || '').slice(0, 80),
    reasoning: '同一话题前后取值互斥，按新说法改账',
    slot: hit.slot,
    value: hit.now.key,
    replaces: hit.old.id,
    supersedes: (hit.olds || [{ id: hit.old.id }]).map(o => o.id),
    revives: (hit.revives || []).filter(Boolean)
  };
}

/**
 * 同一句里被规则拆歪的那几条要摘掉。
 * 「我最近不熬夜了，十一点就睡」——关键词还是"熬夜"，规则会写一条"作息偏晚"；
 * 再不摘，档案里就同时有"偏早"和"偏晚"，刚改的账当场又歪回去。
 */
function pruneTurnClues(hit, clues) {
  const slot = slotOf(hit.slot);
  if (!slot) return (clues || []).slice();
  return (clues || []).filter(c => {
    if (!c || c.dim !== hit.dim) return true;
    const v = readValue(slot, c.title);
    return !v || v.key === hit.now.key;
  });
}

/* ---------------- 已被改口的旧账，不参与推理 ---------------- */

/** 凡是"用它来推断、来播报、来写提示词"的地方，都该只看还作数的那些 */
function live(clues) {
  return (clues || []).filter(c => c && !c.supersededAt);
}

function isLive(clue) {
  return !!clue && !clue.supersededAt;
}

module.exports = {
  SLOTS, detect, lineOf, clueFor, pruneTurnClues, readValue, slotOf, live, isLive,
  ASK
};
