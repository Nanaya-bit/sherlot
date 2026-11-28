'use strict';
/**
 * 反问与质疑
 *  — 「你确定？」「我什么时候说过？」「你怎么知道我周末有空」不是"这条不要了"
 *  — 他质疑的是"你凭什么这么记/这么推"，要的是你把话收回来，或者把安排重做一遍
 *
 * 为什么单独一层：
 *   以前这些句子都掉进纠错那层。`FIX` 里的「记错」一命中，
 *   「你是不是记错了」就被当成"纠正"——residual 洗出个"是"，
 *   正好命中三条辣味线索，回一句"划掉了 3 条"。他只是在反问，档案被删了三条。
 *   没有东西可删时，回的是"好，这条不往档案里记"——听着像他刚要求记一条。
 *
 * 这一层只回答三件事：这句是不是在质疑、质疑的是哪一条（日程/画像/我上一句）、
 * 该怎么把它改回来。真动手由 server 落库，纯函数在这里，好测。
 *
 * 一条底线：反问里提到的日子**不能**当成新时间。
 *   「你确定是周日？」的意思是"不是周日"，照着"周日"改期，正好改反。
 */
const agenda = require('./agenda');
const offline = require('./offline');
const fact = require('./fact');

/* ---------------- 说法 ---------------- */

const CHALLENGE = [
  // 直接要凭据
  /(?:你)?(?:真的)?确定(?:吗|么|嘛)?|真的吗|真的假的|当真(?:吗)?|不至于吧|不是吧你/,
  /凭什么|谁说的|谁告诉你的|哪只眼睛/,
  /你(?:怎么|从哪|如何|凭什么)(?:知道|看出|得出|判断|晓得|断定)|哪[儿里]来的|怎么推(?:的|出来|出)|从哪(?:儿|里)?推/,
  // 反问"我什么时候说过"
  /我(?:什么|几)(?:时候|时|会儿|阵子)?(?:说|讲|提|交代)过|我(?:哪|什么)(?:儿|里|时候|有|有哪)?(?:说|讲|提)过|我(?:有|哪里)(?:说|讲)过/,
  // 明说"你弄错了"，但是问句
  /你(?:是不是)?(?:记|搞|弄|听|看|认)错|有没有搞错|搞错了吧|记错了吧|弄混(?:了|了吧)/,
  /瞎猜|乱猜|胡猜|编的吧|编造|胡诌|你猜的吧/,
  // 对着安排本身发问
  /这也(?:叫|算)|那也(?:叫|算)|这算什么|算什么(?:安排|日程|提醒)/,
  /为什么(?:这么|这样|给我)(?:安排|记|定|写|排)|凭什么(?:这么|这样)(?:安排|记|定)/,
  /这不对吧|那不对吧/,
  /*
   * 他质疑的是"你到底做了没有"（"你这也没给我在日历里记上啊"）。
   * 这句以前掉进"否定自己"那一路，回的是"好，这条不往档案里记"——
   * 他明明是在催你记，你却跟他确认"不记了"。
   */
  /这(?:也|怎么|怎么又)?没(?:给我)?.{0,6}?(?:记|写|放|落|加)|怎么没(?:给我)?(?:记|写)|日历(?:里|上)?.{0,4}?没/,
  /你(?:到底)?(?:记没记|记住了吗|记了吗)/
];

/** 这一句是在催"你到底做了没有"，不是否认自己说过 */
const UNRECORDED = /这(?:也|怎么|怎么又)?没(?:给我)?.{0,6}?(?:记|写|放|落|加)|怎么没(?:给我)?(?:记|写)|日历(?:里|上)?.{0,4}?没|你(?:到底)?(?:记没记|记住了吗|记了吗)/;

