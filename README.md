# Windata Publisher

把 Obsidian 笔记一键发布到 GitHub 上的 VitePress 文档站（默认目标：`moyansuyu/windata` 的 `docs/`）。支持选择栏目、同步图片、令牌验权，写入的 frontmatter 与站点自带写作后台完全一致。

## 功能

- 命令 / 侧边栏图标 / 右键菜单三个入口：`推送当前笔记到枕树听风`
- 推送面板：标题、栏目 + 文件名、日期、分类、标签、摘要，右侧实时预览站点效果与 frontmatter 原文
- 图片自动上传到 `docs/public/images/{栏目}/{文件名}/` 并重写正文引用
- 令牌验权：身份、有效期、仓库可见性、写权限五步逐条检查
- 覆盖保护：远端已有同名文件时提示，并携带 sha 提交，冲突会被 GitHub 拒绝而不是静默覆盖
- 移动端可用（不依赖 Node `Buffer`，统一走 Obsidian `requestUrl`）

## 安装

### 社区插件市场

设置 → 第三方插件 → 浏览 → 搜索 `Windata Publisher` → 安装并启用。

### 手动安装

1. 从 [Releases](https://github.com/moyansuyu/obsidian-windata-publisher/releases/latest) 下载 `main.js`、`manifest.json`、`styles.css`。
2. 放进 `<vault>/.obsidian/plugins/windata-publisher/`。
3. 重启 Obsidian，在「设置 → 第三方插件」里启用。

### 从源码构建

```bash
npm install
npm run build
```

## 配置

1. 打开 设置 → Windata Publisher，填写仓库 `moyansuyu` / `windata`，分支 `main`。
2. 点「生成新令牌」，跳到 GitHub 预填好的创建页：
   - Repository access → **Only select repositories** → `windata`
   - Permissions → **Contents: Read and write**（Metadata 会自动带上 Read-only）
   - 设置过期时间，生成后复制 `github_pat_…`
3. 粘到「访问令牌」里，点「验证并保存」。

> GitHub 不提供读取已有令牌的 API —— 令牌只在生成时显示一次。插件能做的是把你送到正确的创建页并帮你验权，不能替你从设置页「拉取」旧令牌。

## 验权做了什么

点「验证并保存」会依次执行：

| 步骤 | 请求 | 判断 |
|---|---|---|
| 身份 | `GET /user` | 令牌是否有效、当前登录账号 |
| 有效期 | 响应头 `github-authentication-token-expiration` | 剩余天数，≤14 天给警告 |
| 仓库 | `GET /repos/{owner}/{repo}` | 仓库可见、`permissions.push` |
| 目录 | `GET /contents/docs` | 分支名是否正确、docs 结构 |
| 写权限 | `POST /git/blobs` | 创建一个不可达的 dangling blob，验证 Contents 写权限 |

最后一步创建的 blob 不会被任何提交引用，不触发构建，GitHub 会自行回收，比「试写临时文件再删」干净。

## 推送规则

| 项 | 值 |
|---|---|
| 路径 | `docs/{栏目}/{文件名}.md` |
| 栏目 | 随笔笔记 / 随笔、随笔笔记 / 阅读、基金理财、数据分析 |
| frontmatter | `title` / `date` / `category` / `tags[]` / `description`，其余原字段保留 |
| 图片 | `docs/public/images/{栏目}/{文件名}/{图片名}`，正文引用 `/images/...` |

字段与路径和站点自带的 `docs/public/admin.html` 写作后台完全一致，两个入口写出来的文章结构相同。

## 权限与隐私

- 插件只访问 `api.github.com`，只读写你在设置里指定的那一个仓库。
- 令牌保存在插件自己的 `data.json`（vault 内，明文）—— 请给令牌设置过期时间，并只勾选单个仓库。
- 不收集任何遥测数据，不发起第三方请求。

## 开发

```bash
npm run dev          # 监听构建
npm run typecheck    # tsc --noEmit
node test/smoke.mjs  # 纯函数冒烟测试
```

## License

MIT © [moyansuyu](https://github.com/moyansuyu)
