'use strict';
/**
 * 日程闸门
 *  — 这句话到底该不该记成日程（而不是把闲聊、往事、习惯、状态当成日程）
 *  — 这条日程是不是已经记过（只是换了个说法／改了个时间）
 *
 * 只做纯文本判断，不碰存储、不依赖别的模块，方便单测。
 * 两道闸都走这里：本地引擎落库前、模型分析结果落库前、手动添加前。
 */

/* ---------------- 词表 ---------------- */

// 明确托付：「这件事你替我记着」
const DEMAND = /提醒我|提醒一下|提醒下|叫我|记得|别忘|不要忘|日程|待办|安排一下|加个?日程|记一下|记个|帮我记|定个?闹钟|闹钟定/;
// 只有这些词才允许问句里出现（"能提醒我…吗？"是托付，"你记得…吗？"是考我）
const STRONG = /提醒我|提醒一下|叫我|帮我记|记一下|记个|安排一下|加个?日程/;
/*
 * "明天不用提醒我了吗？"里的"提醒我"是被否掉的：那是在问，不是在托付。
 * 不摘掉的话，闸门把它当成"他又让我提醒一件叫『不用了吗』的事"，
 * 还追着问"几点？"——答案没给，反倒多出一条挂起。
 * "别忘了提醒我"是催我记，得留：关键词前面出现"忘"就不算否定。
 */
const DEMAND_A = /能不能|可不可以|要不要|是不是|行不行|好不好|有没有/g;
function negDemand(t) {
  const s = String(t || '');
  const m = s.match(DEMAND);
  if (!m) return false;
  // 只认紧挨着关键词的那几个字："我明天不用提醒我" 是另一回事
  const head = s.slice(0, m.index).replace(DEMAND_A, '');
  const win = head.slice(-4);
  if (/忘/.test(win)) return false;
  return /[不别甭没]/.test(win);
}

// 讲的是过去，不是将来要做的事（"论文终于交上去了"是报喜，不是安排）
const PAST = /昨天|昨晚|昨夜|前晚|前天|刚才|刚刚|上次|上周|上个月|去年|那天|那次|已经|早就|之前|终于|上去了|下来了|搞定了|完事了|交掉了|通过了/;
// 明确指向过去的一段（"上周三""上个月底"）：句子里再出现"周三""月底"也还是往事
const PAST_SPAN = /上周|上(?:个)?(?:星期|礼拜)|上个?月|去年|前年/;
// 明确指向将来的词：句子里有它，就不算"只在讲过去"
const FUTURE = /大?后天|明天|明日|明早|明晚|明儿|今天|今晚|今日|今早|下下(?:个)?(?:周|星期|礼拜)|下周|这周|本周|周末|工作日|上班日|节假日|假期|小长假|长假|双休日|双休|元旦|春节|过年|除夕|清明|劳动节|五一|端午|中秋|国庆|黄金周|十一(?![月个点分])|月底|月初|下下个?月|下个月|这个月|本月|年底|年末|明年|下个?季度|天后|周后|星期后|礼拜后|月后|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|[一二两三四五六七八九十]{1,3}\s*月\s*[一二两三四五六七八九十]{1,3}\s*[日号]|\d{1,2}\s*号(?!\s*(?:楼|线|院|门|房|口|机|店|车))|[一二两三四五六七八九十]{1,3}\s*号(?!\s*(?:楼|线|院|门|房|口|机|店|车))|\d+\s*天\s*(?:之)?内|[一二两三四五六七八九十]+\s*天\s*(?:之)?内|\d+\s*(?:个)?\s*(?:周|星期|礼拜|月)\s*(?:之)?内|[一二两三四五六七八九十]+\s*(?:个)?\s*(?:周|星期|礼拜|月)\s*(?:之)?内|待会儿?|一会儿|过会儿|晚点|稍后|马上|立刻|现在/;
// 经常性的事，不是一次性日程
// 「工作日」本身就是"每个工作日"：说"工作日晚上跑步"是在说作息，不是哪天去跑一次
const HABIT = /每天|每周|每月|天天|一般|通常|平时|总是|老是|经常|常常|反复|习惯于|习惯了|(?:每个)?工作日|上班日/;
/*
 * 但"连续五天每天练琴""为期一周每天早课"是有头有尾的一段事：
 * 这里的"每天"只是在说这几天都做，不是在说一辈子的习惯。
 * 有明确期限的，就不按习惯否掉。
 */
