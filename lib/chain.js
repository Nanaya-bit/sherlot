'use strict';
/**
 * Sherlot · 推理链（多词联合 / 多跳 / 跨轮复用）
 *
 * reason.js 的交叉印证是"两两配对"：A+B 指向同一个结论。
 * 但一句话里往往有三四件事，而且它们不是并列关系，是因果链：
 *
 *   「明天要交调研报告，昨晚三点睡，今天头疼」
 *     时间压力 + 入睡时间 + 身体负荷
 *       → 截止在拿睡眠垫付（1 跳）
 *         → 最后那段一定重写（2 跳，附带代价和下一步）
 *
 * 这个模块做三件 reason.js 做不到的事：
 *   1) 多词联合：三个以上词、同类多个词（头疼 + 胃疼）一起算，不再"每类只取第一个"；
 *   2) 多跳：上一跳的结论可以变成下一跳的前提（derived atom），最多三跳；
 *   3) 跨轮复用：档案里已有的线索（旧词）和新这句话（新词）一起参与推导。
 *
 * 设计红线（和 reason.js 一致，且更严）：
 *   · 每条结论都能回指到用户真说过的字，或档案里真记过的一条；
 *   · 只做"多词合流"能站住的推断，单词不推——那是 reason.js 的支路，不是这里；
 *   · 结论必须是"预测 / 代价 / 约束 / 下一步"，不是把词复述一遍。
 *     复述式的结论在这里叫 surface，会被 deepEnough() 挡在深层之外。
 */

const schools = require('./schools');

const MAX_DEPTH = 3;      // 最多三跳：再深就是编故事
const MAX_DEEP = 3;       // 一轮最多三条深层结论
const PAST_DISCOUNT = 0.82; // 旧档案不是这句话说的，打个折
const NEW_DISCOUNT = 0.9;   // 同一句话里的词不完全独立，也打折

/* ═══════════════ 一、词 → 谓词 ═══════════════ */

/* 生活信号按 label 映射成谓词；一个词可以同时给出两个谓词
   （"内耗"既是具体情绪，也给 mood_load 计数） */
const HABIT = {
  '熬夜': ['late_night'],
  '早起': ['early'],
  '午休': ['nap'],
  '通勤': ['commute'],
  '职场节奏': ['overtime'],
  '运动': ['exercise'],
  '碎片内容': ['screen']
};

const TASTE = {
  '嗜甜': ['sugar'],
  '咖啡': ['caffeine'],
  '重口味': ['spicy'],
  '偏清淡': ['light'],
  '茶': ['tea'],
  '小动物': ['pet'],
  '游戏': ['gaming'],
  '二次元': ['anime'],
  '影音现场': ['streaming']
};

const TOOL = {
  'Python': ['stack'],
  'C/C++': ['stack'],
  '工程语言': ['stack'],
  '编程': ['coding'],
  '开发工具': ['ide'],
  '表格': ['spreadsheet'],
  '量化工具': ['stats_tool'],
  '视觉创作': ['design_tool'],
  '语言考试': ['english_test'],
  'AI 工具': ['ai_tool']
};

const MONEY = { '预算敏感': ['budget_tight'], '独立收支': ['rent'], '理财': ['invest'] };

const RELATION = {
  '合住': ['roommate'],
  '家人': ['family'],
  '伴侣': ['partner'],
  '职场关系': ['coworker'],
  '师门': ['mentor'],
  '朋友圈': ['bestie'],
  '有孩子': ['kids'],
  '婚恋压力': ['blind_date']
};

const MOOD = {
  '疲惫': ['tired', 'mood_load'],
  '紧绷': ['anxious', 'mood_load'],
  '烦躁': ['irritable', 'mood_load'],
  '低落': ['down', 'mood_load'],
  '状态好': ['good'],
  '内耗': ['drain', 'mood_load']
};

const JOB = {
  '技术岗': ['tech_job'],
  '业务岗': ['pm_job'],
  '教育从业': ['teacher_job'],
  '医疗从业': ['medic_job'],
  '设计岗': ['design_job'],
  '职能岗': ['finance_job'],
  '体制内': ['gov_job']
};

const PURSUIT = {
  '备考': ['exam'],
  '求职': ['jobhunt'],
  '体型管理': ['diet'],
  '补技能': ['upskill'],
  '硬截止': ['deadline'],
  '做自己的事': ['startup']
};

const TIME = {
  '深夜': ['late_night'],
  '清晨': ['early'],
  '周末': ['weekend'],
  '固定节律': ['daily']
};

const ROLE = {
  '有导师的科研身份': ['research_team'],
  '在科研团队里': ['research_team'],
  '正在求职或实习': ['jobhunt'],
  '职场人': ['workplace']
};

/**
 * 一个关键词能产出哪些谓词
 * @returns {Array<{pred:string, value?:*}>}
 */
