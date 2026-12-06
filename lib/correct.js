'use strict';
/**
 * 纠正
 *  — 他说的和记下的不一样时，改「那一条」，而不是再记一条
 *  — 他说「不是这样」时，把推错的那条线索撤掉
 *
 * 为什么单独一层：
 *   以前「不是明天，是后天」会被 parseWhen 认成"明天"，再落一条新日程；
 *   「取消明天的会」被闸门当成"否定句"直接丢掉——原以为要改的那条原封不动，
 *   他纠正了一次，日历上反而多出一条错的和一条对的。
 *
 * 这一层只做三件事：认出"这是在纠正"、找到"纠正的是哪一条"、算出"改成什么"。
 * 具体删/改由 server 落库，纯函数在这里，好测。
 */
const agenda = require('./agenda');
const offline = require('./offline');
const ddl = require('./ddl');
const doubt = require('./doubt');
const vent = require('./vent');
const fact = require('./fact');
const sites = require('./sites');

/* ---------------- 说法 ---------------- */

// 明确在纠错（"说错了""不对""应该是"）
const FIX = /说错|记错|弄错|搞错|推错|判错|猜错|记反|有误|不对|错了|不是这(?:个|条|样|件事)|不是那么回事|应该是|其实是|实际是|准确地说|准确说|我指的是|改成|改到|改在|换到|换成|挪到|调到|推迟到|提前到|延后到|延到/;
/*
 * 情绪写在脸上（"好烦，不想体测"）：这种人不是来撤单的。
 * 只认带劲的说法——单一个"烦""累"会误伤"麻烦你帮我改到明天""我累计算一下"。
 */
const MOODY = /好烦|烦死|太烦|真烦|很烦|烦人|心累|好累|累死|太累|要崩|崩了|想哭|受不了|顶不住|气死|无语|摆烂/;
// "不是 X，是 Y"：前半句是错的，后半句是对的
const NOTX = /不是([^，。；！？,.!?]{1,12}?)[，,]?\s*(?:而)?是/;
// "改到 Y" 这类换时间的说法
const SWAP = /(?:改成|改到|改在|换到|换成|挪到|调到|推迟到|提前到|延后到|延到)/;
// 撤掉：这条不要了
const DROP_RECORD = /取消|删掉|删了|删吧|删除|去掉|划掉|撤掉|清掉|别提醒|不用提醒|别再提醒|不用记|别记了|忘掉|忘了吧/;
// 说的是"这件事我不去了"：也算撤，但必须事项对得上才敢动
const DROP_ACT = /不算了|不用去了|不去了|不去|不参加|不用了/;
const DROP = new RegExp(DROP_RECORD.source + '|' + DROP_ACT.source);
// 他在否定一件关于自己的事（不是日程，是画像）
// "我下周不在上海"：人称和时间词之间会夹东西，所以中间放开几个字（不含"不/没"）
const DENY_SELF = /^(?:我|俺|咱)?(?:[^不没]{0,4})?(?:不是|不在|不住|并没有|没有|没(?!有)|不(?:喜欢|爱(?:吃|喝)?|吃|喝|住|在|想|打算|准备))/;
/*
 * 但"没有"不一定是"我没这回事"。
 *
 * 「没有啊，我在夸你很可爱」是冲着我说的一句话：他在否认我那句自嘲，
 * 不是在撤档案。以前它也命中 DENY_SELF，回一句"好，这条不往档案里记"——
 * 被夸了一句，收到的是一张收条。
 * 主语不是你（"猜你没听说过…""你应该没有…"）时，这句就不是在说自己。
 */
const ABOUT_YOU = /^(?:猜|我猜|我想|我看|觉得|感觉|看来|估计|难怪|怪不得)?\s*(?:你|您|他|她|它)/;
/** 冲我来的、带温度的一句：夸、谢、心疼——都不该走"撤档/改口"那条路 */
const TO_ME = /(?:夸|可爱|喜欢你|爱你|你真好|你太(?:好|可爱|厉害)|你厉害|你牛|懂我|谢谢|多谢|辛苦了|感动|暖)/;
/*
 * "不想说"是拒绝回答，不是"不去了"。
 *
 * agenda.NEGATE 里有「不想」，于是一句"不想说，明天下午三点开会"被读成
 * "明天三点那个会我不去了"——差点把真日程撤掉。判否定之前先把"不想说话"
 * 这类话摘掉；后面若还有真正的否定（"明天的会不去了"）照样认得出。
 */
const TALK_DECLINE = /不想说|不想讲|不想提|不想聊|不想答|不想回答|别问了?|不要问|不用问|保密|私事|隐私|无可奉告|拒绝回答/g;
/*
 * 问句里的否定词不是"这条不要了"。
 *
 * 「明天不用上班吗？」「你是不是不喜欢吃辣？」是在问，不是在改账；
 * 以前它们一律掉进"否定自己"那一路，回一句"好，这条不往档案里记"——
 * 他要的答案就这么被一张收条顶掉了，模型连开口的机会都没有。
 *
 * 但问句里明摆着是让我动手的（"能帮我取消明天的会吗"）还得照办：
 * 那是托付，只是说得客气一点。
 */
const ASK_FORM = /[?？]\s*$|[吗嘛呢]\s*[。.!！]?\s*$|是不是|有没有|对不对|行不行|好不好|能不能|可不可以|要不要|为什么|怎么(?:办|了|会|能|不|这么)|难道|多少|什么|哪[个些款家儿里]|推荐/;
// "为什么不能取消""凭什么删我的"是在质问，不是在托付：先认出来，别当请求
const ASK_WHY = /为什么|为啥|凭什么|怎么(?:不能|不|没)|难道/;
const ASK_ACT = /(?:帮我|给我|替我|麻烦你?|请你|能不能|可不可以|能否|能|可以)\s*(?:把|将)?\s*[^不没别]{0,8}?(?:取消|删掉|删了|删除|划掉|撤掉|改到|改在|改成|换到|换成|挪到|推迟|提前|提醒我|记一下|记下|记上|安排)/;
const ASK_NEG_MODAL = /不能|不可以|没法|无法|不会/g;
/** 这句是在问，不是在交代（托付式的问句不算：那是让我动手） */
function isAsking(text) {
  const t = String(text || '').trim();
  if (!t || !ASK_FORM.test(t)) return false;
  if (ASK_WHY.test(t)) return true;
  // "不能取消吗"里的"能取消"不是请求：先把否定情态摘掉再认
  return !ASK_ACT.test(t.replace(ASK_NEG_MODAL, ' '));
}
// 时间词：从"要纠正的那半句"里摘出去，剩下的才是事项
const TIMEISH = /(?:大?后天|明天|明日|明早|明晚|明儿|今天|今日|今晚|今早|下下(?:个)?(?:周|星期|礼拜)|下周|这周|本周|周末|月底|月初|下下个?月|下个月|这个月|本月|年底|年末|明年|下个?季度|(?:下下|下|这|本)?(?:个)?(?:周|星期|礼拜)[一二三四五六日天]|(?:下下|下|这|本)(?:个)?(?:周|星期|礼拜)|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|[一二两三四五六七八九十]{1,3}\s*月\s*[一二两三四五六七八九十]{1,3}\s*[日号]|\d{1,2}\s*[日号]|[一二两三四五六七八九十]{1,3}\s*[日号]|\d+\s*天(?:以)?后|\d+\s*(?:个)?\s*(?:周|星期|礼拜)(?:以)?后|\d+\s*(?:个)?\s*月(?:以)?后|凌晨|早上|早晨|清早|上午|中午|下午|傍晚|晚上|夜里|晚间|\d{1,2}\s*[:：]\s*\d{1,2}|(?:\d{1,2}|[一二两三四五六七八九十]{1,3})\s*点(?:半|\d{1,2}\s*分?)?)/g;

/* ---------------- 小工具 ---------------- */

function norm(s) {
  return agenda.norm(s);
}

/** 判"否定"之前先把"不想说话"这类拒绝摘出去，免得被当成"不去了" */
function talkless(text) {
  return String(text || '').replace(TALK_DECLINE, ' ');
}

