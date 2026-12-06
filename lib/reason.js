'use strict';
/**
 * Sherlot · 多路并行推理内核（本地版，零依赖）
 *
 * 一句话进来，走三步：
 *   1) 拆词 —— 切成有信息量的词块（地点 / 机构 / 领域 / 产出物 / 议题 / 角色
 *              + 身体 / 作息 / 口味 / 工具 / 消费 / 关系 / 情绪 / 职业 / 目标 / 时点）
 *   2) 并行 —— 每个词块独立跑一条推理支路，各自给出假设 + 置信度 + 推理链
 *   3) 交叉 —— 两条以上支路互相印证时合并成更强结论，并决定要不要开口追问
 *
 * 关键：这套逻辑不绑学历。谁说"我头疼"、"想喝咖啡"、"用 C++ 写题"、
 * "室友太吵"、"还有一周答辩"，都走同一条流水线，只是分到的维度不同。
 *
 * 设计原则：宁可少推一条，也不编。每条支路都能回指到用户说过的字。
 */

const schools = require('./schools');
const signals = require('./signals');
const deliver = require('./deliver');
const chain = require('./chain');
const topic = require('./topic');
const reply = require('./reply');

/* ═══════════════ 一、词表 ═══════════════ */

const PLACES = [
  { forms: ['上海市', '上海', '魔都', '申城'], city: '上海', region: '长三角', tier: 1 },
  { forms: ['北京市', '北京', '帝都'], city: '北京', region: '京津冀', tier: 1 },
  { forms: ['深圳市', '深圳', '鹏城'], city: '深圳', region: '粤港澳', tier: 1 },
  { forms: ['广州市', '广州', '羊城'], city: '广州', region: '粤港澳', tier: 1 },
  { forms: ['杭州市', '杭州'], city: '杭州', region: '长三角', tier: 1 },
  { forms: ['南京市', '南京'], city: '南京', region: '长三角', tier: 1 },
  { forms: ['成都市', '成都'], city: '成都', region: '成渝', tier: 1 },
  { forms: ['武汉市', '武汉'], city: '武汉', region: '华中', tier: 1 },
  { forms: ['西安市', '西安'], city: '西安', region: '西北', tier: 1 },
  { forms: ['苏州市', '苏州'], city: '苏州', region: '长三角', tier: 2 },
  { forms: ['天津市', '天津'], city: '天津', region: '京津冀', tier: 2 },
  { forms: ['重庆市', '重庆'], city: '重庆', region: '成渝', tier: 2 },
  { forms: ['长沙市', '长沙'], city: '长沙', region: '华中', tier: 2 },
  { forms: ['合肥市', '合肥'], city: '合肥', region: '长三角', tier: 2 }
];

/** 行政区 → 城市（"杨浦"这种词单独出现也能锁定城市） */
const DISTRICTS = {
  '浦东': '上海', '徐汇': '上海', '杨浦': '上海', '静安': '上海', '闵行': '上海',
  '松江': '上海', '嘉定': '上海', '虹口': '上海', '普陀': '上海', '长宁': '上海',
  '黄浦': '上海', '宝山': '上海', '奉贤': '上海', '青浦': '上海',
  '海淀': '北京', '朝阳': '北京', '昌平': '北京', '通州': '北京',
  '西湖': '杭州', '余杭': '杭州', '滨江': '杭州',
  '鼓楼': '南京', '江宁': '南京', '仙林': '南京',
  '武昌': '武汉', '光谷': '武汉', '洪山': '武汉',
  '雁塔': '西安', '武侯': '成都', '天河': '广州', '南山': '深圳', '福田': '深圳'
};

const DOMAINS = [
  { forms: ['经济学', '经济'], field: '经济学', faculty: '经管', tag: '宏观/产业' },
  { forms: ['金融学', '金融', '证券', '投行'], field: '金融学', faculty: '经管', tag: '市场/资产' },
  { forms: ['会计学', '会计', '财务', '审计'], field: '会计学', faculty: '经管', tag: '报表/审计' },
  { forms: ['市场营销', '工商管理', '管理学'], field: '管理学', faculty: '经管', tag: '组织/营销' },
  { forms: ['法学', '法律', '民法', '刑法'], field: '法学', faculty: '法学', tag: '规范/案例' },
  { forms: ['计算机', '软件工程', '算法', '写代码', '编程'], field: '计算机', faculty: '工科', tag: '系统/工程' },
  { forms: ['人工智能', '机器学习', '深度学习', '大模型'], field: '人工智能', faculty: '工科', tag: '模型/数据' },
  { forms: ['土木', '结构工程', '桥梁', '施工'], field: '土木工程', faculty: '工科', tag: '结构/建造' },
  { forms: ['建筑', '城市规划', '城规', '城市设计'], field: '建筑学', faculty: '工科', tag: '空间/形态' },
  { forms: ['机械', '车辆工程', '汽车'], field: '机械工程', faculty: '工科', tag: '机构/动力' },
  { forms: ['临床医学', '医学', '护理', '药学'], field: '医学', faculty: '医科', tag: '临床/循证' },
  { forms: ['生物学', '生命科学', '生物'], field: '生命科学', faculty: '理科', tag: '实验/机制' },
  { forms: ['化学', '化工', '材料'], field: '化学与材料', faculty: '理科', tag: '合成/表征' },
  { forms: ['环境科学', '环境工程', '双碳', '环保'], field: '环境', faculty: '工科', tag: '治理/评价' },
  { forms: ['新闻学', '传播学', '新媒体', '广告'], field: '新闻传播', faculty: '文科', tag: '文本/受众' },
  { forms: ['教育学', '教育', '师范'], field: '教育学', faculty: '文科', tag: '课程/测量' },
  { forms: ['统计学', '数据分析', '计量'], field: '统计学', faculty: '理科', tag: '推断/建模' },
  { forms: ['社会学', '社会工作', '田野调查'], field: '社会学', faculty: '文科', tag: '田野/访谈' }
];

