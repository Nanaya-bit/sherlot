'use strict';
/**
 * 主动服务：不等他问，先把现在用得上的那件东西递上去
 *
 * 一句话 + 一本档案，能推出来的比"回答这句话"多。
 * 他说"心情不太好"，档案里记着「嗜甜」「在上海」——
 * 那就不该只回一句"会好起来的"，而是把上海几家甜的、带人均、能就近去的直接摆出来，
 * 先说一句人话接住情绪，再把东西递过去。
 *
 * 三条规矩：
 *   1. 接不上就不说。档案里没有能用的事实，宁可只给一句人话（那是 care.js 的活），
 *      也不硬凑一个"多喝热水"。说不出动作就不说。
 *   2. 一次只递一件。给了店单就不再附三条建议；不列清单、不说"根据你的画像"。
 *   3. 每件都说清凭什么。why 里写明白用了哪两条线索，他一看就知道不是套话。
 *
 * 这个模块只管"递什么"，不管"怎么说"。说法在 line()（本地引擎）与 block()（模型）里。
 */

const deliver = require('./deliver');
const llm = require('./llm');
const agenda = require('./agenda');

/* ─────────────── 他这一句要什么 ─────────────── */

/**
 * 需求类型。顺序就是优先级：情绪压过一切，后面才是具体的事。
 * 认法从宽——宁可多推一次，也不要在他难受的时候干巴巴回一句"怎么了"。
 */
const INTENTS = [
  {
    key: 'comfort', name: '心情',
    re: /心情(?:不太|不好|不爽|差|糟|有点低|挺低)|不高兴|难过|伤心|低落|郁闷|烦躁|烦死|好烦|心烦|委屈|难受|丧|emo|提不起(?:劲|兴趣)|没劲|心累|焦虑|压力(?:好|太|挺|有点)?大|憋屈|想哭|闷得慌|堵得慌|不想说话/i
  },
  { key: 'lonely', name: '一个人', re: /孤独|孤单|一个人(?:待|呆|过|住|吃)?|没人(?:说|聊|懂|陪)|寂寞|空虚/ },
  { key: 'sleep', name: '睡眠', re: /失眠|睡不着|睡不好|睡不够|熬夜|好困|困死|起不来|半夜(?:老)?醒/ },
  { key: 'body', name: '身体', re: /头疼|头痛|颈椎|腰疼|腰酸|胃疼|胃不舒服|(?:好|很|太|特别|有点|真)累|累死|累趴|累了|疲惫|撑不住|浑身/ },
  { key: 'food', name: '吃', re: /饿了|好饿|想吃|嘴馋|吃什么|夜宵|馋了/ },
  { key: 'relax', name: '放松', re: /放松|休息一下|散心|透口气|无聊|周末(?:干|做|去)|想出去|闷在家/ },
  { key: 'stuck', name: '卡住', re: /卡住|卡在|写不出|没思路|学不进|做不完|搞不定|不想写|拖延|开不了头/ },
  { key: 'buy', name: '买东西', re: /想买|预算|挑一?个|推荐个|有什么好用的/ }
];

/** 先摘掉"麻烦你"这类客套，否则"烦"会把一句请求认成情绪 */
function stripPolite(t) {
  return String(t || '').replace(/麻烦|劳烦|烦请|打扰/g, '');
}

/**
 * 这一句在要什么。认不出就是 null——那时候不该推东西。
 * @returns {{key:string,name:string}|null}
 */
function intentOf(text, mood, hints) {
  const t = stripPolite(text);
  if (!t) return null;
  // 危机那一刻不做任何推销：他要的是有人接住，不是一份店单
  if (mood && mood.crisis && mood.crisis.hit) return null;
  /*
   * 先看他有没有说出需求。"想放松一下"会被情绪层读成"平静"（积极），
   * 但那是一句需求，不是"我现在很好"——所以积极只在没说出需求时才拦。
   */
  for (const it of INTENTS) {
    if (it.re.test(t)) return { key: it.key, name: it.name };
  }
  const hinted = hints && INTENTS.find(it => it.key === hints.intent);
  // 好情绪不推：他正高兴，别拿"你最近烦"去泼冷水
  if (mood && mood.hit && mood.positive) return null;
  if (hinted) return { key: hinted.key, name: hinted.name };
  // 没认到词，但情绪层说有——按心情处理
  if (mood && mood.hit && mood.level && mood.level !== 'bright') return { key: 'comfort', name: '心情' };
  return null;
}

/* ─────────────── 档案里有什么能用 ─────────────── */

const TASTES = [
  { key: 'sugar', name: '甜', re: /甜|蛋糕|甜品|面包|烘焙|奶茶|巧克力|冰淇淋|糖水|嗜甜/ },
  { key: 'caffeine', name: '咖啡', re: /咖啡|美式|拿铁|手冲|意式/ },
  { key: 'spicy', name: '辣', re: /辣|火锅|川菜|湘菜|麻辣|重口/ },
  { key: 'light', name: '清淡', re: /清淡|轻食|沙拉|少油|不油/ }
];

