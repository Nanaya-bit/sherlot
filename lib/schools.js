'use strict';
/**
 * 学校库
 *  — 校名 / 别名识别（供推理内核拆词用）
 *  — 按学校 + 文档类型生成「专属模板」交付物
 *
 * 说明：各校格式条款以常见做法整理，交付物里会明确标注
 *      "以本校研究生院/教务处当年通知为准"，不假装是官方文件。
 */

const SCHOOLS = [
  {
    full: '同济大学', short: '同济', city: '上海', tag: '工科·建筑·汽车·土木',
    forms: ['同济大学', '同济'],
    strengths: '工科底子硬，评审最看方法与实验闭环，不太吃漂亮话',
    quirks: [
      '封面用研究生院统一模板，中英文题目并列，学号/姓名/导师三样缺一不可',
      '参考文献 GB/T 7714—2015 顺序编码，正文上标 [1]，综述里也要编号',
      '送盲审要单独出一版：删致谢、删个人成果、删页眉校名'
    ]
  },
  {
    full: '复旦大学', short: '复旦', city: '上海', tag: '综合·新闻·经济·文科·社科',
    forms: ['复旦大学', '复旦'],
    strengths: '文科与社科强，重问题意识和论证密度，忌讳堆材料',
    quirks: [
      '章标题居中、节标题左对齐，编号到三级（1.1.1）为止，不再往下拆',
      '摘要要求 300—500 字，关键词 3—5 个，英文摘要单独一页',
      '引用外文文献不少于总数的三分之一（社科方向常见要求）'
    ]
  },
  {
    full: '上海交通大学', short: '上海交大', city: '上海', tag: '工科·医学·经管·理科',
    forms: ['上海交通大学', '上海交大', '上交大'],
    strengths: '工科与医学双强，格式审查严格到页边距，早动手早省事',
    quirks: [
      '页边距上 3.0 / 下 2.5 / 左 3.0 / 右 2.5 cm，装订线另留 0.5cm',
      '图表须有中英文双语题注，图题在下、表题在上',
      '参考文献用顺序编码制，且必须与正文引用一一对应，多一条都算错'
    ]
  },
  {
    full: '华东师范大学', short: '华东师大', city: '上海', tag: '师范·教育·心理',
    forms: ['华东师范大学', '华东师大', '华师大'],
    strengths: '教育与心理见长，重研究设计，问卷和量表要说清来源与信效度',
    quirks: [
      '正文小四宋体、行距 1.5 倍，页眉写"华东师范大学XX学位论文"',
      '实证类必须交代样本量、抽样方式、量表来源与信效度系数',
      '附录放完整问卷或访谈提纲，正文里只放节选'
    ]
  },
  {
    full: '上海财经大学', short: '上财', city: '上海', tag: '财经·会计·金融',
    forms: ['上海财经大学', '上海财大', '上财'],
    strengths: '财经专业，数据与计量是命门，描述统计先摆出来再讲结论',
    quirks: [
      '实证章节要有描述性统计、相关性、稳健性三张表，缺一张就被追问',
      '数据来源必须写明口径与年份，Wind/CSMAR 要标库名和提取日期',
      '政策建议要能对应到前面的实证结论，不能各说各话'
    ]
  },
  {
    full: '上海外国语大学', short: '上外', city: '上海', tag: '外语·传播·国别',
    forms: ['上海外国语大学', '上外'],
    strengths: '语言与国别研究见长，一手外文材料是加分项',
    quirks: [
      '外文文献比例要求高，译文引用需标注原文页码',
      '人名地名首次出现给原文，之后统一译名，全文不得混用',
      '附录常要求附术语对照表'
    ]
  },
  {
    full: '华东理工大学', short: '华理', city: '上海', tag: '化工·材料·生工',
    forms: ['华东理工大学', '华理'],
    strengths: '化工与材料强，实验记录与数据处理规范是底线',
    quirks: [
      '实验章须写清试剂规格、仪器型号、平行实验次数',
      '图表用三线表，单位统一 SI，有效数字全文一致',
      '原始数据与谱图放附录，正文只放处理后结果'
    ]
  },
  {
    full: '东华大学', short: '东华', city: '上海', tag: '纺织·服装·设计',
    forms: ['东华大学', '东华'],
    strengths: '纺织与设计见长，图文并重，作品集与文字部分同等重要',
    quirks: [
      '设计类需附作品集与设计说明，图片分辨率不低于 300dpi',
      '色彩稿与黑白稿各交一份，盲审版去作者信息',
      '参考文献与图录分开列'
    ]
  },
  {
    full: '上海大学', short: '上大', city: '上海', tag: '综合·电影·社会',
    forms: ['上海大学', '上大'],
    strengths: '综合性强，社会学与影视方向重田野与文本分析',
    quirks: [
      '章节标题层级不超过三级，编号连续不跳号',
      '访谈类材料须做匿名化处理并说明伦理审查情况',
      '参考文献中近五年文献占比建议过半'
    ]
  },
  {
    full: '浙江大学', short: '浙大', city: '杭州', tag: '综合·工科·农学',
    forms: ['浙江大学', '浙大'],
    strengths: '工科与农学强，交叉学科选题多，评审喜欢看创新点是否站得住',
    quirks: [
      '创新点要单独成段，且每一条都能在正文找到对应证据',
      '参考文献建议不少于 60 篇，外文占比不低于三分之一',
      '答辩 PPT 一般 12—15 分钟，留 5 分钟提问'
    ]
  },
  {
    full: '南京大学', short: '南大', city: '南京', tag: '综合·文理',
    forms: ['南京大学', '南大'],
    strengths: '文理基础学科强，重文献功底与论证的克制',
    quirks: [
      '文献综述不得写成流水账，要按学派的争论组织',
      '注释与参考文献二选一，全文统一，不可混用',
      '正文页脚连续编码，封面不编页码'
    ]
  },
  {
    full: '清华大学', short: '清华', city: '北京', tag: '工科·建筑·经管',
    forms: ['清华大学', '清华'],
    strengths: '工科与建筑顶尖，规范细到字号，格式错一样被打回',
    quirks: [
      '严格按《清华大学研究生学位论文写作指南》排版，模板不要自己改',
      '图表编号按章走（图 3-1、表 3-1），全文统一',
      '查重与格式审查是两道独立关卡，格式不过不给送审'
    ]
  },
  {
    full: '北京大学', short: '北大', city: '北京', tag: '综合·人文·社科',
    forms: ['北京大学', '北大'],
    strengths: '人文社科见长，重问题的新意与材料的原创性',
    quirks: [
      '摘要与结论不得重复，结论要写局限与后续',
      '引用古籍与外文须给版本信息',
      '页眉页脚按院系模板，不同院系要求不一，去问教务'
    ]
  }
];