const BOUNDED = /连续|连着|为期|一共|总共|(?:\d+|[一二两三四五六七八九十]{1,3})\s*(?:天|日|周|星期|礼拜|个?月)(?:时间|功夫)?(?!\s*(?:后|前|左右))/;
// 说的是"我此刻怎么样"，不是"我要去做什么"
const STATE = /好累|很累|累了|困了|好困|饿了|好饿|烦死|好烦|焦虑|压力大|头疼|头痛|失眠|睡不着|胃疼|不舒服|开心|难过|失落|无聊|想哭|emo|有点冷|有点热/;
/*
 * 语气词：说出来只是"应一声"，不是在交代一件事。
 *
 * 「哦对，周六要去同学聚餐」——"哦对"是在接话，"周六要去同学聚餐"才是事。
 * 以前挑标题时，这一小句有字、不是状态、不是时长、也不是"时间还没定"，
 * 就被当成要记得的那件事：日程标题成了"哦对"，真正的事反而没进日历。
 *
 * 口径：整句只由这些字堆起来才算语气词（"哦""嗯嗯""对了""咱对""好吧"），
 * 只要剩一个字是实词就不算（"那个会"里的"会"是实词，不能剥成空）。
 */
const FILLER_HEAD = '哦对了|噢对了|喔对了|嗯对了|哦对|噢对|喔对|哎对|嗯对|对了|对啊|是的|是吧|话说|那个|这个|就是|其实|反正|好吧|行吧|好的|咱们?';
const FILLER_BIT = '哦|噢|喔|嗯|哎|唉|诶|欸|啊|呀|呃|哈|嘿|哟|嚯|嗐|对|是|好|行|就|那|这|吧|呢|嘛|啦';
const FILLER = new RegExp('^(?:' + FILLER_HEAD + '|' + FILLER_BIT + ')+$');
/** 这一小句是不是只在"应一声"（"哦对""嗯""好吧""咱对"） */
function fillerOnly(clause) {
  const s = String(clause || '').replace(/[\s，,。！!？?、；;…~～—]/g, '');
  return !!s && FILLER.test(s);
}
// 已经做完的事："论文终于交上去了"是报喜，不是安排
/*
 * 「吃了/喝完了/玩过了」是已经发生的事，别当明天的安排。
 * 只认紧跟在动词后面的"了"——"该吃饭了""要开会了"里的了在名词/时间后面，
 * 那是将来的口气，不能算做完。
 */
const DONE = /(交|写|做|考|答|搞|弄|发|改|背|复习|准备|吃|喝|玩|逛)(完|好|掉|上去|下来|出来|过)?了/;
// 但"明天要交了"仍是安排：有将来时点的，不算做完
const WILL_DO = /(要|得|准备|打算|计划|还没|没)[^，。；]{0,6}(交|写|做|考|答|搞|发|改|背|复习)/;
/*
 * 生活里那些"说不出口但确实要做"的事：打电话、吃药、遛狗、倒垃圾。
 * 以前词表里只有"写交做开考"，于是「今晚八点我要给家里人打电话」被判成
 * 不是在交代日程——时间明明有，事情明明有，就是不认。
 * 这里一律要**动词形态**，不收裸名词（"微信""电话"单独出现不算），
 * 免得「今天微信上看到一篇文章」被记成日程。
 */
const LIFE = new RegExp('打(?:个|一通|一次)?\\s*电话|打电话|通话|回电话|拨(?:个)?\\s*电话|视频通话|语音通话'
  + '|发(?:条|个)?\\s*(?:消息|短信|微信|邮件)|回(?:条|个)?\\s*(?:消息|短信|微信|邮件)'
  + '|吃药|换药|上药|敷药|打针|输液|量(?:血压|体温|血糖)'
  + '|遛狗|喂(?:猫|狗|鱼|兔|鸡)|浇花|倒垃圾|晾(?:衣服|被子)|收(?:衣服|被子)'
  + '|陪(?:家人|爸妈|妈妈|爸爸|奶奶|爷爷|外婆|外公|姥姥|姥爷|孩子|老婆|老公|他|她)');
// 本身就能当一件事说的动作（不需要"要/得"引出）
/*
 * 「耍起」「出去浪」「走起」这些口语里的事，也得算一件要做的事。
 * 以前词表里只有书面动词，他说「这周末直接耍起」，系统认不出"耍"，
 * 反倒靠"直接"里的那个"接"蒙对了一次——标题也就跟着碎成了"这直接耍"。
 * 单字的"接"要挡掉"直接""接着"这种搭在别的词里的情形。
 */
