'use strict';
/**
 * 有名字的时段：周末、工作日、节假日，以及"元旦""春节""十一"这类具体节日。
 *
 * 这些词有两个共同点，也是以前出错的地方：
 *   ① 它们是**一段**，不是一个点。"周末"是周六加周日，不是周六一天；
 *      "国庆"是七天，不是十月一号那一天。
 *   ② 它们落得下来：哪天到哪天，算得清楚，不该再反问他"哪天"。
 *
 * 所以这里只回答三件事：从哪天到哪天、叫什么、共几天。
 * 具体落成日程（要不要问"几点"）交给 offline 那边决定。
 *
 * 法定节假日按国务院办公厅公布的放假安排表（2025-11-04、2026-11-05 两次通知）；
 * 表里没有的年份，只按固定公历日兜底（元旦 1/1、劳动节 5/1 起、国庆 10/1 起），
 * 农历那几个（春节/清明/端午/中秋）没表就不猜——宁可问他一句，也别记错日子。
 */

const DAY = 864e5;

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

function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

/** 那一周的周一（周一为一周之首，周日算这一周的最后一天） */
function mondayOf(d) {
  const x = startOfDay(d);
  return addDays(x, -((x.getDay() + 6) % 7));
}

function daysBetween(a, b) {
  return Math.round((startOfDay(b) - startOfDay(a)) / DAY);
}

/** 国务院公布的放假安排：[起, 止]，月/日 */
const HOLIDAYS = {
  2026: [
    { id: 'newyear', name: '元旦', from: [1, 1], to: [1, 3] },
    { id: 'spring', name: '春节', from: [2, 15], to: [2, 23] },
    { id: 'qingming', name: '清明', from: [4, 4], to: [4, 6] },
    { id: 'labour', name: '劳动节', from: [5, 1], to: [5, 5] },
    { id: 'duanwu', name: '端午', from: [6, 19], to: [6, 21] },
    { id: 'midautumn', name: '中秋', from: [9, 25], to: [9, 27] },
    { id: 'national', name: '国庆', from: [10, 1], to: [10, 7] }
  ],
  2027: [
    { id: 'newyear', name: '元旦', from: [1, 1], to: [1, 3] },
    { id: 'spring', name: '春节', from: [2, 5], to: [2, 13] },
    { id: 'qingming', name: '清明', from: [4, 3], to: [4, 5] },
    { id: 'labour', name: '劳动节', from: [5, 1], to: [5, 5] },
    { id: 'duanwu', name: '端午', from: [6, 9], to: [6, 9] },
    { id: 'midautumn', name: '中秋', from: [9, 15], to: [9, 15] },
    { id: 'national', name: '国庆', from: [10, 1], to: [10, 7] }
  ]
};

/** 表里没有的年份：只有公历固定的那三个能推，农历的不猜 */
const FIXED = [
  { id: 'newyear', name: '元旦', from: [1, 1], days: 3 },
  { id: 'labour', name: '劳动节', from: [5, 1], days: 5 },
  { id: 'national', name: '国庆', from: [10, 1], days: 7 }
];

/** 节日的叫法：口语里的写法都收在这儿 */
const FESTIVALS = [
  { id: 'newyear', re: /元旦|跨年(?!夜)/ },
  { id: 'spring', re: /春节|过年|大年初|除夕/ },
  { id: 'qingming', re: /清明/ },
  { id: 'labour', re: /劳动节|五一/ },
  { id: 'duanwu', re: /端午/ },
  { id: 'midautumn', re: /中秋/ },
  { id: 'national', re: /国庆|黄金周|十一(?![月个点分])/ }
];

/** 泛指"放假那几天"：不带具体节日名 */
const ANY_HOLIDAY = /节假日|假日|假期|放假的日子|长假|小长假|法定假|公休|节日/;

/** 工作日/上班日/平时上班那几天 */
const WORKWEEK = /工作日|上班日|工作日期间|周一到周五|周一至周五|周一到礼拜五/;

/**
 * 节日名后面紧跟这些字，说的就不是这个假期本身了：
 * 「国庆后一周交材料」是假期**之后**那七天，「春节前要买票」是之前那几天。
 * 认成假期本身会把「后一周」吃掉，日程就落到十月一号去了。
 * 这种交给相对时间的解析（一周后 / 三天后）去算，这里不接。
 */