/*
 * 「我没说自己能吃辣啊」「我又没说过要开会」——他在否认"我说过这句"，
 * 不是在改口，也不是在撤哪条日程，是被记岔了以后的一句抱怨。
 *
 * 以前这类句子没有任何一层接住：没有问号，上面那些「你确定吗」
 * 「我什么时候说过」也套不上，于是掉进纠正层，回一句
 * "好，这条不往档案里记"——听着像他刚要求记点什么；
 * 模型那头还会顺着这句再抽一条线索（标题就是原句），甚至把
 * "是这阵子变了，还是我记岔了"再问一遍。他本来就在抱怨被记岔，
 * 越回越像在审他。
 *
 * 判据收得紧：只认"我 + 没 + 说/讲/提 + 一个取值引子（过/自己/要/会…）"，
 * 「我没说清楚」「我没说几点」这种在讲表达，不算否认；
 * 「我什么时候说过」交给下面 CHALLENGE 那条老路——那是在要出处，
 * 档案里真有就摆原话，不能一律认错。
 */
const DENY_SAID = /我(?:又|根本|压根|从来|本来|确实|的确)?(?:没|并没有|没有)(?:说|讲|提)(?:过|自己|要|会|能|想|打算|喜欢|爱)/;
/** 主语是别人（"他说我没说过"）：那是转述，不接 */
const OTHER_SAY = /^(?:我们?的?)?(?:室友|舍友|同学|朋友|同事|导师|老板|男友|女友|对象|老公|老婆|妈|爸|哥哥|姐姐|弟弟|妹妹|他|她)/;

function isDenial(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 40) return false;
  if (OTHER_SAY.test(t)) return false;
  return DENY_SAID.test(t);
}

/**
 * 认错的话：先认，再给台阶，不追问、不记账。
 * 他从这句里想听到的是"是我记岔了，不是你的问题"，
 * 不是"这跟你之前不一样，到底是哪一个"。
 */
function denialLine(t, mood) {
  const frag = String(t || '')
    .replace(DENY_SAID, ' ')
    .replace(/[，,。；;！!？?、\s]/g, '')
    .replace(/^(?:要|会|想|打算|准备)/, '')
    .replace(/[啊呀呢嘛吧了的哦嗯吗]/g, '')
    .replace(/这话|这句|这个|那个/g, '');
  const what = frag.length >= 2 ? '「' + frag.slice(0, 12) + '」' : '这句';
  // 他本来就在气头上（句尾"啊/呀"、"又没"、"根本"，或者 mood 读到了）：
  // 多认一句，别只讲流程。情绪价值不是把话说软，是先认下"让你费劲了"。
  const annoyed = /[啊呀]\s*[。.!！]?\s*$|真是的|到底|又(?:没|不)|根本|压根/.test(String(t || ''));
  const sorry = (annoyed || (mood && mood.hit && !mood.positive)) ? '还让你费劲解释一遍，是我不好。' : '';
  return '是我记岔了，对不住。' + sorry + what + '不是你原话，是我自己往上接的。'
    + '这话我不该往档案里记，也不追着问了——你要纠正就说一句；不想提，就当我没问。';
}

/**
 * 模型有时候会把这种句子原样抽成一条线索（"我没说自己能吃辣啊" 95%）。
 * 那不是他的口味，是他在反驳——这种线索不收。
 * 只拦标题本身就是否认句的；标题是"不吃辣"、出处是这句话的，照收。
 */
function clueOk(c) {
  const title = String((c && c.title) || '');
  if (!title) return true;
  return !isDenial(title);
}

// 一边质疑、一边已经把新的说出来了（陈述句）：那是纠正，交给纠错那层
const ACTING = /(?:改|换|挪|推迟|提前|取消|删|划掉|别记|不用记|忘掉|应该是|其实是|实际是|而是)/;
/*
 * 这几句是纯反问，哪怕里面带着日子也不算"新时间"：
 * 「我什么时候说过周末去爬山」里的"周末"是他质疑的那个说法，
 * 「凭什么给我记在周六」里的"周六"是他不满的那个安排——都不是他新给的时间。
 */