const CITY_NAMES = [
  '上海', '北京', '广州', '深圳', '杭州', '成都', '南京', '武汉', '西安', '重庆',
  '苏州', '天津', '长沙', '合肥', '青岛', '厦门', '郑州', '济南', '大连', '福州',
  '昆明', '宁波', '无锡', '石家庄', '太原', '南昌', '贵阳', '南宁', '哈尔滨', '长春',
  '沈阳', '兰州', '海口', '珠海', '东莞', '佛山'
];

/**
 * 能在哪儿待着、走一圈、就近吃口热的。
 * 只写商圈与街区（这些不会变），不写"某条街几号"——那种细节一改就成了假话。
 */
const AREAS = {
  上海: {
    quiet: ['安福路—武康路一带：咖啡馆最密，工作日下午有空位，人均 40—70', '静安寺嘉里中心：室内有座，下雨也能待一下午'],
    walk: ['徐汇滨江：沿江走一圈四十分钟，风大但开阔', '苏州河沿岸：比外滩安静，傍晚光线最好'],
    eat: ['云南南路：本帮和川味挨着，人均 50 上下', '虹口一带的老面馆：十几块一碗，热汤最快见效']
  },
  北京: {
    quiet: ['五道营胡同：咖啡馆连着开，平日下午很安静', '国子监一带：人少，适合带电脑坐一下午'],
    walk: ['朝阳公园：绕一圈五公里，树多', '奥森南园：跑道平，傍晚人多但不挤'],
    eat: ['护国寺小吃：豌豆黄、面茶，人均 20', '簋街：夜里十点还开着，人均 80']
  },
  广州: {
    quiet: ['东山口：老洋房改的咖啡馆，人均 40—60', '珠江新城高德置地：室内、有空调、位子多'],
    walk: ['二沙岛：江边一圈，晚上风凉', '珠江沿岸：从海印桥走到广州塔'],
    eat: ['文明路：糖水铺一条街，双皮奶 15 起', '西关：肠粉、云吞面，人均 25']
  },
  深圳: {
    quiet: ['华侨城创意园：园区里咖啡馆密集，人均 50', '南山科技园周边：工作日白天几乎没人'],
    walk: ['深圳湾公园：沿海栈道，骑车也行', '莲花山：半小时登顶，能看到整片城区'],
    eat: ['福田水围村：城中村小馆子，人均 40', '南山蛇口：海鲜和湘菜都多，人均 70']
  },
  杭州: {
    quiet: ['天目里：独立店集中，人均 50—70', '湖滨银泰周边：室内，逛累了就能坐'],
    walk: ['西湖白堤—孤山：一小时走完，清晨最好', '运河边：人比西湖少，晚上有灯'],
    eat: ['知味观：定胜糕、小笼，人均 25', '胜利河美食街：夜里热闹，人均 60']
  },
  成都: {
    quiet: ['玉林：小酒馆和咖啡馆混着，人均 40', '望平街：河边一排茶座，20 块坐一下午'],
    walk: ['人民公园：鹤鸣茶社旁边，一圈二十分钟', '锦江绿道：沿河，晚上跑步的人多'],
    eat: ['建设路：小吃摊连着摊，人均 40', '玉林串串：人均 50，辣度可调']
  },
  南京: {
    quiet: ['1912 街区：咖啡馆多，平日下午空', '老门东边上的巷子：人少，有老房子'],
    walk: ['玄武湖：环湖一圈十公里，走一段也行', '颐和路：梧桐树下，安静'],
    eat: ['狮子桥：鸭血粉丝、汤包，人均 30', '老门东：小吃集中，人均 40']
  },
  武汉: {
    quiet: ['昙华林：老街区里的咖啡馆，人均 40', '汉口租界一带：房子好看，人不多'],
    walk: ['东湖绿道：骑车最舒服，一圈很长', '汉口江滩：晚上风大，视野开阔'],
    eat: ['粮道街：过早一条街，人均 20', '户部巷：游客多，但热干面还是那口']
  },
  西安: {
    quiet: ['老城根：书店加咖啡馆，人均 50', '曲江一带：店新、座位宽'],
    walk: ['城墙：租辆车骑一圈，一小时半', '曲江池：晚上灯光好'],
    eat: ['洒金桥：比回民街实在，人均 30', '回民街：泡馍、甑糕，人均 50']
  },
  重庆: {
    quiet: ['鹅岭二厂：老厂房改的，人均 45', '北仓文创区：人少，有座'],
    walk: ['南滨路：看对岸夜景', '南山：爬上去半小时，俯瞰全城'],
    eat: ['解放碑八一路：小吃集中，人均 40', '观音桥：火锅密度高，人均 70']
  },
  长沙: {
    quiet: ['后湖：艺术区里的咖啡馆，人均 40', '太平街边上的小巷：比主街安静'],
    walk: ['橘子洲：走一趟一小时', '岳麓山：上山有索道，走路也不难'],
    eat: ['坡子街：臭豆腐、糖油粑粑，人均 30', '四方坪：本地人吃的夜宵，人均 60']
  },
  苏州: {
    quiet: ['平江路旁的小巷：主街外的茶馆很静', '金鸡湖：湖边商场室内，位子多'],
    walk: ['山塘街：晚上灯亮起来好看', '环古城步道：一段一段走，不累'],
    eat: ['十全街：面馆和小馆子，人均 30', '观前街：老字号集中，人均 50']
  }
};

