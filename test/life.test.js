'use strict';
/**
 * 娱乐与生活类的站：Steam、网易云音乐、QQ音乐、豆瓣。
 *
 * 他问"Steam上黑神话多少钱""网易云搜一下晴天""《三体》评分多少"，
 * 以前这些只能丢给通用引擎——搜回来的是别人转述的页面，价格、评分、发售日全是旧的。
 * 现在这四家都真进站：Steam 商店接口、网易云搜索接口、QQ音乐搜索接口、豆瓣联想 + 条目摘要。
 *
 * 两条边界写死在这里：
 *   Steam 的公开接口只按英文标题索引，中文名搜不到就照实说，不许编"这游戏不存在"；
 *   网易云搜"晴天"，前几条常是翻唱——按"标题是不是就是这个词"排一下，别让括号版挡在最前面。
 */
const fs = require('fs');
const path = require('path');

const sites = require('../lib/sites');
const need = require('../lib/need');
const web = require('../lib/web');
const tools = require('../lib/tools');
const agent = require('../lib/agent');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
}
function eq(name, got, want) { ok(name + '（得到 ' + JSON.stringify(got) + '）', got === want, got); }

function resp(text, opt) {
  const o = opt || {};
  return {
    ok: o.status ? o.status < 400 : true,
    status: o.status || 200,
    headers: { getSetCookie: () => o.cookies || [] },
    text: async () => text
  };
}
const json = obj => resp(JSON.stringify(obj));

