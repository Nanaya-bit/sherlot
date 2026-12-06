'use strict';
/**
 * 侦探档案不设条数上限，而且两个页面的数要对得上
 *
 * 起因：档案涨到八百多条时，页面上那个数看着不动了，模型也不再出新推理；
 * 而"模型设置/助手列表"里报的线索数和侦探档案页报的还差着二十来条。
 *
 * 逐条钉住：
 *   ① 线索只往后接，写多少留多少（没有 800 这种天花板）；
 *   ② 改口是把一条换成另一条：还作数的（live）、原始条数（all）、已改口（superseded）
 *      三个数各归各位，档案页 / 助手列表 / 备份信息用的是同一个 live；
 *   ③ 喂给模型的画像摘要不会因为档案厚就只剩最硬的 12 条：
 *      最新写下的一定在，字数有预算，末尾写清总数；
 *   ④ 一轮拆出来的线索不再被 9 条砍半。
 *
 * 跑在临时目录里（SHERLOT_DATA），不碰真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = path.join(os.tmpdir(), 'sherlot-clues-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
process.env.SHERLOT_DATA = TMP;

const store = require('../lib/store');
const prompts = require('../lib/prompts');
const backup = require('../lib/backup');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

const DIMS = ['identity', 'location', 'health', 'personality', 'interest',
  'routine', 'social', 'skill', 'finance', 'environment'];

console.log('\n① 写到 1200 条：一条都不少');
{
  const N = 1200;
  for (let i = 0; i < N; i++) {
    store.mergeClue({
      dim: DIMS[i % DIMS.length],
      // 标题故意各不相同：这批不是"同一件事的另一种说法"，不该被合并
      title: '第' + i + '号观察：' + ['安静的', '匆忙的', '专注的', '疲惫的'][i % 4] + '一段',
      detail: '第 ' + i + ' 条，用来压条数',
      confidence: 0.4 + (i % 50) / 100,
      kind: i % 3 === 0 ? 'fact' : 'inference'
    });
  }
  const all = store.get().clues;
  ok('1200 条全在（没有 800 这种上限）', all.length >= N, all.length);
  ok('最早那条也没被挤掉', /第0号观察/.test(all[0].title), all[0].title);
  const pub = store.publicState();
  ok('发给页面的也是全量', pub.clues.length === all.length, [pub.clues.length, all.length]);
}

console.log('\n② 三个数各归各位，两处报的是同一个');
{
  const st = store.get();
  // 造三条"已改口"：旧条还在，只是不再算数
  const three = st.clues.slice(0, 3);
  three.forEach((c, i) => {
    c.supersededAt = new Date().toISOString();
    c.supersededValue = '新说法' + i;
  });
  store.save();
  const live = st.clues.filter(c => !c.supersededAt).length;
  const stat = store.profileStats();
  eq('档案页数的 live', stat.total, live);
  eq('原始条数分开报', stat.all, st.clues.length);
  eq('已改口单独报', stat.superseded, 3);
  eq('事实+推断=还作数的那些', stat.facts + stat.inferences, live);

  const reg = store.listAssistants().find(a => a.active);
  eq('助手列表报的也是 live', reg.counts.clues, live);
  eq('助手列表另给了原始条数', reg.counts.cluesAll, st.clues.length);

  store.flush();
  const bk = backup.info({ dir: TMP });
  eq('备份信息报的也是 live', bk.counts.clues, live);
  eq('备份信息也带原始条数', bk.counts.cluesAll, st.clues.length);
}

console.log('\n③ 画像摘要：最新的一定在，长度有预算');
{
  const st = store.get();
  const newest = st.clues[st.clues.length - 1];
  const digest = prompts.profileDigest(st);
  ok('最新写下的一条进了摘要', digest.includes(newest.title), newest.title);
  ok('摘要不会无限长（有预算）', digest.length <= 3400, digest.length);
  ok('末尾写清了档案有多厚', /线索共\s*\d+\s*条/.test(digest), digest.slice(-90));
  ok('已改口的条数也说明了', /改口/.test(digest), digest.slice(-90));
  // 真正要看的是"比 12 条多"：原来只给最硬的那 12 条，现在按预算铺满
  const lines = digest.split('\n').filter(x => x.startsWith('- ['));
  ok('摘要里的条目不止 12 条', lines.length > 12, lines.length);
  // 一条很低置信度的新线索也得进来（它有可能是今天刚说的那件事）
  const weak = st.clues.slice().sort((a, b) => (a.at || '').localeCompare(b.at || '')).pop();
  ok('低置信度的新线索也没被挡在门外', weak && digest.includes(weak.title), weak && weak.title);
}

console.log('\n④ 一轮拆出来的线索不再被砍到 9 条');
{
  const SRC = fs.readFileSync(path.join(__dirname, '..', 'lib', 'detective.js'), 'utf8');
  ok('每轮收的上限放宽了', /concat\(clues\)\.slice\(0, Math\.max\(9, Number\(process\.env\.SHERLOT_TURN_CLUES/.test(SRC));
  ok('不再写死 9', !/concat\(clues\)\.slice\(0, 9\)/.test(SRC));

  const STORE = fs.readFileSync(path.join(__dirname, '..', 'lib', 'store.js'), 'utf8');
  ok('推理台不再只留 12 条', /SHERLOT_REASONINGS_MAX/.test(STORE));
}

console.log('\n' + (fail === 0 ? '全部通过' : '有失败') + '：' + pass + ' 项通过，' + fail + ' 项失败\n');

try { store.flush(); } catch (_) { }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
