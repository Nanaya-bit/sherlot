'use strict';
/**
 * 问句
 *  — 他在问，不是在下指令：先回答，别把问句登记成日程
 *
 * 以前「我明天有安排吗」「这周还剩几件事」会被当成一句闲聊，
 * 回一句"记下了"就过去了——他问的明明是自己日历上的事。
 * 这一层把"能拿档案回答的问题"挑出来：日程、空档、还剩几件、画像。
 * 答不了的（外面的知识、需要推理的长问题）交回模型，绝不硬编。
 */
const agenda = require('./agenda');
const offline = require('./offline');

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const md = d => (d.getMonth() + 1) + '/' + d.getDate();
const hm = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const dayDiff = (a, b) => Math.round((startOfDay(a) - startOfDay(b)) / 864e5);

// 问句的样子：问号、语气词、或者疑问词
const QUESTION = /[?？]\s*$|[吗嘛呢]\s*[。.!！]?\s*$|有没有|有什么|有啥|有事|有空|有空吗|忙不忙|忙吗|几点|什么时候|啥时候|哪天|哪一天|几号|星期几|周几|多久|多长时间|还剩|剩下|还有[几啥什多]|多少|是不是|能不能|可不可以|要不要|怎么样|如何|我是什么|我是谁|哪[里儿]|住哪|什么(?:专业|学校|工作|职业|城市|人|口味|习惯|爱好)|什么\s*[。.!！]?\s*$/;
// 跟"日程"有关的词：没有这些，就只是个普通提问
const SCHED = /日程|安排|待办|行程|会议|开会|提醒|忙不忙|有空|空闲|空着|最空|闲|有事|几件|几项|上课|课|考试|截止|ddl|deadline|要做|没做|待办/i;
/*
 * 问"你还能改什么"不是在问日历。
 *
 * 「你只能改动日程不能改档案吗」里有"日程"两个字，以前整句被送进日程那一支，
 * 回的是一张"接下来有 7 件"的清单——他问的是能力，拿到的是排期。
 * 只要主语是"你/您"、问的又是改/删/记/存这些动作，就先当"问助手"接。
 */
const CAP_Q = /(?:你|您)[^。！？\n]{0,16}?(?:只能|只|能|会|可以|可不可以|能不能|是不是|会不会|支持|有没有)[^。！？\n]{0,16}?(?:改|编辑|修改|删掉|删除|去掉|动|记|存|读|看|导入|导出|备份|日程|日历|档案|画像|线索|记忆|设置|模型)/;
const CAP_FORME = /帮我|给我|替我|麻烦你|请您|请你/;
// 问的是"你的感想/看法"这类，不是日程
const META_TOPIC = /感想|感受|想法|看法|建议|意见|评价|感觉|心情|印象|功能|设置|模型|备份|版本|你是(?:谁|什么)|你叫/;

function asksCapability(t) {
  return CAP_Q.test(t) && !CAP_FORME.test(t);
}

// 画像问题：问的是"你记得我什么"，不是"你觉得我该怎么办"
const ABOUT = /(?:你|您)(?:记得|知道|了解|看出来|猜得到).{0,8}(?:我|俺)|觉得我(?:是什么|是哪种|这人|这个人|怎么样|如何)|我是什么(?:人|样的人|样的)|我(?:的)?(?:档案|画像|性格|口味|专业|学校|职业|身份)|关于我|我(?:住|来自)(?:哪|什么)|我在哪|我(?:学|念|读)(?:的)?(?:是)?什么|我(?:做|干)(?:的)?什么|我(?:喜欢|爱吃)(?:什么|啥)|我是(?:什么|谁)/;

/*
 * 真正说得出一"天"的词。
 *
 * agenda.DAY 里带"马上/现在/待会儿"这类——它们是语气，不是哪天。
 * 判"这是不是日程问题"得用真日子，否则「马上就要到一千句对话了，
 * 有没有什么感想」会靠那个"马上"被答成"今天没有安排，空着"。
 */