/** 把"要纠正的那半句"洗成事项：去掉说法、时间、语气词 */
function residual(text) {
  return String(text || '')
    .replace(FIX, ' ')
    .replace(DROP, ' ')
    // "能帮我取消明天的会吗"：洗掉"能帮我"这类客套，剩下"明天的会"才是事项
    .replace(/^(?:能不能|可不可以|帮我|给我|替我|麻烦|请你?|您|能|可以)+/, ' ')
    // 「不喜欢甜的」里真正要摘出来的是"甜的"，不是"不喜欢"这四个字
    .replace(/(?:并不|从来|根本|其实)?(?:不|没|没有)(?:再|太|怎么|那么)?(?:喜欢|爱喝|爱吃|爱|吃|喝|住|在|是|会|想|要|打算|准备|算|说|说过|去)/g, ' ')
    .replace(TIMEISH, ' ')
    // 「高程的时间还是改成那天全天」：洗出"高程时间是"，跟"高程期末考"只沾 0.14。
    // "时间/时候/日期"不是在说事项的名字，先摘掉，剩下的"高程"才认得出是哪条。
    .replace(/时间|时候|日期|日子|还是|或者|而是|就是/g, ' ')
    // "那个提醒""这条记录"是在指代，不是在说事项的名字
    .replace(/这条|那条|这个|那个|提醒|日程|待办|记录|事项|事情/g, ' ')
    // "能不能/可不可以"整块拿掉；单个"会/能"是正文（开会、会员），不能顺手删
    .replace(/能不能|可不可以|可以/g, ' ')
    .replace(/[我你他她它咱咱们的把被的了吧啊呢呀哦嘛吗先就那这个也都还再要一下看看说过]/g, '')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '')
    .trim();
}

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const md = d => (d.getMonth() + 1) + '/' + d.getDate();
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
/** 占位那条覆盖到这一天吗 */
function inRange(rem, day) {
  if (!rem || !rem.dueAt) return false;
  const a = new Date(rem.dueAt).getTime();
  const b = rem.untilAt ? new Date(rem.untilAt).getTime() : endOfDay(rem.dueAt).getTime();
  const d = startOfDay(day).getTime();
  return d >= startOfDay(a).getTime() && d <= b;
}

/** 给人看的时间：占位的说"全天/整段"，定好点的说"明天 15:00" */
function whenText(rem, now) {
  if (!rem || !rem.dueAt) return '未定时间';
  const d = new Date(rem.dueAt);
  if (isNaN(d.getTime())) return '未定时间';
  if (rem.vague) {
    const u = rem.untilAt ? new Date(rem.untilAt) : null;
    const part = rem.slotPart || '';
    if (u && !isNaN(u.getTime()) && startOfDay(u).getTime() !== startOfDay(d).getTime()) {
      return md(d) + '–' + md(u) + (part ? ' ' + part : '') + '（还没定几点）';
    }
    return offline.fmtDayWord(d, now) + ' ' + (part || '全天') + '（还没定几点）';
  }
  // 期限（"下周一之前"）：整天的事，响在截止那天晚上八点
  if (rem.allDay) {
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    return offline.fmtDayWord(d, now) + ' 全天（截止 · ' + hm + ' 提你）';
  }
  // 会响的一段（"写三天""25号到30号出差"）：说开头，也说到哪天
  const u2 = rem.untilAt ? new Date(rem.untilAt) : null;
  if (u2 && !isNaN(u2.getTime()) && startOfDay(u2).getTime() > startOfDay(d).getTime()) {
    return offline.fmtDue(d, now) + ' 起，到 ' + md(u2);
  }
  return offline.fmtDue(d, now);
}

/* ---------------- 一句话是不是在纠正 ---------------- */

/** "我不…"才是在说自己；"你没有/猜你没"是在说我 */
function selfDeny(text) {
  const t = String(text || '');
  return DENY_SELF.test(t) && !ABOUT_YOU.test(t);
}

function isCorrection(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  /*
   * 反问、质疑不是纠正：「你是不是记错了」是在问"你凭什么"，不是在改哪一条。
   * 以前它命中 FIX 里的「记错」，接着被当成"纠正那半句"，洗出个"是"字去划线索。
   */
  if (doubt.isDoubt(t)) return false;
  // 带否定词的问句是在问，不是在改：「明天不用上班吗」「你是不是不喜欢吃辣」
  if (isAsking(t)) return false;
  // "对不对""是不是"是在求确认，不是纠错
  if (/对不对|是不是这样|不是吧|不对吗|不对吧/.test(t)) return false;
  if (/不是[^，。；！？]{0,12}就是/.test(t)) return false;   // "不是明天就是后天"：他自己也没定
  const negate = agenda.NEGATE.test(t) && !agenda.NEGATE_EXEMPT.test(t);
  return FIX.test(t) || NOTX.test(t) || SWAP.test(t) || DROP.test(t)
    || (negate && agenda.TIME.test(t))
    || (selfDeny(t) && !agenda.TIME.test(t));
}

/**
 * 把一句纠正拆成"错的那半句 / 对的那半句"。
 * 不是 X，是 Y      → old=X, neu=Y
 * 改到 Y / 换成 Y   → old='', neu=Y
 * 我说错了，是 Y     → old='我说错了', neu=Y
 */
function splitFix(text) {
  const t = String(text || '').trim();
  const m = t.match(NOTX);
  if (m) {
    const cut = m.index + m[0].length;
    return { old: m[1], neu: t.slice(cut), pivot: 'notx' };
  }
  const s = t.match(SWAP);
  if (s) {
    return { old: t.slice(0, s.index), neu: t.slice(s.index + s[0].length), pivot: 'swap' };
  }
  if (/说错|记错|弄错|搞错|推错|判错|猜错|记反|不对|错了/.test(t) && /[，,；;]/.test(t)) {
    const i = t.search(/[，,；;]/);
    return { old: t.slice(0, i), neu: t.slice(i + 1), pivot: 'err' };
  }
  return { old: '', neu: t, pivot: '' };
}

/* ---------------- 找"要改的是哪一条" ---------------- */

/**
 * @returns {{item:object}|{ambiguous:Array}|null}
 */
function targetOf(text, fix, reminders, now) {
  const list = (reminders || []).filter(r => r && !r.done);
  if (!list.length) return null;

  const oldTxt = String(fix.old || '').trim();
  const q = residual(oldTxt || (fix.pivot ? '' : text));
  // 只有"被否掉的那半句"里的时间才算旧时间；"改到周五"的周五是新时间，不能拿来筛
  let day = null;
  const dw = oldTxt ? offline.parseWhen(oldTxt, now) : (fix.pivot ? null : offline.parseWhen(text, now));
  if (dw && dw.due && !dw.span) day = dw.due;

  const scoreOf = r => {
    const title = norm(r.title);
    const blob = norm(String(r.title || '') + ' ' + String(r.detail || ''));
    let s = 0;
    if (q) {
      s = agenda.similarity(q, blob);
      if (title.includes(q) || blob.includes(q)) s = Math.max(s, 0.7);
    }
    if (day && sameDay(day, r.dueAt)) s += 0.4;
    if (day && r.vague && inRange(r, day)) s += 0.3;
    return s;
  };

  const scored = list.map(r => ({ r, s: scoreOf(r) })).sort((a, b) => b.s - a.s);
  const top = scored[0];
  if (top && top.s >= 0.6) {
    // 并列第一：两条一样像，别猜
    if (scored[1] && scored[1].s >= top.s - 0.08 && scored[1].s >= 0.6) {
      return { ambiguous: scored.filter(x => x.s >= top.s - 0.08).map(x => x.r) };
    }
    return { item: top.r, why: 'match' };
  }

  // 事项对不上，就按"那一天"找
  if (day) {
    const onDay = list.filter(r => (sameDay(day, r.dueAt) && !r.vague) || (r.vague && inRange(r, day)));
    if (onDay.length === 1) return { item: onDay[0], why: 'day' };
    if (onDay.length > 1) {
      // 那天有几条，但他嘴里说了事项：只留像的
      const like = onDay.filter(r => q && (norm(r.title).includes(q) || agenda.similarity(q, r.title) >= 0.5));
      if (like.length === 1) return { item: like[0], why: 'match' };
      /*
       * 他说的是"明天不想高数小测"，那天挂着的三条（欠钱、有考试、还想干）
       * 一条也不像"小测"——这时候摊开问"你要动哪一条"，等于逼他从三个
       * 不相干的东西里挑一个，他自己也知道挑不对。没有就是没有，
       * 交给下面那句"没有对应的那条"，别摆一张对不上的清单。
       * 他没点名（"把明天的都取消了"）时 q 是空的，照旧摊开问。
       */
      if (q && !like.length) return null;
      return { ambiguous: like.length ? like : onDay };
    }
  }

  // 只有一条没做完：他说"那个/这条"就是它（这条线索最弱，交给调用方再判一次）
  if (list.length === 1) return { item: list[0], why: 'single' };
  return null;
}

