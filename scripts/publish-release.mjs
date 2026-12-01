#!/usr/bin/env node
/**
 * 一键把 windata-publisher 发布到 GitHub，并（可选）提交到 Obsidian 社区插件仓库。
 *
 *   node scripts/publish-release.mjs --token ghp_xxx
 *   node scripts/publish-release.mjs --token ghp_xxx --pr
 *
 * token 也可以放环境变量 GITHUB_TOKEN，避免留在命令行历史里：
 *   GITHUB_TOKEN=ghp_xxx node scripts/publish-release.mjs
 *
 * 需要的最小权限：classic PAT 勾选 `public_repo`。
 * 做完了记得去 https://github.com/settings/tokens 撤销。
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const OWNER = 'moyansuyu';
const REPO = 'obsidian-windata-publisher';
const UPSTREAM = { owner: 'obsidianmd', repo: 'obsidian-releases', branch: 'master' };
const TAG = 'v0.1.0';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d = null) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const TOKEN = opt('token') || process.env.GITHUB_TOKEN;
if (!TOKEN) {
  console.error('\n缺少 token。用法：\n  node scripts/publish-release.mjs --token ghp_xxx\n');
  process.exit(1);
}

const API = 'https://api.github.com';

function log(step, msg) {
  console.log(`\x1b[36m[${step}]\x1b[0m ${msg}`);
}

async function api(pathname, { method = 'GET', body, raw, contentType, host = API } = {}) {
  const headers = {
    Authorization: `Bearer ${TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'windata-publisher-release-script',
  };
  let payload;
  if (raw !== undefined) {
    headers['Content-Type'] = contentType || 'application/octet-stream';
    payload = raw;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${host}${pathname}`, { method, headers, body: payload });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: res.ok, status: res.status, data };
}

async function must(pathname, opts, what) {
  const r = await api(pathname, opts);
  if (!r.ok) {
    const detail = typeof r.data === 'object' ? JSON.stringify(r.data) : String(r.data);
    throw new Error(`${what} 失败 (${r.status}): ${detail.slice(0, 400)}`);
  }
  return r.data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------- 1. 身份 */

async function whoAmI() {
  const me = await must('/user', {}, '读取账号信息');
  log('1/5', `token 有效，登录账号 ${me.login}`);
  if (me.login.toLowerCase() !== OWNER) {
    console.log(`      \x1b[33m注意：token 属于 ${me.login}，但仓库归属是 ${OWNER}\x1b[0m`);
  }
  return me;
}

/* ---------------------------------------------------------------- 2. 仓库 */

async function ensureRepo() {
  const head = await api(`/repos/${OWNER}/${REPO}`);
  if (head.status === 200) {
    log('2/5', `仓库已存在：${head.data.html_url}`);
    return head.data;
  }
  if (head.status !== 404) {
    throw new Error(`检查仓库失败 (${head.status}): ${JSON.stringify(head.data).slice(0, 300)}`);
  }
  const created = await must('/user/repos', {
    method: 'POST',
    body: {
      name: REPO,
      description:
        'Obsidian 插件：把笔记一键发布到 GitHub 上的 VitePress 文档站（枕树听风），支持选栏目、同步图片、令牌验权。',
      private: false,
      has_issues: true,
      has_wiki: false,
      auto_init: false,
    },
  }, '创建仓库');
  log('2/5', `仓库已创建：${created.html_url}`);
  return created;
}

/* ---------------------------------------------------------------- 3. 版本 */

const RELEASE_NOTES = `首个版本。

### 功能
- 命令 / 侧边栏 / 右键菜单三个入口推送当前笔记
- 推送面板：标题、栏目 + 文件名、日期、分类、标签、摘要，右侧实时预览站点效果与 frontmatter 原文
- 图片自动上传到 \`docs/public/images/{栏目}/{文件名}/\` 并重写正文引用
- 令牌验权：身份、有效期、仓库可见性、写权限五步检查
- 覆盖保护：远端同名文件携带 sha 提交，冲突由 GitHub 拒绝而非静默覆盖
- 移动端可用，统一走 Obsidian \`requestUrl\`

### 安装
下载本页的 \`main.js\`、\`manifest.json\`、\`styles.css\`，放进 \`<vault>/.obsidian/plugins/windata-publisher/\`。
`;

const ASSETS = [
  { file: 'main.js', type: 'application/javascript' },
  { file: 'manifest.json', type: 'application/json' },
  { file: 'styles.css', type: 'text/css' },
];

async function ensureRelease() {
  const existing = await api(`/repos/${OWNER}/${REPO}/releases/tags/${TAG}`);
  if (existing.status === 200) {
    log('3/5', `Release ${TAG} 已存在，跳过创建`);
    return existing.data;
  }

  const tagExists = await api(`/repos/${OWNER}/${REPO}/git/ref/tags/${TAG}`);
  const body = {
    tag_name: TAG,
    name: TAG,
    body: RELEASE_NOTES,
    draft: false,
    prerelease: false,
  };
  if (tagExists.status !== 200) body.target_commitish = 'main';

  const released = await must(`/repos/${OWNER}/${REPO}/releases`, { method: 'POST', body }, '创建 Release');
  log('3/5', `Release ${TAG} 已创建`);
  return released;
}

async function uploadAssets(release) {
  const have = new Set((release.assets || []).map((a) => a.name));
  for (const { file, type } of ASSETS) {
    if (have.has(file)) {
      log('4/5', `${file} 已挂载，跳过`);
      continue;
    }
    const buf = await readFile(path.join(ROOT, file));
    const url = `/repos/${OWNER}/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(file)}`;
    const r = await api(url, {
      method: 'POST',
      host: 'https://uploads.github.com',
      raw: buf,
      contentType: type,
    });
    if (!r.ok) {
      throw new Error(`上传 ${file} 失败 (${r.status}): ${JSON.stringify(r.data).slice(0, 300)}`);
    }
    log('4/5', `${file} 已上传 (${(buf.length / 1024).toFixed(1)} KB)`);
  }
}

