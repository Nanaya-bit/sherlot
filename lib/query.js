'use strict';
/**
 * 搜索词的拆法与补全。
 *
 * 以前的联网搜索有一个根子上的毛病：把用户整句话（去掉"请问/帮我查"）直接丢给
 * 搜索引擎。人问"上海有哪些平价的甜品店"，发出去的是"上海有哪些平价的甜品店"，
 * 引擎只好按整句去配；再碰上一句"这个多少钱"，连"这个"是什么都不知道。
 *
 * 这里做三件事：
 *   ① 拆：把整句拆成实词（地点、品牌、型号、书名、具体名词），去掉疑问尾巴和客套；
 *   ② 补：遇到"这个/那家/还有呢"这种指代和省略，从最近几轮对话里找回主语；
 *        问"附近/哪家/好吃"这种本地事，把档案里的城市带上；
 *   ③ 排：先给每个关键词单独搜一次，再给组合词搜一次——单关键词保召回，
 *        组合词保准确，最后合起来按"中了几成关键词"排序。
 *
 * 不引第三方分词：中文按"停用词切开 + 保留 2~10 字的短语"处理。
 * 宁可多带一个词，也不要把一句完整的话原样发出去。
 */

const CITIES = [
  '上海', '北京', '广州', '深圳', '杭州', '成都', '南京', '武汉', '西安', '重庆',
  '苏州', '天津', '长沙', '合肥', '青岛', '厦门', '郑州', '济南', '大连', '福州',
  '昆明', '宁波', '无锡', '石家庄', '太原', '南昌', '贵阳', '南宁', '哈尔滨', '长春',
  '沈阳', '兰州', '海口', '珠海', '东莞', '佛山'
];

const PLATFORMS = [
  { re: /b站|哔哩哔哩|bilibili/i, name: 'B站' },
  { re: /知乎/, name: '知乎' },
  { re: /微博/, name: '微博' },
  { re: /小红书/, name: '小红书' },
  { re: /抖音/, name: '抖音' },
  { re: /贴吧/, name: '贴吧' },
  { re: /豆瓣/, name: '豆瓣' },
  { re: /网易云/, name: '网易云' },
  { re: /qq音乐/i, name: 'QQ音乐' },
  { re: /github/i, name: 'GitHub' },
  { re: /steam/i, name: 'Steam' }
];

/* 客套与请求的开头 */
const POLITE = /^(?:请你|请|您|你|帮我|帮忙|麻烦你?|能不能|可不可以|可以|我想|我想知道|想知道|请问|劳驾|给我|替我)+/;

/*
 * 疑问尾巴、评价词、泛指词：留在搜索词里只会把引擎带偏。
 * 单字语气词（吗呢吧呀啊嘛么的）只在句尾或标点前才剥——
 * 不然"听什么轻音乐"会被切成"听什 / 轻音乐"这两个都没有用的词。
 */
const TAIL = /(?:是什么|有哪些|有什么|有没有|怎么样|怎么办|怎么选|怎么做|如何|为什么|为啥|多少钱|多少|什么|一下|一点|一些|[看查搜找问帮]下|几[个首款件台支条袋包本只]|哪些|哪个|哪家|哪款|哪种|哪里|哪儿|推荐|介绍|说说|看看|查查|搜搜|对比|区别|值得|好不好|行不行|可不可以|怎么|怎样|咋|[吗呢吧呗呀啊嘛么的了](?=[，,。？?！!、；;\s]|$))/g;

/* 这些词没有检索价值，却经常夹在中间 */
const FLUFF = /(?:适合|现在|目前|当前|比较|稍微|一点|一些|几个|几首|好听|好用|靠谱|值得|可以|需要|想要|应该|可能|大概|左右|以上|以下|最近|最新|今年|今天)/g;

/* 连接词：切开它，"上海和杭州"才变成两个地方 */
const CONNECT = /(?:和|与|或者|还是|以及|跟|同|或)/g;

/* 本地生活类：只有这类问题才把城市塞进搜索词 */
const LOCAL = /(?:店|餐厅|咖啡|甜品|蛋糕|奶茶|火锅|好吃|好玩|附近|哪家|逛|景点|酒店|民宿|攻略|门票|人均|外卖|夜宵)/;

