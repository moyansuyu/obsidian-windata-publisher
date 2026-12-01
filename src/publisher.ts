import { App, TFile, parseYaml } from 'obsidian';
import { GitHubError, RepoRef, getFile, ghRequest, encodePath, bytesToBase64, encodeText } from './github';

export interface SectionDef {
  value: string;
  label: string;
}

/** 与站点 sidebar.ts / admin.html 保持一致；个人工具不开放 */
export const SECTIONS: SectionDef[] = [
  { value: 'notes/essays', label: '随笔笔记 / 随笔' },
  { value: 'notes/reading', label: '随笔笔记 / 阅读' },
  { value: 'finance', label: '基金理财' },
  { value: 'data', label: '数据分析' },
];

export const IMAGE_ROOT = 'docs/public/images';

export interface DocMeta {
  title: string;
  date: string;
  category: string;
  tags: string[];
  description: string;
}

export interface PublishOptions extends DocMeta {
  section: string;
  slug: string;
  body: string;
  sourcePath: string;
  syncImages: boolean;
}

export interface PublishResult {
  path: string;
  fileSha: string;
  commitSha: string;
  htmlUrl: string;
  existed: boolean;
  images: { uploaded: number; reused: number; failed: string[] };
}

// ---------- frontmatter ----------

export function splitFrontmatter(text: string): { data: Record<string, unknown>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/.exec(text);
  if (!m) return { data: {}, body: text };
  let data: Record<string, unknown> = {};
  try {
    const parsed = parseYaml(m[1]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = {};
  }
  return { data, body: text.slice(m[0].length) };
}

function needsQuote(s: string): boolean {
  if (s === '') return true;
  if (/^[\s]|[\s]$/.test(s)) return true;
  if (/[:#\[\]{}&*!|>'"%@`,]/.test(s)) return true;
  if (/^(true|false|null|~|yes|no)$/i.test(s)) return true;
  if (/^-?\d+(\.\d+)?$/.test(s)) return true;
  return false;
}

function yamlScalar(v: unknown): string {
  const s = String(v ?? '');
  return needsQuote(s) ? JSON.stringify(s) : s;
}

/**
 * 生成 frontmatter：5 个站点字段固定在最前，其余自定义字段原样保留在后面。
 * date 不加引号，和仓库里现有文章的写法一致。
 */
export function buildMarkdown(meta: DocMeta, body: string, preserved: Record<string, unknown> = {}): string {
  const lines: string[] = ['---'];
  lines.push(`title: ${yamlScalar(meta.title)}`);
  lines.push(`date: ${meta.date}`);
  if (meta.category) lines.push(`category: ${yamlScalar(meta.category)}`);
  if (meta.tags.length) lines.push(`tags: [${meta.tags.map(yamlScalar).join(', ')}]`);
  if (meta.description) lines.push(`description: ${yamlScalar(meta.description)}`);

  const consumed = new Set(['title', 'date', 'category', 'tags', 'description']);
  for (const key of Object.keys(preserved)) {
    if (consumed.has(key)) continue;
    const val = preserved[key];
    if (val === undefined || val === null) continue;
    if (Array.isArray(val)) {
      lines.push(`${key}: [${val.map(yamlScalar).join(', ')}]`);
    } else if (typeof val === 'object') {
      lines.push(`${key}: ${JSON.stringify(val)}`);
    } else if (typeof val === 'boolean' || typeof val === 'number') {
      lines.push(`${key}: ${val}`);
    } else {
      lines.push(`${key}: ${yamlScalar(val)}`);
    }
  }
  lines.push('---', '');

  const cleanBody = body.replace(/^\s*\n/, '');
  return lines.join('\n') + '\n' + cleanBody + (cleanBody.endsWith('\n') ? '' : '\n');
}

// ---------- slug ----------

export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .replace(/\.md$/i, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/[\\?%*:|"<>\s]+/g, '-')
    .replace(/-+/g, '-');
}

export function docPath(section: string, slug: string): string {
  return `docs/${section}/${slug}.md`;
}

// ---------- 图片 ----------

function hash8(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36).slice(0, 8);
}

/** 图片文件名规范：小写、ascii、短横线；纯中文名回退为 image-<hash> */
export function safeImageName(name: string): string {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const clean = base
    .normalize('NFKD')
    .replace(/[^\w\-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  const safeBase =
    clean && /^[a-z]/.test(clean) ? clean.replace(/_/g, '-') : `image-${hash8(name)}`;
  return ext ? `${safeBase}.${ext}` : safeBase;
}

export function imagePublicPath(section: string, slug: string, fileName: string): string {
  // docs/public/images → /images（站点 base 固定为 /）
  const pubRoot = IMAGE_ROOT.replace(/^docs\/public/, '');
  return `${pubRoot}/${section}/${slug}/${fileName}`;
}

export function imageRepoPath(section: string, slug: string, fileName: string): string {
  return `${IMAGE_ROOT}/${section}/${slug}/${fileName}`;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

interface ImageStat {
  uploaded: number;
  reused: number;
  failed: string[];
}

function resolveVaultImage(app: App, rawTarget: string, sourcePath: string): TFile | null {
  let target = rawTarget.trim();
  if (/^https?:\/\//i.test(target)) return null;
  target = target.replace(/^<|>$/g, '').split('#')[0].split('?')[0];
  const byPath = app.metadataCache.getFirstLinkpathDest(target, sourcePath);
  if (byPath) return byPath;
  const direct = app.vault.getAbstractFileByPath(target);
  if (direct instanceof TFile) return direct;
  // 兜底：按文件名在库里找唯一匹配
  const base = target.split('/').pop() || target;
  const hits = app.vault
    .getFiles()
    .filter((f) => f.name === base || f.path.endsWith('/' + target));
  return hits.length === 1 ? hits[0] : null;
}

async function uploadOne(
  app: App,
  ref: RepoRef,
  token: string,
  file: TFile,
  section: string,
  slug: string
): Promise<{ ok: boolean; reused: boolean; reason?: string; publicPath: string }> {
  const fileName = safeImageName(file.name);
  const repoPath = imageRepoPath(section, slug, fileName);
  const pub = imagePublicPath(section, slug, fileName);

  if (file.stat.size > MAX_IMAGE_BYTES) {
    return { ok: false, reused: false, reason: `${file.name} 超过 5 MB`, publicPath: pub };
  }

  const data = await app.vault.readBinary(file);
  const bytes = new Uint8Array(data);

  // 已存在则复用（同一个 slug 重复推送时不必重传）
  let sha: string | undefined;
  try {
    const res = await ghRequest(
      token,
      'GET',
      `/repos/${ref.owner}/${ref.repo}/contents/${encodePath(repoPath)}?ref=${encodeURIComponent(ref.branch)}`
    );
    const j = res.json || {};
    if (j && !Array.isArray(j) && j.sha) {
      sha = String(j.sha);
      if (Number(j.size) === bytes.length) {
        return { ok: true, reused: true, publicPath: pub };
      }
    }
  } catch (e) {
    if (!(e instanceof GitHubError && e.status === 404)) {
      return { ok: false, reused: false, reason: `${file.name} 检查失败`, publicPath: pub };
    }
  }

  try {
    const body: Record<string, unknown> = {
      message: `images: ${slug}/${fileName}`,
      content: bytesToBase64(bytes),
      branch: ref.branch,
    };
    if (sha) body.sha = sha;
    await ghRequest(
      token,
      'PUT',
      `/repos/${ref.owner}/${ref.repo}/contents/${encodePath(repoPath)}`,
      body
    );
    return { ok: true, reused: false, publicPath: pub };
  } catch (e: any) {
    return {
      ok: false,
      reused: false,
      reason: `${file.name} 上传失败：${e?.message || '未知错误'}`,
      publicPath: pub,
    };
  }
}

/**
 * 把笔记里的本地图片搬到 docs/public/images/{section}/{slug}/ 并重写引用。
 * - [[wikilink]] 与 ![](相对路径) 都支持
 * - 网络图片、已在 public 下的绝对路径不动
 */
export async function syncImages(
  app: App,
  ref: RepoRef,
  token: string,
  markdown: string,
  section: string,
  slug: string,
  sourcePath: string
): Promise<{ markdown: string; stat: ImageStat }> {
  const stat: ImageStat = { uploaded: 0, reused: 0, failed: [] };
  const jobs: Array<{ raw: string; file: TFile; alt: string }> = [];

  const wikiRe = /!\[\[([^\]|]+)(\|[^\]]*)?\]\]/g;
  const mdRe = /!\[([^\]]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g;

  let m: RegExpExecArray | null;
  while ((m = wikiRe.exec(markdown)) !== null) {
    const file = resolveVaultImage(app, m[1], sourcePath);
    if (file) jobs.push({ raw: m[0], file, alt: (m[2] || '').replace(/^\|/, '') });
  }
  while ((m = mdRe.exec(markdown)) !== null) {
    if (/^https?:\/\//i.test(m[2])) continue;
    if (m[2].startsWith('/images/')) continue;
    const file = resolveVaultImage(app, m[2], sourcePath);
    if (file) jobs.push({ raw: m[0], file, alt: m[1] });
  }

  if (!jobs.length) return { markdown, stat };

  const replacements = new Map<string, string>();
  for (const job of jobs) {
    if (replacements.has(job.raw)) continue;
    const r = await uploadOne(app, ref, token, job.file, section, slug);
    if (!r.ok) {
      stat.failed.push(r.reason || job.file.name);
      continue;
    }
    if (r.reused) stat.reused++;
    else stat.uploaded++;
    replacements.set(job.raw, `![${job.alt || job.file.basename}](${r.publicPath})`);
  }

  let out = markdown;
  for (const [from, to] of replacements) {
    out = out.split(from).join(to);
  }
  return { markdown: out, stat };
}

// ---------- 主流程 ----------

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

export type StepReporter = (step: number, label: string) => void;

export async function publishArticle(
  app: App,
  ref: RepoRef,
  token: string,
  opts: PublishOptions,
  onStep: StepReporter = () => {}
): Promise<PublishResult> {
  onStep(1, '读取笔记');

  const path = docPath(opts.section, opts.slug);
  let body = opts.body;

  onStep(2, '校验路径');

  if (opts.syncImages) {
    onStep(3, '同步图片');
    const r = await syncImages(app, ref, token, body, opts.section, opts.slug, opts.sourcePath);
    body = r.markdown;
    onStep(4, '生成 frontmatter');
    const content = buildMarkdown(opts, body);
    return commit(app, ref, token, path, content, opts, r.stat, onStep);
  }

  onStep(4, '生成 frontmatter');
  const content = buildMarkdown(opts, body);
  return commit(app, ref, token, path, content, opts, { uploaded: 0, reused: 0, failed: [] }, onStep);
}

async function commit(
  app: App,
  ref: RepoRef,
  token: string,
  path: string,
  content: string,
  opts: PublishOptions,
  images: ImageStat,
  onStep: StepReporter
): Promise<PublishResult> {
  onStep(5, '提交到 GitHub');

  const existing = await getFile(token, ref, path);
  const existed = existing !== null;
  const message = `${existed ? 'docs: 更新文章《' : 'docs: 新增文章《'}${opts.title}》`;

  try {
    const res = await ghRequest(
      token,
      'PUT',
      `/repos/${ref.owner}/${ref.repo}/contents/${encodePath(path)}`,
      {
        message,
        content: encodeText(content),
        branch: ref.branch,
        ...(existing ? { sha: existing.sha } : {}),
      }
    );
    const j = res.json || {};
    onStep(6, '等待部署');
    return {
      path,
      fileSha: String(j.content?.sha || ''),
      commitSha: String(j.commit?.sha || ''),
      htmlUrl: String(j.commit?.html_url || `https://github.com/${ref.owner}/${ref.repo}/commits/${ref.branch}`),
      existed,
      images,
    };
  } catch (e) {
    if (e instanceof GitHubError && (e.status === 409 || e.status === 422)) {
      throw new ConflictError('远端文件在提交前被改动过，请重新打开面板再推一次');
    }
    throw e;
  }
}
