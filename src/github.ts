import { requestUrl } from 'obsidian';

export interface RepoRef {
  owner: string;
  repo: string;
  branch: string;
}

export class GitHubError extends Error {
  status: number;
  body: string;
  constructor(status: number, message: string, body = '') {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
    this.body = body;
  }
}

export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  json: any;
  text: string;
}

const API = 'https://api.github.com';

/** 统一的 GitHub 请求封装。走 Obsidian 的 requestUrl，桌面端与移动端都不受 CORS 限制。 */
export async function ghRequest(
  token: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown
): Promise<RawResponse> {
  const url = path.startsWith('http') ? path : API + path;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'obsidian-windata-publisher',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await requestUrl({
    url,
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    throw: false,
  });

  const lower: Record<string, string> = {};
  const rawHeaders = (res.headers || {}) as Record<string, string>;
  for (const k of Object.keys(rawHeaders)) lower[k.toLowerCase()] = rawHeaders[k];

  let json: any = null;
  try {
    json = res.json;
  } catch {
    json = null;
  }

  const out: RawResponse = { status: res.status, headers: lower, json, text: res.text || '' };

  if (res.status >= 400) {
    const msg =
      (json && typeof json.message === 'string' && json.message) ||
      `GitHub 返回 ${res.status}`;
    throw new GitHubError(res.status, msg, out.text);
  }
  return out;
}

export function readHeader(headers: Record<string, string>, name: string): string {
  return headers[name.toLowerCase()] || '';
}

/** 转义仓库内的路径（保持斜杠，只编码各段） */
export function encodePath(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

// ---------- base64（不依赖 Node Buffer，移动端可用） ----------

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + chunk)) as unknown as number[]
    );
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function encodeText(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

export function decodeText(b64: string): string {
  return new TextDecoder('utf-8').decode(base64ToBytes(b64));
}

// ---------- 具体接口 ----------

export interface RepoInfo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  canPush: boolean;
  permissions: Record<string, boolean>;
}

export async function getRepo(token: string, owner: string, repo: string): Promise<RepoInfo> {
  const res = await ghRequest(token, 'GET', `/repos/${owner}/${repo}`);
  const j = res.json || {};
  const perms = (j.permissions || {}) as Record<string, boolean>;
  return {
    fullName: j.full_name || `${owner}/${repo}`,
    private: Boolean(j.private),
    defaultBranch: j.default_branch || 'main',
    canPush: Boolean(perms.push),
    permissions: perms,
  };
}

export interface FileMeta {
  sha: string;
  size: number;
  content: string;
}

/** 取文件；不存在返回 null。内容为 UTF-8 文本。 */
export async function getFile(
  token: string,
  ref: RepoRef,
  path: string
): Promise<FileMeta | null> {
  try {
    const res = await ghRequest(
      token,
      'GET',
      `/repos/${ref.owner}/${ref.repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref.branch)}`
    );
    const j = res.json || {};
    if (Array.isArray(j)) return null;
    return {
      sha: String(j.sha || ''),
      size: Number(j.size || 0),
      content: j.content ? decodeText(String(j.content)) : '',
    };
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  }
}

/** 目录列表；不存在返回 null */
export async function getDir(
  token: string,
  ref: RepoRef,
  path: string
): Promise<Array<{ name: string; path: string; type: string; sha: string }> | null> {
  try {
    const res = await ghRequest(
      token,
      'GET',
      `/repos/${ref.owner}/${ref.repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref.branch)}`
    );
    if (!Array.isArray(res.json)) return null;
    return res.json.map((n: any) => ({
      name: n.name,
      path: n.path,
      type: n.type,
      sha: n.sha,
    }));
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  }
}

export interface PutResult {
  sha: string;
  htmlUrl: string;
  commitSha: string;
}

/** 写入（新建或更新）一个 base64 文本文件。不传 sha 表示新建。 */
export async function putFile(
  token: string,
  ref: RepoRef,
  path: string,
  base64Content: string,
  message: string,
  sha?: string
): Promise<PutResult> {
  const body: Record<string, unknown> = {
    message,
    content: base64Content,
    branch: ref.branch,
  };
  if (sha) body.sha = sha;
  const res = await ghRequest(
    token,
    'PUT',
    `/repos/${ref.owner}/${ref.repo}/contents/${encodePath(path)}`,
    body
  );
  const j = res.json || {};
  return {
    sha: String(j.content?.sha || ''),
    htmlUrl: String(j.content?.html_url || ''),
    commitSha: String(j.commit?.sha || ''),
  };
}

/** 上传二进制文件（图片）。 */
export async function putBinary(
  token: string,
  ref: RepoRef,
  path: string,
  bytes: Uint8Array,
  message: string,
  sha?: string
): Promise<PutResult> {
  return putFile(token, ref, path, bytesToBase64(bytes), message, sha);
}

/**
 * 写权限探测：创建一个不可达的 dangling blob。
 * 不会被任何分支/提交引用，不触发构建，GC 会自动回收；用它验证 Contents:write 是否真的生效。
 */
export async function probeWrite(token: string, owner: string, repo: string): Promise<boolean> {
  try {
    await ghRequest(token, 'POST', `/repos/${owner}/${repo}/git/blobs`, {
      content: `windata-publisher write probe ${new Date().toISOString()}`,
      encoding: 'utf-8',
    });
    return true;
  } catch (e) {
    if (e instanceof GitHubError && (e.status === 403 || e.status === 404)) return false;
    throw e;
  }
}

export async function listTree(
  token: string,
  ref: RepoRef
): Promise<Array<{ path: string; type: string; sha: string }>> {
  const res = await ghRequest(
    token,
    'GET',
    `/repos/${ref.owner}/${ref.repo}/git/trees/${encodeURIComponent(ref.branch)}?recursive=1`
  );
  const tree = (res.json && res.json.tree) || [];
  return tree.map((n: any) => ({ path: n.path, type: n.type, sha: n.sha }));
}