/* ---------------- 改成什么时候 ---------------- */

const PAST_MOVE = '那个时间已经过了，原日程没有改动。请给一个新的时间。';
const INVALID_MOVE = '没核对出可用的改期时间，原日程没有改动。';

function hasDateWord(text) {
  return agenda.DAY.test(text) || !!offline.domOf(text);
}

/** 时间可以分两截说，但不能从另一件事里借钟点、日期或时长。 */
function matchesMoveTopic(text, item) {
  return agenda.splitClauses(text).every(clause => {
    const bare = clause.replace(/(?:就行|就好了|好了|也行|都可以|可以)[吧呢啊呀]*$/, '');
    if (offline.looksVague(bare) || agenda.onlyTime(bare)) return true;
    const own = offline.taskTitleOf(bare);
    if (!own || agenda.fillerOnly(own)) return true;
    const title = norm(item?.title);
    const key = norm(own);
    return !!title && (agenda.similarity(own, item.title) >= 0.55
      || (key.length >= 2 && (title.includes(key) || key.includes(title))));
  });
}

/** 把日期、时段和钟点是否明确分开；有旧记录也不拿内部默认时间去响铃。 */
function dueFrom(neu, target, now, context) {
  /*
   * 「可以改到后天吗？」：
   *   SWAP 把这句切成 old="可以" / neu="后天吗？"，而 neu 一进这里就被 isAsking
   *   当成"回问我哪天"——句尾那个"吗"是在问"行不行"，日子本身是定死的。
   *   于是改期落空，回一句"我没找到要改的那条日程"，他托付的事一件没办。
   *   先把"吗/嘛/行吗/可以吗"这类征求同意的尾巴摘掉再判：
   *   「就后天吗？」「改到哪天呢？」这种真在回问的，摘不掉里面的疑问词，
   *   照样被下面的时间解析拦下来。
   */
  const frag = String(neu || '')
    .replace(/^[，,、；;\s]+/, '')
    .replace(/(?:好不好|行不行|行吗|可以吗|好吗|成吗|能吗|好嘛|对吧|吗|嘛)\s*[了吧啊呢呀。！!？?]*$/, '')
    .replace(/[了吧啊呢呀。！!？?]+$/, '')
    .trim();
  if (!frag || isAsking(frag) || require('./reply').nonAnswer(frag).hit) return null;
  if (/^(?:日子|日期|哪天)(?:还|也)?\s*(?:没|未)(?:有)?定/.test(frag)) return null;
  if (/^(?:(?:从|自|打)\s*)?(?:昨天|昨日|昨晚|昨夜|前天|前晚|上(?:个)?(?:周|星期|礼拜|月)|去年|前年)/.test(frag)) {
    return { error: PAST_MOVE };
  }
  const w = offline.parseWhen(frag, now);
  const ownPart = offline.partOf(frag);
  const dateWord = hasDateWord(frag) || !!w?.span;
  const part = ownPart || ((!dateWord || context?.pinnedDay || context?.need === 'day') ? context?.part || target?.slotPart : '') || '';
  const approx = offline.approxClockOf(frag);
  const saidClock = offline.clockOf(frag);
  const colon = frag.match(/(?<!\d)(\d+)\s*[:：]\s*(\d+)/);
  if ((colon && (colon[1].length > 2 || colon[2].length > 2 || +colon[1] > 23 || +colon[2] > 59))
    || (/\d{3,}\s*点|\d+\s*点\s*\d{3,}/.test(frag))
    || (!saidClock && /(?:\d{1,3}|[一二两三四五六七八九十]{1,3})\s*点/.test(frag) && !approx)) {
    return { error: INVALID_MOVE };
  }
  // 没写「下午」的 10:00 是 24 小时制，不能继承上一问而变成 22:00。
  const clock = saidClock && !colon && !ownPart && part ? offline.clockOf(part + frag) : saidClock;
  const oldDue = target?.dueAt ? new Date(target.dueAt) : null;
  const base = context?.need === 'day'
    ? (context.span?.kind === 'range' ? new Date(context.span.from) : null)
    : (context?.dueAt ? new Date(context.dueAt) : oldDue);
  const open = offline.looksVague(frag);
  if (!w?.due && !(base && open)) return null;
  if (w?.deadline && !clock && !approx) {
    if (!sameDay(w.deadline.day, w.deadline.at)) return { error: PAST_MOVE };
    return { due: new Date(w.deadline.at), concrete: false, deadline: w.deadline };
  }
  if (w?.soft && !approx) {
    const relative = /(?:半|\d+|[一二两三四五六七八九十]+)\s*个?\s*(?:小时|钟头|分钟?|秒钟?)\s*(?:以)?后/;
    if (!relative.test(frag) || /大概|大约|约莫|差不多|左右|前后|上下/.test(frag)) {
      return { needDay: context?.need === 'day' && !base, due: base, approx: frag, part, span: context?.span };
    }
    return { due: new Date(w.due), concrete: true, until: w.until };
  }

  const range = offline.rangeOf(frag, now, context)
    || (w?.until && !w.span && !offline.durationOf(frag) ? { from: w.due, to: w.until } : null);
  const hasDay = dateWord || !!range || !!w?.deadline;
  if (w?.span && !range) {
    if (clock || approx) return { approx, part, needDay: true, span: w.span, clock };
    return { due: startOfDay(w.due), until: endOfDay(w.span.to), concrete: false, part };
  }
  const scopedDay = hasDay && context?.span && !/明年|去年|前年|\d{4}\s*年/.test(frag)
    && offline.dayFromAnswer(frag, context, now);
  const day = range?.from || (hasDay ? scopedDay || w?.due : base);
  const d = day && !isNaN(+day) ? startOfDay(day) : null;
  let until = range ? endOfDay(range.to) : d && offline.spanEnd(frag, d, now);
  if (!until && !hasDay && context?.span?.kind === 'range' && d && new Date(context.span.to) >= d) {
    until = endOfDay(context.span.to);
  }
  if (approx || (context?.approxClock && !clock && !open)) {
    return { due: d, approx: approx || context.approxClock, part, concrete: false, until, span: !d ? context?.span : null };
  }

  const exact = clock || (d && hasDay && context?.need === 'day' && !open ? context.clock : null);
  if (exact) {
    if (!d && context?.need === 'day') return { needDay: true, part, span: context.span, clock: exact };
    const due = d || new Date(w.due);
    let h = exact.hour;
    if (!hasDay && d && !part && !colon && h > 0 && h < 12) {
      // 只改钟点时用原来的半天作语境；一个整天的占位则以白天为默认。
      if (target?.vague ? h <= 6 : (oldDue && oldDue.getHours() >= h + 6)) h += 12;
    }
    due.setHours(h, exact.minute, 0, 0);
    return { due, until, concrete: true };
  }
  if (!d) return null;
  if (range || until || part || open || target?.vague || target?.allDay || !oldDue || context?.approxClock) {
    return { due: d, until: until || endOfDay(d), concrete: false, part };
  }
  if (hasDay) {
    // 「改到周四」可以沿用原来的实钟点；「周四下午」不行。
    d.setHours(oldDue.getHours(), oldDue.getMinutes(), 0, 0);
    return { due: d, concrete: true };
  }
  return null;
}

