'use strict';
/**
 * 把"我读到你是谁"翻译成"所以我现在能为你做什么"
 *
 * 两条出口：
 *   feedback() —— 每条消息都给一段反馈：读到了什么（1~2 条）+ 因此做了什么
 *   actions()  —— 把还躺着的推论变成具体动作，供推送、右栏、提示词使用
 *
 * 原则：只从已有线索里取，不新造判断；说不出动作就不说。
 */

const DIM_ACTION = {
  identity: '按你的身份给对应的模板',
  location: '按你所在的城市给本地信息',
  health: '把今天的负荷降一档',
  routine: '把睡点往前挪半小时',
  interest: '按你的口味给具体去处',
  finance: '给预算内的替代方案',
  skill: '按你手上的工具给能跑的方案',
  social: '把人际那部分安排进去',
  personality: '换个你更能接受的说话方式',
  environment: '照顾你机器的实际情况'
};

const DIM_LABEL = {
  identity: '身份', location: '地理', health: '身体', personality: '情绪',
  interest: '口味', routine: '作息', social: '关系', skill: '技能', finance: '消费', environment: '设备'
};

function pct(c) { return Math.round((Number(c) || 0) * 100) + '%'; }

/** 从这一轮的推理结果里挑出最值得说的一两条 */
function readPoints(analysis, limit) {
  const a = analysis || {};
  const out = [];
  for (const c of (a.cross || [])) {
    out.push({ title: c.title, dim: c.dim, confidence: c.confidence, kind: 'cross' });
  }
  for (const b of (a.branches || [])) {
    if (out.length >= (limit || 2)) break;
    if (out.some(x => x.title === b.title)) continue;
    out.push({ title: b.title, dim: b.dim, confidence: b.confidence, kind: 'branch' });
  }
  return out.sort((x, y) => (y.confidence || 0) - (x.confidence || 0)).slice(0, limit || 2);
}

/**
 * 每条消息的反馈：我读到了什么 → 所以我做了什么
 * @returns {{read:Array, used:Array, line:string}}
 */
function feedback(ctx) {
  const read = readPoints(ctx.analysis, 2);
  const used = [];
  const file = ctx.file && ctx.file.ok ? ctx.file : null;

  // 做成文件这件事最实在，放第一个
  for (const d of (ctx.docs || [])) {
    used.push('做了一份《' + d.name + '》' + (d.opened ? '，用 ' + (d.app || d.label) + ' 打开了' : ''));
  }
  for (const r of (ctx.toolResults || [])) {
    if (!r.ok) continue;
    if (r.tool === 'web_search') used.push('联网查了「' + (r.data.query || '') + '」');
    else used.push(r.label || r.tool);
  }
  if (ctx.payload) used.push('给了一份「' + (ctx.payload.title || '交付物') + '」');
  if (ctx.probe && ctx.probe.question) used.push('问了一句，换一份更对口的东西');
  if (file && !used.length) used.push('拿它当这轮对话的底稿');

  if (!used.length) {
    const dims = Array.from(new Set(read.map(r => r.dim))).slice(0, 2);
    for (const d of dims) {
      const act = DIM_ACTION[d];
      if (act) used.push(act);
    }
  }
  if (!read.length && !used.length && !file) return null;

  const readLine = read.map(r => `${r.title} ${pct(r.confidence)}`).join(' · ');
  const fileLine = file ? `《${file.name}》${file.chars} 字` : '';
  const readText = [fileLine, readLine].filter(Boolean).join(' · ');
  // 有成果文件时它自己就够说明问题了，不再堆别的
  const pick = (ctx.docs && ctx.docs.length) ? used.slice(0, 1) : used.slice(0, 2);
  const useLine = pick.join('；');
  return {
    read,
    used: pick,
    line: (readText ? '读到：' + readText : '') + (useLine ? (readText ? '  →  ' : '') + '用上：' + useLine : '')
  };
}

/**
 * 现在还躺着没被用上的推论，能变成什么动作
 * @returns {Array<{key,title,detail,dim,confidence}>}
 */
function actions(state, now) {
  const t = now || new Date();
  const hour = t.getHours();
  // 改口过的旧账不再当"现在的他"来推销（"你熬夜，早点睡"会被当场打回去）
  const clues = (state.clues || []).filter(c => !c.supersededAt)
    .slice().sort((a, b) => b.confidence - a.confidence);
  const byDim = (dim) => clues.filter(c => c.dim === dim);
  const out = [];
  const add = (a) => { if (!out.some(x => x.key === a.key)) out.push(a); };

  // 作息/身体：时间越晚越该说
  const night = byDim('routine').concat(byDim('health'))
    .find(c => /熬夜|夜型|睡点|睡眠不足/.test(c.title + c.detail));
  if (night && (hour >= 22 || hour < 2)) {
    add({
      key: 'night-owl', dim: 'routine', confidence: night.confidence,
      title: '该关机了',
      detail: `你${night.title}（${pct(night.confidence)}）。现在 ${String(hour).padStart(2, '0')} 点，再撑下去明天会更钝——今晚先睡，剩下的明天早上半小时能补回来。`
    });
  }

  // 身体负荷：白天提醒减载
  const load = byDim('health').find(c => /头痛|负荷|睡眠不足|紧张/.test(c.title + c.detail));
  if (load && hour >= 9 && hour < 20) {
    add({
      key: 'load-break', dim: 'health', confidence: load.confidence,
      title: '起身走两分钟',
      detail: `档案里写着「${load.title}」（${pct(load.confidence)}）。这一小时起来倒杯水，比硬扛有用。`
    });
  }

  // 预算：给平价替代
  const budget = byDim('finance').find(c => /预算|平价|贵|敏感/.test(c.title + c.detail));
  if (budget) {
    add({
      key: 'budget-swap', dim: 'finance', confidence: budget.confidence,
      title: '按你的预算来',
      detail: `你说过「${budget.title}」。要推荐什么，我先按不超过人均 50 的档位挑，不合适你再抬价。`,
      prompt: '按我的预算，给我几个这个价位里靠谱的选择'
    });
  }

  // 身份：手上还有活儿
  const idc = byDim('identity')[0];
  const pending = (state.reminders || []).filter(r => !r.done && r.dueAt);
  if (idc && pending.length) {
    add({
      key: 'identity-template', dim: 'identity', confidence: idc.confidence,
      title: '按你的身份准备',
      detail: `你是「${idc.title}」，还有 ${pending[0].title} 要交。要模板直接说，我按你的身份给。`,
      prompt: '按我的身份，把接下来要做的事排一下'
    });
  }

  // 口味：周末或傍晚给去处
  const taste = byDim('interest')[0];
  if (taste && (hour >= 15 || t.getDay() === 0 || t.getDay() === 6)) {
    add({
      key: 'taste-pick', dim: 'interest', confidence: taste.confidence,
      title: '想吃点什么',
      detail: `我记得你「${taste.title}」。要的话我按你所在城市报几个地方，带人均。`,
      prompt: '按我的口味推荐几个地方，要带人均'
    });
  }

  return out.slice(0, 3);
}

/** 给提示词的摘要：别让模型把画像当摆设 */
function digest(state, now) {
  const acts = actions(state, now);
  if (!acts.length) return '';
  return acts.map(a => `- ${a.title}：${a.detail}`).join('\n');
}

module.exports = { feedback, actions, digest, readPoints, DIM_ACTION, DIM_LABEL };
