'use strict';
/**
 * 站内搜：他说"去 B站 搜""知乎上有没有""微博有这个号吗"
 *
 * 真问题（截图）：
 *   他让 Sherlot 去 B 站找一个号，回来一句「B站没搜到 Virt_Paradise，一个结果都没有」；
 *   他说"不对啊，B站有这个号啊"，再搜一遍还是那句，最后干脆说
 *   「工具只能摸到公开可查的，B站站内搜我够不到，你把直接链接或者 UID 给我」。
 *   他要的是"你进去看一眼"，不是"我进不去"。
 *
 * 现在：lib/sites.js 真进站——
 *   B站走站内接口（UP主/视频/专栏/直播）；微博走站内用户搜索；
 *   知乎/贴吧/小红书/抖音/GitHub 借站内语法；百度自家要验证码就明说换了谁。
 *   站里返回的东西名字里没有他给的那个词，一律不算数（B站对任何词都能返回 20 条）。
 *   一条没有就换写法、退一步列相近的，并把站内搜索页给他。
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
  /* ① 认站 */
  const D = [
    ['去B站搜一下 Virt_Paradise', 'bilibili'],
    ['哔哩哔哩有这个号吗', 'bilibili'],
    ['bilibili 上这个 UP 主', 'bilibili'],
    ['微博上有这个账号吗', 'weibo'],
    ['知乎上怎么看 Minecraft 服务器', 'zhihu'],
    ['百度贴吧里有人提过吗', 'tieba'],
    ['小红书搜一下露营', 'xiaohongshu'],
    ['抖音上这个号', 'douyin'],
    ['github 上有这个库吗', 'github'],
    ['打开 https://space.bilibili.com/123 看看', 'bilibili'],
    ['在 example.com 上搜一下', 'example.com']
  ];
  for (const [t, id] of D) {
    const d = sites.detect(t);
    eq('认得出「' + t + '」是 ' + id, d && d.id, id);
  }
  ok('"上海服务器推荐"不会被认成站', sites.detect('上海服务器推荐') === null);
  ok('"在线客服系统"不会被认成站', sites.detect('在线客服系统') === null);
  ok('"百度贴吧"认成贴吧，不是百度', sites.detect('百度贴吧').id === 'tieba');

  /* ② 洗搜索词 */
  eq('站名、"搜一下"都摘掉', sites.toQuery(sites.byId('bilibili'), '去B站搜一下 Virt_Paradise'), 'Virt_Paradise');
  eq('"知乎上怎么看"只剩要搜的东西', sites.toQuery(sites.byId('zhihu'), '知乎上怎么看 Minecraft 服务器'), 'Minecraft 服务器');
  eq('"小红书搜一下露营"', sites.toQuery(sites.byId('xiaohongshu'), '小红书搜一下露营'), '露营');
  eq('"百度贴吧"整块摘，不留一个"百度"', sites.toQuery(sites.byId('tieba'), '百度贴吧里有人提过吗'), '');
  eq('"上海"的头一个字不许被当成"上"摘掉', sites.toQuery(sites.byId('zhihu'), '上海服务器'), '上海服务器');
  eq('"在线"不许被摘成"线"', sites.toQuery(sites.byId('douyin'), '在线客服'), '在线客服');
  eq('没说要搜什么就返回空', sites.toQuery(sites.byId('bilibili'), 'B站有这个号啊'), '');

  /* ③ 从上一轮里把那个名字捞出来 */
  eq('上一句里的 Virt_Paradise',
    sites.contextQuery('B站有这个号', 'B站没搜到 Virt_Paradise，一个结果都没有'), 'Virt_Paradise');
  eq('书名号优先',
    sites.contextQuery('这个不是舞台剧吧', '《Unstable Universe》今晚看不了，那是舞台剧'), 'Unstable Universe');
  eq('上一句没有名字就空着', sites.contextQuery('B站有这个号', '嗯，我这边没那条'), '');
  eq('上一句只有链接时不拿域名当名字',
    sites.contextQuery('B站有这个号', '看这里 https://space.bilibili.com/546195'), '');

  /* ④ 名字比对：下划线/空格/大小写算同一个 */
  ok('Virt_Paradise = virt paradise', sites.sameName('Virt_Paradise', 'virt paradise'));
  ok('Virt_Paradise = VirtParadise', sites.sameName('Virt_Paradise', 'VirtParadise'));
  ok('Virt ≠ Virt_Paradise', !sites.sameName('Virt', 'Virt_Paradise'));
  eq('三种写法都会试', sites.variantsOf('Virt_Paradise').length, 3);
  ok('变体里有带空格的', sites.variantsOf('Virt_Paradise').includes('Virt Paradise'));

  /* ⑤ B 站结果的解析：不沾边的视频必须丢掉 */
  const uj = {
    code: 0,
    data: {
      result: [
        { uname: '老番茄', mid: 546195, fans: 20903841, usign: '新浪微博：_老番茄_' },
        { uname: 'PPOMO老番茄', mid: 609013982, fans: 96813, usign: '' },
        { uname: '完全无关的号', mid: 1, fans: 3, usign: '' }
      ]
    }
  };
  const us = sites.biliUsers(uj, '老番茄');
  eq('只留名字里带关键词的', us.length, 2);
  ok('名字完全对得上的标 exact', us[0].exact === true);
  ok('主页链接是 space.bilibili.com/mid', us[0].url === 'https://space.bilibili.com/546195');

  const vj = {
    code: 0,
    data: {
      result: [
        { title: '<em class="keyword">Virt</em>_Paradise 开服实况', author: '某人', bvid: 'BV1aa', description: 'Minecraft 服务器' },
        { title: '【VAM Virt a Mate】模拟人', author: '四川风景', bvid: 'BV1bb', description: '无关' }
      ]
    }
  };
  const vs = sites.biliVideos(vj, 'Virt_Paradise');
  eq('视频也只留标题/简介里真有的', vs.length, 1);
  ok('视频链接是 /video/BV…', vs[0].url === 'https://www.bilibili.com/video/BV1aa');
  ok('标题里的高亮标签被摘掉', !/<em/.test(vs[0].title));

  // 中文短语放宽到二字覆盖：标题里夹着版本号也认
  const cj = { code: 0, data: { result: [{ title: '我的世界 1.20 服务器搭建教程', author: 'A', bvid: 'BV1c' }] } };
  eq('中文短语：夹着"1.20"也留', sites.biliVideos(cj, '我的世界服务器').length, 1);
  // 英文名字收紧：不能靠一个 paradise 混过去
  const ej = { code: 0, data: { result: [{ title: '【Paradise】歌单', author: 'B', bvid: 'BV1e' }] } };
  eq('英文名字：只沾一个词不算', sites.biliVideos(ej, 'Virt_Paradise').length, 0);

  /* ⑥ 微博账号解析 */
  const wh = `
    <div class="card card-user-b s-brt1">
      <div class="avator"><a href="//weibo.com/u/3159686244"><img></a></div>
      <div class="info"><div><a href="//weibo.com/u/3159686244" class="name">籽岷</a></div>
      <p><span class="s-nobr">粉丝：97</span></p></div>
    </div>
    <div class="card card-user-b s-brt1">
      <a href="//weibo.com/u/999" class="name">完全无关</a>
    </div>`;
  const wu = sites.parseWeiboUsers(wh, '籽岷');
  eq('微博只留名字里带关键词的', wu.length, 1);
  ok('微博主页补上 https', wu[0].url === 'https://weibo.com/u/3159686244');
  ok('粉丝数进摘要', /粉丝 97/.test(wu[0].snippet));

  /* ⑦ 站内语法的解析：域名对不上就丢 */
  const so = `
    <li class="res-list"><h3 class="res-title"><a href="https://www.so.com/link?m=x"
      data-mdurl="https://www.zhihu.com/question/533109011">Minecraft 服务器怎么选 - 知乎</a></h3>
      <p class="res-desc">2024年7月18日 - 分享一下</p></li>
    <li class="res-list"><h3 class="res-title"><a href="https://www.so.com/link?m=y"
      data-mdurl="https://www.virtualbox.org/">Oracle VirtualBox</a></h3>
      <p class="res-desc">无关</p></li>`;
  const parsed = sites.parseSo(so, 'zhihu.com', 5);
  eq('只留这个站的结果', parsed.length, 1);
  ok('真网址取自 data-mdurl', parsed[0].url === 'https://www.zhihu.com/question/533109011');

  /* ⑦b GitHub：仓库和账号一起搜，名字对不上的丢掉 */
  const gh = sites.ghItems(
    { items: [
      { full_name: 'itzg/docker-minecraft-server', html_url: 'https://github.com/itzg/docker-minecraft-server', description: 'Minecraft server in docker', stargazers_count: 12000, language: 'Shell' },
      { full_name: 'someone/foo', html_url: 'https://github.com/someone/foo', description: 'unrelated' }
    ] },
    { items: [{ login: 'Minecraft', html_url: 'https://github.com/Minecraft' }] },
    'minecraft'
  );
  eq('GitHub：只留名字/简介里带关键词的', gh.length, 2);
  ok('GitHub：仓库带星数', /★ 12000/.test(gh[0].snippet));
  ok('GitHub：账号也认', gh.some(x => x.kind === '账号'));

  /* ⑧ 端到端：B 站（打桩，不真的出网） */
  const seen = [];
  sites._resetCookie();
  sites._setFetch(async (url) => {
    seen.push(url);
    if (/api\.bilibili\.com/.test(url)) {
      const kw = decodeURIComponent((url.match(/keyword=([^&]+)/) || [])[1] || '');
      const type = (url.match(/search_type=([a-z_]+)/) || [])[1];
      if (type === 'bili_user') {
        if (kw === 'Virt') {
          return json({ code: 0, data: { result: [{ uname: 'Virt-A-Mate玩家', mid: 1976373, fans: 2, usign: '做模组的' }] } });
        }
        return json({ code: 0, data: { result: [] } });
      }
      if (type === 'video') {
        return json({ code: 0, data: { result: [{ title: 'Virt 一个不相干的视频', author: '某人', bvid: 'BV1x', description: '无关' }] } });
      }
      return json({ code: 0, data: { result: [] } });
    }
    if (/bilibili\.com\/$/.test(url)) return resp('<html></html>', { cookies: ['buvid3=test'] });
    return resp('', { status: 404 });
  });

  const bb = await sites.search('bilibili', 'Virt_Paradise', { limit: 5 });
  eq('B 站：没有正好对上的，一条假结果都不给', bb.results.length, 0);
  ok('B 站：退一步给了相近账号', bb.near.length === 1 && /Virt/.test(bb.near[0].title));
  ok('B 站：说明写清"没有正好这个名字"', /没有正好叫这个名字/.test(bb.note));
  eq('B 站：说清翻的是哪几类', bb.scanned, 'UP主、视频、专栏、直播');
  ok('B 站：始终给得出站内搜索页', bb.url === 'https://search.bilibili.com/all?keyword=Virt_Paradise');
  ok('B 站：真去要了 cookie（否则 412）', seen.some(u => /bilibili\.com\/$/.test(u)));

  const exact = await sites.search('bilibili', '老番茄', { limit: 5 });
  ok('打桩里没有"老番茄"，但接口通了就不报错', exact.results.length === 0 && exact.blocked === false);

  /* ⑨ 站内语法被拦时的退路 */
  sites._resetSo();
  let bingHit = false;
  sites._setFetch(async (url) => {
    if (/so\.com/.test(url)) return resp('<html><title>访问异常页面</title>qcaptcha</html>');
    if (/bing\.com/.test(url)) {
      bingHit = true;
      return resp(`<li class="b_algo"><h2><a href="https://www.zhihu.com/question/1">Minecraft 服务器推荐 - 知乎</a></h2><p>摘要</p></li>
        <li class="b_algo"><h2><a href="https://example.com/x">外站</a></h2><p>无关</p></li>`);
    }
    return resp('', { status: 404 });
  });
  const zh = await sites.search('zhihu', 'Minecraft 服务器', { limit: 5 });
  ok('站内索引被拦 → 换必应找这个站的页面', bingHit);
  eq('退路也只留这个站的域名', zh.results.length, 1);
  ok('退路的结果说明白了', /被拦/.test(zh.note) && /公开网页/.test(zh.note));

  /* ⑩ 百度：自家要验证码就照实说换了谁 */
  sites._resetSo();
  sites._setFetch(async (url) => {
    if (/so\.com/.test(url)) return resp('<html>访问异常页面</html>');
    if (/bing\.com/.test(url)) return resp(`<li class="b_algo"><h2><a href="https://baike.baidu.com/item/x">百度百科</a></h2><p>摘要</p></li>`);
    return resp('', { status: 404 });
  });
  const bd = await sites.search('baidu', 'Virt Paradise', { limit: 3 });
  ok('百度：说明用的是别家的公开结果', /百度自家搜索要验证码/.test(bd.note));
  eq('百度：结果还是给了', bd.results.length, 1);

  /* ⑪ web 层：site 走站内，provider 认得出 */
  sites._resetCookie();
  sites._setFetch(async (url) => {
    if (/api\.bilibili\.com/.test(url)) {
      const type = (url.match(/search_type=([a-z_]+)/) || [])[1];
      const kw = decodeURIComponent((url.match(/keyword=([^&]+)/) || [])[1] || '');
      if (type === 'bili_user' && kw === '老番茄') {
        return json({ code: 0, data: { result: [{ uname: '老番茄', mid: 546195, fans: 20903841, usign: '' }] } });
      }
      return json({ code: 0, data: { result: [] } });
    }
    if (/bilibili\.com\/$/.test(url)) return resp('<html></html>', { cookies: ['buvid3=t'] });
    return resp('', { status: 404 });
  });
  const w1 = await web.search('B站 老番茄', { site: 'bilibili', limit: 3 });
  ok('web：给了 site 就走站内', w1.provider === 'B站站内');
  ok('web：站内结果带着站名', w1.siteName === 'B站' && w1.results.length > 0);
  ok('web：查询词里的站名被摘掉', w1.query === '老番茄');
  ok('web：带上是哪几类', w1.scanned === 'UP主、视频、专栏、直播');

  /* ⑫ 工具层：话要说得像"我进去搜过" */
  const tr = await tools.byName.get('web_search').run({ query: 'B站 Virt_Paradise', auto: false, site: 'bilibili' });
  ok('工具：没有结果时也把站内入口给他', /站内搜索页/.test(tr.model));
  ok('工具：说清搜的是哪个站、什么词', /B站/.test(tr.model) && /Virt_Paradise/.test(tr.model));
  ok('工具：不许说"够不到"', !/够不到/.test(tr.model + tr.summary));
  ok('工具：摘要里带上站名', /B站/.test(tr.summary));

  const okr = await tools.byName.get('web_search').run({ query: 'B站 老番茄', auto: false });
  ok('工具：搜索词里带站名也能认出来', /B站站内|站内=/.test(okr.model), okr.model.slice(0, 80));
  ok('工具：结果里给了 UP 主主页', /space\.bilibili\.com/.test(okr.model));

  /* ⑬ need：点名的站直接算"必须查" */
  const n1 = need.outside('B站有没有这个号', { lastAsst: 'B站没搜到 Virt_Paradise，一个结果都没有' });
  eq('need：B站点名 → high', n1.level, 'high');
  eq('need：带上站 id', n1.site, 'bilibili');
  eq('need：名字从上文捞出来', n1.query, 'Virt_Paradise');
  const n2 = need.outside('知乎上怎么看 Minecraft 服务器');
  ok('need：知乎 → high + site', n2.level === 'high' && n2.site === 'zhihu');
  const n3 = need.outside('帮我记一下B站的账号');
  eq('need：记日程不算搜', n3.level, 'no');
  const n4 = need.outside('B站是什么');
  ok('need："B站是什么"不当站内搜索', n4.site === undefined);

  // 他咬定"绝对有"，这一句里既没有站名也没有名字——全靠上一轮
  const lastA = '进B站搜过了，UP主、视频、专栏、直播都翻了，没有正好叫 Virt_Paradise 的。'
    + '自己点进去看：https://search.bilibili.com/all?keyword=Virt_Paradise';
  const n5 = need.outside('重新盘一下，绝对有这个号', { lastAsst: lastA });
  ok('need：咬定有 → 回 B 站再查', n5.level === 'high' && n5.site === 'bilibili', n5);
  eq('need：名字还是上文那个', n5.query, 'Virt_Paradise');
  const n6 = need.outside('不对啊，B站有这个号啊', { lastAsst: lastA });
  eq('need："不对啊"里的"有"不许留进搜索词', n6.query, 'Virt_Paradise');
  const n7 = need.outside('算了，不记了', { lastAsst: lastA });
  ok('need：真的撤单不被"再查"带走', n7.level === 'no');

  // 那一句也不该被纠正层接成"这条不要了"
  const correct = require('../lib/correct');
  const c1 = correct.plan('不对啊，B站有这个号啊', { reminders: [], clues: [] }, new Date('2026-11-27T21:20:00+08:00'));
  ok('纠正层：说站里的号，不是撤日程', c1 === null, c1 && c1.line);
  const c2 = correct.plan('明天不用提醒我了', { reminders: [], clues: [] }, new Date('2026-11-27T21:20:00+08:00'));
  ok('纠正层：真的撤销照旧接', c2 !== null);

  /* ⑭ 规则路由也会带 site */
  const rp = agent.route('B站有没有老番茄这个号');
  const hit = rp.find(x => x.name === 'web_search');
  ok('规则路由：web_search 带上了 site', !!hit && hit.args.site === 'bilibili', rp);
  ok('规则路由：搜索词里没有站名', !!hit && !/B站/.test(hit.args.query), hit && hit.args);

  /* ⑮ 接线守卫 */
  const T = fs.readFileSync(path.join(__dirname, '..', 'lib', 'tools.js'), 'utf8');
  const N = fs.readFileSync(path.join(__dirname, '..', 'lib', 'need.js'), 'utf8');
  const A = fs.readFileSync(path.join(__dirname, '..', 'lib', 'agent.js'), 'utf8');
  const P = fs.readFileSync(path.join(__dirname, '..', 'lib', 'prompts.js'), 'utf8');
  ok('工具声明了 site 参数', /site: '站内搜/.test(T));
  // 站内那一路照旧带 site；站外那一路改成多路搜索（拆词 + 单搜 + 组合搜）
  ok('工具把 site 传给 web.search', /site: site\.id/.test(T));
  ok('站外那一路走多路搜索', /web\.searchMany\(plan/.test(T));
  ok('拆词用的是这一句 + 档案上下文', /queryKit\.plan\(q, store\.get\(\)/.test(T));
  ok('need 会认站', /sites\.detect\(t\)/.test(N));
  ok('need 会从上文补名字', /sites\.contextQuery/.test(N));
  ok('agent 会把 site 补进模型计划', /args\.site = o\.site/.test(A));
  ok('agent：模型说不用搜，high 档仍兜底去查', /o\.level === 'high' \? fallback/.test(A));
  ok('need 里有"咬定有"的再查', /绝对有\|肯定有\|一定有\|明明有/.test(N));
  ok('提示词里写了站内也通', /站内也通：B站/.test(P));
  ok('提示词里不许说够不到', /不许说"站内搜索我够不到"/.test(P));
  ok('提示词里要求换写法再查', /换写法（下划线\/空格\/大小写）/.test(P));

  sites._setFetch(null);
  sites._resetCookie();
  sites._resetSo();
}

main()
  .then(() => console.log('\n' + (fail ? '✗' : '✓') + ' 站内搜索：' + pass + ' 项通过，' + fail + ' 项失败'))
  .catch(e => { console.log('✗ 跑崩了：' + (e && e.stack || e)); process.exit(1); })
  .then(() => process.exit(fail ? 1 : 0));
