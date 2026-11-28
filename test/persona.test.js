'use strict';
/**
 * 新建助手向导的自测：性别 / 名字 / 称呼 / 回复风格
 * 全部跑在临时目录里，绝不碰真档案
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(os.tmpdir(), 'sherlot-persona-test-' + Date.now().toString(36));
process.env.SHERLOT_DATA = DIR;
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const store = require('../lib/store');
const persona = require('../lib/persona');
const prompts = require('../lib/prompts');

let pass = 0, fail = 0;
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else {
    fail++;
    console.log('  ✗ ' + label + (extra !== undefined ? '   → ' + JSON.stringify(extra) : ''));
  }
}
function eq(label, got, want) {
  ok(label + '（' + JSON.stringify(got) + '）', got === want, { got, want });
}

console.log('\n── 1. 性别 / 风格的合法值 ──');
ok('两个性别', persona.GENDERS.length === 2, persona.GENDERS.map(g => g.id));
ok('性别 id 是 male / female', persona.GENDERS.map(g => g.id).sort().join(',') === 'female,male');
ok('五种回复风格', persona.STYLES.length === 5, persona.STYLES.length);
ok('风格 id 不重复',
  new Set(persona.STYLES.map(s => s.id)).size === persona.STYLES.length, persona.STYLES.map(s => s.id));
ok('每档风格都有给模型看的指令', persona.STYLES.every(s => String(s.brief || '').length > 30));
ok('每档风格都有例句', persona.STYLES.every(s => String(s.sample || '').length > 4));

console.log('\n── 2. 非法值回退，不抛错 ──');
eq('性别乱填 → 默认', persona.fixGender('猫'), 'female');
eq('性别大写也认', persona.fixGender('MALE'), 'male');
eq('性别 null → 默认', persona.fixGender(null), 'female');
eq('风格乱填 → 默认', persona.fixStyle('诗朗诵'), 'concise');
eq('风格 null → 默认', persona.fixStyle(null), 'concise');
eq('默认名是夏洛特', persona.DEFAULT_NAME, '夏洛特');

console.log('\n── 3. 名字与称呼的处理 ──');
eq('空名字用默认', persona.normalize({ name: '   ' }).name, '夏洛特');
eq('名字去掉首尾空格', persona.normalize({ name: '  小美  ' }).name, '小美');
eq('名字超长截到 20 字', persona.normalize({ name: '一'.repeat(40) }).name.length, 20);
eq('称呼也去空格', persona.normalize({ userName: '  阿哲 ' }).userName, '阿哲');
eq('称呼超长截到 20 字', persona.normalize({ userName: '二'.repeat(40) }).userName.length, 20);

console.log('\n── 4. 新建助手时三件事都落库 ──');
const A = store.createAssistant({ name: '小美', gender: 'male', style: 'witty', userName: '阿哲' });
eq('返回名字', A.name, '小美');
eq('返回性别', A.gender, 'male');
eq('返回风格', A.style, 'witty');
eq('档案里的人格', store.run(A.id, () => JSON.stringify(store.get().persona)),
  JSON.stringify({ name: '小美', gender: 'male', style: 'witty', userName: '阿哲' }));
eq('用户名同时写进 user.name', store.run(A.id, () => store.get().user.name), '阿哲');
ok('新助手的清单里带性别', store.listAssistants().find(x => x.id === A.id).gender === 'male');
ok('新助手的清单里带风格', store.listAssistants().find(x => x.id === A.id).style === 'witty');

const B = store.createAssistant({});
eq('什么都不填 → 默认名', B.name, '夏洛特');
eq('什么都不填 → 默认性别', B.gender, 'female');
eq('什么都不填 → 默认风格', B.style, 'concise');
eq('什么都不填 → 没有称呼', B.userName, '');
eq('没有称呼就不写 user.name', store.run(B.id, () => store.get().user.name), null);

console.log('\n── 5. 事后改人格 ──');
store.run(A.id, () => {
  const p = store.setPersona(A.id, { style: 'deep' });
  eq('改风格', p.style, 'deep');
  eq('别的字段不动', p.gender + '/' + p.name, 'male/小美');
  store.setPersona(A.id, { gender: 'female', userName: '' });
  eq('改性别', store.get().persona.gender, 'female');
  eq('称呼能清空', store.get().persona.userName, '');
  eq('清单同步', store.listAssistants().find(x => x.id === A.id).gender, 'female');
  const bad = store.setPersona(A.id, { style: 'rap' });
  eq('乱填风格回退默认', bad.style, 'concise');
});

console.log('\n── 6. 改名之后，人格里的名字跟着走 ──');
store.renameAssistant(A.id, '小美美');
eq('档案里的名字同步', store.run(A.id, () => store.get().persona.name), '小美美');
eq('personaOf 以注册表为准', store.personaOf(A.id).name, '小美美');

console.log('\n── 7. 老档案没有 persona，按默认补齐 ──');
// 内存里的注册表不会因为外部改文件就重读，所以这条用另一个进程冷启动来验
const legacyId = 'a_legacy';
const legacyDir = path.join(DIR, 'assistants', legacyId);
fs.mkdirSync(legacyDir, { recursive: true });
fs.writeFileSync(path.join(legacyDir, 'state.json'), JSON.stringify({
  version: 1, messages: [{ role: 'user', content: '老消息' }], clues: [], reminders: []
}), 'utf8');
const regFile = path.join(DIR, 'assistants.json');
const reg = JSON.parse(fs.readFileSync(regFile, 'utf8'));
reg.list.push({ id: legacyId, name: '老助手', createdAt: new Date().toISOString(), counts: {} });
fs.writeFileSync(regFile, JSON.stringify(reg, null, 2), 'utf8');

const { execFileSync } = require('child_process');
const out = execFileSync(process.execPath, ['-e', `
  const store = require('./lib/store');
  const p = store.personaOf('${legacyId}');
  const n = store.run('${legacyId}', () => store.get().messages.length);
  console.log(JSON.stringify({ p, n }));
  store.dispose();
`], { cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, { SHERLOT_DATA: DIR }), encoding: 'utf8' });
const legacy = JSON.parse(out.trim().split('\n').pop());
eq('老档案也有名字', legacy.p.name, '老助手');
eq('老档案默认女性', legacy.p.gender, 'female');
eq('老档案默认简洁', legacy.p.style, 'concise');
eq('老档案称呼为空', legacy.p.userName, '');
eq('老档案的消息没被动', legacy.n, 1);

console.log('\n── 8. 提示词真的用上了这三件事 ──');
const stA = store.run(A.id, () => store.get());
const sys = prompts.buildSystem(stA, {});
ok('人格块排在提示词最前面', sys.indexOf('【你是谁】') === 0, sys.slice(0, 20));
ok('开头自称用的是名字', /^【你是谁】\n你是 小美美/.test(sys), sys.slice(0, 30));
ok('性别自称进去了', sys.includes('别人提到你时是"她"'));
ok('称呼进去了', sys.includes('你还不知道他叫什么') || sys.includes('他叫「'));
ok('风格段落进去了', sys.includes('【怎么说】') || sys.includes('【这一条压过所有默认语气'));
ok('风格用的是选的那档', sys.includes('简洁干脆') || sys.includes('深度详尽'));

const stB = store.run(B.id, () => store.get());
const sysB = prompts.buildSystem(stB, {});
ok('默认助手自称夏洛特', /你是 夏洛特/.test(sysB), sysB.slice(0, 30));
ok('没有称呼时不编名字', sysB.includes('你还不知道他叫什么'));

const stC = store.run('main', () => {
  store.setPersona('main', { userName: '阿哲', style: 'warm' });
  return store.get();
});
const sysC = prompts.buildSystem(stC, {});
ok('有称呼时按名字叫', sysC.includes('「阿哲」'));
ok('温和耐心那档进了提示词', sysC.includes('温和耐心'));

console.log('\n── 9. 五档风格说的话不一样 ──');
const texts = persona.STYLES.map(s => persona.styleText(s.id));
ok('五段各不相同', new Set(texts).size === 5);
ok('每段都带风格名', persona.STYLES.every(s => persona.styleText(s.id).includes(s.name)));
ok('风格里明确要求别偷懒给内容',
  persona.STYLES.every(s => !/省略|不必展开|简短到|少给/.test(s.brief)));

console.log('\n── 10. 给前端的选项完整 ──');
const opts = persona.options();
ok('带性别选项', opts.genders.length === 2 && opts.genders.every(g => g.id && g.label && g.hint));
ok('带风格选项', opts.styles.length === 5 && opts.styles.every(s => s.id && s.name && s.tag && s.desc && s.sample));
ok('带默认值', opts.defaultName === '夏洛特' && opts.defaultGender === 'female' && opts.defaultStyle === 'concise');

console.log('\n── 11. 每一档都带得动模型：性子 / 规矩 / 禁语 / 例句 ──');
const S = persona.STYLES;
ok('五档都写了性子', S.every(s => String(s.beat || '').length >= 10));
ok('每档至少三条能照做的写法', S.every(s => Array.isArray(s.rules) && s.rules.length >= 3));
ok('每档都写明不许说什么', S.every(s => String(s.avoid || '').length >= 10));
ok('每档都有两条例句，且都带用户那句', S.every(s => Array.isArray(s.examples) && s.examples.length >= 2
  && s.examples.every(e => e.u && e.a && e.a.length >= 8)));
ok('十条例句互不相同（不是同一句换词）',
  new Set(S.flatMap(s => s.examples.map(e => e.a))).size === 10);
ok('每档都写清长度', S.every(s => String(s.len || '').length >= 10));
ok('每档都有单行锚点', S.every(s => String(s.anchor || '').length >= 8));

console.log('\n── 12. 提示词里的规矩与例句真的进去了 ──');
const deep = S.find(s => s.id === 'deep');
const conc = S.find(s => s.id === 'concise');
const blkDeep = persona.block({ name: '夏洛特', gender: 'female', style: 'deep', userName: '' });
const blkConc = persona.block({ name: '夏洛特', gender: 'female', style: 'concise', userName: '' });
ok('规矩原文进了提示词', blkDeep.includes(deep.rules[0]));
ok('禁语进了提示词', blkDeep.includes(deep.avoid.slice(0, 8)));
ok('例句原文进了提示词', blkDeep.includes(deep.examples[0].a.split('\n')[0]));
ok('长度按档走：简洁 45 字', blkConc.includes('45 字'));
ok('长度按档走：深度 4~8 句', blkDeep.includes('4~8 句'));
ok('两档提示词不一样', blkDeep !== blkConc);
ok('旧的"一刀切 ≤130 字"没了', !sys.includes('≤130 字'));
ok('末位有落笔锚点', sys.includes('【落笔前看这一眼】'));
ok('锚点带名字和风格名', sys.includes('你是 小美美，简洁干脆') || sys.includes('你是 小美美，深度详尽'));

console.log('\n── 13. 每轮贴在话尾的短锚点 ──');
const anchors = S.map(s => persona.anchor({ name: '夏洛特', style: s.id }));
ok('五档锚点互不相同', new Set(anchors).size === 5);
ok('锚点带助手名字', anchors.every(a => a.includes('夏洛特')));
ok('锚点带风格名', S.every((s, i) => anchors[i].includes(s.name)));
ok('锚点够短（不抢正文）', anchors.every(a => a.length <= 60), anchors.map(a => a.length));

console.log('\n── 14. 没有模型时，本地引擎也听得出口吻 ──');
const offline = require('../lib/offline');
function greet(style, name) {
  return offline.respond('你好', {
    persona: { name, gender: 'female', style, userName: '' },
    clues: [], reminders: [], messages: []
  }).text;
}
ok('问候用助手自己的名字', greet('concise', '甲助手').includes('甲助手'), greet('concise', '甲助手'));
ok('默认助手提一句 Sherlot', greet('concise', '夏洛特').includes('Sherlot'));
ok('五档都能出话', persona.STYLES.every(s => greet(s.id, '夏洛特').length > 5));
ok('严谨/深度那档默认分段', persona.localTone('deep').paragraphs === true && persona.localTone('pro').paragraphs === true);
ok('简洁那档少加收尾句', persona.localTone('concise').quietTail === true);
ok('五档收尾句各不相同', new Set(persona.STYLES.map(s => persona.localTone(s.id).asides.join('|'))).size === 5);

try { store.flush(); } catch (_) { }
try { store.dispose(); } catch (_) { }
try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (_) { }

console.log('\n' + (fail ? '✗ ' + fail + ' 项失败' : '全部通过：' + pass + ' 项通过，0 项失败'));
process.exit(fail ? 1 : 0);
