'use strict';
/**
 * 演示档案的种子数据 —— 一个虚构的人，不是你的真档案
 *
 * 为什么要有这一份：
 *   路演时投屏的是「一个具体的人」的档案，不是开发者自己的 92 条线索。
 *   真实档案里有你的学校、作息、情绪原话，一条都不该出现在大屏上。
 *
 * 这里只用 store 的公开写入接口，不手搓 state.json——
 * 字段怎么长、什么时候 flush，都由 store 说了算，换版本也不会写出坏档案。
 */

const DEMO_USER = '林沐';
const DEMO_CLAUSES = [
  {
    dim: 'identity', kind: 'fact', confidence: 0.92,
    title: '同济大学 · 经管研二',
    detail: '上海杨浦 · 学制两年半 · 明年六月毕业',
    quote: '我在同济读研，最近在赶调研报告',
    reasoning: '学校词（同济）+ 学历词（研二）+ 专业方向词（经管）三路合流',
    keyword: '同济', crossWords: ['同济', '读研', '经管']
  },
  {
    dim: 'location', kind: 'fact', confidence: 0.88,
    title: '上海 · 杨浦',
    detail: '活动半径五公里 · 校门口地铁 10 号线',
    quote: '学校在杨浦，平时活动半径就五公里',
    reasoning: '地名 + 通勤描述，判断为常驻地点而非路过',
    keyword: '杨浦', crossWords: ['杨浦', '五公里']
  },
  {
    dim: 'interest', kind: 'inference', confidence: 0.72,
    title: '区域经济与产业政策',
    detail: '最近在读上海国际经济中心相关规划',
    quote: '最近在看上海国际经济中心的那份规划',
    reasoning: '「规划」「经济中心」两个领域词同时出现，推断为当前关注方向',
    keyword: '经济中心', crossWords: ['规划', '经济']
  },
  {
    dim: 'skill', kind: 'inference', confidence: 0.8,
    title: '长文档 · 学院格式',
    detail: '调研报告八千字 · 要脚注与图表编号',
    quote: '下周三要交一份调研报告，得按学院格式',
    reasoning: '产出物（调研报告）+ 格式要求，推断为可复用的写作场景',
    keyword: '调研报告', crossWords: ['八千字', '学院格式']
  },
  {
    dim: 'routine', kind: 'inference', confidence: 0.7,
    title: '晚睡 · 一点以后',
    detail: '靠咖啡顶上午 · 周末补觉',
    quote: '昨晚改到两点，早上靠咖啡顶着',
    reasoning: '时间词（两点）+ 补救行为（咖啡）指向作息后移',
    keyword: '两点', crossWords: ['咖啡', '熬夜']
  },
  {
    dim: 'social', kind: 'inference', confidence: 0.74,
    title: '导师 · 周三组会',
    detail: '每周三下午汇报进度 · 导师催得紧',
    quote: '周三组会要汇报进度，导师上周已经问过一次了',
    reasoning: '角色词（导师）+ 周期词（每周三），推断为固定日程',
    keyword: '组会', crossWords: ['导师', '周三']
  },
  {
    dim: 'interest', kind: 'fact', confidence: 0.65,
    title: '手冲咖啡 · 不加糖',
    detail: '楼下那家手冲偏贵 · 一周两三次',
    quote: '楼下那家手冲还行，就是有点贵',
    reasoning: '口味词 + 频次，记成偏好而不是消费能力',
    keyword: '手冲', crossWords: ['咖啡', '不加糖']
  }
];

const DEMO_MOODS = [
  {
    label: '疲惫', id: 'tired', level: 'light', valence: -0.4, intensity: 0.45,
    about: ['学业'], need: 'listen', quote: '这两天都在改', daysAgo: 2
  },
  {
    label: '焦虑', id: 'anxious', level: 'clear', valence: -0.6, intensity: 0.62,
    about: ['学业', '睡眠'], need: 'solve', quote: '一到 deadline 就静不下心', daysAgo: 1
  },
  {
    label: '期待', id: 'hopeful', level: 'light', valence: 0.5, intensity: 0.4,
    about: ['学业'], need: 'listen', quote: '写完这版想出去走走', hoursAgo: 3
  }
];

/** 本地时间 hh:mm，dayOffset 天以后 */
function atClock(hour, minute, dayOffset) {
  const d = new Date();
  d.setDate(d.getDate() + (dayOffset || 0));
  d.setHours(hour, minute, 0, 0);
  return d;
}