const ACT = new RegExp(LIFE.source + '|开|写|交|做|改|复习|预习|背|练|跑|见|参加|出差|旅游|旅行|度假|探亲|返乡|回家|回老家|返校|面试|汇报|答辩|考|结项|结题|述职|考核|评审|验收|总结|复盘|上课|开会|组会|例会|班会|年会|晨会|周会|讨论会|分享会|宣讲会|见面会|碰头|面谈|约谈|聚餐|团建|排练|彩排|值班|培训|讲座|露营|徒步|爬山|滑雪|看展|演出|体检|有(?:个|一场|一次|场|次)会(?!机)|买|取|送|还|缴|报名|投|发|整理|收拾|洗|煮|(?<!直)接|赶|搬|修|装|约|订|报|查|打印|拍照|录|耍|玩(?!笑|手机)|逛|遛弯|溜达|浪|撸串|搓一顿|走起|整起|搞起|约起|充值|充(?:话费|饭卡|饭钱|卡|电|水|气|燃气|油)|(?:去|要|想|一起|一块儿?|打算|准备|该)吃(?!亏|惊|力|不消)|(?:去|要|想|一起|一块儿?|打算|准备)喝(?!醉)');
// 得靠"要/得/准备/打算/计划"引出才算动作（"要下雨"不算）
const ACT_AFTER_MODAL = /要(去|把|写|交|做|开|见|参加|考试|上课|买|取|送|还|改|准备|订|报|发|查|打印)|得(去|写|交|做|赶|准备)|准备(写|交|做|去|参加)|打算(写|交|做|去|参加)|计划(写|交|做|去|参加)/;
/*
 * 本身就是"一件事"的名词：不用"写/交/做"引出来也站得住。
 *
 * 「明天下午小测」「周三值日」「周五家长会」——时间有、事情有，
 * 只是不含词表里那些动词，以前整句被判成闲聊，回复还说"记上了"，
 * 记事簿和日历里却什么都没有。漏记比误记更伤人。
 *
 * 收词的口径：说得出是**哪一件具体的事**，而且不会在别的语境里当语气词。
 * 加了词还要让 lib/kind.js 认得，否则记得上却在日历上灰成一团"其他"。
 */
const EVENT = new RegExp([
  '考试|面试|答辩|汇报|培训|讲座|截止|deadline|门诊|复诊|比赛|体检|出差|旅行|课',
  // 测验与考试：带"考"字的本来能靠 ACT 认，剩下的（小测、听写）从这里认
  '小测|测验|周测|随堂测|单元测|抽测|听写|默写|统考|会考|艺考|体测|模拟考|摸底考',
  // 校园里的固定安排
  '值日|升旗|军训|运动会|家长会|晚自习|早读|开学|报到|毕设|开题',
  // 出门办事、家里要做的
  '理发|剪头|美甲|美容|洗车|保养|年检|换证|办证|过户|搬家|装修|退货|寄件|取件|签收|接种|疫苗|核酸',
  // 运动：这些词本身就是"去练一次"，不必再带动词
  '健身|锻炼|游泳|瑜伽|打(?:羽毛|篮|足|网|排|乒乓|台|保龄|棒)?球|球赛',
  // 看病：动词是"看"，可"看"字太泛（看情况、看消息），只认整词
  '看医生|看病|看牙|就诊|挂号|拆线',
  // 吃饭也是件事："晚上吃火锅"不带"去/要"，靠这组词认出是一顿饭
  '火锅|烧烤|撸串|串串香|下馆子|吃席|饭局'
].join('|'));
// 时间表达（能不能落成日程，得先有个时间）
// 注意"几天后""两周后""下个月"这几类：日子是确定的、点还不确定，
// 闸门照样放行，具体几点交给"补一句时间"那一步去问。
const TIME = /大?后天|明天|明日|明早|明晚|明儿|今天|今晚|今日|今早|下下(?:个)?(?:周|星期|礼拜)|下周|这周|本周|周末|工作日|上班日|节假日|假期|小长假|长假|双休日|双休|元旦|春节|过年|除夕|清明|劳动节|五一|端午|中秋|国庆|黄金周|十一(?![月个点分])|月底|月初|下下个?月|下个月|这个月|本月|年底|年末|明年|下个?季度|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|[一二两三四五六七八九十]{1,3}\s*月\s*[一二两三四五六七八九十]{1,3}\s*[日号]|\d{1,2}\s*号(?!\s*(?:楼|线|院|门|房|口|机|店|车))|[一二两三四五六七八九十]{1,3}\s*号(?!\s*(?:楼|线|院|门|房|口|机|店|车))|\d+\s*天(?:以)?后|[一二两三四五六七八九十]+\s*天(?:以)?后|\d+\s*(?:个)?\s*(?:周|星期|礼拜)(?:以)?后|[一二两三四五六七八九十]+\s*(?:个)?\s*(?:周|星期|礼拜)(?:以)?后|\d+\s*(?:个)?\s*月(?:以)?后|[一二两三四五六七八九十]+\s*(?:个)?\s*月(?:以)?后|\d+\s*(?:个)?\s*(?:周|星期|礼拜|月)\s*(?:左右|前后|上下)|[一二两三四五六七八九十]+\s*(?:个)?\s*(?:周|星期|礼拜|月)\s*(?:左右|前后|上下)|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|\d{1,2}\s*[:：]\s*\d{1,2}|\d{1,2}\s*点|[一二两三四五六七八九十]{1,3}\s*点|\d+\s*个?\s*(小时|分钟|钟头|秒)|半\s*个?\s*(小时|分钟)|\d+\s*天\s*(?:之)?内|[一二两三四五六七八九十]+\s*天\s*(?:之)?内|\d+\s*(?:个)?\s*(?:周|星期|礼拜|月)\s*(?:之)?内|[一二两三四五六七八九十]+\s*(?:个)?\s*(?:周|星期|礼拜|月)\s*(?:之)?内|待会儿?|一会儿|过会儿|晚点|稍后|马上|立刻|现在|凌晨|早上|早晨|清早|上午|中午|下午|傍晚|晚上|夜里|晚间/;
/*
 * TIME 里"哪一天"的那半截，单独拿出来一份。
 *
 * 多句合并时只该把**日期**带给下一句：「明天下午小测，晚上八点打电话」，
 * 第二句只说得出钟点，日子得从上一句接。以前拿 TIME 判"这句自己有没有时间"，
 * 可"晚上八点"当然有时间，于是日期丢了，第二件事被记到今天。
 * 口径：只说时段（下午、晚上）不算说过哪天，说了"明天/周三/25 号"才算。
 *
 * 这份是从上面 TIME 里摘出来的；改一个记得改另一个，test/audit.test.js 有对表。
 */