const ARTIFACTS = [
  { forms: ['调研报告', '调查报告', '研究报告', '调研'], type: 'report', label: '调研报告', kind: 'report', studentSignal: 0.58, work: '调研与报告撰写' },
  { forms: ['学位论文', '毕业论文', '大论文', '小论文', '论文'], type: 'thesis', label: '学位论文', kind: 'thesis', studentSignal: 0.7, work: '学术写作' },
  { forms: ['开题报告', '开题'], type: 'proposal', label: '开题报告', kind: 'proposal', studentSignal: 0.8, work: '研究设计' },
  { forms: ['课程论文', '期末论文', '课程作业'], type: 'coursework', label: '课程论文', kind: 'coursework', studentSignal: 0.75, work: '课程论文写作' },
  { forms: ['实验报告'], type: 'lab', label: '实验报告', kind: 'coursework', studentSignal: 0.72, work: '实验记录与整理' },
  { forms: ['实习报告'], type: 'intern', label: '实习报告', kind: 'generic', studentSignal: 0.65, work: '实践总结写作' },
  { forms: ['文献综述', '综述'], type: 'thesis', label: '文献综述', kind: 'thesis', studentSignal: 0.72, work: '文献梳理' },
  { forms: ['商业计划书', '创业计划书', 'BP'], type: 'bp', label: '商业计划书', kind: 'generic', studentSignal: 0.45, work: '商业论证' },
  { forms: ['答辩', '答辩PPT'], type: 'defense', label: '答辩材料', kind: 'thesis', studentSignal: 0.82, work: '答辩准备' },
  { forms: ['简历', '求职信'], type: 'resume', label: '简历', kind: 'generic', studentSignal: 0.35, work: '求职材料准备' },
  { forms: ['周报', '日报', '月报', '汇报材料'], type: 'weekly', label: '汇报材料', kind: 'generic', studentSignal: 0.1, work: '工作汇报' },
  { forms: ['交稿', '稿件', '稿子'], type: 'manuscript', label: '稿件', kind: 'generic', studentSignal: 0.3, work: '稿件撰写' },
  { forms: ['策划案', '方案', '标书'], type: 'plan', label: '方案', kind: 'generic', studentSignal: 0.25, work: '方案撰写' }
];

/** 政策 / 宏观议题：不是专业，但能反推选题类型 */
const TOPICS = [
  { forms: ['国际经济中心', '五个中心', '金融中心', '贸易中心'], label: '城市功能定位' },
  { forms: ['自贸区', '自贸试验区'], label: '制度开放' },
  { forms: ['长三角一体化', '长三角'], label: '区域协同' },
  { forms: ['城市更新', '旧改'], label: '城市更新' },
  { forms: ['乡村振兴', '共同富裕'], label: '共同富裕' },
  { forms: ['营商环境'], label: '营商环境' },
  { forms: ['数字经济', '产业升级', '新质生产力'], label: '产业转型' },
  { forms: ['碳中和', '碳达峰'], label: '双碳' }
];

/** 角色词：直接指向某个社会身份（比"产出物"更直接） */
const ROLES = [
  { forms: ['导师', '导师组', '指导老师'], label: '有导师的科研身份', conf: 0.78, note: '提到导师，基本锁定在读或刚毕业' },
  { forms: ['组会', '课题组', '实验室'], label: '在科研团队里', conf: 0.74, note: '组会与课题组是科研团队的语汇' },
  { forms: ['实习', '秋招', '春招', '招聘', '面试'], label: '正在求职或实习', conf: 0.7, note: '求职动作词' },
  { forms: ['老板', '领导', '同事', '工位', '甲方'], label: '职场人', conf: 0.66, note: '职场关系词' }
];

/** 学生身份的反向信号（不是学生就不该乱猜） */
const WORK_SIGNALS = /上班|公司|部门|老板|领导|客户|KPI|绩效|加班|工位|同事|项目组|甲方/;

/** 可以和其他词重叠的类型（"经济"嵌在"国际经济中心"里时不冲突） */
const OVERLAPPABLE = new Set(['domain']);

/* ═══════════════ 二、拆词 ═══════════════ */

function bestHit(text, forms) {
  let best = null;
  for (const f of forms) {
    let i = text.indexOf(f);
    while (i !== -1) {
      if (!best || f.length > best.length || (f.length === best.length && i < best.index)) {
        best = { form: f, index: i, length: f.length };
      }
      i = text.indexOf(f, i + 1);
    }
  }
  return best;
}

/**
 * 拆词：返回按出现位置排序的关键词
 * 每个词带 type 与 meta；信号词额外带 readings（这个词能推出什么）
 */
function extractKeywords(text) {
  const t = String(text || '');
  if (!t) return [];
  const cands = [];

  const add = (type, meta, forms, extra) => {
    const hit = bestHit(t, forms);
    if (!hit) return;
    // 命中处落在停止短语里（"积累"里的"累"、"麻烦"里的"烦"）就不算
    if (extra && extra.exclude) {
      const win = t.slice(Math.max(0, hit.index - 3), hit.index + hit.length + 3);
      if (extra.exclude.test(win)) return;
    }
    // "我不头疼""不吃甜的"——被否定词盖住的信号不作数
    if (signals.NEGATABLE.has(type) && signals.negated(t, hit.index)) return;
    cands.push(Object.assign({ type, meta, word: hit.form, index: hit.index, length: hit.length }, extra || {}));
  };

  for (const p of PLACES) add('place', p, p.forms);
  for (const d of Object.keys(DISTRICTS)) {
    add('place', { city: DISTRICTS[d], district: d, tier: 1, region: '' }, [d]);
  }
  for (const s of schools.SCHOOLS) add('institution', s, s.forms);
  for (const d of DOMAINS) add('domain', d, d.forms);
  for (const a of ARTIFACTS) add('artifact', a, a.forms);
  for (const p of TOPICS) add('topic', p, p.forms);
  for (const r of ROLES) add('role', r, r.forms);

  // 生活信号（身体/作息/口味/工具/消费/关系/情绪/职业/目标/时点）
  for (const s of signals.SIGNALS) {
    add(s.type, { label: s.label }, s.forms, { readings: s.readings, exclude: s.exclude });
  }

  // 重叠消解：长词优先（"上海市" 盖掉 "上海"）
  cands.sort((a, b) => b.length - a.length || a.index - b.index);
  const kept = [];
  for (const c of cands) {
    const clash = kept.some(k => c.index < k.index + k.length && k.index < c.index + c.length
      && !OVERLAPPABLE.has(c.type) && !OVERLAPPABLE.has(k.type));
    if (!clash) kept.push(c);
  }
  kept.sort((a, b) => a.index - b.index);

  // 同一处同一个词只留一次（"健身"既是习惯也是目标时，留先注册的那条）
  const seen = new Set();
  const out = [];
  for (const k of kept) {
    const key = k.index + '|' + k.word;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(k);
  }

  // 议题词如果只是领域词的"加长版"，留领域词就够
  const domains = out.filter(k => k.type === 'domain');
  const pruned = out.filter(k => {
    if (k.type !== 'topic') return true;
    return !domains.some(d => k.word.includes(d.word));
  });

  // 一句话里同一类型最多两条，保证拆出来的角度是分散的；
  // 总数留 7 个位置——三词以上的联合推导需要凑得齐三条线
  const picked = [];
  const perType = {};
  for (const k of pruned) {
    if (picked.length >= 7) break;
    const n = perType[k.type] || 0;
    if (n >= 2) continue;
    perType[k.type] = n + 1;
    picked.push(k);
  }
  return picked;
}

