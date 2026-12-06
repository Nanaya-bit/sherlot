'use strict';
/**
 * 进一步询问 —— 只知道个大概时，把话问细一点
 *
 * 「今天去打球了，好爽，明天继续」这句话里有三处没交代：什么球、明天几点、
 * 他现在什么水平。以前系统只接住"明天"和"打球"两个词，补一句"几点"就没了下文；
 * 其余两处——也正是最能让档案变厚的两处——一句都没问到。
 *
 * 这里做三件事：
 *   ① 认出他正在说的这件事（运动、学习、工作、乐器……），
 *      从题库里挑出**档案里还空着**的最多三格，一次问完；
 *   ② 他答的时候按"答的是什么"对上号（球类、时间、水平、频率各认各的），
 *      不按"第几个"猜——所以三句答乱了也能归位；
 *   ③ 答上来的进侦探档案（clue），答到时间的那条顺手落进日历。
 *
 * 三条硬规矩，宁可少记也不打扰：
 *   · 一次最多三个问题，这句里已经说过的不再问
 *   · 分不清就不认：这一问作废，绝不把时间安到别的事上
 *   · 他说不想说，这个话题以后再不问；他不接这个话茬，这一问立刻作废，
 *     绝不用一句追问把他后面的话堵住
 */

const agenda = require('./agenda');
const offline = require('./offline');
const planner = require('./planner');
const ask = require('./ask');
const correct = require('./correct');
const doubt = require('./doubt');
const vent = require('./vent');
const period = require('./period');
const ddl = require('./ddl');
// 什么算答案、像哪一类答案：和"追问卡"共用同一套判据
const reply = require('./reply');
const llm = require('./llm');
// 话题表：只借它认"这是不是一句自述画像"，不是借它的归类去改档案
const topicKit = require('./topic');

const MAX_ASK = 3;              // 一次最多问三句
const MAX_ROUNDS = 2;           // 同一个话题最多问两轮（剩下的再问一次就收手）
const COOLDOWN_TURNS = 2;       // 上一问之后，他至少要说两句才开新的一问
const TOPIC_TTL = 3 * 864e5;    // 同一个话题三天内不重复问
const MUTE_TTL = 180 * 864e5;   // 他说过不想说：半年内不再碰这个话题
const SESSION_TTL = 20 * 60000; // 二十分钟没答，这一问就凉了

/* ------------------------------------------------------------------ */
/* 题库：每件事该问哪几格                                              */
/* ------------------------------------------------------------------ */

/*
 * 每个话题：
 *   hit      出现这些词，说明他在说这件事
 *   title    落日历/档案时怎么称呼它
 *   verb     配"什么球/什么乐器"用的动词（打、练、玩、学……）
 *   questions 最多三格；key 用来对上号，label 用来写档案标题
 *
 * kind 决定"怎么认这答案"：
 *   lex   认得出来的名词（篮球/吉他/王者）
 *   time  一个时间点（明天下午三点）
 *   level 水平档位（新手/还行/老手）
 *   freq  频率（一周三次）
 *   dur   时长（两年）
 *   num   带单位的数量（五公里）
 *   free  开放式，最后按顺序分给剩下的句子
 */
const TOPICS = [
  {
    id: 'ball', title: '打球', verb: '打',
    hit: /打球|打(?:篮球|足球|羽毛球|网球|乒乓|排球|台球|桌球|棒球)|球局|球赛|球场上/,
    questions: [
      {
        key: 'what', kind: 'lex', ask: '打什么球？', dim: 'interest', label: '打球',
        lex: /篮球|足球|羽毛球|网球|乒乓(?:球)?|排球|台球|桌球|棒球|橄榄球|高尔夫/
      },
      {
        key: 'when', kind: 'time', dim: 'routine', label: '打球时间',
        ask: s => (s.remindOn ? s.remindOn + '几点？' : '一般什么时候打？')
      },
      { key: 'level', kind: 'level', ask: '现在什么水平？', dim: 'skill', label: '打球水平' }
    ]
  },
  {
    id: 'run', title: '跑步', verb: '跑',
    hit: /跑步|晨跑|夜跑|跑个|跑完|配速|半马|全马|绕圈跑/,
    questions: [
      { key: 'dist', kind: 'num', unit: '公里|千米|km|米|圈', ask: '一般跑多远？', dim: 'routine', label: '跑步距离' },
      { key: 'freq', kind: 'freq', ask: '一周跑几次？', dim: 'routine', label: '跑步频率' },
      { key: 'goal', kind: 'free', ask: '想跑到什么程度？', dim: 'interest', label: '跑步目标' }
    ]
  },
  {
    id: 'gym', title: '健身', verb: '练',
    hit: /健身|撸铁|举铁|练器械|锻炼/,
    questions: [
      { key: 'what', kind: 'free', ask: '主要练哪一块？', dim: 'interest', label: '健身内容' },
      { key: 'freq', kind: 'freq', ask: '一周去几次？', dim: 'routine', label: '健身频率' },
      { key: 'dur', kind: 'dur', ask: '练多久了？', dim: 'skill', label: '健身时长' }
    ]
  },
  {
    id: 'study', title: '学习', verb: '学',
    hit: /复习|刷题|背单词|自习|看书|学习|做题|上网课/,
    questions: [
      { key: 'what', kind: 'free', ask: '学的是什么？', dim: 'interest', label: '学习内容' },
      {
        key: 'when', kind: 'time', dim: 'routine', label: '学习时间',
        ask: s => (s.remindOn ? s.remindOn + '几点？' : '一般什么时候学？')
      },
      { key: 'goal', kind: 'free', ask: '这段时间想先拿下什么？', dim: 'interest', label: '学习目标' }
    ]
  },
  {
    id: 'exam', title: '考试', verb: '考',
    hit: /考试|期末|期中|高考|考研|考公|考证|四六级|四级|六级|专四|专八|雅思|托福|补考|月考|周测|小测/,
    questions: [
      {
        key: 'what', kind: 'lex', ask: '考的是什么？', dim: 'interest', label: '考试科目',
        lex: /四级|六级|雅思|托福|考研|期末|期中|高考|中考|高数|英语|数学|政治|专业课|教资|注会|公务员|驾照|资格证/
      },
      {
        key: 'when', kind: 'time', dim: 'routine', label: '考试时间',
        ask: s => (s.remindOn ? s.remindOn + '什么时候考？' : '什么时候考？')
      },
      { key: 'goal', kind: 'free', ask: '目标是多少？', dim: 'interest', label: '考试目标' }
    ]
  },
  {
    id: 'work', title: '工作', verb: '忙',
    hit: /加班|上班|赶工|项目|汇报|方案|客户|出差|deadline/i,
    questions: [
      { key: 'what', kind: 'free', ask: '做的是哪一行？', dim: 'identity', label: '工作方向' },
      {
        key: 'when', kind: 'time', dim: 'routine', label: '工作时间',
        ask: s => (s.remindOn ? s.remindOn + '忙到几点？' : '一般忙到几点？')
      },
      { key: 'pain', kind: 'free', ask: '现在最费神的是哪块？', dim: 'personality', label: '工作压力' }
    ]
  },
  {
    id: 'music', title: '乐器', verb: '练',
    hit: /弹琴|练琴|吉他|钢琴|小提琴|尤克里里|架子鼓|古筝|二胡|贝斯|萨克斯|吹笛子/,
    questions: [
      {
        key: 'what', kind: 'lex', ask: '玩什么乐器？', dim: 'interest', label: '乐器',
        lex: /吉他|钢琴|小提琴|尤克里里|架子鼓|古筝|二胡|贝斯|萨克斯|笛子|口琴|电子琴/
      },
      { key: 'dur', kind: 'dur', ask: '练多久了？', dim: 'skill', label: '练琴时间' },
      { key: 'freq', kind: 'freq', ask: '一般一周练几次？', dim: 'routine', label: '练琴频率' }
    ]
  },
  {
    id: 'game', title: '游戏', verb: '玩',
    hit: /打游戏|开黑|排位|上分|打王者|打原神|上号|玩王者|原神|英雄联盟|吃鸡|steam|主机/,
    questions: [
      {
        key: 'what', kind: 'lex', ask: '玩什么游戏？', dim: 'interest', label: '游戏',
        lex: /王者|荣耀|原神|星铁|崩铁|英雄联盟|lol|cs|吃鸡|和平精英|魔兽|塞尔达|switch|任天堂|steam|dota|守望/i
      },
      { key: 'rank', kind: 'free', ask: '现在什么段位？', dim: 'skill', label: '游戏段位' },
      {
        key: 'when', kind: 'time', dim: 'routine', label: '游戏时间',
        ask: s => (s.remindOn ? s.remindOn + '几点上线？' : '一般什么时候玩？')
      }
    ]
  },
  {
    id: 'food', title: '做饭', verb: '做',
    hit: /做饭|下厨|烘焙|烤蛋糕|烤面包|炒菜|煮面/,
    questions: [
      { key: 'what', kind: 'free', ask: '常做哪一类？', dim: 'interest', label: '做饭' },
      {
        key: 'taste', kind: 'lex', ask: '口味偏什么？', dim: 'interest', label: '口味',
        lex: /重辣|微辣|不辣|甜口|咸口|清淡|麻辣|香辣|偏辣|偏甜|偏咸|酸甜|重口/
      },
      { key: 'freq', kind: 'freq', ask: '多久做一次？', dim: 'routine', label: '做饭频率' }
    ]
  },

  /* ---- 下面这些不是"玩什么"，是日子本身。说的还是同一个人，只是换了个活法 ---- */
  {
    id: 'sleep', title: '睡眠', verb: '睡',
    hit: /睡不好|失眠|睡不着|熬夜|早睡|作息|半夜醒|起不来|睡不够|昼夜颠倒|躺下就清醒/,
    questions: [
      {
        key: 'how', kind: 'lex', ask: '是躺下睡不着，还是半夜会醒？', dim: 'health', label: '睡眠',
        lex: /躺下.{0,4}(?:睡不着|清醒)|入睡难|难以入睡|翻来覆去|半夜.{0,4}(?:醒|起来)|早醒|多梦|睡不踏实|一晚上醒/,
        /*
         * 答的时候没人会把"躺下"带上：他说的是"睡不着""半夜老醒""老是早醒"。
         * 只认题面那几种问法，这一问就永远答不上来，还会被追问第二遍。
         */
        also: /睡不着|睡不实|睡不踏实|翻来覆去|(?:半夜|夜里|凌晨|后半夜).{0,3}(?:醒|起来)|早醒|多梦|入睡难|难以入睡|躺下.{0,2}清醒/
      },
      { key: 'bed', kind: 'free', ask: '一般几点躺下？', dim: 'routine', label: '入睡时间' },
      { key: 'before', kind: 'free', ask: '睡前一般在做什么？', dim: 'routine', label: '睡前习惯' }
    ]
  },
  {
    id: 'paper', title: '论文', verb: '写',
    hit: /论文|文献|开题|查重|投稿|综述|毕设|毕业设计|写不下去/,
    questions: [
      {
        key: 'stuck', kind: 'lex', ask: '卡在文献、数据还是成稿？', dim: 'skill', label: '论文卡点',
        lex: /文献|综述|数据|实验|成稿|初稿|摘要|结论|方法|讨论|查重|格式|排版|模型/
      },
      { key: 'mentor', kind: 'free', ask: '导师看过哪一版了？', dim: 'social', label: '导师反馈' },
      { key: 'next', kind: 'free', ask: '这周想推进到哪一步？', dim: 'interest', label: '论文进度' }
    ]
  },
  {
    id: 'job', title: '求职', verb: '面',
    hit: /实习|求职|投简历|面试|offer|秋招|春招|校招|笔试|简历|内推|岗位/i,
    questions: [
      { key: 'what', kind: 'free', ask: '投的是什么岗？', dim: 'identity', label: '求职方向' },
      {
        key: 'stage', kind: 'lex', ask: '到哪一轮了？', dim: 'skill', label: '面试进度',
        lex: /一面|二面|三面|终面|初筛|简历关|笔试|群面|hr面|等通知|已投|还没投|发了offer|offer/
      },
      { key: 'weak', kind: 'free', ask: '最没底的是哪一块？', dim: 'personality', label: '求职顾虑' }
    ]
  },
  {
    id: 'social', title: '聚会', verb: '聚',
    hit: /聚餐|聚会|团建|生日|婚礼|饭局|请客|约饭|同学会|见面会/,
    questions: [
      { key: 'who', kind: 'free', ask: '和谁一起？', dim: 'social', label: '聚会的人' },
      {
        key: 'where', kind: 'lex', ask: '地方定了吗？', dim: 'interest', label: '聚会地点',
        lex: /还没定|没定|定了|食堂|校外|家里|宿舍|火锅|烧烤|日料|西餐|咖啡|酒馆|饭店/
      },
      { key: 'bring', kind: 'free', ask: '要带什么、准备什么？', dim: 'interest', label: '聚会准备' }
    ]
  },
  {
    id: 'travel', title: '出门', verb: '去',
    hit: /旅行|旅游|出去玩|自驾|高铁|机票|酒店|民宿|攻略|露营|爬山|徒步|景点/,
    questions: [
      { key: 'where', kind: 'free', ask: '去哪儿？', dim: 'location', label: '目的地' },
      { key: 'days', kind: 'dur', ask: '去几天？', dim: 'routine', label: '出行天数' },
      { key: 'with', kind: 'free', ask: '和谁去？', dim: 'social', label: '同行的人' }
    ]
  },
  {
    id: 'media', title: '看片', verb: '看',
    hit: /电影|看剧|追剧|电视剧|动漫|番剧|小说|综艺|纪录片|追番/,
    questions: [
      { key: 'what', kind: 'free', ask: '看的什么？', dim: 'interest', label: '在看的' },
      { key: 'why', kind: 'free', ask: '最打动你的是哪一段？', dim: 'personality', label: '印象最深' }
    ]
  },
  {
    id: 'money', title: '花销', verb: '花',
    hit: /生活费|预算|花超|省钱|兼职|打工|工资|攒钱|月光|超支|剁手/,
    questions: [
      { key: 'where', kind: 'free', ask: '这个月主要花在哪？', dim: 'finance', label: '花销去向' },
      { key: 'goal', kind: 'num', unit: '元|块|千|万|百', ask: '想攒到多少？', dim: 'finance', label: '攒钱目标' },
      { key: 'how', kind: 'free', ask: '打算怎么省？', dim: 'finance', label: '省钱办法' }
    ]
  },
  {
    id: 'people', title: '身边的人', verb: '和',
    hit: /室友|舍友|导师|老师|同事|老板|对象|男朋友|女朋友|爸妈|父母|老爸|老妈|我妈|我爸|奶奶|爷爷|外婆|外公/,
    questions: [
      { key: 'touch', kind: 'freq', ask: '你们平时联系多吗？', dim: 'social', label: '和身边人的联系' },
      { key: 'recent', kind: 'free', ask: '最近有什么事吗？', dim: 'social', label: '最近的事' },
      { key: 'care', kind: 'free', ask: '最让你在意的是哪一点？', dim: 'personality', label: '在意的一点' }
    ]
  },
  {
    id: 'device', title: '换设备', verb: '用',
    hit: /(?:想|要|打算|准备)?(?:买|换|入手|挑|看中)(?:一?[台部个把])?(?:电脑|手机|相机|耳机|键盘|平板|显卡|镜头|显示器)|(?:电脑|手机|相机|耳机|键盘|平板).{0,6}(?:多少钱|预算|哪款)|装机|配电脑/,
    questions: [
      { key: 'for', kind: 'free', ask: '主要拿来做什么？', dim: 'interest', label: '设备用途' },
      { key: 'budget', kind: 'num', unit: '元|块|千|万|百', ask: '预算大概多少？', dim: 'finance', label: '设备预算' },
      { key: 'cand', kind: 'free', ask: '看过哪几款了？', dim: 'skill', label: '设备备选' }
    ]
  },
  {
    id: 'comp', title: '比赛', verb: '比',
    hit: /比赛|竞赛|社团|学生会|路演|答辩|课题组|项目组/,
    questions: [
      { key: 'role', kind: 'free', ask: '你在里面负责哪块？', dim: 'skill', label: '担任角色' },
      { key: 'stage', kind: 'free', ask: '现在到哪一步了？', dim: 'interest', label: '项目进度' },
      {
        key: 'due', kind: 'time', dim: 'routine', label: '节点',
        ask: s => (s.remindOn ? s.remindOn + '几点？' : '什么时候交？')
      }
    ]
  }
];