const norm = s => String(s || '').toLowerCase().replace(/[\s\p{P}]/gu, '');

/** 线索里最像"口味"的那一条 */
function tasteOf(text, clues, hints) {
  const t = stripPolite(text);
  for (const x of TASTES) if (x.re.test(t)) return { key: x.key, name: x.name, from: 'text', confidence: 0.9 };
  const pool = (clues || []).filter(c => !c.supersededAt && (c.dim === 'interest' || c.dim === 'finance'));
  for (const c of pool) {
    const s = String(c.title || '') + ' ' + String(c.detail || '');
    for (const x of TASTES) {
      if (x.re.test(s)) return { key: x.key, name: x.name, clue: c, from: 'clue', confidence: c.confidence || 0.6 };
    }
  }
  const h = hints && hints.taste;
  const x = h && TASTES.find(k => k.key === h.key);
  const c = x && pool.find(p => p.id === h.clueId);
  if (x && c) return { key: x.key, name: x.name, clue: c, from: 'clue', confidence: c.confidence || 0.6 };
  return null;
}

/** 他在哪座城市。别再问"你在哪个城市"——档案里写着呢 */
function cityOf(clues, hints) {
  const list = (clues || []).filter(c => !c.supersededAt);
  const rank = c => (c.dim === 'location' ? 2 : c.dim === 'identity' ? 1 : 0);
  const sorted = list.slice().sort((a, b) => (rank(b) - rank(a)) || ((b.confidence || 0) - (a.confidence || 0)));
  for (const c of sorted) {
    const s = String(c.title || '') + ' ' + String(c.detail || '');
    for (const name of CITY_NAMES) {
      if (s.includes(name)) return { name, clue: c, confidence: c.confidence || 0.6 };
    }
  }
  const h = hints && hints.city;
  const c = h && list.find(p => p.id === h.clueId);
  if (c && CITY_NAMES.includes(h.name)) return { name: h.name, clue: c, confidence: c.confidence || 0.6 };
  return null;
}

/** 作息那一条：熬夜、睡点晚、睡眠不足 */
function nightOf(clues) {
  return (clues || []).find(c => !c.supersededAt
    && (c.dim === 'routine' || c.dim === 'health')
    && /熬夜|夜型|睡点|睡眠不足|晚睡|两三点|失眠/.test(String(c.title || '') + String(c.detail || '')));
}

/** 预算那一条 */
function budgetOf(clues) {
  return (clues || []).find(c => !c.supersededAt
    && (c.dim === 'finance' || c.dim === 'interest')
    && /预算|平价|贵|省|敏感|人均/.test(String(c.title || '') + String(c.detail || '')));
}

/** 最近三天内到点的那件事 */
function soonTask(state, now) {
  const t = (now || new Date()).getTime();
  return (state.reminders || [])
    .filter(r => !r.done && !r.vague && r.dueAt)
    .filter(r => {
      const d = new Date(r.dueAt).getTime();
      return d >= t - 3600e3 && d <= t + 2 * 86400e3;
    })
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt))[0] || null;
}

/* ─────────────── 组装：递什么 ─────────────── */

const MOOD_LEAD = {
  疲惫: '累的时候先别讲道理，身体喂饱了才有力气。',
  低落: '心情不好的时候，道理都没用，先给嘴一点甜头。',
  烦躁: '烦的时候，先离开眼前这摊事十分钟。',
  焦虑: '焦虑的时候，把注意力放到一件具体的小事上，比想通更快。',
  孤独: '一个人待着的时候，去有人气的地方坐坐，比在屋里强。',
  紧绷: '绷得太紧了，先让身体松下来。',
  压力: '压着的时候，先处理一件小的，别同时想全部。'
};