/** 同一 ID 改期。只在提醒时刻变化时重新响，不因改名或改尾日重复响。 */
function movePatch(it, mv, now, opt) {
  const slot = !mv.concrete && !mv.deadline;
  const patch = {
    dueAt: mv.due.toISOString(), done: false,
    vague: slot, allDay: !!mv.deadline, deadline: null, slotPart: slot ? mv.part || null : null
  };
  const startChanged = +new Date(it.dueAt) !== +mv.due || !!it.vague !== slot || !!it.allDay !== patch.allDay;
  if (startChanged || it.done) patch.firedAt = null;
  if (mv.deadline) return Object.assign(patch, ddl.fields(mv.deadline), { untilAt: null });
  if (slot) {
    patch.untilAt = mv.until ? endOfDay(mv.until).toISOString()
      : agenda.movedTail(it, mv.due, opt) || endOfDay(mv.due).toISOString();
    Object.assign(patch, { leadMinutes: null, leadAsked: true });
  } else {
    patch.untilAt = mv.until && !sameDay(mv.due, mv.until) ? mv.until.toISOString()
      : mv.until ? null : agenda.movedTail(it, mv.due, opt);
    if (it.vague || (startChanged && it.leadMinutes > 0 && +mv.due - it.leadMinutes * 60000 <= +now)) {
      Object.assign(patch, { leadMinutes: null, leadAsked: false });
    }
    if (it.vague && !it.payload) Object.assign(patch, { payloadStatus: 'idle', payloadTried: false });
  }
  return patch;
}

function moveError(it, patch, now) {
  const next = { ...it, ...patch };
  const n = now ? new Date(now) : new Date();
  const due = next.dueAt && new Date(next.dueAt);
  const until = next.untilAt && new Date(next.untilAt);
  if (!due || isNaN(+due) || (until && (isNaN(+until) || until < due))) return INVALID_MOVE;
  // 已在进行中的一段可以修改尾日；新起点或从静默转成响铃不能回到过去。
  const changedStart = +new Date(it.dueAt) !== +due || !!it.vague !== !!next.vague || !!it.allDay !== !!next.allDay;
  if (patch.dueAt !== undefined && changedStart && (next.vague ? startOfDay(due) < startOfDay(n) : due <= n)) return PAST_MOVE;
  const checked = agenda.judge('', next, [], n, { resolved: true });
  return checked.ok ? '' : checked.reason === 'past-due' ? PAST_MOVE : INVALID_MOVE;
}

function moveQuestion(mv) {
  const when = (mv.part && !String(mv.approx || '').includes(mv.part) ? mv.part : '') + (mv.approx || '');
  return (when ? '你说的是「' + when + '」。' : '') + (mv.needDay ? '能确认是哪一天吗？' : '能给一个确切的钟点吗？')
    + '确认前不改原日程。';
}

function fitsSettle(it, mv) {
  return !mv?.due || inRange(it, mv.due);
}

function movePlan(it, mv, now, opt = {}) {
  const result = (line, extra) => ({ kind: 'schedule', acts: [], line, ...extra });
  if (!mv) return null;
  if (mv.error) return result(mv.error, { error: mv.error });
  const n = now ? new Date(now) : new Date();
  if (mv.approx || mv.needDay) {
    if (mv.due && startOfDay(mv.due) < startOfDay(n)) return result(PAST_MOVE, { error: PAST_MOVE });
    const day = mv.due ? offline.fmtDayWord(mv.due, n) : mv.span?.label || '';
    const span = mv.span || (mv.until && mv.due && { kind: 'range', from: mv.due, to: mv.until });
    const pending = {
      need: mv.needDay || !mv.due ? 'day' : 'clock', moveId: it.id, title: it.title,
      dueAt: mv.due?.toISOString() || null, pinnedDay: !!mv.due, day,
      part: mv.part || '', approxClock: mv.approx || '', clock: mv.needDay && !mv.approx ? mv.clock : null,
      ...(span ? { span: { ...span, from: new Date(span.from).toISOString(), to: new Date(span.to).toISOString() } } : {}),
      ...(opt.settle ? { settle: true } : {}), ...(opt.rename ? { rename: opt.rename } : {})
    };
    pending.question = (day ? day + ' · ' + it.title + '。' : '') + moveQuestion({ ...mv, needDay: pending.need === 'day' });
    return result(pending.question, { pending });
  }
  if (!mv.due || !Number.isFinite(+mv.due) || (mv.until && (!Number.isFinite(+mv.until) || mv.until < mv.due))) {
    return result(INVALID_MOVE, { error: INVALID_MOVE });
  }
  const patch = movePatch(it, mv, n, opt);
  if (opt.rename) patch.title = opt.rename;
  const same = !it.done && (!opt.rename || opt.rename === it.title) && +new Date(it.dueAt) === +mv.due
    && (it.untilAt ? +new Date(it.untilAt) : null) === (patch.untilAt ? +new Date(patch.untilAt) : null)
    && !!it.vague === patch.vague && !!it.allDay === patch.allDay && (it.deadline || null) === (patch.deadline || null)
    && (it.slotPart || null) === patch.slotPart;
  if (same) return result('「' + it.title + '」已经是 ' + whenText(it, n) + ' 了，没动。');
  const err = moveError(it, patch, n);
  if (err) return result(err, { error: err });
  const shown = { ...it, ...patch };
  const line = opt.settle && !mv.deadline
    ? '「' + shown.title + '」' + (mv.concrete ? '定在 ' + whenText(shown, n) + ' 了。' : '收窄到 ' + whenText(shown, n) + '，几点还留着。')
    : '改好了：' + shown.title + ' → ' + whenText(shown, n) + '（原来是 ' + whenText(it, n) + '）。';
  return result(line, { acts: [{ op: 'move', id: it.id, patch, concrete: !!mv.concrete }] });
}

/** 他说"不是交报告，是交论文"：事项也换了 */
function titleFrom(neu) {
  const frag = String(neu || '').trim();
  if (!frag) return '';
  const t = offline.taskTitleOf(frag);
  return t && t.length >= 2 ? t.slice(0, 20) : '';
}

/* ---------------- 画像：否定一条推断 ---------------- */

const DIM_HINTS = [
  { re: /学生|大学生|研究生|硕士|博士|本科|读研|读博|上学|毕业|学历/, dim: 'identity', also: /学生|在读|本科|研究生|读研|读博|大学|学院|高校|学历|硕士|博士/ },
  { re: /不喜欢|不爱吃|不吃|吃不惯|受不了|不爱/, dim: 'interest' },
  { re: /不住|不在|不是.{0,8}人|搬家|搬去|换城市/, dim: 'location' }
];

function clueHits(text, clues, topicText) {
  const t = String(text || '');
  // 「不是 X，是 Y」要找的是 X（错的），不是整句里剩下的那些字
  const q = residual(topicText || t);
  // 一个字不算名字：洗完只剩"是""的"这种，拿去比对等于看见谁家标题里有这个字就划谁
  if (!q || q.length < 2) return [];
  const list = (clues || []).filter(Boolean);
  if (!list.length) return [];

  const hint = DIM_HINTS.find(h => h.re.test(t));
  /*
   * 按栏目收窄，但"不在上海"这类要放宽一点：
   * 「上海本地学生或职场人」可能被归在身份栏，标题里却明明白白写着上海——
   * 他已经说不在上海了，这条也不能留。
   */
  const pool = hint
    ? list.filter(c => c.dim === hint.dim
      || (hint.dim === 'location' && norm(c.title).includes(q)))
    : list;

  const strong = [];
  const weak = [];
  for (const c of pool) {
    const title = norm(c.title);
    const blob = norm(String(c.title || '') + ' ' + String(c.detail || ''));
    if (title.includes(q) || blob.includes(q) && agenda.similarity(q, title) >= 0.5) strong.push(c);
    else if (blob.includes(q) || agenda.similarity(q, blob) >= 0.6) weak.push(c);
    else if (hint && hint.also && hint.also.test(blob)) strong.push(c);
  }
  return (strong.length ? strong : weak).slice(0, 3);
}

/* ---------------- 主入口 ---------------- */

function whichLine(items, now) {
  const mark = ['①', '②', '③', '④', '⑤'];
  const list = items.slice(0, 3).map((r, i) =>
    mark[i] + ' ' + whenText(r, now) + ' · ' + r.title
  ).join('　');
  return '挂着好几条，我不替你猜——你要动哪一条？' + list + '。说"第一条"或者说事项名都行。';
}

