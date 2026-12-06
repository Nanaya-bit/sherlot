'use strict';
/**
 * 本地推理引擎（无需 API Key 也能完整演示）
 *  — 时间解析 / 拆词并行推理 / 日程登记 / 到点交付模板
 * 配置了模型 Key 时，这一层只作为"兜底"，不参与主流程。
 */

const reason = require('./reason');
const planner = require('./planner');
const agenda = require('./agenda');
const persona = require('./persona');
const moodKit = require('./mood');
const plan = require('./plan');
const cf = require('./conflict');
const period = require('./period');
const ddl = require('./ddl');
const careKit = require('./care');
const proactive = require('./proactive');
const offer = require('./offer');
const topic = require('./topic');
const follow = require('./follow');
const kindKit = require('./kind');

const CN = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function cn2num(s) {
  if (s == null || s === '') return null;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (s === '十') return 10;
  if (s.length === 1) return CN[s] != null ? CN[s] : null;
  if (s.length === 2) {
    if (s[0] === '十') return 10 + (CN[s[1]] || 0);
    if (s[1] === '十') return (CN[s[0]] || 0) * 10;
  }
  if (s.length === 3 && s[1] === '十') return (CN[s[0]] || 0) * 10 + (CN[s[2]] || 0);
  return null;
}

/* ---------------- 日期小工具（一律算"本地时区的一天"） ---------------- */

function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function endOfDay(d) { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
/** 周一为一周之首：中文说"下周三"，是从下周一开始数的 */
function mondayOf(d) { const x = startOfDay(d); return addDays(x, -((x.getDay() + 6) % 7)); }
/** 某年某月的第 n 天；那个月没有 31 号就落到月末，别让 Date 自己进到下个月 */
function dayIn(y, m, day) {
  const x0 = new Date(y, m, 1);
  const last = new Date(x0.getFullYear(), x0.getMonth() + 1, 0).getDate();
  return new Date(x0.getFullYear(), x0.getMonth(), Math.min(day, last));
}

const WEEKDAY = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
/**
 * 纯数字的日子：12/19、12-19、12.19。
 *
 * 点分是国内最常用的手写写法之一（"12.19 考四级"），以前只认斜杠和横杠，
 * 于是「改到12.19」被当成"没给日子"，改期直接卡住。
 *
 * 但点号也拿来表示小数：3.5 折、版本 1.5、2.5 小时——所以月份限死 1–12、
 * 日子限死 1–31，后面不许跟量词或单位，也不能再跟着数字。
 */
const NUM_DAY = '(?<![\\d.．])'
  + '(?<!本)(?<!本 )(?<!本  )(?<!第)(?<!第 )(?<!第  )(?<![vV])(?<![vV] )'
  + '(?:(?:19|20)\\d{2}\\s*[\\/.．\\-]\\s*)?'
  + '(?:1[0-2]|0?[1-9])\\s*[\\/.．\\-]\\s*'
  + '(?:3[01]|[12]\\d|0?[1-9])'
  + '(?!\\d)'
  + '(?!\\s*(?:折|倍|小时|分钟|钟头|元|块|米|公里|kg|g|MB|GB|%|个|人|版))';

const DAY_NO = '(\\d{1,2}|[一二两三四五六七八九十]{1,3})';
/** "号"后面跟这些，就不是日期：三号线 / 5号楼 / 2号门 / 1号床 */
const NO_TAIL = '(?!\\s*(?:楼|线|院|门|房|口|机|店|车|栋|床|桌|座|区|班|岗|柜|窗))';

/**
 * 阳历的日子：12月3日 / 3号 / 12-3。
 * 只给"几号"不给月份时，month 留空——月份得看这句里有没有"下个月/这个月"。
 * @returns {{month:number|null, day:number, text:string}|null}
 */
function domOf(text) {
  const s = String(text || '');
  let m = s.match(new RegExp('(\\d{1,2}|[一二两三四五六七八九十]{1,3})\\s*月\\s*' + DAY_NO + '\\s*[日号]?'));
  if (m) {
    const mon = cn2num(m[1]);
    const day = cn2num(m[2]);
    if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) return { month: mon, day, text: m[0] };
  }
  m = s.match(new RegExp('(' + NUM_DAY + ')'));
  if (m) {
    /*
     * 「版本 3.5」「第 1.5 版」：点分前面挂着"版本/第/v"时，它是编号，不是日子。
     * 正则里的 lookbehind 只能看紧挨着的一个字，中间夹个空格就漏了——
     * 所以拿到匹配位置再看一眼前文。
     */
    const before = s.slice(0, m.index).trimEnd();
    if (/(?:版本|第|[vV]|ver)$/.test(before)) return null;
    const parts = m[1].split(/[\/.．\-]/).map(x => parseInt(String(x).trim(), 10));
    const hasYear = parts.length >= 3;
    const mon = hasYear ? parts[1] : parts[0];
    const day = hasYear ? parts[2] : parts[1];
    if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) {
      return hasYear ? { year: parts[0], month: mon, day, text: m[1] } : { month: mon, day, text: m[1] };
    }
  }
  m = s.match(new RegExp(DAY_NO + '\\s*[日号]' + NO_TAIL));
  if (m) {
    const day = cn2num(m[1]);
    if (day >= 1 && day <= 31) return { month: null, day, text: m[0] };
  }
  return null;
}

/**
 * 只说了"哪一段时间"、没说哪一天：下周 / 下下周 / 下个月 / 年底 / 明年。
 *
 * 这类不能自己挑一天落库——「下周交报告」写成"下周一 09:00"，
 * 到点响的是他从来没说过的日子。所以只给出这一段的范围，让他补日子。
 * @returns {{kind:string, label:string, from:Date, to:Date, anchor:Date}|null}
 */
function spanOf(text, now) {
  const s = String(text || '');
  const n = now ? new Date(now) : new Date();
  const today = startOfDay(n);
  const mon = mondayOf(n);
  const week = (start, label) => ({
    kind: 'week', label,
    from: start,
    to: addDays(start, 6),
    anchor: start < today ? today : start
  });
  if (/下下(?:个)?(?:周|星期|礼拜)/.test(s)) return week(addDays(mon, 14), '下下周');
  if (/下(?:个)?(?:周|星期|礼拜)/.test(s)) return week(addDays(mon, 7), '下周');
  if (/(?:这|本)(?:个)?(?:周|星期|礼拜)/.test(s)) return week(mon, '这周');

  const month = (y, m, label) => {
    const first = new Date(y, m, 1);
    return {
      kind: 'month', label,
      from: first,
      to: new Date(first.getFullYear(), first.getMonth() + 1, 0),
      anchor: first < today ? today : first
    };
  };
  if (/下下个?月/.test(s)) return month(n.getFullYear(), n.getMonth() + 2, '下下个月');
  if (/下个?月|下月/.test(s)) return month(n.getFullYear(), n.getMonth() + 1, '下个月');
  if (/(?:这个月|本月)/.test(s)) return month(n.getFullYear(), n.getMonth(), '这个月');
  if (/年底|年末/.test(s)) {
    const dec = new Date(n.getFullYear(), 11, 1);
    return {
      kind: 'month', label: '年底',
      from: dec,
      to: new Date(n.getFullYear(), 11, 31),
      anchor: dec < today ? today : dec
    };
  }

  const monthOnly = s.match(/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*月(?!\s*\d)/);
  if (/明年/.test(s)) {
    // 「明年三月」：年份 + 月份，日子仍然没定
    if (monthOnly) {
      const mm = cn2num(monthOnly[1]);
      if (mm >= 1 && mm <= 12) return month(n.getFullYear() + 1, mm - 1, '明年' + mm + '月');
    }
    const jan = new Date(n.getFullYear() + 1, 0, 1);
    return { kind: 'year', label: '明年', from: jan, to: new Date(n.getFullYear() + 1, 11, 31), anchor: jan };
  }
  if (/下个?季度/.test(s)) {
    const q = Math.floor(n.getMonth() / 3) + 1;                 // 当前季度 1~4
    const first = new Date(n.getFullYear(), q * 3, 1);          // 下一季度首月
    return month(first.getFullYear(), first.getMonth(), '下季度');
  }
  return null;
}

/* ---------------- 「三周后」「两个月后」：一段，不是一天 ---------------- */

// 「后」和「左右 / 前后 / 上下」都算：后者本来就是"大概"，更不该钉成一个日子
const REL_TAIL = '(左右|前后|上下|(?:以)?后)';
const REL_WEEK = new RegExp('(\\d+|[一二两三四五六七八九十]+)\\s*(?:个)?\\s*(?:周|星期|礼拜)\\s*' + REL_TAIL);
const REL_MONTH = new RegExp('(\\d+|[一二两三四五六七八九十]+)\\s*(?:个)?\\s*月\\s*' + REL_TAIL);

/**
 * 「三周后」「两个月后」：跨了好几周的相对说法，本身是一个含糊的区间。
 *
 * 按"今天 + 21 天"钉死成一个日子，等于替他报了一个他没说过的日期——
 * 到点一响，响的是假话；日历上也从此多了一格看似确定、其实随时会变的事。
 * 所以这里只把那段框出来（"三周后"就是三周后的那一周），等他补具体哪天。
 *
 * 天数级的（"三天后""一周后"）不算：那是能数清的近处，照旧按某一天问几点；
 * 但"一周左右"这种带了"左右/前后"的，本来就是在估，仍按段看。
 * @returns {{kind:string,label:string,from:Date,to:Date,anchor:Date,rel:true}|null}
 */
function relWindow(text, now) {
  const s = String(text || '');
  const n = now ? new Date(now) : new Date();
  const today = startOfDay(n);
  const near = tail => /左右|前后|上下/.test(tail || '');

  const wk = s.match(REL_WEEK);
  if (wk) {
    const k = cn2num(wk[1]);
    if (k != null && (k >= 2 || near(wk[2])) && k <= 52) {
      // "三周后"= 三周之后的那一周：从那一周的周一起，到周日
      const d = addDays(today, k * 7);
      const from = mondayOf(d);
      const to = addDays(from, 6);
      return { kind: 'week', label: wk[1] + '周' + (near(wk[2]) ? '左右' : '后'), from, to, anchor: from, rel: true };
    }
    return null;
  }

  const mo = s.match(REL_MONTH);
  if (mo) {
    // 月份级的更是估个大概：就在那一个月里，别再往下拆到某一天
    const k = cn2num(mo[1]);
    if (k != null && k >= 1 && k <= 24) {
      const base = new Date(today.getFullYear(), today.getMonth() + k, 1);
      return {
        kind: 'month', label: mo[1] + '个月' + (near(mo[2]) ? '左右' : '后'),
        from: base,
        to: new Date(base.getFullYear(), base.getMonth() + 1, 0),
        anchor: base,
        rel: true
      };
    }
  }
  return null;
}

/** 段的名字带上范围：「三周后（12/14–12/20）」，问他的时候才有个落点 */
function spanHead(span) {
  if (!span) return '';
  /*
   * 有名字的那一段（这周末、元旦假期）：名字后面把日子也写出来——
   * "这周末（11/28–11/29）"，他自己一眼就能对上，不用换算。
   */
  if (period.isNamed(span.kind) && span.from && span.to) {
    return String(span.label || '') + '（' + spanWord(span.from, span.to, '') + '）';
  }
  if (!span.rel || !span.from || !span.to) return span.label || '';
  return span.label + '（' + spanWord(span.from, span.to, '') + '）';
}

/**
 * 这句话的时间只到"三周后""两个月后"这一级吗？
 * 是的话，谁都不许把它折成某一天——哪怕模型已经算好了。
 *
 * 只要这句里另有准头（钟点、"3 号"、"下周三"），就不算含糊：
 * 「三周后的周三下午三点」本来就说得清，照他说的记。
 * @returns {object|null} relWindow 的那一段
 */
function fuzzyWindowOf(text, now) {
  const t = String(text || '');
  const n = now ? new Date(now) : new Date();
  const w = relWindow(t, n);
  if (!w) return null;
  if (clockOf(t)) return null;
  if (/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*[日号]/.test(t)) return null;
  if (/(下下|下|这|本)?(?:个)?(?:周|星期|礼拜)[一二三四五六日天]/.test(t)) return null;
  return w;
}

/** 「这个月 / 下个月 / 下下个月」把月份定下来；没说就返回 null */
function monthHint(text, now) {
  const s = String(text || '');
  const n = now ? new Date(now) : new Date();
  let y = n.getFullYear();
  let m = n.getMonth();
  if (/下下个?月/.test(s)) m += 2;
  else if (/下个?月|下月/.test(s)) m += 1;
  else if (/(?:这个月|本月)/.test(s)) m += 0;
  else return null;
  const x = new Date(y, m, 1);
  return { y: x.getFullYear(), m: x.getMonth() };
}

/** 一句话里的"哪半天"：用来问"下午几点"时把范围收窄，不用从头问 */
function partOf(t) {
  const s = String(t || '');
  if (/凌晨/.test(s)) return '凌晨';
  if (/明早|今早|早上|早晨|清早|上午/.test(s)) return '上午';
  if (/中午/.test(s)) return '中午';
  if (/下午/.test(s)) return '下午';
  if (/傍晚/.test(s)) return '傍晚';
  if (/今晚|晚上|夜里|晚间|明晚/.test(s)) return '晚上';
  return '';
}

/**
 * 分钟部分的读法：半 / 一刻 / 三刻 / 整 / 零五 / 二十五。
 * 单独拎出来，是因为"一刻"不是 1 分、"零五"不是 5 点——差一个字就是差一刻钟。
 */
function minuteOf(raw) {
  if (raw == null || raw === '') return null;
  const s = String(raw);
  if (s === '半') return 30;
  if (s === '一刻') return 15;
  if (s === '三刻') return 45;
  if (s === '整') return 0;
  const m = s.replace(/^[零〇]/, '');          // 「十点零五」的零是分隔符，不是数字
  if (!m) return 0;
  if (/^\d{1,2}$/.test(m)) return parseInt(m, 10);
  return cn2num(m);
}

/**
 * 只认"几点几分"：9:30 / 九点半 / 下午三点 / 上午十点 / 四点一刻 / 差五分十点。
 * 认不出来就返回 null——和"哪天"分开，是因为两件事要分开问：
 * 「明天」只说了哪一天，几点还得他自己给。
 */
function clockOf(text) {
  const t = String(text || '');
  let hour = null, minute = 0;
  const colon = t.match(/(\d{1,2})\s*[:：]\s*(\d{1,2})/);
  /*
   * 「差五分十点」「十点差五分」：两个数字是反着的，五点才是差量、十点才是目标。
   * 这两条要排在"几点几分"前面，否则先被读成 10:05——差一刻钟的闹钟，比不响还糟。
   */
  const before = t.match(/差\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:分|分钟)?\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*点/);
  const after = t.match(/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*点\s*差\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:分|分钟)/);
  const dian = t.match(/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*点\s*(一刻|三刻|半|整|\d{1,2}|[零〇一二两三四五六七八九十]{1,3})?\s*分?/);

  if (colon) { hour = parseInt(colon[1], 10); minute = parseInt(colon[2], 10); }
  else if (before) {
    const m = cn2num(before[1]), h = cn2num(before[2]);
    if (m != null && h != null && m > 0 && m <= 60) {
      hour = h - (m === 60 ? 0 : 1);
      minute = m === 60 ? 0 : 60 - m;
      if (hour < 0) hour += 24;
    }
  } else if (after) {
    const h = cn2num(after[1]), m = cn2num(after[2]);
    if (m != null && h != null && m > 0 && m <= 60) {
      hour = h - (m === 60 ? 0 : 1);
      minute = m === 60 ? 0 : 60 - m;
      if (hour < 0) hour += 24;
    }
  } else if (dian) {
    hour = cn2num(dian[1]);
    const mm = minuteOf(dian[2]);
    if (mm != null) minute = mm;
  }
  if (hour == null || isNaN(hour) || hour < 0 || hour > 24) return null;
  if (minute < 0 || minute > 59) return null;
  const pm = /下午|傍晚|晚上|夜里|晚间|明晚|今晚/.test(t);
  const am = /凌晨|早上|早晨|清早|上午|明早|今早/.test(t);
  if (pm && hour < 12) hour += 12;
  if (am && hour === 12) hour = 0;
  if (hour > 23) hour -= 24;           // "晚上十二点"就是零点
  // 上面那条只在 hour 被加成 24 时生效；"晚上十二点"这种写法是 12，得单独按零点算
  if (hour === 12 && /晚上|夜里|晚间|明晚|今晚|凌晨/.test(t)) hour = 0;
  return { hour, minute };
}

/**
 * 解析中文时间表达。
 * @returns {{due:Date, hasDay:boolean, soft:boolean, coarse:boolean, part:string, clock:object|null}|null}
 *
 * coarse = "只知道哪一天（或哪半天），不知道几点"。这类不猜：
 * 「明天」「两天后」「今天下午」都是 coarse，先问一句几点；
 * 「明天九点」「半小时后」是准的，直接落库。
 */