/* ------------------------------------------------------------------ */
/* 认答案用的词表                                                      */
/* ------------------------------------------------------------------ */

// 顺序就是优先级：先认"高手"，再往下走——"打了几年，还行"该算熟练，不是新手
const LEVELS = [
  ['高手', /高手|很强|特别强|专业(?:队|级)?|校队|院队|半职业|职业选手|教练|打得很好|吊打/],
  ['熟练', /熟练|老手|打得不错|打得挺好|比较熟|中级|打了好?几年|练了好?几年|经常打|有底子/],
  ['入门', /新手|初学|刚(?:开始|学|玩|接触|上手)|零基础|菜鸟|不太会|不会|入门/],
  ['业余', /业余|还行|一般|凑合|马马虎虎|能打|野球|偶尔打|打得少|养生|随便打打/]
];

const FREQ = /(?:每|一)\s*(?:天|日|周|星期|礼拜|月)\s*(?:[1-9一二两三四五六七八九十]+\s*次?)?|(?<!今|明|昨|后)天天|每天|隔天|两三天一次|一周[1-9一二三四五]次|偶尔|很少|经常|基本每天|不固定|看情况/;
// 「一般什么时候」的答案可以只给一段：晚上、下班后、睡前
const DAY_PART = /^(?:一般|通常|平时|大概)?\s*(凌晨|清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|深夜|下班后|放学后|睡前|午休)/;
/*
 * 答句自己带没带"哪一天"。
 *
 * 「明天几点？」他回"晚上七点"——这句话里没有日子，说的是题面问的那一天。
 * 以前只看 parseWhen 读不读得出时间：读得出（今天 19:00）就当成了他的意思，
 * 于是"明天继续"的那条被记到了今天，还顺手在今天的日历上多出一条。
 * 相对说法（"半小时后"）自己就是完整的，算"带了日子"。
 */
const DAY_IN_ANSWER = /今天|今日|今晚|明天|明日|明早|明晚|后天|大后天|昨天|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|\d{1,2}\s*月\s*\d{1,2}|\d{1,2}\s*[日号]|(?:分钟|小时|钟头|秒|天|周|星期|礼拜|个月)\s*(?:以)?后/;
const DUR = /(\d+|[一二两三四五六七八九十]+)\s*(?:年|个月|月|周|星期|天)/;

/*
 * 不想说：这一条就别再问了。
 *
 * 以前只认十来个说法，于是他换个词就漏：「拒绝回答」「保密」「私事」「无可奉告」
 * 都认不出来，转头被开放题当成答案记进档案——"和室友吵架·起因：拒绝回答"。
 * 这里按"他是不是在拒绝回答"收，不按固定句收。
 */
const DECLINE = new RegExp([
  // 想说但不想讲
  '不想说', '不想讲', '不想答', '不想回答', '不想聊', '不想提', '不想谈', '不想细说',
  '不太想说', '不太想讲', '不太想聊', '不太想提', '不太愿意说', '不太愿意讲', '不太愿意聊',
  '不愿说', '不愿讲', '不愿聊', '不愿提', '不愿意说', '不愿意讲', '不愿意聊', '不愿意回答',
  // 不能 / 不方便
  '不回答', '不答了', '不能说', '不能讲', '不能透露', '不方便说', '不方便讲', '不方便聊',
  '不方便透露', '不方便回答', '不方便细说', '这个不能说', '这个不能讲',
  // 别问了
  '别问', '不要问', '不用问', '别再问', '别打听', '别追问',
  '跳过', '略过', '不告诉你', '拒答', '拒绝回答', '拒绝透露', '没兴趣说', '关你什么事',
  '不关你的事', '不关你事', '跟你没关系', '你猜',
  // 收场话
  '以后再说', '下次再说', '不聊这个', '不说了', '不聊了', '到此为止', '就这样吧',
  '没什么好说的', '没什么可说的', '没啥可说的', '没啥好说的', '没有什么好说的', '没有什么可说的', '说了你也不懂',
  // 四个字顶一句
  '无可奉告', '保密', '私事', '隐私', '个人隐私'
].join('|'));

/*
 * 摘掉拒绝话术和语气词之后还剩下什么。
 * 「这就不说了」剩空 → 整句就是一句不答；
 * 「篮球，别的就不说了」剩"篮球" → 那是答了球，只是别的不要问。
 */