function predsOfKeyword(kw) {
  if (!kw) return [];
  const m = kw.meta || {};
  const out = [];
  const push = (pred, value) => out.push({ pred, value: value === undefined ? kw.word : value });

  switch (kw.type) {
    case 'place':
      push('city', m.city || kw.word);
      if (m.tier === 1) push('tier1', m.city || kw.word);
      break;
    case 'institution':
      push('school', m.short || kw.word);
      push('student', m.short || kw.word);
      break;
    case 'domain':
      push('field', m.field || kw.word);
      if (m.faculty) push('faculty', m.faculty);
      break;
    case 'artifact':
      push('artifact', m.label || kw.word);
      if (m.kind) push('artifact_kind', m.kind);
      break;
    case 'topic':
      push('topic', m.label || kw.word);
      break;
    case 'role':
      for (const p of (ROLE[m.label] || [])) push(p);
      break;
    case 'edu':
      push('stage', m.label || kw.word);
      push('student');
      break;
    case 'body':
      // 每提到一个部位算一次负荷；两个部位同时出现才算"躯体化"
      push('body_load', m.label || kw.word);
      if (m.label === '入睡困难') push('sleep_trouble', kw.word);
      break;
    case 'habit':
      for (const p of (HABIT[m.label] || [])) push(p);
      break;
    case 'taste':
      for (const p of (TASTE[m.label] || [])) push(p);
      break;
    case 'tool':
      for (const p of (TOOL[m.label] || [])) push(p, p === 'stack' ? kw.word : undefined);
      break;
    case 'money':
      for (const p of (MONEY[m.label] || [])) push(p);
      break;
    case 'relation':
      for (const p of (RELATION[m.label] || [])) push(p);
      break;
    case 'mood':
      for (const p of (MOOD[m.label] || [])) push(p);
      break;
    case 'job':
      for (const p of (JOB[m.label] || [])) push(p);
      break;
    case 'pursuit':
      for (const p of (PURSUIT[m.label] || [])) push(p);
      break;
    case 'time':
      for (const p of (TIME[m.label] || [])) push(p);
      break;
    default:
      break;
  }
  return out;
}

/* ═══════════════ 二、把关键词变成原子 ═══════════════ */

/**
 * 原子：这条推理手里能攥住的一个事实
 * { pred, value, conf, src:'now'|'past', word, type, at?, clueId?, depth }
 * depth=0 是直接读到的；派生出来的原子 depth≥1
 */
function atomsOfKeywords(keywords, text) {
  const out = [];
  for (const kw of (keywords || [])) {
    const base = Number(kw.conf) || 0.6;
    for (const p of predsOfKeyword(kw)) {
      out.push({
        pred: p.pred,
        value: p.value,
        conf: base,
        src: 'now',
        word: kw.word,
        type: kw.type,
        depth: 0,
        text: String(text || '').slice(0, 40)
      });
    }
  }
  return out;
}

/* ── 句子里有、词表里没有的说法 ──
   词表是按"信号词"编的，但人不会照着词表说话。
   "明天要交"里没有"截止"两个字，"胃也不舒服"里"胃"和"不舒服"被"也"隔开，
   这些如果漏掉，多词联合就永远凑不齐三条线。这里用窄正则补上，
   宁可少补，不要宽到把"明天不用交"也算成截止。 */
const IMPLICIT = [
  {
    pred: 'deadline', conf: 0.6, negate: /不|没|别|无需|免/,
    re: /(明天|后天|今天|下周[一二三四五六日天]?|周[一二三四五六日天]|月底|周内)[^，。！？；]{0,6}(要|得|必须)?[^，。！？；]{0,4}(交|提交|完成|做完|答辩)/
  },
  {
    pred: 'deadline', conf: 0.55, negate: /不|没|别|无需|免/,
    re: /(要|得|必须)[^，。！？；]{0,4}(交|提交)(?!上去)/
  },
  {
    pred: 'body_load', conf: 0.6, compact: true, all: true,
    re: /(头|脑袋|胃|肚子|腰|颈椎|脖子|肩膀|眼睛|牙|喉咙)[^，。！？；]{0,4}(疼|痛|不舒服|难受|酸|胀)/
  },
  {
    pred: 'late_night', conf: 0.58,
    re: /(凌晨|两点|三点|四点|半夜)[^，。！？；]{0,3}(才睡|才躺下|还没睡)/
  },
  {
    pred: 'sugar', conf: 0.55,
    re: /(甜|糖|奶茶|蛋糕|冰淇淋|雪糕)/
  },
  {
    pred: 'late_night', conf: 0.52,
    re: /(晚上|夜里)[^，。！？；]{0,4}(睡不着|睡不好|躺不着)/
  }
];

/**
 * 从句式里补原子（不是关键词）
 * 只在同谓词、同词表面还没出现时补，避免"头疼"被数两次
 */