/**
 * 铺一份演示档案。调用前必须已经把 SHERLOT_DATA 指到演示目录。
 * 重复调用不会叠数据——调用方负责只在空目录时调它。
 */
function seed(store) {
  store.run(store.DEFAULT_ID, () => {
    // 演示里她叫林沐；助手仍是默认的夏洛特
    store.setPersona(store.DEFAULT_ID, { gender: 'female', style: 'concise', userName: DEMO_USER });

    for (const c of DEMO_CLAUSES) {
      store.mergeClue({
        dim: c.dim, kind: c.kind, title: c.title, detail: c.detail,
        confidence: c.confidence, evidence: c.quote, reasoning: c.reasoning,
        keyword: c.keyword, crossWords: c.crossWords, source: 'demo'
      });
    }

    // 三天前的那一轮：一句话进来，它拆词、追问、把骨架铺开
    const m1 = store.addMessage({
      role: 'user',
      content: '下周三要交一份上海市国际经济中心建设调研报告，学院要求八千字，还要脚注'
    });
    m1.at = new Date(Date.now() - 3 * 864e5).toISOString();

    const m2 = store.addMessage({
      role: 'sherlot',
      content: '这话我拆成三个词：`上海市` 是地点、`经济` 是领域、`调研报告` 是产出物。\n\n'
        + '三条线指到一处——在上海读经管，正在写一份要交给学院的长文档。那我不问你「要不要模板」了，直接给：\n\n'
        + '**今晚三个小时这样切**\n'
        + '1. 前 40 分钟：只列三级标题，不写句子。八千年字最后卡住，多半是结构没定。\n'
        + '2. 中间 90 分钟：把「上海国际经济中心」拆成三条论据，每条配一个可查的数据源。\n'
        + '3. 最后 50 分钟：写引言和结论。这两节最后写，反而最快。\n\n'
        + '脚注和图表编号学院有硬要求，模板里已经排好了，你只管往里填。'
    });
    m2.at = new Date(Date.now() - 3 * 864e5 + 4000).toISOString();

    // 昨晚那一轮：它没有继续讲报告，先接住人
    const m3 = store.addMessage({ role: 'user', content: '昨晚改到两点，今天脑子是糊的' });
    m3.at = new Date(Date.now() - 1 * 864e5).toISOString();

    const m4 = store.addMessage({
      role: 'sherlot',
      content: '先别硬撑。脑子糊的时候写出来的句子，明天还得重写一遍，不如现在少写一点。\n\n'
        + '今晚只做一件事：把第一节的三条论据列出来，不写成段。二十分钟够了，剩下的时间留给睡觉。\n\n'
        + '咖啡放到上午喝，下午那杯换成水——你上周也是这么顶过来的，第二天更难受。'
    });
    m4.at = new Date(Date.now() - 1 * 864e5 + 5000).toISOString();

    for (const m of DEMO_MOODS) {
      const at = m.daysAgo
        ? new Date(Date.now() - m.daysAgo * 864e5).toISOString()
        : new Date(Date.now() - (m.hoursAgo || 0) * 3600e3).toISOString();
      store.addMood({
        at, label: m.label, id: m.id, level: m.level, valence: m.valence,
        intensity: m.intensity, about: m.about, need: m.need,
        subject: 'self', crisis: false, quote: m.quote, hit: true
      });
    }

    // 今天晚上的真日程：路演时它已经在档案里，不用现场等
    let due = atClock(21, 0, 0);
    if (due.getTime() <= Date.now()) due = atClock(21, 0, 1);
    store.addReminder({
      title: '交调研报告初稿',
      detail: '学院系统 23:59 截止 · 提前两小时定稿留出打印时间',
      dueAt: due.toISOString(),
      leadMinutes: 60,
      source: 'demo'
    }, { dedupe: false });

    let meeting = atClock(14, 0, 1);
    if (meeting.getTime() <= Date.now()) meeting = atClock(14, 0, 2);
    store.addReminder({
      title: '周三组会汇报进度',
      detail: '带三页纸：已完成、卡在哪、下周计划',
      dueAt: meeting.toISOString(),
      leadMinutes: 30,
      source: 'demo'
    }, { dedupe: false });

    store.flush();
  });
}

module.exports = { seed, DEMO_USER, DEMO_CLAUSES, DEMO_MOODS, atClock };