const RHETORIC = /我(?:什么|几)(?:时候|时|会儿|阵子)?(?:说|讲|提|交代)过|我(?:哪|什么)(?:儿|里|时候)(?:说|讲|提)过|你(?:怎么|从哪|如何)(?:知道|看出|得出)|凭什么|谁说的|谁告诉|这也(?:叫|算)|那也(?:叫|算)|这算什么|为什么(?:这么|这样|给我)(?:安排|记|定|写|排)/;

/* 洗掉质疑话术，剩下的才是"他在说哪件事" */
const NOISE = /(?:你|您|我|俺|咱|到底|究竟|真的|确定|凭什么|怎么|为什么|什么时候|啥时候|几时|哪儿|哪里|哪|有没有|是不是|说过|讲过|提过|交代过|记错|搞错|弄错|听错|看错|瞎猜|乱猜|胡猜|编造|胡诌|这就|也叫|也算|这么|这样|这么些|的|了|吧|吗|呢|啊|呀|嘛|这|那|个|句|话|东西|事儿|事)/g;

/* ---------------- 小工具 ---------------- */

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function endOfDay(d) {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}
function sameDay(a, b) {
  const x = new Date(a), y = new Date(b);
  return !isNaN(x) && !isNaN(y)
    && x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}
function inRange(rem, day) {
  if (!rem || !rem.dueAt) return false;
  const a = startOfDay(rem.dueAt).getTime();
  const b = rem.untilAt ? new Date(rem.untilAt).getTime() : endOfDay(rem.dueAt).getTime();
  const d = startOfDay(day).getTime();
  return d >= a && d <= b;
}
/** 洗掉质疑话术，留实词（"我什么时候说过去爬山了" → "去爬山"） */
function core(text) {
  const s = String(text || '').replace(NOISE, '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').trim();
  // "喝蜜雪冰城""去爬山"：开头那个动词不是名字的一部分，比对时摘掉
  return s.replace(/^[喝吃去在想要做买看学玩聊]/, '') || s;
}

/** q 里的二字片段，有多少出现在 blob 里：短句比对用这个，比整体相似度准 */
function cover(q, blob) {
  const a = String(q || ''), b = String(blob || '');
  if (!a || !b || a.length < 2) return 0;
  if (b.includes(a)) return 1;
  let hit = 0, all = 0;
  for (let i = 0; i < a.length - 1; i++) {
    const g = a.slice(i, i + 2);
    all++;
    if (b.includes(g)) hit++;
  }
  return all ? hit / all : 0;
}

/* ---------------- 这句是不是在质疑 ---------------- */

function isDoubt(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 40) return false;
  // 否认自己说过：没有问号、没有"你确定"，照样是质疑
  if (isDenial(t)) return true;
  if (!CHALLENGE.some(re => re.test(t))) return false;
  /*
   * 带问号的、或者在陈述新的东西（"改到周五"）——后者是纠正，让纠错那层去改，
   * 这里只接"纯质疑"。没问号又没说新东西的（"你搞错了吧"）仍然算质疑。
   */
  const asked = /[?？]/.test(t) || /吗|么|嘛|呢/.test(t);
  if (!asked && !RHETORIC.test(t)) {
    if (ACTING.test(t)) return false;
    // 没问号、又给了一个具体日子（"你搞错了吧，我周四就走了"）：他在改，不是在问
    const w = offline.parseWhen(t, new Date());
    if (w && w.due) return false;
  }
  // "对不对""是不是这样"是在求确认，不是质疑（"你确定吗"不在此列）
  // 注意"这不对吧"里也含"对吧"，那是质疑，别被这条误伤
  if (/对不对|是不是这样|(?:^|[^不])对吧/.test(t) && !/确定|凭什么|怎么知道|什么时候/.test(t)) return false;
  return true;
}

/**
 * 这条日程的时间，是不是他自己说的。
 * @returns {{level:'day+clock'|'day'|'', quote:string}}
 *   day+clock：日子和钟点都出自他的话；day：只有日子是他的；''：都是我填的
 *
 * 为什么要查：他自己说"周六上午九点"，他质疑的是别的（目的地、要不要去），
 * 这时候把时间打回"待定"，等于抹掉他刚说过的话。反过来，
 * 「我什么时候说过周末去爬山」——这句他真的说过，就该把原话摆回去，而不是认错。
 */
