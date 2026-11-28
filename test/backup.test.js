'use strict';
/**
 * 按天留底：改坏了能不能退回昨天
 *
 * 需求只有一句"留最近三份"，拆开有三个必须成立的点：
 *   ① 今天第一次写档案之前，先把旧的那份拷进 backups/，而且不覆盖已有的；
 *   ② 只留最近三份，多的当场删掉；
 *   ③ 留底出事不能连累存档——拷贝失败，档案照样得写进去。
 *
 * 全跑在临时目录里，绝不碰真档案。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-backup-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const store = require('../lib/store');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : '')); }
}
function eq(label, got, want) {
  ok(label + '（得到 ' + JSON.stringify(got) + '）', JSON.stringify(got) === JSON.stringify(want), got);
}

const dayKey = d => {
  const x = d instanceof Date ? d : new Date(d);
  const p = n => String(n).padStart(2, '0');
  return x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate());
};

function main() {
  console.log('\n按天留底');

  const today = dayKey(new Date());
  const backups = path.join(DIR, 'backups');
  const stateFile = path.join(DIR, 'state.json');

  /*
   * 假装昨天收工时是这样：先摆好旧档案，再摆五份更早的底——
   * 五份是故意的，好让第一次写入时那轮清理真有事可做。
   */
  fs.mkdirSync(backups, { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ version: 1, messages: [], clues: [
    { id: 'clue_old', dim: 'identity', kind: 'fact', title: '旧档案里的那条', confidence: 0.9, at: '2026-11-27T10:00:00.000Z' }
  ], reminders: [] }, null, 2), 'utf8');
  for (const d of ['01', '02', '03', '04', '05']) {
    fs.writeFileSync(path.join(backups, 'state-2026-11-' + d + '.json'), '{"old":' + Number(d) + '}', 'utf8');
  }

  /* ① 第一次写：旧的那份进 backups/，文件名是今天 */
  store.addReminder({ title: '明天交报告', dueAt: '2026-11-29T15:00:00.000Z' });
  store.flush();

  const todayFile = path.join(backups, 'state-' + today + '.json');
  ok('今天第一次写之前，旧档案留了一份底', fs.existsSync(todayFile));
  let kept = null;
  try { kept = JSON.parse(fs.readFileSync(todayFile, 'utf8')); } catch (e) { }
  ok('留的是"改之前"的那份，不是改之后的', !!(kept && (kept.clues || []).some(c => c.title === '旧档案里的那条')),
    kept && (kept.clues || []).map(c => c.title));

  /* ② 只留三份：今天 + 04 + 05，01/02/03 该走了 */
  const names = fs.readdirSync(backups).filter(n => /^state-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort();
  eq('只留最近三份', names, ['state-2026-11-04.json', 'state-2026-11-05.json', 'state-' + today + '.json']);

  /* ③ 认不出的文件一概不碰（别把人家自己放的东西删了） */
  fs.writeFileSync(path.join(backups, 'notes.txt'), 'user file', 'utf8');
  store.addReminder({ title: '后天改 PPT', dueAt: '2026-11-30T10:00:00.000Z' });
  store.flush();
  ok('backups 里别的文件不动', fs.existsSync(path.join(backups, 'notes.txt')));

  /* ④ 同一天再写不会刷掉已有的底 */
  const before = fs.readFileSync(todayFile, 'utf8');
  store.addReminder({ title: '大后天面试', dueAt: '2026-12-01T09:00:00.000Z' });
  store.flush();
  ok('同一天再存一次，已有的底不被覆盖', fs.readFileSync(todayFile, 'utf8') === before);

  /* ⑤ 给界面/排查看的那份清单 */
  const list = store.backupsOf();
  ok('backupsOf 按日期倒序、带大小', list.length === 3 && list[0].name === 'state-' + today + '.json'
    && list.every(x => x.bytes > 0), list.map(x => x.name));

  /* ⑥ 真档案照旧写得好好的 */
  const now = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  ok('档案本身没被留底影响', (now.reminders || []).length === 3, (now.reminders || []).length);

  console.log('\n留底：' + pass + ' 项通过，' + fail + ' 项失败');
  if (fail) process.exitCode = 1;
  store.dispose();
  fs.rmSync(DIR, { recursive: true, force: true });
}

main();
