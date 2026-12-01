// 纯函数冒烟测试：不需要 Obsidian 运行时，用最小 obsidian stub 跑真实源码。
import esbuild from 'esbuild';
import { createRequire } from 'node:module';
import Module from 'node:module';

await esbuild.build({
  entryPoints: ['src/publisher.ts'],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  outfile: 'test/publisher.cjs',
  external: ['obsidian'],
  logLevel: 'error',
});

// 极简 YAML stub（只覆盖本项目用到的 key: value / key: [a, b] 形式）
function parseYaml(src) {
  const out = {};
  for (const line of src.split(/\r?\n/)) {
    if (!line || /^\s/.test(line)) continue;
    const i = line.indexOf(':');
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let val = line.slice(i + 1).trim();
    if (/^\[.*\]$/.test(val)) {
      out[key] = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else {
      out[key] = val.replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'obsidian') {
    return { parseYaml, TFile: class TFile {} };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const require = createRequire(import.meta.url);
const P = require('./publisher.cjs');

let pass = 0;
let fail = 0;

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}\n       got: ${a}\n       want: ${e}`);
  }
}

console.log('\n[buildMarkdown]');
const md = P.buildMarkdown(
  {
    title: '回测：节奏比参数重要',
    date: '2026-12-01',
    category: '回测',
    tags: ['回测', '节奏'],
    description: '参数调到最优，不如先把节奏定下来。',
  },
  '\n# 标题\n\n正文第一段。\n',
  { cover: 'x.png', draft: false }
);
console.log('---\n' + md + '---');
check('date 不加引号', md.includes('date: 2026-12-01'), true);
check('tags 数组格式', md.includes('tags: [回测, 节奏]'), true);
check('保留自定义字段', md.includes('cover: x.png') && md.includes('draft: false'), true);
check('正文紧随其后', md.includes('---\n\n# 标题'), true);

const withColon = P.buildMarkdown(
  { title: 'a: b', date: '2026-12-01', category: '', tags: [], description: '' },
  'x'
);
check('含冒号的标题加引号', withColon.includes('title: "a: b"'), true);
check('空 category 不输出', withColon.includes('category'), false);

console.log('\n[splitFrontmatter]');
const split = P.splitFrontmatter('---\ntitle: 你好\ndate: 2026-01-02\ntags: [a, b]\n---\n\n正文');
check('解析 title', split.data.title, '你好');
check('解析 tags', split.data.tags, ['a', 'b']);
check('剥离 frontmatter', split.body.trim(), '正文');
check('无 frontmatter 原样返回', P.splitFrontmatter('# hi').body, '# hi');

console.log('\n[slug / path]');
check('去 .md', P.normalizeSlug('token.md'), 'token');
check('空格转短横线', P.normalizeSlug('my  post'), 'my-post');
check('去首尾斜杠', P.normalizeSlug('/a/b/'), 'a/b');
check('文档路径', P.docPath('notes/essays', 'token'), 'docs/notes/essays/token.md');

console.log('\n[image naming]');
check('英文名保留', P.safeImageName('Cover Image.PNG'), 'cover-image.png');
check('下划线转横线', P.safeImageName('IMG_2024.png'), 'img-2024.png');
check('中文名回退 hash', /^image-[a-z0-9]+\.png$/.test(P.safeImageName('截图 2026.png')), true);
check('纯数字开头回退 hash', /^image-[a-z0-9]+\.png$/.test(P.safeImageName('2026.png')), true);
check(
  '仓库内路径',
  P.imageRepoPath('data', 'vec', 'a.png'),
  'docs/public/images/data/vec/a.png'
);
check('对外引用路径', P.imagePublicPath('data', 'vec', 'a.png'), '/images/data/vec/a.png');

console.log('\n[section list]');
check('四个分区', P.SECTIONS.map((s) => s.value), [
  'notes/essays',
  'notes/reading',
  'finance',
  'data',
]);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