/** 追问"哪一条"时挂起来的东西：他下一句点名就照着办 */
function whichPending(op, items, now, extra) {
  return Object.assign({
    need: 'which',
    op,
    items: items.slice(0, 5).map(r => ({
      id: r.id, title: r.title, when: whenText(r, now), dueAt: r.dueAt || null,
      // 只是个占位（只知道哪天）的，点名之后不能替他定一个钟点
      vague: !!r.vague
    })),
    src: '',
    question: ''
  }, extra || {});
}

/**
 * 主入口
 * @returns {{kind:string, acts:Array, line:string, pending?:object}|null}
 */
/* ---------------- 一次清掉一片：已完成 / 已逾期 ---------------- */

// 清理的动作
const SWEEP_ACT = /清空|清理|清除|清掉|清一下|删掉|删除|删了|去掉|打扫|扫掉|收拾/;
// "所有/全部"这类量词
const SWEEP_ALL = /所有|全部|全都|一切|通通|统统|一律/;
// 已完成的那批
const SWEEP_DONE = /已完成|已经完成|完成了|已做完|做完的|做完了|完成的|弄完了|办完了|勾掉了?|打过勾|划掉了|已办/;
// 已逾期的那批
const SWEEP_PAST = /已?逾期|过期|超期|到期|过了期|已经过去|过去的/;
// 清的对象得是本子里的东西："清空桌面""清理文件夹"不归这儿管
const SWEEP_THING = /日程|记事|提醒|事项|待办|清单|列表|安排|本子|任务/;
// 张口就来"清空"的
const SWEEP_WIPE = /清空|全删|全都删|一律删|一件不留|全清/;
// 收拾屋子的说法（"清理一下记事簿"）：不点名清哪批时，默认清已完成 + 已逾期
const SWEEP_TIDY = /清理|打扫|扫掉|收拾|整理|清一下/;

/**
 * 「删除所有已逾期或已完成的日程」——他说的不是某一条，是一批。
 *
 * 以前整句落进 targetOf 按标题去比对，"所有已逾期或已完成"当然对不上任何
 * 一条的标题，于是回一句"我这边没有对应的那条，先不动"——他明明是在清空。
 *
 * @returns {{kind:string, acts:Array, line:string}|null} 不是批量清理就返回 null
 */
function sweepOf(t, state, now) {
  if (!SWEEP_ACT.test(t)) return null;
  const wipe = SWEEP_WIPE.test(t);
  const all = SWEEP_ALL.test(t);
  const thing = SWEEP_THING.test(t);
  const tidy = SWEEP_TIDY.test(t);
  let done = SWEEP_DONE.test(t);
  let past = SWEEP_PAST.test(t);
  // 「逾期未完成的」：这里的"完成"是被否定的，不能当成已完成那一批
  if (/未完成|没完成|没做完|还没做|未做|没弄完/.test(t)) done = false;
  const explicit = done || past;            // 点名了要清哪一批
  const wholeBook = wipe || (all && thing);// 整本清空
  // 既没点名、也没说清哪儿：交给单条纠正去认（"删掉明天的会议"）
  if (!explicit && !wholeBook && !(tidy && thing)) return null;

  const list = (state.reminders || []).filter(r => r && r.id && r.title);
  const tn = new Date(now).getTime();
  const overdue = r => {
    if (r.done) return false;
    const tail = r.untilAt ? new Date(r.untilAt) : new Date(r.dueAt);
    if (isNaN(tail.getTime())) return false;
    return tail.getTime() < tn;
  };

  let pick;
  let mode;
  if (explicit) {
    mode = 'pick';
    pick = list.filter(r => (done && r.done) || (past && overdue(r)));
  } else if (wholeBook) {
    mode = 'all';
    pick = list.slice();
  } else {
    // 「清理一下记事簿」「把日程收拾收拾」：默认清掉已完成和已逾期的
    mode = 'pick';
    done = true; past = true;
    pick = list.filter(r => r.done || overdue(r));
  }

  const what = [done ? '已完成' : '', past ? '已逾期' : ''].filter(Boolean).join('和');
  if (!pick.length) {
    return {
      kind: 'sweep', acts: [],
      line: explicit
        ? `记事簿里没有${what}的日程，是干净的。`
        : '记事簿里本来就没有可清的，是干净的。'
    };
  }

  const dN = pick.filter(r => r.done).length;
  const pN = pick.length - dN;
  const bits = [];
  if (dN) bits.push(dN + ' 条已完成');
  if (pN) bits.push(pN + ' 条已逾期');
  const line = (mode === 'all')
    ? `记事簿清空了，一共删掉 ${pick.length} 条。日历上那几格也一起撤了。`
    : `清掉了 ${pick.length} 条：${bits.join('、')}。日历上那几格也一起撤了，剩下的都还在。`;

  return { kind: 'sweep', acts: pick.map(r => ({ op: 'delete', id: r.id })), line };
}