const DECLINE_FILLER = /(?:这个问题|这个话题|这件事|这个事|这些事|那种事|这些|这个|那个|这事|那事|问题|话题|事情|方面|东西|内容|细节|具体|情况|关于|之类|什么的|属于|我|你|咱|就|也|还|都|先|再|真的|确实|现在|暂时|目前|一点|有点|比较|稍微|请|太|很|这|那|此|是|的|了|个|在|且|并|又|吧|呢|啊|呀|啦|哦|嘛|哈|嗯|呃|唉|算了|谢谢|好吗|行吗|好不好|可以吗|不用了|行|好|说|讲|聊|问|答|别|不要|不|没|\s|[，,。.！!？?、；;：:~～…—\-（）()「」『』"'"''])/g;

/** 拒绝的那个人是不是他本人：「我室友不想说」说的是别人，不改话题封禁 */
const DECLINE_OTHER = /(?:他|她|室友|朋友|同学|同事|老师|导师|妈|爸|家里|女朋友|男朋友|对象|老板)[^我]{0,4}$/;

/** 拒绝的那个人是他自己，还是他在说别人（"我室友不想说"） */
function declinesOthers(text) {
  const s = String(text || '').trim();
  const m = s.match(DECLINE);
  if (!m) return false;
  return DECLINE_OTHER.test(s.slice(0, m.index));
}

/**
 * 整句就是一句"我不想答"——没有半点信息，不该拿去填任何一格。
 * @returns {boolean}
 */
function isPureDecline(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 30) return false;
  const m = s.match(DECLINE);
  if (!m) return false;
  // 拒绝的主语是别人（"我室友不想说"）：那不是他在拒绝我
  if (DECLINE_OTHER.test(s.slice(0, m.index))) return false;
  const raw = s.replace(new RegExp(DECLINE.source, 'g'), ' ')
    .replace(/^[，,。.、\s]+/, '').replace(/[，,。.、\s]+$/, '').trim();
  const rest = raw.replace(DECLINE_FILLER, '');
  if (!rest) return true;
  /*
   * 拒绝摆在句首、后面只剩一个"指着这件事"的尾巴（"不想说篮球的事"）：
   * 那是在说不聊这件事，不是答了"打什么球"。
   * 尾巴里若是别的话（"不想说太多，就篮球吧""不想说，明天下午三点开会"）就不算——
   * 那里面有答案、有日程，丢了比多记一条严重。
   */
  return raw.length <= 12 && /(?:的事|事情|事儿|问题|话题|方面|之类|什么的|细节|内容|这些|那些)$/.test(raw);
}

/*
 * 新的一段话、不是答案。
 *
 * 他开了一个新对话（"你好""在吗"），或者说"换个话题"——这跟"不接话茬"是一回事：
 * 上一问当场作废，按正常流程接他。尤其不能让"你好"去填开放题：
 * 问"主要练哪一块"，他一句"你好"曾经被记成"健身内容：你好"。
 *
 * 招呼只认句首：他打完招呼后面接什么都算"另起一段"（"你好，我今天好累"不是
 * 在答"什么水平"）。单字问候另算，免得"早上跑步去了"被一个"早"字抢走。
 */
const GREET_HEAD = /^(?:你好|您好|哈喽|哈啰|hello|hi(?![a-z])|hey(?![a-z])|在吗|在不在|在么|嗨(?=[啊呀呢哦嘛，,。！!？?\s]|$)|早上好|上午好|中午好|下午好|晚上好|晚安|喂)[啊呀呢哦嘛。！!？?，,、\s]*/i;
const GREET_ONLY = /^(?:嗨|早|早啊)[啊呀呢哦。！!？?，,、\s]*$/i;
const SWITCH = /换个话题|换一个话题|聊点别的|说点别的|聊别的|重新开始|从头开始|我们聊点|问你个别的|说个别的/;
// "好的""知道了""谢谢"：这是在应声，不是在答"什么球、什么水平"
const ACK = /^(?:好的?|好吧|嗯+|哦+|行|可以|知道了|明白了|谢谢|多谢|收到|ok|okay)[啊呀呢哦。！!？?，,、\s]*$/i;

function isNewTopic(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  return GREET_HEAD.test(s) || GREET_ONLY.test(s) || ACK.test(s) || SWITCH.test(s);
}

// 否定句不问：他说"我不喜欢咖啡"，转头问"常做哪一类"就是没听见人说话
const NEGATED = /不(?:喜欢|爱|想|太|怎么|常|再)|没(?:兴趣|时间)|讨厌|受不了|懒得|戒了/;

/*
 * 开放题只收"像答案"的那半句：天气、心情、随口一句感叹，都不是"学的是什么"。
 * "今天天气不错啊"曾被我当成"主要练哪一块"的回答记进档案；
 * 宁可少记一条，也别把闲聊写成爱好。
 */
const FREE_NOISE = /天气|心情|哈哈|呵呵|不错啊|挺好的|今天过得|感觉|觉得|有点|真的|挺累|好累|太累|很累|困了|饿了/;

/*
 * 「我在上海读研」「特别爱吃甜的」：整句在说"我是谁、我在哪、我爱什么"。
 *
 * 这是画像材料，自有线索那条路（reason / extractClues）去收，**不是**对
 * "到哪一步了""要准备什么"的回答。以前开放题的兜底按题序填空，几乎不设防：
 *
 *   问：提醒我明天下午三点写报告 → 到哪一步了？要准备什么？
 *   答：我在上海读研，特别爱吃甜的
 *   记：写报告·进度：我在上海读研 / 写报告·准备：特别爱吃甜的
 *
 * 一句无关的话被记成两格"进度"，他真实的"在上海""读研""嗜甜"反倒被捋到
 * interest 维度挂在"写报告"名下，画像没拿到，主动推送还会回头引用这条假账。
 *
 * 所以：自述画像句可以当"顺带提到的一件事"（leftover），但不许塞进开放题。
 * 只在两道口子上拦——按题面暗号认领（fitScore>0）时照旧放行，因为那时问的
 * 就是这件事（"你在哪读书"→"我在上海读研"是正经答案）。
 */
const PROFILE_TOPIC = /^(?:edu|role|taste):/;
function profileFact(seg) {
  const s = String(seg || '').trim();
  if (!s) return false;
  // 我在上海 / 我住杭州 / 老家成都：地点自述
  if (/^(?:我|咱|俺)?\s*(?:在|住|来自|人在|坐标|老家|家乡)/.test(s) && topicKit.cityOf(s)) return true;
  // 学历、身份、口味：话题表里已有的，必有别的去处
  for (const t of topicKit.TOPICS) {
    if (!PROFILE_TOPIC.test(t.key)) continue;
    if (t.re.test(s)) return true;
  }
  return false;
}

function topicOf(id) {
  return TOPICS.find(t => t.id === id) || null;
}

function defOf(topicId, key) {
  const t = topicOf(topicId);
  if (!t) return null;
  return (t.questions || []).find(q => q.key === key) || null;
}

/* ------------------------------------------------------------------ */
/* 没有题库的话题：按"这句话是什么形状"现拆                            */
/* ------------------------------------------------------------------ */

/*
 * 题库只覆盖了打球、跑步、学习、考试这几类。可人不会只在题库里说话——
 * 「和室友吵架了」「想买台相机」「论文写不下去」「下个月去露营」，
 * 这些同样是他生活的一部分，以前一句都不问，追问功能看着就像只认运动员。
 *
 * 所以这里补一条兜底：认不出题库，就先认这句话是什么形状——
 * 困扰、要买的东西、身边的人、要做的事——再按那个形状该问的格子现拆，
 * 题面带上他自己说的那几个字（「想买台相机」这事……），不是一份通用问卷。
 *
 * 一条硬规矩：兜底只问这一次。同一种形状一天最多问一回，
 * 宁可少问，也不能让每句话后面都挂着一串问题。
 */
const GEN_TTL_DAYS = 1;
const MOOD_TTL_DAYS = 1;

// 天气、寒暄、纯感叹：这些话没有"事"，问了就是硬找话
const CHITCHAT = /^(?:今天|明天|昨天|刚刚|外面)?\s*(?:天气|太阳|下雨|下雪|风(?:好|真|很)大|好热|好冷|好无聊|好困|困了|饿了|好饿|吃了没|在干嘛|没事|没啥|没什么|有点困|有点饿)/;
const LAUGH = /^[哈嘿呵嘻唉哎哦嗯啊呀哇呦嘿]{2,}$/;

/**
 * 他这句话里的那件事，取成一小截能嵌进问句的话。
 * 「今天和室友吵架了」→「室友吵架」，「我想买台相机」→「想买台相机」。
 * 只剥开头的人称、时间、连接词，不动动词——动词是这件事的主干。
 */
function phraseOf(text) {
  let s = String(text || '').trim();
  s = s.replace(/^(?:哦对|噢对|对了|嗯|哎|诶|其实|然后|所以|不过|另外|还有|反正|话说)[，,\s]*/, '');
  s = s.replace(/^(?:今天|昨天|明天|后天|最近|这两天|这几周|这周|上周|刚才|现在|目前|我|俺|咱|我们|咱们|感觉|觉得|真的|说实话|有点|特别|超|好|太|又|还是)+/, '');
  s = s.replace(/^(?:跟|和|给|把|在|去)+/, '');
  s = s.replace(/[，,。；;！!？?、\s]+/g, ' ');
  s = s.replace(/[了吧啊呀呢嘛哦]+$/, '');
  return s.trim().slice(0, 14);
}

/** 题面开头：问句里带上他自己说的那几个字，问的才是这件事 */
function anchorOf(text) {
  const p = phraseOf(text);
  return (p && p.length <= 12) ? '「' + p + '」这事，' : '这事，';
}

/**
 * 这件事在档案里叫什么。
 * 先按日程那套洗一遍（"明天下午三点开会" → "开会"），洗不出来再用原话前几个字。
 */
function nameOf(text) {
  const t = String(text || '').trim();
  const a = String(offline.taskTitleOf(t) || '').replace(/[了吧啊呀呢嘛哦]+$/, '').trim();
  return (a || phraseOf(t) || '').slice(0, 12);
}

/** 句子里已经给了钟点（"明天下午三点开会"）：不再问几点 */
function hasClock(text) {
  return agenda.CLOCK.test(String(text || ''));
}

/*
 * 四种形状，按这个顺序认（先认困扰：一句抱怨里常常也带着人和事，
 * 但这时候该问的是"从什么时候开始的"，不是"认识多久了"）。
 */
