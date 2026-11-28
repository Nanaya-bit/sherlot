'use strict';
/**
 * Sherlot · 话题归一
 *
 * 问题：同一件事，两次说法不一样，档案里就长出两条。
 *   「在攒睡眠债」/「长期睡眠不足」/「睡不够」
 *   「研究生在读」/「上海本地学生或职场人」
 * 每条都 hits=1、置信度不涨，翻档案像翻一堆同义句。
 *
 * 这个模块只做两件事：
 *   1) of(clue)   —— 把一条线索归到一个话题（key）+ 它有哪几个谓词（preds）；
 *   2) sameAs / coveredBy —— 判断"这是不是同一件事"、"这件是不是已经被确认过"。
 *
 * 归一是"保守"的：只认表里写明的同义说法，以及标题的详略包含关系。
 * 认不出来就走 title: 兜底，宁可多一条，也不把两件事揉成一条。
 *
 * 谓词（preds）是给"已确认的事实"用的：
 *   研究生在读 → edu:postgrad + role:student（读研蕴含学生）
 *   上海本地学生或职场人 → city:上海 + role:student + role:worker
 * 有了谓词，才知道"这条推断是不是早就在档案里答过了"。
 */

const CITIES = ['上海', '北京', '深圳', '广州', '杭州', '南京', '成都', '武汉',
  '西安', '苏州', '天津', '重庆', '长沙', '合肥'];
const CITY_RE = new RegExp('(' + CITIES.join('|') + ')');

const slug = s => String(s || '').toLowerCase().replace(/[\s\p{P}]/gu, '').slice(0, 30);
const blobOf = c => String((c && c.title) || '') + ' ' + String((c && c.detail) || '');

/**
 * 同义结论表。
 *
 * 一条标题可能同时符合几条（"研究生在读"既是学历也是学生），
 * 所以表是有序的：学历在前、"学生"这种泛身份在后，先命中先算。
 * dims 收窄范围，避免"咖啡"（口味）被当成"熬夜喝咖啡"（作息）。
 */
const TOPICS = [
  /* ── 睡眠：四种问题分开记，别把"入睡难"和"睡不够"揉成一条 ── */
  { key: 'sleep:onset', dims: ['health', 'routine'], re: /入睡困难|难入睡|不易入睡|入睡慢|躺下.{0,8}睡不着/ },
  { key: 'sleep:debt', dims: ['health', 'routine'], re: /睡眠债|睡眠不足|睡不够|缺觉|睡不饱|长期睡不够|睡太少/ },
  { key: 'sleep:night', dims: ['routine'], re: /夜型|晚睡|熬夜|两点才睡|作息偏晚|昼夜颠倒|晚睡晚起/ },
  { key: 'sleep:early', dims: ['routine'], re: /晨型|早起|早睡早起/ },
  { key: 'sleep:wake', dims: ['health', 'routine'], re: /半夜.{0,4}醒|早醒|易醒|睡眠浅|多梦/ },

  /* ── 学历与身份：先认学历，再认"学生"这个泛称 ── */
  { key: 'edu:postgrad', dims: ['identity'], re: /研究生|读研|硕士|博士/ },
  { key: 'edu:undergrad', dims: ['identity'], re: /本科生|本科在读|大学本科|大[一二三四]/ },
  { key: 'edu:high', dims: ['identity'], re: /高中生|高中在读|中学生/ },
  { key: 'role:student', dims: ['identity'], re: /学生|在读|在校|高校/ },
  { key: 'role:worker', dims: ['identity'], re: /职场人|上班族|打工人|在职/ },

  /* ── 口味 ── */
  { key: 'taste:sweet', dims: ['interest'], re: /嗜甜|爱吃甜|喜欢甜|甜食|甜品|甜的/ },
  { key: 'taste:spicy', dims: ['interest'], re: /重口味|爱吃辣|无辣不欢|嗜辣/ },
  { key: 'taste:light', dims: ['interest'], re: /口味清淡|偏清淡|少油少盐/ },
  { key: 'taste:caffeine', dims: ['interest'], re: /咖啡|咖啡因/ },

  /* ── 身体与作息 ── */
  { key: 'body:tired', dims: ['health'], re: /长期疲劳|慢性疲劳|总是很累|整天没劲|体力透支/ },
  { key: 'routine:commute', dims: ['routine'], re: /通勤|上下班路|路上要.小时/ },
  { key: 'routine:exercise', dims: ['routine'], re: /健身|跑步|游泳|规律运动/ },

  /* ── 关系 ── */
  { key: 'social:roommate', dims: ['social'], re: /室友|合住|同住/ },
  { key: 'social:family', dims: ['social'], re: /爸妈|父母|家里催|家人/ },
  { key: 'social:partner', dims: ['social'], re: /伴侣|对象|男朋友|女朋友/ },

  /* ── 钱与去向 ── */
  { key: 'money:tight', dims: ['finance'], re: /预算紧张|手头紧|生活费不够|月光|没钱/ },
  { key: 'plan:jobhunt', dims: ['identity', 'routine'], re: /秋招|春招|找工作|投简历|面试/ },
  { key: 'plan:exam', dims: ['identity', 'routine'], re: /考研|考公|备考|四六级|雅思|托福/ }
];

