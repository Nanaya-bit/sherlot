'use strict';
/**
 * 落库前的最后一道对表：模型给的时间，得对得上他原话。
 *
 * 模型偶尔会把「下午三点」写成 03:00、「今晚八点」落到 08:00、
 * 把「明天」算成今天，反过来也会把「今天」算成明天——到点一响就是假的，
 * 日历上那一格也是假的。也可能他根本没说几点，模型自己替他挑了个 9:00：
 * 那不是记错时间，是记了一个他没说过的时刻。
 *
 * 原话就在手边，本地解析器逐字读它，比模型稳。所以落库前对一次表：
 *   对得上     原样放行
 *   读出了钟点 用本地的（fix）
 *   只读出哪天 按那天占位、不响铃，等他自己给钟点（vague）
 *
 * 这一段以前写在 server.js 里（auditReminderTime），改成流式回传时丢了，
 * 于是「今天下午去体检」被记成第二天 09:00 也能落库——他嘴上说的是今天，
 * 日历上却是明天。现在挪成独立模块，规则只此一份，也好单独验。
 */

const offline = require('./offline');
const agenda = require('./agenda');

/**
 * @param {{title?:string,dueAt?:string,vague?:boolean,untilAt?:string,allDay?:boolean,leadMinutes?:number|null,[k:string]:any}} r 模型给的候选
 * @param {string} text 他的原话
 * @param {Date|number} now 这一轮的"现在"
 * @param {(event:string,data:any)=>void} [send] 可选：要跟他说一声时用（只发 notice）
 * @returns 同形状的候选（可能被改写）
 */
function time(r, text, now, send) {
  if (!r || !text) return r;
  if (!r.vague && !r.dueAt) return r;
  let a = null;
  try { a = offline.auditWhen(text, r.title, r.dueAt, now || new Date()); }
  catch (e) { return r; }

  /*
   * 模型标成"待定"的（vague），本来整条都不该再验——占位不响铃，改它没意义。
   * 除非这句话是期限（"下周一之前"）：那是他要它响的全天，不是"等他说钟点"。
   * 模型判错了这一档，就按期限订正，别让一条死线安静地挂在日历上。
   */
  if (r.vague) {
    if (!(a && a.allDay)) return r;
    const to = a.dueAt || r.dueAt;
    if (!to) return r;
    // 这句里带着两件事、期限说的是另一件：日子对不上就不动这条
    if (r.dueAt && a.dueAt
      && new Date(r.dueAt).toDateString() !== new Date(a.dueAt).toDateString()) return r;
    return Object.assign({}, r, {
      dueAt: to, untilAt: null, vague: false,
      allDay: true, deadline: a.deadline || '全天',
      leadMinutes: 0, leadAsked: true
    });
  }

  if (!a || a.action === 'ok') {
    // 时间对得上，但"要写三天"这种尾巴模型常常漏——本地认出来了就补上
    const patch = {};
    if (a && a.untilAt && !r.untilAt) patch.untilAt = a.untilAt;
    /*
     * 期限（"下周一之前"）：模型可能正好写了 20:00，但不会标"整天"。
     * 这一档的三样（全天 / 期限原话 / 到点就提）本地补齐，别只改时间不改读法。
     */
    if (a && a.allDay && !r.allDay) {
      Object.assign(patch, { allDay: true, deadline: a.deadline || null, leadMinutes: 0, leadAsked: true });
    }
    return Object.keys(patch).length ? Object.assign({}, r, patch) : r;
  }

  if (a.action === 'fix') {
    const fixed = Object.assign({}, r, { dueAt: a.dueAt });
    if (a.allDay) {
      // 期限：整天的事，不留"到哪天结束"的尾巴，也不写某个钟点
      Object.assign(fixed, {
        allDay: true, deadline: a.deadline || null,
        leadMinutes: 0, leadAsked: true, vague: false, untilAt: null
      });
      return fixed;
    }
    // 跨天的事：本地认出了终点就用本地的；没认出就别动模型给的尾巴
    if (a.untilAt) fixed.untilAt = a.untilAt;
    // 尾巴跑到开头前面去了（改期改错了方向）：这条尾巴没有意义
    if (fixed.untilAt && new Date(fixed.untilAt).getTime() <= new Date(fixed.dueAt).getTime()) {
      delete fixed.untilAt;
    }
    return fixed;
  }

  /*
   * 「今天下午去体检」「明天交报告」——日子他给了，钟点他没给。
   * 按整天占住那一天：日历上落到他说的那天，到点不响铃，等他自己说"下午三点"。
   * 这一档要是原样放行，模型随手写的"第二天 09:00"就会变成真的日程。
   */
  if (!a.dueAt) return r;
  if (send) {
    send('notice', {
      text: '「' + String(r.title || '').slice(0, 20) + '」这句里没说几点，我先按整天记着，不响铃——想定几点，跟我说一声。'
    });
  }
  // 占位只在日历上占着：没有钟点就不该留交付物，也不该有提前量
  return Object.assign({}, r, {
    dueAt: a.dueAt,
    untilAt: null,
    vague: true,
    leadMinutes: null,
    leadAsked: true,
    payload: null,
    payloadStatus: 'idle'
  });
}

module.exports = { time };
