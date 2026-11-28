'use strict';
/**
 * 没接模型时，也要能把"写一份东西"这件事落到纸上
 *
 * 它不编内容：只用你登记过的日程、档案里最硬的那两条，加上一张时间表。
 * 该留空的地方明说"待填"，不假装已经写完了。
 */
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const MAKE = /做成|做一份|做一(个|张|份)|做个|生成|导出|整理成|整理一份|存成|存为|转成|来一份|出一份|写一(份|个)?|写个|拟一(份|个)?|列一(个|张|份)|列个|拉个|给我一(份|个)/;
const NOUN = /(计划|安排|规划|时间表|清单|提纲|报告|总结|复盘|方案|材料|周报|作息表|复习表)/;

function isDocRequest(text) {
  const t = String(text || '');
  return MAKE.test(t) && NOUN.test(t);
}

/** 从"写一份这周的复习计划"里抠出主题 */
function topicOf(text) {
  return String(text || '')
    .replace(/[，,；;]?\s*(学院|学校|院里|系里|导师|老师)(要求|规定|要|说)[^，。；]*/g, '')
    // 提醒词与时间不该进文档标题（"工科导论报告 明早九点提醒我交" → "工科导论报告"）
    .replace(/(帮我|请|麻烦|你|能不能|可以)?(提醒我|提醒一下|提醒|叫我|记得|别忘|不要忘)/g, '')
    .replace(/(大?后天|明天|明日|明早|明晚|今天|今晚|今日|今早|下周|这周|本周|周末|月底|月初)/g, '')
    .replace(/(凌晨|早上|早晨|清早|上午|中午|下午|傍晚|晚上|夜里|晚间)/g, '')
    .replace(/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(点|[:：])\s*(\d{1,2}|[一二两三四五六七八九十]{1,3}|半)?\s*(分|钟)?/g, '')
    .replace(/[，。！？、]/g, ' ')
    .replace(/(帮我|请|麻烦|你|能不能|可以)/g, '')
    .replace(/(做成|做一份|做个|做一(个|张|份)|生成|导出|整理成|存成|转成|来一份|出一份|写一(份|个)?|写个|拟一(份|个)?|列个|列一(个|张|份)|给我一(份|个))/g, '')
    .replace(/(word|docx|excel|xlsx|ppt|pptx|文档|表格|幻灯片|交给我|给我)/gi, '')
    .replace(/(这周|本周|这个月|本月|今天|明天|下周)/g, '')
    // 句尾那个"交/写/发"是动作，不是主题
    .replace(/\s*(要|得|需要|必须|打算|准备)?\s*(交|写|做|发)(给|掉)?\s*(我)?\s*$/, '')
    .replace(/^[的个把将拿\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
}

function fmtDay(iso) {
  const d = new Date(iso);
  if (!isFinite(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${WEEK[d.getDay()]} ${hh}:${mm}`;
}

/** 未来七天内该做的事 */
function upcoming(state, now) {
  const end = new Date(now.getTime() + 7 * 864e5);
  return (state.reminders || [])
    .filter(r => !r.done && r.dueAt)
    .filter(r => {
      const t = new Date(r.dueAt).getTime();
      return isFinite(t) && t >= now.getTime() - 3600e3 && t <= end.getTime();
    })
    .sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));
}

/** 最能说明"他是什么节奏"的一两条 */
function habits(state) {
  return (state.clues || [])
    .filter(c => c.dim !== 'environment' && !c.supersededAt)
    .slice()
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 2);
}

function planDoc(text, state, now) {
  const t = String(text || '');
  const topic = topicOf(t) || '这周的事';
  const list = upcoming(state, now);
  const hs = habits(state);
  const nightOwl = (state.clues || [])
    .some(c => !c.supersededAt && /熬夜|夜型|睡点/.test(c.title + (c.detail || '')));
  const out = [];

  out.push('## 一、先定主线');
  if (list.length) {
    out.push(`这周登记在册的有 ${list.length} 件，按时间排是这个顺序：`);
    list.slice(0, 6).forEach(r => out.push(`- **${fmtDay(r.dueAt)}** · ${r.title}`));
    out.push(list.length > 1
      ? `其余的事都往这 ${list.length} 件上靠：先把有明确时间的守住，剩下的再谈。`
      : '就这一件，先把它拆成今天就能动的第一步。');
  } else {
    out.push(`「${topic}」目前没有登记过具体时间，所以先把范围收窄到本周。`);
    out.push('- 先写清楚这周必须交出去的东西是哪一件');
    out.push('- 再写清楚哪一件是可以往后挪的');
  }

  out.push('## 二、每天的时间块');
  out.push('| 时段 | 干什么 | 时长 |');
  out.push('|---|---|---|');
  out.push(`| ${nightOwl ? '9:30-11:30' : '8:30-11:00'} | 最费脑子那件（写、算、推） | 150 分钟 |`);
  out.push('| 14:00-16:00 | 事务性的活（改格式、回消息、整理材料） | 120 分钟 |');
  out.push(`| ${nightOwl ? '21:00-22:00' : '20:00-21:00'} | 收尾：今天的缺口记下来，明天补 | 60 分钟 |`);
  out.push(nightOwl
    ? '把重活放上午——档案里你熬夜不止一次，晚上的效率是靠硬撑换来的。'
    : '上午那两个小时别用来回消息，那是一天里最贵的一段。');

  out.push('## 三、容易翻车的地方');
  out.push(`1. **别把「${topic}」留到最后一天**——留到最后的活，质量一定打对折`);
  out.push('2. 一次只推进一件，同时开三条线等于三条都没动');
  if (hs.length) out.push(`3. 你自己说过「${hs[0].title}」，排计划时把它当已知条件，别当意志力问题`);

  out.push('> 排得再细，只要第一天没动，整张表就是废纸。今天先做 25 分钟。');
  return out.join('\n');
}

function outlineDoc(text, state) {
  const topic = topicOf(text) || '这份材料';
  const out = [];
  out.push('## 一、骨架');
  out.push(`「${topic}」按四段走，先搭框再填肉：`);
  out.push('- **背景与问题**：这件事为什么现在要做，一句话说清');
  out.push('- **现状**：三条能查到出处的事实，别写感受');
  out.push('- **判断**：从上面三条里推出的一到两句结论');
  out.push('- **怎么做**：具体到谁、什么时候、做到什么程度');
  out.push('## 二、每段写多少');
  out.push('| 部分 | 篇幅 | 卡住时怎么办 |');
  out.push('|---|---|---|');
  out.push('| 背景 | 150 字以内 | 先写"如果不做会怎样" |');
  out.push('| 现状 | 一半篇幅 | 数据没到手就先留空，标上待补 |');
  out.push('| 判断 | 100 字 | 只写一条，别贪多 |');
  out.push('| 怎么做 | 200 字 | 写成动作，不写口号 |');
  out.push('## 三、待填');
  out.push('- 数据来源：待填（统计局/年报/访谈，选一个）');
  out.push('- 时间节点：待填');
  out.push('> 骨架先立住，写不下去的地方留着空——空着比写废话强。');
  return out.join('\n');
}

function reviewDoc(text, state, now) {
  const topic = topicOf(text) || '这段时间';
  const done = (state.reminders || []).filter(r => r.done).slice(-5);
  const out = [];
  out.push('## 一、做成了什么');
  if (done.length) {
    done.forEach(r => out.push(`- ${r.title}`));
  } else {
    out.push('- 待填：这周真正交出去的东西（一件就够）');
  }
  out.push('## 二、卡在哪儿');
  out.push('- 待填：哪一步花了远超预期的时间');
  out.push('- 待填：哪个决定事后看是错的');
  out.push('## 三、下次改一处');
  const hs = habits(state);
  out.push(hs.length
    ? `只改一处：跟「${hs[0].title}」有关的那个习惯。改多了等于没改。`
    : '只改一处，写具体：不是"更自律"，而是"晚上十一点关掉编译器"。');
  out.push(`> 复盘不是给自己记账，是给「${topic}」找出一个能改的螺丝。`);
  return out.join('\n');
}

/**
 * 这句话要一份文档吗？要就给正文，不要就返回 null
 * @returns {string|null}
 */
function docRequest(text, state, now) {
  const t = String(text || '');
  if (!isDocRequest(t)) return null;
  const clock = now || new Date();
  if (/复盘|总结|回顾|周报/.test(t)) return reviewDoc(t, state, clock);
  if (/提纲|报告|方案|材料|申请|论文/.test(t)) return outlineDoc(t, state);
  return planDoc(t, state, clock);
}

module.exports = { docRequest, isDocRequest, topicOf, planDoc, outlineDoc, reviewDoc };