/* ------------------------------------------------------- 5. 提交社区插件仓库 */

const ENTRY = {
  id: 'windata-publisher',
  name: 'Windata Publisher',
  author: 'moyansuyu',
  description:
    "Publish notes to a VitePress docs site on GitHub. Pick a section, upload images, verify your token, and commit markdown straight into the repo's docs folder.",
  repo: `${OWNER}/${REPO}`,
};

async function ensureFork(login) {
  const mine = await api(`/repos/${login}/${UPSTREAM.repo}`);
  if (mine.status === 200) {
    log('5/5', `已存在 fork：${mine.data.full_name}`);
    return;
  }
  await must(`/repos/${UPSTREAM.owner}/${UPSTREAM.repo}/forks`, { method: 'POST', body: {} }, '创建 fork');
  for (let i = 0; i < 30; i++) {
    await sleep(2000);
    const r = await api(`/repos/${login}/${UPSTREAM.repo}`);
    if (r.status === 200) {
      log('5/5', `fork 就绪：${r.data.full_name}`);
      return;
    }
  }
  throw new Error('fork 创建超时，稍后重试即可');
}

async function submitPR(login) {
  await ensureFork(login);

  const upRef = await must(
    `/repos/${UPSTREAM.owner}/${UPSTREAM.repo}/git/ref/heads/${UPSTREAM.branch}`,
    {},
    '读取上游分支'
  );
  const baseSha = upRef.object.sha;

  const current = await must(
    `/repos/${UPSTREAM.owner}/${UPSTREAM.repo}/contents/community-plugins.json?ref=${baseSha}`,
    {},
    '读取 community-plugins.json'
  );
  const text = Buffer.from(current.content, 'base64').toString('utf8');
  const list = JSON.parse(text);
  if (list.some((p) => p.id === ENTRY.id)) {
    log('5/5', 'community-plugins.json 里已有该插件，跳过 PR');
    return;
  }

  list.push(ENTRY);
  list.sort((a, b) => a.id.localeCompare(b.id));
  const next = JSON.stringify(list, null, 2) + '\n';

  const branch = 'add-windata-publisher';
  const refPath = `/repos/${login}/${UPSTREAM.repo}/git/refs`;
  const made = await api(refPath, {
    method: 'POST',
    body: { ref: `refs/heads/${branch}`, sha: baseSha },
  });
  if (!made.ok && made.status !== 422) {
    throw new Error(`创建分支失败 (${made.status}): ${JSON.stringify(made.data).slice(0, 300)}`);
  }

  await must(
    `/repos/${login}/${UPSTREAM.repo}/contents/community-plugins.json`,
    {
      method: 'PUT',
      body: {
        message: 'Add windata-publisher',
        content: Buffer.from(next, 'utf8').toString('base64'),
        sha: current.sha,
        branch,
      },
    },
    '提交 community-plugins.json'
  );
  log('5/5', 'community-plugins.json 已更新');

  const prBody = [
    '# I am submitting a new Community Plugin',
    '',
    '#### Repo URL',
    '',
    `https://github.com/${OWNER}/${REPO}`,
    '',
    '#### Release Checklist',
    '',
    '- [x] I have tested the plugin on Windows',
    '- [x] My release is tagged with the same version as `manifest.json`',
    '- [x] My release has `main.js`, `manifest.json` and `styles.css` attached as individual assets',
    '- [x] My plugin does not include any telemetry or analytics',
    '- [x] My plugin works on mobile (no Node.js or Electron APIs)',
    '',
    '#### Description',
    '',
    'Publishes the current note to a VitePress docs site hosted on GitHub.',
    'You pick a section and a file name, images are uploaded next to the docs, and the',
    'markdown is committed through the GitHub Contents API with a fine-grained token',
    'that the plugin verifies step by step before writing anything.',
    '',
  ].join('\n');

  const pr = await must(
    `/repos/${UPSTREAM.owner}/${UPSTREAM.repo}/pulls`,
    {
      method: 'POST',
      body: {
        title: 'Add windata-publisher',
        head: `${login}:${branch}`,
        base: UPSTREAM.branch,
        body: prBody,
        maintainer_can_modify: true,
      },
    },
    '创建 PR'
  );
  log('5/5', `PR 已提交：${pr.html_url}`);
}

/* ---------------------------------------------------------------- 主流程 */

(async () => {
  console.log('\n发布 obsidian-windata-publisher\n');
  const me = await whoAmI();
  const repo = await ensureRepo();

  if (!repo.size) {
    console.log('\n仓库是空的，先把源码推上去：');
    console.log('  git remote add origin git@github.com:moyansuyu/obsidian-windata-publisher.git');
    console.log('  git push -u origin main\n');
    console.log('推完再跑一次本脚本即可创建 Release。\n');
    return;
  }

  const release = await ensureRelease();
  await uploadAssets(release);

  console.log(`\n完成：${release.html_url}`);
  console.log(`安装包直达：https://github.com/${OWNER}/${REPO}/releases/latest\n`);

  if (flag('pr')) {
    await submitPR(me.login);
  } else {
    console.log('下一步（确认发布无误后）提交到 Obsidian 社区插件仓库：');
    console.log('  node scripts/publish-release.mjs --pr\n');
  }
})().catch((err) => {
  console.error(`\n\x1b[31m失败：${err.message}\x1b[0m\n`);
  process.exit(1);
});