const DAY = /大?后天|明天|明日|明早|明晚|明儿|今天|今晚|今日|今早|下下(?:个)?(?:周|星期|礼拜)|下周|这周|本周|周末|工作日|上班日|节假日|假期|小长假|长假|双休日|双休|元旦|春节|过年|除夕|清明|劳动节|五一|端午|中秋|国庆|黄金周|十一(?![月个点分])|月底|月初|下下个?月|下个月|这个月|本月|年底|年末|明年|下个?季度|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|[一二两三四五六七八九十]{1,3}\s*月\s*[一二两三四五六七八九十]{1,3}\s*[日号]|\d{1,2}\s*号(?!\s*(?:楼|线|院|门|房|口|机|店|车))|[一二两三四五六七八九十]{1,3}\s*号(?!\s*(?:楼|线|院|门|房|口|机|店|车))|\d+\s*天(?:以)?后|[一二两三四五六七八九十]+\s*天(?:以)?后|\d+\s*(?:个)?\s*(?:周|星期|礼拜)(?:以)?后|[一二两三四五六七八九十]+\s*(?:个)?\s*(?:周|星期|礼拜)(?:以)?后|\d+\s*(?:个)?\s*月(?:以)?后|[一二两三四五六七八九十]+\s*(?:个)?\s*月(?:以)?后|\d+\s*(?:个)?\s*(?:周|星期|礼拜|月)\s*(?:左右|前后|上下)|[一二两三四五六七八九十]+\s*(?:个)?\s*(?:周|星期|礼拜|月)\s*(?:左右|前后|上下)|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|待会儿?|一会儿|过会儿|晚点|稍后|马上|立刻|现在/;

// 问句里出现这些，说明是在打听，不是在安排
const ASK = /[?？]\s*$|[吗呢]\s*[。.!！]?\s*$/;
/*
 * 钟点说得清清楚楚的说法（20:00 / 八点半 / 8点）。
 * 有了它，就说明他真的要在一个点上做什么，不是随口提一句。
 */
const CLOCK = /(?:[01]?\d|2[0-3])\s*[:：]\s*[0-5]\d|(?:[01]?\d|2[0-3])\s*点|[一二两三四五六七八九十]{1,3}\s*点半?/;
// "我要/得去/帮我/给他…"：他在交代要他去做的事，不是在讲自己此刻怎么样
const INTENT_MARK = /要|得|该|必须|准备|打算|计划|帮|给|去/;
// 否定的动作不是待办："明天不用交报告""今晚不打算写了"
// 「不仅/不但」是递进，不是否定，先排掉再判
const NEGATE = /不(想|用|必|要|打算|准备|去|再|能|考|上|开|交|写)|别(去|写|交|做|开|参加)|取消|算了|拉倒/;
const NEGATE_EXEMPT = /不仅|不但|不只|不光/;

/* ---------------- 判定 ---------------- */

/**
 * 按标点切小句。
 * 「今天好累，明天九点还要交报告」是两件事：一句在说状态，一句在交代日程。
 * 整句共用一个布尔值，必然一个盖掉另一个——所以判定要落到小句上。
 */
const CLAUSE_SEP = /[，,。；;！!？?\n\r]+/;
function splitClauses(text) {
  return String(text || '').split(CLAUSE_SEP).map(s => s.trim()).filter(Boolean);
}

