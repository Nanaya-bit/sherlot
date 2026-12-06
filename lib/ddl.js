'use strict';
/**
 * 截止式的模糊时间：「下周一之前」「月底前」「三天内」「12月3号前」
 *
 * 这类话以前只有两种下场：
 *   折成"那天 09:00"——替他说了一个他没说的钟点，到点一响就是在编；
 *   或者一路追问"几点"——他要说的是"在这之前办完"，根本不是一个时刻。
 *
 * 现在按同一套规矩读：
 *   截止日   那句话指到的那一天；「下周一之前」就是下周一，「月底前」就是月末
 *   全天     这件事占的是那一整天：日历上标"全天"，不写某个钟点
 *   20:00    默认在这天晚上八点提一次——再往后，这一天就过去了
 *
 * 只认"日子/整段 + 之前|以前|前|之内|以内|为止|截止"这种带截止语气的说法。
 * 单说「周一」「月底」不归这里：那是普通日程，该问几点就问几点。
 * 「三天前」「上周三之前」也不归：那是在讲过去。
 */

const REMIND_HOUR = 20;
const REMIND_MIN = 0;
const SOON_MIN = 5;          // 八点已经过了：五分钟后就提，别记一条永远不响的

const CN = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };

/** 汉字数字与阿拉伯数字都吃：三 / 3 / 十二 */
function cn2num(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) return parseInt(t, 10);
  if (t === '十') return 10;
  if (t.length === 2 && t[0] === '十') return 10 + (CN[t[1]] || 0);
  if (t.length === 2 && t[1] === '十') return (CN[t[0]] || 0) * 10;
  if (t.length === 3 && t[1] === '十') return (CN[t[0]] || 0) * 10 + (CN[t[2]] || 0);
  if (t.length === 1 && CN[t] != null) return CN[t];
  return null;
}

function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function mondayOf(d) { const x = startOfDay(d); return addDays(x, -((x.getDay() + 6) % 7)); }
function monthEnd(y, m) { return new Date(y, m + 1, 0); }
function dayIn(y, m, day) { return new Date(y, m, day, 0, 0, 0, 0); }

/** 这一天怎么念：今天 / 明天 / 后天 / 周一（11/30）/ 11/30 周一 */
function dayLabel(day, now) {
  const n = startOfDay(now || new Date());
  const d = startOfDay(day);
  const diff = Math.round((d - n) / 864e5);
  const md = (d.getMonth() + 1) + '/' + d.getDate();
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  if (diff > 0 && diff < 7) return WEEK[d.getDay()] + '（' + md + '）';
  return md + ' ' + WEEK[d.getDay()];
}

/**
 * 这句话里有没有一个"到哪天为止"的期限。
 * @returns {{day:Date, at:Date, word:string, label:string, leftDays:number, soon:boolean, kind:string}|null}
 */