function fromUser(rem, state, now) {
  if (!rem || !rem.dueAt) return { level: '', quote: '', first: '' };
  const msgs = (state.messages || []).filter(m => m && m.role === 'user' && m.content).slice(-14);
  const tt = agenda.norm(rem.title);
  // 最早那句提到这件事的原话：「我什么时候说过要去爬山」就该拿它回
  const first = msgs.find(m => {
    const t2 = agenda.norm(String(m.content));
    return tt.length >= 2 && (t2.includes(tt) || agenda.similarity(tt, t2) >= 0.4);
  });
  const firstQ = first ? String(first.content).slice(0, 30) : '';
  let dayOnly = '';
  for (const m of msgs) {
    const txt = String(m.content);
    const w = offline.parseWhen(txt, now);
    if (!w || !w.due) continue;
    const hit = sameDay(w.due, rem.dueAt) || (w.span && inRange(rem, w.due));
    if (!hit) continue;
    const t2 = agenda.norm(txt);
    const like = !!tt && (t2.includes(tt) || agenda.similarity(tt, t2) >= 0.4);
    if (!like && !/两天|都在|整个|全程|这几天/.test(txt) && rem.vague) continue;
    if (w.clock && (like || !rem.vague)) return { level: 'day+clock', quote: txt.slice(0, 30), first: firstQ };
    if (!dayOnly) dayOnly = txt.slice(0, 30);
  }
  return { level: dayOnly ? 'day' : '', quote: dayOnly, first: firstQ };
}

/* ---------------- 质疑的是哪一条 ---------------- */

/** 挑一条日程：他嘴里提到的事项/日子优先，其次是我上一句提到的那条 */
function pickSchedule(text, q, state, now, lastAsst) {
  const list = (state.reminders || []).filter(r => r && !r.done && r.dueAt);
  if (!list.length) return null;
  const w = offline.parseWhen(text, now);
  let best = null, bestScore = 0;
  for (const r of list) {
    let s = 0;
    const title = agenda.norm(r.title);
    const blob = title + ' ' + agenda.norm(String(r.detail || ''));
    if (q && q.length >= 2) {
      if (title.includes(q) || q.includes(title) || blob.includes(q)) s += 0.7;
      else if (agenda.similarity(q, blob) >= 0.5 || cover(q, blob) >= 0.5) s += 0.5;
    }
    if (w && w.due) {
      if (sameDay(w.due, r.dueAt)) s += 0.35;
      else if (w.span && inRange(r, w.due)) s += 0.3;
    }
    // 他什么也没点名（"你确定？"）：我上一句提到的那条就是他要问的。
    // 他嘴里点了别的事，就别拿我上一句去抢——那会把他问的画像也按到日程上。
    if (!q && lastAsst && r.title && String(lastAsst).includes(String(r.title))) s += 0.5;
    if (s > bestScore) { bestScore = s; best = r; }
  }
  if (bestScore >= 0.5) return { item: best, score: bestScore };
  /*
   * 手上只有一条、他又没说别的（"你确定？"最常见的场景）：那多半就是它。
   * 但如果他嘴里提到的是一件事，跟这条一个字都不沾（"你凭什么说我爱喝奶茶"），
   * 就别硬按上去——分数给到 0，让画像那头去接。
   */
  if (list.length === 1) {
    const only = list[0];
    // 他嘴里的日子正好是这条的日子（"为什么给我记在周六"）：也算指着它
    if (w && w.due && (sameDay(w.due, only.dueAt) || (w.span && inRange(only, w.due)))) {
      return { item: only, score: 0.55 };
    }
    const meh = !q || q.length < 3 || cover(q, agenda.norm(only.title)) >= 0.3;
    return meh ? { item: only, score: 0.3 } : null;
  }
  return null;
}

