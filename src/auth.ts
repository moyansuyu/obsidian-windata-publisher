import { ghRequest, getRepo, getDir, probeWrite, readHeader, RepoRef } from './github';

export type TokenKind = 'fine-grained' | 'classic' | 'oauth' | 'app' | 'unknown';

export type CheckLevel = 'ok' | 'warn' | 'fail';

export interface VerifyCheck {
  label: string;
  level: CheckLevel;
  detail: string;
}

export interface VerifyResult {
  at: number;
  ok: boolean;
  fatal: boolean;
  login?: string;
  name?: string;
  avatar?: string;
  tokenKind: TokenKind;
  expiresAt?: string;
  expiresRaw?: string;
  scopes?: string;
  repoPrivate?: boolean;
  canPush?: boolean;
  defaultBranch?: string;
  checks: VerifyCheck[];
}

export function detectTokenKind(token: string): TokenKind {
  const t = token.trim();
  if (t.startsWith('github_pat_')) return 'fine-grained';
  if (t.startsWith('ghp_')) return 'classic';
  if (t.startsWith('gho_')) return 'oauth';
  if (t.startsWith('ghs_')) return 'app';
  return 'unknown';
}

export function tokenKindLabel(kind: TokenKind): string {
  switch (kind) {
    case 'fine-grained':
      return 'Fine-grained PAT';
    case 'classic':
      return 'Classic PAT';
    case 'oauth':
      return 'OAuth（GitHub 登录）';
    case 'app':
      return 'GitHub App';
    default:
      return '未识别的令牌';
  }
}

/** GitHub 的到期头形如 "2026-12-31 00:00:00 UTC" */
function parseExpiry(raw: string): string | undefined {
  if (!raw) return undefined;
  const normalized = /UTC$/i.test(raw) ? raw.replace(/\s*UTC$/i, 'Z').replace(' ', 'T') : raw;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString();
}

export function daysLeft(iso?: string): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  return Math.floor(ms / 86400000);
}

/**
 * 分五步验权：身份 → 到期 → 仓库可见 → 分支/目录可读 → 实测写权限。
 *
 * 第五步用「创建一个 dangling blob」来验证 Contents:write：
 * 该对象不会被任何 commit 引用，不会触发 CI，也不会出现在文件树里，
 * 比「试写一个临时文件再删掉」干净，但能真实反映写权限。
 */
