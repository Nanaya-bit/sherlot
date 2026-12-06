'use strict';
/**
 * 这一句到底是不是"答案"，以及它像哪一种答案。
 *
 * 追问最容易出的两种错，都不是"听不懂"，而是"太想记下来"：
 *   ① 他回一句"纳尼""滚""何意味"——明明是反问、口头语、骂人话，
 *      却被当成"最卡的是哪一步""试过什么办法""主力用哪门语言"的答案写进档案；
 *   ② 三问里他答了"数学""产品岗""外滩"这种没有题面实词的话，
 *      按位置硬塞：第一句给第一题、第二句给第二题，句序一换就全错。
 *
 * 所以这里只做两件事：
 *   nonAnswer(text)  —— 这句根本不是答案（反问、应声、口头语、问助手、纯骂人）
 *   shapes(text)     —— 这句像哪一类答案（时间/地点/人物/原因/进度/办法/目标/准备/细节/泛指）
 *
 * 判"像哪一类"时宁可少给类型，也不硬凑：一个纯时间的半句（"十二点"）
 * 只标 time，不标 thing——不然它会被当成"目的地""进度"塞进别的格。
 */

const agenda = require('./agenda');

/* ─────────────── 不是答案 ─────────────── */

// 在问"这句话是什么意思"，不是在答上一個问题
const META_Q = /^(?:何意味|什么意思|啥意思|什么意思啊|你说呢|你说什么|再说一遍|没听清|听不清|听不懂|不懂|真的假的|是吗|是么|然后呢|为什么呢|怎么回事|什么鬼|what|why|how|啥)\s*[?？。！!~～]*$/i;

// 口头语、应声、骂人话：短、没有信息量
const INTERJECT = /^(?:嗯+|哦+|啊+|欸+|诶+|咦+|唉+|哈+|呵+|嘿+|哇+|天哪|我的天|卧槽|我靠|靠|牛|绝了|离谱|笑死|无语|服了|666|可以可以|行吧|好吧|算了|滚|滚蛋|走开|去你的|别烦我|烦不烦|你有病|神经病|闭嘴|纳尼|什么东东|啥玩意)\s*[。！!？?~～…]*$/;

// 直接冲着助手来的一句（不是交代自己的事）
const ABOUT_ME = /^(?:你|您)(?:是|叫|在|会|能|为什么|怎么|是不是|觉得|认为|确定|真的|到底|有|懂|知道|说|刚才)/;

// 只说"不知道"，没有可记的内容
const UNKNOWN_ONLY = /^(?:我)?(?:也)?(?:不知道|不清楚|不确定|说不好|不好说|忘了|记不清|没想过|没考虑过|随便|都行|看你|你定)\s*[。！!~～…]*$/;

/** 去掉括号里的旁白再判问句："就这么点吗（失望" */
function bareOf(s) {
  return String(s || '').replace(/[（(][^）)]*[）)]?/g, '').trim();
}

/**
 * 这句是不是"不是答案"的话。
 * @returns {{hit:boolean, why:string}}
 */
function nonAnswer(text) {
  const raw = String(text || '').trim();
  const s = raw.replace(/^[，,。！!？?、\s]+|[，,。！!？?、\s]+$/g, '');
  if (!s) return { hit: true, why: '空句' };
  if (META_Q.test(s)) return { hit: true, why: '在问这句话的意思' };
  if (INTERJECT.test(s)) return { hit: true, why: '口头语或骂人话' };
  if (UNKNOWN_ONLY.test(s)) return { hit: true, why: '只说不知道，没有内容' };
  if (ABOUT_ME.test(s) && s.length <= 26) return { hit: true, why: '在问助手本人' };

  const bare = bareOf(s);
  // 带着问号、而且不长：这是反问，不是交代
  if (/[?？]\s*$/.test(s) && s.length <= 30) return { hit: true, why: '是一句反问' };
  // "就这么点吗" "你确定吗"：句尾是"吗/么"，但没有给出内容
  if (/(?:吗|么)\s*$/.test(bare) && s.length <= 26) return { hit: true, why: '是一句反问' };
  // 以疑问词开头、又很短："什么球""哪一步""为什么"——这是他在问，不是答
  if (/^(?:什么|啥|哪|谁|为什么|为啥|怎么|如何)/.test(bare) && s.length <= 16) {
    return { hit: true, why: '只问不答' };
  }
  return { hit: false, why: '' };
}

/* ─────────────── 像哪一种答案 ─────────────── */

const CITY_RE = /(?:上海|北京|广州|深圳|杭州|成都|南京|武汉|西安|重庆|苏州|天津|长沙|合肥|青岛|厦门|郑州|济南|大连|福州|昆明|宁波|无锡|石家庄|太原|南昌|贵阳|南宁|哈尔滨|长春|沈阳|兰州|海口|珠海|东莞|佛山)/;