/** 挑一两条画像：标题沾上就行 */
function pickClues(text, q, state) {
  const list = (state.clues || []).filter(c => c && c.title);
  if (!list.length || !q || q.length < 2) return [];
  const hits = [];
  for (const c of list) {
    const title = agenda.norm(c.title);
    const blob = title + ' ' + agenda.norm(String(c.detail || '') + ' ' + String(c.keyword || ''));
    let s = 0;
    if (title.includes(q) || q.includes(title)) s = 1;
    else if (blob.includes(q)) s = 0.75;
    else if (agenda.similarity(q, blob) >= 0.55 || agenda.similarity(q, title) >= 0.6) s = 0.55;
    else if (cover(q, blob) >= 0.4 || cover(q, title) >= 0.5) s = 0.5;
    if (s >= 0.5) hits.push({ c, s });
  }
  return hits.sort((a, b) => b.s - a.s).slice(0, 2).map(x => x.c);
}

/* ---------------- 怎么回 ---------------- */

/** 日程：先说清它是怎么来的；时间是我填的就当场退回去，他说过就把原话摆回来 */
function schedulePlan(t, rem, state, now, lastAsst) {
  const src = fromUser(rem, state, now);
  const when = offline.fmtDue(new Date(rem.dueAt), now);
  const d0 = new Date(rem.dueAt);
  const day = offline.fmtDayWord(d0, now);
  const hhmm = String(d0.getHours()).padStart(2, '0') + ':' + String(d0.getMinutes()).padStart(2, '0');
  /*
   * 上一次已经把他的原话摆过一遍了，他这回明说"我没说过"：
   * 那就是真没这回事，别再拿同一句糊他。只对"同一件事 + 否认"生效——
   * 「这也叫安排？」是在嫌安排得不好，不是在否认说过，不能撤。
   */
  const DENIAL = /我(?:什么|几)(?:时候|时|会儿)?(?:说|讲|提|交代)过|我没(?:说|讲|提)过|没这回事|我没打算|我没要|你(?:肯定)?记错了|你搞错了吧/;
  const defended = DENIAL.test(t)
    && /照你说的|你原话|你说过/.test(String(lastAsst || ''))
    && String(lastAsst || '').includes(String(rem.title));

  if (rem.vague) {
    // 本来就只占着日历、不响铃：没什么可收回的，把这一点说清就行
    return {
      kind: 'schedule',
      acts: [],
      line: '「' + rem.title + '」现在只是先占在' + day + '这一格上，钟点还没定，到点不会响。'
        + '你要是不去，说一声我撤掉；要改日子，就说改成哪天。'
    };
  }

  /*
   * 他嫌的是"这个安排本身不行"（"这也叫安排？""为什么给我记在周六"）：
   * 那不是否认说过，是让你重排。别摆原话、也别撤，直接把这条摊开问新时间。
   */
  if (/这也(?:叫|算)|那也(?:叫|算)|这算什么|为什么(?:这么|这样|给我)|凭什么(?:这么|这样|给我)/.test(t)) {
    return {
      kind: 'schedule',
      acts: [],
      line: '那这条我重排——现在挂在 ' + when + ' · ' + rem.title + '。你想挪到哪天、几点？说一句我就改。',
      pending: {
        need: 'clock',
        moveId: rem.id,
        title: rem.title,
        dueAt: rem.dueAt,
        day,
        src: t.slice(0, 160),
        question: '「' + rem.title + '」挪到哪天、几点？'
      }
    };
  }

  /*
   * 「你确定明天有考试吗」——这是要你确认一条事实，不是质疑你怎么记的。
   * 照实答，别把时间打回待定（那会把一条好端端的日程弄成占位）。
   */
  if (/确定.{1,20}吗\s*[?？]?$/.test(t)) {
    return {
      kind: 'schedule',
      acts: [],
      line: '这条记的是 ' + when + ' · ' + rem.title + '。'
        + (rem.vague ? '只占着日历，钟点还没定。' : '')
    };
  }

  if (src.level === 'day+clock') {
    if (defended) {
      // 摆过原话他还要否：撤掉。留着一条他说没说过的事，比撤掉更糟
      return {
        kind: 'schedule',
        acts: [{ op: 'delete', id: rem.id }],
        line: '行，那这条我撤掉——你说没这回事，我就不留了。要办的时候再说一句，我重新记。'
      };
    }
    const quotes = [];
    if (src.first && src.first !== src.quote) quotes.push('「' + src.first + '」');
    quotes.push('「' + src.quote + '」');
    return {
      kind: 'schedule',
      acts: [],
      line: '「' + rem.title + '」不是我编的——你说过' + quotes.join('、') + '，我照这个记的（' + when + '）。'
        + '要挪就说改成哪天、几点；要撤就说撤掉。'
    };
  }

  /* 日子或钟点里有我替你先填的：退回"没定"，再让他自己给一个 */
  const patch = {
    vague: true,
    untilAt: endOfDay(rem.dueAt).toISOString(),
    payload: null,
    payloadStatus: 'idle',
    leadMinutes: null,
    leadAsked: true,
    firedAt: null
  };
  const what = src.level === 'day'
    ? '日子是你说的（「' + src.quote + '」），' + hhmm + ' 这个点是我先填的'
    : '哪天、几点都是我替你填的（你只说"周末"，我就填了周六九点）';
  return {
    kind: 'schedule',
    acts: [{ op: 'move', id: rem.id, patch }],
    line: '你说得对，' + what + '，你没说过这个点。我把「' + rem.title + '」退回没定钟点，先不响铃——'
      + '到底哪天、几点？',
    pending: {
      need: 'clock',
      moveId: rem.id,
      title: rem.title,
      dueAt: rem.dueAt,
      day,
      src: t.slice(0, 160),
      question: '「' + rem.title + '」定在哪天、几点？'
    }
  };
}

