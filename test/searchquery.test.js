'use strict';
/**
 * 联网搜索：先拆词，再单搜 + 组合搜，最后合并
 *
 * 根子上的毛病是"把用户整句话发给引擎"：
 *   "上海有哪些平价的甜品店" → 引擎按"有哪些"去配；
 *   "这个多少钱"            → 连"这个"是什么都不知道。
 *
 * 这份测试钉五件事：
 *   ① 整句不再原样发出去，实词（地名/品类/型号）要留下；
 *   ② 指代句（这个/那家/还有呢）从最近几轮里把主语和城市补回来；
 *   ③ 对比句拆成两条单品 + 一条"A B 区别"；
 *   ④ 会变的事实才补年份，"适合现在听的轻音乐"不补；
 *   ⑤ 合并时同网址去重、几条词都对得上的排前面，只沾一个词的丢掉。
 */
const path = require('path');

const q = require('../lib/query');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
}
function eq(name, got, want) {
  ok(name + '（得到 ' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), got);
}
function has(name, list, w) {
  ok(name + '（含 ' + w + '，得到 ' + JSON.stringify(list) + '）', (list || []).some(x => String(x).includes(w)), list);
}
function hasNot(name, list, w) {
  ok(name + '（不含 ' + w + '，得到 ' + JSON.stringify(list) + '）', !(list || []).some(x => String(x).includes(w)), list);
}

const NOW = new Date(2026, 11, 5, 11, 0, 0);
const st0 = () => ({ messages: [], clues: [], user: {} });
const plan = (t, st, extra) => q.plan(t, st || st0(), Object.assign({ now: NOW }, extra || {}));

/* ① 整句不再原样发出去 ------------------------------------------------ */

{
  const t = '上海有哪些平价的甜品店';
  const p = plan(t);
  hasNot('不把整句当搜索词', p.queries, '哪些');
  has('留下品类词', p.queries, '甜品店');
  has('组合词带上城市', p.queries, '上海');
  ok('至少一条组合词（不是只搜单个词）', p.queries.length >= 2, p.queries);
  eq('关键词里不含语气尾巴', p.keywords.includes('哪些'), false);
}

{
  const p = plan('帮我查一下明天上海的天气');
  has('地点', p.queries, '上海');
  has('品类', p.queries, '天气');
  hasNot('不留"帮我查"', p.queries, '帮我');
  hasNot('不留"一下"', p.queries, '一下');
}

{
  const p = plan('Python 怎么读文件');
  has('英文名留下', p.queries, 'Python');
  has('动作留下', p.queries, '读文件');
  hasNot('不把"怎么"当词', p.queries, '怎么');
}

/* ② 指代句从上下文补主语 ---------------------------------------------- */

{
  const st = {
    messages: [
      { role: 'user', content: '我想买个相机，预算五千' },
      { role: 'assistant', content: '主要拍什么？' }
    ],
    user: {}
  };
  const p = plan('这个多少钱', st);
  has('从上一轮补出"相机"', p.queries, '相机');
  has('补出价格意图', p.queries, '价格');
  hasNot('不拿"这个"去搜', p.queries, '这个');
  ok('标了继承', p.inherited === true, p.inherited);
}

{
  // 省略到只剩一个地名，也得有东西可搜
  const p = plan('那杭州呢');
  has('只剩地名也能搜', p.queries, '杭州');
  ok('没有空查询', p.queries.every(x => x && x.length >= 2), p.queries);
}

{
  // 本地生活类：档案里有城市就补上；"附近"这种空泛词本身不进搜索词
  const st = { messages: [], user: { city: '上海' }, clues: [] };
  const p = plan('附近有什么好吃的', st);
  has('补上档案城市', p.queries, '上海');
  hasNot('"附近"不单独当词', p.keywords, '附近');
}

/* ③ 对比句拆两条 + 一条区别 ------------------------------------------ */

{
  const t = 'iPhone 17 和华为 Mate 70 哪个好';
  const p = plan(t);
  has('单品 A', p.queries, 'iPhone 17');
  has('单品 B', p.queries, '华为 Mate 70');
  has('第三路是对比词', p.queries, '区别');
  eq('一共三路', p.queries.length, 3);
  hasNot('不留"哪个好"', p.queries, '哪个好');
}

/* ④ 年份只在"会变的事实"上补 ----------------------------------------- */

{
  const p = plan('最新的金价是多少');
  has('金价补年份', p.queries, String(NOW.getFullYear()));
  hasNot('不把"最新"原样留成词', p.queries, '最新 金价');
}

{
  const p = plan('适合现在听的轻音乐');
  hasNot('听歌不补年份', p.queries, String(NOW.getFullYear()));
  has('留下品类', p.queries, '轻音乐');
}

/* ⑤ 合并排序 ---------------------------------------------------------- */

{
  const groups = [
    {
      query: '甜品店',
      results: [
        { url: 'https://a.com/x', title: '上海平价甜品店合集', snippet: '人均二十的甜品店' },
        { url: 'https://b.com/y', title: '甜品店加盟要多少钱', snippet: '加盟费十万起' }
      ]
    },
    {
      query: '上海 平价 甜品店',
      results: [
        { url: 'https://a.com/x#top', title: '上海平价甜品店合集', snippet: '人均二十，五家店' },
        { url: 'https://c.com/z', title: '咖啡豆怎么挑', snippet: '手冲入门' }
      ]
    }
  ];
  const list = q.merge(groups, ['甜品店', '上海', '平价']);
  eq('同网址只留一条', list.filter(x => /a\.com\/x/.test(x.url)).length, 1);
  eq('两条词都对得上的排第一', list[0].url, 'https://a.com/x');
  ok('命中的查询都记下来', (list[0].lists || []).length === 2, list[0].lists);
  ok('只沾一个词的被丢掉', !list.some(x => /c\.com/.test(x.url)), list.map(x => x.url));
  ok('留下的都带覆盖分', typeof list[0].coverage === 'number', list[0]);
}

{
  // 全都只沾一点边：宁可把弱结果给他，也别空手
  const list = q.merge([{ query: 'x', results: [{ url: 'https://d.com/1', title: '别的什么', snippet: '' }] }], ['完全不相干的词']);
  eq('弱结果不空手', list.length, 1);
}

/* ⑥ 模型给的"搜索词"就是整句时，不占一路 ------------------------------- */

{
  eq('整句 hint 被拒', q.cleanHint('上海有哪些平价的甜品店', '上海有哪些平价的甜品店'), '');
  eq('客套版 hint 被拒', q.cleanHint('帮我查一下上海天气', '帮我查一下上海天气'), '');
  ok('真关键词 hint 保留', q.cleanHint('上海 甜品店', '上海有哪些平价的甜品店') !== '', q.cleanHint('上海 甜品店', '上海有哪些平价的甜品店'));
}

console.log(`searchquery: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