/** 情绪没读到（或者读的是"平静"）时，按他这句要什么来定第一句 */
const CARE_OF = {
  comfort: '先不追着解决什么，缓一缓再说。',
  lonely: '不用一个人扛着，去有人气的地方待一会儿。',
  relax: '不用安排一整天，出门四十分钟就够。',
  food: '那就先去吃，别在手机上划半小时。',
  sleep: '今晚不追求睡够，先把入睡这一步弄顺。',
  body: '今天别按满负荷排，身体先过关。',
  stuck: '别一次想完整件事，先做开头那三行。',
  buy: '先砍到三件再比，选项太多只会更乱。'
};

/** 从"人均 80—120""5—10 元/个"里抠出最低那个数，用来排"能不能随手去" */
function priceOf(s) {
  const m = String(s || '').match(/(\d+)\s*(?:—|－|-|~|到)?\s*\d*\s*(?:元|块)?/);
  return m ? Number(m[1]) : 999;
}

/**
 * 甜口店单。
 * 心情不好的时候先看便宜的、近的——让人跨半个城去吃一块蛋糕，不是安慰是负担；
 * 只是嘴馋或想放松，才按店单本来的排法（法式、日式在前）。
 */
function sugarPick(city, opt) {
  const data = deliver.CITIES[city];
  if (!data) return null;
  const cheap = !!(opt && opt.cheap);
  const rows = [];
  for (const sec of (data.sections || [])) {
    for (const line of (sec.items || [])) {
      const i = line.indexOf('：');
      rows.push(i > 0
        ? { t: line.slice(0, i), d: line.slice(i + 1), head: sec.heading, p: priceOf(line.slice(i + 1)) }
        : { t: line, d: '', head: sec.heading, p: priceOf(line) });
    }
  }
  if (!rows.length) return null;
  if (cheap) rows.sort((a, b) => a.p - b.p);
  return {
    title: data.title, intro: data.intro, items: rows.slice(0, 3),
    // 便宜档不念"要奖励自己，蔡嘉的拿破仑最值"——那句是给专程去的人的
    closing: cheap ? '' : data.closing
  };
}

/** 街区级去处：按口味挑一格 */
function areaPick(city, taste) {
  const a = AREAS[city];
  if (!a) return null;
  const bucket = !taste ? 'quiet'
    : taste.key === 'spicy' ? 'eat'
      : taste.key === 'sugar' ? 'eat'
        : 'quiet';
  const lines = (a[bucket] || a.quiet || []).slice();
  if (!lines.length) return null;
  // 这一格只有两条时，用"走一圈"补齐——半截清单递上去等于让他再问一遍
  if (lines.length < 3) {
    for (const x of (a.walk || [])) {
      if (lines.length >= 3) break;
      if (!lines.includes(x)) lines.push(x);
    }
  }
  const head = bucket === 'walk' ? '走一圈' : bucket === 'eat' ? '就近吃口热的' : '能坐一会儿的地方';
  return {
    title: `${city}·${head}`,
    intro: `${city}这几处不用做攻略，出门就能用。`,
    items: lines.slice(0, 3).map(x => {
      const i = x.indexOf('：');
      return i > 0 ? { t: x.slice(0, i), d: x.slice(i + 1), head } : { t: x, d: '', head };
    })
  };
}

/** 没有城市时的挑店标准（不编店名） */
const HOW_TO_PICK = [
  { t: '看本地人复购', d: '下午三点后还排队的是真生意，只剩游客的多半贵在装修' },
  { t: '看品类单一', d: '只做一两种的店，通常比大而全的稳' },
  { t: '按人均分档', d: '30 以下看老店，50 上下看独立店，100 以上多半贵在环境' }
];

function whyOf(parts) {
  return parts.filter(Boolean).join(' × ');
}

function confOf(list) {
  const cs = list.filter(x => x && typeof x.confidence === 'number').map(x => x.confidence);
  if (!cs.length) return 0.6;
  return Math.round(Math.min.apply(null, cs) * 100) / 100;
}

/**
 * 这一轮该递上去的那一件东西。
 * @param {object} state 档案
 * @param {{text:string, mood?:object, now?:Date}} opt
 * @returns {object|null} {key,intent,title,why,lead,items,care,prompt,dim,confidence}
 */