/* 指代 / 省略：这类句子必须靠上下文补主语 */
const ELLIPSIS = /^(?:那|这个|那个|它|这家|那家|这款|那款|这里|那里|还有|然后|呢|怎么样|多少钱|值得|为什么|怎么|哪里|哪个|对比|区别)/;

/* 代词本身没有检索价值 */
const PRONOUN = /^(?:这个|那个|它|这家|那家|这款|那款|这里|那里|这些|那些|我|你|他|她|它|我们|你们|他们|她们|咱们)$/;

/* 时间副词：是限定条件，不是关键词；单独搜"明天"只会搜到"明日头条" */
const TIME_WORD = /^(?:今天|明天|后天|大后天|昨天|今晚|明晚|今年|明年|去年|最新|近期|近来|现在|目前|当前|本月|这个月)$/;

/* 纯评价词：不进组合词（"好看""推荐"这种，引擎会拿它去配软文标题） */
const EVAL = /^(?:好看|好吃|好玩|好听|好用|推荐|靠谱|值得|专业|详细|简单|新手|入门|免费|高级|低端|小众|大牌|正宗|地道)$/;

/* 形容词/修饰语：单独搜"平价"没有意义，要跟品类一起搜 */
const MODIFIER = /^(?:平价|便宜|实惠|性价比|高端|高级|低端|好用|靠谱|小众|大牌|正宗|地道|新手|入门|简单|详细|专业|免费|好看|好吃|好玩|推荐)$/;

const norm = s => String(s || '')
  .replace(/[\u00a0\u3000]/g, ' ')
  .replace(/[“”]/g, '"')
  .replace(/[‘’]/g, "'");