function plan(text, state, now) {
  const t = String(text || '').trim();
  const n = now ? new Date(now) : new Date();
  if (!t || !state) return null;
  /*
   * 他在夸我、在跟我客气（"没有啊，我在夸你很可爱"）：这句里的"没有/不"
   * 不是撤档案，是不同意我上一句。以前落到最后那句"好，这条不往档案里记"，
   * 被夸一句，回一张收条。交给模型正常接话。
   * 带着明确的动手词（"帮我把会改到周五"）时不算——那是托付，不是客气。
   */
  if (/[你您]/.test(t) && TO_ME.test(t)
    && !/(?:改到|改成|改在|删掉|删了|取消|挪到|提前|推迟|记一下|记下|提醒我)/.test(t)) return null;
  // 质疑归 doubt 那层：这里不许划档案、也不许回"好，这条不往档案里记"
  if (doubt.isDoubt(t)) return null;
  /*
   * 「我没说清楚」「我没说几点」「我没说你」——他在解释自己刚才怎么说的，
   * 不是在撤哪一条。这类以前也落到最后那句"好，这条不往档案里记"，
   * 听着像他刚要求记点什么。让给模型正常答。
   */
  if (/^(?:我)?(?:又|根本|压根)?没(?:有)?(?:说|讲)(?:清楚|明白|具体|几点|时间|过你|你)/.test(t)) return null;
  /*
   * 他在出气（"不想考高数""烦死了""算了"）：不是要撤哪一条。
   * 这类句子带着否定、又没有问号，以前落到最后那句
   * "好，这条不往档案里记"——他要的是有人接一句，拿到的像在办手续。
   */
  if (vent.isVent(t)) return null;
  /*
   * 他很烦，说的又是件具体的事（"好烦，不想体测"）：这不是在撤哪一条，
   * 是"这件事压着我"。这类掉进下面"否定关于自己的事"，回一句
   * "好，这条不往档案里记"——他要的是有人接一句，拿到的像在办手续。
   * 让给情绪那一层（lib/mood 接住，lib/care 认"求被问"）。
   */
  if (MOODY.test(t) && vent.SOLID.test(t)) return null;
  /*
   * 他在挑我上一句的说法（"这个不是舞台剧吧"）：这不是撤哪一条，是要我核一下、改口。
   * 以前这类句子落到最后那句"好，这条不往档案里记"，措辞层再润一遍就是
   * "行，那这条就算了，本子上不留"——他问的是"你到底说错了没有"，得到的像"那我把话咽回去"。
   */
  if (fact.isChallenge(t)) return null;
  /*
   * 他在说某个站里的东西（"不对啊，B站有这个号啊"）：
   * 这不是在撤哪一条日程，也不是在改档案。那句"我这边没有对应的那条，先不动"
   * 回在这里，等于把"你去站里看一眼"听成了"这条不要了"。
   */
  if (sites.detect(t)
    && /号|账号|UP|up|视频|直播|帖子|搜|查/.test(t)
    && !/提醒|日程|待办|安排|删掉|取消|改到|挪到/.test(t)) return null;
  // 问句也一样：他要的是答案，不是一句"不往档案里记"
  if (isAsking(t)) return null;

  /*
   * 一开口就是要清一片（"删除所有已逾期或已完成的日程"）：
   * 先按批量走，别把它当成某一条的名字去比对。
   */
  const sweep = sweepOf(t, state, n);
  if (sweep) return sweep;

  /*
   * 两路都会走进来：
   *   明确在纠错（说错/改到/取消/不是 X 是 Y）；
   *   在否定一件关于自己的事（我不是学生 / 我不在上海 / 我不喜欢甜的）。
   * 后者只有"档案里真有这条"时才动手——"我不喜欢香菜"是新偏好，不是纠正。
   */
  const explicit = FIX.test(t) || NOTX.test(t) || SWAP.test(t) || DROP.test(t)
    || (agenda.NEGATE.test(talkless(t)) && !agenda.NEGATE_EXEMPT.test(t) && agenda.TIME.test(t));
  if (!explicit && !selfDeny(t)) return null;

  const fix = splitFix(t);
  const hardDrop = DROP_RECORD.test(t);
  const drop = hardDrop || (agenda.NEGATE.test(talkless(t)) && !agenda.NEGATE_EXEMPT.test(t));
  /*
   * 只有"要撤掉"或"给了新的说法/时间"才可能是在动某一条日程。
   * 「我不喜欢甜的」「我不是学生」这类画像否定，绝不能被按到某条日程上去改名。
   */
  const wantsSchedule = drop || !!fix.pivot;
  let target = wantsSchedule ? targetOf(t, fix, state.reminders || [], n) : null;
  const q = residual(String(fix.old || '').trim() || (fix.pivot ? '' : t));
  const titleLike = it => {
    if (!q || !it) return false;
    const ti = norm(it.title);
    return ti.includes(q) || agenda.similarity(q, it.title) >= 0.45;
  };

  /* --- 日程 --- */
  /*
   * 库里只剩一条，不代表这句话说的就是它。
   * 「不是同济，是复旦」跟那条"开会"毫无关系——按上去改名，就成了把会改成复旦。
   * 没提事项（"改成后天三点"）可以认定是它；提了事项就得沾边，
   * 否则「组会改到周五」会把手上唯一的"交房租"挪到周五。
   */
  if (target && target.item && target.why === 'single') {
    const it = target.item;
    const mv0 = dueFrom(fix.neu, it, n);
    if (q && !titleLike(it) && !drop) target = null;
    else if (!q && !drop && !mv0) target = null;
  }

  if (target && target.ambiguous) {
    /*
     * 「不对啊，我说的是今晚 0 点开始玩游戏，不是高程考 0 点」——
     * 他是在说我把他两件事搞混了，不是要动日历上哪一条。
     * 以前这里不看新说法说的是什么，只要有几条都像就挂一句"你要动哪一条"，
     * 一句澄清被变成挑单子；他顺着挑一条，时间就落到了那件不相干的事上。
     * 新说法说的事一件都不沾清单 → 不问，交给下面按新的一句理解。
     */
    const own = offline.taskTitleOf(String(fix.neu || '').trim());
    if (own && own.length >= 2 && target.ambiguous.every(it => agenda.similarity(own, it.title) < 0.55)) {
      return null;
    }
    const op = drop && !fix.pivot ? 'delete' : (fix.pivot || SWAP.test(t) ? 'move' : 'delete');
    const mv = op === 'move' ? dueFrom(fix.neu, null, n) : null;
    if (mv?.error) return { kind: 'schedule', acts: [], line: mv.error };
    return {
      kind: 'schedule',
      acts: [],
      line: whichLine(target.ambiguous, n),
      pending: whichPending(op, target.ambiguous, n, {
        // 选好对象后按原话重算；有约数、时段或跨度时不能只靠一个 ISO 时刻。
        moveTo: mv?.concrete && mv.due ? mv.due.toISOString() : null,
        moveText: op === 'move' ? String(fix.neu || '').trim() : '',
        concrete: mv?.concrete
      })
    };
  }

  if (target && target.item) {
    const it = target.item;
    /*
     * "明天不用交报告"是取消；"明天不用上班"只是一句状态。
     * 后者能撞上"明天有一条日程"纯属偶然——必须事项本身像，才敢删。
     * "我明天不去开会"更进一步：事项像、日子也得对得上，否则只是他自己的一句打算。
     */
    const oldTxt = String(fix.old || '').trim();
    const dw = oldTxt ? offline.parseWhen(oldTxt, n) : (fix.pivot ? null : offline.parseWhen(t, n));
    const dropDay = dw && dw.due && !dw.span ? dw.due : null;
    const onThatDay = r => (dropDay && sameDay(dropDay, r.dueAt)) || (dropDay && r.vague && inRange(r, dropDay));

    if (drop && !hardDrop) {
      if (!titleLike(it)) return null;
      if (dropDay && !onThatDay(it)) {
        return {
          kind: 'none',
          acts: [],
          line: offline.fmtDayWord(dropDay, n) + '没有「' + q + '」，先没动。'
            + whenText(it, n) + ' 挂着的是「' + it.title + '」。'
        };
      }
    }

    const mv = dueFrom(fix.neu, it, n);
    const title = (fix.pivot === 'notx' && String(fix.neu || '').length <= 14) ? titleFrom(fix.neu) : '';
    const rename = title && agenda.similarity(title, it.title) < 0.85 ? title : '';

    /*
     * 撤掉优先：
     *   「取消明天的会」没有"新的时间"，别顺着 parseWhen 把"明天"当成改期；
     *   「那个提醒不对，删了吧」后半句也只是"删"，不是新时间。
     */
    if (drop && (!fix.pivot || (!mv && !rename))) {
      /*
       * 「取消明天的会」，可那天并没有"会"——别顺手把唯一的那条删了。
       * 说清那天挂着什么，让他自己再点一次。
       */
      if (q && !titleLike(it)) {
        return {
          kind: 'none',
          acts: [],
          line: '没有「' + q + '」这条，先没动。' + whenText(it, n) + ' 挂着的是「' + it.title + '」。要撤它就说一声。'
        };
      }
      return {
        kind: 'schedule',
        acts: [{ op: 'delete', id: it.id }],
        line: '撤掉了：' + whenText(it, n) + ' · ' + it.title + '。'
      };
    }

    /*
     * 「写论文改成五天」：改的不是日子，是这段有多长。
     * 开头不动，只把尾巴重新算到"第 N 天"的 23:59。
     */
    const dur = (!mv && !drop) ? offline.durationOf(t) : null;
    if (dur) {
      const base = new Date(it.dueAt);
      base.setHours(0, 0, 0, 0);
      const tail = endOfDay(new Date(base.getTime() + (dur - 1) * 864e5));
      if (!isNaN(tail.getTime())) {
        return {
          kind: 'schedule',
          acts: [{ op: 'move', id: it.id, patch: { untilAt: tail.toISOString(), firedAt: null, done: false } }],
          line: '「' + it.title + '」改成 ' + dur + ' 天：' + offline.fmtDue(new Date(it.dueAt), n) + ' 起，到 ' + md(tail) + '。'
        };
      }
    }

    if (mv) return movePlan(it, mv, n, { rename });

    if (rename) {
      return {
        kind: 'schedule',
        acts: [{ op: 'move', id: it.id, patch: { title: rename } }],
        line: '改好了：「' + it.title + '」→「' + rename + '」，时间还是 ' + whenText(it, n) + '。'
      };
    }

    // 只说了"改一下"、没说改成什么：问一句，并挂住这一条，别让它变成新日程
    return {
      kind: 'schedule',
      acts: [],
      line: '「' + it.title + '」现在是 ' + whenText(it, n) + '。改成哪天、几点？',
      pending: {
        need: 'clock',
        moveId: it.id,
        title: it.title,
        dueAt: it.dueAt,
        day: offline.fmtDayWord(new Date(it.dueAt), n),
        src: t.slice(0, 160),
        question: '「' + it.title + '」改成哪天、几点？'
      }
    };
  }

  // 他说"我说错了"，手上有好几条又没点名：问清是哪一条，别猜，也别顺手新建一条。
  // 只在"这句话确实在说日程"时才问——「不是同济，是复旦」是画像，不该弹日程清单。
  const schedish = agenda.TIME.test(t) || agenda.analyze(t).intent
    || /取消|删|改|挪|换|推迟|提前|提醒/.test(t);
  if (fix.pivot && schedish) {
    const list = (state.reminders || []).filter(r => r && !r.done)
      .sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));
    /*
     * 同一类误伤：「不对啊，我说的是今晚 0 点开始玩游戏，不是高程考 0 点」。
     * 新说法里那件事跟日历上一条都不沾边，他根本不是在改期——只是这句带了个
     * 钟点，以前就把全部日程摊出来让他挑。一句澄清变成挑单子，他挑完，
     * 那个点就落到了不相干的那条上。说的不是这些 → 不摊清单。
     */
    const own = offline.taskTitleOf(String(fix.neu || '').trim());
    /*
     * 句子里有明确的改期动词（改成/改到/取消…）就是真在动日程，
     * 哪怕 title 抽得不像也不能拦——「高程的时间还是改成那天全天」就属于这种。
     */
    const movingWord = /改到|改成|改回|换到|换去|挪到|挪去|推到|推迟|延到|提前到|取消|删掉|删了|划掉/.test(t);
    const foreign = !!(!movingWord && own && own.length >= 2 && list.every(r => agenda.similarity(own, r.title) < 0.55));
    /*
     * 说的是另一件事：这一层不接管，也不回"我没找到那条"（那等于替他把话堵死）。
     * 但也不能直接 return null——让这句掉进通用理解，会被拆成两条日程
     * （「我说的是开始玩游戏」「不是高程考」都见过）。这里收住：说清是两件事，
     * 一条都不动，他要真想让那件事进日历，下一句点明就行。
     */
    if (foreign) {
      return {
        kind: 'none',
        acts: [],
        line: '懂了，是两件事——日历上这几条我没动。你说的那件事要单独记，说一声就行。'
      };
    }
    if (list.length > 1) {
      const mv = dueFrom(fix.neu, null, n);
      if (mv?.error) return { kind: 'schedule', acts: [], line: mv.error };
      /*
       * 他点了名（"把见女友的时间改到下下周"），本子里却没有一条沾得上：
       * 以前把最早的三条摊出来让他挑，那三条跟他说的毫无关系，
       * 真正的"去机场接女友"排在第 7 条，压根没露脸。
       * 现在如实说"没记过这条"，但把这一问挂住——他下一句点个名字，
       * 就按这个名字去本子里找（见 offline.resolvePending）。
       */
      const like = q
        ? list.filter(r => norm(r.title).includes(q) || agenda.similarity(q, r.title) >= 0.45)
        : [];
      if (q && !like.length) {
        return {
          kind: 'none',
          acts: [],
          line: '没记过「' + q + '」这条日程，先没动。你要改的是哪一条？说个名字就行。',
          pending: whichPending('move', list, n, {
            moveTo: mv?.concrete && mv.due ? mv.due.toISOString() : null,
            moveText: String(fix.neu || '').trim(),
            concrete: mv?.concrete, named: q
          })
        };
      }
      // 只沾上一条：那就是他说的那件事，按原话直接改，不必再问
      if (q && like.length === 1) {
        const one = like[0];
        const mv1 = dueFrom(fix.neu, one, n);
        if (mv1) return movePlan(one, mv1, n);
      }
      const cand = like.length ? like : list;
      return {
        kind: 'schedule',
        acts: [],
        line: whichLine(cand, n),
        pending: whichPending('move', cand, n, {
          moveTo: mv?.concrete && mv.due ? mv.due.toISOString() : null,
          moveText: String(fix.neu || '').trim(),
          concrete: mv?.concrete, named: q
        })
      };
    }
  }

  /*
   * 这句话明明在挪一条日程（改到/推到/取消…），日程那边却没找到目标：
   * 到此为止，别转头去划画像。
   * 「组会改到周五」曾把线索"在科研团队里"划掉了——就因为"组会"沾着科研两个字。
   * 只认这些明确的挪期/撤销词：「我下周不在上海」是画像，不能在这里被截走。
   */
  const moving = /改到|改成|换到|换去|挪到|挪去|推到|推迟|延到|提前到|取消|删掉|删了|划掉|别提醒|不用提醒/.test(t);
  if (wantsSchedule && moving) {
    return {
      kind: 'none',
      acts: [],
      line: q ? '没有「' + q + '」这条日程，先没动。' : '我没找到要改的那条日程，先没动。'
    };
  }

  /* --- 画像 --- */
  const hits = clueHits(t, state.clues || [], fix.pivot === 'notx' ? fix.old : '');
  if (hits.length) {
    const acts = hits.map(c => ({ op: 'forget', id: c.id }));
    /*
     * 「不是同济，是复旦」：他不只是否掉旧的那条，还给了新的。
     * 只删不记，等于把他刚说的话又丢了——按旧线索的栏目补一条新的。
     */
    const nt = fix.pivot === 'notx' ? titleFrom(fix.neu) : '';
    const keepNew = nt && nt.length >= 2 && nt.length <= 12 && String(fix.neu || '').length <= 14
      && !hits.some(c => agenda.similarity(nt, c.title) >= 0.85);
    if (keepNew) {
      acts.push({ op: 'relearn', dim: hits[0].dim, title: nt, kind: hits[0].kind === 'fact' ? 'fact' : 'inference' });
      return {
        kind: 'clue',
        acts,
        line: '改过来了：「' + hits.map(c => c.title).join('」「') + '」→「' + nt + '」。'
      };
    }
    return {
      kind: 'clue',
      acts,
      line: '划掉了 ' + hits.length + ' 条：' + hits.map(c => '「' + c.title + '」').join('、')
        + '。以后不按这个推。'
    };
  }

  // "你推错了"没点名：把最近几条摊开让他指，别装没听见
  if (/推错|推断错|画像|档案|你记错|你搞错/.test(t)) {
    const list = (state.clues || []).filter(c => c && c.title).slice(0, 3);
    if (list.length) {
      const mark = ['①', '②', '③'];
      return {
        kind: 'clue',
        acts: [],
        line: '哪一条推错了？' + list.map((c, i) => mark[i] + ' ' + c.title).join('　') + '。说序号或者说那条的名字都行。',
        pending: {
          need: 'which', op: 'forget',
          items: list.map(c => ({ id: c.id, title: c.title, when: c.detail || '', dueAt: null })),
          src: t.slice(0, 160), question: ''
        }
      };
    }
  }

  /* --- 没有可改的 --- */
  /*
   * "其他两个猜错了"是在说我上一句猜得不对，不是要改日历或档案里的哪一条。
   * 猜错/推错这类话一没有可改的对象，以前回的是"我这边没有对应的那条，
   * 你再说一句要改成什么"——一句接着玩的话，被办成了手续。
   * 交给模型把话接回去（重新猜、承认猜错都行）。
   */
  if (/猜错|推错|判错|想错|认错|看错/.test(t)
    && !/记错|写错|录错|日程|提醒|档案|线索|安排|日历/.test(t)) return null;

  /*
   * 他在否定一件关于自己的事，档案里又没有这条：
   * 绝不能顺手把它记成新线索——"我不在上海"被拆成"在上海活动"，
   * 就是这一层以前最难看的地方。收一句，什么都不写。
   */
  if (selfDeny(t) && !agenda.TIME.test(t)) {
    // "不是同济，是复旦"：旧的那条都没有，就别提"不往档案里记"，说得像回事
    if (fix.pivot === 'notx' && fix.old) {
      return { kind: 'none', acts: [], line: '我这边没有「' + fix.old + '」这条，不用改。' };
    }
    return { kind: 'none', acts: [], line: '好，这条不往档案里记。' };
  }
  // 明确在纠错，但库里没有对应的那一条：说一句，别顺手记成新日程
  if (explicit) {
    if (drop && (agenda.TIME.test(t) || agenda.analyze(t).intent)) {
      /*
       * 他点了名（"我明天不想高数小测"），本子里根本没有这一条：
       * 直说没有，别回一句"好，这条我不往日程里记"——听着像他刚要求记一条似的。
       * 只有他说的是一句状态（"明天不用上班"）、没点名时，才用原来那句。
       */
      const named = q && q.length >= 2 && q.length <= 12 && !/^[不没别勿]/.test(q);
      if (named) {
        return { kind: 'none', acts: [], line: '没有「' + q + '」这条日程，先没动。' };
      }
      return { kind: 'none', acts: [], line: '好，这条我不往日程里记。' };
    }
    return { kind: 'none', acts: [], line: '我这边没有对应的那条，先不动。你再说一句要改成什么，我照新的记。' };
  }
  return null;
}