const AROUND = /^\s*(?:之后|之后|以后|过后|结束后|完毕|之前|以前|前后|左右|前|后)/;

/** 这个模式在句子里第一次出现之后，紧跟着的是什么 */
function tailAfter(t, re) {
  const m = re.exec(t);
  if (!m) return null;
  re.lastIndex = 0;
  return t.slice(m.index + m[0].length);
}

/** 表里写的是 [月, 日] */
function dayOf(y, m, d) {
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

function spanOfEntry(entry, y) {
  const from = dayOf(y, entry.from[0], entry.from[1]);
  const to = dayOf(y, entry.to[0], entry.to[1]);
  return { from, to: endOfDay(to), days: daysBetween(from, to) + 1, name: entry.name, id: entry.id };
}

/** 这一年（以及下一年）的放假安排，按时间排好 */
function yearTable(y) {
  const list = [];
  const add = (year) => {
    const t = HOLIDAYS[year];
    if (t) {
      for (const e of t) list.push({ entry: e, y: year });
      return;
    }
    for (const f of FIXED) {
      list.push({
        entry: { id: f.id, name: f.name, from: f.from, to: [f.from[0], f.from[1] + f.days - 1] },
        y: year
      });
    }
  };
  add(y);
  add(y + 1);
  return list
    .map(x => spanOfEntry(x.entry, x.y))
    .sort((a, b) => a.from - b.from);
}

/** 最近一个还没过完的假期；指定 id 就找那个节日的最近一次 */
function nextHoliday(now, id) {
  const n = startOfDay(now);
  const table = yearTable(n.getFullYear());
  for (const h of table) {
    if (id && h.id !== id) continue;
    if (h.to.getTime() < n.getTime()) continue;
    return h;
  }
  // 指定了节日、今年这版表里没有（农历的）：往下一年找，找不到就算了
  if (id) {
    const next = yearTable(n.getFullYear() + 1).find(h => h.id === id);
    if (next) return next;
  }
  return null;
}

/**
 * 周末是哪两天。
 * 这一周以周一为首：周六 0 点起、周日 24 点止。
 * "上周末"给过去的那一段（调用方自己决定要不要用它）。
 */
function weekendOf(text, now) {
  const n = startOfDay(now);
  const mon = mondayOf(n);
  const thisSat = addDays(mon, 5);
  const pre = (text.match(/(上上|上|下下|下|这|本)?\s*(?:个|一)?\s*(?:周末|双休日|双休)/) || [])[1] || '';
  let sat;
  if (pre === '上上') sat = addDays(thisSat, -14);
  else if (pre === '上') sat = addDays(thisSat, -7);
  else if (pre === '下下') sat = addDays(thisSat, 14);
  else if (pre === '下') sat = addDays(thisSat, 7);
  else {
    /*
     * 没带前缀：周六、周日说的是"眼下这个周末"；
     * 周一到周五说的是"马上要到的那个"。
     * 周日另算：上午说"周末"多半还是今天（就剩半天了），
     * 下午两点以后再说，指的就是下一个——这一周的这个周末已经过去了。
     */
    const h = now instanceof Date ? now.getHours() : 12;
    if (n.getDay() === 0 && h >= 14) sat = addDays(thisSat, 7);
    else sat = thisSat;
  }
  const sun = addDays(sat, 1);
  const label = sat.getTime() === thisSat.getTime() ? '这周末'
    : sat.getTime() === addDays(thisSat, 7).getTime() ? '下周末'
      : sat.getTime() === addDays(thisSat, 14).getTime() ? '下下周末'
        : sat.getTime() === addDays(thisSat, -7).getTime() ? '上周末'
          : `${sat.getMonth() + 1}/${sat.getDate()} 那个周末`;
  return { kind: 'weekend', id: 'weekend', label, from: startOfDay(sat), to: endOfDay(sun), days: 2, name: '周末' };
}

/** 工作日：从今天（周末则是下周一）到那一周的周五 */
function workweekOf(now) {
  const n = startOfDay(now);
  const wd = n.getDay();
  const mon = mondayOf(n);
  const from = (wd === 0 || wd === 6) ? addDays(mon, 7) : n;
  const fri = addDays(from, 4 - ((from.getDay() + 6) % 7));
  return {
    kind: 'workweek', id: 'workweek',
    label: daysBetween(from, fri) === 4 ? '这一周的工作日' : '剩下的工作日',
    from, to: endOfDay(fri), days: daysBetween(from, fri) + 1, name: '工作日'
  };
}

/**
 * 这句话里的"有名字的时段"。
 * @returns {null|{kind:'weekend'|'workweek'|'holiday', id, label, from:Date, to:Date, days:number, name:string}}
 */
function of(text, now) {
  const t = String(text || '');
  if (!t) return null;
  const n = now ? new Date(now) : new Date();

  if (/(?:周末|双休日|双休)/.test(t) && !/(?:周|星期|礼拜)末了|周末愉快/.test(t)) {
    return weekendOf(t, n);
  }
  if (WORKWEEK.test(t)) return workweekOf(n);

  for (const f of FESTIVALS) {
    if (!f.re.test(t)) continue;
    if (AROUND.test(tailAfter(t, f.re) || '')) continue;
    const h = nextHoliday(n, f.id);
    if (h) {
      return {
        kind: 'holiday', id: h.id,
        label: h.name + (h.days > 1 ? '假期' : ''),
        from: h.from, to: h.to, days: h.days, name: h.name
      };
    }
  }
  if (ANY_HOLIDAY.test(t) && !AROUND.test(tailAfter(t, ANY_HOLIDAY) || '')) {
    const h = nextHoliday(n, null);
    if (h) {
      return {
        kind: 'holiday', id: h.id,
        label: h.name + (h.days > 1 ? '假期' : ''),
        from: h.from, to: h.to, days: h.days, name: h.name
      };
    }
  }
  return null;
}

/**
 * 这一段是不是整段已经过去了。
 * "周末"说在周日下午、假期已经放完：这时候往下过一周/等下一个，
 * 不能把日程记到昨天。
 */
function isPast(per, now) {
  if (!per) return false;
  return per.to.getTime() < startOfDay(now).getTime();
}

/** 往后挪：周末挪一周，假期挪到下一个同类假期 */
function forward(per, now) {
  if (!per) return null;
  if (per.kind === 'weekend') {
    const sat = addDays(startOfDay(per.from), 7);
    return Object.assign({}, per, {
      label: '下周末',
      from: sat,
      to: endOfDay(addDays(sat, 1)),
      days: 2
    });
  }
  if (per.kind === 'holiday') {
    const h = nextHoliday(addDays(startOfDay(per.to), 1), per.id)
      || nextHoliday(addDays(startOfDay(now), 1), null);
    if (!h) return null;
    return Object.assign({}, per, {
      label: h.name + (h.days > 1 ? '假期' : ''),
      from: h.from, to: h.to, days: h.days, id: h.id, name: h.name
    });
  }
  return per;
}

const NAMED = { weekend: true, workweek: true, holiday: true };

function isNamed(kind) {
  return !!NAMED[kind];
}

/** 举个例子给他听：问"哪天、几点"的时候用 */
function example(per) {
  if (!per) return '周六上午九点';
  if (per.kind === 'weekend') return '周六上午九点';
  if (per.kind === 'workweek') return '周三下午三点';
  const f = new Date(per.from);
  return `${f.getMonth() + 1}月${f.getDate()}号上午十点`;
}

/** 人话里那一段怎么写：这周末（11/28–11/29） */
function phrase(per) {
  if (!per) return '';
  const md = d => (d.getMonth() + 1) + '/' + d.getDate();
  const a = new Date(per.from);
  const b = addDays(new Date(per.to), 0);
  if (per.days <= 1) return `${per.label}（${md(a)}）`;
  return `${per.label}（${md(a)}–${md(b)}）`;
}

module.exports = {
  of, isNamed, isPast, forward, example, phrase,
  weekendOf, workweekOf, nextHoliday,
  startOfDay, endOfDay, addDays, daysBetween,
  HOLIDAYS
};