function atomsOfText(text) {
  const t = String(text || '');
  if (!t) return [];
  const out = [];
  for (const h of IMPLICIT) {
    // 身体部位要全收（头疼，胃也不舒服是两个部位，不是一个）
    const found = h.all ? Array.from(t.matchAll(new RegExp(h.re.source, 'g'))) : [t.match(h.re)].filter(Boolean);
    for (const m of found) {
      // "明天不用交"不是截止：命中片段里有否定词就不算
      if (h.negate && h.negate.test(m[0])) continue;
      const word = h.compact && m[2] ? m[1] + m[2] : m[0];
      out.push({ pred: h.pred, value: word, conf: h.conf, src: 'now', word, type: 'implicit', depth: 0, implicit: true });
    }
  }
  return out;
}

/* ── 旧档案：从已经记下的线索里认出谓词 ── */

const PAST_HINTS = [
  { pred: 'p_student', re: /学生|在读|研究生|本科|读研|读博|硕士|博士/ },
  { pred: 'p_field', re: /经济学|金融学|金融|会计|管理学|法学|计算机|软件工程|人工智能|土木|建筑学|机械|临床医学|护理|生物|化学|材料|环境|新闻|传播|教育学|统计学|社会学/ },
  { pred: 'p_city', re: /上海|北京|深圳|广州|杭州|南京|成都|武汉|西安|苏州|天津|重庆|长沙|合肥/ },
  { pred: 'p_stack', re: /Python|C\+\+|Java|JavaScript|TypeScript|Golang|\bGo\b|Rust/ },
  { pred: 'p_artifact', re: /调研报告|调查报告|论文|开题|答辩|实验报告|课程论文|文献综述|策划案|商业计划书/ },
  { pred: 'p_deadline', re: /截止|ddl|DDL|交稿|答辩/ },
  { pred: 'p_body', re: /头疼|头痛|失眠|睡不着|胃疼|胃痛|颈椎|腰疼|过敏|感冒|发烧|痛经|牙疼/ },
  { pred: 'p_mood', re: /焦虑|紧绷|低落|烦躁|内耗|压力|疲惫|撑不住/ },
  { pred: 'p_roommate', re: /室友|舍友|合住/ },
  { pred: 'p_family', re: /家里|我妈|我爸|父母|家人/ }
];

/** 线索最后一条证据的时间，用来算新鲜度 */
function clueAgeDays(c) {
  const at = c && (c.at || (Array.isArray(c.evidence) && c.evidence[0] && c.evidence[0].at));
  if (!at) return 0;
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, (Date.now() - t) / 86400000);
}

/**
 * 档案里的旧词 → 原子
 * 刻意跳过 source==='chain' 的线索：那是上一轮推理链的产物，
 * 拿它当"用户说过的事"会自己喂自己，几轮之后越推越玄。
 * 也被改口过的旧账一样跳过：他已经说了"现在不是这样"，再拿它当前提就是明知故犯。
 */
function atomsOfClues(clues) {
  const out = [];
  for (const c of (clues || [])) {
    if (!c || c.source === 'chain' || c.supersededAt) continue;
    const blob = [c.title, c.detail, c.keyword, (c.crossWords || []).join(' ')].join(' ');
    if (!blob.trim()) continue;

    const conf = Math.min(0.8, (Number(c.confidence) || 0.55) * 0.85);
    const age = clueAgeDays(c);
    // 一个月前的旧事只能当背景，不能当证据
    const decay = age > 30 ? 0.75 : age > 7 ? 0.88 : 1;
    const src = { conf: Math.round(conf * decay * 100) / 100, src: 'past', clueId: c.id, at: c.at };

    let hitAny = false;
    for (const h of PAST_HINTS) {
      const m = blob.match(h.re);
      if (!m) continue;
      hitAny = true;
      out.push(Object.assign({ pred: h.pred, value: m[0], word: m[0], type: c.dim, depth: 0 }, src));
    }

    // 学校单独认（词表里没有"同济"这种简称的通用正则）
    const s = schools.detect(blob);
    if (s) {
      hitAny = true;
      out.push(Object.assign({ pred: 'p_school', value: s.short, word: s.short, type: 'identity', depth: 0 }, src));
    }

    // 维度兜底：这条线索明确是健康/情绪，就算没命中具体词也算一条旧账
    if (!hitAny && c.dim === 'health') {
      out.push(Object.assign({ pred: 'p_body', value: c.title, word: String(c.title || '').slice(0, 6), type: 'health', depth: 0 }, src));
    }
    if (!hitAny && c.dim === 'personality') {
      out.push(Object.assign({ pred: 'p_mood', value: c.title, word: String(c.title || '').slice(0, 6), type: 'personality', depth: 0 }, src));
    }
  }
  return out;
}

/* ═══════════════ 三、联合规则 ═══════════════ */

/**
 * 规则字段
 *   need    —— 必须同时在场（谓词）
 *   atLeast —— [[谓词, 条数]]，用来数"几个部位/几种消耗"
 *   any     —— 至少命中一个
 *   guard   —— 额外条件 (v) => bool
 *   gives   —— 这条结论能作为下一跳的前提（派生谓词）
 *   deep    —— 结论本身是"预测/代价/下一步"，不是复述
 *   title / detail / logic / next —— 都可以用 v 取值
 */