/** 画像：给出出处，并把这条降成"不当真"，但不划掉 */
function cluePlan(list) {
  const single = list.length === 1;
  const names = list.map(c => '「' + c.title + '」').join('、');
  const one = list[0];
  const ev = (one.evidence && one.evidence[0] && one.evidence[0].quote) || one.detail || '';
  const from = !ev
    ? '是我自己推的，没跟你确认过'
    : single ? '是从你说的「' + String(ev).slice(0, 30) + '」推的' : '是从你说过的话里推的';
  return {
    kind: 'clue',
    acts: list.map(c => ({ op: 'doubt', id: c.id })),
    line: names + (single ? '这条' : '这两条') + from
      + '。既然不对，我先不拿它当真，也不再照它猜。实际是哪种？你说一句，我按你说的改。'
  };
}

/** 指不到具体哪一条：认自己那句，别装作在改档案 */
function selfLine(lastAsst, q) {
  let frag = String(lastAsst || '').replace(/\s+/g, ' ').trim();
  // 他问的那件事，我上一句根本没提：别硬把上一句拉过来当靶子
  if (q && q.length >= 2 && cover(q, frag) < 0.2) frag = '';
  // 上一句本来就是我认错的话：别再拿它套一层，否则越说越像复读
  if (/哪儿不对你点一句|不是替你定下来|这条我撤掉——你说没这回事|这句我确实没凭据/.test(frag)) frag = '';
  if (!frag) return '这句我确实没凭据，是我自己接的。你说是怎样的，我按你说的改。';
  const cut = frag.length > 34 ? frag.slice(0, 34) + '…' : frag;
  // 上一句是问句：他质疑的是"你凭什么问"，不是"你凭什么记"
  if (/[?？]\s*$/.test(frag) || /几点|哪天|还是|要不要|是不是/.test(frag)) {
    return '我刚那句「' + cut + '」是在问你，不是替你定下来。'
      + '不想定就先搁着，这条不记了；要定就说个时间。';
  }
  return '我刚说「' + cut + '」，那句是我自己往下接的一步，你没这么说过。'
    + '哪儿不对你点一句，我收回重说。';
}