/** 通用条款：任何学校都成立的那部分 */
const COMMON = [
  'A4 纸单面（部分学校要求双面），正文小四号，行距 1.5 倍',
  '图表必须"先文中提及、后出现"，图题在下、表题在上',
  '参考文献统一一种格式，正文引用与文末列表一一对应',
  '目录自动生成，页码与正文一致，别手打'
];

const GENERIC_QUIRKS = [
  '封面、页眉、页码三处的校名/论文题目写法必须完全一致',
  '格式细节各院系有差异，交之前找教务要一份本院系模板',
  '查重报告与格式审查通常分开进行，先过格式再谈内容'
];

/* ───────────── 识别 ───────────── */

/** 在文本里找校名，返回 SCHOOLS 中的条目（找不到返回 null） */
function detect(text) {
  const t = String(text || '');
  let best = null;
  for (const s of SCHOOLS) {
    for (const f of s.forms) {
      const i = t.indexOf(f);
      if (i === -1) continue;
      if (!best || f.length > best.form.length) best = { school: s, form: f, index: i };
    }
  }
  return best ? best.school : null;
}

/** 从"上海师范大学"这类未收录校名里抠出校名 */
const NAME_STOP = /[我你他她它读于的了想把要帮给去来到这那有没不别很就会说写做干是在]/;

function guessName(text) {
  const t = String(text || '');
  const re = /([\u4e00-\u9fa5]{2,10}(?:大学|学院))/g;
  let m, best = null;
  while ((m = re.exec(t))) {
    const name = m[1];
    if (name.length < 4) continue;                       // 「大学」两个字不算校名
    const base = name.replace(/(大学|学院)$/, '');
    if (base.length < 2) continue;
    if (NAME_STOP.test(base)) continue;                  // 「我在读」「你上的」这类不是校名
    if (!best || name.length > best.length) best = name;
  }
  return best;
}

/** 某城市的学校（给追问选项用） */
function inCity(city) {
  const list = SCHOOLS.filter(s => s.city === city);
  return list.length ? list : [];
}