function parseWhenBase(text, now) {
  const t0 = String(text || '');
  /*
   * 「下下周周六」这种叠着说的口头说法，先并回标准写法。
   *
   * 不并的话，正则从第二个"下"开始匹配成「下 周 六」——下周六，
   * 他说的明明是下下周六，改期就改到了原来那一天，看着像"没动"。
   */
  const t = t0.replace(/((?:下下|下|这|本)(?:个)?(?:周|星期|礼拜))(?:个)?(?:周|星期|礼拜)(?=[一二三四五六日天])/, '$1');
  const nowD = now ? new Date(now) : new Date();
  const d = new Date(nowD);

  // 「上周三」「上个月底」是在讲过去，别算成将来的日子
  if (/去年|前年|上个?月|上(?:个)?(?:周|星期|礼拜)/.test(t)
    && !/下下?(?:个)?(?:周|星期|礼拜)|下个?月/.test(t)) return null;

  const clock = clockOf(t);
  const part = partOf(t);
  let hour = clock ? clock.hour : null;
  let minute = clock ? clock.minute : 0;

  /*
   * 带期限的说法：「下周一之前」「月底前」「三天内」「12月3号前」。
   *
   * 这不是"哪天还没定"，也不是某个钟点——他要的是"在这之前办完"。
   * 以前这类话会被折成那天 09:00（替他说了个没说的钟点），
   * 或者一路追问"几点"。现在统一记成：截止那天、整天、晚上八点提一次。
   * 真要在这天几点做，他自己会说（"下周一之前下午三点"），那就按他说的点。
   */
  const dl = ddl.detect(t, nowD);
  if (dl && !clock) {
    return { due: dl.at, hasDay: true, soft: false, coarse: false, part: '', clock: null, deadline: dl, span: null };
  }
  if (dl && clock) {
    const x = new Date(dl.day);
    x.setHours(clock.hour, clock.minute, 0, 0);
    return { due: x, hasDay: true, soft: false, coarse: false, part, clock, deadline: dl, span: null };
  }

  // 相对时间：半小时后 / 两个小时后 / 20 分钟后 / 30 秒后 / 待会儿
  let rel = null;
  let relSec = 0;
  const rh = t.match(/(半|(\d+|[一二两三四五六七八九十]+))\s*个?\s*(小时|钟头)(?:以)?后/);
  const rs = t.match(/(\d+|[一二两三四五六七八九十]+)\s*秒钟?后/);
  const rm = t.match(/(半|(\d+|[一二两三四五六七八九十]+))\s*分钟?后/);
  if (rh) {
    if (rh[1] === '半') rel = 30;
    else { const n = cn2num(rh[2]); if (n != null) rel = n * 60; }
  } else if (rs) {
    // 「30 秒后」：路演时最近的那一档，秒级就够，别等到下一分钟
    const n = cn2num(rs[1]);
    if (n != null) { rel = 0; relSec = n; }
  } else if (rm) {
    // 「半分钟后」是 30 秒，不是 30 分钟
    if (rm[1] === '半') { rel = 0; relSec = 30; }
    else { const n = cn2num(rm[2]); if (n != null) rel = n; }
  } else if (/待会儿|待会|一会儿|过会儿|晚点|稍后/.test(t)) rel = 40;
  else if (/马上|立刻|现在就/.test(t)) rel = 10;

  // 没有具体点、也不是"多久之后"：只知道哪一天 → 要问一句
  const coarse = !clock && rel == null;

  // 只给了半天：这只是解析锚点，不能直接落成一个提醒时间。
  if (hour == null) {
    if (/凌晨/.test(t)) hour = 1;
    else if (/明早|早上|早晨|清早|上午/.test(t)) hour = 8;
    else if (/中午/.test(t)) hour = 12;
    else if (/下午/.test(t)) hour = 15;
    else if (/傍晚/.test(t)) hour = 18;
    else if (/今晚|晚上|夜里|晚间|明晚/.test(t)) hour = 20;
  }

  const at = (x, defHour) => {
    x.setHours(hour == null ? defHour : hour, minute || 0, 0, 0);
    return x;
  };

  if (rel != null) {
    if (relSec) d.setSeconds(d.getSeconds() + relSec, 0);
    else { d.setMinutes(d.getMinutes() + rel); d.setSeconds(0, 0); }
    return { due: d, hasDay: true, soft: true, coarse: false, part, clock };
  }

  /*
   * 有名字的时段：周末、工作日、节假日，以及元旦/春节/国庆……
   *
   * 它们是一段，不是一个点。"周末"是周六加周日，不是周六一天；
   * "国庆"是七天，不是十月一号那一天。起止都定下来，日历整段占住，
   * 回复里也照着这一段说，不再冒出一句"周六 09:00"。
   */
  const per0 = period.of(t, nowD);
  if (per0) {
    let per = per0;
    // 整段已经过完（周日下午说"周末"、假期早放完了）：往后挪一个，别记到昨天
    if (period.isPast(per, nowD)) per = period.forward(per, nowD) || per;
    /*
     * 这一天已经过去了、这一段还在（周日说"周末"，周六已经不在）：
     * 起点就从今天算，别把日子记到昨天去。
     */
    const today0 = startOfDay(nowD);
    const from = startOfDay(new Date(per.from));
    const anchor = from.getTime() < today0.getTime() ? today0 : from;
    const x = new Date(anchor);
    at(x, 9);
    const end = new Date(per.to);
    return {
      due: x, hasDay: true, soft: false, coarse, part, clock,
      until: end, spanDays: per.days,
      span: { kind: per.kind, label: per.label, from: new Date(per.from), to: end, per: per.id }
    };
  }

  // 周几：下周三 / 下下周三 / 这周三 / 周三
  const wm = t.match(/(下下|下|这|本)?(?:个)?(?:周|星期|礼拜)([一二三四五六日天])/);
  if (wm) {
    const pre = wm[1] || '';
    const wd = WEEKDAY[wm[2]];
    const idx = wd === 0 ? 6 : wd - 1;              // 周一 = 0 … 周日 = 6
    const mon = mondayOf(nowD);
    let base;
    if (pre === '下下') base = addDays(mon, 14 + idx);
    else if (pre === '下') base = addDays(mon, 7 + idx);   // "下周三"是下周的周三，不是最近的周三
    else if (pre === '这' || pre === '本') base = addDays(mon, idx);
    else base = addDays(startOfDay(nowD), (wd - nowD.getDay() + 7) % 7);
    const x = new Date(base);
    at(x, 9);
    // 「本周三」钉住这一周；只有没指定周次的「周三」允许取下一次。
    if (!pre && (startOfDay(x) < startOfDay(nowD)
      || (clock && !approxClockOf(t) && x <= nowD))) x.setDate(x.getDate() + 7);
    return { due: x, hasDay: true, soft: false, coarse, part, clock, span: null };
  }

  let dayOffset = null;
  if (/大后天/.test(t)) dayOffset = 3;
  else if (/后天/.test(t)) dayOffset = 2;
  else if (/明天|明日|明早|明晚|明儿/.test(t)) dayOffset = 1;
  else if (/今天|今晚|今日|今早/.test(t)) dayOffset = 0;

  // 「三天后」：日子算得出来，点同样还没定
  if (dayOffset == null) {
    const dm = t.match(/(\d+|[一二两三四五六七八九十]+)\s*天(?:以)?后/);
    if (dm) { const n = cn2num(dm[1]); if (n != null) dayOffset = n; }
  }
  /*
   * 「两周后」以上（relWindow）：那是含糊的一段，别折成"今天 + N×7 天"这一个日子。
   * 只有"一周后"仍按某一天算——一周之后的同一天，是能数得清、也就数得准的。
   */
  if (dayOffset == null) {
    const wkm = t.match(REL_WEEK);
    if (wkm) {
      const k = cn2num(wkm[1]);
      // "一周左右"仍是一段：都打上"左右"了，就别替他挑一天
      if (k === 1 && !/左右|前后|上下/.test(wkm[2] || '')) dayOffset = 7;
    }
  }
  // 「周末」：这一周的周六；今天就是周六就算今天，周日算下周六
  if (dayOffset == null && /周末/.test(t)) {
    d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7));
    at(d, 9);
    // 今天就是周六、点已经过了：说的是下个周末
    if (d.getTime() <= nowD.getTime() && nowD.getTime() - d.getTime() > 10 * 60000) d.setDate(d.getDate() + 7);
    return { due: d, hasDay: true, soft: false, coarse, part, clock, span: null };
  }

  // 月份上下文：「下个月十号」「这个月 5 号」——日子只给了几号，月份得从这句里找
  const monthCtx = monthHint(t, nowD);

  // 「12月3号」「下个月十号」「3号」：日子是确定的，点还不一定
  const dom = domOf(t);
  if (dayOffset == null && dom) {
    let x;
    if (dom.month != null && dom.year) {
      // 「2026.12.19」：年份也说了，就按他说的那一年落，别拿今年去猜
      x = dayIn(dom.year, dom.month - 1, dom.day);
    } else if (dom.month != null) {
      x = dayIn(nowD.getFullYear(), dom.month - 1, dom.day);
      if (x.getTime() < startOfDay(nowD).getTime()) x = dayIn(nowD.getFullYear() + 1, dom.month - 1, dom.day);
    } else if (monthCtx) {
      x = dayIn(monthCtx.y, monthCtx.m, dom.day);
      // "这个月 5 号"说在 23 号：这个月已经过了，往后挪一个月，别记到过去
      if (x.getTime() < startOfDay(nowD).getTime()) x = dayIn(monthCtx.y, monthCtx.m + 1, dom.day);
    } else {
      x = dayIn(nowD.getFullYear(), nowD.getMonth(), dom.day);
      if (x.getTime() < startOfDay(nowD).getTime()) x = dayIn(nowD.getFullYear(), nowD.getMonth() + 1, dom.day);
    }
    at(x, 9);
    return { due: x, hasDay: true, soft: false, coarse, part, clock, span: null };
  }

  /*
   * 「两周后」「两个月后」：含糊的一段（relWindow），不在这里折成某一天。
   * 先算出来，下面的"月底/月初"和整段分支都要让开。
   */
  const relSpan = relWindow(t, nowD);

  // 以"月"为单位的日子：月底 / 月初（"N 个月后"归 relSpan，不在这儿钉死）
  let monthAbs = null;
  if (dayOffset == null && !relSpan) {
    if (/月底/.test(t)) {
      const base = monthCtx ? new Date(monthCtx.y, monthCtx.m, 1) : new Date(nowD.getFullYear(), nowD.getMonth(), 1);
      monthAbs = new Date(base.getFullYear(), base.getMonth() + 1, 0);
    }
    if (!monthAbs && /月初/.test(t)) {
      monthAbs = monthCtx ? new Date(monthCtx.y, monthCtx.m, 1) : new Date(nowD.getFullYear(), nowD.getMonth() + 1, 1);
    }
  }

  /*
   * 「下周」「下个月」「年底」：只知道是哪一段，不知道哪天。
   * 不自己挑一天——把这一段的范围带出去，先问清"哪天、几点"。
   */
  const span = spanOf(t, nowD) || relSpan;

  if (hour == null && dayOffset == null && monthAbs == null && !span) return null;

  if (monthAbs) {
    const x = new Date(monthAbs);
    at(x, 9);
    if (x.getTime() <= nowD.getTime()) x.setDate(x.getDate() + 1);
    return { due: x, hasDay: true, soft: false, coarse, part, clock, span: null };
  }

  if (dayOffset != null) {
    d.setDate(d.getDate() + dayOffset);
    at(d, 9);
    // 日期已经说清楚，不替用户顺延。过了的具体钟点由登记闸门拒绝；日期占位仍是这一天。
    return { due: d, hasDay: true, soft: false, coarse, part, clock, span: null };
  }

  if (span) {
    const x = new Date(span.anchor);
    at(x, 9);                                   // anchor 只是占位：真正的日子还不知道
    return { due: x, hasDay: true, soft: false, coarse: true, part, clock, span };
  }

  if (hour == null) return null;
  if (hour < 0 || hour > 23) return null;
  d.setHours(hour, minute || 0, 0, 0);
  if (d.getTime() <= nowD.getTime() && nowD.getTime() - d.getTime() > 10 * 60000) d.setDate(d.getDate() + 1);
  return { due: d, hasDay: true, soft: false, coarse: false, part, clock, span: null };
}

/**
 * 解析时间，并把"这段事到哪天结束"一起带出来。
 *
 * due 只回答"从哪一刻开始"；一件持续好几天的事还得有 until。
 * 以前只有"占位"才带 untilAt，于是「写三天」「到周五」全被压成了开头那一刻——
 * 日历上只标第一天，提醒也只响一个点。这里统一补上：
 *   until   最后一天的 23:59:59
 *   spanDays 一共几天（含头含尾）
 */
function parseWhen(text, now) {
  const t = String(text || '');
  const n = now ? new Date(now) : new Date();
  let res = parseWhenBase(t, now);
  /*
   * 「今明两天」「明后天」：日子缩在一个词里，parseWhenBase 认不出来，
   * 但并着说的那两天是清楚的——起点按头一天算。
   */
  const pw = pairWindow(t, n);
  if ((!res || !res.due) && pw) {
    const d = new Date(pw.from);
    d.setHours(9, 0, 0, 0);
    res = { due: d, coarse: true, clock: null, part: null };
  }
  if (!res || !res.due) return res;
  // 「下周」「下个月」连哪一天都还没定，谈不上到哪天结束
  if (res.span) return res;
  /*
   * 「明天和后天两天」：parseWhenBase 只挑到了其中一个
   * （常常是后一个），起点得拉回并着说的头一天。
   */
  if (pw) {
    if (startOfDay(res.due).getTime() !== pw.from.getTime()) {
      const d = new Date(pw.from);
      if (res.clock) d.setHours(res.due.getHours(), res.due.getMinutes(), 0, 0);
      else d.setHours(res.due.getHours() || 9, res.due.getMinutes() || 0, 0, 0);
      res.due = d;
    }
    res.until = endOfDay(pw.to);
    res.spanDays = pw.days;
    return res;
  }
  const end = spanEnd(t, res.due, n);
  if (end) {
    res.until = end;
    res.spanDays = Math.round((startOfDay(end) - startOfDay(res.due)) / 864e5) + 1;
  }
  return res;
}

/* ------------------------------------------------------------------ */
/* 落库前对表：模型给的时间，得对得上他原话                              */
/* ------------------------------------------------------------------ */

/**
 * 落库前把上游（模型）给的时间和他原话对一次表。
 *
 * 模型算时间偶尔会歪，歪法就那么几种：
 *   「下午三点」写成 03:00、「今晚八点」落到 08:00、
 *   「明天」算成今天、跨月跨年算错一天；
 * 还有一种更隐蔽的——他根本没说几点，模型自己替他挑了个 9:00。
 *
 * 原话就在手边，本地解析器逐字读它，答案比模型稳。所以落库前先定清楚谁说了算：
 *   原话里有确切钟点 → 本地说了算（fix）
 *   原话里只有日子     → 别替他定钟点，按整天记着、不响铃（vague）
 *   本地也读不出       → 不猜，原样放行（ok）
 *
 * @param {string} text   他这一轮的原话（不要传拼了上文的 judgeText）
 * @param {string} title  这条日程的标题，用来在多任务句里对上是哪一件
 * @param {string} dueAt  上游给的时间
 * @returns {{action:'ok'|'fix'|'vague', dueAt:string|null, untilAt:string|null, why:string, ask:object|null}}
 */
function auditWhen(text, title, dueAt, now) {
  const n = now ? new Date(now) : new Date();
  const t = String(text || '');
  const out = { action: 'ok', dueAt: dueAt || null, untilAt: null, why: '', ask: null };
  if (!t) return out;

  const raw = dueAt ? new Date(dueAt) : null;
  const rawOk = !!raw && !isNaN(raw.getTime());

  /*
   * 期限（"下周一之前""月底前""三天内"）：这条不同于别的含糊说法——
   * 截止日读得出来，作息也定死了（整天 + 晚上八点提一次）。
   * 模型多半会写成那天 00:00 或 09:00，两个都是他没说过的钟点；
   * 这一档本地说了算，别让它拿一个"看着像"的时刻糊过去。
   */
  const ddlHit = ddl.detect(t, n);
  if (ddlHit) {
    const want = ddlHit.at.getTime();
    const same = rawOk && Math.abs(raw.getTime() - want) < 60000;
    return Object.assign(out, {
      action: same ? 'ok' : 'fix',
      dueAt: ddlHit.at.toISOString(),
      untilAt: null,
      why: same ? '' : (rawOk ? 'deadline' : 'invalid')
    }, ddl.fields(ddlHit));
  }

  /*
   * 本地读法：先按小句挑出"和这条最像"的那一件。
   * remindersOf 只收"钟点清楚"的条目，它给出什么，就是他能定下来的什么。
   */
  const list = remindersOf(t, n);
  let local = null;
  if (list.length === 1) local = list[0];
  else if (list.length > 1) {
    const key = String(title || '');
    local = list.slice().sort((a, b) =>
      agenda.similarity(key, b.title) - agenda.similarity(key, a.title))[0];
    // 标题对不上（模型换了说法）：宁可不认，也别把另一件事的时间扣到这条头上
    if (local && key && agenda.similarity(key, local.title) < 0.34) local = null;
  }

  if (local && local.clocked) {
    const want = new Date(local.dueAt);
    if (rawOk && Math.abs(raw.getTime() - want.getTime()) < 60000) {
      // 时刻对上了，顺手把"跨天"的尾巴补齐——模型常只写开头那一刻
      out.untilAt = local.untilAt || null;
      return out;
    }
    /*
     * 原话本身就没打算说准（「三点多」「十点左右」）：本地只会读成整点，
     * 模型给的 15:20 反而更贴近他的话。差在半小时以内的，认模型的。
     */
    const hazy = /多|左右|前后|上下|大概|差不多|约/.test(t);
    if (rawOk && hazy && Math.abs(raw.getTime() - want.getTime()) <= 30 * 60000) {
      out.untilAt = local.untilAt || null;
      return out;
    }
    out.action = 'fix';
    out.why = rawOk ? 'clock' : 'invalid';
    out.dueAt = want.toISOString();
    out.untilAt = local.untilAt || null;
    return out;
  }

  /*
   * 本地读不出确切钟点：要看他是"只说到了哪天"。
   * clockAsk 正是这个判据（need==='clock' 就是要问几点），
   * 问句、日子、标题都是现成的——标准只留一份，别另写一套。
   */
  const ask = clockAsk(t, n);
  if (ask && ask.need === 'clock' && list.length <= 1) {
    const day = ask.dueAt ? startOfDay(new Date(ask.dueAt)) : null;
    out.action = 'vague';
    out.why = 'no-clock';
    out.dueAt = day ? day.toISOString() : out.dueAt;
    out.ask = ask;
    return out;
  }

  return out;
}

function fmtDue(due, now) {
  if (!due) return '未定时间';
  const n = now ? new Date(now) : new Date();
  const p = x => String(x).padStart(2, '0');
  const sameDay = due.toDateString() === n.toDateString();
  const tmr = new Date(n); tmr.setDate(tmr.getDate() + 1);
  const day = sameDay ? '今天' : (due.toDateString() === tmr.toDateString() ? '明天' : `${due.getMonth() + 1}/${due.getDate()} ${WEEK[due.getDay()]}`);
  return `${day} ${p(due.getHours())}:${p(due.getMinutes())}`;
}

/**
 * 多句时以"有动作的那一句"为准。
 * 「今天好累，三天后交论文」：整句里先看到"今天"，照它算就成了今天——
 * 真正要办的是三天后那句，时间得从那一句里取。
 */
function whenOf(text, now) {
  const task = timedTasks(text, now).at(-1);
  return task ? taskWhen(task, now) : parseWhen(text, now);
}

/** 只说日子不说点：今天 / 明天 / 后天 / 周三（11/25） */
function fmtDayWord(due, now) {
  const n = now ? new Date(now) : new Date();
  const a = new Date(n); a.setHours(0, 0, 0, 0);
  const b = new Date(due); b.setHours(0, 0, 0, 0);
  const diff = Math.round((b - a) / 864e5);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  if (diff === -1) return '昨天';
  if (diff > 0 && diff < 7) return `${WEEK[b.getDay()]}（${b.getMonth() + 1}/${b.getDate()}）`;
  return `${b.getMonth() + 1}/${b.getDate()} ${WEEK[b.getDay()]}`;
}

/* ------------------------------------------------------------------ */
/* 时间只到"哪天"：先问一句几点，再落库                                  */
/* ------------------------------------------------------------------ */

/** 句子里有没有"换了一天"的词：回答里另给了日子时以他说的为准 */
const DAY_WORD = /大?后天|明天|明日|明早|明晚|今天|今日|今晚|今早|下下(?:个)?(?:周|星期|礼拜)|下周|这周|本周|周末|月底|月初|下下个?月|下个月|这个月|本月|年底|年末|明年|下个?季度|天后|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|\d+\s*月\s*\d+\s*[日号]|[一二两三四五六七八九十]+\s*月\s*[一二两三四五六七八九十]+\s*[日号]|\d{1,2}\s*号|\d+\s*天(?:以)?后|\d+\s*(?:个)?\s*(?:周|星期|礼拜)(?:以)?后|\d+\s*(?:个)?\s*月(?:以)?后/;
/** 反悔：这条不记了 */
const CANCEL = /^(算了|不用了?|不记了|取消|先不记|不用记|别记了|删了吧)/;
/**
 * 他回的是"还没有具体时间"。
 *
 * 这时候追问第二次就讨人嫌了——但也不能凭空写个 9:00：
 * 先按整天（或他说的那一整段）记在日历上，不响铃，等他自己说准。
 */
const VAGUE_ANSWER = /(没有?|没|未)(具体|确定|想好|决定|敲定|拍定|商定|约好|定)|时间(还|也)?(没|未)(有)?(定|确定)|不确定|再(确认|核实|问问|问下|定|商量)|不知道|说不准|说不?好|看情况|待定|暂定|随便|都行|都可以|随时|全天|一整天|整一天|到时候(再)?说|再说吧|没想好|不清楚|不固定|再想想|先想想|让我想想|再看看吧/;
/**
 * 句子里"哪一天"那一段。
 * 判断"是不是在说还没定"时要先把它摘掉——「12月17号，几点还没定」是回答，
 * 不是含糊其辞：日子他已经给了，含糊的只有钟点。
 */
const DATE_BIT = /(?:下下|下|这|本)?(?:个)?(?:周|星期|礼拜)[一二三四五六日天]|大?后天|明天|明日|今天|今日|今晚|明晚|当天|月底|月初|周末|(?:\d{1,2}|[一二两三四五六七八九十]{1,3})\s*月\s*(?:\d{1,2}|[一二两三四五六七八九十]{1,3})\s*[日号]|(?:\d{1,2}|[一二两三四五六七八九十]{1,3})\s*[日号]/g;
/** 回答里自己带了"哪半天"：带了就按他说的，别拿挂起时的那半天去套 */
const PART_WORD = /凌晨|早上|早晨|清早|上午|中午|下午|傍晚|晚上|夜里|晚间/;

/** 问"几点"的那句话：把日子和事情都说清楚，别让他再猜是哪一件 */
function askLine(when, title, now) {
  const day = fmtDayWord(when.due, now);
  const part = when.part || '';
  const head = part ? day + part : day;
  const eg = part === '下午' ? '下午三点' : part === '晚上' ? '晚上八点' : part === '上午' ? '上午十点' : '下午三点';
  return `${head} · ${title}。几点？给我个时间点就记上，比如"${eg}"。`;
}

/** 例子跟着那一段走：问"下周"就举个"下周三"，问"下个月"就举个日子 */
function spanExample(span, now) {
  const n = now ? new Date(now) : new Date();
  if (!span) return '下周三下午三点';
  // 「周末」「元旦假期」：例子就给这一段里的某一天，别给他一个月份里的死日子
  if (period.isNamed(span.kind)) return period.example(span);
  if (span.rel) {
    // 含糊的那一段：例子给落在段里的某一天，别让他自己换算"三周后是几号"
    const mid = addDays(startOfDay(new Date(span.from)), 2);
    return `${mid.getMonth() + 1}月${mid.getDate()}号下午三点`;
  }
  if (span.kind === 'week') {
    const pre = span.label === '下下周' ? '下下周三' : span.label === '下周' ? '下周三' : '周三';
    return pre + '下午三点';
  }
  if (span.kind === 'year') return '3月5号上午十点';
  const f = new Date(span.from);
  const last = new Date(f.getFullYear(), f.getMonth() + 1, 0).getDate();
  const day = span.label === '年底' ? Math.min(20, last) : Math.min(10, last);
  return `${f.getMonth() + 1}月${day}号上午十点`;
}

/**
 * 问"哪一天"的那句话。
 * 「下周交报告」这种连日子都没定的，只问"几点"没用——得先要个具体日子。
 */
function spanAsk(span, title, clock, now) {
  const n = now ? new Date(now) : new Date();
  const label = span ? span.label : '那段时间';
  // 「三周后」这种含糊的，问的时候得把落在哪几天说清，否则他不知道该往哪天报
  const head = `${spanHead(span) || label} · ${title}`;
  if (clock) {
    const p = x => String(x).padStart(2, '0');
    return `${head}。${p(clock.hour)}:${p(clock.minute)} 我先记着——${label}里是哪一天？给我个日子就落库。`;
  }
  /*
   * 周末和假期是有形状的一两天：问"哪天"时把它摊开——
   * "周六还是周日？""哪天走？"，比干巴巴一句"哪天、几点"好答得多。
   */
  if (span && period.isNamed(span.kind)) {
    const which = span.kind === 'weekend' ? '周六还是周日？'
      : span.kind === 'holiday' ? '哪天走？' : '哪天？';
    return `${head}。${which}几点？说个具体时间就记上，比如"${spanExample(span, n)}"。`;
  }
  return `${head}。哪天、几点？说个具体日子就记上，比如"${spanExample(span, n)}"。`;
}

/**
 * 「下周三到周五」「11月30日–12月2日」「周五到周日」：起止都说了，这是一段。
 *
 * 以前这种说法会被拆成"下周三"一天，然后追着问"几点"——
 * 出差、培训、旅行本来就没有一个钟点，问了也只能逼他编一个。
 * 这里只认两端都能落到具体日子的写法；"下周""月底"这类整段不含起止，不算。
 *
 * @param {object} [p] 挂起的那条：有它的时候，"周三"要落在他说的那一周里，不是最近的周三
 * @returns {{from:Date, to:Date}|null}  两端都是当天 00:00，含首尾
 */