const REAL_DAY = /\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{1,2}\s*[日号](?!\s*(?:楼|线|院|门|房|口|机|店|车))|今天|今日|明天|明日|明早|明晚|明儿|大?后天|今晚|今早|下周|这周|本周|周末|月底|月初|下个月|这个月|年底|明年|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|工作日|假期|这几天|最近|接下来|未来/;

function isQuestion(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (agenda.analyze(t).demand) return false;       // "能提醒我…吗"是托付，不是打听
  // "能帮我把日程改到明天吗"也是托付：他去动手，别拿日历清单回他
  if (/(?:帮我|给我|替我|麻烦你|请你?)[^，。；！？]{0,10}?(?:改|删|挪|取消|提前|推迟|安排|提醒|记)/.test(t)) return false;
  return QUESTION.test(t);
}

/** 日程条目怎么念：明天 09:00 · 交报告 / 11/26 全天 · 交房租（还没定几点） */
function itemLine(r, now, bare) {
  const d = new Date(r.dueAt);
  const day = bare ? '' : dayLabel(d, now) + ' ';
  if (r.vague) {
    const same = r.untilAt && startOfDay(new Date(r.untilAt)).getTime() === startOfDay(d).getTime();
    return same ? day + '全天 · ' + r.title + '（还没定几点）'
      : md(d) + '–' + md(new Date(r.untilAt)) + ' · ' + r.title + '（还没定几点）';
  }
  // 期限：占的是整天，响在截止那天晚上（"11/30 全天 · 充饭卡（截止那天 20:00 提你）"）
  if (r.allDay) return day + '全天 · ' + r.title + '（截止 · ' + hm(d) + ' 提你）';
  return day + hm(d) + ' · ' + r.title;
}

function sortedUpcoming(list, now) {
  const t = now ? new Date(now) : new Date();
  return (list || [])
    .filter(r => r && !r.done && r.dueAt)
    .filter(r => {
      const end = r.vague && r.untilAt ? new Date(r.untilAt) : new Date(r.dueAt);
      return !isNaN(end.getTime()) && end.getTime() >= t.getTime() - 3600 * 1000;
    })
    .sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));
}

/** 那一天（或那一段）里有几件 */
function onDay(list, day) {
  const d0 = startOfDay(day).getTime();
  return list.filter(r => {
    const a = startOfDay(r.dueAt).getTime();
    if (a === d0) return true;
    if (r.vague && r.untilAt) {
      const b = startOfDay(r.untilAt).getTime();
      return d0 >= a && d0 <= b;
    }
    return false;
  });
}

function dayLabel(day, now) {
  const diff = dayDiff(day, now);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  return md(day) + ' ' + WEEK[day.getDay()];
}

/** 只留"事项"：把时间、疑问词、人称都摘掉 */
function topicOf(text) {
  return String(text || '')
    .replace(/(?:大?后天|明天|明日|明早|明晚|明儿|今天|今日|今晚|今早|下下(?:个)?(?:周|星期|礼拜)|下周|这周|本周|周末|月底|月初|下下个?月|下个月|这个月|本月|年底|年末|明年|下个?季度|(?:下下|下|这|本)?(?:个)?(?:周|星期|礼拜)[一二三四五六日天]|(?:下下|下|这|本)(?:个)?(?:周|星期|礼拜)|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{1,2}\s*[日号]|\d+\s*天(?:以)?后|\d+\s*(?:个)?\s*(?:周|星期|礼拜)(?:以)?后|\d+\s*(?:个)?\s*月(?:以)?后|凌晨|早上|早晨|清早|上午|中午|下午|傍晚|晚上|夜里|晚间|\d{1,2}\s*[:：]\s*\d{1,2}|(?:\d{1,2}|[一二两三四五六七八九十]{1,3})\s*点)/g, ' ')
    .replace(/还有|还剩|剩下|多少|几件|几项|几点|什么时候|啥时候|哪一天|哪天|多久|多长时间|什么|啥|怎么样|如何|是不是|有没有|能不能|可不可以|要不要/g, ' ')
    .replace(/[我你您他她它咱的了吗呢吧啊呀哦嘛么是在有没都还就又才请帮查看]/g, '')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '')
    .trim();
}