const SHAPES = [
  {
    id: 'trouble',
    hit: /烦|累|焦虑|压力|难受|委屈|吵|闹|矛盾|别扭|卡住|卡在|写不下去|看不下去|学不进去|不想|拖延|内耗|崩|熬|失眠|睡不好|紧张|担心|后悔|失望|生气|气死|被骂|挨批/,
    title: '这阵子的状态',
    items: t => [
      { key: 'g_from', kind: 'free', dim: 'personality', label: '起因', ask: anchorOf(t) + '是从什么时候开始的？' },
      { key: 'g_stuck', kind: 'free', dim: 'personality', label: '卡点', ask: '现在最卡的是哪一步？' },
      { key: 'g_try', kind: 'free', dim: 'personality', label: '试过的办法', ask: '试过什么办法吗？' }
    ]
  },
  {
    id: 'buy',
    hit: /想买|要买|打算买|准备买|换(?:个|台|部|款)|看中|入手(?!了)|预算|挑(?:一|个|台|款)|纠结选|哪款好/,
    title: '想添的东西',
    items: t => [
      { key: 'g_for', kind: 'free', dim: 'interest', label: '用途', ask: anchorOf(t) + '主要拿来做什么？' },
      { key: 'g_budget', kind: 'num', unit: '元|块|千|万|百', dim: 'finance', label: '预算', ask: '预算大概多少？' },
      { key: 'g_cand', kind: 'free', dim: 'skill', label: '备选', ask: '看过哪几款了？' }
    ]
  },
  {
    id: 'person',
    hit: /室友|舍友|导师|老师|同事|老板|对象|爸妈|父母|老妈|老爸|我妈|我爸|朋友|同学|奶奶|爷爷|外婆|外公/,
    title: '身边的人',
    items: t => [
      { key: 'g_touch', kind: 'freq', dim: 'social', label: '联系频率', ask: '你们平时联系多吗？' },
      { key: 'g_recent', kind: 'free', dim: 'social', label: '最近的事', ask: anchorOf(t) + '最近一次是什么时候？' },
      { key: 'g_care', kind: 'free', dim: 'personality', label: '在意的一点', ask: '最让你在意的是哪一点？' }
    ]
  },
  {
    id: 'plan',
    hit: /打算|准备|计划|目标是|争取|申请|报名|决定|想(?:去|做|学|试)/,
    title: '要做的事',
    items: (t, ctx) => {
      const out = [
        { key: 'g_first', kind: 'free', dim: 'interest', label: '第一步', ask: anchorOf(t) + '第一步准备做什么？' },
        { key: 'g_risk', kind: 'free', dim: 'personality', label: '担心的事', ask: '最担心哪一块？' }
      ];
      if (ctx && ctx.remindOn && !deadlineSaid(t)) {
        out.unshift({ key: 'g_when', kind: 'time', dim: 'routine', label: '时间', ask: ctx.remindOn + '几点？' });
      }
      return out;
    }
  }
];

/**
 * 这句话是期限（"下周一之前""月底前""三天内"）：日子已经给到头了，
 * 再问一句"下周几点？"，正好把他刚推掉的那一问塞回去。
 */
function deadlineSaid(t) {
  return !!ddl.detect(t);
}

/** 一句话是什么形状；认不出返回 null（宁可不问，也别拿通用问卷糊弄） */
function shapeOf(text) {
  const t = String(text || '');
  for (const s of SHAPES) if (s.hit.test(t)) return s;
  return null;
}

/**
 * 认这句话说的是哪件事：题库优先，题库没有就按形状。
 * 一句话里人和事都在（"和室友打羽毛球"）时认**匹配最长**的那个词——
 * 长的那一个才是这句话真正在说的事。
 */
function pickTopic(text) {
  const t = String(text || '');
  let best = null;
  let at = -1;
  let span = 0;
  for (const c of TOPICS) {
    const m = t.match(c.hit);
    if (!m || m.index == null) continue;
    const len = m[0].length;
    if (!best || len > span || (len === span && m.index < at)) { best = c; at = m.index; span = len; }
  }
  return best ? { topic: best, at } : null;
}

/** 这件事的账本名（题库 id / gen:形状），用来判"是不是同一件事" */
function topicKeyOf(text, now) {
  const hit = pickTopic(text);
  if (hit) return hit.topic.id;
  const t = String(text || '');
  if (SHAPES[0].hit.test(t) && SHAPES[2].hit.test(t)) return 'gen:trouble';
  const sh = shapeOf(t);
  if (sh) return 'gen:' + sh.id;
  return '';
}

/**
 * 不是题库里的话题，但确实交代了一件事：按形状现拆二三问。
 * 「明天下午三点开会」这种纯日程也算——只问还没说的（到哪一步、要准备什么），
 * 已经给了钟点就不再问几点。
 */
function genericItems(text, now) {
  const t = String(text || '').trim();
  const shape = shapeOf(t);
  if (shape) {
    const remindOn = nextDayOf(t);
    return { shape, items: shape.items(t, { remindOn, now }) };
  }
  /*
   * 兜底只认"往后要做的一件事"：有动作词、而且要么有日子要么有打算。
   * "我今天吃了蛋糕""我在图书馆"这种已经发生/只是状态的，不问——
   * 问了只能得到一句"到哪一步了？"，他没法答。
   */
  const future = NEXT_DAY.test(t) || /打算|准备|计划|要|得|想/.test(t);
  if (!future || !agenda.ACT.test(t)) return null;
  const items = [];
  // 期限（"下周一之前"）已经说到哪天了，再问"几点"是他刚推掉的那一问
  if (NEXT_DAY.test(t) && !hasClock(t) && !deadlineSaid(t)) {
    items.push({ key: 'g_when', kind: 'time', dim: 'routine', label: '时间', ask: nextDayOf(t) + '几点？' });
  }
  // 会、汇报、面试这种：问"和谁"比问"到哪一步"更像人话
  if (/开会|会议|组会|例会|汇报|答辩|面试/.test(t)) {
    items.push({ key: 'g_who', kind: 'free', dim: 'social', label: '和谁', ask: '和谁一起？' });
  } else {
    items.push({ key: 'g_stage', kind: 'free', dim: 'interest', label: '进度', ask: '到哪一步了？' });
  }
  items.push({ key: 'g_prep', kind: 'free', dim: 'interest', label: '准备', ask: '要准备什么？' });
  return { shape: { id: 'thing', title: '这件事' }, items };
}

/** 情绪往下走时问的那一句：只要一句，问的是"哪一段最耗人" */
function moodItems() {
  return [{ key: 'm_state', kind: 'free', dim: 'personality', label: '最耗人的地方', ask: '要是想说，最耗人的是哪一段？' }];
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function turnsSince(st, iso) {
  const at = new Date(iso || 0).getTime();
  if (!at) return 99;
  return ((st && st.messages) || [])
    .filter(m => m && m.role === 'user' && new Date(m.at).getTime() > at).length;
}

function daysSince(iso, now) {
  const at = new Date(iso || 0).getTime();
  if (!at) return Infinity;
  return (now.getTime() - at) / 864e5;
}

/**
 * 这句话里"下一次是哪天"——只要往后看的那半句。
 * 「今天去打球了，明天继续」里既有今天也有明天，日历要的是明天。
 */
const NEXT_DAY = /大?后天|明天|明日|明早|明晚|明儿|下下(?:个)?(?:周|星期|礼拜)|下周|这周|本周|周末|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{1,2}\s*号|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]/;

function nextDayOf(text) {
  const t = String(text || '');
  const re = new RegExp(NEXT_DAY.source, 'g');
  let last = '';
  let m;
  while ((m = re.exec(t)) !== null) {
    if (!m[0]) { re.lastIndex += 1; continue; }
    last = m[0];
  }
  return last;
}

/** 话题词前后六个字里有否定，就当他在说"不喜欢"，不是"常做" */
function negatedAt(text, index) {
  if (index < 0) return false;
  const win = String(text).slice(Math.max(0, index - 6), index + 6);
  return NEGATED.test(win);
}

function isDecline(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (DECLINE.test(s)) return true;
  return /^(算了|不说了|到此为止|跳过吧|不用了|不答了)[。！!？?]*$/.test(s);
}

/* ------------------------------------------------------------------ */
/* 怎么认一个答案                                                      */
/* ------------------------------------------------------------------ */

/**
 * 答案里的时间：自己带了哪一天就用它，没带就接上原话里的"明天"。
 *
 * 判据是"这句话里有没有日子"，不是"parseWhen 读没读出来"——
 * 光说"晚上七点"，parseWhen 也会给出今天 19:00，那是它替今天补的，
 * 不是他说的。只有他真带了日子（"明天下午三点""半小时后"）才认它自己那个。
 */
function resolveTimeDue(seg, remindOn, now) {
  const own = offline.parseWhen(seg, now);
  if (own && own.clock && own.hasDay && !own.coarse && !own.span && DAY_IN_ANSWER.test(String(seg || ''))) return own;
  if (remindOn) {
    const joined = offline.parseWhen(remindOn + ' ' + seg, now);
    if (joined && joined.clock && !joined.coarse && !joined.span) return joined;
  }
  return own;
}

function fmtFreq(s, m) {
  const hit = m[0].replace(/\s+/g, '');
  if (/^每(?:天|日)|^天天|^基本每天/.test(hit)) return '每天';
  if (/^每(?:周|星期|礼拜)/.test(hit)) return hit;
  if (/^每(?:月)/.test(hit)) return hit;
  return hit;
}