/* 地点：城市、在/去/住，或者一个带地名后缀的短词（外滩、淮海路、静安寺） */
const PLACE_RE = /(?:在|住|来自|老家|家乡|坐标|去|到|位于|附近|这边|那边|家里|宿舍|公司|学校|食堂|图书馆|校外|市中心|商场|公园|咖啡馆|餐厅|店里)/;
const PLACE_SUFFIX = /(?:路|街|区|园|山|湖|寺|馆|院|场|站|口|桥|岛|滩|镇|村|巷|弄|大厦|广场|公园|商场|中心|门口|楼上|楼下)$/;

/* 人物：称呼、关系、和谁一起 */
const PERSON_RE = /(?:室友|舍友|导师|老师|同事|老板|领导|对象|男朋友|女朋友|爸妈|父母|老妈|老爸|我妈|我爸|奶奶|爷爷|外婆|外公|朋友|同学|家人|室友|一个人|自己|大家)/;
const WITH_RE = /^(?:和|跟|同|与)/;

/* 原因 / 起点 */
const CAUSE_RE = /(?:因为|由于|起因|源于|是因为|一开始|起初|最早|从.{0,10}开始|上个月|上周|前两天|前几天|最近|这阵子|当时)/;

/* 进度 / 阶段 */
const STAGE_RE = /(?:已经|正在|还没|到了|做到|写到|画到|做到|完成|初稿|草稿|二稿|三稿|收尾|开头|起步|一半|推进|最后|尾声|第[一二三四五六七八九十\d]+(?:章|步|版|轮|阶段|稿)|看到|读到)/;

/* 准备 / 要带的东西 */
const PREP_RE = /(?:准备|要带|带|买|订|预约|材料|资料|行李|礼物|装备|申请|报名|填表)/;

/* 办法 / 动作：他做过什么、打算怎么做 */
const METHOD_RE = /(?:试过|办法|方法|先|然后|接着|通过|找人|问过|查过|调整|改成|列了|写了|做了|拆|定个|预约|谈过|聊过|说了|说过|讲过|劝过|提过|发了|打过电话|发消息|运动|散步|听歌|睡觉|早起|跑步|看书|问了|找了|试了|在写|写代码|写程序|调试|刷手机|看手机|看剧|玩游戏)/;

/* 目标 / 想要的结果 */
const GOAL_RE = /(?:想|打算|希望|目标|争取|计划|要考|考到|考多少|攒到|减到|存到|拿到|进|上岸|拿下|达到)/;

/* 带单位的数字：五百分、五千块、三公里 */
const NUMBER_RE = /(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百千万几半]+)\s*(?:分|元|块|名|个|斤|公斤|公里|千米|米|圈|次|天|周|个月|年|小时|分钟)/;

/* 感受 / 卡点 / 在意的那一点 */
const DETAIL_RE = /(?:最|觉得|感觉|在意|担心|卡|难|烦|累|怕|压力|没底|不会|不懂|不舒服|开心|喜欢|讨厌|纠结|犹豫|舍不得|放不下)/;

/* 时间：钟点、日子、时段 */
const TIME_RE = new RegExp([
  agenda.CLOCK ? agenda.CLOCK.source : '(?:\\d{1,2}\\s*[点:：])',
  '今天|明天|后天|大后天|昨天|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天]',
  '\\d{1,2}\\s*月|\\d{1,2}\\s*[日号]',
  '凌晨|清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|深夜|睡前|下班后|放学后|午休',
  '半小时|一小时|分钟|小时|钟头|天后|周后|个月后'
].join('|'));

/* 频率：一周两三次、每天、偶尔——只配"多久一次"那一类问句 */
const FREQ_RE = /(?:每|一)\s*(?:天|日|周|星期|礼拜|月)\s*(?:[1-9一二两三四五六七八九十]+\s*次?)?|(?<!今|明|昨|后)天天|每天|隔天|两三天一次|一周[1-9一二三四五]次|偶尔|很少|经常|基本每天|不固定|看情况/;

/**
 * 这段话像哪几类答案。
 * @returns {string[]} 可能含 time/place/person/cause/stage/prep/method/goal/detail/thing
 */
function shapes(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  const out = [];
  if (TIME_RE.test(s)) out.push('time');
  if (CITY_RE.test(s) || PLACE_RE.test(s) || (s.length <= 8 && PLACE_SUFFIX.test(s))) out.push('place');
  if (PERSON_RE.test(s) || WITH_RE.test(s)) out.push('person');
  if (CAUSE_RE.test(s)) out.push('cause');
  if (STAGE_RE.test(s)) out.push('stage');
  if (PREP_RE.test(s)) out.push('prep');
  if (METHOD_RE.test(s)) out.push('method');
  if (GOAL_RE.test(s)) out.push('goal');
  if (NUMBER_RE.test(s)) out.push('number');
  if (FREQ_RE.test(s)) out.push('freq');
  if (DETAIL_RE.test(s)) out.push('detail');
  /*
   * 一个纯粹的时间半句（"十二点""晚上"）不标 thing：
   * 标了就会同时是"目的地""进度""准备"的候选，按位置一塞又是假账。
   * 纯数字半句同理：它只配"多少/目标"那一类问句。
   */
  if (!out.length) out.push('thing');
  if (out.length === 1 && out[0] === 'number') out.push('thing');
  return out;
}