export async function verifyToken(token: string, ref: RepoRef): Promise<VerifyResult> {
  const checks: VerifyCheck[] = [];
  const result: VerifyResult = {
    at: Date.now(),
    ok: false,
    fatal: false,
    tokenKind: detectTokenKind(token),
    checks,
  };

  if (!token || !token.trim()) {
    checks.push({ label: '令牌', level: 'fail', detail: '还没有填写访问令牌' });
    return result;
  }

  // 1. 身份
  let userRes;
  try {
    userRes = await ghRequest(token, 'GET', '/user');
  } catch (e: any) {
    const status = e?.status ?? 0;
    result.fatal = true;
    checks.push({
      label: '令牌有效',
      level: 'fail',
      detail:
        status === 401
          ? '令牌无效或已被撤销（401）'
          : status === 403
          ? '请求被拒绝（403），可能触发了速率限制'
          : `无法连接 GitHub：${e?.message || '未知错误'}`,
    });
    return result;
  }

  const user = userRes.json || {};
  result.login = user.login;
  result.name = user.name || undefined;
  result.avatar = user.avatar_url || undefined;
  checks.push({
    label: '令牌有效',
    level: 'ok',
    detail: `已登录为 @${user.login}`,
  });

  // 2. 类型 / 到期 / scope
  const expiryRaw = readHeader(userRes.headers, 'github-authentication-token-expiration');
  const scopes = readHeader(userRes.headers, 'x-oauth-scopes');
  result.expiresRaw = expiryRaw || undefined;
  result.expiresAt = parseExpiry(expiryRaw);
  result.scopes = scopes || undefined;

  if (expiryRaw) {
    const left = daysLeft(result.expiresAt);
    const when = result.expiresAt
      ? new Date(result.expiresAt).toISOString().slice(0, 10)
      : expiryRaw;
    if (left === null) {
      checks.push({ label: '有效期', level: 'warn', detail: `到期时间无法解析：${expiryRaw}` });
    } else if (left < 0) {
      checks.push({ label: '有效期', level: 'fail', detail: `已于 ${when} 过期` });
    } else if (left <= 14) {
      checks.push({ label: '有效期', level: 'warn', detail: `${when} 到期，只剩 ${left} 天` });
    } else {
      checks.push({ label: '有效期', level: 'ok', detail: `${when} 到期，还剩 ${left} 天` });
    }
  } else if (result.tokenKind === 'classic') {
    checks.push({
      label: '有效期',
      level: 'warn',
      detail: 'Classic PAT 未设置过期时间，建议换成 fine-grained 并设定有效期',
    });
  } else {
    checks.push({ label: '有效期', level: 'warn', detail: 'GitHub 未返回到期信息，无法判断' });
  }

  if (scopes) {
    const hasRepo = scopes.split(',').map((s) => s.trim()).includes('repo');
    checks.push({
      label: '权限范围',
      level: hasRepo ? 'ok' : 'fail',
      detail: hasRepo ? `scope：${scopes}` : `缺少 repo 权限（当前：${scopes || '空'}）`,
    });
  } else if (result.tokenKind === 'fine-grained') {
    checks.push({
      label: '权限范围',
      level: 'ok',
      detail: 'Fine-grained：权限按仓库单独授予，下面逐项实测',
    });
  }

  // 3. 仓库可见性
  try {
    const info = await getRepo(token, ref.owner, ref.repo);
    result.repoPrivate = info.private;
    result.canPush = info.canPush;
    result.defaultBranch = info.defaultBranch;
    checks.push({
      label: '仓库可访问',
      level: 'ok',
      detail: `${info.fullName}（${info.private ? '私有' : '公开'}）`,
    });
    checks.push({
      label: '推送权限',
      level: info.canPush ? 'ok' : 'fail',
      detail: info.canPush
        ? 'permissions.push = true'
        : 'permissions.push = false，令牌没有该仓库的写权限',
    });
  } catch (e: any) {
    const status = e?.status ?? 0;
    checks.push({
      label: '仓库可访问',
      level: 'fail',
      detail:
        status === 404
          ? `看不到 ${ref.owner}/${ref.repo}：仓库名写错，或令牌的 Repository access 里没有勾选它`
          : status === 403
          ? '无权访问该仓库（403）'
          : `读取仓库失败：${e?.message || '未知错误'}`,
    });
    result.ok = false;
    return result;
  }

  // 4. 分支与 docs 目录
  try {
    const dir = await getDir(token, ref, 'docs');
    if (dir === null) {
      checks.push({
        label: 'docs 目录',
        level: 'fail',
        detail: `分支 ${ref.branch} 下没有 docs 目录，检查分支名是否正确`,
      });
    } else {
      const mdCount = dir.filter((n) => n.type === 'file' && n.name.endsWith('.md')).length;
      const subDirs = dir.filter((n) => n.type === 'dir').map((n) => n.name);
      checks.push({
        label: 'docs 目录',
        level: 'ok',
        detail: `分支 ${ref.branch} · ${mdCount} 个 md · 子目录 ${subDirs.join(' / ') || '无'}`,
      });
    }
  } catch (e: any) {
    checks.push({
      label: 'docs 目录',
      level: 'warn',
      detail: `读取 docs 失败：${e?.message || '未知错误'}`,
    });
  }

  // 5. 实测写权限
  try {
    const writable = await probeWrite(token, ref.owner, ref.repo);
    checks.push({
      label: '写权限实测',
      level: writable ? 'ok' : 'fail',
      detail: writable
        ? '已成功创建一个临时对象，Contents 写权限确认可用'
        : '创建临时对象被拒绝：Fine-grained 令牌需要 Contents = Read and write',
    });
    if (!writable) result.canPush = false;
  } catch (e: any) {
    checks.push({
      label: '写权限实测',
      level: 'warn',
      detail: `写权限探测未完成：${e?.message || '未知错误'}`,
    });
  }

  result.ok = checks.every((c) => c.level !== 'fail');
  return result;
}

/**
 * 令牌创建页（预填名称与说明）。
 * 注意：GitHub 不提供「读取已有 PAT」的接口——令牌只显示一次，
 * 所以这里能做的是把用户送到正确的创建页并预填参数，生成后粘贴回来。
 */
export const TOKEN_NEW_URL =
  'https://github.com/settings/personal-access-tokens/new?name=windata-publisher&description=' +
  encodeURIComponent('Obsidian 插件：把笔记推送到 windata/docs');

export const TOKEN_LIST_URL = 'https://github.com/settings/personal-access-tokens';

export function expiryText(iso?: string): string {
  if (!iso) return '未知';
  const left = daysLeft(iso);
  const date = new Date(iso).toISOString().slice(0, 10);
  if (left === null) return date;
  if (left < 0) return `${date}（已过期）`;
  return `${date}（剩 ${left} 天）`;
}