/** 单句的信号（不递归、不聚合） */
function analyzeOne(t) {
  const s = String(t || '');
  return {
    text: s,
    demand: DEMAND.test(s) && !(/[你还]记得/.test(s) && !STRONG.test(s)) && !negDemand(s),
    asking: ASK.test(s),
    strong: STRONG.test(s),
    past: PAST_SPAN.test(s) || (PAST.test(s) && !FUTURE.test(s)),
    habit: HABIT.test(s),
    state: STATE.test(s),
    time: TIME.test(s),
    intent: ACT.test(s) || ACT_AFTER_MODAL.test(s),
    event: EVENT.test(s),
    done: DONE.test(s) && !WILL_DO.test(s),
    negated: !NEGATE_EXEMPT.test(s) && NEGATE.test(s)
  };
}

function analyze(text) {
  const t = String(text || '').trim();
  if (!t) return { text: '', ok: false };
  const whole = analyzeOne(t);
  const parts = splitClauses(t);
  // 整句字段保留"这句话里出现过这个信号"的含义（测试与前端都按这个读），
  // 但 decide() 不再拿它们互相否决。
  return Object.assign(whole, {
    text: t,
    clauses: parts.map(analyzeOne),
    split: parts.length > 1
  });
}

/**
 * 一个小句能不能单独成立为"一件要记的事"
 * @param {string} c 小句
 * @param {object} whole 整句信号（给"时间在另一句"的情况兜底）
 */
function clauseTask(c, whole) {
  const x = analyzeOne(c);
  if (x.asking) return false;
  if (x.habit && !BOUNDED.test(c)) return false;   // "每天八点跑步"不是一次性日程
  if (x.past) return false;                        // "昨晚三点才睡"
  if (x.done) return false;                        // "报告写完了"
  if (x.negated) return false;                     // "明天不用交报告"
  if (x.state && !(x.intent || x.event)) return false; // 纯状态："今天好累"
  if (x.time) return !!(x.intent || x.event);
  // 时间被逗号切到另一句了（"明天，我要交报告"）：只要整句有时间、不是在讲过去
  return !!(whole && whole.time) && !(whole && whole.past) && !!(x.intent || x.event);
}

/**
 * 这句话是在托付一件事，还是在跟我说说而已？
 * 判定顺序很重要：先排除"根本不是安排"的，再看有没有安排。
 *
 * 一句话里可能同时有情绪和日程。以前只要出现状态词就整句否决，
 * 于是「今天好累，明天还要交报告」里的报告永远记不上——
 * 现在改成逐句判：状态句只否掉它自己，动作句该记照记。
 */
function decide(a) {
  if (!a || !a.text) return false;
  // 明确说了"提醒我/记一下"，就是交给我了（哪怕顺带抱怨了两句）
  if (a.demand) return true;
  // 整句在打听："明天几点开会？""明天有空吗？"
  if (a.asking && !a.strong) return false;
  // 多句：任一小句成立就记（这就是"多任务不互相覆盖"）
  const parts = (a.clauses && a.clauses.length) ? a.clauses : splitClauses(a.text).map(analyzeOne);
  if (parts.length > 1) {
    for (const x of parts) {
      if (clauseTask(x.text, a)) return true;
    }
    return false;
  }
  // 单句：沿用原来的顺序，只把"状态"从整句否决收窄为"纯状态"
  if (a.past) return false;
  if (a.habit && !BOUNDED.test(a.text)) return false;
  if (a.state && !(a.intent || a.event)) return false;
  if (a.done) return false;
  if (a.negated) return false;
  // 没明说，就得同时满足：将来时间 + 要做的事
  return a.time && (a.intent || a.event);
}

function wantsReminder(text) {
  return decide(typeof text === 'string' ? analyze(text) : text);
}

/** 能不能真落成一条日程：除了是安排，还得说得出时间 */
function storable(text) {
  const a = analyze(text);
  return decide(a) && a.time;
}

/**
 * 钟点清清楚楚的一句话，就算动词不在词表里也收下。
 *
 * 「今晚八点我要给家里人打电话」——时间有、事情有，只是"打电话"不在 ACT 里，
 * 于是整句被当成闲聊，回复却说"记上了"，记事簿里空空。这种漏记比误记更伤人。
 * 放行的条件收得比较紧：**有钟点 + 有"要做"的意思**，而且情绪句、过去、
 * 问句、习惯句、否定句照样拦——"今晚八点才睡"不该变成日程。
 */
function clockTask(text) {
  const a = analyze(text);
  if (!a.text) return false;
  if (a.asking && !a.strong) return false;
  if (a.past) return false;
  if (a.habit && !BOUNDED.test(a.text)) return false;
  if (a.state) return false;
  if (a.done) return false;
  if (a.negated) return false;
  if (!a.time) return false;
  return CLOCK.test(a.text) && INTENT_MARK.test(a.text);
}

/* ---------------- 提前量 ---------------- */