const RULES = [
  /* ── 一、透支链：时间压力 × 睡眠 × 身体 ── */
  {
    id: 'overdraft', dim: 'routine', deep: true,
    need: ['deadline', 'late_night'], any: ['body_load', 'mood_load'], gives: ['overdraft'],
    title: () => '截止在拿睡眠垫付',
    detail: v => `「${v.w('deadline')}」压着，「${v.w('late_night')}」，身体已经在收利息`,
    logic: v => `时间压力 + 入睡时间 + ${v.has('body_load') ? '身体信号' : '情绪负荷'} → 三件事是同一条链，不是三个巧合`,
    next: () => '先把睡点按回 1 点前，再谈效率；这段熬出来的时间，最后要用重写还'
  },
  {
    id: 'somatic', dim: 'health', deep: true,
    atLeast: [['body_load', 2]], any: ['mood_load', 'deadline', 'late_night', 'overtime'], gives: ['somatic'],
    title: () => '压力已经落到身体上，不是偶发',
    detail: v => `${v.ws('body_load').join('、')}同时出现，说明是持续负荷`,
    logic: v => `一处不适是个案，${v.n('body_load')} 处同时出现 + ${v.has('deadline') ? '时间压力' : '情绪负荷'} → 更像长期透支`,
    next: () => '几个部位一起报警时，先减一项任务，别加一项保健品'
  },
  {
    id: 'overload', dim: 'health', deep: true,
    need: ['deadline', 'mood_load'], atLeast: [['body_load', 2]],
    title: () => '这周已经超载了',
    detail: v => `截止 + ${v.n('body_load')} 处身体信号 + 情绪负荷，三样一起出现`,
    logic: () => '三个方向同时在要，任何一个都没法靠"再努力一点"解决',
    next: () => '砍掉一件不必今晚做的事，比硬撑到三点更划算'
  },
  {
    id: 'caffeine-loop', dim: 'health', deep: true,
    need: ['caffeine', 'late_night'], gives: ['caffeine_loop'],
    title: () => '咖啡因在替睡眠还债',
    detail: () => '白天靠咖啡顶，晚上更难睡，第二天同一时间更糟',
    logic: v => `「${v.w('caffeine')}」（白天提神）+「${v.w('late_night')}」（夜里睡不着）→ 这是个闭环，不是单次失眠`,
    next: () => '把最后一杯挪到下午两点前，比少喝一杯更有效'
  },
  {
    id: 'memory-trade', dim: 'routine', deep: true,
    need: ['exam', 'late_night'], any: ['body_load'], gives: ['memory_trade'],
    title: () => '备考在拿记忆换时间',
    detail: () => '睡不够的时候，背进去的留不住',
    logic: v => `「${v.w('exam')}」+「${v.w('late_night')}」+ 身体信号 → 时间加了，效率在掉`,
    next: () => '背诵挪到早上半小时，晚上只做题，不硬记'
  },
  {
    id: 'study-broken', dim: 'routine', deep: true,
    need: ['caffeine_loop', 'exam'],
    title: () => '这套组合是记忆效率最低的一种',
    detail: () => '咖啡顶白天、夜里硬背、第二天更困',
    logic: v => `咖啡因闭环（上一跳）+「${v.w('exam')}」→ 复习时间是加了，留在脑子里的没加`,
    next: () => '早上背、晚上做题，咖啡只留上午一杯——先把闭环拆开'
  },

  /* ── 二、代偿：糖 / 预算 / 夜里 ── */
  {
    id: 'sugar-comfort', dim: 'interest', deep: true,
    need: ['sugar'], any: ['mood_load', 'late_night', 'sleep_trouble'], any2: ['budget_tight'],
    title: () => '糖在做情绪代偿',
    detail: () => '预算紧的时候，甜食是最便宜的那点安慰',
    logic: v => `「${v.w('sugar')}」+ ${v.has('mood_load') ? `「${v.w('mood_load')}」` : `「${v.w('late_night')}」`} → 甜食在这里不是口味，是调节手段`,
    next: () => '别戒，改成定时：下午四点一份，晚上就不容易失控'
  },
  {
    id: 'diet-rebound', dim: 'health', deep: true,
    need: ['diet'], any: ['sugar', 'late_night'],
    title: () => '节食和深夜补偿在来回摆',
    detail: () => '白天压得越狠，晚上补得越急',
    logic: v => `「${v.w('diet')}」+「${v.has('sugar') ? v.w('sugar') : v.w('late_night')}」→ 限制越硬，补偿越集中`,
    next: () => '定一个"晚上可以吃"的额度，比完全不碰更容易坚持'
  },
  {
    id: 'city-budget', dim: 'finance', deep: true,
    need: ['city', 'budget_tight'], any: ['sugar', 'caffeine', 'spicy'],
    title: v => `${v.w('city')}这个价位才用得上`,
    detail: v => `${v.w('city')} + 预算紧 + 口味明确`,
    logic: v => `地点「${v.w('city')}」+ 价格信号「${v.w('budget_tight')}」+ 口味「${v.w('sugar') || v.w('caffeine') || v.w('spicy')}」→ 推荐必须带人均，且不能过百`,
    next: () => '按 30 元以下先给三家，别报网红店'
  },

  /* ── 三、关系与情绪：夜里那一段 ── */
  {
    id: 'roommate-night', dim: 'social', deep: true,
    need: ['roommate'], any: ['late_night', 'mood_load'], gives: ['night_conflict'],
    title: () => '夜里的情绪有具体对象',
    detail: v => `「${v.w('roommate')}」这条线还在，夜里那一段不是无缘无故`,
    logic: v => `关系词「${v.w('roommate')}」+ ${v.has('late_night') ? '深夜时点' : '情绪负荷'} → 压力有具体来源，不是一个"烦"字`,
    next: () => '约一个白天的十分钟把边界讲清楚（几点关灯/声音），比夜里忍着有用'
  },
  {
    id: 'family-pressure', dim: 'social', deep: true,
    need: ['family'], any: ['exam', 'jobhunt', 'deadline'], any2: ['mood_load'],
    title: () => '家里的期待和截止撞在一起',
    detail: () => '两头都在要结果，中间没有缓冲',
    logic: v => `「${v.w('family')}」+「${v.w('exam') || v.w('jobhunt') || v.w('deadline')}」+ 情绪负荷 → 压力被两头放大`,
    next: () => '把"这周只做一件"先跟家里讲清楚，能省掉一半解释'
  },
  {
    id: 'social-drain', dim: 'personality', deep: true,
    need: ['drain'], any: ['roommate', 'bestie', 'partner', 'family', 'coworker'], any2: ['late_night'],
    title: () => '内耗有具体的人，不是泛泛的心情',
    detail: () => '关系线一动，电量就掉',
    logic: v => `内耗「${v.w('drain')}」+ 关系「${v.w('roommate') || v.w('bestie') || v.w('partner') || v.w('family') || v.w('coworker')}」+ 深夜 → 不是性格问题，是特定关系的消耗`,
    next: () => '先把那个人的消息免打扰到明天，今晚不用回'
  },

  /* ── 四、学业与工作：卡在哪一步 ── */
  {
    id: 'engineering-mindset', dim: 'skill', deep: true,
    need: ['artifact'], any: ['stack', 'coding'], any2: ['deadline'], gives: ['engineering_mindset'],
    title: () => '把这份产出当工程项目做',
    detail: () => '先跑通再补文档，是他熟悉的那套顺序',
    logic: v => `产出「${v.w('artifact')}」+ 工具「${v.w('stack') || v.w('coding')}」+ 时间压力 → 技术型做法：先能跑，后补说明`,
    next: () => '先写"图表"和"参考文献"这两块，它们最容易被拖到最后'
  },
  {
    id: 'format-trap', dim: 'skill', deep: true,
    need: ['engineering_mindset', 'artifact'], any: ['deadline'],
    title: () => '最可能翻车的不是内容，是格式',
    detail: () => '内容他有把握，格式没跑过测试',
    logic: v => `工程式做法（上一跳）+ 交付物「${v.w('artifact')}」→ 注意力全在能不能跑通，规范没人验`,
    next: () => '交前留 40 分钟只做一件事：页眉页脚 + 图表题注 + 参考文献编号'
  },
  {
    id: 'report-bottleneck', dim: 'skill', deep: true,
    need: ['artifact'], any: ['stats_tool', 'spreadsheet'], any2: ['deadline'],
    guard: v => /调研|报告|论文|综述/.test(String(v.v('artifact'))),
    title: () => '卡住的是数据，不是文笔',
    detail: () => '有工具、有交付物、有时间压力，缺的是能用的数据源',
    logic: v => `「${v.w('artifact')}」+ 工具「${v.w('stats_tool') || v.w('spreadsheet')}」+ 截止 → 瓶颈在输入，不在输出`,
    next: () => '先定三个查得到的指标，再动笔；数据没落地前写出来的都是空话'
  },
  {
    id: 'defense-rehearsal', dim: 'routine', deep: true,
    need: ['artifact'], any: ['mood_load', 'late_night'],
    guard: v => /答辩/.test(String(v.v('artifact'))),
    title: () => '答辩前的慌不是不会，是没排练',
    detail: () => '内容准备过了，嘴还没跑过一遍',
    logic: v => `「${v.w('artifact')}」+ ${v.has('mood_load') ? '情绪负荷' : '深夜'} → 缺的是排练次数，不是知识量`,
    next: () => '掐表讲三遍，第三遍开始才会顺；第一遍一定超时'
  },
  {
    id: 'job-body-cost', dim: 'identity', deep: true,
    need: ['overtime'], any: ['tech_job', 'pm_job', 'design_job', 'finance_job', 'teacher_job', 'medic_job', 'gov_job'], any2: ['body_load', 'mood_load'],
    title: () => '岗位的代价已经写在身体上',
    detail: () => '不是这周特例，是这份工作的常态成本',
    logic: v => `职业「${v.w('tech_job') || v.w('pm_job') || v.w('design_job') || v.w('finance_job') || v.w('teacher_job') || v.w('medic_job') || v.w('gov_job')}」+ 加班 + 身体/情绪信号 → 负荷来自岗位结构，不来自这周`,
    next: () => '要改的不是作息表，是任务量——加班时长不降，睡点按不回去'
  },
  {
    id: 'teaching-emotion', dim: 'personality', deep: true,
    need: ['mood_load'], any: ['teacher_job', 'medic_job'],
    title: () => '情绪劳动比工时更耗人',
    detail: () => '一天都在对别人的情绪做响应',
    logic: v => `职业「${v.w('teacher_job') || v.w('medic_job')}」+ 情绪负荷 → 消耗在"一直要接住别人"`,
    next: () => '回家先给自己 20 分钟不说话，再处理任何消息'
  },
  {
    id: 'kids-fragmented', dim: 'routine', deep: true,
    need: ['kids'], any: ['deadline', 'late_night'],
    title: () => '整块时间被切碎，排期只能按小段',
    detail: () => '不是不专注，是时间根本连不起来',
    logic: v => `「${v.w('kids')}」+ ${v.has('deadline') ? '截止' : '深夜'} → 可用时间是碎片，不是整块`,
    next: () => '按 40 分钟一段排，别按"晚上三小时"排'
  },
  {
    id: 'startup-minimum', dim: 'skill', deep: true,
    need: ['startup'], any: ['coding', 'design_tool', 'stack'],
    title: () => '现在缺的是能交出去的最小件',
    detail: () => '不是更长的时间表',
    logic: v => `「${v.w('startup')}」+ 动手能力「${v.w('coding') || v.w('design_tool') || v.w('stack')}」→ 卡点在"拿出一个能看的"，不在计划`,
    next: () => '这周只做一个能演示的页面/脚本，别再做第 5 版方案'
  },

  /* ── 五、旧档 × 新话：跨轮才推得出来的 ── */
  {
    id: 'past-artifact-repeat', dim: 'skill', deep: true,
    need: ['p_artifact', 'artifact'],
    title: () => '同类交付物第二次出现',
    detail: v => `上次是「${v.w('p_artifact')}」，这次是「${v.w('artifact')}」`,
    logic: v => `档案里记过「${v.w('p_artifact')}」，今天又说「${v.w('artifact')}」→ 同型任务复发，上次卡住的地方会提前出现`,
    next: () => '先把上次那条卡住的地方解决，再开新稿'
  },
  {
    id: 'past-body-repeat', dim: 'health', deep: true,
    need: ['p_body', 'body_load'], any: ['late_night', 'deadline'],
    title: () => '身体不是第一次报警',
    detail: v => `上次「${v.w('p_body')}」还没消，这次「${v.w('body_load')}」又在同一处加码`,
    logic: v => `旧档记过「${v.w('p_body')}」，今天「${v.w('body_load')}」+ ${v.has('late_night') ? '熬夜' : '截止'} → 是同一件事在累积，不是新的毛病`,
    next: () => '这次别只靠扛，先把上次那件事收尾'
  },
  {
    id: 'past-mood-repeat', dim: 'personality', deep: true,
    need: ['p_mood', 'mood_load'], any: ['late_night'],
    title: () => '低落不是今天才有',
    detail: v => `档案里记过「${v.w('p_mood')}」，今天又出现`,
    logic: v => `旧档「${v.w('p_mood')}」+ 今天「${v.w('mood_load')}」+ 深夜 → 夜里的那一段是固定节目，不是偶发`,
    next: () => '把"夜里容易掉下去"当成已知条件来排事，不要每次都重新发现'
  },
  {
    id: 'past-roommate-repeat', dim: 'social', deep: true,
    need: ['p_roommate', 'mood_load'],
    title: () => '上次说的合住问题还在',
    detail: () => '今天的烦，大概率还是那条线',
    logic: v => `旧档「${v.w('p_roommate')}」+ 今天的情绪负荷 → 同一个源头第二次出现`,
    next: () => '把具体的一件事讲清楚（几点关灯/声音），比"你能不能体谅"有效'
  },
  {
    id: 'past-city-taste', dim: 'interest', deep: true,
    need: ['p_city'], any: ['sugar', 'caffeine', 'spicy', 'light'],
    title: v => `${v.w('p_city')}的口味清单可以直接给`,
    detail: () => '城市上次说过，这次只补了口味',
    logic: v => `旧档「${v.w('p_city')}」+ 今天的口味「${v.w('sugar') || v.w('caffeine') || v.w('spicy') || v.w('light')}」→ 不用再问城市`,
    next: () => '直接报店名和人均，别反问"你在哪个城市"'
  },
  {
    id: 'past-stack-reuse', dim: 'skill', deep: true,
    need: ['p_stack', 'artifact'], any: ['deadline'],
    title: () => '上次那套办法可以再用一次',
    detail: v => `上次用「${v.w('p_stack')}」解决过问题，这次同样是交付物`,
    logic: v => `旧档「${v.w('p_stack')}」+ 今天「${v.w('artifact')}」→ 不用从"要不要学个新工具"开始`,
    next: () => '先跑通一个最小版本，再补文档'
  },
  {
    id: 'thesis-jobhunt', dim: 'identity', deep: true,
    need: ['jobhunt'], any: ['artifact', 'p_student', 'stage'],
    title: () => '论文和求职撞在一起',
    detail: v => `「${v.w('artifact') || v.w('p_student') || v.w('stage')}」和「${v.w('jobhunt')}」在同一段时间里`,
    logic: v => `学业侧「${v.w('artifact') || v.w('p_student') || v.w('stage')}」+ 求职「${v.w('jobhunt')}」→ 两条线都要结果，时间只能并行`,
    next: () => '上午投递、下午写论文，别指望先做完一件再做另一件'
  },
  {
    id: 'past-school-reuse', dim: 'identity', deep: true,
    need: ['p_school', 'artifact'],
    title: v => `${v.w('p_school')}那套格式你已经走过一遍`,
    detail: () => '上次的模板还能用，别从零找规范',
    logic: v => `旧档「${v.w('p_school')}」+ 今天「${v.w('artifact')}」→ 学校格式与流程是已知量`,
    next: () => '沿用上学期那份格式文件，只改内容'
  }
];