function build(state, opt) {
  const o = opt || {};
  const st = state || {};
  const text = String(o.text || '');
  const now = o.now ? new Date(o.now) : new Date();
  const mood = o.mood || null;
  const hour = now.getHours();
  if (mood && mood.crisis && mood.crisis.hit) return null;
  const hints = o.hints || null;
  const intent = intentOf(text, mood, hints);
  if (!intent) return null;

  const clues = (st.clues || []).filter(c => !c.supersededAt);
  const taste = tasteOf(text, clues, hints);
  const city = cityOf(clues, hints);
  const night = nightOf(clues);
  const budget = budgetOf(clues);
  const soon = soonTask(st, now);
  const label = (mood && mood.label) || '';
  const care = MOOD_LEAD[label] || CARE_OF[intent.key] || '';

  /* ① 心情/孤独/放松/想吃 + 口味 → 直接给去处（最实在的一条） */
  if (taste && (intent.key === 'comfort' || intent.key === 'lonely' || intent.key === 'relax' || intent.key === 'food')) {
    const close = (intent.key === 'comfort' || intent.key === 'lonely');
    const place = city ? sugarPick(city.name, { cheap: close }) : null;
    if (place) {
      return {
        key: 'taste-place', intent: intent.key, dim: 'interest',
        title: place.title,
        why: whyOf([intent.name, '爱吃' + taste.name, city.name]),
        sayWhy: `你说过爱吃${taste.name}，人又在${city.name}——`,
        lead: place.intro,
        items: place.items,
        closing: place.closing || '',
        care: care || '先吃点东西，别的等下再说。',
        prompt: '按我的口味推荐几个地方，要带人均',
        confidence: confOf([taste, city])
      };
    }
    const area = city ? areaPick(city.name, taste) : null;
    if (area) {
      return {
        key: 'taste-area', intent: intent.key, dim: 'interest',
        title: area.title,
        why: whyOf([intent.name, '爱吃' + taste.name, city.name]),
        sayWhy: `你说过爱吃${taste.name}，人又在${city.name}——`,
        lead: area.intro,
        items: area.items,
        care: care || '先换个地方，人一动起来就没那么堵。',
        prompt: '按我的口味推荐几个地方，要带人均',
        confidence: confOf([taste, city])
      };
    }
    // 只知道口味、不知道城市：给挑店标准，别编店名——编出来的店名会让他白跑一趟
    return {
      key: 'taste-how', intent: intent.key, dim: 'interest',
      title: '按口味挑店的三个标准',
      why: whyOf([intent.name, '爱吃' + taste.name, city ? city.name : '']),
      sayWhy: `你爱吃${taste.name}——`,
      lead: '没有具体城市，我就不报店名了，给你三条挑法，到哪都用得上。',
      items: HOW_TO_PICK.slice(0, 3),
      care: care || '先吃点东西，别的等下再说。',
      prompt: '跟我说说我现在在哪，我按地方给你列几家',
      confidence: confOf([taste])
    };
  }

  /* ② 心里堵 + 有城市（说不出具体口味）→ 给"能去待着的地方"，不是空话 */
  if (city && (intent.key === 'comfort' || intent.key === 'lonely' || intent.key === 'relax')) {
    const area = areaPick(city.name, null);
    if (area) {
      return {
        key: 'city-quiet', intent: intent.key, dim: 'location',
        title: area.title,
        why: whyOf([intent.name, city.name]),
        sayWhy: `你在${city.name}——`,
        lead: area.intro,
        items: area.items,
        care: care || '不用急着想通，先换个地方坐着。',
        prompt: '按我所在的城市，给我几个能待着的地方',
        confidence: confOf([city])
      };
    }
  }

  /* ③ 睡不好 + 咖啡因 → 这是个闭环，先拆一头 */
  if (intent.key === 'sleep') {
    const caf = clues.find(c => /咖啡|提神/.test(String(c.title || '') + String(c.detail || '')));
    const item = {
      key: 'sleep-loop', intent: 'sleep', dim: 'health',
      title: '睡前那一杯先挪到中午',
      why: whyOf(['睡不好', caf ? '白天靠咖啡提神' : '', night ? night.title : '']),
      sayWhy: caf ? '你白天靠咖啡提神，晚上又睡不着——' : '睡不好的时候，先别找助眠的东西——',
      lead: '睡不着的时候，别急着找助眠的东西，先把"越困越喝、越喝越睡不着"这条拆开。',
      items: [
        { t: '咖啡只留中午前', d: '下午两点后不再碰，半衰期六小时，晚上还剩一半' },
        { t: '躺下二十分钟没睡着就起来', d: '到客厅坐十分钟，困了再回床——让床只跟睡眠挂钩' },
        { t: '今晚比平时早半小时关灯', d: '只调半小时，调太多反而睡不着' }
      ],
      care: '今晚不追求睡够，先把入睡这一步弄顺。',
      prompt: '帮我把今晚的睡前流程排一下',
      confidence: confOf([caf, night])
    };
    return item;
  }

  /* ④ 卡住/难受 + 最近有事要到点 → 把那件事缩到最小一步 */
  if (soon && (intent.key === 'comfort' || intent.key === 'stuck' || intent.key === 'body')) {
    const when = new Date(soon.dueAt);
    const day0 = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((day0(when) - day0(now)) / 86400e3);
    const whenTxt = days <= 0 ? '今天' : days === 1 ? '明天' : `${days} 天后`;
    return {
      key: 'task-first-step', intent: intent.key, dim: 'identity',
      title: `「${soon.title}」先做第一步`,
      why: whyOf([intent.name, `${whenTxt}要交「${soon.title}」`]),
      lead: `你现在这个状态，不适合一次想完整件事。${whenTxt}要交的「${soon.title}」，今晚只做一步。`,
      items: [
        { t: '把要求写成三行', d: '要交什么、给谁、多少字——写不出来说明还没成型' },
        { t: '只做最不确定的那一块', d: '二十分钟就够，做完就停，别顺手扩范围' },
        { t: '剩下的明天再说', d: '今晚做完这一块就算过关，别再翻计划' }
      ],
      care: '事情不会因为你今晚难受就跑掉，先保住今晚。',
      prompt: `帮我把「${soon.title}」拆成今天能做完的一步`,
      confidence: 0.7
    };
  }

  /* ⑤ 心里堵 + 熬夜 + 已经夜里了 → 今晚就睡，不给方案 */
  if (night && (intent.key === 'comfort' || intent.key === 'body') && (hour >= 21 || hour < 3)) {
    return {
      key: 'night-close', intent: intent.key, dim: 'routine',
      title: '今晚到此为止',
      why: whyOf([intent.name, night.title]),
      lead: `现在 ${String(hour).padStart(2, '0')} 点，你${night.title}——再往下想只会更糟。`,
      items: [
        { t: '关掉还在看的那一屏', d: '不是"再看五分钟"，是现在就关' },
        { t: '洗把脸，灯换成暖光', d: '十分钟内躺下，别刷手机' },
        { t: '明天早上补半小时', d: '今晚省下的这一小时，明早比现在值钱' }
      ],
      care: '难受的时候做的决定，第二天大多要推翻。今晚先不决定。',
      prompt: '帮我定个今晚的关机时间',
      confidence: confOf([night])
    };
  }

  /* ⑥ 想买 + 预算 → 预算内的挑法，别推荐超出他承受范围的 */
  if (intent.key === 'buy' && budget) {
    return {
      key: 'budget-pick', intent: 'buy', dim: 'finance',
      title: '按你的预算挑',
      why: whyOf(['想买', budget.title]),
      lead: `你说过「${budget.title}」，那就先把超出这个数的全划掉，省得看完更想要。`,
      items: [
        { t: '先定上限，再看东西', d: '按你说的价位往下留一成余地' },
        { t: '只比同价位里的三件', d: '多看只会更乱，三件足够分出高下' },
        { t: '先找能退的', d: '不确定的先买能退的，用两天再决定' }
      ],
      care: care || '先砍到三件再比，选项太多只会更乱。',
      prompt: '按我的预算，给我几个这个价位里靠谱的选择',
      confidence: confOf([budget])
    };
  }

  /* ⑦ 身体不舒服 + 作息 → 降载，不是开药 */
  if (intent.key === 'body' && night) {
    return {
      key: 'body-load', intent: 'body', dim: 'health',
      title: '今天降一档',
      why: whyOf(['身体不舒服', night.title]),
      sayWhy: `你${night.title}，身体已经在抗议了——`,
      lead: `你${night.title}。今天别按满负荷排。`,
      items: [
        { t: '今天只留一件必须做的', d: '其余全部推到明天，推不掉的降级成"能看就行"' },
        { t: '每小时起身两分钟', d: '倒水、走到窗边，比硬撑有用' },
        { t: '晚上十一点前躺下', d: '不是"早点睡"，是定个点' }
      ],
      care: '这不是懒，是该给身体让一步。',
      prompt: '帮我把今天的事砍到只剩一件',
      confidence: confOf([night])
    };
  }

  /* ⑧ 卡住 + 手里有份要交的东西 → 直接给"今天只做这一步" */
  if (intent.key === 'stuck' || intent.key === 'comfort') {
    const m = text.match(/([\u4e00-\u9fa5A-Za-z]{2,10})?(?:写不出|卡住|做不完|搞不定|开不了头)/);
    const thing = (m && m[1]) || (/报告|论文|方案|PPT|ppt|作业|稿子|总结/.exec(text) || [])[0] || '';
    if (thing && thing.length >= 2) {
      return {
        key: 'stuck-first-step', intent: intent.key, dim: 'identity',
        title: `「${thing}」先起个头`,
        why: whyOf([intent.name, thing]),
        sayWhy: '',
        lead: `卡在「${thing}」上，多半不是不会，是开头那句没落地。今晚只做一步。`,
        items: [
          { t: '先写三行字，不管好坏', d: '写不出就写"这一段要说明什么"，写完就停' },
          { t: '把要求抄一遍', d: '要交什么、给谁、多长——抄完通常就知道缺哪块' },
          { t: '二十分钟计时', d: '响铃就停，做完这一格就算过关' }
        ],
        care: '开不了头的时候，别想整篇，只想第一句。',
        prompt: `帮我把「${thing}」拆成今天能做完的一步`,
        confidence: 0.62
      };
    }
  }

  /* ⑨ 想买但档案里没提过预算 → 给挑法，别装懂他的价位 */
  if (intent.key === 'buy') {
    return {
      key: 'buy-how', intent: 'buy', dim: 'finance', weak: true,
      title: '先砍到三件再比',
      why: whyOf(['想买', budget ? budget.title : '']),
      sayWhy: '',
      lead: '挑东西最费神的不是比参数，是把选项砍到三个以内。',
      items: [
        { t: '先定上限', d: '写下这次最多花多少，超的直接不看' },
        { t: '只留三件', d: '同价位里挑三件，参数表并排放' },
        { t: '看退货条款', d: '拿不准就选能退的，用两天再定' }
      ],
      care: care || '先砍到三件再比，选项太多只会更乱。',
      prompt: '帮我按预算挑三个，列成一张对比表',
      confidence: 0.55
    };
  }

  /* ⑩ 身体不舒服但档案里没有作息 → 通用的"今天降一档" */
  if (intent.key === 'body') {
    return {
      key: 'body-generic', intent: 'body', dim: 'health', weak: true,
      title: '今天降一档',
      why: whyOf(['身体不舒服']),
      sayWhy: '',
      lead: '身体已经在说话了，今天别按满负荷排。',
      items: [
        { t: '只留一件必须做的', d: '其余推到明天，推不掉的降级成"能看就行"' },
        { t: '每小时起身两分钟', d: '倒水、走到窗边，比硬撑有用' },
        { t: '今晚提前半小时躺下', d: '只提前半小时，调太多反而睡不着' }
      ],
      care: care || '这不是懒，是该给身体让一步。',
      prompt: '帮我把今天的事砍到只剩一件',
      confidence: 0.5
    };
  }

  /* ⑧ 有城市 + 想放松/闷 → 出门走一圈 */
  if (city && intent.key === 'relax') {
    const area = AREAS[city.name] && AREAS[city.name].walk;
    if (area) {
      return {
        key: 'city-walk', intent: 'relax', dim: 'location',
        title: `${city.name}·走一圈`,
        why: whyOf(['想透口气', city.name]),
        lead: '不用安排一整天，出门走四十分钟就够。',
        items: area.slice(0, 3).map(x => {
          const i = x.indexOf('：');
          return i > 0 ? { t: x.slice(0, i), d: x.slice(i + 1) } : { t: x, d: '' };
        }),
        care: '',
        prompt: '按我所在的城市，给我几个能走一圈的地方',
        confidence: confOf([city])
      };
    }
  }

  return null;
}

