'use strict';
/**
 * Sherlot · 通用信号词表
 *
 * 一句话里能读出人的地方，不止"学历"这一处。
 * 这里把日常语言切成十类信号，每条信号都自带 readings（读数）：
 *   —— 这个词在这句话里，能撑起哪几条推理支路，各自多硬，推理链是什么。
 *
 * 约定：一条信号可以同时喂给多个维度（"头疼"既进健康，也进作息），
 * 支路各走各的，最后在 reason.js 里合流。
 *
 * 设计红线：
 *   1. 只读用户真说过的字，不脑补症状、收入、感情状态；
 *   2. 每条读数都写 logic，能回指原文；
 *   3. 置信度克制：单一生活词 0.45~0.7，不轻易上 0.8。
 */

/* 否定词：这些字出现在信号词前面时，这条信号作废（"我不喜欢甜的"） */
const NEG_BEFORE = /(不|没|别|无|戒|讨厌|拒绝|不想|不用|吃不起)/;
const NEG_EXCEPT = /(不过|不仅|不但|不只|不断|不能不说)/;

const GROUPS = {
  /* ── 学段：不猜学校，也知道他在哪一级 ── */
  edu: [
    {
      forms: ['大一', '大二', '大三', '大四', '本科在读', '在读本科'], label: '本科在读',
      readings: [
        { dim: 'identity', title: '本科在读', detail: '有课程表，也有学期节点', conf: 0.8, logic: '自述年级，属原话陈述' },
        { dim: 'routine', title: '作息被课表切碎', detail: '空档零散，整块时间要自己抢', conf: 0.55, logic: '本科阶段的日程由课程决定' }
      ]
    },
    {
      forms: ['研一', '研二', '研三', '研究生', '硕士', '读研'], label: '研究生在读',
      readings: [
        { dim: 'identity', title: '研究生在读', detail: '有导师，有论文节点', conf: 0.82, logic: '自述阶段，属原话陈述' },
        { dim: 'routine', title: '时间自主但要交结果', detail: '没人管你几点起，只看你交什么', conf: 0.58, logic: '研究生阶段以产出而非坐班衡量' }
      ]
    },
    {
      forms: ['博一', '博二', '博士', '读博', '博士生'], label: '博士在读',
      readings: [
        { dim: 'identity', title: '博士在读', detail: '周期长，评价看论文', conf: 0.85, logic: '自述阶段，属原话陈述' }
      ]
    },
    {
      forms: ['高三', '高二', '高一', '高中'], label: '高中在读',
      readings: [
        { dim: 'identity', title: '高中在读', detail: '作息由学校和考试决定', conf: 0.8, logic: '自述阶段，属原话陈述' }
      ]
    }
  ],

  /* ── 身体：说的是哪儿不舒服，读出来的是作息和负荷 ── */
  body: [
    {
      forms: ['头疼', '头痛', '偏头痛', '脑袋疼', '脑壳疼'], label: '头痛',
      readings: [
        { dim: 'health', title: '紧张型头痛倾向', detail: '多与缺觉、久坐、颈肩紧有关', conf: 0.62, logic: '原话给出具体症状「${w}」→ 身体已经在报警' },
        { dim: 'routine', title: '睡点可能靠后', detail: '头痛先怀疑睡眠，再怀疑别的', conf: 0.5, logic: '这类头痛的第一嫌疑是缺觉，先看作息' }
      ]
    },
    {
      forms: ['失眠', '睡不着', '入睡困难', '翻来覆去'], label: '入睡困难',
      readings: [
        { dim: 'routine', title: '入睡困难', detail: '躺下之后脑子停不下来', conf: 0.7, logic: '睡眠问题被明确说出，不是猜的' },
        { dim: 'health', title: '在攒睡眠债', detail: '长期睡不够，白天会代偿性犯困', conf: 0.6, logic: '入睡困难持续下去就是睡眠债' }
      ]
    },
    {
      forms: ['胃疼', '胃痛', '胃不舒服', '胃胀', '反酸'], label: '胃不适',
      readings: [
        { dim: 'health', title: '胃部有状况', detail: '压力与三餐不规律最先打在胃上', conf: 0.66, logic: '具体部位被点名，不是泛泛说"不舒服"' },
        { dim: 'interest', title: '三餐时间可能不固定', detail: '胃病和吃饭点关系最直接', conf: 0.48, logic: '胃部症状常与进食节律绑在一起' }
      ]
    },
    {
      forms: ['颈椎', '肩膀疼', '腰疼', '腰酸', '久坐', '背疼'], label: '久坐劳损',
      readings: [
        { dim: 'health', title: '久坐型劳损', detail: '颈肩腰是伏案人群的老位置', conf: 0.65, logic: '症状位置 + 伏案生活方式' },
        { dim: 'routine', title: '单次伏案时间长', detail: '中途大概不起来活动', conf: 0.58, logic: '这类酸痛来自长时间不换姿势' }
      ]
    },
    {
      forms: ['感冒', '发烧', '咳嗽', '嗓子疼', '流鼻涕', '低烧'], label: '感冒发烧',
      readings: [
        { dim: 'health', title: '近期免疫力在低位', detail: '连续熬夜或高压之后最容易中招', conf: 0.66, logic: '急性症状出现，说明身体正在被消耗' },
        { dim: 'routine', title: '这两天该减载', detail: '带病硬扛会把病程拉长', conf: 0.55, logic: '症状期继续满负荷，恢复会更慢' }
      ]
    },
    {
      forms: ['过敏', '鼻炎', '皮肤痒', '湿疹'], label: '过敏体质',
      readings: [
        { dim: 'health', title: '过敏体质', detail: '换季和环境变化时容易发作', conf: 0.62, logic: '明确说出过敏相关问题' }
      ]
    },
    {
      forms: ['痛经', '姨妈', '例假', '生理期'], label: '经期不适',
      readings: [
        { dim: 'health', title: '经期有不适', detail: '那几天状态会明显下滑', conf: 0.7, logic: '用户主动提到生理期，属直接陈述' }
      ]
    },
    {
      forms: ['牙疼', '智齿', '补牙', '拔牙'], label: '牙齿问题',
      readings: [
        { dim: 'health', title: '牙齿有未处理的问题', detail: '牙痛通常拖不得', conf: 0.64, logic: '具体牙科症状或动作' }
      ]
    },
    {
      forms: ['体检', '复查', '吃药', '看医生', '挂号'], label: '健康管理',
      readings: [
        { dim: 'health', title: '在做主动健康管理', detail: '有体检/复诊节奏，说明在意指标', conf: 0.6, logic: '主动就医或体检是明确行为' }
      ]
    },
    {
      forms: ['眼睛干', '眼疲劳', '近视', '看屏幕久了'], label: '用眼过度',
      readings: [
        { dim: 'health', title: '用眼强度偏高', detail: '屏幕时间大概率超过 8 小时', conf: 0.6, logic: '眼部症状直接对应屏幕时长' },
        { dim: 'routine', title: '长时段盯屏', detail: '中间缺少远眺的间隔', conf: 0.52, logic: '眼疲劳来自连续近距离用眼' }
      ]
    }
  ],

  /* ── 作息与习惯：时间是怎么被花掉的 ── */
  habit: [
    {
      forms: ['熬夜', '通宵', '三点睡', '两点睡', '三点才睡', '两点才睡', '才睡', '睡得晚', '晚睡', '黑白颠倒'], label: '熬夜',
      readings: [
        { dim: 'routine', title: '夜型作息', detail: '深夜是主要产出时段', conf: 0.72, logic: '直接说出熬夜行为，不是语气推测' },
        { dim: 'health', title: '长期睡眠不足', detail: '夜型不等于睡够', conf: 0.58, logic: '熬夜与睡眠时长直接冲突' }
      ]
    },
    {
      forms: ['早起', '六点起', '五点起', '晨跑', '早起打卡'], label: '早起',
      readings: [
        { dim: 'routine', title: '晨型人', detail: '上午是状态最好的时段', conf: 0.64, logic: '主动提到早起，属行为陈述' }
      ]
    },
    {
      forms: ['午睡', '午休', '趴一会儿', '眯一会儿'], label: '午休',
      readings: [
        { dim: 'routine', title: '有午间恢复习惯', detail: '下午的续航靠这一觉', conf: 0.52, logic: '午休是稳定的日程锚点' }
      ]
    },
    {
      forms: ['通勤', '地铁', '几号线', '公交', '早高峰', '挤地铁'], label: '通勤',
      readings: [
        { dim: 'location', title: '有固定通勤路径', detail: '住处与工作地是两点一线', conf: 0.66, logic: '通勤语汇说明日常半径固定' },
        { dim: 'routine', title: '每天有一块时间被通勤吃掉', detail: '这段只适合听和看，不适合写', conf: 0.56, logic: '通勤时长会压缩可支配时间' }
      ]
    },
    {
      forms: ['加班', '打卡', '工位', '周报', '日报', '996'], label: '职场节奏',
      readings: [
        { dim: 'identity', title: '职场人', detail: '不是学生式的作息', conf: 0.72, logic: '加班/打卡/工位是职场语汇' },
        { dim: 'routine', title: '工作时长偏长', detail: '晚上和周末的可支配时间被压', conf: 0.62, logic: '这些词通常出现在长工时语境' }
      ]
    },
    {
      forms: ['健身', '撸铁', '跑步', '游泳', '骑行', '瑜伽', '羽毛球', '爬山'], label: '运动',
      readings: [
        { dim: 'health', title: '有运动习惯', detail: '体能基础不错，恢复能力也更强', conf: 0.66, logic: '具体运动项目被点名' },
        { dim: 'routine', title: '一周有固定运动时段', detail: '可以作为日程锚点', conf: 0.55, logic: '运动通常是固定频率的行为' }
      ]
    },
    {
      forms: ['刷手机', '短视频', '抖音', '小红书', '刷视频'], label: '碎片内容',
      readings: [
        { dim: 'routine', title: '睡前屏幕时间偏长', detail: '入睡被内容拖着走', conf: 0.56, logic: '短视频语汇多出现在睡前场景' },
        { dim: 'interest', title: '内容摄入偏碎片', detail: '长文阅读可能需要别的方式喂', conf: 0.5, logic: '平台属性决定内容颗粒度' }
      ]
    }
  ],

  /* ── 口味与偏好：喜欢什么，怎么被安慰 ── */
  taste: [
    {
      forms: ['甜食', '甜品', '蛋糕', '奶茶', '布丁', '马卡龙', '提拉米苏', '巧克力', '冰淇淋'], label: '嗜甜',
      readings: [
        { dim: 'interest', title: '嗜甜', detail: '对甜点有稳定偏好', conf: 0.78, logic: '具体甜点品类被反复点名' },
        { dim: 'personality', title: '甜食是奖励机制', detail: '写完一段就值得给自己一口', conf: 0.55, logic: '把甜食当奖赏的人，靠即时反馈推进' }
      ]
    },
    {
      forms: ['咖啡', '美式', '拿铁', '手冲', '冷萃', '咖啡因'], label: '咖啡',
      readings: [
        { dim: 'interest', title: '咖啡因刚需', detail: '咖啡是每天的固定动作', conf: 0.7, logic: '具体咖啡品类出现，不是随口一提' },
        { dim: 'routine', title: '一天有固定的咖啡点', detail: '多半在上午或午后', conf: 0.52, logic: '咖啡依赖往往对应固定时段' }
      ]
    },
    {
      forms: ['火锅', '烧烤', '川菜', '湘菜', '麻辣', '螺蛳粉', '重辣'], label: '重口味',
      readings: [
        { dim: 'interest', title: '口味偏重', detail: '清淡的东西满足不了', conf: 0.62, logic: '菜系词指向明确口味' }
      ]
    },
    {
      forms: ['日料', '寿司', '刺身', '清淡', '轻食'], label: '偏清淡',
      readings: [
        { dim: 'interest', title: '口味偏清淡', detail: '重油重辣不是首选', conf: 0.55, logic: '菜系选择反映口味基线' }
      ]
    },
    {
      forms: ['茶', '普洱', '乌龙', '白茶', '泡茶'], label: '茶',
      readings: [
        { dim: 'interest', title: '有喝茶习惯', detail: '比咖啡更温和的提神方式', conf: 0.52, logic: '茶类词出现，属稳定偏好' }
      ]
    },
    {
      forms: ['猫', '狗', '宠物', '猫猫', '狗狗', '布偶', '柯基'], label: '小动物',
      readings: [
        { dim: 'interest', title: '喜欢小动物', detail: '对猫狗有稳定的情绪反应', conf: 0.6, logic: '宠物词出现，通常带情感偏好' },
        { dim: 'social', title: '养宠或想养', detail: '独居时宠物承担陪伴功能', conf: 0.45, logic: '宠物话题常与陪伴需求同现' }
      ]
    },
    {
      forms: ['游戏', 'Steam', '原神', 'switch', '开黑', '上分', '崩铁', '主机'], label: '游戏',
      readings: [
        { dim: 'interest', title: '游戏玩家', detail: '屏幕是他的解压口', conf: 0.66, logic: '平台或玩法词被点名' },
        { dim: 'personality', title: '靠沉浸式内容回血', detail: '休息方式是"进入另一个世界"', conf: 0.52, logic: '游戏作为解压方式的特征明显' }
      ]
    },
    {
      forms: ['动漫', '番剧', '二次元', '漫画', 'cos', '同人'], label: '二次元',
      readings: [
        { dim: 'interest', title: '二次元受众', detail: '追番/同人是稳定内容源', conf: 0.64, logic: '垂类语汇直接指向兴趣圈层' }
      ]
    },
    {
      forms: ['追剧', '电影', '综艺', '演唱会', '乐队', 'livehouse'], label: '影音现场',
      readings: [
        { dim: 'interest', title: '影音消费稳定', detail: '有固定追的内容或现场', conf: 0.56, logic: '具体内容形态被提到' }
      ]
    }
  ],

  /* ── 工具与技能：手上有什么，能给到多深 ── */
  tool: [
    {
      forms: ['Python', 'python', 'pandas', 'numpy', '爬虫'], label: 'Python',
      readings: [
        { dim: 'skill', title: '会 Python', detail: '数据处理和脚本能自己写', conf: 0.76, logic: '具体语言/库被点名，不是泛泛说"会写代码"' }
      ]
    },
    {
      forms: ['C++', 'cpp', 'C语言', '指针', '编译器'], label: 'C/C++',
      readings: [
        { dim: 'skill', title: '会 C/C++', detail: '对内存和底层有基本概念', conf: 0.76, logic: '具体语言被点名，且常出现在课程/算法场景' }
      ]
    },
    {
      forms: ['Java', 'Go', 'Rust', 'TypeScript', '前端', '后端', 'React', 'Vue'], label: '工程语言',
      readings: [
        { dim: 'skill', title: '有工程开发经验', detail: '不止写过作业级代码', conf: 0.72, logic: '工程栈词出现，通常是真实项目语境' }
      ]
    },
    {
      forms: ['代码', '编程', '算法', '调试', '报错', 'bug', '编译'], label: '编程',
      readings: [
        { dim: 'skill', title: '能独立写和调代码', detail: '遇到报错不会停在原地', conf: 0.7, logic: '调试语汇说明动过手，不是只看过' }
      ]
    },
    {
      forms: ['VS Code', 'Visual Studio', 'PyCharm', 'Git', 'GitHub', 'IDE'], label: '开发工具',
      readings: [
        { dim: 'skill', title: '有完整开发环境', detail: '不是在线编辑器级别的使用', conf: 0.7, logic: '本地 IDE 与版本工具是持续开发的标志' }
      ]
    },
    {
      forms: ['Excel', '表格', '透视表', 'VLOOKUP', '函数公式'], label: '表格',
      readings: [
        { dim: 'skill', title: '表格处理熟练', detail: '能把数据整理成结论', conf: 0.64, logic: '具体功能词说明用过真表格' }
      ]
    },
    {
      forms: ['SPSS', 'Stata', 'R语言', 'Matlab', '计量', '回归'], label: '量化工具',
      readings: [
        { dim: 'skill', title: '会量化分析工具', detail: '能跑回归、做检验', conf: 0.7, logic: '统计软件名被点名' }
      ]
    },
    {
      forms: ['Figma', 'PS', 'PR', '剪辑', '摄影', '手绘', '建模', '排版'], label: '视觉创作',
      readings: [
        { dim: 'skill', title: '有视觉/创作技能', detail: '能自己出图或出片', conf: 0.66, logic: '创作工具或动作词出现' }
      ]
    },
    {
      forms: ['雅思', '托福', '四六级', 'GRE', '考研英语'], label: '语言考试',
      readings: [
        { dim: 'skill', title: '在准备语言考试', detail: '有明确分数目标', conf: 0.68, logic: '考试名出现，属明确目标' },
        { dim: 'pursuit', title: '有考试节点压着', detail: '备考期作息会被重排', conf: 0.6, logic: '考试日期是硬截止' }
      ]
    },
    {
      forms: ['大模型', 'ChatGPT', '提示词', 'Claude', 'AI 工具'], label: 'AI 工具',
      readings: [
        { dim: 'skill', title: '用 AI 工具干活', detail: '愿意把重复劳动交出去', conf: 0.58, logic: '主动提到模型/提示词，说明在用' }
      ]
    }
  ],

  /* ── 钱：预算决定推荐的下限 ── */
  money: [
    {
      forms: ['穷', '省钱', '吃土', '预算', '学生党', '便宜点', '性价比', '太贵'], label: '预算敏感',
      readings: [
        { dim: 'finance', title: '预算敏感', detail: '价格是第一道筛子', conf: 0.66, logic: '价格相关表达明确出现' },
        { dim: 'interest', title: '平价替代更受用', detail: '推荐要带价位，别只讲好', conf: 0.55, logic: '预算约束下，方案必须落在可支付区间' }
      ]
    },
    {
      forms: ['房租', '还贷', '工资', '月薪', '生活费', '攒钱'], label: '独立收支',
      readings: [
        { dim: 'finance', title: '有独立收支结构', detail: '支出里有一块是固定的', conf: 0.62, logic: '房租/工资类词出现，说明自己管钱' },
        { dim: 'identity', title: '经济上已独立', detail: '不是纯靠家里的阶段', conf: 0.55, logic: '固定支出意味着独立生活' }
      ]
    },
    {
      forms: ['基金', '股票', '理财', '定投', '收益率'], label: '理财',
      readings: [
        { dim: 'finance', title: '有投资行为', detail: '对风险和收益有基本概念', conf: 0.6, logic: '具体理财动作被提到' }
      ]
    }
  ],

  /* ── 关系：谁在他的生活里 ── */
  relation: [
    {
      forms: ['室友', '舍友', '合租'], label: '合住',
      readings: [
        { dim: 'social', title: '与人合住', detail: '作息要迁就另一个人', conf: 0.6, logic: '合住状态是明确的生活事实' },
        { dim: 'identity', title: '学生或合租青年', detail: '两种可能，都指向非独居', conf: 0.5, logic: '合住人群集中在学生与初入职场' }
      ]
    },
    {
      forms: ['我妈', '我爸', '家里', '父母', '老家'], label: '家人',
      readings: [
        { dim: 'social', title: '与家里联系紧', detail: '家里会介入日常决策', conf: 0.56, logic: '家人称谓出现在日常语境' },
        { dim: 'location', title: '老家不在常驻地', detail: '"回老家"意味着两地', conf: 0.45, logic: '提到老家，通常与现居地分离' }
      ]
    },
    {
      forms: ['对象', '男朋友', '女朋友', '老公', '老婆', '伴侣'], label: '伴侣',
      // "研究对象"不是恋爱对象
      exclude: /研究对象|对象是|的对象|对象化/,
      readings: [
        { dim: 'social', title: '有稳定伴侣', detail: '时间安排里要留一块给另一个人', conf: 0.62, logic: '伴侣称谓直接出现' }
      ]
    },
    {
      forms: ['同事', '老板', '领导', '甲方', '客户'], label: '职场关系',
      readings: [
        { dim: 'social', title: '职场关系是主要社交面', detail: '压力源大概率在这里', conf: 0.64, logic: '职场称谓被点名' },
        { dim: 'identity', title: '已进入职场', detail: '有明确的上下级或甲乙方关系', conf: 0.68, logic: '这类关系只在工作场景成立' }
      ]
    },
    {
      forms: ['导师', '师兄', '师姐', '师弟', '师妹', '组会', '课题组'], label: '师门',
      readings: [
        { dim: 'identity', title: '有导师的科研身份', detail: '在读或刚毕业，跑不掉', conf: 0.78, logic: '师门语汇是科研身份的直接证据' },
        { dim: 'social', title: '师门是重要关系网', detail: '进度与评价都挂在上面', conf: 0.6, logic: '组会/师兄师姐构成日常评价体系' }
      ]
    },
    {
      forms: ['闺蜜', '兄弟', '朋友', '同学', '舍友群'], label: '朋友圈',
      readings: [
        { dim: 'social', title: '有稳定朋友圈', detail: '情绪有出口', conf: 0.5, logic: '朋友类称谓出现' }
      ]
    },
    {
      forms: ['孩子', '娃', '宝宝', '带娃'], label: '有孩子',
      readings: [
        { dim: 'identity', title: '已为人父母', detail: '可支配时间是碎片化的', conf: 0.72, logic: '育儿语汇直接指向家庭阶段' }
      ]
    },
    {
      forms: ['相亲', '催婚', '结婚'], label: '婚恋压力',
      readings: [
        { dim: 'social', title: '有来自家里的婚恋压力', detail: '这类话题往往带着被动', conf: 0.58, logic: '相亲/催婚是外部施加的议题' },
        { dim: 'personality', title: '正处在被催促的阶段', detail: '对"进度"两个字敏感', conf: 0.5, logic: '被催的人对时间表反应更强' }
      ]
    }
  ],

  /* ── 情绪：此刻电量，决定回复的长度 ── */
  mood: [
    {
      forms: ['累', '疲惫', '撑不住', '没力气', '电量低', '卷不动'], label: '疲惫',
      // "积累/拖累"不是情绪
      exclude: /积累|累积|累加|连累|拖累|累赘/,
      readings: [
        { dim: 'personality', title: '近期电量低', detail: '别给长清单，给一件就够', conf: 0.68, logic: '疲惫被直接说出，属原话陈述' },
        { dim: 'routine', title: '需要减载', detail: '这两天的排期该往下砍', conf: 0.55, logic: '电量低时继续满负荷会反噬' }
      ]
    },
    {
      forms: ['焦虑', '慌', '压力大', '来不及', '紧张', '心慌'], label: '紧绷',
      readings: [
        { dim: 'personality', title: '处在紧绷期', detail: '对"还剩多少时间"特别敏感', conf: 0.66, logic: '焦虑类词被直接说出' },
        { dim: 'routine', title: '时间被挤压', detail: '要么在赶，要么在等', conf: 0.52, logic: '来不及的感受来自排期过密' }
      ]
    },
    {
      forms: ['烦', '崩溃', '气死', '受不了', '火大', '抓狂'], label: '烦躁',
      // "麻烦你提醒我"不是烦躁
      exclude: /麻烦|烦请|烦劳|不厌其烦/,
      readings: [
        { dim: 'personality', title: '容易被小事点燃', detail: '不是脾气问题，是余量不够', conf: 0.6, logic: '烦躁词密集出现' }
      ]
    },
    {
      forms: ['难过', '想哭', '失落', '委屈', 'emo', '低落'], label: '低落',
      readings: [
        { dim: 'personality', title: '情绪在低谷', detail: '先接住，再给方案', conf: 0.62, logic: '低落表达明确' },
        { dim: 'social', title: '需要有人站在他这边', detail: '此刻不建议讲道理', conf: 0.5, logic: '低落时对共情的需求高于信息' }
      ]
    },
    {
      forms: ['开心', '太好了', '爽', '舒服', '棒', '顺利'], label: '状态好',
      readings: [
        { dim: 'personality', title: '状态在线', detail: '这时候推进难事成功率最高', conf: 0.55, logic: '积极情绪被直接表达' }
      ]
    },
    {
      forms: ['内耗', '自我怀疑', '没用', '摆烂', '躺平'], label: '内耗',
      readings: [
        { dim: 'personality', title: '内耗型', detail: '真正的消耗在自我审判上', conf: 0.6, logic: '内耗语汇说明他在跟自己较劲' }
      ]
    }
  ],

  /* ── 职业：不是学生，是哪一行 ── */
  job: [
    {
      forms: ['程序员', '前端', '后端', '运维', '算法工程师', '研发工程师', '码农'], label: '技术岗',
      readings: [
        { dim: 'identity', title: '技术岗', detail: '给方案可以直接上代码', conf: 0.72, logic: '岗位名被直接说出' },
        { dim: 'skill', title: '有工程实践', detail: '关心的是能不能跑，不是概念' , conf: 0.64, logic: '技术岗的日常就是交付可运行的东西' }
      ]
    },
    {
      forms: ['产品经理', '产品运营', '新媒体运营', '销售', 'BD', '市场部'], label: '业务岗',
      readings: [
        { dim: 'identity', title: '业务岗', detail: '关心指标、转化和人', conf: 0.7, logic: '岗位名被直接说出' }
      ]
    },
    {
      forms: ['老师', '教师', '班主任', '教研'], label: '教育从业',
      // "老师布置的作业"说明他是学生，不是老师
      exclude: /老师(说|讲|布置|让|叫|要求)|我们老师|我老师|老师说/,
      readings: [
        { dim: 'identity', title: '教育从业者', detail: '作息跟着学期走', conf: 0.72, logic: '职业称谓明确' }
      ]
    },
    {
      forms: ['医生', '护士', '规培', '值班'], label: '医疗从业',
      readings: [
        { dim: 'identity', title: '医疗从业者', detail: '排班不按周一到周五', conf: 0.75, logic: '职业称谓明确' },
        { dim: 'routine', title: '排班不规律', detail: '别按朝九晚五给他排计划', conf: 0.5, logic: '医疗岗普遍轮班' }
      ]
    },
    {
      forms: ['设计师', '插画师', '做设计', 'UI设计', '视觉设计'], label: '设计岗',
      readings: [
        { dim: 'identity', title: '设计岗', detail: '对版式和审美的要求会更高', conf: 0.7, logic: '岗位名被直接说出' }
      ]
    },
    {
      forms: ['会计', '财务', '审计', '法务', 'HR', '人事'], label: '职能岗',
      readings: [
        { dim: 'identity', title: '职能岗', detail: '流程与合规是日常', conf: 0.7, logic: '岗位名被直接说出' }
      ]
    },
    {
      forms: ['公务员', '事业编', '体制内', '考编'], label: '体制内',
      readings: [
        { dim: 'identity', title: '体制内或备考体制内', detail: '节奏与考核逻辑不同', conf: 0.72, logic: '编制相关词出现' }
      ]
    }
  ],

  /* ── 目标：有截止的事，才会真正挤到日程里 ── */
  pursuit: [
    {
      forms: ['考研', '考公', '考证', '二战', '备考'], label: '备考',
      readings: [
        { dim: 'identity', title: '在备考', detail: '有明确的考试日期压着', conf: 0.7, logic: '备考动作被直接说出' },
        { dim: 'routine', title: '学习时段固定', detail: '每天有一块不可动的自习时间', conf: 0.55, logic: '备考必然带来固定时段' }
      ]
    },
    {
      forms: ['秋招', '春招', '投递', '面试', 'offer', '简历'], label: '求职',
      readings: [
        { dim: 'identity', title: '正在求职', detail: '处在投递和面试的循环里', conf: 0.7, logic: '求职动作词出现' }
      ]
    },
    {
      forms: ['减肥', '减脂', '增肌', '体脂', '控制饮食'], label: '体型管理',
      readings: [
        { dim: 'health', title: '有体型管理目标', detail: '饮食和运动都在被记录', conf: 0.65, logic: '目标被明确说出' }
      ]
    },
    {
      forms: ['学英语', '学编程', '自学', '转行', '补基础'], label: '补技能',
      readings: [
        { dim: 'skill', title: '在补新技能', detail: '需要一个能立刻上手的路径', conf: 0.62, logic: '学习动作被直接说出' }
      ]
    },
    {
      forms: ['ddl', 'DDL', '截止', '死线', '截稿'], label: '硬截止',
      readings: [
        { dim: 'routine', title: '排期被硬截止卡住', detail: '时间不可谈判，范围可以', conf: 0.68, logic: '明确说出截止概念' },
        { dim: 'personality', title: '临近截止会压掉别的事', detail: '这段时间别给他加新任务', conf: 0.55, logic: '截止期的人没有余量' }
      ]
    },
    {
      forms: ['创业', '做产品', '做项目', '副业'], label: '做自己的事',
      readings: [
        { dim: 'identity', title: '在做自己的项目', detail: '身份不止一个', conf: 0.6, logic: '主动提到自己的项目' }
      ]
    }
  ],

  /* ── 时间：说这句话的时刻本身也是线索 ── */
  time: [
    {
      forms: ['凌晨', '深夜', '半夜', '午夜'], label: '深夜',
      readings: [
        { dim: 'routine', title: '夜里仍在线', detail: '这个点还在说事，睡点不会早', conf: 0.7, logic: '说话时刻本身就是作息证据' }
      ]
    },
    {
      forms: ['清晨', '一大早', '天没亮'], label: '清晨',
      readings: [
        { dim: 'routine', title: '早间时段活跃', detail: '上午大概率是他的高效区', conf: 0.55, logic: '说话时刻落在清晨' }
      ]
    },
    {
      forms: ['周末', '双休', '假期'], label: '周末',
      readings: [
        { dim: 'routine', title: '周末有整块时间', detail: '周末的时间是整块的，适合提前定下来', conf: 0.45, logic: '周末是可支配时间最长的时段' }
      ]
    },
    {
      forms: ['每天', '每周', '总是', '一般都', '习惯'], label: '固定节律',
      readings: [
        { dim: 'routine', title: '有重复出现的节律', detail: '这类事可以直接做成固定日程', conf: 0.5, logic: '"每天/每周"这类频率词=重复行为' }
      ]
    }
  ]
};