/** 他问的是哪件事（"交报告是几点"） */
function itemOf(text, list, now) {
  const q = topicOf(text);
  if (!q || q.length < 2) return null;
  let best = null;
  let bs = 0;
  for (const r of list) {
    const title = agenda.norm(r.title);
    let s = agenda.similarity(q, title);
    if (title.includes(q) || q.includes(title)) s = Math.max(s, 0.8);
    if (s > bs) { bs = s; best = r; }
  }
  return bs >= 0.55 ? best : null;
}

function listLine(list, now, head, bare) {
  const parts = list.slice(0, 5).map(r => itemLine(r, now, bare));
  return head + '：' + parts.join('；') + (list.length > 5 ? ' 等 ' + list.length + ' 件' : '') + '。';
}

/* ---------------- 日程 ---------------- */

function scheduleAnswer(text, st, now) {
  const n = now ? new Date(now) : new Date();
  const list = sortedUpcoming(st.reminders, n);
  const w = offline.parseWhen(text, n);

  // 还剩几件
  if (/还有[几多]|剩[几多]|几件|几项|多少件/.test(text)) {
    if (!list.length) return { kind: 'count', line: '一件都没剩，日程是空的。' };
    return {
      kind: 'count',
      line: '还有 ' + list.length + ' 件没做：' + list.slice(0, 3).map(r => itemLine(r, n)).join('；')
        + (list.length > 3 ? ' 等 ' + list.length + ' 件' : '') + '。'
    };
  }

  // 哪天最空
  if (/(?:哪一天|哪天|哪日)/.test(text) && /空|闲/.test(text)) {
    const from = startOfDay(n);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(from, i);
      days.push({ d, n: onDay(list, d).length });
    }
    const min = Math.min(...days.map(x => x.n));
    const best = days.filter(x => x.n === min).slice(0, 2);
    const names = best.map(x => dayLabel(x.d, n)).join('、');
    if (min === 0) return { kind: 'free', line: names + '最空，整天空着——要安排什么就放在这两天。' };
    return { kind: 'free', line: '接下来七天，' + names + '最轻（各 ' + min + ' 件）。要挪事情可以往这两天放。' };
  }

  // "下周三几点开会"：他问的是某一件事。给了日子就只在那天里找，
  // 免得"明天几点开会"答成下周那场会
  const pool = (w && !w.span) ? onDay(list, w.due) : list;
  const item = itemOf(text, pool, n);
  if (item && /(?:几点|什么时候|啥时候|哪一天|哪天|多久)/.test(text)) {
    const d = new Date(item.dueAt);
    const when = item.vague
      ? dayLabel(d, n) + ' 全天（还没定几点）'
      : (item.allDay
        ? dayLabel(d, n) + ' 全天（截止 · ' + hm(d) + ' 提你）'
        : dayLabel(d, n) + ' ' + hm(d));
    const lead = item.leadMinutes != null ? '，' + agenda.leadText(item.leadMinutes) + '提醒' : '';
    return { kind: 'item', line: item.title + '：' + when + lead + '。' };
  }

  // 他问的那件事不在那一天（"明天几点开会"，会其实在后天）
  if (w && w.due && !w.span) {
    const all = itemOf(text, list, n);
    if (all && !onDay([all], w.due).length) {
      const dayItems = onDay(list, w.due);
      const label = dayLabel(w.due, n);
      const extra = dayItems.length
        ? '那天有：' + dayItems.map(r => itemLine(r, n, true)).join('；') + '。'
        : '那天整天空着。';
      return { kind: 'day', line: label + '没有「' + all.title + '」。' + extra };
    }
  }

  // 某一天 / 某一段
  if (w && w.due) {
    if (w.span) {
      const from = startOfDay(w.span.from);
      const to = startOfDay(w.span.to);
      const inSpan = list.filter(r => {
        const d = startOfDay(r.dueAt);
        return d >= from && d <= to;
      });
      if (!inSpan.length) return { kind: 'span', line: w.span.label + '没有安排，整段空着。' };
      return { kind: 'span', line: listLine(inSpan, n, w.span.label + '有 ' + inSpan.length + ' 件') };
    }
    const day = startOfDay(w.due);
    const items = onDay(list, day);
    const label = dayLabel(day, n);
    if (!items.length) return { kind: 'day', line: label + '没有安排，空着。' };
    return { kind: 'day', line: listLine(items, n, label + '有 ' + items.length + ' 件', true) };
  }

  // "最近/接下来/所有"
  if (!list.length) return { kind: 'all', line: '最近没有安排，日程是空的。' };
  return { kind: 'all', line: listLine(list, n, '接下来有 ' + list.length + ' 件') };
}