function matchQuestion(q, seg, sess, now) {
  const s = String(seg || '').trim();
  if (!s) return null;
  const def = defOf(sess.topic, q.key);

  if (q.kind === 'lex') {
    const lex = q.lex ? new RegExp(q.lex, 'i') : (def && def.lex);
    const m = lex ? s.match(lex) : null;
    if (m) return { value: m[0], seg: s };
    /*
     * 他答的时候不会照题面说。问"是躺下睡不着，还是半夜会醒"，
     * 他回一句"睡不着啊"——只认题面那几种说法，这一问就白问了，
     * 转头又追问一遍他刚答过的事。def.also 收的就是这种"裸着说"的答法。
     */
    const also = def && def.also;
    const m2 = also ? s.match(new RegExp(also, 'i')) : null;
    if (m2) return { value: m2[0], seg: s };
    // "随便打打""看情况"也算答了：他确实没有固定的那一种
    if (/随便|都行|看情况|不一定|换着|瞎打|乱玩|不固定/.test(s)) return { value: '不固定', seg: s };
    return null;
  }

  if (q.kind === 'time') {
    if (s.length <= 8 && /还没定|没定|不确定|不知道|再说|没想好|再看/.test(s)) {
      return { value: '还没定', seg: s, open: true };
    }
    // 「明天下午三点开会」是另一件事，不是对"几点打球"的回答——别把时间扣过来
    const hits = sess.hit ? new RegExp(sess.hit) : (topicOf(sess.topic) || {}).hit;
    if (agenda.storable(s) && hits && !hits.test(s)) return null;
    /*
     * 问的是作息（"一般什么时候玩？"），不是哪一天：他答"九点""晚上"，
     * 记的就该是"晚上九点"这句话。以前照样按 parseWhen 折成一个具体时刻，
     * 档案里多出一条「游戏时间：明天 09:00」——他根本没说过哪天，问的也不是哪天。
     * 只有他自己带上了日子（"明天上午十点"）才当一次具体安排。
     */
    const habitAsk = !sess.remindOn && /一般|平时|通常/.test(String(q.ask || ''));
    if (habitAsk && !DAY_IN_ANSWER.test(s)) {
      const plain = s.replace(/^(?:一般|通常|平时|大概|基本|差不多|大概其)\s*/, '').replace(/[了吧啊呀呢嘛哦]+$/, '');
      if (plain && plain.length <= 8 && (agenda.CLOCK.test(plain) || DAY_PART.test(plain))) {
        return { value: plain, seg: s, habit: true };
      }
    }
    const w = resolveTimeDue(s, sess.remindOn, now);
    if (!w || w.coarse || w.span || !w.clock) {
      /*
       * 问"一般什么时候"时，他答"晚上""下班后"就是一个完整的回答。
       * 这种只记作息（habit），不往日历上塞一个今天八点。
       */
      const part = s.match(DAY_PART);
      if (part && !sess.remindOn) return { value: part[1], seg: s, habit: true };
      /*
       * 问的是"什么时候考"，他答"十二月十二号""下周三"——没有钟点，
       * 但那一天就是答案。以前这种"只说了哪天"的话判成没答，这一问白问，
       * 转头又问一遍"什么时候考"。
       * 得是说得死的那个日子：光带"今天""明天"两个字的半句（"今天好累"）
       * 不算——那是他在说别的，不是在答这一问。
       */
      const datey = /月|号|日|周[一二三四五六日天]|星期|礼拜/.test(s)
        || /^(?:今天|明天|后天|大后天|昨天)[吧啊呀呢]?$/.test(s);
      if (w && w.hasDay && !w.span && datey) {
        return { value: offline.fmtDayWord(w.due, now), seg: s, habit: true };
      }
      /*
       * 没有题库的话题只问过"几点"，他答了个日子（"下周三"）也算答了。
       * 以前当没听见，这一问白问，他说的日子也丢了。
       */
      if (sess.gen && w && w.hasDay) return { value: offline.fmtDayWord(w.due, now), seg: s, habit: true };
      return null;
    }
    return { value: offline.fmtDue(w.due, now), seg: s, due: w.due };
  }

  if (q.kind === 'level') {
    for (const [v, re] of LEVELS) if (re.test(s)) return { value: v, seg: s };
    return null;
  }

  if (q.kind === 'freq') {
    const m = s.match(FREQ);
    if (!m) return null;
    return { value: fmtFreq(s, m), seg: s };
  }

  if (q.kind === 'dur') {
    const m = s.match(DUR);
    if (!m) return null;
    return { value: m[0].replace(/\s+/g, ''), seg: s };
  }

  if (q.kind === 'num') {
    const unit = q.unit || (def && def.unit) || '公里|千米|km|米|圈';
    const re = new RegExp('(\\d+(?:\\.\\d+)?|[一二两三四五六七八九十]+)\\s*(?:' + unit + ')', 'i');
    const m = s.match(re);
    if (!m) return null;
    return { value: m[0].replace(/\s+/g, ' ').trim(), seg: s };
  }

  return null; // free 交给"剩下的句子"那一步
}