/**
 * 他点名了哪一条：序数、序号、或者直接说事项。
 *
 * 序号必须真的是序号（"第二条""第 2 个""2"）。以前这里写的是 `(?:第)?三(?:条|个|项)?`，
 * 那个"第"可有可无、"条"也可有可无，于是"明天下午**三**点开会"里的三就对上了第三条——
 * 一句全新的事被当成"把那条挪到三点"，而清单里根本没有他要说的那一件。
 * 钟点里的数字、"两个人""三十分钟"里的数字，都不是在点清单。
 */
function pickWhich(pending, text) {
  const t = String(text || '').trim();
  const items = (pending && pending.items) || [];
  if (!t || !items.length) return null;
  const NUM = ['一', '二', '三', '四', '五'];
  for (let i = 0; i < items.length; i++) {
    const k = i + 1;
    // "第N条/个/项/件" 一定有"第"；不带"第"的必须自带量词且前面断开
    const re = new RegExp('第\\s*(?:' + NUM[i] + '|' + k + ')\\s*(?:条|个|项|件)'
      + '|(?:^|[，,。、；;\\s])(?:' + NUM[i] + '|' + k + ')\\s*(?:条|个|项)');
    if (re.test(t)) return items[i];
    if (/^[1-5]$/.test(t) && Number(t) === k) return items[i];
  }
  if (items[0] && /前面那个|前者|前一个/.test(t)) return items[0];
  if (items[1] && /后面那个|后者|后一个/.test(t)) return items[1];
  /*
   * 他常说的是"考试那个""交报告这条"：指代尾巴不是事项的一部分。
   * 留着它，相似度会被"多出来两个字"拉低——"考试那个"对"有考试"只有 0.25，
   * 明明就是一回事却对不上。洗掉尾巴再比。
   */
  const bare = t.replace(/[，,。、；;！!？?~～\s]+$/, '')
    .replace(/(?:这|那)(?:条|个|件|项)?\s*$/, '')
    .replace(/[吧呢啊呀嘛哦]+$/, '')
    .trim();
  const key = (bare.length >= 2 ? bare : t);
  let best = null;
  let bs = 0;
  for (const it of items) {
    const ti = norm(it.title);
    let s = Math.max(agenda.similarity(t, it.title), agenda.similarity(key, it.title));
    if (norm(key).length >= 2 && ti.includes(norm(key))) s = Math.max(s, 0.82);
    if (s > bs) { bs = s; best = it; }
  }
  return bs >= 0.5 ? best : null;
}

