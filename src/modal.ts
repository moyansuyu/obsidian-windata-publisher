import { App, Modal, Notice, TFile, setIcon } from 'obsidian';
import type WindataPlugin from './main';
import { getFile } from './github';
import {
  ConflictError,
  PublishResult,
  SECTIONS,
  buildMarkdown,
  docPath,
  normalizeSlug,
  publishArticle,
  splitFrontmatter,
} from './publisher';

const STEP_LABELS = ['读取', '校验', '图片', 'frontmatter', '提交', '部署'];

function todayISO(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function plainPreview(md: string, limit = 420): string {
  const text = md
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[\[[^\]]*\]\]/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_`>#-]/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return text.slice(0, limit);
}

export class PushModal extends Modal {
  private plugin: WindataPlugin;
  private file: TFile;
  private raw: string;
  private preserved: Record<string, unknown> = {};
  private body = '';

  private title = '';
  private section = '';
  private slug = '';
  private date = todayISO();
  private category = '';
  private description = '';
  private tags: string[] = [];

  private elTitle!: HTMLInputElement;
  private elSlug!: HTMLInputElement;
  private elSection!: HTMLSelectElement;
  private elDate!: HTMLInputElement;
  private elCategory!: HTMLInputElement;
  private elTags!: HTMLInputElement;
  private elDesc!: HTMLTextAreaElement;
  private elPathLine!: HTMLElement;
  private elPathState!: HTMLElement;
  private elPvTitle!: HTMLElement;
  private elPvDate!: HTMLElement;
  private elPvCat!: HTMLElement;
  private elPvDesc!: HTMLElement;
  private elPvTags!: HTMLElement;
  private elPvBody!: HTMLElement;
  private elCode!: HTMLElement;
  private elSite!: HTMLElement;
  private elFile!: HTMLElement;
  private elCommitMsg!: HTMLInputElement;
  private elPushBtn!: HTMLButtonElement;
  private elSteps!: HTMLElement;
  private elResult!: HTMLElement;
  private elSubPath!: HTMLElement;

  private existsRemote = false;
  private busy = false;

  constructor(app: App, plugin: WindataPlugin, file: TFile, raw: string) {
    super(app);
    this.plugin = plugin;
    this.file = file;
    this.raw = raw;
  }

  async onOpen(): Promise<void> {
    const { data, body } = splitFrontmatter(this.raw);
    this.preserved = data;
    this.body = body;

    this.title = String(data.title ?? this.file.basename);
    this.date = String(data.date ?? todayISO()).slice(0, 10);
    this.category = String(data.category ?? '');
    this.description = String(data.description ?? '');
    this.section = this.plugin.settings.defaultSection;
    this.slug = normalizeSlug(this.file.basename);

    const t = data.tags;
    this.tags = Array.isArray(t) ? t.map(String) : typeof t === 'string' ? t.split(/[,，]/).map((s) => s.trim()).filter(Boolean) : [];

    this.modalEl.addClass('windata-modal-shell');
    this.contentEl.empty();
    this.contentEl.addClass('windata-modal');
    this.buildHeader();
    this.buildBody();
    this.renderPreview();

    void this.checkExisting();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  // ---------------- 结构 ----------------

  private buildHeader(): void {
    const head = this.contentEl.createDiv({ cls: 'wd-head' });
    const left = head.createDiv({ cls: 'wd-head-l' });
    left.createDiv({ cls: 'wd-title', text: '推送到枕树听风' });
    this.elSubPath = left.createDiv({ cls: 'wd-sub', text: '' });

    const right = head.createDiv({ cls: 'wd-head-r' });
    const badge = right.createDiv({ cls: 'wd-badge' });
    badge.createSpan({ cls: 'wd-dot' });
    badge.createSpan({
      text: `${this.plugin.settings.owner}/${this.plugin.settings.repo} @ ${this.plugin.settings.branch}`,
    });
  }

  private buildBody(): void {
    const bodyEl = this.contentEl.createDiv({ cls: 'wd-body' });
    const left = bodyEl.createDiv({ cls: 'wd-pane wd-pane-l' });
    const right = bodyEl.createDiv({ cls: 'wd-pane wd-pane-r' });

    this.buildForm(left);
    this.buildPreviewPane(right);
  }

  private addField(parent: HTMLElement, label: string, tip?: string): HTMLElement {
    const f = parent.createDiv({ cls: 'wd-f' });
    if (label) {
      const l = f.createDiv({ cls: 'wd-label' });
      l.createSpan({ text: label });
      if (tip) l.createSpan({ cls: 'wd-tip', text: tip });
    }
    return f;
  }

  private buildForm(parent: HTMLElement): void {
    // 标题
    let f = this.addField(parent, '标题');
    this.elTitle = f.createEl('input', { cls: 'wd-input', attr: { type: 'text' } });
    this.elTitle.value = this.title;
    this.elTitle.addEventListener('input', () => {
      this.title = this.elTitle.value;
      this.renderPreview();
    });

    // 路径
    f = this.addField(parent, '路径', '栏目 / 文件名，不带 .md');
    const row = f.createDiv({ cls: 'wd-row' });
    this.elSection = row.createEl('select', { cls: 'wd-input wd-select' });
    for (const s of SECTIONS) {
      this.elSection.createEl('option', { text: s.label, attr: { value: s.value } });
    }
    this.elSection.value = this.section;
    this.elSection.addEventListener('change', () => {
      this.section = this.elSection.value;
      this.renderPreview();
      void this.checkExisting();
    });

    const suffix = row.createDiv({ cls: 'wd-suffix' });
    this.elSlug = suffix.createEl('input', { cls: 'wd-input wd-mono', attr: { type: 'text' } });
    this.elSlug.value = this.slug;
    suffix.createEl('i', { text: '.md' });
    this.elSlug.addEventListener('input', () => {
      this.slug = normalizeSlug(this.elSlug.value) || 'untitled';
      this.renderPreview();
    });
    this.elSlug.addEventListener('blur', () => {
      this.elSlug.value = this.slug;
      void this.checkExisting();
    });

    // 日期 / 分类
    f = this.addField(parent, '');
    const two = f.createDiv({ cls: 'wd-two' });
    const c1 = two.createDiv({ cls: 'wd-col' });
    c1.createDiv({ cls: 'wd-label', text: '日期' });
    this.elDate = c1.createEl('input', { cls: 'wd-input wd-mono', attr: { type: 'date' } });
    this.elDate.value = this.date;
    this.elDate.addEventListener('input', () => {
      this.date = this.elDate.value || this.date;
      this.renderPreview();
    });

    const c2 = two.createDiv({ cls: 'wd-col' });
    c2.createDiv({ cls: 'wd-label', text: '分类' });
    this.elCategory = c2.createEl('input', { cls: 'wd-input', attr: { type: 'text' } });
    this.elCategory.value = this.category;
    this.elCategory.addEventListener('input', () => {
      this.category = this.elCategory.value;
      this.renderPreview();
    });

    // 标签
    f = this.addField(parent, '标签', '逗号分隔');
    this.elTags = f.createEl('input', { cls: 'wd-input', attr: { type: 'text' } });
    this.elTags.value = this.tags.join(', ');
    this.elTags.addEventListener('input', () => {
      this.tags = this.elTags.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      this.renderPreview();
    });

    // 摘要
    f = this.addField(parent, '摘要', '列表页展示');
    this.elDesc = f.createEl('textarea', { cls: 'wd-input wd-textarea', attr: { rows: '2' } });
    this.elDesc.value = this.description;
    this.elDesc.addEventListener('input', () => {
      this.description = this.elDesc.value;
      this.renderPreview();
    });

    // 路径预览
    f = this.addField(parent, '将要写入');
    this.elPathLine = f.createDiv({ cls: 'wd-pathline' });
    this.elPathState = f.createDiv({ cls: 'wd-warn is-new' });
  }

  private buildPreviewPane(parent: HTMLElement): void {
    const tabs = parent.createDiv({ cls: 'wd-tabs' });
    const bSite = tabs.createEl('button', { cls: 'wd-tab is-on', text: '站点效果' });
    const bFile = tabs.createEl('button', { cls: 'wd-tab', text: '文件内容' });
    tabs.createSpan({ cls: 'wd-tabs-grow', text: '实时同步' });

    const viewport = parent.createDiv({ cls: 'wd-viewport' });

    this.elSite = viewport.createDiv({ cls: 'wd-art' });
    this.elPvTitle = this.elSite.createEl('h1', { cls: 'wd-art-title' });
    const meta = this.elSite.createDiv({ cls: 'wd-art-meta' });
    this.elPvDate = meta.createSpan();
    meta.createSpan({ text: '·' });
    this.elPvCat = meta.createSpan({ cls: 'wd-art-cat' });
    this.elPvDesc = this.elSite.createDiv({ cls: 'wd-art-desc' });
    this.elSite.createEl('hr', { cls: 'wd-art-hr' });
    this.elPvBody = this.elSite.createDiv({ cls: 'wd-art-body' });
    this.elPvTags = this.elSite.createDiv({ cls: 'wd-art-tags' });

    this.elFile = viewport.createDiv({ cls: 'wd-code' });
    this.elFile.style.display = 'none';

    bSite.addEventListener('click', () => {
      bSite.addClass('is-on');
      bFile.removeClass('is-on');
      this.elSite.style.display = '';
      this.elFile.style.display = 'none';
    });
    bFile.addEventListener('click', () => {
      bFile.addClass('is-on');
      bSite.removeClass('is-on');
      this.elSite.style.display = 'none';
      this.elFile.style.display = '';
    });

    this.elResult = parent.createDiv({ cls: 'wd-result' });

    const foot = parent.createDiv({ cls: 'wd-foot' });
    const msg = foot.createDiv({ cls: 'wd-foot-msg' });
    msg.createSpan({ text: 'docs:' });
    this.elCommitMsg = msg.createEl('input', { attr: { type: 'text' } });

    const btnPreview = foot.createEl('button', { cls: 'wd-btn wd-btn-sub', text: '预览站点' });
    btnPreview.addEventListener('click', () => {
      if (!this.slug) return;
      window.open(this.siteUrl(), '_blank');
    });

    this.elPushBtn = foot.createEl('button', { cls: 'wd-btn wd-btn-main', text: '推送' });
    this.elPushBtn.addEventListener('click', () => void this.push());

    this.elSteps = parent.createDiv({ cls: 'wd-steps' });
    STEP_LABELS.forEach((label, i) => {
      const st = this.elSteps.createDiv({ cls: 'wd-step' });
      st.createSpan({ cls: 'wd-step-dot', text: String(i + 1) });
      st.createSpan({ cls: 'wd-step-label', text: label });
      if (i < STEP_LABELS.length - 1) this.elSteps.createDiv({ cls: 'wd-step-line' });
    });
    const note = parent.createDiv({ cls: 'wd-foot-note' });
    note.setText('字段与站点写作后台一致；推送后约 1 分钟自动部署上线。');
  }

  // ---------------- 渲染 ----------------

  private siteUrl(): string {
    return `https://moyansuyu.github.io/windata/${this.section}/${this.slug}`;
  }

  private renderPreview(): void {
    const path = docPath(this.section, this.slug);
    this.elSubPath.setText(path);

    this.elPathLine.empty();
    this.elPathLine.createSpan({ text: `docs/${this.section}/` });
    this.elPathLine.createEl('b', { text: `${this.slug}.md` });

    if (this.existsRemote) {
      this.elPathState.className = 'wd-warn is-exist';
      this.elPathState.setText('远端已有同名文件，本次推送会覆盖它（带 sha 提交，冲突会被拒绝）。');
    } else {
      this.elPathState.className = 'wd-warn is-new';
      this.elPathState.setText('路径可用，将新建文件。');
    }

    this.elPvTitle.setText(this.title || '无标题');
    this.elPvDate.setText(this.date.replace(/-/g, '.'));
    this.elPvCat.setText(this.category || '未分类');
    this.elPvCat.style.display = this.category ? '' : 'none';
    this.elPvDesc.setText(this.description || '');
    this.elPvDesc.style.display = this.description ? '' : 'none';
    this.elPvBody.setText(plainPreview(this.body) || '（正文为空）');

    this.elPvTags.empty();
    for (const t of this.tags) this.elPvTags.createSpan({ text: t });

    this.elCode.setText(this.currentMarkdown());
    this.elCommitMsg.value = `${this.existsRemote ? 'docs: 更新文章《' : 'docs: 新增文章《'}${this.title}》`;
  }

  private currentMarkdown(): string {
    return buildMarkdown(
      {
        title: this.title,
        date: this.date,
        category: this.category,
        tags: this.tags,
        description: this.description,
      },
      this.body,
      this.preserved
    );
  }

  private async checkExisting(): Promise<void> {
    try {
      const meta = await getFile(this.plugin.settings.token, this.plugin.ref(), docPath(this.section, this.slug));
      this.existsRemote = meta !== null;
    } catch {
      this.existsRemote = false;
    }
    this.renderPreview();
  }

  // ---------------- 推送 ----------------

  private setStep(index: number): void {
    const steps = Array.from(this.elSteps.querySelectorAll('.wd-step'));
    steps.forEach((el, i) => {
      el.classList.remove('is-on', 'is-done');
      if (i < index - 1) el.classList.add('is-done');
      if (i === index - 1) el.classList.add('is-on');
    });
  }

  private async push(): Promise<void> {
    if (this.busy) return;

    const s = this.plugin.settings;
    if (!s.token) {
      new Notice('请先在设置里填写并验证 GitHub 令牌');
      return;
    }
    if (!this.title.trim()) {
      new Notice('标题不能为空');
      return;
    }
    if (!this.slug.trim()) {
      new Notice('请填写文件名');
      return;
    }

    this.busy = true;
    this.elPushBtn.disabled = true;
    this.elPushBtn.setText('提交中…');
    this.elResult.removeClass('is-show');
    this.elResult.empty();

    try {
      const res = await publishArticle(
        this.app,
        this.plugin.ref(),
        s.token,
        {
          title: this.title.trim(),
          date: this.date,
          category: this.category.trim(),
          tags: this.tags,
          description: this.description.trim(),
          section: this.section,
          slug: this.slug,
          body: this.body,
          sourcePath: this.file.path,
          syncImages: s.syncImages,
        },
        (step) => this.setStep(step)
      );
      this.showResult(res);
    } catch (e: any) {
      this.elPushBtn.disabled = false;
      this.elPushBtn.setText('推送');
      this.elSteps.querySelectorAll('.wd-step').forEach((el) => el.classList.remove('is-on', 'is-done'));

      if (e instanceof ConflictError) {
        new Notice('冲突：' + e.message);
        this.elResult.addClass('is-show');
        this.elResult.addClass('is-err');
        this.elResult.setText(e.message);
      } else {
        new Notice('推送失败：' + (e?.message || '未知错误'));
        this.elResult.addClass('is-show');
        this.elResult.addClass('is-err');
        this.elResult.setText(String(e?.message || '未知错误'));
      }
      this.busy = false;
      return;
    }

    this.busy = false;
    this.elPushBtn.disabled = false;
    this.elPushBtn.setText('推送');
  }

  private showResult(res: PublishResult): void {
    this.elResult.empty();
    this.elResult.addClass('is-show');
    this.elResult.removeClass('is-err');
    this.elResult.addClass('is-ok');

    const head = this.elResult.createDiv({ cls: 'wd-result-head' });
    const icon = head.createSpan({ cls: 'wd-result-icon' });
    setIcon(icon, 'check');
    head.createSpan({ text: res.existed ? '已更新并提交' : '已新建并提交' });

    const meta = this.elResult.createDiv({ cls: 'wd-result-meta' });
    meta.createDiv({ text: res.path });
    meta.createDiv({
      text: `commit ${res.commitSha.slice(0, 7)} · 图片 ${res.images.uploaded} 张${
        res.images.reused ? `（复用 ${res.images.reused}）` : ''
      }`,
    });

    if (res.images.failed.length) {
      const warn = this.elResult.createDiv({ cls: 'wd-result-warn' });
      warn.setText('部分图片未上传：' + res.images.failed.join('；'));
    }

    const links = this.elResult.createDiv({ cls: 'wd-result-links' });
    const a = links.createEl('a', { text: '查看提交 →', href: res.htmlUrl });
    a.setAttr('target', '_blank');
  }
}