function rangeOf(text, now, p) {
  const t = String(text || '');
  const n = now ? new Date(now) : new Date();
  const DAY = '(?:(?:下下|下|这|本)?(?:个)?(?:周|星期|礼拜)[一二三四五六日天]'
    + '|大?后天|明天|明日|今天|今日'
    + '|(?:\\d{1,2}|[一二两三四五六七八九十]{1,3})\\s*月\\s*(?:\\d{1,2}|[一二两三四五六七八九十]{1,3})\\s*[日号]'
    // 右端常常省掉月份：「12月17号到19号」
    + '|(?:\\d{1,2}|[一二两三四五六七八九十]{1,3})\\s*[日号]' + NO_TAIL + ')';
  let m = t.match(new RegExp('(' + DAY + ')\\s*(?:到|至|~|～|—|–|-)\\s*(' + DAY + ')'));
  /*
   * 「周三和周四两天」「9号、10号」「周五周六两天」：并着说的两天也是一段。
   * 以前只认「到/至」，于是这种说法被压成第一天——日历上只标一天。
   */
  let pair = false;
  if (!m) {
    m = t.match(new RegExp('(' + DAY + ')\\s*' + DAY_JOIN + '\\s*(' + DAY + ')(?:\\s*(?:这|那)?\\s*(' + DUR_ATOM + ')\\s*个?\\s*(?:天|日))?'));
    if (!m) m = t.match(new RegExp('(' + DAY + ')\\s*(' + DAY + ')\\s*(?:这|那)?\\s*(' + DUR_ATOM + ')\\s*个?\\s*(?:天|日)'));
    pair = !!m;
  }
  if (!m) return null;

  /*
   * 挂起的是「下周」这种整段时，他答的"周三"是**那一周**的周三，
   * 不是今天之后最近的那个周三——按后者算会记到另一个星期去。
   */
  const pickOne = (s) => {
    if (p) {
      const d = dayFromAnswer(s, p, n);
      if (d && !isNaN(d.getTime())) return { due: d, span: null };
    }
    return parseWhen(s, n);
  };
  const a = pickOne(m[1]);
  const b = pickOne(m[2]);
  if (!a || !b || !a.due || !b.due) return null;
  if (a.span || b.span) return null;         // 有一端还是"整段"，交给原来那套去问
  let from = startOfDay(a.due);
  let to = startOfDay(b.due);
  /*
   * 右端只写了日号、没写月份（"12月17号到19号"）：parseWhen 会按本月算，
   * 于是那个 19 号落在起点之前。这不是跨月，只是省了月份——按左端的月份补上。
   */
  if (!/月/.test(m[2]) && /[日号]/.test(m[2]) && to.getTime() < from.getTime()) {
    const same = new Date(from.getFullYear(), from.getMonth(), to.getDate());
    to = same.getTime() >= from.getTime() ? same : new Date(from.getFullYear(), from.getMonth() + 1, to.getDate());
  }
  /*
   * 只说"周五"、没说哪一周：按起点那一周算；算出来在起点之前，就顺延一周。
   * 「下周三到周五」正是这种——左端钉住了周，右端只是周内的一个名字。
   */
  if (to.getTime() <= from.getTime()) to = addDays(to, 7);
  const days = Math.round((to.getTime() - from.getTime()) / 864e5) + 1;
  if (days < 2 || days > 31) return null;
  /*
   * 并着说：只认紧挨着的两天；隔了几天就得天数对得上（"9号和12号四天"）。
   * 「周三和周五」这种中间空着一天的，不当一段——那是两件分开的事。
   */
  if (pair) {
    const cnt = m[3] ? cn2num(m[3]) : null;
    if (cnt != null && cnt !== days) return null;
    if (days > 2 && cnt == null) return null;
  }
  return { from, to, days };
}

/* ---------------- 「这件事要持续多久」 ---------------- */

/**
 * 这句话里说了这段事要持续几天吗？
 *
 * 「明早九点开始写论文，要写三天」以前只记下明早九点那一刻——
 * 后面两天在日历上是空的，到点响的也只是"开始"这一个点。
 * 这里把时长单独认出来，交给 parseWhen 折成"从哪天到哪天"。
 *
 * 只认能落成"天数"的说法；「三天后」是日子，不是时长，必须排除。
 * @returns {number|null} 天数（≥2）；只说了一天/认不出就返回 null
 */
const DUR_N = '(\\d+|[一二两三四五六七八九十半]{1,3})';
const DUR_TAIL = '(?!\\s*(?:后|前|左右|前后|上下|内|之内|以内|以里|以后))';
function durationOf(text) {
  const t = String(text || '');
  if (!t) return null;
  // 明确的"一段"：连续三天 / 为期一周 / 一共五天
  let m = t.match(new RegExp('(?:连续|连着|为期|一共|总共|改成|改为|换成|调成|定为)\\s*' + DUR_N + '\\s*个?\\s*(天|日|周|星期|礼拜|月)' + DUR_TAIL));
  // 动作后面的时长：写三天 / 出差三天 / 练一周 / 休半个月
  if (!m) {
    m = t.match(new RegExp('(?:要|得|需要|花了?|用了?|做|写|学|练|准备|忙|待|驻|去|走|跑|出差|旅行|旅游|培训|实习|闭关|干|弄|搞|改|赶|休|请假|值班)\\s*(?:上|了)?\\s*'
      + DUR_N + '\\s*个?\\s*(天|日|周|星期|礼拜|月)' + DUR_TAIL));
  }
  // 「三天时间」「一周的功夫」
  if (!m) {
    m = t.match(new RegExp(DUR_N + '\\s*个?\\s*(天|日|周|星期|礼拜|月)\\s*(?:的)?\\s*(?:时间|功夫)'));
  }
  if (!m) {
    if (/(?:半|半个)月/.test(t) && !/半个?月?(?:之?后|以前|前)/.test(t)) return 15;
    return null;
  }
  const n = cn2num(m[1]);
  if (n == null || n <= 0) return null;
  const unit = /周|星期|礼拜/.test(m[2]) ? 7 : /月/.test(m[2]) ? 30 : 1;
  const days = Math.round(n * unit);
  // 一天不算"一段"；一年以上多半是把别的话认成了时长
  return (days >= 2 && days <= 366) ? days : null;
}

// 「哪一天」的完整写法：周几 / 明天 / 12月3号 / 3号（后面不跟"楼/线/门"那些）
const DAY_EXPR = '(?:(?:下下|下|这|本)?(?:个)?(?:周|星期|礼拜)[一二三四五六日天]'
  + '|大?后天|明天|明日|今天|今日|周末|月底|月初'
  + '|(?:\\d{1,2}|[一二两三四五六七八九十]{1,3})\\s*月\\s*(?:\\d{1,2}|[一二两三四五六七八九十]{1,3})\\s*[日号]'
  // 纯数字的日子：12/19、12-19、12.19 —— 手打日历最常用的一种写法
  + '|' + NUM_DAY
  + '|(?:\\d{1,2}|[一二两三四五六七八九十]{1,3})\\s*[日号]' + NO_TAIL + ')';
// 两个日子并着说时的连接词：「周三和周四」「9号、10号」「周五还有周六」
const DAY_JOIN = '(?:和|与|跟|、|及|,|，|还有|以及)';
// 不带捕获组的数量词，方便嵌进别的正则而不打乱捕获组序号
const DUR_ATOM = '(?:\\d+|[一二两三四五六七八九十半]{1,3})';

/**
 * 「周三和周四两天」「9号、10号」「周五周六两天」「明后天」「周末两天」——
 * 两个日子并着说，说的就是连着的一段。
 *
 * 以前只认「到/至」那种写法，于是「周三和周四两天」被压成周三一天。
 * 只认**紧挨着的两天**：中间隔了一天以上（"周三和周五"）不当一段，
 * 除非他自己给了对得上的天数（"9号和12号四天"）。
 * 带「截止/之前」的是死线，跟一段事的终点不是一回事。
 *
 * @returns {{from:Date, to:Date, days:number}|null} 两端都是当天 00:00，含首尾
 */
function pairWindow(text, now) {
  const t = String(text || '');
  if (!t) return null;
  if (/截止|deadline|最后期限|之前|以前/i.test(t)) return null;
  const n = now ? new Date(now) : new Date();
  const mk = (a, b, rawB) => {
    if (!a || !b) return null;
    let d1 = startOfDay(a);
    let d2 = startOfDay(b);
    /*
     * 右端省了周次或月份：「下周三和周四」里的周四说的是那一周，
     * 「30号和1号」里的 1 号说的是下个月——都落在起点之前。
     */
    if (d2.getTime() <= d1.getTime()) {
      const bare = rawB && /^\s*(?:\d{1,2}|[一二两三四五六七八九十]{1,3})\s*[日号]/.test(rawB);
      if (bare) {
        const nx = new Date(d1.getFullYear(), d1.getMonth() + 1, d2.getDate());
        d2 = nx.getTime() > d1.getTime() ? nx : addDays(d2, 7);
      } else {
        d2 = addDays(d2, 7);
      }
    }
    const gap = Math.round((d2 - d1) / 864e5);
    if (gap < 1 || gap > 31) return null;
    return { from: d1, to: d2, days: gap + 1 };
  };

  /*
   * 「今明两天」「明后天两天」：两天是缩在一个词里说的。
   * parseWhen 只会挑到其中一个（"明天和后天"以前记成后天），所以这里单独认。
   */
  const rel = t.match(/(今|明|后)(今|明|后)天?\s*(?:这|那)?\s*(?:两|2)\s*天/);
  if (rel) {
    const off = { 今: 0, 明: 1, 后: 2 };
    const o1 = off[rel[1]];
    const o2 = off[rel[2]];
    if (o2 === o1 + 1) {
      const d0 = startOfDay(n);
      return mk(addDays(d0, o1), addDays(d0, o2));
    }
  }

  // 「周末两天」「这周末两天」：周六加周日
  if (/周末\s*(?:这|那)?\s*(?:两|2)\s*天/.test(t)) {
    const sat = addDays(startOfDay(n), (6 - n.getDay() + 7) % 7);
    return mk(sat, addDays(sat, 1));
  }

  // 「周三四两天」：两个周几缩着写，必须带"两天"才敢认
  const zip = t.match(/(?:周|星期|礼拜)([一二三四五六日天])([一二三四五六日天])\s*(?:这|那)?\s*(?:两|2)\s*天/);
  if (zip) {
    const a = parseWhenBase('周' + zip[1], n);
    const b = parseWhenBase('周' + zip[2], n);
    if (a && b && a.due && b.due) return mk(a.due, b.due, '周' + zip[2]);
  }

  const cnt = '\\s*(?:这|那)?\\s*(' + DUR_ATOM + ')\\s*个?\\s*(?:天|日)';
  const tries = [
    // 周三和周四[两天] / 9号、10号
    new RegExp('(' + DAY_EXPR + ')\\s*' + DAY_JOIN + '\\s*(' + DAY_EXPR + ')(?:' + cnt + ')?'),
    // 周三周四两天：没有连接词，必须带"N天"才敢认
    new RegExp('(' + DAY_EXPR + ')\\s*(' + DAY_EXPR + ')' + cnt)
  ];
  for (const re of tries) {
    const m = t.match(re);
    if (!m) continue;
    const a = parseWhenBase(m[1], n);
    const b = parseWhenBase(m[2], n);
    if (!a || !b || !a.due || !b.due || a.span || b.span) continue;
    const win = mk(a.due, b.due, m[2]);
    if (!win) continue;
    const days = m[3] ? cn2num(m[3]) : null;
    if (days != null && days !== win.days) continue; // 天数对不上：这不是一段
    if (win.days > 2 && days == null) continue;      // 隔了几天又没说几天：不敢连成一段
    return win;
  }
  return null;
}

/**
 * 这句话里的"并着的两天"，终点是不是已给的这个起点。
 * @returns {Date|null} 结束那天（00:00）
 */
function pairEndOf(text, due, now) {
  const pw = pairWindow(text, now);
  if (!pw || !due) return null;
  return startOfDay(due).getTime() === pw.from.getTime() ? pw.to : null;
}

/**
 * 这句话说了这段事在哪儿结束吗？
 * 「下周三到周五」「25号到30号」「30号结束」——右端也得能落到一个日子。
 * 带「截止/之前/以前」的是死线，不是一段事的终点，不在这儿认。
 * @returns {Date|null} 结束那天（00:00）
 */
function endDayOf(text, now, after) {
  const t = String(text || '');
  if (!t) return null;
  if (/截止|deadline|最后期限|之前|以前/i.test(t)) return null;
  const n = now ? new Date(now) : new Date();
  let m = t.match(new RegExp('(?:一直)?(?:到|至|直到|持续到|做到|弄到|待到|干到|忙到|驻到|开到)\\s*(' + DAY_EXPR + ')'));
  if (!m) m = t.match(new RegExp('(' + DAY_EXPR + ')\\s*(?:结束|收尾|为止)'));
  if (!m) return null;
  const w = parseWhenBase(m[1], n);
  if (!w || !w.due || w.span) return null;
  let d = startOfDay(w.due);
  /*
   * 「下周三到周五」：右端只是个周几，说的是**同一周**的那天。
   * 按最近的那个周五算会落在起点之前——顺延一周才是他要的。
   */
  const bare = /^(?:个)?(?:周|星期|礼拜)[一二三四五六日天]$/.test(String(m[1]).trim());
  if (after && bare && d.getTime() < startOfDay(after).getTime()) d = addDays(d, 7);
  return d;
}

/**
 * 从"开始那一刻"和这句话里的结束信息，算出这段事的最后一天。
 * 明确的终点优先；没终点就看时长（"要写三天"）。
 * @returns {Date|null} 最后一天的 23:59:59
 */
function spanEnd(text, due, now) {
  if (!text || !due) return null;
  const d0 = startOfDay(due);
  const exp = endDayOf(text, now, d0) || pairEndOf(text, d0, now);
  if (exp && exp.getTime() > d0.getTime()) return endOfDay(exp);
  const days = durationOf(text);
  if (days && days > 1) {
    const end = endOfDay(addDays(d0, days - 1));
    if (end.getTime() - d0.getTime() <= 366 * 864e5) return end;
  }
  return null;
}

