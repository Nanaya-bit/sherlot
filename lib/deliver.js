'use strict';
/**
 * Sherlot · 追问的兑现
 *
 * 追问的规矩只有一条：问一句，就得换来一份能直接用的东西。
 * 这里放着各类追问的"兑现物"——学校模板在 schools.js，其余在这里：
 *   stack  技术栈 → 能跑起来的最小骨架
 *   major  方向   → 那个方向的写法/分析框架
 *   city   城市   → 按人均排好的口味清单
 *   goal   期限   → 倒排到天的计划
 */

/* ─────────────── 技术栈 ─────────────── */

const STACKS = {
  python: {
    name: 'Python',
    title: 'Python 最小可跑骨架',
    intro: '不给你讲语法。三个文件，先让它跑出第一行结果，再往里填。',
    sections: [
      {
        heading: '先跑起来',
        items: [
          '建环境：python -m venv .venv，再 .venv\\Scripts\\activate（PowerShell 若报错先跑 Set-ExecutionPolicy RemoteSigned）',
          '装依赖只装当下要用的：pip install requests pandas',
          '运行：python main.py；先让它打印出东西，再谈结构'
        ]
      },
      {
        heading: '三个文件就够',
        items: [
          'main.py：只做“读入 → 处理 → 输出”三段，中间不留业务细节',
          'core.py：真正的逻辑放这里，函数入参出参写全，方便单测',
          'config.py：路径、常量、阈值集中放，别散落在函数里'
        ]
      },
      {
        heading: '调试顺序',
        items: [
          '报错先读最后一行，再看第一个 File 行——中间那些大多是调用栈噪音',
          '在可疑处 print(type(x), len(x))，比盯着代码猜快十倍',
          '卡住超过 20 分钟就写个 3 行的最小复现，问题往往自己就露出来了'
        ]
      },
      {
        heading: '常见坑',
        items: [
          '路径用 pathlib.Path，别手拼字符串，Windows 的反斜杠最容易出事',
          '中文写文件统一 encoding="utf-8"，否则 Excel 打开是乱码',
          '循环里别反复读写文件，攒够一次写'
        ]
      }
    ],
    closing: '先跑通，再优雅。跑不通的优雅一文不值。',
    sources: ['Python 官方 venv 文档', 'PEP 8']
  },
  cpp: {
    name: 'C/C++',
    title: 'C++ 最小可跑骨架',
    intro: 'C++ 的坑多半不在语法，在环境和边界。先把这两样按住。',
    sections: [
      {
        heading: '先跑起来',
        items: [
          'VS2022：新建“空项目”→ 添加 main.cpp → 右键设为启动项 → Ctrl+F5',
          '命令行：g++ -std=c++17 -Wall main.cpp -o main，加 -Wall 让警告替你找 bug',
          '先写一个只输出 hello 的 main，确认工具链通了再写业务'
        ]
      },
      {
        heading: '结构',
        items: [
          'main.cpp：只做输入解析与调用，逻辑别堆在 main 里',
          '把每个功能写成函数，参数用 const 引用传大对象（const vector<int>&）',
          '开数组前先想清楚上界，竞赛题按数据范围 +5 留余量'
        ]
      },
      {
        heading: '最容易错的三处',
        items: [
          '数组越界不报错、只崩或乱值——循环条件用 < 不用 <=',
          '整数除法：5/2 是 2，要小数先乘 1.0',
          '局部变量没初始化就是随机值，声明时就给 0'
        ]
      },
      {
        heading: '调试顺序',
        items: [
          '先编译零警告，再看逻辑',
          '用断点看变量，比 printf 更快定位是哪一步开始不对',
          '样例过了不算过：自己造 0、1、最大值三个边界'
        ]
      }
    ],
    closing: '把边界想清楚，比多写一百行更有用。',
    sources: ['C++17 标准', 'Visual Studio 2022 文档']
  },
  js: {
    name: 'JavaScript',
    title: 'JavaScript 最小可跑骨架',
    intro: '前端和后端都是同一套骨架：先有输出，再有分层。',
    sections: [
      {
        heading: '先跑起来',
        items: [
          'Node 环境：node main.js；浏览器环境：index.html 里引 <script type="module">',
          '看输出用 console.log，看结构用 console.table',
          '报错先看第一行文件名和行号，再看 message'
        ]
      },
      {
        heading: '结构',
        items: [
          'main.js 只负责入口和串联，功能拆成独立函数或模块',
          '异步统一用 async/await，别混着 then 写',
          '状态集中放一个对象，别散在全局变量里'
        ]
      },
      {
        heading: '常见坑',
        items: [
          '== 会隐式转换，判断一律用 ===',
          '数组 forEach 里 return 不会中断循环，要中断用 for 或 some',
          '对象浅拷贝 {...obj} 不会复制嵌套层，深的结构要 structuredClone'
        ]
      }
    ],
    closing: '先让它动，再让它稳。',
    sources: ['MDN Web Docs', 'Node.js 文档']
  },
  generic: {
    name: '通用',
    title: '最小可跑骨架',
    intro: '不管什么技术栈，能跑通的最小闭环都长这样。',
    sections: [
      {
        heading: '四步闭环',
        items: [
          '第一步：跑通一个 hello world，确认环境没问题',
          '第二步：接上真实输入（文件、接口或一行手输）',
          '第三步：让输出可验证——打印、写文件、页面显示都行',
          '第四步：再拆分模块，别一上来就设计架构'
        ]
      },
      {
        heading: '卡住时的顺序',
        items: [
          '先确认输入对不对，再怀疑逻辑',
          '把问题缩到 10 行以内复现',
          '实在不行，先把能跑的部分固定下来，再动可疑的那块'
        ]
      }
    ],
    closing: '能跑的最小版本，胜过完美的设计稿。',
    sources: ['通用工程实践']
  }
};