/* ---------------- 给"还没定几点"的那一格补时间 ---------------- */

/**
 * 某一格占位（"下周三 · 交房租，还没定几点"）后来被他补了一句时间（"下午三点"）：
 * 这不是新日程，是把那一格定下来。
 *
 * 以前这条完全接不上。挂起只记得住紧挨着的下一句——中间哪怕插一件别的事，
 * 挂起就被顶掉了；之后他单说"下午三点"，只落成一句"记下了"，
 * 那格占位还挂在日历上，到点也不响。
 *
 * 判据两条：说得出一个具体时间；话里没点别的、跟哪一格都不像的事。
 * @returns {{kind:string, acts:Array, line:string, pending?:object}|null}
 */
function settlePlan(text, state, now, opt) {
  const t = String(text || '').trim();
  if (!t || !state) return null;
  const n = now ? new Date(now) : new Date();

  // 问句归 ask，纠正/撤销归 plan：这两类都不能在这里被当成"补时间"
  if (require('./ask').isQuestion(t) || require('./reply').nonAnswer(t).hit) return null;
  if (isCorrection(t) || DROP.test(t)) return null;

  const clock = offline.clockOf(t);
  const w = offline.parseWhen(t, n);
  const hasDay = !!(w?.due && !w.span && hasDateWord(t));
  if (!clock && !hasDay && !offline.partOf(t)) return null;

  const vs = (state.reminders || []).filter(r => r && r.vague && !r.done);
  if (!vs.length) return null;

  // 话里点了名就只认像的那几格；点了名却谁都不像 → 那是另一件事，交给正常流程
  // 先把语气尾巴洗掉："下午三点就行""三点好了"里的"就行/好了"不是事项
  const clean = t.replace(/[吧呢啊呀嘛哦]+$/, '').replace(/(?:就行|就好了|好了|也行|都可以|可以)$/, '');
  const own = offline.taskTitleOf(clean);
  let pool = vs;
  if (own) {
    pool = vs.filter(r => agenda.similarity(own, r.title) >= 0.55);
    if (!pool.length) return null;
  }

  // 给了日子：先收窄到覆盖那一天的那几格
  if (hasDay && pool.length > 1) {
    const hit = pool.filter(r => sameDay(w.due, r.dueAt) || inRange(r, w.due));
    if (hit.length) pool = hit;
  }

  if (pool.length > 1) {
    /*
     * 好几格都空着，而他说的是个光秃秃的时间（"下午三点半"）：
     * 只能摊开问"哪一件"。但前提是——**我上一句问的确实是这里面的某一格**。
     *
     * 「今天有竞赛闭幕式，几点开始？」之后他答"下午三点半"，问的是闭幕式；
     * 本子里恰好还有两格待定的别的事。以前不管上一句问的是什么，
     * 一律把这两格摊出来让他挑；他挑"第一条"，时间就落到了不相干的那条上，
     * 真正那件事反倒没进日历。上一句一个名字都没提到清单里的 → 让路。
     */
    const said = opt && opt.lastAsst ? agenda.norm(String(opt.lastAsst)) : '';
    if (said && !pool.some(r => { const n = agenda.norm(r.title); return n && said.includes(n); })) return null;
    // 好几格都空着：别猜，摊开让他点；点完用他自己那句时间落地
    return {
      kind: 'schedule',
      acts: [],
      line: '好几件事还没定几点，你说的是哪一件？'
        + pool.slice(0, 3).map((r, i) => '①②③'[i] + ' ' + r.title + '（' + whenText(r, n) + '）').join('　')
        + '。说序号或者说事项名都行。',
      pending: whichPending('move', pool, n, { clockText: t, settle: true })
    };
  }

  const it = pool[0];
  const mv = dueFrom(t, it, n);
  if (!mv) return null;
  // 算出来的点落不进那一格（他说的是另一天）：这不是补时间，交给正常流程
  if (!sameDay(mv.due, it.dueAt) && !inRange(it, mv.due)) return null;

  const patch = { dueAt: mv.due.toISOString(), firedAt: null, done: false };
  // 改到另一个期限（"改到周五之前"）：还是整天的事，八点提一次
  if (mv.deadline) Object.assign(patch, ddl.fields(mv.deadline), { vague: false });
  // 只说了哪天、还没说点：仍是占位，但收窄到那一天（原来是"下周"这种整段）
  if (!mv.concrete) patch.untilAt = (mv.until || endOfDay(mv.due)).toISOString();
  // 给了钟点、又给了一段（"25号到30号，每天下午三点"）：一段会响的事
  else if (mv.until) patch.untilAt = mv.until.toISOString();

  // 定下来之后就不是占位了：话术里得按"会响的那条"念，别再说"还没定几点"
  const shown = Object.assign({}, it, patch, { vague: (it.vague && !mv.concrete) || !!mv.until });

  return {
    kind: 'schedule',
    acts: [{ op: 'move', id: it.id, patch, concrete: mv.concrete }],
    line: mv.concrete
      ? '「' + it.title + '」定在 ' + whenText(shown, n) + ' 了。'
      : '「' + it.title + '」收窄到 ' + whenText(shown, n) + '，几点还留着。'
  };
}

module.exports = {
  FIX, NOTX, SWAP, DROP, DROP_RECORD, DROP_ACT, DENY_SELF,
  isAsking, isCorrection, splitFix, targetOf, dueFrom, titleFrom, whenText,
  clueHits, plan, settlePlan, pickWhich, whichPending, residual, sweepOf,
};