// "提前多久提醒" 的单位换算（分钟）
const LEAD_UNIT = { '分钟': 1, '分': 1, '小时': 60, '钟头': 60, '天': 1440, '日': 1440, '周': 10080, '星期': 10080, '礼拜': 10080 };
const LEAD_MAX = 10080; // 最多提前一周，再多没意义
const CN_DIGIT = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

// 明确要求"到点再说"
const LEAD_EXACT = /准时|准点|到点(?:再|才)?(?:提醒|叫我|说)|不(?:用|要|必)提前|不用早|卡点|当时提醒/;
// 提前 N 分钟 / 小时 / 天 / 周
const LEAD_AHEAD = /提前\s*([0-9]+|[一二两三四五六七八九十半]{1,3})\s*个?\s*(半)?\s*(分钟|分|小时|钟头|天|日|周|星期|礼拜)/;
// N 分钟前提醒我 / 一小时以前叫我
const LEAD_BEFORE = /([0-9]+|[一二两三四五六七八九十半]{1,3})\s*个?\s*(半)?\s*(分钟|分|小时|钟头|天|日|周|星期|礼拜)\s*(?:之?前|以前)\s*(?:就)?(?:提醒|叫我|通知|喊我|说一声)/;
// 早半小时提醒我
const LEAD_EARLY = /早\s*([0-9]+|[一二两三四五六七八九十半]{1,3})\s*个?\s*(半)?\s*(分钟|分|小时|钟头)\s*(?:提醒|叫我|通知|喊我)/;

function numOf(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t === '半') return 0.5;
  if (t === '十') return 10;
  if (t.length === 2 && t[0] === '十') return 10 + (CN_DIGIT[t[1]] || 0);
  if (t.length === 2 && t[1] === '十') return (CN_DIGIT[t[0]] || 0) * 10;
  if (t.length === 3 && t[1] === '十') return (CN_DIGIT[t[0]] || 0) * 10 + (CN_DIGIT[t[2]] || 0);
  if (t.length === 1 && CN_DIGIT[t]) return CN_DIGIT[t];
  return null;
}

function clampLead(n) {
  const v = Number(n);
  if (!isFinite(v) || v < 0) return 0;
  return Math.min(LEAD_MAX, Math.round(v));
}

/**
 * 这句话里说了要提前多久提醒吗？
 * @returns {number|null} 分钟；没说返回 null（交给 AI 去问）
 */
function leadOf(text) {
  const t = String(text || '');
  if (!t) return null;
  if (LEAD_EXACT.test(t)) return 0;
  for (const re of [LEAD_AHEAD, LEAD_BEFORE, LEAD_EARLY]) {
    const m = t.match(re);
    if (!m) continue;
    let n = numOf(m[1]);
    if (n == null) continue;
    if (m[2] === '半') n += 0.5;
    const unit = LEAD_UNIT[m[3]] || 1;
    return clampLead(n * unit);
  }
  return null;
}

/**
 * 这条日程该在什么时候提醒
 * 提前量比"从现在到那件事"还长时，不能刚登记完就弹，最早登记完一分钟。
 * @returns {number|null} 毫秒时间戳
 */
function notifyAt(rem) {
  if (!rem || !rem.dueAt) return null;
  // 预测性日程（只知道整天/整段）不响：它只是日历上的一格占位
  if (rem.vague) return null;
  const due = new Date(rem.dueAt).getTime();
  if (isNaN(due)) return null;
  const lead = clampLead(rem.leadMinutes || 0);
  let t = due - lead * 60000;
  const born = rem.createdAt ? new Date(rem.createdAt).getTime() : NaN;
  if (!isNaN(born) && t < born + 60000) t = Math.min(born + 60000, due);
  return t;
}

/* ---------------- 跨天的一段 ---------------- */

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

/**
 * 这条日程是不是"跨天的一段"（不是某个时刻）。
 * 只看 dueAt/untilAt 落到哪两天：同一天的不算一段，哪怕 untilAt 是 23:59。
 */
function isSpan(rem) {
  if (!rem || !rem.dueAt || !rem.untilAt) return false;
  const a = new Date(rem.dueAt);
  const b = new Date(rem.untilAt);
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return false;
  return startOfDay(b).getTime() > startOfDay(a).getTime();
}

/** 一段事一共几天（含头含尾）；不是一段就返回 1 */
function spanDays(rem) {
  if (!isSpan(rem)) return 1;
  const a = startOfDay(rem.dueAt);
  const b = startOfDay(rem.untilAt);
  return Math.round((b - a) / 864e5) + 1;
}

/** 给人看的说法：0 → 准时，60 → 提前 1 小时 */
function leadText(min) {  const n = clampLead(min == null ? 0 : min);
  if (n === 0) return '准时';
  if (n % 1440 === 0) return '提前 ' + (n / 1440) + ' 天';
  if (n % 60 === 0) return '提前 ' + (n / 60) + ' 小时';
  return '提前 ' + n + ' 分钟';
}