function detect(text, now) {
  const t = String(text || '');
  if (!t) return null;
  const n = now ? new Date(now) : new Date();
  const today = startOfDay(n);

  /*
   * 讲的是过去的一段（"上周三之前""上个月月底前"）：
   * 那不是期限，是追述。别把它算成将来某天，也别让「周三之前」这四个字
   * 从"上周三之前"里漏出来。
   */
  if (/(?:上上|上个?)\s*(?:个)?\s*(?:周|星期|礼拜)|上个?月|去年|前年/.test(t)) return null;

  const hit = (day, word, kind) => make(day, word, kind, today, n);
  let m;

  /* ① 具体到周几：「下周一之前」「周五前」「下下周三之内」 */
  m = t.match(/(下下|下|这|本)?\s*(?:个)?\s*(?:周|星期|礼拜)\s*([一二三四五六日天])\s*(?:之前|以前|前|为止|截止|(?:之)?以内|(?:之)?内)/);
  if (m) {
    const pre = m[1] || '';
    const wd = WEEKDAY[m[2]];
    const idx = wd === 0 ? 6 : wd - 1;
    const mon = mondayOf(n);
    let x;
    if (pre === '下下') x = addDays(mon, 14 + idx);
    else if (pre === '下') x = addDays(mon, 7 + idx);
    else if (pre === '这' || pre === '本') x = addDays(mon, idx);
    else x = addDays(today, (wd - n.getDay() + 7) % 7);
    return hit(x, m[0], 'weekday');
  }

  /* ② 只说哪一周：「本周内」「下周之前」「下下周内」 */
  m = t.match(/(下下|下|这|本)\s*(?:个)?\s*(?:周|星期|礼拜)\s*(?:之前|以前|前|为止|截止|结束之前|结束前|(?:之)?以内|(?:之)?内)/);
  if (m) {
    const pre = m[1];
    const offset = pre === '下下' ? 14 : (pre === '下' ? 7 : 0);
    const mon = mondayOf(n);
    const before = /之前|以前|前$|为止|截止/.test(m[0]) && pre !== '这' && pre !== '本';
    // 「下周之前」= 这一周结束（本周日）；「下周内」= 下一周结束
    const day = before ? addDays(mon, offset - 1) : addDays(mon, offset + 6);
    return hit(day, m[0], 'week');
  }

  /* ③ 以月为单位：「月底之前」「下个月之前」「这个月内」「下个月底前」 */
  m = t.match(/(下下|下|这|本)?\s*(?:个)?月\s*(?:底|末)\s*(?:之前|以前|前|为止|截止|(?:之)?以内|(?:之)?内)/);
  if (m) {
    const pre = m[1] || '';
    const off = pre === '下下' ? 2 : (pre === '下' ? 1 : 0);
    const base = new Date(today.getFullYear(), today.getMonth() + off, 1);
    return hit(monthEnd(base.getFullYear(), base.getMonth()), m[0], 'month');
  }
  m = t.match(/(下下|下|这|本)\s*(?:个)?月\s*(?:之前|以前|前|为止|截止)/);
  if (m) {
    const pre = m[1];
    // 「下个月之前」是在下个月开始之前 → 这个月的最后一天
    const off = pre === '下下' ? 1 : (pre === '下' ? -1 : 0);
    const base = new Date(today.getFullYear(), today.getMonth() + off, 1);
    return hit(monthEnd(base.getFullYear(), base.getMonth()), m[0], 'month');
  }
  m = t.match(/(下下|下|这|本)\s*(?:个)?月\s*(?:之)?(?:以内|内)/);
  if (m) {
    const pre = m[1];
    const off = pre === '下下' ? 2 : (pre === '下' ? 1 : 0);
    const base = new Date(today.getFullYear(), today.getMonth() + off, 1);
    return hit(monthEnd(base.getFullYear(), base.getMonth()), m[0], 'month');
  }

  /* ④ 以年为单位：「年底之前」「明年之前」「明年底之前」 */
  m = t.match(/(明年底|明年末|明年|今年底|今年末|今年|年底|年末)\s*(?:之前|以前|前|为止|截止)/);
  if (m) {
    // 「明年之前」= 今年过完；「明年底之前」= 明年过完
    let y = today.getFullYear();
    if (/^明年/.test(m[1]) && /底|末/.test(m[1])) y += 1;
    return hit(new Date(y, 11, 31), m[0], 'year');
  }

  /* ⑤ 写到日子：「12月3号前」「3号之前」 */
  m = t.match(/(?:(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*月\s*)?(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*[日号]\s*(?:之前|以前|前|为止|截止)/);
  if (m) {
    const mon = m[1] ? cn2num(m[1]) : null;
    const day = cn2num(m[2]);
    if (day != null && day >= 1 && day <= 31) {
      let x;
      if (mon != null) {
        x = dayIn(today.getFullYear(), mon - 1, day);
        if (x < today) x = dayIn(today.getFullYear() + 1, mon - 1, day);
      } else {
        x = dayIn(today.getFullYear(), today.getMonth(), day);
        // 这个月的那天已经过了：说的是下个月
        if (x < today) x = dayIn(today.getFullYear(), today.getMonth() + 1, day);
      }
      return hit(x, m[0], 'date');
    }
  }

  /* ⑥ 数得清的天数：「三天内」「一周之内」「两个月内」 */
  m = t.match(/(\d+|[一二两三四五六七八九十]+)\s*天\s*(?:之)?(?:以内|内)/);
  if (m) {
    const k = cn2num(m[1]);
    if (k != null && k > 0 && k <= 400) return hit(addDays(today, k), m[0], 'count');
  }
  m = t.match(/(\d+|[一二两三四五六七八九十]+)\s*(?:个)?\s*(?:周|星期|礼拜)\s*(?:之)?(?:以内|内)/);
  if (m) {
    const k = cn2num(m[1]);
    if (k != null && k > 0 && k <= 60) return hit(addDays(today, k * 7), m[0], 'count');
  }
  m = t.match(/(\d+|[一二两三四五六七八九十]+)\s*(?:个)?\s*月\s*(?:之)?(?:以内|内)/);
  if (m) {
    const k = cn2num(m[1]);
    if (k != null && k > 0 && k <= 24) {
      const x = new Date(today.getFullYear(), today.getMonth() + k + 1, 0);
      return hit(x, m[0], 'count');
    }
  }

  /* ⑦ 就在今天：「今天之内」「今晚之前」；「明天之前」也是今天过完 */
  m = t.match(/(今天|今日|今晚|明天|明日)\s*(?:之内|以内|内|结束之前|结束前|之前|以前)/);
  if (m) return hit(today, m[0], 'today');

  return null;
}

/** 把算出来的那一天收拾成统一形状：过去的日子往后挪一个周期，别记到昨天 */
function make(day, word, kind, today, now) {
  let d = startOfDay(day);
  if (d < today) {
    if (kind === 'weekday' || kind === 'week') d = addDays(d, 7);
    else if (kind === 'month') d = monthEnd(d.getFullYear(), d.getMonth() + 1);
    else if (kind === 'year') d.setFullYear(d.getFullYear() + 1);
    else if (kind === 'date') d.setMonth(d.getMonth() + 1);
    if (d < today) d = today;
  }
  const at = new Date(d);
  at.setHours(REMIND_HOUR, REMIND_MIN, 0, 0);
  let soon = false;
  if (at.getTime() <= now.getTime()) {
    // 八点已经过了：别记一条响不起来的，五分钟后就提
    at.setTime(now.getTime() + SOON_MIN * 60000);
    at.setSeconds(0, 0);
    soon = at.getDate() === d.getDate();
  }
  return {
    day: d,
    at,
    word: String(word || '').trim(),
    label: dayLabel(d, now),
    leftDays: Math.max(0, Math.round((d - startOfDay(now)) / 864e5)),
    soon,
    kind
  };
}

/** 落库时挂在这条日程上的几样：全天、期限那句话、到点就提 */
function fields(dl) {
  if (!dl) return {};
  return {
    allDay: true,
    deadline: String(dl.word || '').slice(0, 14),
    leadMinutes: 0,
    leadAsked: true
  };
}

/** 记下之后说的那句话。head：调用方想换掉开头那一句时传（放软的口气用），不传就是原来的 */
function line(dl, title, now, head) {
  if (!dl) return '';
  const lead = head || ('记下了：' + dl.label + ' 全天 · ' + String(title || '这件事').slice(0, 20) + '。');
  if (dl.soon) return lead + '八点已经过了，我这就提你一次。';
  return lead + '截止那天晚上八点我提你一次（你说的「' + dl.word + '」）。';
}

module.exports = {
  detect, fields, line, dayLabel,
  REMIND_HOUR, SOON_MIN,
  _cn2num: cn2num
};