/* ---------------- 主入口 ---------------- */

/**
 * @param {string} text 他这一句
 * @param {object} state 档案（reminders / clues / messages）
 * @param {Date} now
 * @param {{lastAsst?:string}} [opt] 上一句我说的话（"你确定？"要指着它）
 * @returns {{kind:string, acts:Array, line:string, pending?:object}|null}
 */
function plan(text, state, now, opt) {
  const t = String(text || '').trim();
  if (!state || !isDoubt(t)) return null;
  /*
   * 他质疑的是"我说错了一个说法"（"你确定这是舞台剧？"）：
   * 这一层只能摆出处、只能认"是我自己接的"，说不出它到底是什么。
   * 让开——下面会去外面核，核完再答。他要的是对的答案，不是一句道歉。
   */
  if (fact.isChallenge(t)) return null;
  const n = now ? new Date(now) : new Date();
  const lastAsst = opt && opt.lastAsst;
  const q = core(t);

  /*
   * "你这也没给我在日历里记上啊"：他要的是补记，不是撤。
   * 先把话认下来，再照着上一条原话问时间——别回"好，这条不往档案里记"。
   */
  if (UNRECORDED.test(t)) {
    const prev = String((opt && opt.prevUser) || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    return {
      kind: 'repair',
      acts: [],
      line: (prev ? '「' + prev + '」这条我确实没落到日历里，是我的问题。' : '这条我确实没落到日历里，是我的问题。')
        + '它该挂在哪天、几点？说一句我就记上。'
    };
  }

  /*
   * 他在否认自己说过（"我没说自己能吃辣啊"）：这不是在改口，也不是在撤单。
   *
   * 只有一种例外：这条日程的日子和钟点都是他亲口说的（"周六上午九点去爬山"）。
   * 那他否认的是别的事，不是"没说过这句"，该把原话摆回去，不能认错；
   * 剩下的（多半是画像、是模型自己往上接的一步）一律认错，不摆出处——
   * 他本来就在抱怨被记岔，再拿"是从你说的某句推的"去顶，只会更像狡辩。
   */
  if (isDenial(t)) {
    const hit = pickSchedule(t, q, state, n, lastAsst);
    if (hit && fromUser(hit.item, state, n).level === 'day+clock') {
      return schedulePlan(t, hit.item, state, n, lastAsst);
    }
    return { kind: 'none', acts: [], line: denialLine(t, opt && opt.mood) };
  }

  const sched = pickSchedule(t, q, state, n, lastAsst);
  const clues = pickClues(t, q, state);
  /*
   * 他嘴里点的是画像（"我什么时候说过我喝蜜雪冰城"）：哪怕手上只有一条日程，
   * 也不能把这话按到那条日程上——它跟"爬山"一点关系都没有。
   */
  /*
   * 「你确定是周日吗」：他点的那天跟库里那条对不上——照实纠回来，别认错。
   * 手上只有一条的时候才敢说，多于一条就不猜是哪条。
   */
  if (/确定.{1,20}吗\s*[?？]?$/.test(t)) {
    const list = (state.reminders || []).filter(r => r && !r.done && r.dueAt);
    const w = offline.parseWhen(t, n);
    if (list.length === 1 && w && w.due && !w.span && !sameDay(w.due, list[0].dueAt)) {
      return {
        kind: 'schedule',
        acts: [],
        line: '不是' + offline.fmtDayWord(w.due, n) + '——这条记的是 '
          + offline.fmtDue(new Date(list[0].dueAt), n) + ' · ' + list[0].title + '。'
      };
    }
  }

  if (clues.length && (!sched || sched.score < 0.7)) return cluePlan(clues);
  if (sched) return schedulePlan(t, sched.item, state, n, lastAsst);
  if (clues.length) return cluePlan(clues);
  return { kind: 'none', acts: [], line: selfLine(lastAsst, q) };
}

module.exports = { plan, isDoubt, isDenial, clueOk, denialLine, core, fromUser };