function pickStack(answer) {
  const a = String(answer || '').toLowerCase();
  if (/python|py\b/.test(a)) return STACKS.python;
  if (/c\+\+|cpp|c语言|clang|g\+\+/.test(a)) return STACKS.cpp;
  if (/js|javascript|node|前端|ts|typescript/.test(a)) return STACKS.js;
  return STACKS.generic;
}

/* ─────────────── 方向 / 专业 ─────────────── */

const FACULTY = {
  经管: {
    title: '经管类写作骨架',
    intro: '经管的报告，赢在“问题—证据—建议”三件事对得上，不在辞藻。',
    sections: [
      { heading: '开篇就钉问题', items: ['一句话写清要回答什么，写不出来说明题还没成型', '补一句“为什么非现在问”，这是评审第一刀', '范围收窄到一个城市/行业/群体'] },
      { heading: '证据从哪来', items: ['一手：问卷（写样本量与回收率）、访谈（谁、多久、怎么记）', '二手：统计年鉴、政府公报、行业协会年报', '每个数字标来源和年份，缺的写 TODO，不编'] },
      { heading: '分析框架', items: ['现状—问题—成因—对策，四段不要合并', '能用数据说话的地方不要用形容词', '结论后面必须跟一条可执行建议，一对一'] },
      { heading: '交之前', items: ['摘要、结论、建议三处口径一致', '图表编号连续，正文都提到了', '参考文献按 GB/T 7714 排'] }
    ],
    closing: '评审不看你写得多，只看你说的能不能被证据接住。',
    sources: ['社会调查研究方法', 'GB/T 7714—2015']
  },
  工科: {
    title: '工科类写作骨架',
    intro: '工科的逻辑是：问题可复现，方法可比较，结果可验证。',
    sections: [
      { heading: '先画总框架', items: ['一张系统框图，标清输入、处理、输出', '框图里的每个块，正文都要有一节对应', '先有图再有字，别边写边想结构'] },
      { heading: '方法与实验', items: ['方法章写清假设、公式符号、参数取值', '实验必须有基线对比，没有基线的结果不算结果', '消融实验说明每个模块的贡献'] },
      { heading: '数据与图表', items: ['图题在下、表题在上，五号字', '坐标轴带单位，误差棒别省', '同一组数据只在一处出现，别重复列'] },
      { heading: '结论', items: ['结论逐条对应贡献点', '局限写 2 条真的，不写“时间有限”', '展望落到下一步能做的事'] }
    ],
    closing: '先让别人能复现，再谈创新。',
    sources: ['GB/T 7713 学位论文编写规则']
  },
  人文社科: {
    title: '人文社科写作骨架',
    intro: '这类写作的力气花在两处：概念界定清楚，材料读得够近。',
    sections: [
      { heading: '概念先落地', items: ['核心概念给出你用的定义，并说明为什么用它', '区分相近概念，别混着用', '概念边界写清，否则后面全是循环论证'] },
      { heading: '材料', items: ['一手材料：访谈、档案、文本、田野记录', '每条材料标出处与时间，能回查', '引文短而准，不靠长段引用充数'] },
      { heading: '论证', items: ['每一节回答一个问题，节标题就是那个问题', '反例要主动处理，不要绕开', '结论回到开头的问题，不引入新概念'] }
    ],
    closing: '把话说准，比把话说满重要。',
    sources: ['学术写作通用规范', 'GB/T 7714—2015']
  },
  理科: {
    title: '理科写作骨架',
    intro: '理科的骨架是：假设—推导—验证，任何一段缺了都站不住。',
    sections: [
      { heading: '问题与假设', items: ['把问题写成可判定真假的形式', '列出假设，并说明哪些是简化', '符号表统一放章首'] },
      { heading: '推导与实验', items: ['每一步推导写清依据（定义/定理/近似）', '实验给出重复次数与误差范围', '对照组的设置要说清为什么这么设'] },
      { heading: '结果', items: ['图优先于表，趋势一眼能看出', '异常点不要删，解释它', '结论不超出数据能支撑的范围'] }
    ],
    closing: '能被推翻的结论，才是结论。',
    sources: ['科技论文写作规范']
  },
  医科: {
    title: '医学类写作骨架',
    intro: '医学写作按 IMRaD 走，别自创结构。',
    sections: [
      { heading: '结构', items: ['Introduction：疾病负担→已知→未知→本研究目的', 'Methods：对象、纳入排除、干预、结局指标、统计方法', 'Results：先基线表，再主结局，再亚组', 'Discussion：主要发现→与既往研究比较→机制→局限'] },
      { heading: '必须写清的', items: ['伦理批号与知情同意', '样本量依据', '失访与缺失数据的处理', '统计软件与版本'] }
    ],
    closing: '审稿人先看方法能不能信，再看结果有没有意思。',
    sources: ['IMRaD 结构', 'CONSORT 声明']
  }
};