const NEED_HINT = /想|没|累|烦|闷|睡|吃|饿|买|卡|空|慌|怕|愁/;
const HINT_DIMS = ['interest', 'finance', 'location', 'identity'];

async function hintsFor(state, opt) {
  const o = opt || {};
  const text = String(o.text || '').trim();
  const mood = o.mood || null;
  if (!text || text.length > 80 || !llm.available()) return null;
  if (mood && mood.crisis && mood.crisis.hit) return null;
  if (require('./ask').isQuestion(text) || agenda.wantsReminder(text)) return null;
  if (!((mood && mood.hit && !mood.positive) || NEED_HINT.test(text))) return null;
  const pushed = build(state, o);
  if (pushed && pushed.key !== 'taste-how') return null;

  const pool = ((state && state.clues) || [])
    .filter(c => c && c.id && !c.supersededAt && HINT_DIMS.includes(c.dim))
    .sort((a, b) => (b.confidence || 0) - (a.confidence || 0))
    .slice(0, 12);
  const sys = `下面是用户说的一句话，和他档案里的几条线索。请判断三件事，只能从给定的清单里选，拿不准就给 none / null。
1. intent：这句话想要什么。可选：${INTENTS.map(it => it.key + '（' + it.name + '）').join('、')}、none。
2. taste：线索里有没有说他爱吃哪一类口味。可选：${TASTES.map(x => x.key + '（' + x.name + '）').join('、')}。要同时给出依据的线索 id。
3. city：线索里有没有说他在哪座城市。可选：${CITY_NAMES.join('、')}。要同时给出依据的线索 id。
不要凭空猜：线索里没写的，就给 null。

线索：
${pool.length ? pool.map(c => c.id + '｜' + c.title + (c.detail ? '：' + String(c.detail).slice(0, 20) : '')).join('\n') : '（没有）'}

只输出 JSON：{"intent":"<key 或 none>","taste":{"key":"<key>","clue":"<线索id>"} 或 null,"city":{"name":"<城市>","clue":"<线索id>"} 或 null}`;

  let raw;
  try {
    raw = await llm.chat(
      [{ role: 'system', content: sys }, { role: 'user', content: text }],
      { json: true, temperature: 0, maxTokens: 120, timeout: o.timeout || 2500, fast: true }
    );
  } catch (e) {
    return null;
  }
  const j = llm.parseJSON(raw);
  if (!j || typeof j !== 'object') return null;

  const out = {};
  if (typeof j.intent === 'string' && INTENTS.some(it => it.key === j.intent)) out.intent = j.intent;
  const t = j.taste;
  if (t && TASTES.some(x => x.key === t.key) && pool.some(c => c.id === t.clue)) {
    out.taste = { key: t.key, clueId: t.clue };
  }
  const c = j.city;
  if (c && CITY_NAMES.includes(c.name) && pool.some(p => p.id === c.clue)) {
    out.city = { name: c.name, clueId: c.clue };
  }
  return Object.keys(out).length ? out : null;
}