/* ═══════════════ 四、求解 ═══════════════ */

/** 给规则用的取值器 */
function viewOf(atoms) {
  const pool = pred => atoms.filter(a => a.pred === pred).sort((a, b) => b.conf - a.conf);
  const best = pred => pool(pred)[0] || null;
  return {
    has: pred => pool(pred).length > 0,
    n: pred => pool(pred).length,
    best,
    w: pred => (best(pred) || {}).word || '',
    v: pred => (best(pred) || {}).value || '',
    ws: pred => pool(pred).map(a => a.word).filter(Boolean)
  };
}

function confOf(atoms) {
  let keep = 1;
  for (const a of atoms) {
    const c = Math.max(0.05, Math.min(0.95, Number(a.conf) || 0.5));
    keep *= (1 - c * (a.src === 'past' ? PAST_DISCOUNT : NEW_DISCOUNT));
  }
  return Math.round(Math.max(0.45, Math.min(0.95, 1 - keep)) * 100) / 100;
}

/** 这条规则能不能成立；成立就返回用到的原子 */
function matchRule(rule, atoms) {
  const v = viewOf(atoms);
  for (const p of (rule.need || [])) if (!v.has(p)) return null;
  for (const [p, n] of (rule.atLeast || [])) if (v.n(p) < n) return null;
  if (rule.any && !rule.any.some(p => v.has(p))) return null;
  if (rule.any2 && !rule.any2.some(p => v.has(p))) return null;
  if (rule.guard && !rule.guard(v)) return null;

  const used = [];
  const add = a => { if (a && !used.some(x => x === a)) used.push(a); };
  for (const p of (rule.need || [])) add(v.best(p));
  for (const [p, n] of (rule.atLeast || [])) {
    for (const a of atoms.filter(x => x.pred === p).sort((x, y) => y.conf - x.conf).slice(0, Math.max(n, 1))) add(a);
  }
  // 可选组里的命中项也记进证据：结论里要能看见"是哪句情绪词在起作用"
  for (const group of [rule.any, rule.any2]) {
    for (const p of (group || [])) {
      if (v.has(p)) { add(v.best(p)); break; }
    }
  }
  return { atoms: used, v };
}