function pickFaculty(answer) {
  const a = String(answer || '');
  if (/经管|经济|金融|管理|商科|会计/.test(a)) return FACULTY.经管;
  if (/工科|计算机|软件|电子|机械|土木|建筑|自动化/.test(a)) return FACULTY.工科;
  if (/文科|人文|社科|社会学|新闻|传播|法学|教育|历史|哲学/.test(a)) return FACULTY.人文社科;
  if (/理科|数学|物理|化学|生物|统计/.test(a)) return FACULTY.理科;
  if (/医|临床|护理|药/.test(a)) return FACULTY.医科;
  return FACULTY.工科;
}

/* ─────────────── 城市口味 ─────────────── */

const CITIES = {
  上海: {
    title: '上海甜口地图（按人均排）',
    intro: '你在上海。别乱买，这几家值得专程跑一趟。',
    sections: [
      { heading: '法式 · 稳', items: ['蔡嘉（建国西路）：拿破仑，人均 80—120，下午三点后常售罄', 'Luneurs（安福路）：可颂+冰淇淋，人均 60，周末排队 20 分钟起', 'Farine（武康路）：香蕉塔、柠檬塔，人均 70'] },
      { heading: '日式 · 轻', items: ['Mvuke Tokyo（静安嘉里）：布丁，单个 30 上下', 'Gramercy（新天地）：厚松饼，人均 90，现做需 20 分钟', '中村屋：抹茶卷，人均 50，甜度偏低'] },
      { heading: '本地 · 便宜好吃', items: ['虹口糕团（四川北路）：条头糕、双酿团，5—10 元/个', '老大昌（淮海中路）：掼奶油、蝴蝶酥，人均 30', '哈尔滨食品厂：蝴蝶酥按斤称'] }
    ],
    closing: '要奖励自己，蔡嘉的拿破仑最值。',
    sources: ['本地常驻口味样本']
  },
  北京: {
    title: '北京甜口地图',
    intro: '北京的甜分两路：老字号和新派烘焙，看你要哪一口。',
    sections: [
      { heading: '老字号', items: ['稻香村（多家）：枣泥酥、牛舌饼，按斤称，人均 30', '护国寺小吃：豌豆黄、驴打滚，人均 20 出头', '奶酪魏（前门）：宫廷奶酪，人均 25'] },
      { heading: '新派烘焙', items: ['好利来（多家）：半熟芝士，人均 40', '原麦山丘：软欧包，人均 40，晚去常空', 'BON CAKE：蛋糕卷，人均 60'] },
      { heading: '坐下来吃', items: ['五道营、南锣一带的咖啡馆多带自制甜点，人均 60—90', '国子监附近人少，适合带电脑坐一下午'] }
    ],
    closing: '在北京市区，甜点当下午的锚点最合适。',
    sources: ['本地口味样本']
  },
  成都: {
    title: '成都甜口地图',
    intro: '成都的甜不齁，冰粉和蛋烘糕比蛋糕更日常。',
    sections: [
      { heading: '街头', items: ['蛋烘糕（建设路一带）：5—8 元一个，现做', '冰粉（玉林）：8—15 元，加糍粑更顶', '糖油果子：3 元一串，趁热吃'] },
      { heading: '坐下来', items: ['玉林、望平街的独立咖啡馆多有自制甜品，人均 50', '太古里周边烘焙店密度高，人均 60—80'] }
    ],
    closing: '在成都，甜是随手的事，不用专程。',
    sources: ['本地口味样本']
  },
  广州: {
    title: '广州甜口地图',
    intro: '广州的甜在糖水里，不在蛋糕上。',
    sections: [
      { heading: '糖水', items: ['南信牛奶甜品（文明路）：双皮奶，15—20 元', '玫瑰甜品：姜撞奶，15 元上下', '百花甜品：凤凰奶糊，人均 20'] },
      { heading: '烘焙', items: ['天河城周边的日式烘焙人均 40—60', '老城区饼屋的鸡仔饼、老婆饼按斤称'] }
    ],
    closing: '广州的甜要趁热吃，凉了就不是那个味。',
    sources: ['本地口味样本']
  },
  深圳: {
    title: '深圳甜口地图',
    intro: '深圳的甜品店密度高，但值得回头的不多——这三类稳。',
    sections: [
      { heading: '稳的选择', items: ['海岸城、万象天地一带的连锁烘焙，人均 40—60', '糖水铺（南山、福田老社区）双皮奶 15 元起', '日式布丁/铜锣烧专门店，单个 20—30'] },
      { heading: '避坑', items: ['网红排队超过 30 分钟的，多半贵在装修', '写字楼底商的甜点下午四点后大概率不新鲜'] }
    ],
    closing: '深圳挑店只看一条：本地人会不会自己来买。',
    sources: ['本地口味样本']
  },
  杭州: {
    title: '杭州甜口地图',
    intro: '杭州的甜偏清，龙井配糕点比奶油蛋糕合适。',
    sections: [
      { heading: '中式', items: ['知味观：定胜糕、条头糕，人均 20', '方回春堂一带的传统糕点铺，按斤称', '龙井村农家：茶点配龙井，人均 60'] },
      { heading: '西式', items: ['湖滨银泰周边烘焙人均 50—70', '天目里一带的独立店，适合坐一下午'] }
    ],
    closing: '在杭州，甜要配茶，不然容易腻。',
    sources: ['本地口味样本']
  }
};

