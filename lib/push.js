'use strict';
/**
 * 个性化推送：它主动找你，但每次都有理由
 *
 * 四条规则：
 *   临期    —— 日程快到点了，提前 45 分钟说一句，并带上"你现在的状态"
 *   深夜    —— 有熬夜/睡眠不足的线索，23 点后劝一次
 *   早间    —— 上午给今天的安排，附一句画像相关的提醒
 *   召回    —— 三天没说话，档案落灰，挑一条最有用的推论当钩子
 *
 * 纪律：同一条不重复打扰（冷却），每天最多 3 条，临期那条不受次数限制。
 */

const serve = require('./serve');
const agenda = require('./agenda');
const kind = require('./kind');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const COOLDOWN = {
  due: 12 * HOUR,     // 同一个日程只提醒一次（key 里带日程 id）
  night: 20 * HOUR,   // 每晚一次
  morning: 16 * HOUR, // 每天一次
  stale: 3 * DAY,
  action: 10 * HOUR
};

const DAILY_CAP = 3;

function dayKey(d) {
  const t = d || new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
function hhmm(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '待定';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function minText(ms) {
  const m = Math.round(ms / MIN);
  if (m < 60) return m + ' 分钟';
  return Math.floor(m / 60) + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '');
}

/**
 * 生活 / 健康 / 社交那一条"临期"推送的正文。
 * soft：像熟人带一句；steady（探病、手术、葬礼）：只说钟点，不加别的。
 * hint 是画像相关的那一句小提醒，steady 不带——那种时候不该顺手塞建议。
 */
function softDueBody(r, tone, hint) {
  if (r.allDay) return `「${r.title}」今天要办，别忘了${tone === 'soft' && hint ? '。' + hint : '。'}`;
  const when = Number(r.leadMinutes) > 0 ? `${hhmm(r.dueAt)}，${agenda.leadText(r.leadMinutes)}先跟你说一声` : `${hhmm(r.dueAt)}了`;
  if (tone === 'steady') return `${when}。`;
  return `${when}${hint ? '。' + hint : '。'}`;
}

/** 这个 key 现在能不能发 */
function canFire(state, key, cooldown, now) {
  const log = state.pushLog || {};
  const last = log[key] ? new Date(log[key]).getTime() : 0;
  if (!last) return true;
  return (now.getTime() - last) >= cooldown;
}

function firedToday(state, now) {
  const dk = dayKey(now);
  return (state.pushes || []).filter(p => dayKey(new Date(p.at)) === dk && p.kind !== 'due').length;
}

/**
 * 只算不发：返回此刻该推的候选（已按冷却与上限过滤）
 * @param {object} state
 * @param {Date} now
 */
function evaluate(state, now) {
  const t = now || new Date();
  const out = [];
  const reminders = (state.reminders || []).filter(r => !r.done && r.dueAt);

  // 1. 临期（不受每日上限约束：这是正事）
  //    看的是"该提醒的时刻"而不是事项时间——用户说了提前一天，就不该在到点前 45 分钟才喊
  for (const r of reminders) {
    if (r.firedAt) continue;
    const at = agenda.notifyAt(r);
    if (at == null) continue;
    const left = at - t.getTime();
    if (left <= 0 || left > 45 * MIN) continue;
    const key = 'due:' + r.id;
    if (!canFire(state, key, COOLDOWN.due, t)) continue;
    const hint = topHint(state, t, r);
    // 生活 / 健康 / 社交放软：别念"今天就到期了""到点"这种公事腔；沉重的事话少。其余类别照旧。
    const tone = kind.toneOf([r], { clues: state.clues, hints: state.catHints });
    /*
     * 期限（"下周一之前"）到点这一条：说的不是"八点有件事"，是"今天就是截止日"。
     * 照普通日程那样写"20:00 的事"，等于把整天的事压成一个钟点。
     */
    const body = tone
      ? softDueBody(r, tone, hint)
      : r.allDay
      ? `「${r.title}」今天就到期了（你说的「${r.deadline || '期限'}」），还没弄就现在动${hint ? '。' + hint : '。'}`
      : (Number(r.leadMinutes) > 0
        ? `${hhmm(r.dueAt)} 的事，${agenda.leadText(r.leadMinutes)}提醒你${hint ? '。' + hint : '。'}`
        : `${hhmm(r.dueAt)} 到点${hint ? '。' + hint : '。'}`);
    out.push({
      key, kind: 'due', level: 2, refId: r.id,
      title: `${r.title} · 还有 ${minText(left)}`,
      body,
      actions: [{ label: '打开记事簿', kind: 'view', value: 'notes' }]
    });
  }

  // 2. 深夜
  const hour = t.getHours();
  const nightAct = serve.actions(state, t).find(a => a.key === 'night-owl');
  if (nightAct && (hour >= 23 || hour < 2)) {
    const key = 'night:' + dayKey(t);
    if (canFire(state, key, COOLDOWN.night, t)) {
      out.push({
        key, kind: 'night', level: 1,
        title: nightAct.title, body: nightAct.detail,
        actions: [{ label: '知道了，去睡', kind: 'dismiss' }]
      });
    }
  }

  // 3. 早间简报
  if (hour >= 7 && hour < 10) {
    const key = 'morning:' + dayKey(t);
    const today = reminders.filter(r => {
      const d = new Date(r.dueAt);
      return !isNaN(d) && dayKey(d) === dayKey(t);
    });
    if (today.length && canFire(state, key, COOLDOWN.morning, t)) {
      // 待定的那条只说"全天"，不写 00:00——它本来就没有钟点
      const list = today.slice(0, 3).map(r => (r.vague || r.allDay ? '全天 ' : hhmm(r.dueAt) + ' ') + r.title).join('；');
      const hint = topHint(state, t, today[0]);
      out.push({
        key, kind: 'morning', level: 1,
        title: '今天的事',
        body: `${list}${hint ? '。' + hint : '。'}`,
        actions: [{ label: '看看记事簿', kind: 'view', value: 'notes' }]
      });
    }
  }

  // 4. 召回（三天没说话）
  const lastUser = (state.messages || []).filter(m => m.role === 'user').slice(-1)[0];
  const lastAt = lastUser ? new Date(lastUser.at).getTime() : 0;
  if (lastAt && t.getTime() - lastAt > 3 * DAY) {
    const key = 'stale';
    if (canFire(state, key, COOLDOWN.stale, t)) {
      const act = serve.actions(state, t)[0];
      out.push({
        key, kind: 'stale', level: 0,
        title: '档案落灰了',
        body: (act ? act.title + '——' + act.detail : '你上次说的话我还留着。') + ' 要不要接着说？',
        actions: [{ label: '说两句', kind: 'focus' }]
      });
    }
  }

  // 每日上限：正事除外
  const used = firedToday(state, t);
  const room = Math.max(0, DAILY_CAP - used);
  let casual = 0;
  return out.filter(p => {
    if (p.kind === 'due') return true;
    casual++;
    return casual <= room;
  });
}

/** 挑一句和这条日程有关的画像提醒 */
function topHint(state, now, reminder) {
  // 改口过的旧账不再拿来提醒：「你熬夜」这话，他上次已经说"现在不熬了"
  const clues = (state.clues || []).filter(c => !c.supersededAt)
    .slice().sort((a, b) => b.confidence - a.confidence);
  const text = String((reminder && reminder.title) || '');
  const pick = (re) => clues.find(c => re.test(c.title + ' ' + (c.detail || '')));
  if (/报告|论文|方案|稿|PPT|ppt/.test(text)) {
    const c = pick(/熬夜|夜型|睡点|睡眠不足/);
    if (c) return `你${c.title}，先把骨架搭完就停，别一次写完`;
    const b = pick(/预算|平价/);
    if (b) return '要查资料我可以先搜一轮，省你点时间';
  }
  if (/吃|饭|奶茶|甜品/.test(text)) {
    const c = pick(/嗜甜|口味|甜/);
    if (c) return '要地方的话我按你的口味报几个，带人均';
  }
  const h = pick(/头痛|负荷|睡眠不足/);
  if (h && now.getHours() >= 20) return '你这两天身体在抗议，别拖到太晚';
  return '';
}

module.exports = { evaluate, canFire, dayKey, DAILY_CAP, COOLDOWN };