/* ─────────────── 怎么说 ─────────────── */

/** 递东西那一句的引子：不同的事，说法不一样，别一律"我挑的是这几处" */
const PICK_LINE = {
  'taste-place': '这几处现在就能去：',
  'taste-area': '这几处现在就能去：',
  'taste-how': '挑的时候按这三条：',
  'city-quiet': '能待着的地方：',
  'city-walk': '能走一圈的地方：',
  'sleep-loop': '今晚就做这三步：',
  'task-first-step': '今晚只做这一步：',
  'stuck-first-step': '现在就做这三步：',
  'night-close': '今晚就照这个来：',
  'budget-pick': '挑的时候按这三条：',
  'buy-how': '挑的时候按这三条：',
  'body-load': '今天就按这个来：',
  'body-generic': '今天就按这个来：'
};

/** 本地引擎的一段话：先接住人，再把东西递过去，最后留一句可点的下一步 */
function line(hit, opt) {
  if (!hit) return '';
  const tone = (opt && opt.tone) || {};
  const brief = tone.id === 'concise';
  const out = [];
  if (hit.care) out.push(hit.care);
  /*
   * 简洁那档不给的就是"铺垫"：intro、closing、邀约。
   * 但东西不能少——他要的是"真给了什么"，不是"话说得短"。
   */
  if (hit.lead && !brief) out.push(hit.lead);
  const top = (hit.items || []).slice(0, 3);
  if (top.length) {
    const head = hit.sayWhy || '';
    out.push(head + (hit.pickLine || PICK_LINE[hit.key] || '这几步现在就能做：'));
    for (const it of top) {
      out.push('· ' + it.t + (it.d ? '：' + it.d : ''));
    }
  }
  if (!brief && hit.closing) out.push(hit.closing);
  if (hit.prompt && !brief) out.push('要更细的，我可以按你现在的距离再挑一遍。');
  return out.join('\n');
}