/**
 * 这一问在等哪一类答案。
 * 顺序讲究：先认时间、人物、地点这类硬形状，再认"做什么/什么"这种泛问。
 */
function expectOf(q) {
  const a = String((q && q.ask) || '') + ' ' + String((q && q.label) || '');
  // 先认"原因/起点"：从什么时候开始，问的是起因，不是钟点
  if (/为什么|为啥|起因|原因|从什么时候开始|怎么开始/.test(a)) return ['cause', 'time', 'detail', 'thing'];
  if (/几点|什么时候|啥时候|时间|日期|哪天|多久|哪一天/.test(a)) return ['time'];
  if (/和谁|谁一起|同行|跟谁|谁去/.test(a)) return ['person'];
  if (/哪一步|到哪一步|到哪儿了|进度|推进|到哪|阶段/.test(a)) return ['stage', 'detail', 'thing'];
  if (/哪一版|哪版|看过哪/.test(a)) return ['stage', 'detail', 'thing'];
  if (/准备|带什么|要带|材料|行李/.test(a)) return ['prep', 'method', 'thing'];
  if (/办法|怎么|如何|试过/.test(a)) return ['method', 'prep', 'thing'];
  if (/目标|拿下|考多少|多少分|攒到|减到|预算多少|多远|跑多远/.test(a)) return ['goal', 'number'];
  if (/哪一块|哪一点|哪段|哪一款|哪个|最.*的|在意|担心|卡在/.test(a)) return ['detail', 'stage', 'cause', 'thing'];
  if (/去哪|哪里|哪儿|地点|地方/.test(a)) return ['place', 'thing'];
  if (/做什么|是什么|什么球|什么乐器|什么游戏|什么岗|什么方向|学的是|哪一?行/.test(a)) return ['thing', 'method', 'person', 'place'];
  return ['thing', 'person', 'place', 'cause', 'stage', 'method', 'goal', 'prep', 'detail'];
}

/**
 * 内容和这一问配不配。
 * @returns {{compatible:boolean, score:number, why:string}}
 */
function fit(q, text) {
  const na = nonAnswer(text);
  if (na.hit) return { compatible: false, score: -99, why: na.why };
  const exp = expectOf(q);
  const sh = shapes(text);
  const hit = exp.filter(x => sh.includes(x));
  /*
   * 纯时间句只配"问时间"的题：问"在哪儿"答"十二点"是听岔了，
   * 不是答案——以前这种也会被兜底塞进去。
   */
  if (!/几点|什么时候|啥时候|时间|日期|哪天|多久/.test(String(q.ask || '') + String(q.label || ''))
    && sh.length === 1 && sh[0] === 'time') {
    return { compatible: false, score: -8, why: '纯时间句' };
  }
  if (!hit.length) return { compatible: false, score: -2, why: '形状对不上' };
  /*
   * 问"几点/什么时候"时，只有"钟点、日子、纯时段"算答案。
   * "睡前在写代码"里有"睡前"，但它答的是"睡前做什么"，不是"几点躺下"——
   * 以前会因为它沾了个时间词就被扣到入睡时间上。
   */
  const timeQ = /几点|什么时候|啥时候|时间|日期|哪天|多久|哪一天/.test(String(q.ask || '') + String(q.label || ''))
    && !/为什么|起因|原因/.test(String(q.ask || ''));
  if (timeQ) {
    const clock = agenda.CLOCK.test(text);
    const date = /今天|明天|后天|大后天|昨天|周[一二三四五六日天]|星期|礼拜|\d{1,2}\s*[月号日]/.test(text);
    const daypartOnly = sh.length === 1 && sh[0] === 'time';
    if (!clock && !date && !daypartOnly
      && (sh.includes('method') || sh.includes('prep') || sh.includes('stage') || sh.includes('freq'))) {
      return { compatible: false, score: -6, why: '说的是做什么，不是几点' };
    }
  }
  let score = 5;
  if (hit.includes('time')) score += 1;
  if (hit.includes('cause') || hit.includes('stage') || hit.includes('method')) score += 1;
  return { compatible: true, score, why: '像' + hit.join('/') };
}

module.exports = {
  nonAnswer, shapes, expectOf, fit, bareOf,
  // 测试用
  META_Q, INTERJECT, UNKNOWN_ONLY, PLACE_SUFFIX, CITY_RE
};