/**
 * 跑闭包：第 1 轮只用直接读到的原子；之后每轮把派生原子加进池子，
 * 所以"上一跳的结论"可以成为"下一跳的前提"。
 */
function solve(atoms) {
  const pool = atoms.slice();
  const fired = new Map();   // ruleId → 结论
  const steps = [];

  for (let round = 0; round < MAX_DEPTH; round++) {
    let added = 0;
    for (const rule of RULES) {
      if (fired.has(rule.id)) continue;
      const hit = matchRule(rule, pool);
      if (!hit) continue;

      const depth = 1 + hit.atoms.reduce((m, a) => Math.max(m, a.depth || 0), 0);
      if (depth > MAX_DEPTH) continue;

      const confidence = confOf(hit.atoms);
      // 派生原子本身没有词面，但它记着自己是从哪几个词推出来的
      const words = Array.from(new Set(hit.atoms.flatMap(a =>
        a.word ? [a.word] : (a.prov || [])))).filter(Boolean);
      const past = hit.atoms.filter(a => a.src === 'past').map(a => a.word).filter(Boolean);
      const parents = Array.from(new Set(hit.atoms.map(a => a.fromTitle).filter(Boolean)));

      const c = {
        id: rule.id,
        dim: rule.dim,
        title: String(rule.title(hit.v) || '').slice(0, 24),
        detail: String(rule.detail(hit.v) || '').slice(0, 60),
        logic: String(rule.logic(hit.v) || '').slice(0, 100),
        next: String(rule.next(hit.v) || '').slice(0, 60),
        confidence,
        words,
        past: Array.from(new Set(past)),
        parents,
        depth,
        usesPast: past.length > 0,
        deep: !!rule.deep,
        via: rule.id
      };
      fired.set(rule.id, c);
      steps.push({ round: round + 1, rule: rule.id, words, depth, confidence });
      added++;

      // 派生原子：供下一跳使用。word 留空，但把出处带过去，
      // 这样两跳之后的结论仍然能列出"是哪几个词推出来的"
      for (const g of (rule.gives || [])) {
        pool.push({
          pred: g, value: c.title, conf: Math.max(0.4, confidence * 0.97),
          src: 'now', word: '', type: rule.dim, depth, derived: true,
          prov: c.words.slice(), fromTitle: c.title, fromRule: rule.id
        });
      }
    }
    if (!added) break;
  }
  return { pool, conclusions: Array.from(fired.values()), steps };
}