/** 城市：标题里真的出现城市名（不认"上海路"这种路名） */
function cityOf(text) {
  const m = CITY_RE.exec(String(text || ''));
  if (!m) return '';
  const after = String(text).slice(m.index + m[1].length);
  if (/^(路|街|道|桥|站|小区|大学|中学|医院|分公司)/.test(after)) return '';
  return m[1];
}

/**
 * 一条线索的谓词：它到底断定了什么。
 * 只抽能互相蕴含的那几种（学历 / 身份 / 城市 / 口味），不做通用分词。
 */
function predsOf(c) {
  const t = blobOf(c);
  const out = new Set();
  if (/研究生|读研|硕士|博士/.test(t)) { out.add('edu:postgrad'); out.add('role:student'); }
  else if (/本科生|本科在读|大学本科|大[一二三四]/.test(t)) { out.add('edu:undergrad'); out.add('role:student'); }
  else if (/高中生|高中在读|中学生/.test(t)) { out.add('edu:high'); out.add('role:student'); }
  if (/学生|在读|在校|高校/.test(t)) out.add('role:student');
  if (/职场人|上班族|打工人|在职/.test(t)) out.add('role:worker');
  const city = cityOf(t);
  if (city) out.add('city:' + city);
  if (/嗜甜|爱吃甜|喜欢甜|甜食|甜品|甜的/.test(t)) out.add('taste:sweet');
  if (/重口味|爱吃辣|无辣不欢|嗜辣/.test(t)) out.add('taste:spicy');
  return out;
}

/** 核心谓词：判断"这条推断有没有被答过"时只看身份类，地点只做辅助 */
function corePreds(preds) {
  return Array.from(preds || []).filter(p => /^(role|edu|plan):/.test(p));
}

/**
 * 归到哪个话题
 * @returns {{key:string, slug:string, preds:Set<string>}}
 */
function of(c) {
  const title = String((c && c.title) || '');
  const blob = blobOf(c);
  const preds = predsOf(c);
  const sl = slug(title);

  // 显式的槽位（改口模块写的）：同一话题的同一取值才算同一条
  if (c && c.slot) return { key: 'slot:' + c.slot + ':' + slug(c.value || ''), slug: sl, preds };

  for (const t of TOPICS) {
    if (!t.dims.includes(c && c.dim)) continue;
    if (!t.re.test(blob)) continue;
    return { key: t.key, slug: sl, preds };
  }

  // 「在上海活动」「上海本地学生…」这类：地点本身就是一个话题
  const city = cityOf(blob);
  if (city && (c && c.dim === 'location')) return { key: 'geo:' + city, slug: sl, preds };

  return { key: 'title:' + sl, slug: sl, preds };
}

/** 两个标题是不是"同一件事的详略两种说法"（长期睡眠不足 / 睡眠不足） */
function titleEcho(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  if (short.length < 3) return false;
  return long.includes(short);
}

/**
 * 是不是同一条（可以合并）
 * 三种情况：话题相同 / 标题互为详略 / 更硬的说法把很弱的旧条目吞掉
 */
function sameAs(existing, incoming) {
  if (!existing || !incoming) return false;
  if (existing.dim !== incoming.dim) return false;
  const a = of(existing);
  const b = of(incoming);
  if (a.key && b.key && a.key === b.key) return true;
  if (titleEcho(a.slug, b.slug)) return true;

  /*
   * 旧的那条很弱（"上海本地学生或职场人" 44%），新来的更硬（"研究生在读" 82%）：
   * 只留一条，用新的说法。半条核心谓词对得上就够——它们是同一个身份的两种说法。
   */
  const oldConf = Number(existing.confidence) || 0;
  const newConf = Number(incoming.confidence) || 0;
  if (oldConf < 0.7 && newConf > oldConf) {
    const core = corePreds(a.preds);
    if (core.length) {
      const hit = core.filter(p => b.preds.has(p)).length;
      if (hit / core.length >= 0.5) return true;
    }
  }
  return false;
}

/**
 * 已确认的这条，是不是已经把 incoming 答过了
 * （"研究生在读"之后，就不用再记"上海本地学生或职场人"）
 */
function coveredBy(known, incoming) {
  if (!known || !incoming) return false;
  const k = of(known);
  const i = of(incoming);
  if (k.key && i.key && k.key === i.key) return true;
  const core = corePreds(i.preds);
  if (!core.length) return false;
  const hit = core.filter(p => k.preds.has(p)).length;
  if (!hit) return false;
  if ((Number(incoming.confidence) || 0) <= 0.6) {
    /*
     * 弱推断：只有"更硬的学历"能盖它（研究生在读 盖 上海本地学生）。
     * 单纯的"职场人"不能把"本地学生"吞掉——那是两件互斥的身份，该走改口，不是合并。
     */
    const hard = corePreds(k.preds).some(p => p.startsWith('edu:'));
    return hard || hit === core.length;
  }
  return hit === core.length;
}

/**
 * 这条线索算不算"已经确认"
 * fact 是直说；反复推到 88% 以上、且不止一次，也当确认——再推就是重复劳动。
 */
function confirmed(c) {
  if (!c || c.supersededAt) return false;
  if (c.kind === 'fact') return true;
  return Number(c.confidence) >= 0.88 && (Number(c.hits) || 1) >= 2;
}

module.exports = { of, sameAs, coveredBy, predsOf, corePreds, confirmed, titleEcho, cityOf, slug, CITIES, TOPICS };