async function main() {
  /* ① 认站：名字、缩写、俚语、网址 */
  const D = [
    ['Steam上星露谷多少钱', 'steam'],
    ['steam 这个游戏打折了吗', 'steam'],
    ['蒸汽平台上有没有', 'steam'],
    ['网易云上搜一下晴天', 'netease'],
    ['网抑云有没有这首歌', 'netease'],
    ['QQ音乐有这首歌吗', 'qqmusic'],
    ['Q音上搜一下周杰伦', 'qqmusic'],
    ['豆瓣上《三体》评分多少', 'douban'],
    ['豆瓣电影里有没有这个', 'douban'],
    ['打开 https://store.steampowered.com/app/413150', 'steam'],
    ['这个 https://music.163.com/song?id=1 听一下', 'netease'],
    ['https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV', 'qqmusic'],
    ['https://movie.douban.com/subject/26266893/', 'douban']
  ];
  for (const [t, id] of D) {
    const d = sites.detect(t);
    eq('认得出「' + t + '」是 ' + id, d && d.id, id);
  }
  ok('"这个游戏多少钱"不会被认成某个站', sites.detect('这个游戏多少钱') === null);

  /* ② 洗搜索词：站名、价格/评分这些"要什么"的词都得摘掉 */
  eq('Steam：站名和"多少钱"都摘',
    sites.toQuery(sites.byId('steam'), 'Steam上星露谷物语多少钱'), '星露谷物语');
  eq('网易云：书名号和"谁唱的"都摘',
    sites.toQuery(sites.byId('netease'), '网易云上《晴天》是谁唱的'), '晴天');
  eq('豆瓣："评分多少"不留进搜索词',
    sites.toQuery(sites.byId('douban'), '豆瓣上《三体》评分多少'), '三体');
  eq('QQ音乐：只剩歌名',
    sites.toQuery(sites.byId('qqmusic'), 'QQ音乐里搜一下晴天'), '晴天');

  /* ③ 没点名站，但问的就是那一类 */
  const g1 = sites.guess('《三体》评分多少');
  ok('《三体》评分 → 豆瓣', g1 && g1.site.id === 'douban', g1 && g1.site.id);
  eq('猜站时搜索词用书名号里的名字', g1 && g1.query, '三体');
  const g2 = sites.guess('《黑神话：悟空》什么时候发售');
  ok('《黑神话》发售 → Steam', g2 && g2.site.id === 'steam', g2 && g2.site.id);
  const g3 = sites.guess('《晴天》是谁唱的');
  ok('《晴天》谁唱的 → 网易云', g3 && g3.site.id === 'netease', g3 && g3.site.id);
  ok('没问句只是在说读后感 → 不猜站', sites.guess('《三体》这本书我读完了') === null);
  ok('没有具体名字 → 不猜站', sites.guess('这个游戏多少钱') === null);
  ok('有名字但没类别词 → 不猜站', sites.guess('《某个东西》怎么办') === null);

  /* ④ Steam 的价格与条目 */
  eq('打折：原价与折扣都写出来', sites.steamPrice({ currency: 'CNY', initial: 9200, final: 2300 }), '¥23（原价 ¥92，-75%）');
  eq('原价：只写一个价', sites.steamPrice({ currency: 'CNY', initial: 26800, final: 26800 }), '¥268');
  eq('免费游戏', sites.steamPrice({ currency: 'CNY', initial: 0, final: 0 }), '免费');
  eq('外币跟着币种走', sites.steamPrice({ currency: 'USD', initial: 1999, final: 999 }), '$9.99（原价 $19.99，-50%）');

  const st = sites.steamItems({
    total: 2,
    items: [
      {
        type: 'app', name: '黑神话：悟空', id: 2358720,
        price: { currency: 'CNY', initial: 26800, final: 26800 },
        metascore: '81', platforms: { windows: true, mac: false, linux: false }
      },
      { type: 'package', name: '黑神话：悟空 豪华版', id: 999, price: null, platforms: { windows: true } }
    ]
  }, '黑神话', 5);
  eq('Steam：两条都留着', st.length, 2);
  eq('Steam：名字原样保留（带冒号）', st[0].title, '黑神话：悟空');
  ok('Steam：链接是 /app/id/', st[0].url === 'https://store.steampowered.com/app/2358720/');
  ok('Steam：价格和媒体评分进摘要', /¥268/.test(st[0].snippet) && /81/.test(st[0].snippet));
  ok('Steam：捆绑包标成捆绑包', st[1].kind === '捆绑包');

  /* ⑤ 网易云：歌、歌手、类型选择 */
  const ns = sites.neteaseItems({
    result: {
      songs: [
        { id: 1, name: '晴天 (女声版)', ar: [{ name: 'GYBeat' }], al: { name: '晴天 (女声版)' }, dt: 269000 },
        { id: 2, name: '晴天', ar: [{ name: '周杰伦' }], al: { name: '叶惠美' }, dt: 269000 },
        { id: 3, name: '完全无关', ar: [{ name: '某人' }], al: { name: '别的' }, dt: 100000 }
      ]
    }
  }, 1, '晴天');
  eq('网易云：不沾边的丢掉', ns.length, 2);
  eq('网易云：不带括号的版本排前面', ns[0].title, '歌曲：晴天 — 周杰伦');
  ok('网易云：歌手和专辑都在', /周杰伦/.test(ns[0].title) && /叶惠美/.test(ns[0].snippet));
  ok('网易云：时长写成 4:29', /4:29/.test(ns[0].snippet));
  ok('网易云：链接是 /song?id=', ns[0].url === 'https://music.163.com/song?id=2');

  const na = sites.neteaseItems({
    result: { artists: [{ id: 6452, name: '周杰伦', alias: ['Jay Chou', '周董'], musicSize: 591, albumSize: 46 }] }
  }, 100, '周杰伦');
  eq('网易云：歌手搜得到', na.length, 1);
  ok('网易云：歌手卡片带别名和作品数', /Jay Chou/.test(na[0].snippet) && /591/.test(na[0].snippet));
  ok('网易云：歌手链接是 /artist?id=', na[0].url === 'https://music.163.com/artist?id=6452');

  const nt = sites.neteaseTypes('晴天');
  ok('搜歌名：歌 + 歌手都翻', nt.includes(1) && nt.includes(100), nt);
  ok('说了"歌手"：一定翻歌手', sites.neteaseTypes('这个歌手').includes(100));
  ok('说了"歌单"：翻歌单', sites.neteaseTypes('有没有歌单').includes(1000));
  ok('说了"专辑"：翻专辑', sites.neteaseTypes('这张专辑').includes(10));

  /* ⑥ QQ音乐 */
  const qq = sites.qqItems({
    code: 0,
    data: {
      song: {
        list: [
          { songname: '晴天', singer: [{ name: '周杰伦' }], albumname: '叶惠美', songmid: '0039', interval: 269 },
          { songname: '不相干', singer: [{ name: '别人' }], albumname: '别的', songmid: '0040', interval: 100 }
        ]
      }
    }
  }, '晴天');
  eq('QQ音乐：只留对得上的', qq.length, 1);
  ok('QQ音乐：歌手用 / 连起来', /周杰伦/.test(qq[0].title));
  ok('QQ音乐：链接是 songDetail/mid', qq[0].url === 'https://y.qq.com/n/ryqq/songDetail/0039');
  ok('QQ音乐：专辑和时长都写上', /叶惠美/.test(qq[0].snippet) && /4:29/.test(qq[0].snippet));

  /* ⑦ 豆瓣：影/书/乐一起问，完全同名的排前面 */
  const db = [].concat(
    sites.doubanItems([
      { title: '流浪地球3(上)', url: 'https://movie.douban.com/subject/36212391/?suggest=x', year: '2027', type: 'movie' },
      { title: '流浪地球', url: 'https://movie.douban.com/subject/26266893/?suggest=x', year: '2019', type: 'movie' }
    ], '影视', '流浪地球'),
    sites.doubanItems([
      { title: '流浪地球', url: 'https://book.douban.com/subject/26807573/', year: '2016', author_name: '刘慈欣', type: 'b' }
    ], '书', '流浪地球')
  );
  eq('豆瓣：影和书都收', db.length, 3);
  ok('豆瓣：链接里的 ?suggest 摘掉', db[0].url === 'https://movie.douban.com/subject/36212391/');
  db.sort((a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0));
  ok('豆瓣：完全同名的排前面', db[0].exact === true && db[0].title === '流浪地球');
  ok('豆瓣：书名带作者', /刘慈欣/.test(db.find(x => x.kind === '书').snippet));

  /* ⑧ 端到端：Steam（打桩） */
  let steamCalls = 0;
  sites._setFetch(async (url) => {
    if (/api\/storesearch/.test(url)) {
      steamCalls++;
      const term = decodeURIComponent((url.match(/term=([^&]+)/) || [])[1] || '');
      if (term !== 'Hades') return json({ total: 0, items: [] });
      return json({
        total: 1,
        items: [{
          type: 'app', name: 'Hades', id: 1145360,
          price: { currency: 'CNY', initial: 9200, final: 2300 },
          metascore: '93', platforms: { windows: true, mac: true, linux: false }
        }]
      });
    }
    return resp('', { status: 404 });
  });
  const s1 = await sites.search('steam', 'Hades', { limit: 3 });
  eq('Steam：只问一次商店接口（不为一句话多跑几趟）', steamCalls, 1);
  ok('Steam：价格带折扣', /¥23（原价 ¥92，-75%）/.test(s1.results[0].snippet));
  eq('Steam：说清翻的是游戏', s1.scanned, '游戏、捆绑包');
  ok('Steam：给得出商店搜索页', /store\.steampowered\.com\/search\/\?term=Hades/.test(s1.url));

  const s2 = await sites.search('steam', 'Stardew Valley', { limit: 3 });
  ok('Steam：接口通了但没这条，照实说没有', s2.results.length === 0 && !s2.blocked);

  /* 中文名整串对不上（标题里带冒号）：拿前三个字再问一次 */
  const tries = [];
  sites._setFetch(async (url) => {
    if (/api\/storesearch/.test(url)) {
      const term = decodeURIComponent((url.match(/term=([^&]+)/) || [])[1] || '');
      tries.push(term);
      if (term === '黑神话') {
        return json({ total: 1, items: [{ type: 'app', name: '黑神话：悟空', id: 2358720, price: { currency: 'CNY', initial: 26800, final: 26800 }, platforms: { windows: true } }] });
      }
      return json({ total: 0, items: [] });
    }
    return resp('', { status: 404 });
  });
  const s4 = await sites.search('steam', '黑神话悟空', { limit: 3 });
  eq('Steam：整串搜不到时退一个短前缀', s4.results.length, 1);
  ok('Steam：前缀确实只用三个字', tries.includes('黑神话'), tries);
  ok('Steam：说明是拿前缀搜到的', /用「黑神话」搜到的/.test(s4.note), s4.note);

  /* ⑨ 端到端：网易云（打桩） */
  const seenTypes = [];
  sites._setFetch(async (url) => {
    if (/cloudsearch\/pc/.test(url)) {
      const ty = (url.match(/type=(\d+)/) || [])[1];
      seenTypes.push(ty);
      if (ty === '1') {
        return json({
          result: {
            songs: [{
              id: 2, name: '晴天', ar: [{ name: '周杰伦' }], al: { name: '叶惠美' }, dt: 269000
            }]
          }
        });
      }
      return json({ result: { artists: [] } });
    }
    return resp('', { status: 404 });
  });
  const n1 = await sites.search('netease', '晴天', { limit: 3 });
  ok('网易云：歌名同时翻了歌和歌手', seenTypes.includes('1') && seenTypes.includes('100'), seenTypes);
  eq('网易云：拿到那首歌', n1.results.length, 1);
  ok('网易云：说清翻的是哪几类', n1.scanned === '歌曲、歌手、专辑、歌单');

  /* ⑩ 端到端：豆瓣（打桩，带评分） */
  sites._setFetch(async (url) => {
    if (/movie\.douban\.com\/j\/subject_suggest/.test(url)) {
      return json([{ title: '流浪地球', url: 'https://movie.douban.com/subject/26266893/', year: '2019', type: 'movie' }]);
    }
    if (/book\.douban\.com\/j\/subject_suggest/.test(url)) return json([]);
    if (/music\.douban\.com\/j\/subject_suggest/.test(url)) return json([]);
    if (/subject_abstract/.test(url)) return json({ r: 0, subject: { rate: '7.9', title: '流浪地球' } });
    return resp('', { status: 404 });
  });
  const d1 = await sites.search('douban', '流浪地球', { limit: 3 });
  eq('豆瓣：拿到条目', d1.results.length, 1);
  ok('豆瓣：评分进了摘要', /评分 7\.9/.test(d1.results[0].snippet));
  ok('豆瓣：只有影视有分时明说，别把分安到书上', d1.results.length === 1 && !/只有影视/.test(d1.note || ''));

  /* ⑩b 影视有分、书没分：说明要挑明，免得模型把剧集的分安到书上 */
  sites._setFetch(async (url) => {
    if (/movie\.douban\.com\/j\/subject_suggest/.test(url)) {
      return json([{ title: '三体', url: 'https://movie.douban.com/subject/26647087/', year: '2023', type: 'movie' }]);
    }
    if (/book\.douban\.com\/j\/subject_suggest/.test(url)) {
      return json([{ title: '三体', url: 'https://book.douban.com/subject/2567698/', year: '2008', author_name: '刘慈欣', type: 'b' }]);
    }
    if (/music\.douban\.com\/j\/subject_suggest/.test(url)) return json([]);
    if (/subject_abstract/.test(url)) return json({ r: 0, subject: { rate: '8.8' } });
    return resp('', { status: 404 });
  });
  const d2 = await sites.search('douban', '三体', { limit: 5 });
  eq('豆瓣：影视与书都在', d2.results.length, 2);
  ok('豆瓣：说明只有影视有分', /只有影视条目能取到豆瓣评分/.test(d2.note), d2.note);

  /* ⑪ 站里没连上：不许假装搜过，但入口照给 */
  sites._setFetch(async (url) => {
    if (/steampowered/.test(url)) return resp('', { status: 503 });
    return resp('', { status: 404 });
  });
  const s3 = await sites.search('steam', 'Hades', { limit: 3 });
  ok('Steam：整段不通时标出来', s3.blocked === true || s3.results.length === 0);
  ok('Steam：不通也有搜索入口', /store\.steampowered\.com\/search/.test(s3.url));

  /* ⑫ web 层认得这四个站 */
  sites._setFetch(async (url) => {
    if (/api\/storesearch/.test(url)) {
      return json({ total: 1, items: [{ type: 'app', name: 'Hades', id: 1145360, price: { currency: 'CNY', initial: 9200, final: 9200 }, platforms: { windows: true } }] });
    }
    return resp('', { status: 404 });
  });
  const w1 = await web.search('Steam 上的 Hades', { site: 'steam', limit: 3 });
  ok('web：给了 site 就走站内', w1.provider === 'Steam站内');
  ok('web：结果带着站点名', w1.siteName === 'Steam');
  eq('web：站名从查询词里摘掉', w1.query, 'Hades');

  /* ⑬ need：点了名、或者说的是那一类，都算"必须查" */
  const c1 = need.outside('Steam上星露谷多少钱');
  ok('need：Steam → high + site', c1.level === 'high' && c1.site === 'steam', c1);
  eq('need：站名不进搜索词', c1.query, '星露谷');
  const c2 = need.outside('网易云上搜一下晴天');
  ok('need：网易云 → high + site', c2.level === 'high' && c2.site === 'netease');
  const c3 = need.outside('《三体》评分多少');
  ok('need：没点名，但问的是豆瓣那一类', c3.level === 'high' && c3.site === 'douban', c3);
  eq('need：搜索词用书名号里的名字', c3.query, '三体');
  const c4 = need.outside('《黑神话：悟空》什么时候发售');
  ok('need：游戏的发售日 → Steam', c4.level === 'high' && c4.site === 'steam', c4);
  const c5 = need.outside('《晴天》是谁唱的');
  ok('need：谁唱的 → 网易云', c5.level === 'high' && c5.site === 'netease', c5);
  const c6 = need.outside('帮我记一下《三体》的评分');
  eq('need：记日程优先，别去搜', c6.level, 'no');
  const c7 = need.outside('《三体》这本书我读完了');
  eq('need：读后感不是要查', c7.level, 'no');

  /* ⑭ 工具层：站内搜的话要说得像"我进去看过" */
  sites._setFetch(async (url) => {
    if (/api\/storesearch/.test(url)) {
      return json({
        total: 1,
        items: [{
          type: 'app', name: 'Hades', id: 1145360,
          price: { currency: 'CNY', initial: 9200, final: 2300 },
          platforms: { windows: true }
        }]
      });
    }
    return resp('', { status: 404 });
  });
  const tr = await tools.byName.get('web_search').run({ query: 'Steam 上的 Hades', auto: false });
  ok('工具：摘要里带站名', /「Steam」/.test(tr.summary), tr.summary);
  ok('工具：模型能看见价格', /¥23/.test(tr.model));
  ok('工具：给得出商店搜索页', /store\.steampowered\.com\/search/.test(tr.model));

  /* ⑮ 规则路由也带 site */
  const rp = agent.route('《黑神话：悟空》什么时候发售');
  const hit = rp.find(x => x.name === 'web_search');
  ok('规则路由：带上了 Steam', !!hit && hit.args.site === 'steam', rp);
  ok('规则路由：搜索词里没有"什么时候发售"', !!hit && !/发售/.test(hit.args.query), hit && hit.args);

  /* ⑯ 接线守卫 */
  const T = fs.readFileSync(path.join(__dirname, '..', 'lib', 'tools.js'), 'utf8');
  const N = fs.readFileSync(path.join(__dirname, '..', 'lib', 'need.js'), 'utf8');
  const P = fs.readFileSync(path.join(__dirname, '..', 'lib', 'prompts.js'), 'utf8');
  const S = fs.readFileSync(path.join(__dirname, '..', 'lib', 'sites.js'), 'utf8');
  ok('工具参数里列了这四个站', /steam\/netease\/qqmusic\/douban/.test(T));
  ok('工具会用猜站兜底', /sites\.guess\(q\)/.test(T));
  ok('need 会猜站', /sites\.guess\(t\)/.test(N));
  ok('提示词写了 Steam 只认英文标题', /Steam 的公开接口只认英文标题/.test(P));
  ok('提示词写了网易云/豆瓣/QQ音乐', /网易云音乐/.test(P) && /豆瓣（电影/.test(P));
  ok('站点表里四个站都在', ['steam', 'netease', 'qqmusic', 'douban'].every(id => sites.sites.some(x => x.id === id)));
  ok('Steam 有公开网页退路', /bingHost\('store\.steampowered\.com'/.test(S));

  sites._setFetch(null);
  sites._resetCookie();
  sites._resetSo();
}

main()
  .then(() => console.log('\n' + (fail ? '✗' : '✓') + ' 娱乐与生活：' + pass + ' 项通过，' + fail + ' 项失败'))
  .catch(e => { console.log('✗ 跑崩了：' + (e && e.stack || e)); process.exit(1); })
  .then(() => process.exit(fail ? 1 : 0));