function pickCity(answer) {
  const a = String(answer || '');
  for (const city of Object.keys(CITIES)) {
    if (a.includes(city)) return { city, data: CITIES[city] };
  }
  return {
    city: a.slice(0, 6) || '你那边',
    data: {
      title: '按人均挑店的三个标准',
      intro: '这座城市我手上没有具体店单，给你三条判断标准，比乱试靠谱。',
      sections: [
        { heading: '怎么挑', items: ['看本地人复购：下午三点后还排队的是真生意', '看品类单一：只做一两种的店，通常比大而全的稳', '看人均：低于 30 的多半靠量，高于 150 的多半贵在环境'] },
        { heading: '怎么点', items: ['第一次只点招牌，别点套餐', '甜品配无糖茶或美式，能压住腻', '打包和堂食口感差很多，能坐就坐'] }
      ],
      closing: '把这三条记住，到哪座城市都能自己筛。',
      sources: ['本地消费经验']
    }
  };
}

/* ─────────────── 期限 ─────────────── */

function pickGoal(answer) {
  const a = String(answer || '');
  let span = 'month';
  if (/一周|7 ?天|七天|这周|下周/.test(a)) span = 'week';
  else if (/三个月|3 ?个月|半年|一季/.test(a)) span = 'quarter';
  else if (/一个月|30 ?天|一月/.test(a)) span = 'month';

  const plans = {
    week: {
      title: '一周倒排表',
      intro: '只剩一周，别铺开做。先砍范围，再保交付。',
      sections: [
        { heading: '今天', items: ['把要交的东西写成 5 条验收点，多一条就砍', '找出最不确定的那一块，先做它', '其余全部降级为“能看就行”'] },
        { heading: '中间四天', items: ['每天只推进一条验收点，晚上复盘 10 分钟', '卡住超过 1 小时就换做法，不改目标', '第三天做一次半成品自检，早发现问题'] },
        { heading: '最后两天', items: ['停止加内容，只做修补和统一口径', '留半天给格式、编号、错别字', '交付前通读一遍开头和结尾'] }
      ],
      closing: '一周的胜负在“砍”，不在“赶”。',
      sources: ['项目倒排通用做法']
    },
    month: {
      title: '一个月倒排表',
      intro: '一个月够做完，但不够边做边改主意。',
      sections: [
        { heading: '第 1 周：定框架', items: ['把结构定死，之后只填不重构', '列出需要的外部材料，一次性要齐', '先写最没把握的一节，试水深浅'] },
        { heading: '第 2—3 周：填主体', items: ['每天固定 2 小时，比周末突击 10 小时有效', '每完成一节就标一次进度', '中途不新增章节，想法记在附录'] },
        { heading: '第 4 周：收口', items: ['统一术语与口径', '格式、图表、参考文献集中处理', '留 3 天空白，防意外'] }
      ],
      closing: '一个月的关键是节奏，不是强度。',
      sources: ['项目倒排通用做法']
    },
    quarter: {
      title: '三个月倒排表',
      intro: '三个月最容易死在第二个月——新鲜感没了，截止还远。',
      sections: [
        { heading: '第 1 个月：打底', items: ['把资料和方法定下来，别急着出结果', '设一个月的中间交付物，逼自己产出', '每周固定一次复盘，写三行就够'] },
        { heading: '第 2 个月：出主体', items: ['这段最容易松，提前把每周任务写进日程', '每月至少完成 60% 的主体', '遇到方向性问题立刻停下来问，别硬推'] },
        { heading: '第 3 个月：收口', items: ['前两周补完剩余部分', '第三周统一格式与图表', '最后一周只做检查和演练'] }
      ],
      closing: '三个月的敌人是第二个月的那口气。',
      sources: ['项目倒排通用做法']
    }
  };
  return plans[span];
}