/** 去掉两头没用的字 */
function clean(w) {
  return String(w || '')
    .replace(/^[的了是在有和与跟同或、，,。.！!？?；;：:\s"'“”‘’()（）【】\[\]]+/, '')
    .replace(/[的了是在有和与跟同或、，,。.！!？?；;：:\s"'“”‘’()（）【】\[\]]+$/, '')
    .replace(/[了吧啊呀呢嘛哦]+$/, '')
    .trim();
}

/* "买台相机"→"相机"、"拍风景"→"风景"：动词和量词不进搜索词 */
const LEAD = /^(?:我想|想|要|打算|准备|买|换|入手|看中|挑|选|用|拍|看|听|玩|学|做|吃|喝|去|逛|找)(?:一?[台部个把款件双条张])?/;
function stripLead(w) {
  const s = String(w || '');
  const x = s.replace(/^(?:预算|价格|大概|差不多)\s*[\d一二三四五六七八九十百千万两]+.*$/, '$1')
    .replace(LEAD, '')
    .trim();
  return x.length >= 2 ? x : s;
}

/**
 * 从一句话里抽实词。
 * @returns {{terms:Array, places:Array, years:Array, times:Array, platforms:Array}}
 */
function tokens(text) {
  const raw = norm(text);
  const terms = [];
  const places = [];
  const years = [];
  const times = [];
  const platforms = [];
  const spans = [];

  const add = (w, list, weight) => {
    const x = clean(w);
    if (!x) return;
    if (list.some(y => y.w === x)) return;
    list.push({ w: x, weight: weight || 1 });
  };

  // 书名、引号里的名字：最可靠的关键词
  for (const m of raw.matchAll(/《([^》]{1,30})》|"([^"]{1,30})"/g)) {
    const w = (m[1] || m[2] || '').trim();
    if (w) { add(w, terms, 6); spans.push(m[0]); }
  }
  // 英文 / 型号 / 品牌
  for (const m of raw.matchAll(/[A-Za-z][A-Za-z0-9+.#_/-]{1,24}/g)) {
    add(m[0], terms, 4);
    spans.push(m[0]);
  }
  // 城市
  for (const c of CITIES) {
    if (raw.includes(c)) { add(c, places, 4); spans.push(c); }
  }
  // 站点名：站内搜索由 sites 处理，这里只记下来，别当关键词
  for (const p of PLATFORMS) {
    if (p.re.test(raw)) {
      platforms.push(p.name);
      const m = raw.match(p.re);
      if (m) spans.push(m[0]);
    }
  }
  /*
   * 年份 / 月 / 日期。
   * 整串日期（2026年11月26日）要从 rest 里整段挖掉，否则剩下的
   * "2026""11""26" 会被当成三个关键词分头发出去——搜回来的全是装系统的教程。
   * 但留进 year 的只有年份：搜索词末尾挂一整个日期只会缩小结果。
   */
  for (const m of raw.matchAll(/\d{4}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号])?)?|\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号])?|\d{1,2}\s*[日号]/g)) {
    spans.push(m[0]);
    const y = (m[0].match(/20\d{2}/) || [])[0];
    if (y && !years.some(x => x.w === y)) years.push({ w: y, weight: 2 });
  }
  // 纯数字型号（4060、17）：排在日期之后认，落在日期里的一律不算（"11月26日"里的 26 不是型号）
  for (const m of raw.matchAll(/\b\d{2,4}(?:pro|max|plus|ultra)?\b/gi)) {
    if (spans.some(sp => sp.includes(m[0]))) continue;
    add(m[0], terms, 3);
    spans.push(m[0]);
  }

  // 把已经认出来的部分挖掉，剩下的按停用词切
  let rest = raw;
  for (const sp of spans.slice().sort((a, b) => b.length - a.length)) {
    if (!sp) continue;
    rest = rest.split(sp).join(' ');
  }
  rest = rest.replace(POLITE, ' ');
  rest = rest.replace(FLUFF, ' ');
  rest = rest.replace(TAIL, ' ');
  rest = rest.replace(CONNECT, ' ');
  rest = rest.replace(/[的地得]/g, ' ');
  rest = rest.replace(/[，,。？?！!、；;：:（）()【】\[\]"'“”‘’\s]+/g, ' ');

  for (const chunk of rest.split(/\s+/)) {
    const w = clean(chunk);
    if (!w) continue;
    if (PRONOUN.test(w)) continue;            // "这个/那家"留给上下文，不拿去搜
    if (/^(?:附近|周边|当地|本地|这里|那里)$/.test(w)) continue;  // 空泛的地点词，单搜没意义，交给城市补全
    if (/^(?:一|两|几|[0-9]+)(?:袋|包|盒|瓶|个|件|台|部|支|条|张|斤|克|份|箱|本|只|双|套|桶|片|颗|支)$/.test(w)) continue; // 量词
    if (/^(?:每|一)(?:克|斤|两|袋|盒|瓶|份|天|月|年|人|次)$/.test(w)) continue;  // 计价单位，单搜没有意义
    if (TIME_WORD.test(w)) { add(w, times, 2); continue; }
    const hasText = /[\p{L}\p{N}]/u.test(w);
    if (!hasText) continue;
    if (/^\d+$/.test(w)) continue;            // 裸数字没信息
    if (w.length < 2) continue;
    if (w.length > 10) {
      // 太长的短语取前后各 6 个字，既保住品牌也保住品类
      add(stripLead(w.slice(0, 6)), terms, 2);
      add(stripLead(w.slice(-6)), terms, 2);
      continue;
    }
    add(stripLead(w), terms, w.length <= 5 ? 3 : 2);
  }

  const uniq = list => {
    const seen = new Set();
    return list.filter(x => (seen.has(x.w) ? false : (seen.add(x.w), true)))
      .sort((a, b) => b.weight - a.weight);
  };
  return { terms: uniq(terms), places: uniq(places), years: uniq(years), times: uniq(times), platforms };
}

/** 最近几条不是这句话的用户消息（新的在前） */
function prevUserTexts(st, current, limit) {
  const list = (st && st.messages) || [];
  const out = [];
  for (let i = list.length - 1; i >= 0 && out.length < (limit || 3); i--) {
    const m = list[i];
    if (!m || !m.content) continue;
    if (m.role !== 'user') continue;
    if (String(m.content) === String(current)) continue;
    out.push(String(m.content));
  }
  return out;
}

function prevUserText(st, current) {
  return prevUserTexts(st, current, 1)[0] || '';
}

/** 最近一条助手消息（用来接"这个/那家"） */
function prevAsstText(st) {
  const list = (st && st.messages) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m && m.content && m.role !== 'user') return String(m.content);
  }
  return '';
}

/** 档案里记着的城市 */
function clueCity(st) {
  const clues = (st && st.clues) || [];
  for (const c of clues) {
    if (!c || c.supersededAt) continue;
    const s = String(c.title || '') + ' ' + String(c.detail || '');
    for (const city of CITIES) if (s.includes(city)) return city;
  }
  return '';
}