/* ---------------- 画像 ---------------- */

const DIM_NAME = {
  identity: '身份', location: '位置', health: '身体', personality: '性格',
  interest: '口味', routine: '作息', social: '关系', skill: '技能', finance: '消费', environment: '设备'
};

/**
 * 他问的是哪一栏。
 * 顺序就是优先级："在哪读书"里有"在哪"，可问的是学历不是住址——
 * 所以学历一类必须排在位置前面，否则会答"位置这一栏空着"。
 */
const ASPECT = [
  { re: /喜欢|口味|爱吃|爱喝|兴趣|忌口|甜|辣/, dims: ['interest'], name: '口味' },
  { re: /专业|学校|院校|大学|学历|读研|读博|读书|念书|上学|学什么|什么专业|什么学校|考研|毕业|学生|念的/, dims: ['identity', 'skill'], name: '身份' },
  { re: /工作|职业|上班|做什么的|干什么的|职位|行业|公司/, dims: ['identity'], name: '身份' },
  { re: /身份|是谁|什么人|什么样的人/, dims: ['identity', 'personality'], name: '身份' },
  { re: /住|城市|哪里人|哪个城市|在哪|位置|搬|老家|籍贯|远程/, dims: ['location'], name: '位置' },
  { re: /身体|健康|病|睡|累|精力|作息|几点起/, dims: ['health', 'routine'], name: '身体' },
  { re: /性格|脾气|内向|外向|急性子|慢性子/, dims: ['personality'], name: '性格' },
  { re: /关系|朋友|家人|同事|社交|一个人/, dims: ['social'], name: '关系' },
  { re: /消费|花钱|预算|工资|收入|省钱/, dims: ['finance'], name: '消费' },
  { re: /设备|电脑|手机|系统/, dims: ['environment'], name: '设备' }
];

/** 他有没有在问句里直接点了这条线索的名（"我是复旦的吗"） */
function mentions(text, title) {
  const t = agenda.norm(title);
  if (t && t.length >= 2 && agenda.norm(text).includes(t)) return true;
  const q = topicOf(text);
  return !!(q.length >= 2 && agenda.similarity(q, t) >= 0.7);
}