/* ═══════════════ 五、去表面化 ═══════════════ */

const SUBSET = (a, b) => a.length <= b.length && a.every(x => b.includes(x));

/**
 * 深层判定：
 *   · 三个词以上一起推（多词联合）
 *   · 或者用了旧档案（跨轮）
 *   · 或者本身是多跳（depth≥2）
 *   · 或者规则标记为 deep（结论带预测/代价/下一步）
 * 两个词、一跳、又没旧档的结论留给 reason.js 的 cross，不在这里重复。
 */
function deepEnough(c) {
  return !!(c.deep || c.depth >= 2 || c.usesPast || c.words.length >= 3);
}

/**
 * 收口：同维度只留一条最强，被更强结论覆盖的（words 是子集）丢掉。
 * 深层优先，其次置信度——这条顺序保证"三词联合"不会被两词结论挤掉。
 */
function pickBest(conclusions) {
  const sorted = conclusions.slice().sort((a, b) =>
    (b.depth - a.depth) || (Number(b.usesPast) - Number(a.usesPast))
    || (b.confidence - a.confidence) || (b.words.length - a.words.length));

  const kept = [];
  for (const c of sorted) {
    if (kept.some(k => k.dim === c.dim)) continue;
    if (kept.some(k => SUBSET(c.words, k.words) && k.confidence >= c.confidence)) continue;
    kept.push(c);
  }
  return kept;
}