/** 把任意校名规范成可交付的"学校对象" */
function resolve(name) {
  const hit = detect(name);
  if (hit) return hit;
  const g = guessName(name);
  if (!g) return null;
  return {
    full: g, short: g.replace(/(大学|学院)$/, ''), city: '', tag: '未收录',
    forms: [g], generic: true,
    strengths: '这所学校我手上没有专属档案，就按通用规范给你',
    quirks: GENERIC_QUIRKS
  };
}

/* ───────────── 交付物 ───────────── */

const KIND_LABEL = {
  report: '调研报告',
  thesis: '学位论文',
  coursework: '课程论文',
  proposal: '开题报告',
  generic: '写作任务'
};

const OUTLINE = {
  report: [
    '一、问题：这份调研要回答哪一个问题（一句话，写不出来就是还没想清）',
    '二、设计：调研对象 / 样本量 / 方法（问卷、访谈、实地、二手数据）',
    '三、发现：三条主结论，每条配一个证据（数据点、原话、案例）',
    '四、建议：一条发现对一条建议，不要多也不要少',
    '五、附录：问卷全文、访谈提纲、原始数据表'
  ],
  thesis: [
    '第 1 章 绪论：背景 → 问题 → 意义 → 本文工作（3 页内）',
    '第 2 章 文献综述：按方法族分类，每类末尾点出不足',
    '第 3 章 方法/模型：先给总框架图，再逐模块展开',
    '第 4 章 实验与分析：数据集、指标、基线、消融，缺一不可',
    '第 5 章 结论与展望：结论对应贡献，展望写两条真实局限'
  ],
  coursework: [
    '引言：把题目翻译成一个可争论的判断',
    '文献：三到五篇核心，讲清它们的分歧在哪',
    '分析：自己的论证，一段一个论点',
    '结论：回答引言里那个判断，不要引入新东西'
  ],
  proposal: [
    '背景与问题：为什么现在值得做',
    '研究目标：一句话主目标 + 三条子目标',
    '方法路线：技术路线图，标出关键节点',
    '进度安排：按周排，留出两周缓冲',
    '预期成果：论文 / 系统 / 报告，写清可验收的标准'
  ],
  generic: [
    '目标：这件事做完，什么算完成',
    '材料：手上已有什么，还缺什么',
    '步骤：拆成三到五步，每步都能独立验收',
    '收尾：交付物放哪、给谁、什么格式'
  ]
};

/** 生成专属交付物 */
function buildTemplate(school, opts) {
  const o = opts || {};
  const kind = OUTLINE[o.kind] ? o.kind : 'generic';
  const label = KIND_LABEL[kind];
  const name = school ? school.full : '你的学校';
  const where = (o.city || (school && school.city) || '').trim();

  const head = [
    (school && school.generic)
      ? `「${name}」我没收录，所以下面这套是通用规范，你拿回本校模板后对一遍页边距和页眉就成`
      : `${name}的${label}，骨架照这个摆，格式条款别自己发明`,
    where ? `题目里带着「${where}」，本地材料（统计年鉴、区级公报、政府工作报告）先用起来，比二手综述硬` : ''
  ].filter(Boolean).join('；') + '。';

  const quirks = (school && school.quirks ? school.quirks : GENERIC_QUIRKS).slice(0, 3);
  const steps = kind === 'report'
    ? [
      '前 40 分钟：只写"问题"和"设计"两节，写不出问题就先列三个候选，扔掉两个',
      '中间 60 分钟：把已有材料按"发现"归堆，缺的标 TODO，别现编数字',
      '最后 20 分钟：把每条建议倒推回一条发现，对不上的删掉'
    ]
    : [
      '前 40 分钟：把已有素材贴进对应章节，先让文章有骨头',
      '中间 60 分钟：只攻最难的那一章，图先占位，别纠结措辞',
      '最后 20 分钟：通读摘要与结论，两段必须一一对应'
    ];

  return {
    title: `${name} · ${label}模板`,
    intro: head,
    sections: [
      { heading: '骨架（照这个摆）', items: OUTLINE[kind] },
      { heading: `${name}的硬要求`, items: quirks.concat(COMMON.slice(0, 1)) },
      { heading: '接下来怎么动手', items: steps }
    ],
    closing: (school && school.strengths)
      ? school.strengths
      : '先把骨架摆出来，剩下的都是填。',
    sources: [
      `${name}研究生院/教务处常见格式要求`,
      'GB/T 7714—2015',
      '以本校当年通知为准'
    ]
  };
}

module.exports = {
  SCHOOLS, COMMON, GENERIC_QUIRKS, KIND_LABEL, OUTLINE,
  detect, guessName, inCity, resolve, buildTemplate
};