function profileAnswer(text, st) {
  const clues = (st.clues || []).filter(c => c && c.title);
  let pool = clues;
  let aspect = null;
  for (const a of ASPECT) {
    if (a.re.test(text)) { aspect = a; break; }
  }
  if (aspect) pool = clues.filter(c => aspect.dims.indexOf(c.dim) >= 0);

  // 这一栏恰好是空的：先看全量里有没有被他点名的，别急着说"没有"
  if (aspect && !pool.length) {
    const named = clues.filter(c => mentions(text, c.title));
    if (named.length) pool = named;
  }

  if (!pool.length) {
    if (aspect) {
      const rest = clues.length ? '（别的我记了 ' + clues.length + ' 条，问我就报。）' : '';
      return '关于「' + aspect.name + '」我还空着——你说一句，我就记下。' + rest;
    }
    return '我的本子对你还几乎是空的：只攒了 ' + clues.length + ' 条，还不够说清一个人。多给我两句。';
  }
  const top = pool.slice().sort((a, b) => (b.confidence || 0) - (a.confidence || 0)).slice(0, 4);
  const body = top.map(c => c.title + '（' + (c.kind === 'fact' ? '你说过' : '我推的') + ' ' + Math.round((c.confidence || 0) * 100) + '%）').join('、');
  return '我这边记着：' + body + '。哪条不对，直接说，我划掉。';
}

/* ---------------- 主入口 ---------------- */

/** 「你只能改日程不能改档案吗」——照实答，别摊日程清单 */
const CAP_LINE = '不止日程。日程能改期、改名、删掉、标完成；档案也能改——说「那条记错了」我改口，说「删掉那条」我划掉。'
  + '换模型、导出备份、旁路和工坊，都在左下角「模型设置」里。';

/**
 * 只有"能用档案回答"的问题才接；别的返回 null，交给模型。
 * @returns {{kind:string, line:string}|null}
 */
function turn(text, st, now) {
  const t = String(text || '').trim();
  const n = now ? new Date(now) : new Date();
  if (!t || !st) return null;
  if (!isQuestion(t)) return null;

  /*
   * 问的是"你能做什么、能不能改档案"：这是问助手，不是问日历。
   * 放在最前面——不然一句「你只能改动日程不能改档案吗」会被"日程"两个字
   * 拽进日程那一支，答成"接下来有 7 件…"。
   */
  if (asksCapability(t)) return { kind: 'howto', line: CAP_LINE };

  // 日期本身也是常问的："今天几号""周三还是周四"
  if (/今天几号|今天是几号|多少号|星期几|周几|什么日子/.test(t) && !SCHED.test(t)) {
    const d = new Date(n);
    return { kind: 'date', line: '今天是 ' + (d.getMonth() + 1) + '月' + d.getDate() + '日，' + WEEK[d.getDay()] + '。' };
  }

  const w = offline.parseWhen(t, n);
  const schedish = SCHED.test(t) && !META_TOPIC.test(t);
  const asksWhen = /几点|什么时候|啥时候|哪一天|哪天|多久/.test(t);
  // 有日程相关的词（或"几件/安排"这类）才按日程答；"明天天气怎么样"不接
  if (schedish && (w || /几件|几项|安排|日程|待办|还有|剩|哪一天|哪天|最空/.test(t))) {
    return scheduleAnswer(t, st, n);
  }
  /*
   * "这周有什么""明天有什么"：只要不是问吃的玩的，就按日程答。
   * 得有个**说得出来的日子**才算——"马上""现在"是语气，不是哪天；
   * 「马上就要到一千句对话了，有没有什么感想」以前就靠这个"马上"，
   * 把一句闲聊答成了"今天没有安排，空着"。
   */
  if (w && REAL_DAY.test(t) && /有什么|有啥|有(什么)?安排/.test(t)
    && !/吃|喝|玩|推荐|天气|新闻|电影|景点|店|餐厅|好吃|好玩/.test(t)) {
    return scheduleAnswer(t, st, n);
  }
  // 没给时间，但点了一件具体的事（"我什么时候交报告"）
  if (asksWhen && itemOf(t, sortedUpcoming(st.reminders, n), n)) {
    return scheduleAnswer(t, st, n);
  }

  if (ABOUT.test(t)) return { kind: 'profile', line: profileAnswer(t, st) };
  return null;
}

module.exports = { isQuestion, turn, answer: turn, scheduleAnswer, profileAnswer, itemLine, topicOf, itemOf, sortedUpcoming, onDay };