/* ═══════════════ 六、主入口 ═══════════════ */

/**
 * @param {{text?:string, keywords?:Array, state?:object}} input
 * @returns {{atoms:Array, deep:Array, pair:Array, steps:Array, maxDepth:number}}
 */
function build(input) {
  const o = input || {};
  const keywords = o.keywords || [];
  // 不按"关键词个数"下闸——"今天想吃点甜的"只拆出一个词，
  // 但它加上档案里那条城市，就够两条线了。真正的门槛在规则表：
  // 每条规则都至少要两个不同的谓词，单词凑不出任何一条。

  const nowAtoms = atomsOfKeywords(keywords, o.text);
  // 句式原子排在后面：同一个词如果词表已经认过，以词表为准
  const seenWord = new Set(nowAtoms.map(a => a.word));
  const seenPred = new Set(nowAtoms.map(a => a.pred));
  for (const a of atomsOfText(o.text)) {
    if (seenWord.has(a.word)) continue;
    // "睡不着"已经被词表认过，"晚上老是睡不着"就不算新词——同一件事说两次
    const dup = Array.from(seenWord).some(w => w && (w.includes(a.word) || a.word.includes(w)));
    if (dup) continue;
    // 截止、身体这类"多一条就多一次计数"的谓词要小心：
    // 已经有同类原子且词面不同，才算新增（头疼 + 胃不舒服 是两个部位）
    if (a.pred !== 'body_load' && seenPred.has(a.pred)) continue;
    nowAtoms.push(a);
    seenWord.add(a.word);
    seenPred.add(a.pred);
  }

  const pastAtoms = o.noPast ? [] : atomsOfClues((o.state && o.state.clues) || []);
  // 旧档再新，也不能压过这句话本身：同一谓词时只补空缺，不抢位置
  const seen = new Set(nowAtoms.map(a => a.pred + '|' + a.value));
  const atoms = nowAtoms.concat(pastAtoms.filter(a => !seen.has(a.pred + '|' + a.value)));

  if (atoms.length < 2) return { atoms, deep: [], pair: [], steps: [], maxDepth: 0 };

  const { conclusions, steps } = solve(atoms);
  const best = pickBest(conclusions);
  const deep = best.filter(deepEnough).slice(0, MAX_DEEP);
  const pair = best.filter(c => !deepEnough(c)).slice(0, 2);

  return {
    atoms,
    deep,
    pair,
    steps,
    maxDepth: deep.reduce((m, c) => Math.max(m, c.depth), 0)
  };
}

module.exports = {
  build, deepEnough, predsOfKeyword, atomsOfKeywords, atomsOfText, atomsOfClues,
  confOf, matchRule, pickBest, viewOf,
  RULES, MAX_DEPTH, MAX_DEEP
};