/* 具体东西：指代句最该接的是它，而不是上一句里的动作 */
const OBJECT_HINT = /(?:相机|手机|电脑|耳机|键盘|平板|显卡|镜头|显示器|手表|车|包|鞋|衣服|书|课程|机票|酒店|民宿|游戏|房子|相机)/;

/**
 * 从最近几句里找回"这个/那家"指的是什么。
 * 先找具体东西（"买台相机"→相机），再退到最近几个名词。
 */
function contextTerms(st, current) {
  const prevs = prevUserTexts(st, current, 4);
  const objs = [];
  // 从旧到新找：先说的那件东西通常才是主语，后面的是用途/预算
  for (let i = prevs.length - 1; i >= 0; i--) {
    const p = tokens(prevs[i]);
    for (const t of p.terms) {
      if (OBJECT_HINT.test(t.w) && !objs.includes(t.w)) objs.push(t.w);
    }
  }
  if (objs.length) return { terms: objs.slice(0, 2), inherited: true };
  const out = [];
  for (const prev of prevs) {
    const p = tokens(prev);
    for (const t of p.terms) {
      if (/^(?:预算|价格)$/.test(t.w)) continue;
      if (!out.includes(t.w)) out.push(t.w);
    }
    if (out.length >= 2) break;
  }
  return { terms: out.slice(0, 2), inherited: out.length > 0 };
}

/**
 * 拆 + 补 + 排。
 * @param {string} text 用户这一句
 * @param {object} st 档案（用来做上下文）
 * @param {{hint?:string, site?:string, now?:Date}} [opt]
 * @returns {{terms:string[], keywords:string[], place:string, year:string,
 *   singles:string[], combined:string[], queries:string[], display:string,
 *   inherited:boolean, platform:string}}
 */