/**
 * 给这次提醒挑几个能点的提前量
 * 离那件事越近，选项就越短——总不能让人选"提前一天"去提醒两小时后的事。
 */
function leadOptions(dueAt, now) {
  const due = dueAt ? new Date(dueAt).getTime() : NaN;
  const left = isNaN(due) ? 0 : due - (now ? new Date(now).getTime() : Date.now());
  const mins = Math.max(0, Math.floor(left / 60000));
  const picks = mins > 36 * 60 ? [1440, 180, 60, 0]
    : mins > 3 * 60 ? [120, 60, 30, 0]
      : mins > 60 ? [30, 15, 5, 0]
        : [10, 5, 0];
  const out = [];
  for (const p of picks) {
    if (p > 0 && p >= mins) continue;
    if (!out.includes(p)) out.push(p);
  }
  if (!out.includes(0)) out.push(0);
  return out;
}

/* ---------------- 判重 ---------------- */

/** 去掉标点与空白，只留能比对的字 */
function norm(s) {
  return String(s || '').toLowerCase()
    .replace(/[\s，,。.！!？?、：:；;'"“”‘’（）()【】\[\]（）—\-…·~·/\\|]/g, '');
}

function bigrams(s) {
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function jaccard(a, b) {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const x of A) if (B.has(x)) hit++;
  return hit / (A.size + B.size - hit);
}

/** 两件事是不是同一件（0~1）。包含关系给个够用的分，别让"写报告"合掉"写调研报告" */
function similarity(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) {
    const short = Math.min(x.length, y.length);
    const long = Math.max(x.length, y.length);
    return short / long >= 0.5 ? 0.82 : 0.55;
  }
  return jaccard(x, y);
}

function sameDay(a, b) {
  const x = new Date(a), y = new Date(b);
  return x.getFullYear() === y.getFullYear()
    && x.getMonth() === y.getMonth()
    && x.getDate() === y.getDate();
}

/**
 * 在已有日程里找同一条
 *  — update：同一件事、时间挪了（改期）或说法更完整了 → 就地改，不新增
 *  — skip  ：同一件事、时间也一样 → 完全重复，什么都不用做
 * 不同天的同名事项不动它（"每周一开会"本来就该有两条）
 */
function findDup(cand, list, now) {
  const dueA = cand.dueAt ? new Date(cand.dueAt).getTime() : null;
  for (const r of (list || [])) {
    if (!r || r.done) continue;
    /*
     * 预测性日程（vague）不参与普通判重：
     * 同一件事之前先占了"周三全天"，现在他给了"周三 15:00"，
     * 这是"定下来了"，不是"改期"——要新记一条带提醒的，再把占位那条抹掉。
     * 反过来也一样：不能拿一条整天占位去盖掉已经定好时间的。
     */
    if (!!cand.vague !== !!r.vague) continue;
    if (similarity(cand.title, r.title) < 0.62) continue;
    const dueB = r.dueAt ? new Date(r.dueAt).getTime() : null;
    /*
     * 一段事按"遮住了哪几天"比：同样从周三开始，"写三天"和"写五天"是同一条的两种说法，
     * 不是两件事。起点一样、终点不一样 → 就地改，不新增第二条。
     */
    const spanA = isSpan(cand);
    const spanB = isSpan(r);
    const endA = spanA && cand.untilAt ? new Date(cand.untilAt).getTime() : null;
    const endB = spanB && r.untilAt ? new Date(r.untilAt).getTime() : null;
    if (spanA && spanB && dueA && dueB && endA && endB
      && dueA <= endB && dueB <= endA) {
      const sameStart = Math.abs(dueA - dueB) <= 60000;
      const sameEnd = Math.abs(endA - endB) <= 60000;
      return { item: r, kind: (sameStart && sameEnd) ? 'skip' : 'update' };
    }
    if (dueA && dueB) {
      if (Math.abs(dueA - dueB) <= 60 * 60000) {
        // 同一刻，但一条是一段、一条只有一个点：说清楚的是新的那条
        if (spanA !== spanB) return { item: r, kind: 'update' };
        return { item: r, kind: Math.abs(dueA - dueB) <= 60000 ? 'skip' : 'update' };
      }
      if (sameDay(dueA, dueB)) return { item: r, kind: 'update' };
      continue;
    }
    // 有一边没写时间：同一天/都没时间，也算同一条
    if (!dueA && !dueB) return { item: r, kind: 'skip' };
    const other = dueA || dueB;
    if (other && sameDay(other, now || Date.now())) return { item: r, kind: 'update' };
  }
  return null;
}

/**
 * 日程判定的上下文
 *
 * 上一条我要是刚问过"几点"或"要做什么"，他回一句"明天九点"或"交报告"完全正常，
 * 但单看这半句既没有动作也没有事项，会被闸门当成闲聊。这时把上一轮那句接上再判。
 * 只接一轮：接多了会把几天前的话也拖进来。
 */
/*
 * "把这一项也计入日程中""这条也记一下""刚才那个加进去"——
 * 他指的是**上一轮那句话里的事**，自己一个时间都没给。
 * 只在上一句追问"几点/哪天"时才借上文，于是一律被判"没时间"，说完就没了。
 */
const POINT_BACK = new RegExp('这一项|这一条|这一个|这条|那一条|那一项|那项|这项|上述'
  + '|上面(?:那条|那项|说的|那个)|刚才(?:说|提|那个|那件事)'
  + '|也\\s*(?:计入|记|加|算|放进|补)|加进|补进|算上|一起记|一并');

function contextFor(text, messages) {
  const t = String(text || '');
  const msgs = messages || [];
  const lastAsst = [...msgs].reverse().find(m => m && (m.role === 'sherlot' || m.role === 'assistant'));
  if (!lastAsst) return t;
  const said = String(lastAsst.content || '');
  const asked = /几点|什么时候|说个具体的?点?|要做什么|哪一天|改到/.test(said);
  // 上一句没追问、但这句在指代上一件事：也得把上文带上，否则"没时间"就丢了
  if (!asked && !POINT_BACK.test(t)) return t;
  const users = msgs.filter(m => m && m.role === 'user');
  // 当前这句已经在 messages 里了，要接的是再往前一条
  const prev = users[users.length - 2];
  if (!prev) return t;
  const before = String(prev.content || '').slice(0, 120);
  if (!before || before === t) return t;
  return before + '｜' + t;
}

/**
 * 落库前的总闸
 * @returns {{ok:boolean, reason?:string, dup?:'update'|'skip', item?:object}}
 */
function judge(text, cand, list, now) {
  const t = now ? new Date(now) : new Date();
  if (!cand || !String(cand.title || '').trim()) return { ok: false, reason: 'empty' };
  /*
   * 两道闸：先问"这是不是在交代一件事"，再问"说得出时间吗"。
   * 词表认不出的日常事（"给家里人打电话"）由 clockTask 兜一层：
   * 钟点明明白白，就当他真要做，别让回复说"记上了"而记事簿空着。
   */
  const plain = wantsReminder(text);
  if (!plain && !clockTask(text)) return { ok: false, reason: 'not-agenda' };
  if (plain && !storable(text)) return { ok: false, reason: 'no-time' };

  const due = cand.dueAt ? new Date(cand.dueAt) : null;
  if (!due || isNaN(due.getTime())) return { ok: false, reason: 'no-due' };
  /*
   * 一段事要按"结束那天"判过期：从周一开始的出差，周三说还来得及；
   * 只按开始那一刻算，刚说完就被判成"过去的事"，日历上明明还占着后几天。
   */
  const span = isSpan(cand);
  const tail = span ? new Date(cand.untilAt) : due;
  if (cand.vague) {
    // 占位的那一条从 due 管到 untilAt：只要这一段还没过完，就不算过期
    const until = cand.untilAt ? new Date(cand.untilAt) : due;
    if (isNaN(until.getTime())) return { ok: false, reason: 'no-due' };
    if (until.getTime() < t.getTime() - 5 * 60000) return { ok: false, reason: 'past-due' };
    if (until.getTime() > t.getTime() + 500 * 864e5) return { ok: false, reason: 'far-due' };
  } else {
    if (tail.getTime() < t.getTime() - 5 * 60000) return { ok: false, reason: 'past-due' };
    if (due.getTime() > t.getTime() + 400 * 864e5) return { ok: false, reason: 'far-due' };
  }
  // 标题本身是过去式（"已经交了论文"），不是待办
  if (/^(已经|刚刚|昨天|上次|那天)/.test(String(cand.title)) || /了$/.test(String(cand.title).trim())) {
    return { ok: false, reason: 'past-title' };
  }

  const dup = findDup(cand, list, t);
  if (dup) return { ok: true, dup: dup.kind, item: dup.item };
  return { ok: true, dup: null };
}

module.exports = {
  analyze, analyzeOne, splitClauses, wantsReminder, storable, clockTask, contextFor,
  norm, similarity, findDup, judge, isSpan, spanDays,
  POINT_BACK, CLOCK,
  leadOf, notifyAt, leadText, leadOptions, clampLead, numOf,
  DEMAND, PAST, FUTURE, HABIT, STATE, ACT, ACT_AFTER_MODAL, EVENT, TIME, DAY, NEGATE, NEGATE_EXEMPT,
  FILLER, FILLER_HEAD, fillerOnly,
  LEAD_MAX, LEAD_EXACT, LEAD_AHEAD, LEAD_BEFORE, LEAD_EARLY
};