/**
 * 给提示词的一段。
 * 关键是把"别问"写死：城市、口味都在档案里，再问一遍就是没听人说话。
 */
function block(hit) {
  if (!hit) return '';
  const items = (hit.items || []).slice(0, 3)
    .map(it => '- ' + it.t + (it.d ? '：' + it.d : '')).join('\n');
  return [
    '【这一轮有人情味的东西已经备好了】',
    `他这句要的是「${hit.intent === 'comfort' ? '被接住' : hit.title}」，档案里能接上的是：${hit.why}。`,
    '所以这一轮：',
    '1. 先用一句人话接住他（不要开药方、不要列五条建议、不要说"我理解你的感受"这种空话），',
    '2. 再把下面这几样直接递上去——挑 2 到 3 条说，带上地点和人均，别全列、别编号成清单，',
    '3. 不要问"你在哪个城市"、不要问"你想吃什么"：这些档案里已经有了，再问就是没在听。',
    '可以直接用的东西：',
    items,
    hit.care ? `接住他的那一句，方向是：${hit.care}` : '',
    /*
     * 推送链：递完这一件，还想接着问下一件。
     * 只能问一句、只问一件事——把"我还能给你 A、B、C"列出来，
     * 等于把挑的活又推回给他了，那不叫推送。
     */
    hit.ask
      ? `4. 最后只用一句话追问下一件：「${hit.ask}」——只问这一件，别把还能给的东西列成菜单。`
      : '',
    '整段话别超过六行。他要的是"有人接住了，而且真给了东西"，不是一份攻略。'
  ].filter(Boolean).join('\n');
}

/** 给前端的卡片 */
function card(hit) {
  if (!hit) return null;
  return {
    key: hit.key,
    title: hit.title,
    why: hit.why,
    lead: hit.lead || '',
    care: hit.care || '',
    dim: hit.dim || 'interest',
    items: (hit.items || []).slice(0, 3),
    prompt: hit.prompt || '',
    // 推送链追问的下一件：前端愿意就把这句摆在卡片底下，不愿意也不影响
    ask: hit.ask || ''
  };
}

module.exports = {
  build, intentOf, line, block, card, hintsFor,
  tasteOf, cityOf, nightOf, budgetOf, soonTask,
  INTENTS, TASTES, AREAS, CITY_NAMES, MOOD_LEAD
};