function plan(text, st, opt) {
  const o = opt || {};
  const t = String(text || '').trim();
  const tk = tokens(t);
  let terms = tk.terms.map(x => x.w);
  let place = tk.places.length ? tk.places[0].w : '';
  let times = tk.times.map(x => x.w);
  let inherited = false;

  // 指代 / 省略：把最近几句里的主语接过来（不只上一句——"这个多少钱"常常隔着两轮）
  const thin = terms.length === 0 || (ELLIPSIS.test(t) && terms.length <= 1);
  if (thin) {
    const ctx = contextTerms(st, t);
    const add = ctx.terms.filter(w => !terms.includes(w));
    if (add.length) { terms = terms.concat(add.slice(0, 2)); inherited = ctx.inherited; }
    if (!terms.length) {
      // 上一句也没说什么，再看助手最后一句里有没有能接的名词
      const pa = tokens(prevAsstText(st));
      const add2 = pa.terms.map(x => x.w).slice(0, 2);
      if (add2.length) { terms = add2; inherited = true; }
      if (!place && pa.places.length) { place = pa.places[0].w; inherited = true; }
    }
    if (!place) {
      const p = tokens(prevUserText(st, t));
      if (p.places.length) { place = p.places[0].w; inherited = true; }
    }
  }

  // "多少钱/价格"这类省略问法：补一个"价格"，别拿"这个"去搜
  if (/多少钱|价格|贵不贵|售价|报价/.test(t) && !terms.some(w => /价格|售价|报价|多少钱/.test(w))) {
    terms.push('价格');
  }
  if (/对比|区别|哪个好|选哪个|怎么选/.test(t) && terms.length >= 2) {
    terms.push('区别');
  }

  // 本地生活类才带城市；技术、政策类硬塞城市只会缩小结果
  const localish = LOCAL.test(t) || (thin && LOCAL.test(prevUserText(st, t)));
  if (!place && localish) {
    const c = clueCity(st) || String((st && st.user && st.user.city) || '');
    if (c) { place = c; inherited = true; }
  }

  /*
   * 补年份：只有"会变的事实 + 时效词"才补。
   * "现在"这两个字太泛——"适合现在听的轻音乐"补个 2026 只会缩小结果。
   */
  let year = tk.years.length ? tk.years[0].w : '';
  const timedFact = /价格|金价|油价|股价|汇率|政策|规定|分数线|新闻|行情|排名|版本|录取|招生|天气/.test(t);
  if (!year && (timedFact || /最新|今年|近期|本月|这个月/.test(t)) && /最新|今年|近期|本月|这个月|现在|目前|当前/.test(t)) {
    year = String((o.now || new Date()).getFullYear());
  }

  // 有模型给的搜索词：洗一遍，和自算的组合词并排（不覆盖）
  const hint = cleanHint(o.hint, t);

  const kw = terms.filter(w => w !== place && w.length >= 2).slice(0, 6);
  const core = kw.filter(w => !MODIFIER.test(w));

  /*
   * 对比句："A 和 B 哪个好"。先分别搜 A、B，再搜"A B 区别"。
   * 直接拿整句去搜，引擎只会回一堆"哪个好"的软文。
   */
  const compare = /对比|区别|哪个好|选哪个|怎么选|还是/.test(t);
  const pair = compare
    ? t.split(/和|与|跟|还是|对比|区别|哪个好|选哪个|怎么选/).map(x => cleanHint(x, t)).filter(x => x && x.length >= 2).slice(0, 2)
    : [];

  const singles = [];
  if (pair.length >= 2) {
    for (const x of pair) if (!singles.includes(x)) singles.push(x);
  } else {
    for (const w of core.slice(0, 2)) if (!singles.includes(w)) singles.push(w);
    // 只有一个品类词时，给"品类 + 地点"当作单路（"甜品店 上海"），不单独搜城市
    if (!singles.length && place && localish) singles.push((place + ' ' + (core[0] || '')).trim());
  }

  /*
   * 型号是"字母 + 数字"的一整串（RTX 4060、iPhone 17）。
   * 拆成"RTX"和"4060"两个词去搜，搜回来的是显卡测评和 Windows 更新——
   * 只有原句里这俩真是挨着的，才合成一条。
   */
  const enI = singles.findIndex(x => /^[A-Za-z][\w+.#-]*$/.test(x));
  const numI = singles.findIndex(x => /^\d/.test(x));
  if (enI >= 0 && numI >= 0 && enI !== numI) {
    const esc = x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(esc(singles[enI]) + '\\s*' + esc(singles[numI]), 'i').test(t)) {
      const joined = singles[enI] + ' ' + singles[numI];
      const keep = singles.filter((_, i) => i !== enI && i !== numI);
      singles.length = 0;
      singles.push(joined, ...keep);
    }
  }

  const parts = [];
  // 句子里自己说了地点就一定带上；本地生活类或指代句才从档案里补
  if (place && (localish || tk.places.length || inherited)) parts.push(place);
  for (const w of times) if (!parts.includes(w)) parts.push(w);
  /*
   * 组合词只放实词。"三体 好看"里的好看是评价，不是关键词；
   * 但"平价""便宜"这种是硬条件——上海平价甜品店，去掉平价就搜成了外滩的贵店。
   */
  parts.push(...kw.filter(w => !EVAL.test(w)).slice(0, 4));
  if (year) parts.push(year);
  const multi = kw.length >= 2 || compare || !!pair.length
    || (kw.length >= 1 && (times.length > 0 || !!year))
    // 句子里自己点了地名（"11月26日上海天气"），就一定要有"上海 天气"这一路
    || (kw.length >= 1 && tk.places.length > 0)
    || (inherited && !!place);
  let comb = '';
  if (pair.length >= 2) {
    comb = pair[0] + ' ' + pair[1] + ' 区别';
  } else if (multi) {
    comb = Array.from(new Set(parts.filter(Boolean))).join(' ');
  }

  const queries = [];
  for (const q of singles) if (q && q.length >= 2 && !queries.includes(q)) queries.push(q);
  if (comb && comb.length >= 2 && !queries.includes(comb)) queries.push(comb);
  if (hint && hint.length >= 2 && !queries.includes(hint) && queries.length < 3) queries.push(hint);
  // 兜底：连组合词都没排出来、但句子里有个地点（"那杭州呢"），就拿"地点+时间"去搜
  if (!queries.length && place) {
    const only = [place, ...times].join(' ').trim();
    if (only.length >= 2) queries.push(only);
  }
  if (!queries.length) {
    // 最后兜底：把整句洗一遍（去客套、去疑问尾巴）再发，别原样扔过去
    const fb = t.replace(POLITE, ' ').replace(TAIL, ' ').replace(FLUFF, ' ').replace(/\s+/g, ' ').trim();
    const last = fb.length >= 2 ? fb : t.slice(0, 40);
    if (last.length >= 2) queries.push(last);
  }

  const keywords = Array.from(new Set([...kw, place].filter(Boolean)));
  const display = queries.length ? queries.join(' / ') : t.slice(0, 40);

  return {
    terms: kw,
    keywords,
    place,
    year,
    platform: tk.platforms[0] || '',
    singles,
    combined: comb ? [comb] : [],
    queries: queries.slice(0, 3),
    display,
    inherited
  };
}

/** 把模型给的搜索词洗成关键词短语；如果它就是把原句抄了一遍，丢掉 */
function cleanHint(hint, text) {
  let h = clean(hint || '');
  if (!h) return '';
  const plain = String(text || '').replace(/\s+/g, '');
  /*
   * 模型给的"搜索词"常常就是把用户那句原话抄过来（只去掉"帮我查一下"）。
   * 那就是整句，不是关键词——扔掉，别让它多占一路查询额度。
   */
  const base = h.replace(POLITE, ' ').replace(/\s+/g, '');
  if (base && plain && plain.includes(base) && base.length >= plain.length - 2) return '';
  h = h.replace(POLITE, ' ').replace(TAIL, ' ').replace(FLUFF, ' ')
    .replace(/[，,。？?！!、；;：:（）()【】\[\]"'“”‘’\s]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!h || h.length > 40) return '';
  const a = plain;
  const b = h.replace(/\s+/g, '');
  if (b && a && (a.includes(b) || b.includes(a)) && b.length >= a.length - 2) return '';
  if (h.split(/\s+/).length > 6) return '';
  return h;
}

/** 一个词在一段文字里盖住了多少（和 web.js 同一套判法） */
function coverWord(w, hay) {
  if (!w) return 0;
  if (hay.includes(w)) return 1;
  if (w.length < 3) return 0;
  let hit = 0, all = 0;
  for (let i = 0; i < w.length - 1; i++) {
    all++;
    if (hay.includes(w.slice(i, i + 2))) hit++;
  }
  return all ? hit / all : 0;
}

/**
 * 多路结果合并：同一个网址只留一条，按"关键词覆盖 + 被几个查询同时命中 + 排名"排序。
 * @param {Array<{query:string, results:Array}>} groups
 * @param {string[]} keywords
 * @returns {Array}
 */
function merge(groups, keywords) {
  const map = new Map();
  for (const g of (groups || [])) {
    (g.results || []).forEach((r, rank) => {
      const url = String((r && r.url) || '').trim();
      if (!url) return;
      const key = url.replace(/#.*$/, '').replace(/\/$/, '');
      let x = map.get(key);
      if (!x) {
        x = {
          title: String(r.title || '').slice(0, 120),
          url,
          snippet: String(r.snippet || ''),
          lists: [],
          bestRank: rank
        };
        map.set(key, x);
      } else {
        x.bestRank = Math.min(x.bestRank, rank);
        if (String(r.snippet || '').length > x.snippet.length) x.snippet = String(r.snippet || '');
        if (!x.title && r.title) x.title = String(r.title).slice(0, 120);
      }
      if (!x.lists.includes(g.query)) x.lists.push(g.query);
    });
  }

  const ws = (keywords || []).filter(Boolean);
  const list = Array.from(map.values()).map(r => {
    const hay = (r.title + ' ' + r.snippet).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    let sum = 0;
    for (const w of ws) sum += coverWord(String(w).toLowerCase(), hay);
    const coverage = ws.length ? sum / ws.length : 0;
    const hitRatio = groups && groups.length ? r.lists.length / groups.length : 1;
    const rankScore = 1 / (r.bestRank + 2);
    return Object.assign(r, {
      coverage: Math.round(coverage * 100) / 100,
      hits: r.lists.length,
      score: Math.round((coverage * 0.55 + hitRatio * 0.3 + rankScore * 0.15) * 100) / 100
    });
  });

  list.sort((a, b) => b.score - a.score || a.bestRank - b.bestRank);
  /*
   * 只沾一个词、而且只在一个查询里出现过的，多半是同名不同事：
   * 有更好的就丢掉，一条都没有才留下（宁可说"只查到这些"，也别空手）。
   */
  const good = list.filter(r => r.coverage >= 0.34 || r.hits >= 2);
  return (good.length ? good : list).slice(0, 8);
}

module.exports = { plan, tokens, merge, coverWord, cleanHint, CITIES, LOCAL };