/** 他说出了具体哪一天（"周六""3号""1月2号"），不只是"周末""假期"那一段 */
const DAY_NAMED = /(?:周|星期|礼拜)[一二三四五六日天]|(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*[日号]|(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*月/;
function dayNamed(t) {
  return DAY_NAMED.test(String(t || ''));
}

/**
 * 这句话是不是"只说了哪天、没说几点"的那种日程？
 * 是的话不要自己编一个 9:00 落库——把标题和日子挂起来，先问一句几点。
 * 「下周」「下个月」这类连哪一天都还没有，问的就变成"哪天、几点"。
 * @returns {object|null} 可交给 store.setPending 的草稿
 */
// 只认贴在钟点上的约数，不把「多交一份报告」本身当成时间。
function approxClockOf(text) {
  const t = String(text || '');
  const m = t.match(agenda.CLOCK);
  if (!m) return '';
  if (/(?:多|左右|前后|上下)$/.test(m[0])) return m[0];
  const next = t.slice(m.index + m[0].length).match(/^\s*(左右|前后|上下)/);
  if (next) return m[0] + next[1];
  return /(?:大概其?|大约|约莫|差不多|(?<![预相邀签])约)\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*$/.test(t.slice(0, m.index))
    ? '大约' + m[0] : '';
}

function approxQuestion(p) {
  const when = (p.day || '') + (p.part || '') + p.approxClock;
  const missing = p.need === 'day' || !p.dueAt ? '能定到哪天、几点几分？' : '能定到几点几分？';
  return `${when} · ${p.title}。${missing}还没定的话也可以告诉我，不按猜的时间提醒。`;
}

/** 只暂存约略说法；已经明确的日期与时段留给下一轮，不生成定点。 */
function reaskApprox(p, text, now, day) {
  const approxClock = approxClockOf(text);
  if (!approxClock) return null;
  const q = { ...p, approxClock, clock: null, part: partOf(text) || p.part || '', quiet: false };
  // 原来是静默占位：后续精确补答时仍要把原占位转正。
  if (p.quiet) q.settle = true;
  if (day) {
    q.need = 'clock';
    q.dueAt = startOfDay(day).toISOString();
    q.day = fmtDayWord(day, now);
    q.pinnedDay = true;
    if (p.need === 'day' && p.span?.kind !== 'range') q.span = null;
  }
  q.question = approxQuestion(q);
  return { reask: q, line: q.question };
}

function clockAsk(text, now) {
  for (const task of timedTasks(text, now)) {
    const ask = taskClockAsk(task, now);
    if (ask) return ask;
  }
  return null;
}

function taskClockAsk(task, now) {
  const n = now ? new Date(now) : new Date();
  const { probe: t, title, spanText } = task;
  const when = taskWhen(task, n);
  if (!title || !when || !when.due) return null;
  const approxClock = approxClockOf(t);
  const namedNoDay = !!(when.span && period.isNamed(when.span.kind)
    && !dayNamed(t) && !wholeSpanSaid(when.span, t));
  if (!when.coarse && !namedNoDay && !approxClock) return null;

  const src = (spanText || t).slice(0, 160);
  const dueAt = when.due.toISOString();
  const part = when.part || '';
  const span = when.span;
  if (span && (namedNoDay || !period.isNamed(span.kind))) {
    const clock = approxClock ? null : when.clock || null;
    const q = {
      need: 'day', title, dueAt, day: spanHead(span), part, clock, src,
      span: {
        kind: span.kind, label: span.label,
        from: new Date(span.from).toISOString(), to: new Date(span.to).toISOString(),
        ...(period.isNamed(span.kind) ? {} : { rel: !!span.rel })
      },
      ...(approxClock ? { approxClock } : {})
    };
    q.question = approxClock ? approxQuestion(q) : spanAsk(span, title, clock, n);
    return q;
  }

  // 有明确首尾的跨天事项可按整段记。若说了约略钟点，保留跨度并问准确分钟。
  const day = fmtDayWord(when.due, n);
  if (when.until) {
    const from = startOfDay(when.due);
    const to = startOfDay(when.until);
    const q = {
      need: approxClock ? 'clock' : 'day', title, dueAt,
      day: spanWord(from, to, ''), part, clock: approxClock ? null : when.clock || null,
      span: { kind: 'range', label: '', from: from.toISOString(), to: to.toISOString() },
      spanDays: when.spanDays, whole: !approxClock, src,
      ...(approxClock ? { approxClock } : {})
    };
    q.question = approxClock ? approxQuestion(q) : '';
    return q;
  }

  const q = { need: 'clock', title, dueAt, day, part, src, ...(approxClock ? { approxClock } : {}) };
  q.question = approxClock ? approxQuestion(q) : askLine(when, title, n);
  return q;
}

/**
 * 一句话里两件事：一件有钟点、落了库，另一件只说得出哪天——把差的那件找出来问。
 *
 * 少了这一步，没钟点的那件会被静默丢掉：
 * 「明天下午小测，晚上八点打电话」只记了打电话，回复里连"小测"都没提，
 * 他会以为又没识别出来。宁可多问一句，也别让事情悄悄消失。
 * 只问一件（pending 只有一格），先到先问。
 */
function leftAsk(text, rems, now) {
  const tasks = timedTasks(text, now);
  if (tasks.length < 2) return null;
  const taken = (rems || []).map(r => String((r && r.title) || ''));
  for (const task of tasks) {
    if (taken.some(x => x && agenda.similarity(x, task.title) >= 0.62)) continue;
    const a = taskClockAsk(task, now);
    if (a && !a.whole && a.question) return a;
  }
  return null;
}

/**
 * 他给的"窗口"（下周 / 下个月 / 年底 / 明年），不是这件事本身的长度。
 *
 * 这是他报的**落点范围**：「下周还有一项pre」是"这七天里有一天要pre"，
 * 不是"要 pre 七天"。所以窗口一律不能当整段铺开，除非他明说"整周都在"。
 */
const WINDOW_KIND = { week: true, month: true, year: true };

/**
 * 这一句是不是把"整段"都包了。
 *
 * 周末/假期本来是一段（周六到周日、一号到三号），可他一说"周六上午九点"，
 * 事就落在周六那半天；再按整段记，日历上就多占一天，回复也说成"共 2 天"。
 * 只有他明说"两天""都在""整个"才留整段。
 *
 * 窗口（下周/下个月）连"整段"都要他明说，且只留到窗口末尾：
 * 以前这里 `!isNamed → true`，把"下周"也当成了事的长度——
 * 他答"周四晚上七点"，日历上就凭空铺了 12/3–12/9 整整七天。
 */
function wholeSpanSaid(span, t) {
  if (!span || !span.to) return false;
  const said = /两天|两天都|都在|整个|全程|这几天|每天都|一直|整周|整月|整年/.test(String(t || ''));
  if (WINDOW_KIND[span.kind]) return said;
  if (!period.isNamed(span.kind)) return true;
  return said;
}

/** 把"标题 + 某天某点（+ 到哪天结束）"拼成一条可以直接落库的日程 */
function mkReminder(title, due, until, extra) {
  const r = {
    title: String(title || '').slice(0, 20),
    detail: '',
    dueAt: due.toISOString(),
    repeat: 'none',
    deliverableHint: ''
  };
  /*
   * 跨天的事把终点一起记下：日历要标满这几天，提醒也得知道"它还没结束"。
   * 同一天的不写 untilAt——那只是"这天的某个点"，不是一段。
   */
  if (until) {
    const a = startOfDay(due);
    const b = startOfDay(until);
    if (!isNaN(b.getTime()) && b.getTime() > a.getTime()) r.untilAt = until.toISOString();
  }
  // 期限这类额外属性（全天 / 期限原话 / 到点就提）由调用方给，别写死在模板里
  if (extra && typeof extra === 'object') Object.assign(r, extra);
  r.payload = pickTemplate(r);
  /*
   * 'local' 而不是 'ready'：这份是本地按类拆的，能用，但模型要是在线，
   * 还能按他这个人再细化一层。标成 ready 就再也没人改它了——
   * 之前「考排球垫球」配番茄钟，就是这么被钉死的。
   */
  r.payloadStatus = 'local';
  return r;
}

/**
 * 补钟点时，原来那一段的尾巴怎么处理。
 * 只是补了个点、日子没动：尾巴留着（"周三和周四两天"→ 周三九点起，还是到周四）；
 * 日子整体挪了几天：尾巴跟着挪同样多天。
 * @param {object} span 挂起里那一段（{from,to}）
 * @returns {Date|null} 新的最后一天（23:59:59）
 */
function tailFor(span, oldDue, newDue) {
  if (!span || !span.to) return null;
  const to = new Date(span.to);
  if (isNaN(to.getTime())) return null;
  const a = startOfDay(oldDue);
  const b = startOfDay(newDue);
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return null;
  /*
   * 窗口（下周/下个月/年底）：结尾就是这一段自己的最后一天。
   * 落点已经挪出这一段了，就不该再往上铺尾巴。
   */
  if (WINDOW_KIND[span.kind]) {
    return b.getTime() > to.getTime() ? null : endOfDay(to);
  }
  const delta = Math.round((b - a) / 864e5);
  return endOfDay(delta ? addDays(to, delta) : to);
}

/** 一段事一共几天（含头含尾）；不是一段就返回 1 */
function spanDaysOf(rem) {
  if (!rem || !rem.dueAt || !rem.untilAt) return 1;
  const a = startOfDay(new Date(rem.dueAt));
  const b = startOfDay(new Date(rem.untilAt));
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return 1;
  const n = Math.round((b - a) / 864e5) + 1;
  return n > 1 ? n : 1;
}

/**
 * 一段事怎么念：「11/25 09:00 开始，一直到 11/27，共 3 天」
 * @param {boolean} clock 这句话里有没有给钟点
 */
function spanPhrase(rem, now, clock) {
  const a = new Date(rem.dueAt);
  const b = new Date(rem.untilAt);
  const md = d => (d.getMonth() + 1) + '/' + d.getDate();
  const days = spanDaysOf(rem);
  const head = md(a) + '–' + md(b);
  return {
    days,
    head,
    start: clock ? fmtDue(a, now) + ' 开始' : head,
    line: clock
      ? `${fmtDue(a, now)} 开始，到 ${md(b)}，共 ${days} 天`
      : `${head}，共 ${days} 天`
  };
}

/** 把一段事落成会响的那条：起点 + 终点一起记着 */
function spanReminder(p, now) {
  const title = String((p && p.title) || '').slice(0, 20);
  if (!title) return null;
  const from = p.span && p.span.from ? new Date(p.span.from) : new Date(p.dueAt);
  const to = p.span && p.span.to ? new Date(p.span.to) : (p.until ? new Date(p.until) : null);
  if (!to || isNaN(to.getTime())) return null;
  const due = new Date(p.dueAt || from);
  if (isNaN(due.getTime())) return null;
  // 只知道"哪一天"开始：从早上九点起，别在半夜响
  if (!p.clock && due.getHours() === 0 && due.getMinutes() === 0) due.setHours(9, 0, 0, 0);
  const r = mkReminder(title, due, endOfDay(to));
  r.clocked = !!p.clock;
  return r;
}

/* ------------------------------------------------------------------ */
/* 「时间还没定」：先按整天/整段记着，不响铃                             */
/* ------------------------------------------------------------------ */

/**
 * 这句是不是在说"我还没有具体时间"？
 * 只认短句（挂起时他答的就是一两个词），而且句子里不能已经带着钟点——
 * "下午三点，不过我不确定能不能到"仍然是三点，不该被当成没定。
 */
function looksVague(text) {
  const s = String(text || '').replace(/[。.!！?？，,、；;：:\s]/g, '');
  if (!s || s.length > 30) return false;
  if (clockOf(s)) return false;
  if (/^(没有?|没|不知道|不确定|还没定|没定|还没想好|再想想)$/.test(s)) return true;
  if (!VAGUE_ANSWER.test(s)) return false;
  /*
   * 光有"没定"两个字还不够：得看这句是不是主要在说这件事。
   * 把"还没定/看情况/都可以"这类话拿掉，剩下的若还很长，
   * 说明他是在解释一堆别的（"等导师确认之后再说"），别硬当成一句回答。
   * 日子那一段也先摘掉：「12月17号，几点还没定」剩下的是"几点"，该算回答；
   * 「17号交报告，导师那边还得确认」剩下的是一堆解释，就不算。
   */
  const rest = s
    .replace(new RegExp(VAGUE_ANSWER.source, 'g'), '')
    .replace(DATE_BIT, '')
    .replace(/[我你他她它咱的了吧啊呢呀哦嘛先就那这个也都还再要会能可以一下看看时间具体点有没有但不过可是只是]/g, '');
  return rest.length <= 6;
}

/** "本周三"这种给人看的说法；整段用 11/30–12/6 */
function spanWord(from, to, label) {
  const f = new Date(from);
  const t = new Date(to);
  const same = startOfDay(f).getTime() === startOfDay(t).getTime();
  const md = d => (d.getMonth() + 1) + '/' + d.getDate();
  if (same) return md(f);
  return label ? `${label}（${md(f)}–${md(t)}）` : `${md(f)}–${md(t)}`;
}

/**
 * 把"还没有具体时间"落成一条预测性日程：
 * 日子知道的，就占那一整天；只知道"下周/下个月"的，就占他说的整段。
 * 这条只进日历、不响铃；他哪天说了具体几点，再把这条换成带提醒的那一条。
 *
 * @returns {{reminder:object, follow:object, line:string}|null}
 */
function vagueOf(p, now) {
  const n = now ? new Date(now) : new Date();
  const title = String((p && p.title) || '').slice(0, 20);
  if (!title || !p.dueAt) return null;

  let from;
  let to;
  if (p.span && p.span.from && p.span.to) {
    from = startOfDay(new Date(p.span.from));
    to = endOfDay(new Date(p.span.to));
  } else {
    const d = new Date(p.dueAt);
    if (isNaN(d.getTime())) return null;
    from = startOfDay(d);
    to = endOfDay(d);
  }
  if (isNaN(from.getTime()) || isNaN(to.getTime()) || to < from) return null;

  const whole = startOfDay(from).getTime() === startOfDay(to).getTime();
  /*
   * 他是分两截答的：日子给了（"12月17号"）、钟点明说还没定。
   * 这不是"整段都还没定"——那一天已经钉住了，只是点还空着。
   */
  const pinned = !!p.pinnedDay && whole;
  const rem = Object.assign(mkReminder(title, from), {
    untilAt: to.toISOString(),
    vague: true,
    // 预测性日程没有交付物、也不问提前量：它现在只是一格占位
    payload: null,
    payloadStatus: 'idle',
    leadMinutes: null,
    leadAsked: true
  });

  const where = whole
    ? `${fmtDayWord(from, n)} ${pinned && p.part ? p.part + '（几点还没定）' : '全天'}`
    : spanWord(from, to, p.span && p.span.label);
  /*
   * 起止都说了的那一段（"下周三到周五出差"）：日历上占住这几天就够，
   * 别再问"几点"——出差、培训本来就没有一个钟点。
   */
  const line = pinned
    ? `日子记下了：${where} · ${title}。这条先只占在日历上，不响铃——想好几点跟我说一句，我再把它换成会响的那条。`
    : (p.span && p.span.kind === 'range')
      ? `行，那就先按整段记着：${where} · ${title}。这几天都算在内，先不单独响铃——要哪一天先提你，跟我说一句就成。`
      : `行，那就先按${whole ? '整天' : '整段'}记着：${where} · ${title}。`
        + `先只占在日历上，不响铃——想好${whole ? '具体几点' : '具体哪天、几点'}再跟我说一句，我把它挪到那个点上，那之后才提醒你。`;

  // 留着这一条，等他后面补一句"下周三下午三点"时接着算；不催、不再问
  const follow = {
    need: (p.span ? 'day' : 'clock'),
    title,
    dueAt: from.toISOString(),
    day: whole ? fmtDayWord(from, n) : spanHead(p.span),
    part: p.part || '',
    src: p.src || '',
    quiet: true,
    question: ''
  };
  if (p.span) follow.span = p.span;
  if (p.pinnedDay) follow.pinnedDay = true;
  return { reminder: rem, follow, line };
}

/**
 * 这一条是"回答占位那条"补出来的：给它盖个戳，
 * 落库时才能认出"占位该收走了"——哪怕他改口换了一天（"下下周一下午三点"）。
 * 戳不写成可枚举字段，免得进 state.json。
 */
function asSettle(p, rem) {
  if (rem && p && (p.quiet || p.settle)) {
    try {
      Object.defineProperty(rem, 'settlePlaceholder', { value: true, enumerable: false, configurable: true });
    } catch (_) { }
  }
  return rem;
}

/**
 * 他这一句把"哪天"说出来了（"12月17号，钟点还没定"）：
 * 占位就该落在那一天，而不是继续铺满原来那一整段。
 *
 * 只做"收窄"，不做"判断"——这句到底算不算在回答，由调用方先定过。
 * 说岔了的（"3号或者4号"）宁可不动：那还是两可，接着铺着原来的段更诚实。
 * @returns {object} 收窄后的挂起（没给出日子就原样返回）
 */
function narrowToAnswer(p, t, n) {
  const s = String(t || '');
  // "3号或者4号"、"周三还是周四"——他自己都还在两可之间，别替他挑一个
  const bits = s.match(DATE_BIT) || [];
  if (bits.length > 1 && /或者|或是|还是|也可能|要不/.test(s)) return p;

  const range = rangeOf(s, n, p) || pairWindow(s, n);
  if (range) {
    const from = range.from;
    const to = range.to;
    return Object.assign({}, p, {
      dueAt: from.toISOString(),
      day: spanWord(from, to, ''),
      span: {
        kind: 'range', label: '',
        from: from.toISOString(), to: to.toISOString()
      },
      part: '',
      pinnedDay: true
    });
  }

  const day = dayFromAnswer(s, p, n);
  if (!day) return p;
  // 「17号下午，几点还说不准」：半天的说法留着，钟点仍算没定
  const parts = s.match(new RegExp(PART_WORD.source, 'g')) || [];
  const part = parts.length === 1 ? partOf(s) : (parts.length ? '' : (p.part || ''));
  return Object.assign({}, p, {
    dueAt: startOfDay(day).toISOString(),
    day: fmtDayWord(day, n),
    span: null,
    part,
    pinnedDay: true
  });
}

/**
 * 这一句明显不是在回答"你要动哪一条"。
 *
 * 判据只有两条，都往"稳"的方向收：说了时间（在交代另一件事）、
 * 或者张口就是"我……"（在说自己：喜好、状态、打算）。
 * 拿不准的一律不当成走题——那种情况交给"只再问一次"兜着。
 */
function offWhich(t) {
  const s = String(t || '').trim();
  if (agenda.TIME.test(s)) return true;
  if (/^(?:我|俺|咱)/.test(s) && s.length >= 4) return true;
  return false;
}

/**
 * 用户回了一句，能不能把挂起的那条补完？
 * @returns {{reminder:object, line:string}|{cancel:true, line:string}|null}
 *
 * 两种挂起：知道他哪天要做什么、只缺点（need:clock）；
 * 或者知道了时间、还缺"做什么"（need:task）。
 */
/**
 * 他答的是个期限（"下周一之前""月底前"），上一句问的是"几点"或者"哪天"。
 *
 * 期限不是"没答"，是答得比钟点更接近他真正在意的：哪天之前办完。
 * 按截止那天整天地落库、晚上八点提一次——别再追一句"到底几点"。
 * 这一问要是本来就在改某条（moveId），就地改，别另添一条。
 */
function deadlineAnswer(p, dl, n, state) {
  const title = String(p.title || '').slice(0, 20);
  const fields = ddl.fields(dl);
  if (p.moveId) {
    return {
      act: {
        op: 'move', id: p.moveId, concrete: false,
        patch: Object.assign({
          dueAt: dl.at.toISOString(), firedAt: null, done: false,
          vague: false, payloadStatus: 'idle'
        }, fields)
      },
      line: '改好了：' + title + ' → ' + dl.label + ' 全天，截止那天晚上八点提你一次。'
    };
  }
  if (!title) return null;
  const rem = mkReminder(title, dl.at, null, fields);
  const tone = kindKit.toneOf([rem], state ? { clues: state.clues, hints: state.catHints } : undefined);
  const head = tone ? lineHead(tone, dl.label + ' 全天', title.slice(0, 20) || '这件事') : '';
  return { reminder: asSettle(p, rem), line: ddl.line(dl, title, n, head) };
}

function resolvePending(pending, text, now, state) {
  let p = pending || {};
  let t = String(text || '').trim();
  if (!t) return null;
  const n = now ? new Date(now) : new Date();
  // 隔了太久就别认了：隔一天再回"九点"，不该凭空冒出一条日程
  if (p.askedAt && n.getTime() - new Date(p.askedAt).getTime() > 6 * 3600 * 1000) return null;

  /*
   * 退一步问过"这件事要记进日历吗？"：他答"记/要/好"就照记，
   * "不/算了/别记"就作废；说别的就撤掉这一问、后面的话照常接。
   * 这一问是"近失兜底"用的——本地闸门没认出是日程、模型也没给准话时，
   * 宁可多问一句，也不能嘴上说"记上了"而日历里空着。
   */
  if (p.need === 'confirm') {
    const s = t.replace(/[，,。！!？?、；;：:\s]/g, '');
    if (/^(?:不|别|不用|不要|不记|先不|算了|不了|不用记|别记|不记了|拉倒)/.test(s)) {
      return { dropPending: true, line: '行，那就不记了。' };
    }
    const due = p.dueAt ? new Date(p.dueAt) : null;
    /*
     * "要"就是一整句话，不是句首一个字。
     * 「对了，明天还要开会」以前也命中「对」——一句新话被读成"好，记上吧"，
     * 挂起的那条凭空落库。所以先把语气词和"记着/记一下"这类客套摘掉，
     * 剩下的必须**整个**是一个应答词，且这句本身够短。
     */
    const bare = s.replace(/(?:帮我|麻烦|那就|就|先|记上|记一下|记着|记下来|吧|啊|呀|哦|呗|嘛|了|的)/g, '');
    if (p.title && due && !isNaN(due.getTime())
      && s.length <= 12 && /^(?:记|要|好|行|对|嗯|是|可以|当然|ok|OK)$/.test(bare)) {
      return { reminder: mkReminder(p.title, due) };
    }
    return { dropPending: true };
  }

  /*
   * 「不用管几点，先记着行不行？」不是在反悔，是在问。
   * 以前只要开头是"不用/取消"，一句问话就被当成"这条先不记了"，
   * 挂起被撤掉，他真正想说的也跟着没了。
   */
  if (CANCEL.test(t) && t.length <= 14 && !require('./correct').isAsking(t)) {
    return { cancel: true, line: '行，这条先不记了。想起来再跟我说一遍。' };
  }

  /*
   * 他在纠正刚才那一问：「不是明天，是后天」「不是交报告，是交论文」。
   * 不能把"不是明天"里的明天当成新答案——那正是他刚否掉的；
   * 也不能把"后天"当成另一件事再记一条。先把挂起的那条改对，再接着往下补。
   */
  let fixedDay = false;
  let fixedSpan = false;
  if (require('./correct').isCorrection(t)) {
    const f = require('./correct').splitFix(t);
    const seq = String(f.neu || '').trim();
    if (seq) {
      const own = taskTitleOf(seq);
      const sameThing = !(own && p.title && agenda.similarity(own, p.title) < 0.55);
      /*
       * 「不对啊，我说的是今晚 0 点开始玩游戏，不是高程考 0 点」：
       * 转折句（pivot = err / swap / notx）以前一路放行，拆出来的 neu 被整段
       * 当成新答案——"今晚 0 点"就按到了挂起那条（高程期末考）头上，标题还换成
       * 残句"我说的是开始玩游戏"。他是在说我把他两件事搞混了，不是在给高程定 0 点。
       *
       * 这种不认：挂起让开（这一问已经没意义），这句按新的一件事重新理解，
       * 会自己走成"玩游戏"那条。
       * 只放行两种真·改口：new 里没有时间（"不是交报告，是交论文"——纯改名），
       * 或者 new 说的还是同一件事（"不是明天，是后天"——taskTitleOf 给空）。
       */
      if (own && own.length >= 2 && p.title && agenda.similarity(own, p.title) < 0.55 && parseWhen(seq, n)) {
        /*
         * 这一轮到此为止：既不能把时间按到挂起那条上，也不能让这句继续往下
         * 被拆成两条日程（实测会落出「我说的是开始玩游戏」「不是高程考」这种脏条目）。
         * 说清楚"是两件事"，挂起作废，那条一个字节都不动。
         */
        return {
          dropPending: true,
          line: '懂了，是两件事——「' + p.title + '」我没动。你说的那件事要单独记，说一声就行。'
        };
      }
      if (f.pivot || sameThing) {
        t = seq;
        const nw = parseWhen(seq, n);
        if (nw && nw.due) {
          if (nw.span) {
            p = Object.assign({}, p, {
              dueAt: nw.due.toISOString(),
              day: nw.span.label,
              span: {
                kind: nw.span.kind, label: nw.span.label,
                from: nw.span.from.toISOString(), to: nw.span.to.toISOString()
              }
            });
            fixedSpan = true;
          } else if (/今|明|后|周|星期|礼拜|号|月|天|年底|明年|周末/.test(seq)) {
            p = Object.assign({}, p, { dueAt: nw.due.toISOString(), day: fmtDayWord(nw.due, n) });
            const pp = partOf(seq);
            if (pp) p.part = pp;
            fixedDay = true;
          }
        }
        // 事项也换了（"不是交报告，是交论文"）：把标题改过来，别记成两件事
        if (own && own.length >= 2 && p.title && agenda.similarity(own, p.title) < 0.9) {
          p = Object.assign({}, p, { title: own.slice(0, 20) });
        }
      }
    }
  }

  /*
   * 他把"哪一段"改了（"不是下周，是下个月"）：这一段本身就还没到日子，
   * 接着问"哪天、几点"，别把"下个月"当成一个具体日子去解析。
   */
  if (fixedSpan) {
    const q = Object.assign({}, p, { need: 'day', day: p.span.label });
    q.question = '好，改成' + p.span.label + '了。' + (p.title || '这件事') + ' 哪天、几点？比如"' + spanExample(p.span, n) + '"。';
    return { reask: q, line: q.question };
  }

  /*
   * 静默跟随（他答过"还没定"，我没再问、只是记着）碰上有好几格都空着：
   * 他这句"下午三点"未必是给挂起的那一条。别猜，让下面那层摊开问他。
   * 显式问过"几点"的不受影响——那种情况下他答的就是刚问的那一条。
   */
  if (p.quiet && state && !looksVague(t) && !fixedDay) {
    const vague = (state.reminders || []).filter(r => r && r.vague && !r.done);
    if (vague.length > 1 && !taskTitleOf(t)) return { dropPending: true };
  }

  /*
   * 上一句我问过"你要动哪一条"：他点名了哪条就动哪条，没点名就再问一句，
   * 但别把这张清单丢了——丢了的话他下一句"第一条"就成了自言自语。
   */
  if (p.need === 'which') {
    let pick = require('./correct').pickWhich(p, t);
    /*
     * 清单上没列全（本子里有条目多、只挂了最近五条），可他一开口就点了名：
     * 拿这个名字去本子里再找一遍。以前只认清单里的那五条，
     * 他说"去机场接女友"——明明就是本子里那条 12/12 的事——却回一句
     * "哪一条？"，再问一次就把清单丢了，接着又记出一条新的。
     */
    if (!pick) {
      const live = ((state && state.reminders) || []).filter(r => r && r.id && r.title && !r.done);
      const key = require('./agenda').norm(String(t).replace(/[，,。、；;！!？?~～\s]+$/, '')
        .replace(/(?:这|那)(?:条|个|件|项)?\s*$/, '').replace(/[吧呢啊呀嘛哦]+$/, '').trim());
      if (key.length >= 2) {
        let best = null;
        let bs = 0;
        for (const r of live) {
          const title = require('./agenda').norm(r.title);
          let s = require('./agenda').similarity(key, title);
          if (title.includes(key) || key.includes(title)) s = Math.max(s, 0.85);
          if (s > bs) { bs = s; best = r; }
        }
        if (best && bs >= 0.55) {
          pick = {
            id: best.id, title: best.title, dueAt: best.dueAt || null,
            vague: !!best.vague, when: fmtDue(new Date(best.dueAt), n)
          };
        }
      }
    }
    if (!pick) {
      /*
       * 他没点名，而是把这张清单丢开了：
       *   "算了"            → 作废，别追着问
       *   "我这周还有安排吗" → 他在问别的，清单让路，别拿"哪一条"堵回去
       */
      if (/^(?:算了|不用了|不弄了|先不|不点了|没事|不用)/.test(String(t).trim())) {
        return { dropPending: true, line: '好，那就不动它们。' };
      }
      if (require('./ask').isQuestion(t)) return { dropPending: true, keep: true };
      /*
       * 他根本没在回答这一问：
       *   "我不喜欢咖啡"     → 换了话题，在说自己；
       *   "明天下午三点开会" → 在交代另一件事。
       * 这时候再问一遍"哪一条"，他屏幕上就永远是同一行字——一句也进不去。
       * 所以让路：清单作废，交给下面正常当一句话处理。
       *
       * 而且只问一次。没听懂会再问，但同一句话不能问第二遍：
       * 他第一遍没点名、第二遍还没点名，那就不是在点清单，再问是堵他。
       */
      const asked = Number(p.asks) || 0;
      if (asked >= 1 || offWhich(t)) return { dropPending: true };
      const q = Object.assign({}, p, { asks: asked + 1 });
      q.question = '哪一条？说序号（第一条/第二条）或者事项名都行。';
      return { reask: q, line: q.question };
    }
    if (p.op === 'forget') {
      return { act: { op: 'forget', id: pick.id }, line: '划掉了「' + pick.title + '」。' };
    }
    /*
     * 他刚说的是一句时间（"下午三点"），问他点名哪一格占位。
     * 每格的日子不一样，所以不能共用一个 moveTo——按他点名的那一格重算一次。
     */
    if (p.clockText) {
      const mv = require('./correct').dueFrom(p.clockText, {
        title: pick.title, dueAt: pick.dueAt, vague: true
      }, n);
      if (mv) {
        const patch = { dueAt: mv.due.toISOString(), firedAt: null, done: false };
        if (!mv.concrete) patch.untilAt = endOfDay(mv.due).toISOString();
        const hh = String(mv.due.getHours()).padStart(2, '0');
        const mi = String(mv.due.getMinutes()).padStart(2, '0');
        return {
          act: { op: 'move', id: pick.id, patch, concrete: mv.concrete },
          line: '「' + pick.title + '」' + (mv.concrete ? '定在 ' : '收窄到 ')
            + fmtDayWord(mv.due, n) + (mv.concrete ? ' ' + hh + ':' + mi : '') + ' 了。'
        };
      }
    }
    if (p.op === 'delete') {
      return { act: { op: 'delete', id: pick.id }, line: '撤掉了：' + pick.when + ' · ' + pick.title + '。' };
    }
    /*
     * 他说"明天那个改到后天"，点名之后拿他原话重算一次。
     * 只说了"后天"的话，钟点得沿用他点名那条的——直接吃 moveTo，
     * 17:00 的考试会被改成"后天 00:00"，一个他没说过的点。
     */
    if (p.moveText) {
      const mv = require('./correct').dueFrom(p.moveText, {
        title: pick.title, dueAt: pick.dueAt, vague: !!pick.vague
      }, n);
      if (mv) {
        const patch = { dueAt: mv.due.toISOString(), firedAt: null, done: false };
        // 改到另一个期限（"改到周五之前"）：还是全天的事，八点提一次
        if (mv.deadline) Object.assign(patch, ddl.fields(mv.deadline), { vague: false });
        if (mv.until) patch.untilAt = mv.until.toISOString();
        else if (!mv.concrete && !mv.deadline) patch.untilAt = endOfDay(mv.due).toISOString();
        return {
          act: { op: 'move', id: pick.id, patch, concrete: mv.concrete },
          line: '改好了：' + pick.title + ' → '
            + (mv.deadline ? fmtDayWord(mv.due, n) + ' 全天'
              : (mv.concrete ? fmtDue(mv.due, n) : fmtDayWord(mv.due, n) + '（还没定几点）')) + '。'
        };
      }
    }
    if (p.moveTo) {
      const d = new Date(p.moveTo);
      if (!isNaN(d.getTime())) {
        return {
          act: {
            op: 'move', id: pick.id,
            patch: { dueAt: p.moveTo, firedAt: null, done: false },
            concrete: p.concrete !== false
          },
          line: '改好了：' + pick.title + ' → ' + fmtDue(d, n) + '。'
        };
      }
    }
    const q = {
      need: 'clock',
      moveId: pick.id,
      title: pick.title,
      dueAt: pick.dueAt || null,
      day: pick.when || '',
      src: '',
      question: '「' + pick.title + '」改成哪天、几点？'
    };
    return { reask: q, line: q.question };
  }

  /*
   * 问"几点"、他答"还没有具体时间"：
   * 再问一遍是逼他编一个时间，编出来的那个点到点一响，响的是假话。
   * 所以改成按整天（或他原先说的整段）先记着，只进日历、不响铃。
   *
   * 但他常常是分两截答的：「12月17号，几点还没定」——日子这一截已经给了，
   * 就按那一天占住，别再铺满原来的整段（"三周后"）；也不该再追一句"几点"，
   * 他刚说过还没定。
   */
  if ((p.need === 'clock' || p.need === 'day') && looksVague(t) && p.dueAt) {
    const v = vagueOf(narrowToAnswer(p, t, n), n);
    if (v) return v;
  }

  if (p.need === 'task') {
    const title = taskTitleOf(t);
    if (!title) return null;
    const due = new Date(p.dueAt);
    if (isNaN(due.getTime())) return null;
    // 挂起时只知道哪天（"提醒我后天"）：先把事记下，再问一句几点，别又替他定个 9:00
    const from = parseWhen(p.src || '', n);
    if (!from || from.coarse) {
      const q = clockAsk((p.src || '') + '，' + title, n) || null;
      if (q) {
        const o = Object.assign(q, { dueAt: due.toISOString() });
        // 只知道"哪一段"时，日子还是那几个字（"下周"），别换成某一天
        if (!q.span) o.day = fmtDayWord(due, n);
        return { reask: o, line: q.question };
      }
    }
    const rem = mkReminder(title, due);
    return { reminder: asSettle(p, rem), line: reminderLine(rem, due, n, false, false, state) };
  }

  // 「下个月交房租」之后他回"3 号下午三点"：日子和点一起给，另一套算法
  if (p.need === 'day') {
    const dl = ddl.detect(t, n);
    if (dl) return deadlineAnswer(p, dl, n, state);
    return resolveDay(p, t, n, state);
  }

  /*
   * 上一句问的是"几点"，他答的是个期限（"下周一之前""月底前"）。
   * 这不是没答，而是答得比钟点更接近他真正在意的：哪天之前办完。
   * 按截止那天整天地落库、晚上八点提一次——别再追一句"到底几点"。
   */
  if (p.need === 'clock') {
    const dl = ddl.detect(t, n);
    if (dl) return deadlineAnswer(p, dl, n, state);
  }

  const clock = clockOf(t);
  if (p.need === 'clock' && clock && approxClockOf(t)) {
    const own = taskTitleOf(dropMetaLead(t));
    if (own && p.title && agenda.similarity(own, p.title) < 0.55) return null;
    return reaskApprox(p, t, n, dayFromAnswer(t, p, n));
  }
  if (!clock) {
    /*
     * 上一轮连日子都还没定（"提醒我充饭卡"），他答"还没定""再说吧"：
     * 没有日子可占，别拿一个空 dueAt 去写一条 1969 年的日程。
     * 问一次"哪天之前"，再问一次就放手——追着问第三遍是缠人。
     */
    if (p.need === 'clock' && !p.dueAt) {
      /*
       * 他答的是"哪天"（"提醒我充饭卡"→"下周三"）：日子已经够了，
       * 先把这一格占住，再问一句几点。以前这里回"哪天之前，或者哪天？"，
       * 他刚说完哪天，等于没听见。
       */
      const dw = parseWhen(t, n);
      if (dw && dw.hasDay && !dw.span && dw.due) {
        const q = Object.assign({}, p, {
          dueAt: dw.due.toISOString(),
          day: fmtDayWord(dw.due, n),
          asks: 0
        });
        q.question = askLine({ due: dw.due, part: partOf(t) || '' }, p.title, n);
        return { reask: q, line: q.question };
      }
      const asked = Number(p.asks) || 0;
      if (asked >= 1) {
        return { dropPending: true, line: '行，那这条先搁着——想好哪天、几点再跟我说一遍，我马上记上。' };
      }
      const q = Object.assign({}, p, {
        asks: asked + 1,
        question: '哪天之前，或者哪天？给我个日子就行——"下周一之前""周三下午三点"都算。'
      });
      return { reask: q, line: q.question };
    }
    // 他刚把日子改了（"不是明天，是后天"），点还没给：按新日子再问一次
    if (p.need === 'clock' && fixedDay) {
      const due = new Date(p.dueAt);
      if (!isNaN(due.getTime())) {
        const q = Object.assign({}, p, { day: fmtDayWord(due, n) });
        q.question = askLine({ due, part: p.part || '' }, p.title, n);
        return { reask: q, line: q.question };
      }
    }
    // 他先答了"下午"、还没给点：把范围收窄再问一次，别把挂起的这条丢了
    if (p.need === 'clock' && PART_WORD.test(t) && !taskTitleOf(t)) {
      const due = new Date(p.dueAt);
      if (!isNaN(due.getTime())) {
        const part = partOf(t);
        const q = Object.assign({}, p, { part, day: fmtDayWord(due, n) });
        q.question = askLine({ due, part }, p.title, n);
        return { reask: q, line: q.question };
      }
    }
    return null;
  }

  /*
   * 回答里另给了日子（"后天下午三点"）就以他说的为准；
   * 只说"三点"，日子还按上一轮那句。
   * 但如果他这句本身是另一件事（"明天九点开会"），就别硬套旧标题。
   */
  const own = taskTitleOf(t);
  if (own && !agenda.fillerOnly(own) && p.title && agenda.similarity(own, p.title) < 0.55) return null;

  // "今天下午三点"那次问的是下午，他回"三点"就是 15:00，不是凌晨三点
  let hour = clock.hour;
  if (!PART_WORD.test(t) && p.part) {
    if ((p.part === '下午' || p.part === '傍晚' || p.part === '晚上') && hour < 12) hour += 12;
    if (p.part === '中午' && hour < 11) hour += 12;
  }

  let due;
  const w = parseWhen(t, n);
  if (w && !w.coarse && DAY_WORD.test(t)) due = new Date(w.due);
  else {
    const base = new Date(p.dueAt);
    if (isNaN(base.getTime())) return null;
    due = new Date(base);
    due.setHours(hour, clock.minute, 0, 0);
  }

  // 说的那个点已经过了（今天下午三点、现在五点）：挪到第二天，并且说清楚
  let bumped = false;
  if (due.getTime() <= n.getTime() && !(w && !w.coarse && DAY_WORD.test(t))) {
    due.setDate(due.getDate() + 1);
    bumped = true;
  }

  // 说的是"改哪一条"，不是新记一条：就地改，别再添一条
  if (p.moveId) {
    return {
      act: { op: 'move', id: p.moveId, patch: { dueAt: due.toISOString(), firedAt: null, done: false }, concrete: true },
      line: '改好了：' + (bumped ? '那个点已经过了，挪到第二天——' : '') +
        p.title + ' → ' + fmtDayWord(due, n) + ' ' + String(due.getHours()).padStart(2, '0') + ':' + String(due.getMinutes()).padStart(2, '0') + '。'
    };
  }

  const rem = mkReminder(p.title, due, wholeSpanSaid(p.span, t) ? tailFor(p.span, p.dueAt, due) : null);
  rem.clocked = true;
  const rollover = bumped ? '那个点已经过了；这次只补了钟点，我顺延到第二天。' : '';
  const line = rollover + reminderLine(rem, due, n, false, false, state);
  return { reminder: asSettle(p, rem), line, rollover };
}

/* ------------------------------------------------------------------ */
/* 大跨度（下周 / 下个月 / 年底）：先问哪天，再问几点                     */
/* ------------------------------------------------------------------ */

/**
 * 从回答里取出"哪一天"。
 * 「下周三」「3 号」「12月3号」「明天」都算；没说日子就返回 null。
 * @param {object} p 挂起的那条（带 span 范围）
 */
function dayFromAnswer(t, p, now) {
  const n = now ? new Date(now) : new Date();
  const span = p && p.span ? p.span : null;
  const spanFrom = span && span.from ? startOfDay(new Date(span.from)) : null;

  const wm = t.match(/(下下|下|这|本)?(?:个)?(?:周|星期|礼拜)([一二三四五六日天])/);
  if (wm) {
    const pre = wm[1] || '';
    const idx = WEEKDAY[wm[2]] === 0 ? 6 : WEEKDAY[wm[2]] - 1;
    const mon = mondayOf(n);
    if (pre === '下下') return addDays(mon, 14 + idx);
    if (pre === '下') return addDays(mon, 7 + idx);
    if (pre === '这' || pre === '本') return addDays(mon, idx);
    // 没说"下/这"：先按挂起的那一周算，落不进范围再按最近的算
    if (spanFrom) {
      const inSpan = addDays(mondayOf(spanFrom), idx);
      const hi = span.to ? startOfDay(new Date(span.to)) : null;
      if (!hi || (inSpan >= spanFrom && inSpan <= hi)) return inSpan;
    }
    return addDays(startOfDay(n), (WEEKDAY[wm[2]] - n.getDay() + 7) % 7);
  }

  const dom = domOf(t);
  if (dom) {
    let y = n.getFullYear();
    let m = n.getMonth();
    const hint = monthHint(t, n);            // 他自己说了"这个月/下个月"就以他说的为准
    if (dom.month != null) m = dom.month - 1;
    else if (hint) { y = hint.y; m = hint.m; }
    else if (spanFrom) { y = spanFrom.getFullYear(); m = spanFrom.getMonth(); }
    let x = dayIn(y, m, dom.day);
    const today0 = startOfDay(n);
    // 只说"3 号"、而那个 3 号已经过了：按下一个月的 3 号
    if (dom.month == null && !hint && x.getTime() < today0.getTime()) {
      const nx = new Date(y, m + 1, 1);
      x = dayIn(nx.getFullYear(), nx.getMonth(), dom.day);
    }
    /*
     * 挂起的是跨年的假期（"元旦""春节"），他答"1月2号"：
     * 按今年算会落到去年那一天，于是回复冒出一句"那个时间已经过了"。
     * 这一段还在后头，就按那一段的年份算。
     */
    if (spanFrom && x.getTime() < today0.getTime() && spanFrom.getTime() >= today0.getTime()) {
      const c = dayIn(spanFrom.getFullYear(), m, dom.day);
      const hi = span.to ? startOfDay(new Date(span.to)) : null;
      if (c.getTime() >= spanFrom.getTime() && (!hi || c.getTime() <= hi.getTime())) x = c;
    }
    return x;
  }

  // 周末：挂起的是"下周/下个月"，就取那一段里的第一个周六
  if (/周末/.test(t) && spanFrom) {
    const to = p.span && p.span.to ? startOfDay(new Date(p.span.to)) : null;
    let sat = addDays(spanFrom, (6 - spanFrom.getDay() + 7) % 7);
    if (to && sat > to) sat = startOfDay(n);
    return sat;
  }

  if (DAY_WORD.test(t)) {
    const w = parseWhen(t, n);
    if (w && !w.span) return startOfDay(w.due);
  }
  return null;
}

/**
 * 「我知道具体时间了，是下周二下午三点」——前半句只是交代"我来回答你那一问"，
 * 不是另一件事。剥掉它，后半句才是要读的内容。
 *
 * 只在"前半句确实是在说时间这件事、又没带动作"时才丢；
 * 「交完报告了，下周二下午三点开会」这种前半句本身就是别的事，原样留着。
 */
function dropMetaLead(text) {
  const s = String(text || '');
  const m = s.match(/^([^，,。；;]{0,24})[，,]\s*(.+)$/);
  if (!m) return s;
  const lead = m[1];
  if (DO_WORD.test(lead)) return s;
  if (!/(具体|准确|确切|时间|日子|几号|哪天|知道|想好|定好|确定|说好|查|看|记起|想起来|商量)/.test(lead)) return s;
  return m[2];
}

/**
 * 补完"大跨度"那一条：他说了哪天（和几点）就落库。
 * 只给日子 → 再问一句几点；只给点 → 把点记住、再问哪天；
 * 给的时间已经过了 → 不偷偷改，问一句"说个之后的"。
 * @returns {{reminder:object,line:string}|{reask:object,line:string}|null}
 */
function resolveDay(p, t0, now, state) {
  const t = dropMetaLead(t0);
  const n = now ? new Date(now) : new Date();
  const span = p.span || null;
  const title = p.title || '';

  // 这一句本身是另一件事（不是回答"哪天"）就别硬套旧标题。
  // 只有带动作的才算"另一件事"——"我知道具体时间了"是在铺垫，不是新任务。
  const own = taskTitleOf(t);
  if (own && own.length >= 2 && DO_WORD.test(own) && title && agenda.similarity(own, title) < 0.55) return null;

  // 「今天有点烦」不是回答"哪天"：带情绪、又没给点，就别当成日子
  if (!clockOf(t) && FEEL_WORD.test(t)) return null;

  const approx = approxClockOf(t);
  const clock = approx ? null : (clockOf(t) || p.clock || null);
  let day = dayFromAnswer(t, p, n);
  if (approx) {
    if (!day && span?.kind === 'range' && span.from) day = startOfDay(span.from);
    return reaskApprox(p, t, n, day);
  }
  /*
   * 他答的只是"早上九点"：日子早在上一句就定了（"周三和周四两天"的开头），
   * 别再问一遍"哪天"。只对**日子都是具体的**区间这样认；
   * 「下周」那种还框着一周的，仍然要问清是哪一天。
   */
  if (!day && clock && span && span.kind === 'range' && span.from) {
    const d0 = startOfDay(new Date(span.from));
    if (!isNaN(d0.getTime())) day = d0;
  }

  if (!day) {
    /*
     * 「两天都在外面」「整个周末都空着」：他答的是"整段都算"，
     * 不用再问哪天——按这一段落一条，日历上整段连着标出来。
     */
    if (span && period.isNamed(span.kind) && /两天|两天都|都在|整个|全程|这几天|一直/.test(t)) {
      const from = startOfDay(new Date(span.from));
      const to = endOfDay(new Date(span.to));
      if (!isNaN(from.getTime()) && !isNaN(to.getTime()) && to >= from) {
        const r = spanReminder(Object.assign({}, p, {
          dueAt: from.toISOString(),
          clock: clock || null,
          span: { kind: span.kind, label: span.label, from: from.toISOString(), to: to.toISOString() }
        }), n);
        if (r) return { reminder: asSettle(p, r), line: reminderLine(r, new Date(r.dueAt), n, false, false, state) };
      }
    }
    /*
     * 他没给具体哪天，而是又改口说了一个含糊的段（"其实是三周后"）：
     * 把框挪过去、再问一次——既不折成某一天，也别把这一问丢了。
     */
    const w = parseWhen(t, n);
    if (w && w.span && w.span.rel) {
      const q = Object.assign({}, p, {
        dueAt: w.span.anchor.toISOString(),
        day: spanHead(w.span),
        span: {
          kind: w.span.kind, label: w.span.label,
          from: w.span.from.toISOString(), to: w.span.to.toISOString(), rel: true
        }
      });
      q.question = spanAsk(w.span, title, q.clock || null, n);
      return { reask: q, line: q.question };
    }
    // 先给了点、还没给日子：把点留住，接着问哪天
    if (clock && !p.clock) {
      const q = Object.assign({}, p, { clock });
      q.question = spanAsk(span, title, clock, n);
      return { reask: q, line: q.question };
    }
    return null;
  }

  if (!clock) {
    // 日子定住了，只差点：换成"几点"那一问，挂起的那条不丢
    const due = startOfDay(day);
    const part = partOf(t) || p.part || '';
    const q = {
      need: 'clock',
      title,
      dueAt: due.toISOString(),
      day: fmtDayWord(due, n),
      part,
      src: p.src || '',
      question: askLine({ due, part }, title, n)
    };
    return { reask: q, line: q.question };
  }

  let hour = clock.hour;
  if (!PART_WORD.test(t) && p.part) {
    if ((p.part === '下午' || p.part === '傍晚' || p.part === '晚上') && hour < 12) hour += 12;
    if (p.part === '中午' && hour < 11) hour += 12;
  }

  const due = new Date(day);
  due.setHours(hour, clock.minute, 0, 0);

  // 已经过去的点：不要悄悄挪一天，问一句更实在
  if (due.getTime() <= n.getTime() && n.getTime() - due.getTime() > 10 * 60000) {
    const q = Object.assign({}, p, { clock: { hour, minute: clock.minute } });
    q.question = `那个时间已经过了。${span ? span.label + '的' : ''}哪天、几点？说个之后的就记上。`;
    return { reask: q, line: q.question };
  }

  const rem = mkReminder(title, due, wholeSpanSaid(span, t) ? tailFor(span, p.dueAt, due) : null);
  // 这一条是补了钟点的：念的时候说"09:00 开始"，不是"按开始那天 09:00"
  rem.clocked = true;
  return { reminder: asSettle(p, rem), line: reminderLine(rem, due, n, false, false, state) };
}

/* ------------------------------------------------------------------ */
/* 线索规则                                                             */
/* ------------------------------------------------------------------ */

const RULES = [
  { re: /同济/, dim: 'identity', title: '同济大学在读/就职', detail: '提到同济，学校线索的直接命中', conf: 0.82, reason: '原话出现"同济"', kind: 'fact' },
  { re: /论文|开题|答辩|文献综述|查重|盲审/, dim: 'identity', title: '在读研究生（有学位论文任务）', detail: '论文/答辩/导师，指向研究生阶段', conf: 0.76, reason: '有论文任务→大概率在读研究生' },
  { re: /导师|实验室|组会|课题组/, dim: 'identity', title: '有导师的科研身份', detail: '提到导师/组会，基本锁定科研在读', conf: 0.8, reason: '导师+组会=高校科研身份' },
  { re: /考研|保研|绩点|期末|选修课|学分/, dim: 'identity', title: '在校本科生', detail: '考研/绩点/学分等本科语汇', conf: 0.7, reason: '本科教务语汇' },
  { re: /实习|秋招|春招|offer|简历|面试|投递/, dim: 'identity', title: '正在求职/实习', detail: '简历、面试、投递，处于求职季', conf: 0.74, reason: '求职动作词' },
  { re: /上海|魔都|浦东|徐汇|杨浦|五角场|静安/, dim: 'location', title: '在上海活动', detail: '地标/行政区指向上海', conf: 0.78, reason: '地名指向' },
  { re: /北京|朝阳|海淀|中关村|杭州|西湖|广州|天河|深圳|南山|成都|武汉|南京/, dim: 'location', title: '常驻城市线索已出现', detail: '出现了具体城市地名', conf: 0.7, reason: '地名指向' },
  { re: /地铁|通勤|几号线|早高峰/, dim: 'location', title: '城市通勤族', detail: '有固定通勤路径', conf: 0.62, reason: '通勤语汇' },
  { re: /熬夜|失眠|睡不着|三点睡|通宵|凌晨才睡|作息/, dim: 'routine', title: '作息偏晚', detail: '夜间活跃，入睡时间靠后', conf: 0.68, reason: '夜间时间表达' },
  { re: /早起|晨跑|六点起|早睡/, dim: 'routine', title: '作息规律偏早', detail: '有早起习惯', conf: 0.58, reason: '早起表达' },
  { re: /头疼|头痛|头有点疼|胃疼|胃不舒服|过敏|鼻炎|颈椎|腰疼|痛经|感冒|发烧|体检|牙疼|不舒服/, dim: 'health', title: '有身体小状况', detail: '提到了具体不适，需要留意', conf: 0.72, reason: '明确的身体不适描述' },
  { re: /累死|好累|疲惫|撑不住|压力大|焦虑|emo|烦躁|抑郁|内耗/, dim: 'personality', title: '近期压力偏高', detail: '情绪词密集，处在高压期', conf: 0.66, reason: '情绪词高频出现' },
  { re: /社恐|不想社交|人多|安静|独处|一个人待着/, dim: 'personality', title: '偏内向，重视独处', detail: '对人群有回避倾向', conf: 0.6, reason: '社交回避表达' },
  { re: /强迫症|细节控|计划表|清单|必须整齐/, dim: 'personality', title: '秩序感强/细节控', detail: '喜欢清单与确定性', conf: 0.55, reason: '秩序相关表达' },
  { re: /甜食|甜品|蛋糕|慕斯|提拉米苏|奶茶|布丁|马卡龙|巧克力|爱吃甜|喜欢甜|好甜|甜的|嗜甜/, dim: 'interest', title: '嗜甜', detail: '对甜点有稳定偏好，可作为奖励机制', conf: 0.8, reason: '多次/明确提及甜食' },
  { re: /咖啡|美式|拿铁|手冲|冷萃|茶馆/, dim: 'interest', title: '咖啡因依赖', detail: '咖啡是日常刚需', conf: 0.66, reason: '咖啡品类词' },
  { re: /火锅|烧烤|川菜|湘菜|螺蛳粉|麻辣|日料|寿司|面馆/, dim: 'interest', title: '口味偏好明确', detail: '有具体菜系倾向', conf: 0.6, reason: '具体菜系点单' },
  { re: /游戏|原神|Steam|switch|主机|开黑|上分|崩铁/, dim: 'interest', title: '游戏玩家', detail: '涉猎电子游戏，可能是解压方式', conf: 0.66, reason: '游戏语汇' },
  { re: /动漫|番剧|二次元|漫画|cos|同人/, dim: 'interest', title: '二次元受众', detail: '关注动漫/同人内容', conf: 0.64, reason: '二次元语汇' },
  { re: /猫|狗|宠物|猫猫|狗狗/, dim: 'interest', title: '喜欢小动物', detail: '对猫狗有情绪反应', conf: 0.55, reason: '宠物话题' },
  { re: /轻音乐|纯音乐|钢琴曲|网易云|QQ音乐|歌单|白噪音|民谣/, dim: 'interest', title: '爱听轻音乐', detail: '常放背景音，偏好舒缓的曲子', conf: 0.64, reason: '曲风/音乐平台词' },
  { re: /跑步|健身|撸铁|瑜伽|游泳|骑行|羽毛球/, dim: 'health', title: '有运动习惯', detail: '规律运动，体能基础不错', conf: 0.62, reason: '运动项目词' },
  { re: /Python|C\+\+|代码|编程|算法|调试|Git|VS ?Code|Visual Studio/, dim: 'skill', title: '有编程基础', detail: '能独立写代码/调试', conf: 0.76, reason: '编程语汇+具体工具' },
  { re: /设计|PS|Figma|剪辑|摄影|手绘|建模/, dim: 'skill', title: '有视觉/创作技能', detail: '会设计或内容创作工具', conf: 0.62, reason: '创作工具词' },
  { re: /英语|雅思|托福|四六级|GRE/, dim: 'skill', title: '在准备语言考试', detail: '有明确的语言考试目标', conf: 0.68, reason: '考试名出现' },
  { re: /穷|省钱|预算|贵死|便宜点|学生党|吃土/, dim: 'finance', title: '预算敏感', detail: '消费决策受价格约束明显', conf: 0.62, reason: '价格敏感表达' },
  { re: /工资|房租|还贷|理财|基金|股票|攒钱/, dim: 'finance', title: '有独立收支结构', detail: '涉及房租/理财，经济独立', conf: 0.6, reason: '财务行为词' },
  { re: /妈|爸|家里|室友|舍友|闺蜜|兄弟|对象|男朋友|女朋友/, dim: 'social', title: '亲密关系网络活跃', detail: '日常提及家人/室友/伴侣', conf: 0.58, reason: '关系人称出现' }
];

const MOODS = [
  { re: /开心|太好了|爽|哈哈|棒/, m: '轻快' },
  { re: /累|疲惫|撑不住|困/, m: '疲惫' },
  { re: /焦虑|慌|压力|来不及/, m: '紧绷' },
  { re: /烦|气死|讨厌|崩溃/, m: '烦躁' },
  { re: /难过|失落|emo|想哭/, m: '低落' }
];

function extractClues(text) {
  const out = [];
  const seen = new Set();
  for (const r of RULES) {
    const m = String(text).match(r.re);
    if (!m) continue;
    if (seen.has(r.title)) continue;
    /*
     * 被否掉的词不算：「我最近不熬夜了」里也有"熬夜"，
     * 照规则会写一条"作息偏晚"——他说的正好相反。
     * 只看紧挨着的那几个字（不 / 不再 / 别 / 戒 / 没），不往前多找，
     * 免得把"不是今天，我熬夜了"这种也一起否掉。
     */
    const neg = String(text).slice(Math.max(0, m.index - 3), m.index);
    // "特别爱吃甜的"里的"别"不是否定，是程度；只有"别"单独出现才算
    if (/(?:(?<!特)别|不|没|戒)(?:再|怎么|太|有|怎么老)?$/.test(neg)) continue;
    /*
     * 隔了动词的否定：「我不再吃甜食了」「我戒了奶茶」——
     * 紧邻那三个字是"再吃""了奶"，上面那条看不出否定。
     * 往后多看几个字，只认"不爱/不喜欢/不再/戒了"这种明确的说法。
     */
    const wide = String(text).slice(Math.max(0, m.index - 8), m.index);
    if (/(?:不爱|不喜欢|不再|不常|戒了|不碰|不喝)/.test(wide)) continue;
    seen.add(r.title);
    // 只有当线索词紧跟在第一人称陈述后，才算"用户直说的事实"
    const pre = String(text).slice(Math.max(0, m.index - 8), m.index);
    const isFact = /我(是|在|读|住|平时|喜欢|习惯|最近|常|刚|要|得)/.test(pre) && r.conf > 0.7;
    out.push({
      dim: r.dim,
      kind: isFact ? 'fact' : 'inference',
      title: r.title,
      detail: r.detail,
      confidence: isFact ? Math.min(0.95, r.conf + 0.15) : r.conf,
      evidence: text.slice(0, 40),
      reasoning: r.reason
    });
    if (out.length >= 4) break;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 到点交付物                                                           */
/* ------------------------------------------------------------------ */

/*
 * 交付物不该是一份"放之四海皆准"的清单：说「考排球垫球」，到点弹出来的
 * 第一句就得是垫球的事。所以这里把活交给 lib/plan.js——它先认这件事是
 * 哪一类（球类、复习、办事、采买、看病…），再按那一类的做法拆步骤，
 * 步骤里带着这件事自己的名字；认不出的才走兜底，兜底也只问这件事本身。
 *
 * 统一从这一个口子出：detective（模型不可用时）和 store（老档案迁移）
 * 都调它，规则只有一份。
 */
function pickTemplate(reminder) {
  return plan.build(reminder || {});
}

/* ------------------------------------------------------------------ */
/* 对话回复（离线）                                                     */
/* ------------------------------------------------------------------ */

/** 动作词：用来从一句话里挑"要做的哪件事" */
// "还书"是件事；"时间还没定"里的"还"只是个副词，别当成动作
// "直接"里的"接"是语气词的一部分，不是"接人/接机"那个接
const DO_WORD = /(交|写|做|开|考|复习|预习|背|见|参加|上课|买|取|送|还(?!没|不|要|得|是|在|有|会|能|挺|好|差|可以|需)|报|查|打印|整理|收拾|洗|煮|(?<!直)接|赶|搬|修|装|约|订|体检|面试|答辩|汇报|培训|考试|聚餐|聚会|聚一聚|聚一下|耍|玩(?!笑|手机)|逛|遛弯|溜达|浪|撸串|搓一顿|(?:去|要|想|一起|一块儿?|打算|准备|该)吃(?!亏|惊|力|不消)|(?:去|要|想|一起|一块儿?|打算|准备)喝(?!醉))/;
/** 状态词：这类小句是在说"我此刻怎么样"，不是待办 */
const FEEL_WORD = /(累|熬夜|困|烦|焦虑|压力|难受|失眠|不舒服|撑不住|头疼|头痛|胃疼|emo)/;
const DURATION_ONLY = /^(?:(?:还|也)?(?:要|得|需要|一共|总共|连续|连着|为期|大概|大约|估计|差不多))?(?:要|得|需要|花|用|做|写|学|练|准备|干|弄|搞|改|赶|上|休|请假|去|出差|培训|值班)?(?:\d+|[一二两三四五六七八九十半]{1,3})个?(?:天|日|周|星期|礼拜|月)(?:的)?(?:时间|功夫|左右)?$/;
const END_ONLY = new RegExp('^(?:(?:到|至|直到|一直到|持续到|改到|写到|做到|弄到|待到|干到|忙到|驻到|开到)\\s*' + DAY_EXPR + '(?:\\s*(?:结束|为止|收尾))?|' + DAY_EXPR + '\\s*(?:结束|为止|收尾))$');
const DOC_OBJECT = /^(?:帮我|给我|请(?:你)?|麻烦你?)\s*(?:写|做|生成|整理|列|拟|起草|出)\s*(?:一(?:份|个|篇|张|套|版)|份)?\s*([^，。；：:\s]{0,26}(?:报告|论文|作业|文档|方案|提纲|PPT|表格|汇报|申请))$/i;
const TASK_CONTINUATION = /^(?:等|等到)?(?:写|交|做|改|看|听|考|忙|练)(?:好|完)(?:了)?(?:再|后|就|发给|给我|[，,]|$)/;

function durationOnly(text) {
  return DURATION_ONLY.test(String(text || '').replace(/[\s。！!]/g, ''));
}

/**
 * 从一句话里挑出"要做的那件事"，去掉提醒词与时间词。
 *
 * 一句话可能有两件事：「今天好累，明天九点还要交报告」。
 * 整句一起洗会把抱怨写进标题，到点提醒时看着像在数落他；
 * 所以先按小句挑"有动作的那一句"，再洗时间与提醒词。
 */
function taskTitleOf(text) {
  // 「上一轮那句｜这一句」是补时间时拼起来的，竖线当逗号看，小句才好挑
  const t = String(text || '').replace(/[｜|]/g, '，');
  const all = agenda.splitClauses(t);
  const bad = c => FEEL_WORD.test(c) && !DO_WORD.test(c);
  const neg = c => /不(想|用|要|打算|准备)|别/.test(c);
  /*
   * 只说了"时间还没定"的那一小句，是交代状态、不是要做的事。
   * 「17号到19号去杭州出差，时间还没定」以前会挑中后一句，
   * 洗完之后标题成了空——于是他明明说了要出差，系统还问"要做什么"。
   */
  const vagueOnly = c => /^(?:(?:具体|准确|确切)?(?:时间|钟点|几点|日子|日期)(?:还|也|都|暂时|目前)?(?:没|未|不|待|先)?(?:定|确定|想好|知道|清楚)?|(?:还|也)?没(?:有)?(?:定|想好|决定|确定)|待定|暂定|看情况|到时候再说|不确定|再说吧)$/.test(String(c).replace(/[，,。！!？?\s]/g, '').trim());
  const timed = c => /(今天|明天|后天|明早|明晚|今晚|今早|下下(?:个)?(?:周|星期|礼拜)|下周|这周|本周|周末|月底|月初|下下个?月|下个月|这个月|本月|年底|年末|明年|下个?季度|周[一二三四五六日天]|星期[一二三四五六日天]|天后|周后|(?:\d{1,2}|[一二两三四五六七八九十]{1,3})\s*[点:：号]|提醒我|叫我|记得)/.test(c);
  /*
   * 只交代"这段事有多久"的那一小句（"要写三天""为期一周""连续五天"），
   * 是时长，不是要做的事。挑标题时要跳过，否则「写论文，要写三天」会挑到后半句，
   * 洗完只剩一个"要写"，标题就残了。
   */
  const parts = all.filter(c => !vagueOnly(c) && !durationOnly(c) && !END_ONLY.test(c) && !agenda.fillerOnly(c));
  let pick = '';
  /*
   * 句首的语气词：「哦对，周六要去同学聚餐」——"哦对"是在接话，不是事情。
   * 整句只剩语气词的小句已经在上面的 parts 里滤掉了；挂在句首、后面紧跟着正事的
   * （"哦对周六要去同学聚餐"）在这里剥。可能连着两个（"咱，对，周六…"），剥到剥不动为止。
   */
  const INTERJ = new RegExp('^(?:' + agenda.FILLER_HEAD + '|哦|噢|喔|嗯|哎|唉|诶|欸|啊|呀|呃|哈|嘿|哟|对(?=[，,、])|ok)\\s*[，,、]?\\s*', 'i');
  const clean = s => {
    /*
     * 期限那一整块（"下周一之前""月底前""三天内"）先整块摘掉：
     * 它是"哪天为止"，不是要做的事。只摘"之前"会剩个"下周一"，
     * 只摘日子又会剩个"之前"，标题就成了「之前充饭卡」。
     */
    const dlw = (ddl.detect(s) || {}).word || '';
    let raw = dlw ? String(s).split(dlw).join('') : String(s);
    for (let i = 0; i < 3; i++) {
      const nx = raw.replace(INTERJ, '');
      if (nx === raw) break;
      raw = nx;
    }
    /*
     * 「从下周起」「八点起」里的"起/开始"说的是"从哪天算起"；
     * 「耍起」「走起」里它是动词的尾巴。以前一律按后者剥掉，
     * 「这周末直接耍起」就洗成了"这直接耍"——日历上只剩几个碎字。
     * 只有确实跟在日子/钟点后面收尾的，才当"从…起"剥。
     */
    const fromTail = /(?:从|自|打)[^，,。；;]{0,14}(?:开始|起)$/.test(raw)
      || /(?:[日号月周天年]|底|初|末|点|分)\s*(?:开始|起)$/.test(raw);
    let out = raw
      .replace(/(帮我|请|麻烦你?|你能不能|可以)?(提醒我|提醒一下|提醒|记一下|记个|帮我记|记得|别忘|不要忘|安排一下|安排|添加日程|加个日程|定个?闹钟|叫我)/g, '')
      // "定在下周三""改到周五"：这是给日程换时间，不是要做的事
      .replace(/^(就|定在|定到|改到|改在|安排在|挪到|放到|改在)\s*/, '')
      // "周三和周四""9号到10号"：并着/连着说的两个日子是一段，整体剥掉——
      // 分开剥会在标题里剩一个"和"
      .replace(new RegExp(DAY_EXPR + '\\s*(?:到|至|' + DAY_JOIN + ')\\s*' + DAY_EXPR, 'g'), '')
      // "明后天""今明两天"是两天缩着说：整词剥掉，别在标题里剩一个"明"。
      // "这周末""下周末"要连前缀一起剥——只剥"周末"会在标题头留下一个"这"
      .replace(/(今天|明天|大后天|后天|明后天|明后|今明|明早|明晚|今晚|今早|今日|明日|下下个?月|下个月|这个月|本月|月底|月初|(?:(?:下下|上|下|这|本)(?:个)?)?周末|双休日?|工作日|上班日|节假日|小长假|长假|假期|节日|年底前?|年末|明年|下下?个?季度)/g, '')
      // 「元旦/春节/国庆」这类节日名说的是哪几天，不是要做的事
      .replace(/(元旦|春节|过年|除夕|清明节?|劳动节|五一|端午节?|中秋节?|国庆节?|黄金周|十一(?![点月号分个时]))/g, '')
    .replace(/(下下|下|这|本)?(?:个)?(?:周|星期|礼拜)[一二三四五六日天]/g, '')
    // "周二晚"去掉日子之后剩下的那个"晚"：它说的是钟点，不是事
    // "后天下班去打羽毛球"：这里的"下班"是时刻，不是要做的事
    .replace(/(下班后?|上班前?|放学后?)(?=[\u4e00-\u9fa5])/g, '')
    .replace(/^(晚|早)(?!起|餐|饭|睡|点|班|上|午|晚|课|修|读)(?=[\u4e00-\u9fa5]{2})/, '')
    .replace(/(下下|下|这|本)(?:个)?(?:周|星期|礼拜)/g, '')
    .replace(/(凌晨|早上|早晨|清早|上午|中午|下午|傍晚|晚上|夜里|晚间)/g, '')
    // "周二晚七点""28 号晚八点"：这个"晚/早"是钟点的一部分，不是事的一部分
    .replace(/(晚|早)(?=\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*[点:：])/g, '')
    /*
     * 钟点整段剥掉：九点半 / 四点一刻 / 十点零五 / 九点整 / 差五分十点。
     * 「一刻/三刻」不特殊照顾的话，先被当成"四点一"，标题里就剩个"刻开会"。
     */
    .replace(/差\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:分|分钟)?\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*点/g, '')
    .replace(/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*点\s*差\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:分|分钟)?/g, '')
    .replace(/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(点|[:：])\s*(一刻|三刻|半|整|\d{1,2}|[零〇一二两三四五六七八九十]{1,3})?\s*(分|钟)?\s*(多|左右|前后|上下)?/g, '')
    // 日期的「号」与路线/楼号不是一回事。
    // 纯数字的点分写法（12.19）也在这条链上摘掉，不然标题会变成「12.19开会」
    .replace(new RegExp(NUM_DAY, 'g'), '')
    .replace(new RegExp(DAY_NO + '\\s*月\\s*' + DAY_NO + '(?:\\s*[日号]' + NO_TAIL + '|(?![日号\\d一二两三四五六七八九十]))', 'g'), '')
    .replace(new RegExp(DAY_NO + '\\s*[日号]' + NO_TAIL, 'g'), '')
    // "三天后""两周后""一个月后""三周左右"：日子说的是哪一天，不是要做的事
    .replace(/(半|\d+|[一二两三四五六七八九十]+)\s*(?:个)?\s*(小时|分钟|钟头|秒|天|周|星期|礼拜|月)\s*(左右|前后|上下|(?:以)?后)/g, '')
    // "写三天""为期一周""连续五天"：时长说的是多久，不是要做的事
    .replace(/(?:连续|连着|为期|一共|总共)?\s*(?:\d+|[一二两三四五六七八九十半]{1,3})\s*个?\s*(?:天|日|周|星期|礼拜|月)\s*(?:的)?\s*(?:时间|功夫)?/g, '')
    // 有期限的一段事里，"每天"只是在说这几天都做，不是"每周都做"
    // "从下周起每天跑步"：日子剥掉后还剩"从起每天跑步"，从/起一块儿走
    .replace(/^(?:从|自)\s*(?:起|开始)?\s*/, '')
    .replace(/^(每天|每日|天天)\s*/, '')
    .replace(/待会儿?|待会|一会儿|过会儿|晚点|稍后|马上|现在|早起|一早/g, '')
    // "具体时间还没定""看情况""全天"：说的是时间没定下来，不是要做的事
    .replace(/(具体)?时间(还|也)?(没|未)(有)?(定|确定)|还(没|未)(有)?(定|确定|想好|决定)|不确定|待定|暂定|看情况|到时候再说|没想好|全天|一整天|整一天/g, '')
    // "大概三周后交论文"：日子剥掉之后还剩个"大概"，那是估摸的语气，不是事
    .replace(/^(大概|大约|估计|应该|可能|或许|也许|差不多|估摸)\s*/, '')
    .replace(/^(开始|准备|着手|赶紧|抓紧)/, '')
    // "下周三到周五出差"：日子剥掉之后，区间的那个"到"还挂在开头
    .replace(/^[到至~～—–-]\s*/, '')
    // "还要交报告""还得去体检"：留着"还/得"读起来像在替他说苦，不像一件事
    .replace(/^(我|我们)?(还|也)?(要|得|需要|必须|打算|准备)\s*/, '')
    /*
     * 「我的表彰大会在下午三点」「有竞赛闭幕式」这类是**陈述**，不是"我要去做"：
     * 句首的"我的/有"、句尾那个挂在时间前面的"在"，都不是事情本身。
     * 不剥掉，日历上就会留下「我的表彰大会在」「有竞赛闭幕式」这种半截标题。
     * "有"只在后面紧跟实词时剥（"有点累""有时候"不动）。
     */
    .replace(/^(?:我的|我们的|我|俺|咱)\s*/, '')
    .replace(/^有\s*(?=[\u4e00-\u9fa5])/, '')
    .replace(/(?<=[\u4e00-\u9fa5]{2})(?:在|于)$/, '')
    .replace(/^[的，,。\s、]+/, '')
    .replace(/[，,。！!？?\s]+$/, '')
    .trim();

    if (fromTail) out = out.replace(/(?:开始|起)$/, '');

    /*
     * 日子/钟点剥掉以后，句首常剩下几个"挂件"：
     *   "这周末直接耍起" → 周末走了，剩"这直接耍起"；
     *   "明早八点起开会" → 钟点走了，剩"起开会"；
     *   "这周末去吃火锅" → 剩"这去吃火锅"。
     * 它们不是事情的一部分，留着标题就碎了。只剥认得出的那种：
     * "这/那"后面得跟着动作或语气副词；"起"后面得跟一个动作
     * （"起床""起早""起飞"里的起是词的一部分，不能动）。
     */
    for (let i = 0; i < 3; i++) {
      const before = out;
      out = out
        .replace(/^(?:直接|干脆|索性|反正|就|要不|然后|顺便|回头|顺路)\s*/, '')
        .replace(/^(?:这|那)(?=直接|干脆|就|要|得|去|来|耍|玩|搞|整|弄|走|开(?!心)|吃|喝|看|做|上|下|买|约|聚)/, '');
      if (out === before) break;
    }
    if (/^(?:起|开始)/.test(out)) {
      const rest = out.replace(/^(?:起|开始)\s*/, '');
      if (rest && (DO_WORD.test(rest) || agenda.ACT.test(rest))) out = rest;
    }
    return agenda.stripFutureParticle(s, out);
  };

  if (parts.length > 1) {
    /*
     * 先挑"既说了时间、又说了动作"的那句：「今天好累，明天九点还要交报告」挑后一句，
     * 「帮我写报告，明早九点提醒我交」也挑后一句——前一句是文档请求，后一句才是要响的钟。
     * 洗完会变空的那句（"改到周五"只剩时间）不算，否则标题会被它抢走。
     */
    pick = parts.find(c => timed(c) && DO_WORD.test(c) && !neg(c) && !bad(c) && clean(c))
      || parts.find(c => DO_WORD.test(c) && !neg(c) && !bad(c) && clean(c))
      || parts.find(c => !bad(c) && !neg(c) && clean(c))
      || t;
  } else {
    // 只剩一句有内容（另一句只是在说"时间还没定"）：那就念这一句
    pick = parts[0] || t;
  }

  let title = clean(pick);

  /*
   * "我又熬夜了，明天还要交报告"——前半句是状态，后半句才是要记的事。
   * 把抱怨写进日程标题，到点提醒时看着就像在数落他。
   * 只在"前半句明确是状态"时才切，免得把"和张老师开会，地点在行政楼"切丢地点。
   */
  if (/[，,；;]/.test(title) && FEEL_WORD.test(title.split(/[，,；;]/)[0])) {
    const cls = title.split(/[，,；;]/).map(s => s.trim()).filter(Boolean);
    const act = cls.slice(1).find(x => DO_WORD.test(x));
    if (act) title = act.replace(/^(还要|还要去|要|得|再|又|就|才)\s*/, '');
  }

  /*
   * 「帮我写一份工科导论报告，明早九点提醒我交」——挑中的是"交"，
   * 一个字当标题，到点响铃时看不出要交什么。把整句里的产出物（报告/论文/作业…）补上。
   * 只在"有动作、但没对象"时补；连动作都没有的（"提醒我""就吧"）不补，留给追问。
   */
  // 只剩语气词（"就吧""啊"）或只挂着个连接词（"周三和周四"洗完剩"和"）：那不是一件事
  if (/^[吧啊呢嗯哦呀的了就再又那和与跟、及,，\s]{1,3}$/.test(title)) return '';
  return fillArtifact(title, pick, all[all.indexOf(pick) - 1]);
}

/** 只在确有托付、且上一小句就是文档请求时补一个缺失的对象。 */
function fillArtifact(title, clause, previous, timeCue) {
  if (!/^(?:交|提交|上交|发|打印|取|带|送)$/.test(title)) return title;
  if (!agenda.analyzeOne(clause).demand && !timeCue?.demand) return title;
  const noun = String(previous || '').trim().match(DOC_OBJECT)?.[1];
  return noun ? title + noun : title;
}

/** 用事项自身的起点解析日期；终点所在的小句不参与选起点。 */
function taskWhen({ probe, spanText }, now) {
  const when = parseWhen(probe, now);
  if (!when || !when.due || when.deadline || when.soft) return when;
  const range = rangeOf(probe, now);
  if (range) {
    const due = new Date(range.from);
    due.setHours(when.clock?.hour ?? 9, when.clock?.minute ?? 0, 0, 0);
    return { ...when, due, until: endOfDay(range.to), spanDays: range.days, span: null };
  }
  if (!when.until && !when.span && spanText !== probe) {
    when.until = spanEnd(spanText, when.due, now);
    if (when.until) when.spanDays = Math.round((startOfDay(when.until) - startOfDay(when.due)) / 864e5) + 1;
  }
  return when;
}

function taskReminder(task, now) {
  const { probe, title } = task;
  if (!title || approxClockOf(probe)) return null;
  const when = taskWhen(task, now);
  if (!when || when.coarse) return null;
  if (when.span && period.isNamed(when.span.kind) && !dayNamed(probe) && !wholeSpanSaid(when.span, probe)) return null;
  const r = mkReminder(title, when.due, when.until, when.deadline ? ddl.fields(when.deadline) : null);
  r.clocked = !!when.clock;
  return r;
}

/** 一条语义和时间均明确的事项候选；真正写入由服务端负责。 */
function reminderOf(text, now) {
  const n = now ? new Date(now) : new Date();
  const tasks = timedTasks(text, n);
  return tasks.length === 1 ? taskReminder(tasks[0], n) : null;
}

/**
 * 这句话里"哪一天"那几个字，别的都不要。
 *
 * 多句合并时只该把日期借给下一句，不能把上一句整句带下去——
 * 「明早九点交报告，下午三点去体检」整句一带，"下午"就被算到"九点"头上，
 * 体检跑到 21:00 去了。所以只取日期片段，钟点和动作都留在原地。
 *
 * "下周三"会被 DAY 拆成"下周"和"周三"两段，重叠的片段合起来才是完整日期。
 */
function dayPhraseOf(text) {
  const t = String(text || '');
  if (!t) return '';
  /*
   * 逐字试，而不是一遍全局 exec。
   * 全局扫"下周三"只会吃到"下周"就往后走了（"周三"的"周"被跳过），
   * 而粘在起点上的逐个试法能同时拿到"下周"(0) 和"周三"(1)，合起来才是完整日期。
   */
  const one = new RegExp('(?:' + agenda.DAY.source + ')', 'y');
  const spans = [];
  for (let i = 0; i < t.length; i++) {
    one.lastIndex = i;
    const m = one.exec(t);
    if (m && m[0]) spans.push([i, i + m[0].length]);
  }
  let best = '';
  let cur = null;
  for (const s of spans) {
    if (!cur) cur = [s[0], s[1]];
    else if (s[0] <= cur[1]) cur[1] = Math.max(cur[1], s[1]);
    else {
      if (cur[1] - cur[0] > best.length) best = t.slice(cur[0], cur[1]);
      cur = [s[0], s[1]];
    }
  }
  if (cur && cur[1] - cur[0] > best.length) best = t.slice(cur[0], cur[1]);
  return best;
}

/** 分清事项、起点和附属于它的跨度；下一项只可承接明确的日期。 */
function timedTasks(text, now) {
  const t = String(text || '');
  const { clauses } = agenda.analyze(t);
  const isTail = clauses.map(x => !x.asking && !x.negated && !x.past && !x.reported
    && (durationOnly(x.text) || END_ONLY.test(x.text)));
  const isTask = clauses.map((x, i) => !isTail[i] && !DOC_OBJECT.test(x.text)
    && (x.time || x.demand || !TASK_CONTINUATION.test(x.text)) && agenda.taskSignal(x, t));
  const cueAt = i => {
    const x = clauses[i];
    return x && !isTail[i] && !x.asking && !x.past && agenda.timeCue(x.text) ? x : null;
  };
  const wants = (s, cue) => !!cue && (
    (!agenda.TIME.test(s) && !clockOf(s))
    || (!agenda.DAY.test(s) && agenda.DAY.test(cue.text) && !parseWhenBase(s, now)?.soft)
    || (!clockOf(s) && !agenda.DAY.test(cue.text) && !ddl.detect(s, now))
  );
  const taken = new Set();
  const tasks = [];
  let carry = '';
  for (const [i, x] of clauses.entries()) {
    if (!isTask[i]) continue;
    const c = x.text;
    const before = !taken.has(i - 1) && wants(c, cueAt(i - 1)) ? cueAt(i - 1) : null;
    const first = before ? before.text + '，' + c : c;
    const possibleAfter = cueAt(i + 1);
    // 夹在两个事项之间的纯时间优先给需要它的后一项。
    const after = wants(first, possibleAfter) && !(isTask[i + 2] && wants(clauses[i + 2].text, possibleAfter))
      ? possibleAfter : null;
    const fragment = after ? first + '，' + after.text : first;
    const own = parseWhen(fragment, now);
    const hasDay = agenda.DAY.test(fragment) || !!domOf(fragment);
    const probe = carry && !hasDay && !own?.soft && !own?.deadline ? carry + '，' + fragment : fragment;
    const when = probe === fragment ? own : parseWhen(probe, now);
    if (!when?.due) continue;
    const title = fillArtifact(taskTitleOf(c), c, clauses[i - (before ? 2 : 1)]?.text, before).slice(0, 20);
    if (!title) continue;
    if (before) taken.add(i - 1);
    if (after) taken.add(i + 1);
    const tail = [];
    for (let j = i + (after ? 2 : 1); isTail[j]; j++) tail.push(clauses[j].text);
    tasks.push({
      probe, titleText: c, title, spanText: [probe, ...tail].join('，'),
      review: x.review && !x.demand && !x.intent && !x.event
    });
    if (hasDay) {
      carry = when.soft || when.deadline || when.span || rangeOf(fragment, now) ? ''
        : `${when.due.getMonth() + 1}月${when.due.getDate()}日`;
    }
  }
  return tasks;
}

/** 一句话可能有多件事，各自对表；精确候选最多两条。 */
function remindersOf(text, now) {
  const n = now ? new Date(now) : new Date();
  const out = [];
  for (const task of timedTasks(text, n)) {
    const r = taskReminder(task, n);
    if (r && !out.some(x => x.title === r.title && x.dueAt === r.dueAt)) out.push(r);
    if (out.length >= 2) break;
  }
  return out;
}

/**
 * 近失：本地闸门没认成日程，但这句"有时间、有钟点、有标题"，
 * 很可能是词表没收进去的一件真事（"明天下午四点半竞赛闭幕式"）。
 * 返回 { when, title } 交给上层，让模型判断"是不是事"，或退一步问用户。
 * 只在"钟点明确"时才报：光说个"下午"太模糊，交给原来的"几点"那一问去接。
 */
function nearMiss(text, now) {
  const t = String(text || '');
  if (!t) return null;
  /*
   * 问句、撤销、改期都不算"漏认的日程"。
   *
   * 「明天下午三点有空吗」——时间有、钟点有，可它是在打听；
   * 交给近失兜底，模型答一句"不是事"，接着就要问他"这件事要记进
   * 日历吗？（12月7日 15:00 · 空吗）"，标题还是从问句里剩下来的碎字。
   * 这类话各有各的去处（问答、纠正、改期），漏认也不该在这儿补。
   */
  if (/[?？]/.test(t) || /[吗呢]\s*[。.!！]?\s*$/.test(t)) return null;
  if (/取消|撤掉|删掉|不用了|改到|改成|改在|挪到|推迟|提前/.test(t)) return null;
  const n = now ? new Date(now) : new Date();
  const when = parseWhen(t, n);
  if (!when || !when.due || when.coarse || !when.clock) return null;
  const title = taskTitleOf(t);
  if (!title) return null;
  // 标题只剩问句尾巴（"空吗""会取消了吗"）：那不是一个事项的名字
  if (/[吗呢]$/.test(title) || /^(?:空|有空|怎么样|如何|行不行|好不好)$/.test(title)) return null;
  if (remindersOf(t, n).length > 0) return null;
  return { when, title };
}

/**
 * 记下日程那句话的开头。生活 / 健康 / 社交（kind.toneOf）放软，其余照旧"记下了：…"。
 *   soft   —— 像熟人应一声，不念回执
 *   steady —— 探病、手术、葬礼这类：话少、平稳，不带"行，"这种轻快的开头
 */
function lineHead(tone, whenText, title, compact) {
  if (tone === 'steady') return compact ? `${whenText}，${title}，也记着。` : `${whenText}，${title}。我记着。`;
  if (tone === 'soft') return compact ? `${whenText}，${title}，也记上了。` : `行，${whenText}，${title}。`;
  return `记下了：${whenText} · ${title}。`;
}

/**
 * 记下一条日程时说的那句话（本地引擎与文档分支共用）。
 * st：档案，用来认他改过的类别。
 * tone：同一句里有几件事时由调用方整批判好再传（kind.toneOf）；不传就只看这一条。
 */
function reminderLine(rem, when, now, eph, compact, st, tone) {
  if (!rem) return '';
  const due = when || new Date(rem.dueAt);
  const span = spanDaysOf(rem) > 1 && rem.untilAt;
  if (eph) {
    return `听见了：${rem.allDay ? fmtDayWord(due, now) + ' 全天' : fmtDue(due, now)} · ${rem.title}。不过这一轮本子合着，到点不会响——要真提醒，关掉旁路再登记一次。`;
  }
  if (tone === undefined) tone = kindKit.toneOf([rem], st ? { clues: st.clues, hints: st.catHints } : undefined);
  /*
   * 期限（"下周一之前""月底前"）：日历上是整天，响在截止那天晚上八点。
   * 只说"周一 20:00"会让他以为那是个钟点上的事，得把"全天 + 到点提你"说清。
   */
  if (rem.allDay) {
    const n2 = now ? new Date(now) : new Date();
    let line = lineHead(tone, `${fmtDayWord(due, n2)} 全天`, rem.title, compact);
    if (compact) return line;
    const late = due.getTime() - n2.getTime() < 2 * 3600 * 1000;
    if (late) return line + '八点已经过了，我这就提你一次。';
    return line + `截止那天晚上八点我提你一次${rem.deadline ? '（你说的「' + rem.deadline + '」）' : ''}。`;
  }
  /*
   * 一段事不能只说"从九点开始"：那听起来只响了开头这一下。
   * 把"到哪天、一共几天"一起说出来，日历上也才有后面那几天。
   */
  if (span) {
    const sp = spanPhrase(rem, now, !!rem.clocked);
    let line = lineHead(tone, sp.line, rem.title, compact);
    if (compact) return line;
    line += rem.clocked
      ? `开始前我会先提你一次；这几天在日历上是连着的一段，中途不再逐天吵你。`
      : `这段没有钟点，我按开始那天 09:00 提你一次——想换成几点，跟我说一句就成。`;
    return line;
  }
  let line = lineHead(tone, fmtDue(due, now), rem.title, compact);
  // 一句话里第二件事只在后面补一句短的：同一段模板话说两遍，像复读机
  if (compact) return line;
  // 沉重的事（探病、手术、葬礼）不摆交付物，只说会提
  if (tone === 'steady') return line + '到点我提你一声。';
  const tpl = rem.payload || pickTemplate(rem);
  /*
   * 交付物是按这件事本身拆的（lib/plan.js），所以这里照着它自己的小标题
   * 说一句就行——比笼统的"我会给你一份清单"更像真的收到了东西。
   */
  const secs = ((tpl && tpl.sections) || []).map(x => String(x.heading || '').trim()).filter(Boolean);
  if (secs.length) {
    line += '到点我把「' + String(tpl.title || '它的做法').slice(0, 18) + '」摆出来——'
      + secs.slice(0, 2).join('、') + '，都按这件事排好了。';
  } else {
    line += '到点我把它拆成能动手的几步，摆在盒子盖上。';
  }
  return line;
}

/** 「这条已经在记事簿里了」——他让再记一遍，其实上一轮就记上了 */
function alreadyLine(rem, now) {
  const due = new Date(rem.dueAt);
  const head = spanDaysOf(rem) > 1 && rem.untilAt
    ? spanPhrase(rem, now, !!rem.clocked).line
    : fmtDue(due, now);
  return `这条已经在记事簿里了：${head} · ${rem.title}。到点会响，不用再记一遍。`;
}

/** 合并两组线索：按"维度+标题"去重，先出现的优先 */
/**
 * 改口这条线索挂进本轮结果。
 *
 * 两件事：
 *   1) 同一句里被规则拆歪的先摘掉（"不熬夜了"不该还写"作息偏晚"）；
 *   2) 新取值写进去，并带上"从哪条改过来"（replaces / supersedes）——
 *      落库由 store.mergeClue 做，它会把旧账标成被改口，而不是删掉。
 * 如果拆词已经写出了同一个取值（"研究生在读"），就不再添一条，只补元信息。
 */
function withConflict(clues, prof, text) {
  if (!prof) return clues;
  const kept = cf.pruneTurnClues(prof, clues);
  const mine = cf.clueFor(prof, text);
  const norm = s => String(s || '').replace(/\s/g, '');
  const same = kept.find(c => c.dim === mine.dim && norm(c.title) === norm(mine.title));
  if (same) {
    if (!same.detail) same.detail = mine.detail;
    Object.assign(same, { replaces: mine.replaces, supersedes: mine.supersedes, slot: mine.slot, value: mine.value });
    return kept;
  }
  return kept.concat([mine]).slice(0, 7);
}

function mergeClues(primary, secondary) {
  const out = [];
  const seen = new Set();
  const covered = new Set((primary || []).map(c => c.dim));
  for (const c of (primary || [])) {
    const key = c.dim + '|' + String(c.title || '').replace(/\s/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  // 拆词引擎已经在某个维度给出结论时，词典规则就不在同一个维度上再补一条，
  // 否则「同济在校」「同济在读」「同济大学在读」会一起挤进档案
  for (const c of (secondary || [])) {
    if (covered.has(c.dim)) continue;
    const key = c.dim + '|' + String(c.title || '').replace(/\s/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out.slice(0, 7);
}

/**
 * 档案里已经确认过的事：同话题的重复推断不再往档案里塞。
 *
 * 推理层已经挡过一轮（reason.isKnown），但词典规则（extractClues）
 * 不知道这件事——它会照着"上海"再写一条"在上海活动"补回来。
 * 这里是最后一道：把被确认条目盖住的那些滤掉，顺手记下话题名，
 * 落库时给原条加一次印证（可信度涨，条数不变）。
 */
function dropKnown(clues, state) {
  const known = ((state && state.clues) || []).filter(c => c && !c.supersededAt && topic.confirmed(c));
  if (!known.length) return { clues: clues || [], keys: [] };
  const out = [];
  const keys = [];
  for (const c of (clues || [])) {
    const hit = known.find(k => topic.coveredBy(k, c));
    if (hit) {
      const key = topic.of(hit).key;
      if (key && !key.startsWith('title:')) keys.push(key);
      continue;
    }
    out.push(c);
  }
  return { clues: out, keys };
}

/** 把"拆词 + 合流"说成一句人话（侦探碎念，不是念报告） */
function describeKeywords(rs) {
  const kws = rs.keywords || [];
  // 深层结论里可能多带一个句式词（"甜的"不算关键词，但确实在推），
  // 报数得和后面那句对得上，否则"拆成 2 个词"紧接着列了 3 个
  const top = (rs.deep || []).slice().sort((a, b) => (b.depth - a.depth) || (b.confidence - a.confidence))[0];
  const past = new Set((top && top.past) || []);
  let words = kws.map(k => k.word);
  if (top) words = words.concat((top.words || []).filter(w => !past.has(w) && !words.includes(w)));
  if (words.length < 2) return '';
  /*
   * 拆词是心里的手续，不说给他听。
   * "这话我拆成 2 个词：周末、爬山"——把他的一句话当成样本在念，
   * 模型那边早就不许这么说了，本地引擎这句也得跟上。
   */
  if (top) return '';   // 深层那条由 deepLine 说，不必先报数
  const best = (rs.cross || []).slice().sort((a, b) => b.confidence - a.confidence)[0];
  return best ? `这几处放一起看：${best.title}。` : '';
}

/**
 * 深层结论说成一句话：几个词放一起 → 会怎样 → 下一步做什么
 * 只取最深的那条：三条一起念，用户只记住"信息很多"。
 */
function deepLine(rs) {
  const d = (rs.deep || []).slice().sort((a, b) =>
    (b.depth - a.depth) || (Number(b.usesPast) - Number(a.usesPast)) || (b.confidence - a.confidence))[0];
  if (!d || !d.title) return '';
  const quote = ws => (ws || []).slice(0, 3).map(w => `「${w}」`).join('');
  const head = (d.past && d.past.length)
    ? `你之前说过${quote(d.past)}，跟这句连起来看：`
    : `这几件不是并列的——${quote(d.words)}放一起看：`;
  const tail = d.next ? d.next + '。' : '';
  return head + d.title + '。' + tail;
}

function respond(text, state, opt) {
  const now = (opt && opt.now) ? new Date(opt.now) : new Date();
  // 旁路模式：本子合着。话照说，但不能说"我记下了"
  const eph = !!(opt && opt.eph);
  const contextual = eph ? text : ((opt && opt.agendaText) || agenda.contextFor(text, state.messages));
  const pointing = contextual !== text && contextual.includes('｜') && agenda.POINT_BACK.test(text);
  const agendaText = pointing ? contextual.split('｜')[0] : contextual;
  const mealFollow = contextual !== text && !contextual.includes('｜');
  // 服务端生成正文时不预报登记结果；保存成功后才把正式回执接进去。
  const deferred = !!(opt && opt.deferAgenda);
  // 没有模型时也得听得出是哪一档：口吻跟着新建时选的风格走
  const me = persona.normalize(state.persona || {});
  const tone = persona.localTone(me.style);
  const say = s => eph ? String(s)
    .replace(/记下了：/g, '听见了：')
    .replace(/记下了。/g, '听见了。')
    .replace(/我记下了/g, '我听见了')
    .replace(/我记住了/g, '我听见了')
    .replace(/留在笔记里，后面会用上/g, '先放在这一轮里')
    : String(s);

  // 这一句的情绪读数由服务端先算好递进来（没有模型时更要靠它）
  const moodRead = (opt && opt.mood && opt.mood.hit) ? opt.mood : null;
  const care = moodRead ? moodKit.local(moodRead, state, { tone }) : null;

  /*
   * 危机先于一切：不做文档、不记日程、不拆词、不归档线索。
   * 这一刻他要的是有人接住，不是一份分析报告；把"想死"写进档案更是二次伤害。
   */
  if (moodRead && moodRead.crisis.hit) {
    return {
      text: care.text,
      clues: [],
      reminders: [],
      mood: '危险',
      summary: moodRead.crisis.subject === 'other' ? '他在替身边的人担心，先给他能用的求助路径。' : '他需要的是有人接住，不是分析。',
      reasoning: { keywords: [], branches: [], cross: [], probe: null }
    };
  }

  /*
   * 他要的是一句人话（「你不问问我哪天体测吗？我很伤心，你不关心我」）：
   * 别再顺着情绪递建议、更别去外面查——先认一句，再把他要问的那句问出来。
   * 这句里要是还带着别的事（"…明天九点还要交报告"），照记，别被这一层吞掉。
   */
  const asking = careKit.read(text);
  /*
   * 他这句其实在交代安排（「明天下午两点陪我去医院复查」）：让日程那条路说话。
   * 这一层只在他"没说出具体要问什么"的时候才接管；一旦真有件事、有钟点，
   * 用一句"是我没接住"顶掉会显得答非所问——该记的照样记，但不该拿这句开场。
   */
  const agendaWins = asking.hit && !asking.ask && remindersOf(agendaText, now).length > 0;
  if (asking.hit && !agendaWins) {
    /*
     * 问出口的那件事得挂起来：他下一句"下周三"，不能落到"记下了"却什么都没记。
     * 只挂"日子还没给"的那种——他要问的是"哪天"，不是"几点"。
     */
    const careTitle = asking.dateish ? careKit.titleOf(asking) : '';
    const pend = (!eph && careTitle) ? {
      need: 'clock',
      care: true,
      title: careTitle,
      dueAt: null,
      day: '',
      part: '',
      src: text.slice(0, 160),
      question: asking.ask
    } : null;
    return {
      text: say(careKit.line(asking, { tone })),
      clues: [],
      reminders: eph ? [] : remindersOf(agendaText, now),
      pending: pend,
      mood: (moodRead && moodRead.label) || '低落',
      summary: asking.ask ? '他要的是被问一句，不是被安排：先认，再问。' : '他要的是有人接住，先认一句。',
      reasoning: { keywords: [], branches: [], cross: [], probe: null }
    };
  }

  /*
   * 主动服务：他说"心情不太好"，档案里记着「嗜甜」「在上海」——
   * 那就别只回一句"会好起来的"，把上海几家甜的、带人均的摆出来。
   *
   * 只在档案接得上时才有（proactive 自己会把关：什么线索都没有就返回 null，
   * 那时候还是走原来那句人话）。它替代 mood 那段泛关怀，不是叠在上面——
   * 一段"你不该吃甜的"加一段"去吃甜的吧"，听着像两个人在说话。
   */
  const chain = (opt && opt.chain && typeof opt.chain === 'object') ? opt.chain : null;
  // 有上游决策时，null 也表示明确不推；正文、卡片不再各算一次。
  const push = (!eph && !chain?.note)
    ? (opt && Object.hasOwn(opt, 'push') ? opt.push : (chain?.hit || proactive.build(state, { text, mood: moodRead, now })))
    : null;
  /*
   * 递完这一件，接着追问下一件："要不要我给你几首舒缓的、网易云上能直接听的？"
   * 这一句只问一件事；链上没有了就不问，别拿"还要别的吗"凑热闹。
   */
  /*
   * 他叫停了推送：这一轮只收一句，别再补"记下了""再给我两句"——那是另开一段话题。
   * "够了""不用了"这种独词句，即使链已经递完也照收：它本身就是在收线。
   */
  const stopWord = !chain && offer.stop(text) && /^(?:够了|够啦|不用了|不用啦|别推了|别推荐了|别再推|到此为止|先不用|先这样|打住|不要了|算了)$/.test(String(text).trim().replace(/[。！!~～…\s，,]/g, ''));
  const closing = !!(chain && chain.note) || stopWord;
  const chainAsk = (chain && chain.ask && push) ? chain.ask : '';
  const pushText = push ? (proactive.line(push, { tone }) + (chainAsk ? '\n' + chainAsk : '')) : '';
  /*
   * 强推送：档案里真有东西接上（口味+城市、作息、最近要交的事）。
   * 这种值得占掉 mood 那段泛关怀——"你不该吃甜的"和"去吃甜的吧"不能同时说。
   *
   * 弱推送：手上没有线索，只能给通用做法（"今天降一档""先砍到三件"）。
   * 这种不抢情绪文案，也不往"情绪 + 记事"那种两段式里挤——
   * 他只是累，不是来要一份降载方案的；真说了要交什么，那是另一回事。
   */
  const pushStrong = !!push && !push.weak;
  /*
   * 这一轮在"接人"（情绪接住了 / 递了东西上去）。
   * 接人的时候不追问、不念"记下了"、不摆拆词——那几件事会把这口气打断。
   */
  const touching = !!care || !!push;

  /*
   * 一句话可能同时是三件事：情绪、日程、还要一份文档。
   * 以前这里是 if/else 串起来的，谁先命中谁就把后面的吞掉——
   * 「今天好累，明天九点还要交报告」只剩下安慰，日程永远记不上。
   * 现在按"并列"处理：先接情绪，再记日程，再交文档，一件都不许盖掉另一件。
   */
  const careText = (pushStrong || !care) ? '' : care.text;
  let rems = remindersOf(agendaText, now);
  // 指代时只对上一件事判重，不拿记事簿里任意最近的一条顶上去。
  const existing = pointing && rems.length === 1
    ? agenda.findDup(rems[0], state.reminders, now) : null;
  const wasThere = existing?.kind === 'skip';
  if (wasThere) rems = [existing.item];
  const rem = rems[0];
  /*
   * 时间只到"明天""今天下午""两天后"这一级：不猜。
   * 编一个 9:00 落库，到点一响就是在替他说一个他没说的时间——
   * 先把日子和事情挂起来，问一句几点，他答了再落库。
   */
  /*
   * 改口：这句说的和档案里记的对不上（同维度、同话题、取值互斥）。
   * 认出来就要说——它是猜的，猜错了不吭声，人就以为它记对了。
   * 旁路里不算：本子合着的时候本来就没在看他。
   */
  const prof = eph ? null : cf.detect(text, state, now);

  /*
   * 「我最近改成十一点就睡了」说的是作息，不是一件要办的事。
   * 这句里的"十一点"是睡点，不是日程钟点——真要从里面抠出一条"今天 11:00 睡觉"，
   * 到点一响就成了替他排了一天。除非他明说"提醒我/叫我"。
   */
  const profHabit = !!prof && prof.slot === 'sleep' && !/提醒|叫我|闹钟|记得/.test(text);
  if (profHabit) rems = [];

  const ask = rems.length ? null : clockAsk(agendaText, now);

  const docText = planner.docRequest(text, state, now);
  if (docText) {
    const rs0 = reason.reason(text, state, { noPast: eph });
    const tn0 = kindKit.toneOf(rems, { clues: state.clues, hints: state.catHints });
    const lines = deferred ? [] : rems.map(r => reminderLine(r, new Date(r.dueAt), now, eph, false, state, tn0));
    const mine0 = dropKnown(withConflict(mergeClues(rs0.clues, extractClues(text)), prof, text), state);
    return {
      text: [pushStrong ? pushText : '', careText, prof ? prof.line : '', lines].flat().concat([docText]).filter(Boolean).join('\n\n'),
      clues: mine0.clues,
      reminders: eph ? [] : rems,
      mood: '',
      summary: '按你登记的事排了一份，能直接用',
      reasoning: rs0,
      conflict: prof,
      corroborate: Array.from(new Set([...(rs0.corroborated || []), ...mine0.keys])),
      push: push ? push.key : null
    };
  }

  const rs = reason.reason(text, state, { noPast: eph });
  const knownDrop = dropKnown(withConflict(mergeClues(rs.clues, extractClues(text)), prof, text), state);
  const clues = knownDrop.clues;
  const when = rem ? new Date(rem.dueAt) : whenOf(agendaText, now);
  // 日程使用补齐后的本轮指令，画像仍然只看原话。
  const wantsReminder = !profHabit && agenda.wantsReminder(agendaText);
  const reminders = [];
  const parts = [];
  let pending = null;
  let askText = '';

  // 情绪先落：他说的第一件事是"我今天很难受"，第二件才是"明天要交报告"。
  // 顺序反过来，就成了"活我记下了，情绪你自己消化"。
  // 主动服务这一段自带"接住他"的那一句，所以它比 careText 还靠前；
  // 两者不会同时出现（有推送时 careText 是空的）。
  if (pushStrong) parts.push(pushText);
  if (careText) parts.push(careText);

  // 改口跟着落：先承认"跟你之前不一样"，再问哪个算——这是它该说的话，
  // 不能藏在"记下了"后面糊过去。
  if (prof) parts.push(prof.line);

  if (rems.length) {
    if (!eph) reminders.push(...rems);
    if (!deferred) {
      if (wasThere) parts.push(alreadyLine(rems[0], now));
      else {
        // 同一句里几件事一起判口气：只有全在生活/健康/社交里才放软
        const tn = kindKit.toneOf(rems, { clues: state.clues, hints: state.catHints });
        rems.forEach((r, i) => parts.push(reminderLine(r, new Date(r.dueAt), now, eph, i > 0, state, tn)));
      }
    }
    /*
     * 同一条消息里还有一件只说得出哪天的事：接一句问它几点。
     * 落了库的那件照旧，问的这件挂起来——他答一句就补进日历。
     */
    if (!eph) {
      const left = leftAsk(text, rems, now);
      if (left) { pending = left; askText = left.question; }
    }
  } else if (ask) {
    /*
     * 这句话里自己就带着"还没定"：「明天开会，具体时间还没定」
     * 不用再问一遍，直接按整天记着，只进日历。
     *
     * 但"起止都说了"是另一回事：「下周三到周五出差」「25号开始写论文，要写三天」——
     * 这是一段有头有尾的事。以前也按占位记着、不响铃，于是日历上标了一片、
     * 到日子却没有一句提醒。现在落成会响的那条：开始那一刻响一次，
     * 终点记进 untilAt，日历把整段连着标出来。
     */
    const wholeSpan = !!ask.whole && !!ask.span;
    if (!eph && wholeSpan && !looksVague(text)) {
      const r = spanReminder(ask, now);
      if (r) {
        reminders.push(r);
        if (!deferred) {
          parts.push(reminderLine(r, new Date(r.dueAt), now, eph, false, state));
          // 一段事已经开始了（今天说今天开始）：提醒里带一句，别让他以为记漏了
          if (new Date(r.dueAt).getTime() < now.getTime()) {
            parts.push('这段其实已经开始了——我先记着，剩下几天也算在内。');
          }
        }
        pending = null;
      }
    } else {
      const vague = (!eph && (mealFollow || looksVague(agendaText) || ask.whole))
        ? vagueOf(mealFollow ? Object.assign({}, ask, { pinnedDay: true, src: text }) : ask, now) : null;
      if (vague) {
        reminders.push(vague.reminder);
        if (!deferred) parts.push(vague.line);
        pending = vague.follow;
      } else if (eph) {
        // 旁路里不登日程，问"几点"也没有意义——说清楚这句听到了、但不会响
        parts.push(`听见了：${ask.day}${ask.part || ''} · ${ask.title}。这一轮本子合着，不登日程——要真记，关掉旁路再说一次。`);
      } else {
        // 问句放到最后：先说听完的那半句，再要时间，顺序才不会像在催他
        askText = ask.question;
        pending = ask;
      }
    }
  } else if (wantsReminder && when && !taskTitleOf(text)) {
    // 知道什么时候、但没说做什么：把时间先挂住，别让他再说一遍日子
    // 「下周」这种只知道哪一段的，说"12/1"反而像替他定了日子——按段说
    const dayWord = when.span ? when.span.label : fmtDayWord(when.due, now);
    const line = eph
      ? dayWord + '，要做什么？'
      : dayWord + '，我记住了。要做什么？';
    parts.push(line);
    if (!eph && when.due) {
      pending = {
        need: 'task',
        title: '',
        dueAt: when.due.toISOString(),
        day: dayWord,
        src: text.slice(0, 160),
        question: line
      };
    }
  } else if (wantsReminder && !when) {
    /*
     * "提醒我充饭卡"——事有了，时间没给。
     *
     * 以前只回一句"时间我还没抓准"，这一问不落地：他下一句"下周一之前"
     * 到这儿就成了没头的一句话，事也跟着丢了。现在把这条挂起来，
     * 下一句给时间（哪怕是期限）就能接上。
     */
    const title0 = taskTitleOf(text);
    const ask0 = '时间我还没抓准——说个具体的点？比如"明晚九点"，或者一个期限（"下周一之前"）。';
    parts.push(ask0);
    if (!eph && title0) {
      pending = {
        need: 'clock',
        title: title0.slice(0, 20),
        dueAt: null,
        day: '',
        part: '',
        src: text.slice(0, 160),
        question: ask0
      };
    }
  }

  // 拆词与合流：让用户看得见"一句话被拆成了几条推理"
  // 情绪重的时候不摆推理——"我给你拆了三个词"是在把他当样本，不是在听他说话
  const kwLine = describeKeywords(rs);
  if (kwLine && !(touching && (!moodRead || moodRead.level !== 'light'))) parts.push(kwLine);

  // 深层：几条线并起来才看得出的那一层，附一句"下一步"。
  // 情绪重的时候不摆——他现在要的是被接住，不是"我给你推了一层"。
  const deepText = deepLine(rs);
  if (deepText && !touching) parts.push(deepText);

  /*
   * 他这句可能是在问：「我明天有安排吗」「这周还剩几件」。
   * 这类问题档案里就有答案，先照着答；答不了的再走下面的闲聊分支。
   * （ask 在函数里 require：ask.js 顶部要 offline，写在文件头上会转在一个圈里。）
   */
  const qa = (!wantsReminder && !touching && !askText && !eph)
    ? require('./ask').turn(text, state, now)
    : null;
  if (qa) parts.push(qa.line);

  /*
   * 弱推送垫在最后：这一轮没有更要紧的事（没记日程、没改口、没补时间），
   * 才把"今天降一档"这种通用做法递上去。否则那几件事才是他等的那句。
   */
  if (!pushStrong && pushText && !rems.length && !prof && !askText && !qa) parts.push(pushText);

  // 非日程场景的常规回应（情绪的接话已经在前面统一放过了，这里不再重复）
  // 改口时也不再补"记下了"：那两句会抢同一个位置，而且"记下了"会让
  // "改哪一条"这件更要紧的事显得可有可无。
  // 兜底那一格自己已经问过话了？问过就不再叠一张追问卡（两拨问题压过去最劝退）
  let followTook = false;
  if (!wantsReminder && !touching && !askText && !qa && !prof && !closing) {
    const best = (rs.cross || []).slice().sort((a, b) => b.confidence - a.confidence)[0];
    if (moodRead && moodRead.positive) {
      parts.push(moodKit.positiveLine(moodRead));
    } else if (/甜食|甜品|蛋糕|奶茶|布丁|马卡龙/.test(text)) {
      // 只有知道他人在上海时才报上海的店，否则报一堆外地店名只会浪费他的时间
      const known = reason.readKnown(state);
      const city = known.city || (/上海/.test(text) ? '上海' : '');
      if (city === '上海') {
        parts.push('嗜甜这条我记下了。上海这边：蔡嘉的拿破仑（建国西路，人均 80—120）、Mvuke Tokyo 的布丁（静安嘉里，单个 30 上下）、虹口糕团的双酿团（5—10 元，早上最全）。');
      } else if (city) {
        parts.push(`嗜甜这条我记下了。${city}的店我手上没有成规模的样本，先按人均给你三档：30 以下看本地老店，50 上下看独立烘焙，100 以上再谈环境。`);
      }
    } else if (/论文|开题|答辩|文献/.test(text) && !kwLine) {
      parts.push('论文的话别从第一章写起。先摆骨架：绪论（背景→问题→意义）／综述（按方法族分类）／方法（总框架图先行）／实验（数据集+基线+消融）／结论。格式按 GB/T 7714，图表题注位置最容易扣分。');
    } else if (!deepText && /头疼|头痛|失眠|睡不着|胃疼|颈椎|腰疼|感冒|发烧|不舒服/.test(text)) {
      parts.push('这条先记在身体那一栏。别急着找原因——今晚把睡点往前挪半小时，比任何分析都管用。');
    } else if (!deepText && /累|疲惫|撑不住|压力|焦虑|emo|烦/.test(text)) {
      parts.push('听起来今天电量不高。要不先只留一件必做的事，其余我替你压到明天早上再提。');
    } else if (/你好|在吗|你是谁|hi|hello|嗨/i.test(text)) {
      const alias = me.name === persona.DEFAULT_NAME ? '（Sherlot）' : '';
      parts.push(`我在。${me.name}${alias}，一个记事兼侦探的小盒。${eph ? '说吧，什么事——这一轮本子合着。' : '说吧，要记什么。'}`);
    } else if (!kwLine) {
      /*
       * 这一句没拆出新东西时，以前回的是「记下了。再给我两句，我好知道你是哪种人。」——
       * 等于把人拦在门外先自报家门。他说「刚看完一部电影」想聊的是电影，
       * 回一句"你多说两句"只换来一句"你在说什么"。现在看着那句话里的东西接过去
       * （lib/follow.js）：是电影就问哪部、给同路子的；认不出话题，就用句子里那个实词接住。
       *
       * 剩下"记下了 + 一条明确的"那条回执：只在真记了东西（置信度够高）时才说，
       * 否则宁可顺着话题聊，也不拿一张收货单糊过去。
       */
      const f = eph ? null : follow.reply(text, state, { now, mood: moodRead });
      const mine = clues.slice().sort((a, b) => (b.confidence || 0) - (a.confidence || 0))[0];
      const topical = !!(f && f.id !== 'generic' && f.id !== 'hollow');
      if (f && (topical || !(mine && mine.confidence >= 0.8))) {
        parts.push(f.line);
        followTook = !!f.asked;
      } else if (mine && mine.confidence >= 0.8) {
        parts.push('记下了。' + mine.title + '——这条我留在笔记里，后面会用上。');
      }
    }
  }

  // 追问：问一句能换来一份具体东西，才问。正在接情绪的时候不追问——
  // 他刚说"撑不住了"，你转头问"哪个方向"，那口气就断了。
  // 刚登记完一件日程也不追问：他已经把话说清楚了，先把这件事办完。
  // 改口时不再另挂追问：同一口气里已经问过"是这阵子变了，还是我记岔了"，
  // 再追一句"哪个方向"，就是两拨问题一起压过去。
  if (rs.probe && rs.probe.question && !touching && !reminders.length && !askText && !prof && !followTook) parts.push(rs.probe.question);

  // 要时间的那句放最后：别的都说完了，再请他补一个点
  if (askText) parts.push(askText);

  const mood = moodRead ? moodRead.label : ((MOODS.find(m => m.re.test(text)) || {}).m || '');
  const bestCross = (rs.cross || []).slice().sort((a, b) => b.confidence - a.confidence)[0];
  const topDeep = (rs.deep || []).slice().sort((a, b) => (b.depth - a.depth) || (b.confidence - a.confidence))[0];
  const summary = topDeep
    ? `${topDeep.words.slice(0, 3).join('×')} → ${topDeep.title}`
    : bestCross
      ? `${bestCross.words.join('×')} → ${bestCross.title}`
      : (clues.length
        ? `新归档 ${clues.length} 条线索，${clues[0].title}是最硬的一条。`
        : (mood ? `此刻情绪：${mood}。` : '这一句信息量不大，先搁着。'));

  // 收尾句跟着风格走：简洁那档宁可不说，深度那档留一句"下一步"
  const pool = tone.asides.filter(Boolean);
  const aside = pool.length ? pool[Math.floor(Math.random() * pool.length)] : '';
  // 三五句挤成一段会糊成一团，分成段落更好读；严谨/深度两档本来就有层次，一律分段
  // 深层那句单独成段：它和"拆了几个词"是两层意思，挤成一行会糊
  // 接情绪和记事必须分段：挤在一行会读成"安慰完顺手记一笔"，两件事都轻了
  const joiner = (tone.paragraphs || parts.length >= 3 || deepText || pushText || careText || reminders.length) ? '\n\n' : ' ';
  // 正在追问时不要再说"记下了"，那是两句话抢一个位置；旁路里也不要收尾句
  // 刚顺着他那句话问了一句，就别再缀"就这些。"——问句后面跟一句收尾，像自己把话掐了
  const wantTail = !eph && !rs.probe && !followTook && !touching && !askText && !pending && !prof
    && parts.length <= 2 && !!aside && Math.random() <= (tone.quietTail ? 0.2 : 0.55);
  const tail = wantTail ? ' ' + aside : '';
  // 他叫停了推送：收一句就够，别在这句后面又递东西
  const chainNote = (chain && chain.note) ? chain.note : (stopWord ? '行，那就到这儿。' : '');
  const joined = parts.map(say).join(joiner) + tail;
  const body = chainNote ? (joined ? joined + joiner + chainNote : chainNote) : joined;

  return {
    text: body, clues, reminders, pending, mood, summary,
    // 被"已经确认过"挡下的推断：交给落库那边记一次印证，不新增条目
    corroborate: Array.from(new Set([...(rs.corroborated || []), ...knownDrop.keys])),
    reasoning: rs, conflict: prof, push: push ? push.key : null
  };
}

module.exports = {
  respond, parseWhen, fmtDue, fmtDayWord, clockOf, clockAsk, resolvePending, mkReminder, auditWhen,
  spanOf, domOf, spanAsk, resolveDay, vagueOf, looksVague, spanWord, rangeOf, partOf, approxClockOf, dayFromAnswer,
  relWindow, spanHead, fuzzyWindowOf,
  durationOf, endDayOf, pairEndOf, spanEnd, spanDaysOf, tailFor, spanReminder, spanPhrase, dayNamed,
  VAGUE_ANSWER,
  extractClues, pickTemplate, describeKeywords, deepLine, mergeClues,
  taskTitleOf, reminderOf, remindersOf, timedTasks, reminderLine, alreadyLine, nearMiss,
  plan
};