/* ═══════════════ 三、并行支路 ═══════════════ */

const DIM_OF_TYPE = {
  place: 'location', institution: 'identity', domain: 'identity',
  artifact: 'identity', topic: 'identity', role: 'identity',
  edu: 'identity', body: 'health', habit: 'routine', taste: 'interest', tool: 'skill',
  money: 'finance', relation: 'social', mood: 'personality',
  job: 'identity', pursuit: 'identity', time: 'routine'
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round2 = v => Math.round(v * 100) / 100;
const fill = (s, kw) => String(s || '').replace(/\$\{w\}/g, kw.word);

function branchesFor(kw, ctx) {
  const out = [];
  const fp = ctx.firstPerson;
  const questioning = /[?？]$|吗|呢/.test(ctx.text);

  // ── 生活信号：每条读数就是一条支路 ──
  if (kw.readings && kw.readings.length) {
    for (const r of kw.readings) {
      let conf = r.conf;
      if (fp && signals.PERSONAL.has(kw.type)) conf += 0.05;
      if (questioning) conf -= 0.04;
      out.push({
        dim: r.dim, kind: 'inference',
        title: fill(r.title, kw),
        detail: fill(r.detail, kw),
        confidence: round2(clamp(conf, 0.25, 0.92)),
        logic: fill(r.logic, kw)
      });
    }
    return out;
  }

  if (kw.type === 'place') {
    const p = kw.meta;
    const where = p.district ? `${p.city}·${p.district}` : p.city;
    out.push({
      dim: 'location', kind: 'inference',
      title: `在${where}活动`,
      detail: [p.region, p.tier === 1 ? '一线城市' : '区域中心'].filter(Boolean).join(' · '),
      confidence: (fp ? 0.72 : 0.58) + (p.district ? 0.06 : 0),
      logic: `出现地名「${kw.word}」${fp ? '，且是第一人称语境' : ''} → 学习或生活半径大概率落在这里`
    });
    out.push({
      dim: 'identity', kind: 'inference',
      title: `${p.city}本地学生或职场人`,
      detail: '城市决定了机会结构，也决定了作息',
      confidence: 0.44,
      logic: `在${p.city}处理具体事务的人，多半不是游客`
    });
  }

  if (kw.type === 'institution') {
    const s = kw.meta;
    out.push({
      dim: 'identity', kind: 'fact',
      title: `${s.short}在校或就职`,
      detail: `${s.full} · ${s.tag}`,
      confidence: 0.88,
      logic: `直接说出校名「${kw.word}」，这是原话陈述，不是推断`
    });
  }

  if (kw.type === 'domain') {
    const d = kw.meta;
    out.push({
      dim: 'identity', kind: 'inference',
      title: `${d.field}相关背景`,
      detail: `${d.faculty}类 · ${d.tag}`,
      confidence: 0.55,
      logic: `主动用「${kw.word}」这个词选题 → 受过这一行的训练`
    });
    out.push({
      dim: 'skill', kind: 'inference',
      title: `熟悉${d.field}的分析框架`,
      detail: '能自己定题目，说明不是第一次碰',
      confidence: 0.42,
      logic: '外行写不出带专业词的题目'
    });
  }

  if (kw.type === 'artifact') {
    const a = kw.meta;
    // 有工作信号时，产出物不代表学生
    const studentish = !WORK_SIGNALS.test(ctx.text);
    out.push({
      dim: 'identity', kind: 'inference',
      title: studentish ? `有${a.label}任务·可能在校` : `在做${a.label}`,
      detail: studentish ? '这是典型的学业产出物' : '职场同样要写这类东西',
      confidence: studentish ? a.studentSignal : 0.4,
      logic: `${a.label}是${studentish ? '课程/毕业环节的常见交付物' : '常见的职场交付物'}`
    });
    out.push({
      dim: 'skill', kind: 'inference',
      title: `${a.work}`,
      detail: '产出物能反推工作类型',
      confidence: 0.5,
      logic: `产出「${kw.word}」→ 工作内容包含${a.work}`
    });
  }

  if (kw.type === 'topic') {
    out.push({
      dim: 'identity', kind: 'inference',
      title: `关注${kw.meta.label}议题`,
      detail: `选题带政策色彩：「${kw.word}」`,
      confidence: 0.46,
      logic: '这类词一般出现在政策解读、课程作业或申论材料里'
    });
  }

  if (kw.type === 'role') {
    const r = kw.meta;
    out.push({
      dim: 'identity', kind: 'inference',
      title: r.label,
      detail: `「${kw.word}」是身份直通车`,
      confidence: r.conf,
      logic: r.note
    });
  }

  return out;
}

/* ═══════════════ 四、交叉印证 ═══════════════ */

/** 从关键词里挑出各类的第一个，方便写规则 */
function pick(keywords) {
  const one = t => keywords.find(k => k.type === t) || null;
  return {
    place: one('place'), school: one('institution'), domain: one('domain'),
    artifact: one('artifact'), topic: one('topic'), role: one('role'),
    body: one('body'), habit: one('habit'), taste: one('taste'), tool: one('tool'),
    money: one('money'), relation: one('relation'), mood: one('mood'),
    job: one('job'), pursuit: one('pursuit'), time: one('time')
  };
}

/**
 * 合流规则表
 * need  —— 需要哪几类词同时在场
 * skip  —— 其中某一类在场时，这条规则让位给更细的规则
 * base  —— 保底置信度；实际取值会高于参与支路的最高值（多信号互证）
 */
const CROSS_RULES = [
  {
    id: 'school-artifact', need: ['school', 'artifact'], dim: 'identity', base: 0.9,
    title: k => `${k.school.meta.short}在读，正在写${k.artifact.meta.label}`,
    detail: k => `${k.school.meta.full} · ${k.artifact.meta.label}`,
    logic: k => `「${k.school.word}」（校名）+「${k.artifact.word}」（学业产出）→ 该校学生，且手上有这篇东西`
  },
  {
    id: 'place-domain-artifact', need: ['place', 'domain', 'artifact'], dim: 'identity', base: 0.83,
    title: k => `在${k.place.meta.city}读${k.domain.meta.field}，正在写${k.artifact.meta.label}`,
    detail: k => `${k.domain.meta.faculty}类 · ${k.artifact.meta.label}`,
    logic: k => `地点「${k.place.word}」+ 领域「${k.domain.word}」+ 产出「${k.artifact.word}」→ 三条支路指向同一个身份`
  },
  {
    id: 'place-artifact', need: ['place', 'artifact'], skip: ['domain'], dim: 'identity', base: 0.74,
    title: k => `${k.place.meta.city}高校在读学生`,
    detail: k => `题目带${k.place.meta.city}，且是${k.artifact.meta.label}任务`,
    logic: k => `「${k.place.word}」给了地缘，「${k.artifact.word}」给了身份 → 大概率本地高校`
  },
  {
    id: 'domain-artifact', need: ['domain', 'artifact'], skip: ['place'], dim: 'identity', base: 0.68,
    title: k => `${k.domain.meta.faculty}类专业学生`,
    detail: k => `${k.domain.meta.field} · ${k.artifact.meta.label}`,
    logic: k => `领域「${k.domain.word}」+ 产出「${k.artifact.word}」→ 专业训练痕迹`
  },
  {
    id: 'role-artifact', need: ['role', 'artifact'], dim: 'identity', base: 0.86,
    title: k => `${k.role.meta.label}，手上有${k.artifact.meta.label}`,
    detail: k => `${k.artifact.meta.label} · ${k.role.meta.note}`,
    logic: k => `「${k.role.word}」（角色）+「${k.artifact.word}」（产出）→ 两条支路互相坐实`
  },
  {
    id: 'relation-artifact', need: ['relation', 'artifact'], skip: ['role'], dim: 'identity', base: 0.82,
    title: k => `在校生（合住关系 + ${k.artifact.meta.label}）`,
    detail: k => `「${k.relation.word}」与学业产出同时出现`,
    logic: k => `关系词「${k.relation.word}」+ 产出「${k.artifact.word}」→ 生活形态与学业任务同时成立`
  },
  {
    id: 'domain-topic', need: ['domain', 'topic'], dim: 'identity', base: 0.6,
    title: k => `研究${k.topic.meta.label}方向`,
    detail: k => `${k.domain.meta.field} × ${k.topic.meta.label}`,
    logic: k => `专业词与政策议题同时出现 → 选题落在${k.topic.meta.label}这一块`
  },
  {
    id: 'place-topic', need: ['place', 'topic'], skip: ['artifact'], dim: 'location', base: 0.54,
    title: k => `关注${k.place.meta.city}的${k.topic.meta.label}`,
    detail: () => '在地议题，通常与本地身份有关',
    logic: k => `「${k.place.word}」+「${k.topic.word}」→ 关心本地政策动向`
  },

  /* ── 生活维度：不靠学历也能合流 ── */
  {
    id: 'body-habit', need: ['body', 'habit'], dim: 'health', base: 0.78,
    title: k => `作息正在拖身体（${k.body.meta.label} × ${k.habit.meta.label}）`,
    detail: () => '症状和习惯能对上，不是偶发',
    logic: k => `身体信号「${k.body.word}」与作息「${k.habit.word}」同现 → 更像生活方式在收账，不像临时不适`
  },
  {
    id: 'mood-habit', need: ['mood', 'habit'], dim: 'personality', base: 0.8,
    title: k => `${k.mood.meta.label} × ${k.habit.meta.label}，电量在透支`,
    detail: () => '不是心情问题，是余量见底',
    logic: k => `情绪「${k.mood.word}」+ 习惯「${k.habit.word}」→ 消耗端和恢复端同时失衡`
  },
  {
    id: 'body-mood', need: ['body', 'mood'], dim: 'health', base: 0.74,
    title: k => '身心说的是同一件事',
    detail: k => `${k.body.meta.label}与${k.mood.meta.label}同时出现`,
    logic: k => `躯体信号「${k.body.word}」与情绪「${k.mood.word}」共现 → 大概率同一个源头`
  },
  {
    id: 'taste-place', need: ['taste', 'place'], dim: 'interest', base: 0.72,
    title: k => `${k.place.meta.city}的${k.taste.meta.label}地图可以直接用`,
    detail: () => '地点给了范围，口味给了筛选条件',
    logic: k => `「${k.place.word}」+「${k.taste.word}」→ 能直接报出店名和人均，不用反问`
  },
  {
    id: 'taste-money', need: ['taste', 'money'], dim: 'finance', base: 0.74,
    title: k => `要的是平价替代，不是贵的推荐`,
    detail: k => `${k.taste.meta.label} × 预算约束`,
    logic: k => `偏好「${k.taste.word}」+ 价格信号「${k.money.word}」→ 推荐必须带价位`
  },
  {
    id: 'mood-relation', need: ['mood', 'relation'], dim: 'social', base: 0.66,
    title: k => `情绪负荷大概率来自${k.relation.meta.label}这条线`,
    detail: () => '关系是这类情绪的常见源头',
    logic: k => `情绪「${k.mood.word}」+ 关系「${k.relation.word}」→ 压力有具体对象，不是一个"烦"字`
  },
  {
    id: 'tool-artifact', need: ['tool', 'artifact'], dim: 'skill', base: 0.8,
    title: k => `这份${k.artifact.meta.label}可以走技术路线`,
    detail: k => `${k.tool.meta.label} × ${k.artifact.meta.label}`,
    logic: k => `工具「${k.tool.word}」+ 产出「${k.artifact.word}」→ 能给代码和流程，不只给建议`
  },
  {
    id: 'tool-job', need: ['tool', 'job'], dim: 'identity', base: 0.85,
    title: k => `${k.job.meta.label}的技术画像清晰`,
    detail: k => `${k.job.word} × ${k.tool.word}`,
    logic: k => `职业「${k.job.word}」+ 工具「${k.tool.word}」→ 岗位和手上的东西对得上`
  },
  {
    id: 'domain-tool', need: ['domain', 'tool'], dim: 'skill', base: 0.78,
    title: k => `${k.domain.meta.field} × ${k.tool.meta.label}，能给到方法`,
    detail: () => '既有领域框架，也有落地工具',
    logic: k => `领域「${k.domain.word}」+ 工具「${k.tool.word}」→ 不用停留在概念层`
  },
  {
    id: 'pursuit-artifact', need: ['pursuit', 'artifact'], dim: 'routine', base: 0.76,
    title: k => `有硬截止，排期要倒着排`,
    detail: k => `${k.pursuit.word} × ${k.artifact.meta.label}`,
    logic: k => `目标「${k.pursuit.word}」+ 产出「${k.artifact.word}」→ 时间是不可谈判的约束`
  },
  {
    id: 'money-job', need: ['money', 'job'], dim: 'finance', base: 0.7,
    title: k => `收入结构清晰，预算该分层`,
    detail: k => `${k.job.meta.label} · ${k.money.word}`,
    logic: k => `职业「${k.job.word}」+ 钱「${k.money.word}」→ 支出建议要按固定/弹性分开`
  },
  {
    id: 'tool-pursuit', need: ['tool', 'pursuit'], dim: 'skill', base: 0.72,
    title: k => `学习路径可以按手上的工具走`,
    detail: k => `${k.tool.meta.label} × ${k.pursuit.word}`,
    logic: k => `工具「${k.tool.word}」+ 目标「${k.pursuit.word}」→ 缺的是练习路径，不是入门介绍`
  }
];

/**
 * 交叉推理：两条以上支路指向同一结论时，把它提出来并抬高置信度
 * @param {Array} keywords
 * @param {Array} branches 已算出的支路（用来取"参与支路的最高置信度"）
 */
function crossInfer(keywords, branches, ctx) {
  const k = pick(keywords);
  const out = [];

  for (const rule of CROSS_RULES) {
    if (!rule.need.every(t => k[t])) continue;
    if (rule.skip && rule.skip.some(t => k[t])) continue;

    const words = rule.need.map(t => k[t].word);
    const involved = branches.filter(b => words.includes(b.keyword));
    const top = involved.reduce((m, b) => Math.max(m, b.confidence || 0), 0);
    const conf = round2(clamp(Math.max(rule.base, top + 0.06), 0.4, 0.95));

    out.push({
      id: rule.id,
      words,
      dim: rule.dim,
      title: rule.title(k),
      detail: rule.detail(k),
      confidence: conf,
      logic: rule.logic(k)
    });
  }

  // 置信度优先，同一维度只留最强的一条，最多三条
  out.sort((a, b) => b.confidence - a.confidence);
  const picked = [];
  const dims = new Set();
  for (const c of out) {
    if (picked.length >= 3) break;
    if (dims.has(c.dim)) continue;
    dims.add(c.dim);
    picked.push(c);
  }
  return picked;
}

/* ═══════════════ 五、档案已知 ═══════════════ */

function readKnown(state) {
  // 只看还作数的那些：被他改口过的旧账（本科→研究生、熬夜→早睡）
  // 再拿来当"已知"，合流出来的结论会跟档案里的新说法打架
  const clues = ((state && state.clues) || []).filter(c => c && !c.supersededAt);
  const probes = (state && state.probes) || [];
  const known = {
    school: null, city: null, field: null, student: false,
    stack: false, goal: false,
    dims: new Set(), asked: new Set(),
    // 已经确认的话题 / 谓词：确认过的事，不再推第二遍
    topics: new Set(), preds: new Set()
  };
  for (const p of probes) if (p && p.key) known.asked.add(p.key);
  // 档案里确认过的事（直说的，或反复推到 88% 以上且不止一次的）
  for (const c of clues) {
    if (!topic.confirmed(c)) continue;
    const tp = topic.of(c);
    if (tp.key && !tp.key.startsWith('title:')) known.topics.add(tp.key);
    for (const p of tp.preds) known.preds.add(p);
  }

  for (const c of clues) {
    const blob = String(c.title || '') + ' ' + String(c.detail || '');
    known.dims.add(c.dim);
    if (!known.school) {
      const s = schools.detect(blob);
      if (s) known.school = s;
    }
    if (!known.city) {
      for (const p of PLACES) {
        if (p.forms.some(f => blob.includes(f))) { known.city = p.city; break; }
      }
    }
    if (!known.field) {
      const d = DOMAINS.find(x => x.forms.some(f => blob.includes(f)));
      if (d && c.dim === 'identity') known.field = d.field;
    }
    if (!known.stack && c.dim === 'skill' && /Python|C\+\+|JavaScript|主力/.test(blob)) known.stack = true;
    if (!known.goal && c.dim === 'routine' && /截止/.test(blob)) known.goal = true;
    if (!known.student && /学生|在读|研究生|本科|读研|读博/.test(blob)) known.student = true;
  }
  return known;
}

/**
 * 这条推断，档案里是不是已经答过了？
 *
 * 已确认的事实（或反复推到 88% 以上、不止一次的结论）不再当成"新发现"写一遍。
 * 认法只有两种，都很窄：
 *   · 话题一模一样（sleep:debt 就还是 sleep:debt）；
 *   · 核心谓词对得上——弱身份猜测（"上海本地学生或职场人" 44%）沾上一个已知身份
 *     （"研究生在读"里蕴含的 role:student）就算答过；强结论要全部谓词都对上。
 * 睡眠、口味、情绪这些没有"确认"的门槛，照推不误。
 */
function isKnown(b, known) {
  if (!known || !known.topics || !known.topics.size) return false;
  const tp = topic.of({ dim: b.dim, title: b.title, detail: b.detail, confidence: b.confidence });
  if (tp.key && known.topics.has(tp.key)) return true;
  const core = topic.corePreds(tp.preds);
  if (!core.length) return false;
  const hit = core.filter(p => known.preds.has(p));
  if ((Number(b.confidence) || 0) <= 0.6) {
    // 弱推断：沾上一个已知身份就算答过
    if (hit.length) return true;
    /*
     * 身份一个都没对上、但地点早就确认过的弱猜测（"上海本地学生或职场人"）：
     * 它唯一的新信息是那个猜出来的身份，地点那半句档案里写着——
     * 这种也不再当新发现记一遍。
     */
    const city = Array.from(tp.preds).filter(p => p.startsWith('city:'));
    if (city.length && city.every(p => known.preds.has(p))) return true;
    return false;
  }
  return hit.length === core.length;
}

/* ═══════════════ 六、追问 ═══════════════ */

/**
 * 追问候选表
 * priority 高的先问；每条都必须能换来一份具体交付物
 */
function probeCandidates(keywords, cross, ctx) {
  const known = ctx.known || {};
  const k = pick(keywords);
  const cands = [];

  const artifact = k.artifact ? k.artifact.meta : null;
  const studentish = cross.some(c => /学生|在读/.test(c.title))
    || (!!artifact && !WORK_SIGNALS.test(ctx.text) && artifact.studentSignal >= 0.55);

  /* 1. 学校 → 该校专属模板 */
  if (studentish && !known.school) {
    const city = (k.place && k.place.meta.city) || known.city || '';
    const citySchools = city ? schools.inCity(city) : [];
    if (citySchools.length) {
      const kind = artifact ? artifact.kind : 'thesis';
      const label = artifact ? artifact.label : '论文';
      cands.push({
        key: 'school', priority: 90, city, kind,
        question: `推测你可能是${city}的高校大学生。告诉我你是哪个学校的——我给你一份该校专属的${label}模板。`,
        reason: cross.length ? cross[0].logic
          : `「${artifact ? artifact.label : '这个话题'}」像是学业任务，但还缺学校这块拼图`,
        options: citySchools.slice(0, 3).map(s => s.full).concat(['其他学校，我说']),
        unlock: 'school-template',
        meta: { city, kind }
      });
    }
  }

  /* 2. 技术栈 → 能跑起来的最小骨架 */
  if (k.tool && !known.stack) {
    // 只在他没说自己用哪门语言时才问（"编程/开发工具"是泛称）
    const vague = /^(编程|开发工具)$/.test(k.tool.meta.label || '');
    if (vague) {
      cands.push({
        key: 'stack', priority: 80,
        question: '这活儿是代码。你主力用哪门语言？我给你一段能直接跑起来的骨架，不是教程。',
        reason: `工具词「${k.tool.word}」出现，但不知道你手上是哪一套`,
        options: ['Python', 'C++', 'JavaScript', '我说别的'],
        unlock: 'stack-skeleton',
        meta: { task: artifact ? artifact.label : '' }
      });
    }
  }

  /* 3. 方向 → 那个方向的写法框架（只对学业类产出物问，且确实不知道方向） */
  if (k.artifact && k.artifact.meta.studentSignal >= 0.5 && !k.domain && !known.field) {
    cands.push({
      key: 'major', priority: 70,
      question: `这份${k.artifact.meta.label}落在哪个方向？给我一个词，我按那个方向的写法给你骨架。`,
      reason: `产出物「${k.artifact.word}」明确了，但方向还没落地`,
      options: ['经管', '工科', '人文社科', '我说别的'],
      unlock: 'field-framework',
      meta: { label: k.artifact.meta.label, kind: k.artifact.meta.kind }
    });
  }

  /* 4. 城市 → 本地口味清单 */
  if (k.taste && !k.place && !known.city) {
    cands.push({
      key: 'city', priority: 60,
      question: `你在哪个城市？我把那边的${k.taste.meta.label}按人均排一遍。`,
      reason: `口味「${k.taste.word}」有了，但缺城市这块，报不出店名`,
      options: ['上海', '北京', '成都', '我说别的'],
      unlock: 'city-list',
      meta: { taste: k.taste.meta.label }
    });
  }

  /* 5. 期限 → 倒排到天 */
  if ((k.pursuit || /答辩|截止|ddl|DDL|交稿/.test(ctx.text)) && !known.goal) {
    const word = k.pursuit ? k.pursuit.word : (k.artifact ? k.artifact.meta.label : '截止');
    cands.push({
      key: 'goal', priority: 50,
      question: `「${word}」这事还剩多久？给个大概，我按剩下的时间倒排到天。`,
      reason: '有明确的截止压力，排期方式比决心更重要',
      options: ['还剩一周', '还剩一个月', '还有三个月'],
      unlock: 'countdown-plan',
      meta: {}
    });
  }

  return cands;
}

/**
 * 决定这一轮要不要开口问。
 * 只在"问一句就能换来一份具体东西"时才问——不为聊天而问。
 */
function makeProbe(keywords, cross, ctx) {
  const known = ctx.known || {};
  // 已经有一张追问卡挂着，就不再堆第二张
  if (ctx.openProbe) return null;

  const cands = probeCandidates(keywords, cross, ctx)
    .filter(c => !known.asked.has(c.key))
    .sort((a, b) => b.priority - a.priority);

  if (!cands.length) return null;
  const top = cands[0];
  return {
    key: top.key, city: top.city, kind: top.kind,
    question: top.question, reason: top.reason, options: top.options,
    unlock: top.unlock, meta: top.meta || {}
  };
}

/* ═══════════════ 七、主入口 ═══════════════ */

/**
 * @param {string} text  用户原话
 * @param {object} state 当前档案
 * @returns {{keywords, branches, cross, probe, clues, artifact, topicWord}}
 */
function reason(text, state, opt) {
  const t = String(text || '');
  const firstPerson = /我/.test(t);
  const openProbe = ((state && state.probes) || []).find(p => p && p.status === 'open') || null;
  const ctx = { text: t, firstPerson, known: readKnown(state), openProbe };

  const keywords = extractKeywords(t);
  if (!keywords.length) {
    return {
      keywords: [], branches: [], cross: [], deep: [], probe: null,
      clues: [], artifact: null, topicWord: '', corroborated: [],
      chainStats: { atoms: 0, steps: 0, maxDepth: 0 }
    };
  }

  /*
   * 已经确认过的事不再推第二遍。
   * 被挡下的那些不白挡：记进 corroborated，落库时给档案里那条加一次印证——
   * 可信度上去，条数不变。
   */
  const corroborated = [];
  const skipKnown = b => {
    if (!isKnown(b, ctx.known)) return false;
    const k = topic.of({ dim: b.dim, title: b.title, detail: b.detail }).key;
    if (k && !k.startsWith('title:')) corroborated.push(k);
    return true;
  };

  // 并行：每个词各跑各的支路
  const branches = [];
  for (const kw of keywords) {
    for (const b of branchesFor(kw, ctx)) {
      if (skipKnown(b)) continue;
      branches.push(Object.assign({ keyword: kw.word, keywordType: kw.type }, b));
    }
  }

  // 交叉：支路合流
  const cross = crossInfer(keywords, branches, ctx).filter(c => !skipKnown(c));

  // 联合：三个词以上 / 两跳 / 旧档 × 新话。这一层比 cross 深，结论是
  // "会怎样、代价在哪、下一步做什么"，不是把词换个说法再讲一遍。
  // 旁路（局内不上账）时整段不带旧档——他说"这一轮别记账"，就不能拿旧事去套他。
  const chained = chain.build({ text: t, keywords, state, noPast: !!(opt && opt.noPast) });

  // 一句话最多铺 8 条支路：再多就成了噪音，反而看不清哪条最硬
  let shown = branches;
  if (branches.length > 8) {
    const keep = new Set(branches.slice().sort((a, b) => b.confidence - a.confidence).slice(0, 8));
    shown = branches.filter(b => keep.has(b));
  }

  // 换成可落库的线索：深层结论排前面——它比任何一条支路都值钱，
  // 归档时被条数上限挤掉就白推了。
  // 深层结论也可能落在"已经确认过"的话题上（旧档 × 新话最容易这样），一并挡掉。
  const deepKept = chained.deep.filter(c => !skipKnown(c));
  const deepClues = deepKept.map(c => ({
    dim: c.dim,
    kind: 'inference',
    title: c.title.slice(0, 24),
    detail: c.detail,
    confidence: c.confidence,
    evidence: t.slice(0, 40),
    reasoning: c.logic,
    keyword: c.words.join(' × '),
    crossWords: c.words.slice(0, 4),
    depth: c.depth,
    via: c.via,
    parents: c.parents.slice(0, 2),
    pastWords: c.past.slice(0, 3),
    next: c.next,
    source: 'chain'
  }));

  const clues = deepClues.concat(shown.map(b => ({
    dim: b.dim,
    kind: b.kind,
    title: b.title.slice(0, 24),
    detail: b.detail,
    confidence: b.confidence,
    evidence: t.slice(0, 40),
    reasoning: b.logic,
    keyword: b.keyword
  }))).concat(cross.map(c => ({
    dim: c.dim,
    kind: 'inference',
    title: c.title.slice(0, 24),
    detail: c.detail,
    confidence: c.confidence,
    evidence: t.slice(0, 40),
    reasoning: c.logic,
    keyword: c.words.join(' × '),
    crossWords: c.words
  })));

  const probe = makeProbe(keywords, cross, ctx);
  const artifactKw = keywords.find(k => k.type === 'artifact');
  const topicKw = keywords.find(k => k.type === 'topic');

  // 出去之前把词表瘦身：readings 只用于算支路，不必落库/传前端
  const slim = keywords.map(k => ({ word: k.word, type: k.type, index: k.index, meta: k.meta }));

  return {
    keywords: slim, branches: shown, cross, deep: deepKept, probe, clues,
    artifact: artifactKw ? artifactKw.meta : null,
    topicWord: topicKw ? topicKw.word : '',
    // 被"已确认"挡下的那些话题：落库时给原条加一次印证，不新增条目
    corroborated: Array.from(new Set(corroborated)),
    chainStats: { atoms: chained.atoms.length, steps: chained.steps.length, maxDepth: chained.maxDepth }
  };
}

/* ═══════════════ 八、追问的回答 ═══════════════ */

const ACK = /^(好的?|好滴|嗯+|行|可以|谢谢|收到|没事|算了|不用|不必|ok|OK)[。！!～~，, ]*$/;
const TIMEISH = /点|明天|今天|后天|周[一二三四五六日]|下周/;
/** 期限类回答：必须有"数量+单位"，"天天打游戏"不算 */
const GOAL_ANSWER = /(还剩|还有|只剩|就剩|不到|大概|差不多)?\s*(\d+|[一二三四五六七八九十两几半])\s*(天|周|个?月|年|星期)|说不准|不知道|没定|没想好/;
/**
 * 一句话在讲"发生了一件什么事"，不是在给一个词：
 * 「和室友吵架了」「今天加班」「面试又挂了」——这些是新的正事，别当成上一次追问的答案。
 * 问"论文落在哪个方向"，回一句"和室友吵架了"，既答不上来，还把这句话吞了。
 */
const EVENTY = /吵架|吵了|闹了|闹矛盾|分手|辞职|加班|失眠|没睡着|生病|发炎|写不完|写不下去|卡住|卡在|[烦累郁闷惨]|焦虑|压力|崩溃|难受|委屈|被骂|挂了/;
/** 句末带这些，说明是一句话（"吵架了"），不是一个词（"经管"） */
const SENTENCEY = /[了着过啊呀呢吧嘛哦]$/;

/**
 * 在用户这句话里找"对某个未决追问的回答"
 * @returns {{probe, school?, answer?, ambiguous?}|null}
 */
function matchProbeAnswer(text, probes) {
  const t = String(text || '').trim();
  if (!t || t.length > 60) return null;
  const open = (probes || []).filter(p => p && p.status === 'open');
  if (!open.length) return null;
  /*
   * 先判"这根本不是答案"：他回一句"何意味""纳尼""滚"，
   * 以前会被下面的自由回答兜底吞成"技术栈：何意味"。
   * 追问卡只收真答得上来的东西，反问和口头语一律让路。
   */
  // 学校那张卡认"不方便/你猜"这种含糊回答，单独放行
  const schoolish = /其他学校|别的学校|不方便|不告诉你|猜猜/.test(t);
  if (reply.nonAnswer(t).hit && !schoolish) return null;

  for (const p of open) {
    if (p.key === 'school') {
      const s = schools.detect(t);
      if (s) return { probe: p, school: s };
      const g = schools.guessName(t);
      if (g) return { probe: p, school: schools.resolve(g) };
      if (/其他学校|别的学校|不方便|不告诉你|猜猜/.test(t)) {
        return { probe: p, school: null, ambiguous: true };
      }
    } else if (p.key === 'stack') {
      if (/python|py$|c\+\+|cpp|c语言|java|javascript|node|typescript|ts$|go$|rust|前端|后端/i.test(t)) {
        return { probe: p, answer: t };
      }
    } else if (p.key === 'major') {
      if (DOMAINS.some(d => d.forms.some(f => t.includes(f))) || /经管|工科|理科|文科|社科|人文|医科|商科/.test(t)) {
        return { probe: p, answer: t };
      }
    } else if (p.key === 'city') {
      if (PLACES.some(x => x.forms.some(f => t.includes(f))) || Object.keys(DISTRICTS).some(d => t.includes(d))) {
        return { probe: p, answer: t };
      }
    } else if (p.key === 'goal') {
      if (t.length <= 24 && GOAL_ANSWER.test(t)) {
        return { probe: p, answer: t };
      }
    }
  }

  // 自由回答：最近那张卡还新鲜，用户又只吐了个词，就当是回答
  // （只在"纯词"时才认：带标点、带动词、带时间的都是新话题，不能吞掉）
  const last = open[open.length - 1];
  const fresh = last.at ? (Date.now() - new Date(last.at).getTime() < 30 * 60000) : true;
  /*
   * "纯词"才认，而且不能带"了/着/过"——
   * 「楼下新开了家店」也就七个字，长度和"上海"一样，以前被当成一句城市回答了，
   * 于是回一句"楼下新开了家。那我把那边的店按人均排一遍"，像在复读半个句子。
   * 带这些字的是叙事，不是填格子的词。
   */
  const bare = /^[\u4e00-\u9fa5A-Za-z0-9+.#\-\s]{1,8}$/.test(t) && !/[了着过]/.test(t);
  const requesty = /想|要|帮|给|写|做|去|吃|看|听|买|找|提醒|安排|吗|？|\?/.test(t);
  // 说的是"出了什么事"（和室友吵架了），不是给一个词：新话题，不能吞
  const eventy = EVENTY.test(t) || SENTENCEY.test(t);
  if (fresh && ['stack', 'major', 'city', 'goal'].includes(last.key)
    && bare && !ACK.test(t) && !requesty && !TIMEISH.test(t) && !eventy) {
    return { probe: last, answer: t };
  }
  return null;
}

/**
 * 回答追问 → 产出一段话 + 一份专属交付物
 */
function resolveProbe(hit, ctx) {
  const p = hit.probe;

  if (p.key === 'school') {
    if (hit.ambiguous || !hit.school) {
      return {
        reply: '那我换个问法：学校名给我三个字就行。给不出也没关系，我按通用规范先摆骨架。',
        payload: null,
        clues: []
      };
    }
    const s = hit.school;
    const city = p.city || (s && s.city) || '';
    const payload = schools.buildTemplate(s, { kind: p.kind, city });
    const reply = s.generic
      ? `「${s.full}」。这所学校我手上没有专属档案，就按通用规范给你——页边距和页眉页脚回校再对一遍。`
      : `${s.full}。记下了。${s.strengths}。模板按${s.short}的口径给你，格式条款在第二条里。`;
    return {
      reply,
      payload,
      clues: [{
        dim: 'identity', kind: 'fact',
        title: `${s.short}在读`,
        detail: `${s.full}${s.city ? ' · ' + s.city : ''}`,
        confidence: 0.9,
        evidence: String((ctx && ctx.text) || s.full).slice(0, 40),
        reasoning: `用户回答了追问，直接给出校名「${s.full}」`
      }]
    };
  }

  const answer = String(hit.answer || (ctx && ctx.text) || '').trim();
  const res = deliver.forProbe({ key: p.key, meta: p.meta || {}, answer }, { text: answer });
  if (res) return res;

  return {
    reply: '记下了。这条我留在笔记里，后面会用上。',
    payload: null,
    clues: []
  };
}

module.exports = {
  PLACES, DISTRICTS, DOMAINS, ARTIFACTS, TOPICS, ROLES,
  extractKeywords, reason,
  matchProbeAnswer, resolveProbe, readKnown,
  DIM_OF_TYPE, TYPE_LABEL: signals.TYPE_LABEL,
  PROBE_PRIORITY: { school: 90, stack: 80, major: 70, city: 60, goal: 50 }
};