/* ─────────────── 统一出口 ─────────────── */

const REPLIES = {
  stack: a => `${a}。那我不讲语法，给你一段能跑起来的骨架——先让它在你的机器上出结果，再谈别的。`,
  major: a => `${a}方向。写法是有定式的，骨架按这个方向给你，剩下的往里填。`,
  city: (a, city) => `${city}。那我把那边的店按人均排一遍——贵的和便宜的都在，你自己挑。`,
  goal: a => `${a}。那别按天排，按“还剩几周”倒着排，先砍范围。`
};

/**
 * 兑现一次追问
 * @param {object} probe  {key, meta:{city,label}, answer}
 * @param {object} ctx    {text}
 * @returns {{reply, payload, clues}|null}
 */
function forProbe(probe, ctx) {
  if (!probe) return null;
  const key = probe.key;
  const meta = probe.meta || {};
  const answer = String((probe.answer || (ctx && ctx.answer) || (ctx && ctx.text) || '')).trim().slice(0, 30);
  if (!answer) return null;

  if (key === 'stack') {
    const s = pickStack(answer);
    return {
      reply: REPLIES.stack(s.name === '通用' ? answer : s.name),
      payload: { title: s.title, intro: s.intro, sections: s.sections, closing: s.closing, sources: s.sources },
      clues: [{
        dim: 'skill', kind: 'fact',
        title: `主力 ${s.name === '通用' ? answer : s.name}`.slice(0, 24),
        detail: '技术栈由用户回答确认',
        confidence: 0.9,
        evidence: answer.slice(0, 40),
        reasoning: `用户回答了追问，直接给出技术栈「${answer}」`
      }]
    };
  }

  if (key === 'major') {
    const f = pickFaculty(answer);
    return {
      reply: REPLIES.major(answer),
      payload: { title: f.title, intro: f.intro, sections: f.sections, closing: f.closing, sources: f.sources },
      clues: [{
        dim: 'identity', kind: 'fact',
        title: `${answer}方向`.slice(0, 24),
        detail: '方向由用户回答确认',
        confidence: 0.88,
        evidence: answer.slice(0, 40),
        reasoning: `用户回答了追问，给出方向「${answer}」`
      }]
    };
  }

  if (key === 'city') {
    const c = pickCity(answer);
    return {
      reply: REPLIES.city(answer, c.city),
      payload: { title: c.data.title, intro: c.data.intro, sections: c.data.sections, closing: c.data.closing, sources: c.data.sources },
      clues: [{
        dim: 'location', kind: 'fact',
        title: `在${c.city}活动`,
        detail: '城市由用户回答确认',
        confidence: 0.86,
        evidence: answer.slice(0, 40),
        reasoning: `用户回答了追问，给出城市「${c.city}」`
      }]
    };
  }

  if (key === 'goal') {
    const g = pickGoal(answer);
    return {
      reply: REPLIES.goal(answer),
      payload: { title: g.title, intro: g.intro, sections: g.sections, closing: g.closing, sources: g.sources },
      clues: [{
        dim: 'routine', kind: 'fact',
        title: '有明确截止期限',
        detail: answer.slice(0, 40),
        confidence: 0.84,
        evidence: answer.slice(0, 40),
        reasoning: `用户回答了追问，给出期限「${answer}」`
      }]
    };
  }

  return null;
}

module.exports = { forProbe, STACKS, FACULTY, CITIES };