/** 一句话拆成几段：标点优先，不得已才按空格 */
function splitSegs(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  return t
    .replace(/(^|\n)\s*\d+\s*[.、)）:：]\s*/g, '$1')
    .split(/[，,。；;、\n\r]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* 他这一句，每一截分别答的是哪一问                                    */
/* ------------------------------------------------------------------ */

/*
 * 题面里的"实词"：把问句自己的虚词（什么/哪一/几点/一般…）刮掉，
 * 剩下的两字一串，用来和他说的话对暗号——「睡前一般在做什么」里的"睡前"
 * 对得上「睡前还在调试程序」，那一格才填得准。
 */
const ASK_STOP = /什么|哪一?|几点|一般|什么时候|啥时候|怎么|多少|多久|现在|一下|可以|还是|或者|是否/g;
const GRAM_JUNK = /[的了是在有会要就都也还和与或个这那我你他她它么什哪几怎吗呢吧啊呀哦嘛]/;

function gramsOf(s) {
  const out = new Set();
  const src = String(s || '').replace(ASK_STOP, ' ');
  for (const run of src.split(/[^\u4e00-\u9fa5A-Za-z0-9]+/)) {
    for (let i = 0; i + 2 <= run.length; i++) {
      const g = run.slice(i, i + 2);
      if (!GRAM_JUNK.test(g)) out.add(g);
    }
  }
  return out;
}

/** 这一问问的是不是"钟点 / 日子" */
function asksTime(q) {
  return /几点|什么时候|啥时候|时间|日期|哪天|多久/.test(String(q.ask || '') + ' ' + String(q.label || ''));
}

/** 这一截里有没有半点"时间"的影子（问"什么时候"时用来判他答的是不是这件事） */
function timeish(seg) {
  const s = String(seg || '');
  if (agenda.CLOCK.test(s) || DAY_PART.test(s)) return true;
  return /凌晨|清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|半夜|深夜|下班|放学|睡前|起床|周[一二三四五六日天]|星期|礼拜|月|号|开始|以前|之前|后来|最近|年|初|底/.test(s);
}

/**
 * 这段话像不像这道题的答案。
 * 问时间的看有没有钟点（"十二点"只可能是"几点躺下"的答案）；
 * 别的看题面的实词有没有在段里出现（"睡前"）。
 * 一分没有就是"看不出关系"——交给兜底，别硬塞。
 */
function fitScore(q, seg) {
  let score = 0;
  if (asksTime(q)) {
    /*
     * 问的是"从什么时候开始的"，他答一句"室友"——一个字都不沾时间，
     * 那不是这一问的答案。以前只看题面实词，题面里带着事名（"「室友吵架」
     * 这事…"），"室友"就对上了暗号，被记成"起因：室友"。
     */
    if (!timeish(seg)) return 0;
    if (agenda.CLOCK.test(seg)) score += 6;
    else if (/早上|上午|中午|下午|傍晚|晚上|半夜|凌晨|下班|睡前|起床/.test(seg)) score += 3;
  }
  const cue = gramsOf(String(q.ask || '') + ' ' + String(q.label || ''));
  let hit = 0;
  for (const g of gramsOf(seg)) if (cue.has(g)) hit++;
  if (hit) score += Math.min(5, 2 + hit * 2);
  return score;
}

/**
 * 内容 + 形状一起打分：题面实词重合（"睡前"）之外，还要看这句像不像
 * 这一问在等的那类答案（问地点答人物，形状就不对）。
 * 非答案直接给负分，连候选都不进。
 */
function scoreOf(q, seg) {
  const r = reply.fit(q, seg);
  if (r.score < 0) return r.score;
  return fitScore(q, seg) + r.score;
}

/** 这一问本身就在问身份/地点/口味：那种时候自述画像句才是答案 */
function asksProfile(q) {
  return /在哪|哪里|哪座城市|哪个城市|什么地方|什么专业|学历|年级|身份|口味|爱吃什么|喜欢什么|做什么工作|哪一行|学的是/.test(
    String((q && q.ask) || '') + ' ' + String((q && q.label) || ''));
}

/**
 * 这句话是"多久一次 / 多少年 / 几个 / 什么档位"式的答案。
 * 只有对应的那一类问句接得住；没有那种问句时，别按题序塞进开放题
 * （问"最卡的是哪一步"，答一句"一周聊两三次"，记下来就是假进度）。
 */
function typedShape(seg) {
  const s = String(seg || '');
  if (FREQ.test(s)) return 'freq';
  if (DUR.test(s)) return 'dur';
  if (LEVELS.some(([, re]) => re.test(s))) return 'level';
  return '';
}

/**
 * 填进档案的那一小截。
 * 问时间的只留钟点（"十二点上床睡觉吧" → "十二点"）；
 * 别的刮掉题面已经说过的词（"睡前还在调试程序" → "调试程序"），
 * 不然回执会念成"睡前习惯：睡前还在调试程序"。
 */
function valueOf(q, seg, gen) {
  const s = String(seg || '').trim();
  const all = String(q.ask || '') + ' ' + String(q.label || '');
  if (asksTime(q)) {
    const m = s.match(agenda.CLOCK);
    if (m) return m[0];
  }
  let v = s.replace(/^[，,、\s]+/, '');
  /*
   * 没有题库的话题，答案是整句（"最卡的是沟通"），题面也带着他那几个字
   * （"「想买台相机」这事，主要拿来做什么"）——刮题面词会把句子刮坏。
   */
  if (!gen) {
    let cut = false;
    for (const g of gramsOf(all)) {
      if (v.startsWith(g) && v.length > g.length + 1) { v = v.slice(g.length); cut = true; break; }
    }
    for (let i = 0; i < 3; i++) {
      const v2 = v.replace(/^[的地得]*(?:还|就|都|是|一般|基本|通常)+/, '');
      if (v2 === v) break;
      v = v2;
    }
    v = v.replace(/^[的地得]+/, '');
    // 「睡前还在调试程序」→「调试程序」：只在刚刮掉题面词之后，才敢刮"在"
    if (cut) v = v.replace(/^在/, '');
    v = v.replace(/[了吧啊呀呢嘛哦]+$/, '');
  }
  return v || s;
}

/** 这段话说的是不是某道选择题的答案（"睡不着"对"是躺下睡不着，还是半夜会醒"） */
function lexHit(q, seg, sess) {
  const def = defOf(sess.topic, q.key);
  const lex = q.lex ? new RegExp(q.lex, 'i') : (def && def.lex);
  if (lex && lex.test(seg)) return true;
  return !!(def && def.also && new RegExp(def.also, 'i').test(seg));
}

/**
 * 这一截是不是"只是把已经记下的那个答案又说了一遍"。
 * 「四级」是在说考什么，不是"考试目标"——整句几乎就是这个答案才算，
 * 免得把"考上四级"这样的目标一起扔掉。
 */
function repeatsKnown(sess, seg) {
  const tp = topicOf(sess.topic);
  if (!tp) return false;
  for (const q of (tp.questions || [])) {
    if (q.kind !== 'lex' || !q.lex) continue;
    const m = String(seg).match(q.lex);
    if (!m) continue;
    const rest = String(seg).replace(m[0], '').replace(/[\s，,。；;、的吧啊呀呢嘛哦了是]/g, '');
    if (rest.length <= 1) return true;
  }
  return false;
}

/**
 * 这一截只是把话题本身又说了一遍。
 * 问"到哪一步了？"，他回一句"四级"——那是他一开始就说过的事（"下周要考四级"），
 * 不是进度。以前这种半句会被兜底按题序填进去，档案里多一条「考四级·进度：四级」。
 */
function restatesSrc(sess, seg) {
  const src = String((sess && sess.src) || '');
  const s = String(seg || '').trim();
  if (!src || !s || s.length > 8) return false;
  return src.includes(s);
}

/**
 * 每段话归到哪一问。
 *
 * 以前是"先按标点分段，有人认领的认领，没人认领的按顺序填给开放题"——
 * 顺序一错就全错：「睡不着啊，十二点上床睡觉吧，睡前还在调试程序」被填成了
 * 「入睡时间：睡不着啊」「睡前习惯：十二点上床睡觉吧」，而他真正答过的
 * 「是躺下睡不着，还是半夜会醒」反而还空着，于是又问了一遍。
 *
 * 现在分三步：
 *   ① 强匹配：每段先挨个问"你像哪一题的答案"（词表 / 钟点 / 号数 / 频次）；
 *   ② 对暗号：剩下的段和还没填的开放题两两比一比，分高的先落座；
 *   ③ 兜底：一句暗号都没有的段，才按题面顺序填给"看不出样子"的开放题。
 * 另外一条硬规矩：已经被选择题认下来的话（"睡不着"），永远不再拿去填开放题。
 */
function attribute(sess, qs, text, now) {
  let segs = splitSegs(text);

  // 一气儿答完、只用了空格："篮球 明天下午三点 还行"
  if (segs.length === 1 && qs.length > 1) {
    const ws = String(text).split(/\s+/).filter(Boolean);
    if (ws.length > 1) {
      const ok = ws.filter(x => qs.some(q => matchQuestion(q, x, sess, now)));
      if (ok.length >= 2) segs = ws;
    }
  }

  const got = new Map();
  let leftover = [];
  // 同一截话说了两遍（"睡不着，睡不着"）：记一次就够，重复的那截也别算"另起一件事"
  segs = segs.filter((s, i) => segs.indexOf(s) === i);
  for (const seg of segs) {
    let hit = null;
    for (const q of qs) {
      if (got.has(q.key)) continue;
      const m = matchQuestion(q, seg, sess, now);
      if (m) { hit = { q, m }; break; }
    }
    if (hit) got.set(hit.q.key, hit.m);
    else leftover.push(seg);
  }

  /*
   * 先筛掉"不是答案"的段：寒暄、应声、问句、整条安排、只剩标点的。
   * 单字要留着——"练哪一块"答"胸"就是一个完整回答。
   */
  // 这几问里有没有"问几点"的格：有，才轮得到"十二点"这种纯时间句当答案
  const timeSlot = qs.some(q => q.kind === 'free' && asksTime(q));
  const pool = leftover.filter(seg => {
    if (!seg || seg.length > 24) return false;
    // 只是把原话里那件事又报了一遍（问"负责哪块"，回"竞赛闭幕式"）：不是答案，别填格
    if (restatesSrc(sess, seg)) return false;
    /*
     * 先判"这根本不是答案"：反问（"就这么点吗"）、口头语（"纳尼"）、
     * 骂人话（"滚"）、在问助手（"何意味"）——这些话一个字都不该进档案。
     */
    if (reply.nonAnswer(seg).hit) return false;
    if (/[?？]$/.test(seg)) return false;
    if (isNewTopic(seg)) return false;
    if (isDecline(seg)) return false;
    // 天气、一句"好热"、一串哈哈：不是答案，别往档案里填
    if (CHITCHAT.test(seg) || LAUGH.test(seg)) return false;
    if (FREE_NOISE.test(seg)) return false;
    /*
     * 只有一个时间点的半句（"周六上午九点""下周三"）一般不当作开放题的答案。
     * 以前它会被当成"目的地"记下来——问的是"去哪儿"，答的是时间，
     * 档案里就多了一条「目的地：周六上午九点」。时间那一格交给"补时间"去接。
     * 但正在问的就是"一般几点躺下"时，那句"十二点"恰恰是答案：留着，
     * 让下面按内容去认领（不然三问里那一格永远空着，还会被再问一遍）。
     */
    const clockSeg = timeSlot && agenda.CLOCK.test(seg);
    if (!offline.taskTitleOf(seg) && !clockSeg) return false;
    if (agenda.storable(seg)) return false;
    /*
     * 这句话已经是某道选择题的答案了（"睡不着啊"），就不再算开放题的答案。
     * 不然它会被当成"入睡时间"——问的是几点，记的却是一句"睡不着"。
     */
    if (qs.some(q => q.kind === 'lex' && lexHit(q, seg, sess))) return false;
    // "四级"这种把已经记过的答案又说了一遍的半句，不占新的格
    if (repeatsKnown(sess, seg)) return false;
    return /[\p{L}\p{N}]/u.test(seg);
  });

  /*
   * 对暗号：还没填的开放题 × 剩下的段，两两打分，分高的先落座。
   * 先落座再看下一段，就不会出现"谁在句子里排前面谁得"。
   */
  const open = qs.filter(q => !got.has(q.key) && q.kind === 'free');
  const cands = [];
  for (let i = 0; i < pool.length; i++) {
    for (let j = 0; j < open.length; j++) {
      // 自述画像句（"我在上海读研""特别爱吃甜的"）不是这一问的答案，
      // 除非这一问本身就在问身份/地点/口味
      if (profileFact(pool[i]) && !asksProfile(open[j])) continue;
      const sc = scoreOf(open[j], pool[i]);
      // 3 分以下只说明"看着像一句话"，不说明它答的是这一问
      if (sc >= 3) cands.push({ i, j, sc });
    }
  }
  cands.sort((a, b) => b.sc - a.sc || a.i - b.i || a.j - b.j);
  const used = new Set();
  for (const c of cands) {
    const q = open[c.j];
    if (got.has(q.key) || used.has(c.i)) continue;
    const seg = pool[c.i];
    used.add(c.i);
    got.set(q.key, { value: valueOf(q, seg, sess.gen), seg });
    // 已经当答案用掉的段，不再算"顺带提到的另一件事"
    leftover = leftover.filter(x => x !== seg);
  }

  /*
   * 剩下还有几格空着，而某截话明显就是它的答案（"导师看过初稿"对"导师看过哪一版了？"），
   * 只是那截话带着动作词、被上面那道"别把另一件日程当答案"的筛子挡在池外。
   * 这里只认**暗号对得很准**的（两处以上实词重合），一处重合太容易撞上别的事，
   * 宁可少记一格，也不能把不相干的话塞进档案。
   */
  const spare = leftover.slice();
  for (const q of qs) {
    if (got.has(q.key) || q.kind !== 'free' || asksTime(q)) continue;
    let best = -1, seg = '';
    for (const s of spare) {
      const sc = scoreOf(q, s);
      if (sc > best) { best = sc; seg = s; }
    }
    if (best < 7 || !seg || !reply.fit(q, seg).compatible) continue;
    spare.splice(spare.indexOf(seg), 1);
    got.set(q.key, { value: valueOf(q, seg, sess.gen), seg });
    leftover = leftover.filter(x => x !== seg);
  }

  /*
   * 兜底：只有"只剩一句、只剩一格"的时候才允许按位置填，而且必须形状对得上。
   * 以前是"谁排前面谁得"：三问答乱一句，后面整排错位——这就是牛头不对马嘴的来路。
   * 现在只要有一句多余、或者形状不对，就宁可空着，也不硬塞。
   */
  const rest = pool.filter((_, i) => !used.has(i));
  const openLeft = qs.filter(q => !got.has(q.key) && q.kind === 'free' && !asksTime(q));
  if (rest.length === 1 && openLeft.length === 1) {
    const q = openLeft[0];
    const seg = rest[0];
    const rf = reply.fit(q, seg);
    if (rf.compatible && !profileFact(seg) && !restatesSrc(sess, seg)
      && !typedShape(seg) && String(seg).trim().length >= 2) {
      got.set(q.key, { value: valueOf(q, seg, sess.gen), seg });
      leftover = leftover.filter(x => x !== seg);
    }
  }

  return { got, leftover };
}

/* ------------------------------------------------------------------ */
/* 该不该问、问哪几格                                                  */
/* ------------------------------------------------------------------ */

/** 这句话里已经说了？说了就不再问 */
function saidInText(q, topicId, text, now) {
  const t = String(text || '');
  if (q.kind === 'lex') {
    const def = defOf(topicId, q.key);
    if (!def) return false;
    if (def.lex && def.lex.test(t)) return true;
    // 他开头就说"睡不着"，那一问就不用再问了
    return !!(def.also && def.also.test(t));
  }
  if (q.kind === 'time') {
    const w = offline.parseWhen(t, now);
    return !!(w && w.clock && !w.coarse && !w.span);
  }
  if (q.kind === 'level') return LEVELS.some(([, re]) => re.test(t));
  if (q.kind === 'freq') return FREQ.test(t);
  if (q.kind === 'dur') return DUR.test(t);
  return false;
}

/** 档案里已经有这一格了？有就不再问一遍 */
function knownInClues(q, st) {
  const pre = q.label + '：';
  return ((st && st.clues) || []).some(c => c && String(c.title || '').startsWith(pre));
}

/** 这个话题最近问过 / 他明确说过不想说？ */
function topicBlocked(topicId, st, now, ttlDays) {
  if (!st) return false;
  const ttl = (ttlDays == null ? TOPIC_TTL / 864e5 : ttlDays);
  const done = st.deepDone && st.deepDone[topicId];
  if (done && daysSince(done, now) < ttl) return true;
  const mute = st.deepMute && st.deepMute[topicId];
  if (mute && daysSince(mute, now) < MUTE_TTL / 864e5) return true;
  return false;
}

async function chooseTopic(text, opt) {
  const t = String(text || '').trim();
  const o = opt || {};
  if (!t || !llm.available()) return null;
  const hit = pickTopic(t);
  if (!hit) return null;
  const list = TOPICS.map(c => c.id + '：' + c.title).join('\n');
  const sys = `下面是一句用户说的话，和一份话题清单。请判断这句话**真正在说的是哪一件事**，只能从清单里选一个 id；都不贴切就选 none。
注意：一句话里出现某个词，不代表在说那个话题。"看爷爷""是我妈生日""找老师签字"说的是一件具体的事，不是在聊"身边的人"；"跑个实验"不是跑步；"写小说"不是看片。

话题清单：
${list}

只输出 JSON：{"topic":"<id 或 none>"}`;
  let raw;
  try {
    raw = await llm.chat(
      [{ role: 'system', content: sys }, { role: 'user', content: t.slice(0, 160) }],
      { json: true, temperature: 0, maxTokens: 40, timeout: o.timeout || 2500, fast: true }
    );
  } catch (e) {
    return null;
  }
  const j = llm.parseJSON(raw);
  const id = j && typeof j.topic === 'string' ? j.topic.trim() : '';
  if (id === 'none') return { none: true };
  if (id && topicOf(id)) return { id };
  return null;
}

/**
 * 要不要追一句？
 * @param {string} text 他刚说的这句
 * @param {object} st   档案
 * @param {object} opt  { now, mood, probe, eph, ws, timed }
 * @returns {null|{topic, asks, block, session}}
 */
function plan(text, st, opt) {
  const o = opt || {};
  const t = String(text || '').trim();
  const now = o.now ? new Date(o.now) : new Date();
  if (!t || t.length > 160) return null;
  if (o.eph || o.ws) return null;
  if (o.mood && (o.mood.crisis.hit || o.mood.level === 'heavy')) return null;
  // 已经有一张"做份东西"的追问卡挂着：同时问两拨，人会烦
  if (o.probe) return null;
  /*
   * 上一问还挂着的时候，要看这一句是不是在答它：
   *   · 在答（turn 认得出）→ 这一轮只收答案，不另起一问；
   *   · 没在答（换了件事）→ 那一问马上要作废，这一句该照常问。
   * 以前一律不问，于是"问完一句、他没答、换了个话题"时，新话题一句都问不到。
   */
  if (st && st.deep) {
    let answering = null;
    try { answering = turn(st.deep, t, now, st); } catch (e) { answering = null; }
    if (answering) return null;
    // 还是刚才那件事：那几问刚问过，原样再问一遍只会招人烦
    const keyNow = topicKeyOf(t, now);
    if (keyNow && keyNow === st.deep.topic) return null;
  }
  // 他正在回答"哪一条"：先让他把那件事说完
  if (st && st.pending && st.pending.need === 'which') return null;
  // 已经挂着一张没答的追问卡（做份东西那种）：两拨问题一起来，人会烦
  const openProbe = ((st && st.probes) || []).some(p => p && p.status === 'open'
    && (now.getTime() - new Date(p.at || p.createdAt || 0).getTime()) < 30 * 60000);
  if (openProbe) return null;
  /*
   * 问句不问：他在打听，不是在交代。但"还没想好带什么""纠结选哪款"是把话
   * 摊在你面前，不是问你——这种事恰恰最该问一句，别当问句放过去。
   */
  const musing = /(?:还没|没|不)(?:想好|知道|确定|决定|拿准|清楚)|纠结|拿不准/.test(t)
    && /什么|怎么|哪/.test(t);
  if (ask.isQuestion(t) && !musing) return null;
  if (correct.isCorrection(t)) return null;
  if (doubt.isDoubt(t)) return null;   // 反问是在问凭据，不是交代
  if (isDecline(t)) return null;
  /*
   * 他只是在出气（"不要啊，不想考高数"）：三问（从什么时候开始 / 最卡哪一步 /
   * 试过什么办法）对这时候的人是问卷。这句话留给"说话"那一层去接，
   * 等他自己缓过来、愿意说那件事了，再问。
   */
  if (vent.isVent(t)) return null;
  /*
   * 说的是"周末""假期"这种一段，而他还没说哪天、几点：先让"补时间"问一句。
   * 三问没有时间那一格，抢在前面问"去哪儿/去几天/和谁去"，
   * 他答一句时间还会被当成"目的地"——时间反而落不了日历。
   * （明天/周三这种单日不必让路：三问里本来就带着"明天几点？"）
   */
  const w0 = offline.parseWhen(t, now);
  if (w0 && w0.span && period.isNamed(w0.span.kind)
    && !offline.dayNamed(t) && !/两天|整个|全程|这几天/.test(t)) return null;
  // 天气、纯感叹、一串"哈哈"：这些话里没有事，问了就是硬找话
  if (CHITCHAT.test(t) || LAUGH.test(t)) return null;
  // 冷却：上一问之后，他至少要说两句
  if (st && st.deepAt && turnsSince(st, st.deepAt) < COOLDOWN_TURNS) return null;

  /*
   * 他这句情绪是往下走的（"今天上课好累"）：以前一句不问，可这恰恰是最该
   * 被问一句的时候——只是不能追着问档案。所以只问一句，问"哪一段最耗人"。
   * 危机和"很重"在上面已经挡掉了，这里只处理轻到中度。
   */
  if (o.mood && o.mood.hit && !o.mood.positive) {
    if (topicBlocked('mood', st, now, MOOD_TTL_DAYS)) return null;
    return makePlan(t, now, {
      id: 'mood', title: '这阵子的状态', verb: '', gen: true,
      items: moodItems()
    }, st);
  }

  const remindOn = nextDayOf(t);

  /*
   * 题库：一句话里可能同时提到人和事（"和室友打羽毛球"）。以前按"谁先出现"
   * 认，结果"室友"抢在"打羽毛球"前面；现在认**匹配到的最长那个词**，
   * 长的那一个才是这句话真正在说的事。
   */
  if (o.pick && o.pick.none) return null;
  const pick = o.pick ? { topic: topicOf(o.pick.id), at: -1 } : pickTopic(t);
  const topic = pick ? pick.topic : null;
  const at = pick ? pick.at : -1;

  if (topic && negatedAt(t, at)) return null;
  if (topic && !topicBlocked(topic.id, st, now)) {
    /*
     * 「和室友吵架了」匹配到的是"室友"，可这句话真正要说的是那次吵架：
     * 该问"从什么时候开始的"，不是"平时联系多吗"。人是背景，事才是重点。
     */
    const troubleish = SHAPES[0].hit.test(t) && SHAPES[2].hit.test(t);
    if (!troubleish) return planForTopic(topic, t, st, now, remindOn, o);
  }

  /*
   * 题库里没有，但这句确实交代了一件事：按"这句话是什么形状"现拆。
   * 「和室友吵架了」「想买台相机」「明天下午三点开会」都走这条。
   * 已经有一问挂着的（几点、哪一条）就不掺和，免得两拨问题一起来。
   */
  if (o.pick) return null;
  if (st && st.pending) return null;
  const g = genericItems(t, now);
  const gItems = g ? g.items.filter(i => !(o.timed && i.kind === 'time')) : [];
  if (!g || !gItems.length) return null;
  const gid = 'gen:' + g.shape.id;
  if (topicBlocked(gid, st, now, GEN_TTL_DAYS)) return null;
  return makePlan(t, now, {
    id: gid, title: g.shape.title || phraseOf(t), verb: '',
    hit: g.shape.hit ? g.shape.hit.source : '',
    gen: true, remindOn, items: gItems
  }, st);
}

function planForTopic(topic, t, st, now, remindOn, o) {
  const session0 = { topic: topic.id, title: topic.title, verb: topic.verb, remindOn, src: t.slice(0, 60) };
  const items = [];
  for (const q of topic.questions) {
    if (items.length >= MAX_ASK) break;
    if (saidInText(q, topic.id, t, now)) continue;
    if (knownInClues(q, st)) continue;
    // 期限（"这周内""下周一之前"）已经把日子说死了，再问"这周几点"是他刚推掉的那一问
    if (q.kind === 'time' && (o.timed || deadlineSaid(t))) continue;
    const askText = (typeof q.ask === 'function') ? q.ask(session0) : q.ask;
    items.push({
      key: q.key, kind: q.kind, dim: q.dim, label: q.label,
      unit: q.unit || '', ask: String(askText || '').slice(0, 40)
    });
  }
  if (!items.length) return null;
  // 挂起的是另一件事的时间：先让他把那句答完，别同时追两拨
  if (st && st.pending && st.pending.need === 'clock') return null;
  return makePlan(t, now, {
    id: topic.id, title: topic.title, verb: topic.verb,
    hit: topic.hit.source, gen: false, remindOn, items
  }, st);
}

/**
 * 组装成一问：题面、尾巴上那句"不想说就跳过"、以及要挂起来的 session。
 * session 会被写成 JSON 存进档案，所以里面只放字符串和数字，不放函数。
 */
function makePlan(t, now, cfg, st) {
  const items = (cfg.items || []).slice(0, MAX_ASK).map(i => Object.assign({}, i, {
    ask: String(i.ask || '').slice(0, 40)
  }));
  if (!items.length) return null;
  const asks = items.map(i => i.ask);
  // 三问一行一句：挤成一行要读第二遍才知道问了几件事
  const bare = asks.join('\n') + '\n（不想说就跳过，我不追着问。）';
  const block = '\n\n' + bare;
  return {
    topic: cfg.id,
    asks,
    bare,
    block,
    session: {
      id: 'deep_' + now.getTime().toString(36),
      topic: cfg.id,
      title: cfg.title || '',
      verb: cfg.verb || '',
      hit: cfg.hit || '',
      gen: !!cfg.gen,
      remindOn: cfg.remindOn || '',
      src: t.slice(0, 60),
      items,
      rounds: 0,
      askedAt: now.toISOString()
    }
  };
}

/* ------------------------------------------------------------------ */
/* 他答了                                                              */
/* ------------------------------------------------------------------ */

function sayOf(sess, q, g) {
  // 没有题库的话题：答案是开放的一句，原话放进去就成，别硬套"标签：值"
  if (sess && sess.gen) return String(g.value);
  if (q.key === 'what') {
    if (/不固定|还没|随便/.test(String(g.value))) return g.value;
    return String(sess.verb || '') + g.value;
  }
  if (q.key === 'when') return g.value;
  // "睡眠：睡不着"念着像病历；他说的就是"睡不着"，照原样念回去
  if (q.key === 'how' && q.kind === 'lex') return g.value;
  if (q.key === 'level') return '水平' + g.value;
  /*
   * "练了两年"只对健身、乐器这类"练"的事顺口；出门几天说成"练了两天"就不像人话了。
   */
  if (q.kind === 'dur') {
    if (sess && (sess.topic === 'gym' || sess.topic === 'music')) return '练了' + g.value;
    return q.label + '：' + g.value;
  }
  return q.label + '：' + g.value;
}

/**
 * 他回了一句，把这句接到问题上。
 * @returns {null|{line:string, clues:Array, reminder:object|null, session:object|null, mute:string|null}}
 *   返回 null 表示"这句不是在答这一问"——调用方立刻作废，按正常流程接他的话。
 */
function turn(sess, text, now, st) {
  const t = String(text || '').trim();
  const n = now ? new Date(now) : new Date();
  if (!sess || !t) return null;
  /*
   * 题库话题、按形状现拆的话题（gen:*）、以及情绪那一问，都要能接着答。
   * 后两种不在 TOPICS 里，靠 session 自己带的 hit/title/verb 认。
   */
  const topic = topicOf(sess.topic) || (sess.gen ? { id: sess.topic, title: sess.title || '', verb: sess.verb || '', hit: sess.hit ? new RegExp(sess.hit) : null } : null);
  if (!topic) return null;
  if (sess.askedAt && n.getTime() - new Date(sess.askedAt).getTime() > SESSION_TTL) return null;

  const qs = (sess.items || []).filter(x => x && !x.done);
  if (!qs.length) return null;

  /*
   * 他整句就是一句"这个不想说"（拒绝回答 / 保密 / 私事 / 无可奉告 / 别问了…）：
   *   · 一句都不记——以前开放题会把这句本身当成答案，「和室友吵架·起因：拒绝回答」；
   *   · 一格都不再问——后面几问也一起收掉，并把这个话题封半年；
   *   · 只回一句收场话，不追着问"那换个说法"。
   * 这一条要放在认答案之前：拒绝句里常常带着话题词（"不想说篮球的事"），
   * 先认答案就会被 vocabulary 抢走，记成"打球：篮球"。
   */
  if (isPureDecline(t)) {
    return { line: '行，那这条不问了，也不往档案里记。', clues: [], reminder: null, session: null, mute: sess.topic };
  }

  /*
   * 这是新的一段话（打招呼、应一声、换话题），不是答案：
   *   · 不说"记下了"——上一问按没答处理，交给正常流程接他；
   *   · 更不拿它去填开放题（"你好"曾变成"健身内容：你好"）。
   */
  if (isNewTopic(t)) return null;

  /*
   * 开放题最容易吞掉一句"另起一件"（问"最卡的是哪一步"，他回"想申请去交换，
   * 还没想好找谁"）——那一句会被当成"起因"记进档案。
   * 只要整句本身是一个新的打算/想买，就让路，按新话接他。
   *
   * 但这条只管"问的是什么感受"的那几问。问"和谁一起／要准备什么"时，
   * 他说"和产品组，要准备数据"就是正经答案——"准备"两个字也算新打算的话，
   * 这一句答完两格的话会被整句丢掉，档案里一格不剩。
   */
  if (sess.gen && (sess.topic === 'gen:trouble' || sess.topic === 'mood')) {
    const cur = shapeOf(t);
    if (cur && (cur.id === 'plan' || cur.id === 'buy') && ('gen:' + cur.id) !== sess.topic) return null;
  }

  /*
   * 他忽然要一份东西（"帮我写一份调研报告""给我列个提纲"）：
   * 这不是在回答"试过什么办法吗"，是一句新的请求——照答下去，
   * 只会回一句"记下了：帮我写一份……"，把要交的那份东西弄丢。
   */
  if (planner.isDocRequest(t)) return null;

  // 他在问别的、或者干脆在说另一件事：这一问让路，别堵他
  // （"不想说"在纠错模块眼里也像一句纠正，所以拒绝要先认；
  //   "还没定"同理——那是对"几点"的回答，不是一句纠正）
  const declined = isDecline(t) && !declinesOthers(t);
  const undecided = t.length <= 8 && /还没定|没定|不确定|不知道|没想好|再看|再说/.test(t);
  if (!declined && !undecided) {
    if (ask.isQuestion(t)) return null;
    if (correct.isCorrection(t)) return null;
    if (doubt.isDoubt(t)) return null;
    /*
     * 这句根本不是答案（"纳尼""滚""何意味""就这么点吗"）：
     * 这一问当场作废，交给正常流程接他。以前这些会被开放题吞成
     * "卡点：纳尼""试过的办法：滚"，档案里留下一条永远解释不清的账。
     */
    if (reply.nonAnswer(t).hit) return null;
  }

  const { got, leftover } = attribute(sess, qs, t, n);

  if (declined && !got.size) {
    // 拒绝里还夹着一件要办的事（"不想说，明天下午三点开会"）：让他先把那件说完，别一起丢掉
    if (leftover.some(s => agenda.storable(s))) return null;
    return { line: '行，这条我不问了。', clues: [], reminder: null, session: null, mute: sess.topic };
  }

  /*
   * 这句里除了答案还夹着别的事（"篮球，明天下午三点开会"）：
   * 先让他把那件事说完——日程丢了比少记一条爱好严重得多。
   * 这一问作废，他要是还想补，下次说这件事时自然会再问。
   */
  /*
   * 这句里除了答案还夹着另**一件日程**（"篮球，明天下午三点开会"）：先让他说那件。
   * 没有题库的话题不按这个话题词判——"半夜打游戏太吵"里的"打游戏"就是他答案的一部分，
   * 当成"另起一件事"会把整句答案丢掉。
   */
  if (leftover.some(s => agenda.storable(s)
    || (!sess.gen && !restatesSrc(sess, s) && TOPICS.some(c => c.hit.test(s))))) return null;

  if (!got.size) return null;

  const clues = [];
  const said = [];
  /*
   * 没有题库的话题，档案里的标题得自己认得出是哪件事：
   * 「室友吵架」这件事的"起因"，写成"室友吵架·起因：宿舍太吵"，
   * 而不是一句放在哪都行的"起因：……"。
   */
  const genPre = sess.gen ? (nameOf(sess.src) ? nameOf(sess.src) + '·' : '') : '';
  const known = Object.assign({}, sess.known || {});
  let what = String(known.what || '');
  for (const q of qs) {
    const g = got.get(q.key);
    if (!g) continue;
    // 「还没定」不是关于他的一条信息，别往档案里塞一格"未定"
    if (g.open) continue;
    if (q.key === 'what' && g.value !== '不固定') what = g.value;
    if (g.value !== '不固定' && !g.open) known[q.key] = g.value;
    said.push(sayOf(sess, q, g));
    clues.push({
      dim: q.dim,
      kind: 'fact',
      title: String(genPre + q.label + '：' + g.value).slice(0, 24),
      detail: ('他说：' + String(g.seg || t).slice(0, 24) + '｜原话：' + String(sess.src || '')).slice(0, 80),
      confidence: 0.82,
      source: 'chat',
      evidence: String(g.seg || t).slice(0, 80),
      keyword: String(g.value).slice(0, 20)
    });
  }

  /*
   * 答到时间、而且这话真指向"下一次"（原话说"明天继续"，或者他答的这句自己带了日子），
   * 才往日历上落一条。问"一般什么时候学"答"晚上"，记的是作息，不是今晚八点要练琴。
   * 没有题库的话题，时间那一格可能叫 g_when（形状现拆时起的名），按 kind 找。
   */
  let reminder = null;
  const tq = qs.find(x => x.kind === 'time');
  const wg = tq ? got.get(tq.key) : null;
  const segText = wg ? String(wg.seg || '') : '';
  const ownDay = !!NEXT_DAY.test(segText);
  const future = !!(sess.remindOn || ownDay);
  if (wg && wg.due && !wg.open && future) {
    const due = new Date(wg.due);
    if (!isNaN(due.getTime()) && due.getTime() > n.getTime()) {
      /*
       * 标题：知道"什么球"就拼成"打篮球"；那一格他没答（开头就说了"考四级"，
       * 这一问压根没问），就从他自己那句话里取——日历上该写"考四级"，
       * 不是一句放之四海的"考试"。
       */
      const title = sess.gen
        ? (offline.taskTitleOf(sess.src) || sess.title || '')
        : (what ? String(sess.verb || '') + what : (offline.taskTitleOf(sess.src) || sess.title || ''));
      if (title) reminder = offline.mkReminder(title, due);
    }
  }

  if (!said.length) {
    // 只答了"还没定"：没有可记的，也别编
    return { line: '行，时间定了再跟我说一声。', clues: [], reminder: null, session: null, mute: null };
  }

  const parts = ['记下了：' + said.join('、') + '。'];

  // 还有没答的：最多再问一轮，问完就收手
  const left = qs.filter(q => !got.has(q.key));
  let next = null;
  const rounds = Number(sess.rounds) || 0;
  if (!declined && left.length && rounds + 1 < MAX_ROUNDS) {
    next = Object.assign({}, sess, {
      items: left,
      // 第一轮答过的（什么球）带到下一轮：日历上那条才叫"打羽毛球"，不是"打球"
      known,
      rounds: rounds + 1,
      askedAt: n.toISOString()
    });
    parts.push('还想问一句：' + left.map(q => q.ask).join(' '));
  } else if (left.length) {
    parts.push('剩下的不问了。');
  }

  return {
    line: parts.join('\n'),
    clues,
    reminder,
    session: next,
    mute: declined ? sess.topic : null
  };
}

module.exports = {
  plan, turn, chooseTopic, isDecline, isPureDecline, isNewTopic, topicOf, TOPICS,
  MAX_ASK, MAX_ROUNDS, SESSION_TTL, TOPIC_TTL, MUTE_TTL, GEN_TTL_DAYS, MOOD_TTL_DAYS,
  // 测试用
  matchQuestion, attribute, splitSegs, nextDayOf, LEVELS
};