/* 展平成统一结构：[{ type, forms, label, readings }] */
const SIGNALS = [];
for (const type of Object.keys(GROUPS)) {
  for (const s of GROUPS[type]) SIGNALS.push(Object.assign({ type }, s));
}

/** 这些类型的信号，被否定词一盖就作废（"我不累""不吃甜的"） */
const NEGATABLE = new Set(['body', 'habit', 'taste', 'money', 'relation', 'mood', 'job', 'pursuit']);

/** 第一人称语境下，生活类信号的置信度略微上调 */
const PERSONAL = new Set(['body', 'habit', 'taste', 'money', 'relation', 'mood', 'pursuit', 'time']);

/** 类型 → 中文标签（前端也用这套说法） */
const TYPE_LABEL = {
  place: '地点', institution: '学校', domain: '领域', artifact: '产出物', topic: '议题', role: '角色',
  edu: '学段', body: '身体', habit: '作息', taste: '口味', tool: '工具', money: '消费',
  relation: '关系', mood: '情绪', job: '职业', pursuit: '目标', time: '时点'
};

/**
 * 判断信号词在原文里是否被否定
 * 只看前面 6 个字，且排除"不过/不但"这类假否定
 */
function negated(text, index) {
  const pre = String(text || '').slice(Math.max(0, index - 6), index);
  if (!pre) return false;
  if (NEG_EXCEPT.test(pre)) return false;
  return NEG_BEFORE.test(pre);
}

module.exports = { GROUPS, SIGNALS, TYPE_LABEL, NEGATABLE, PERSONAL, negated };
