import { App, PluginSettingTab, Setting, Notice } from 'obsidian';
import type WindataPlugin from './main';
import { SECTIONS } from './publisher';
import { TOKEN_LIST_URL, TOKEN_NEW_URL, expiryText, tokenKindLabel, verifyToken, VerifyResult } from './auth';

export interface WindataSettings {
  owner: string;
  repo: string;
  branch: string;
  token: string;
  defaultSection: string;
  syncImages: boolean;
  lastVerifyAt: number;
  lastVerifyOk: boolean;
  lastVerifySummary: string;
}

export const DEFAULT_SETTINGS: WindataSettings = {
  owner: 'moyansuyu',
  repo: 'windata',
  branch: 'main',
  token: '',
  defaultSection: 'notes/essays',
  syncImages: true,
  lastVerifyAt: 0,
  lastVerifyOk: false,
  lastVerifySummary: '',
};

export class WindataSettingTab extends PluginSettingTab {
  plugin: WindataPlugin;
  private resultEl: HTMLElement | null = null;

  constructor(app: App, plugin: WindataPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass('windata-settings');

    // ---------- 仓库 ----------
    new Setting(containerEl).setName('仓库').setHeading();
    containerEl.createEl('p', {
      cls: 'windata-desc',
      text: '内容写入这个仓库的 docs/ 目录，提交后由 EdgeOne Pages 自动构建部署。',
    });

    new Setting(containerEl)
      .setName('仓库')
      .setDesc('owner/repo')
      .addText((t) =>
        t
          .setPlaceholder('moyansuyu')
          .setValue(this.plugin.settings.owner)
          .onChange(async (v) => {
            this.plugin.settings.owner = v.trim() || 'moyansuyu';
            await this.plugin.saveSettings();
          })
      )
      .addText((t) =>
        t
          .setPlaceholder('windata')
          .setValue(this.plugin.settings.repo)
          .onChange(async (v) => {
            this.plugin.settings.repo = v.trim() || 'windata';
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('分支')
      .setDesc('通常是 main')
      .addText((t) =>
        t.setValue(this.plugin.settings.branch).onChange(async (v) => {
          this.plugin.settings.branch = v.trim() || 'main';
          await this.plugin.saveSettings();
        })
      );

    // ---------- 令牌 ----------
    new Setting(containerEl).setName('身份验证').setHeading();

    const tokenSetting = new Setting(containerEl)
      .setName('访问令牌')
      .setDesc(
        'Fine-grained PAT，需要 Contents = Read and write。令牌只存在本地 data.json，不会上传到任何地方。'
      )
      .addText((t) => {
        t.inputEl.type = 'password';
        t.inputEl.addClass('windata-token-input');
        t.setPlaceholder('github_pat_… 或 ghp_…')
          .setValue(this.plugin.settings.token)
          .onChange(async (v) => {
            this.plugin.settings.token = v.trim();
            await this.plugin.saveSettings();
            this.setDirty();
          });
        t.inputEl.addEventListener('focus', () => {
          t.inputEl.type = 'text';
        });
        t.inputEl.addEventListener('blur', () => {
          t.inputEl.type = 'password';
        });
      });

    tokenSetting.addButton((b) =>
      b
        .setButtonText('验证并保存')
        .setCta()
        .onClick(async () => {
          b.setDisabled(true);
          b.setButtonText('验证中…');
          try {
            const res = await verifyToken(this.plugin.settings.token, this.plugin.ref());
            this.plugin.settings.lastVerifyAt = res.at;
            this.plugin.settings.lastVerifyOk = res.ok;
            this.plugin.settings.lastVerifySummary = res.ok
              ? `@${res.login} · ${tokenKindLabel(res.tokenKind)}`
              : '验证未通过';
            await this.plugin.saveSettings();
            this.renderResult(res);
            new Notice(res.ok ? '验证通过，可以推送了' : '验证未通过，请看下方逐项结果');
          } catch (e: any) {
            new Notice('验证失败：' + (e?.message || '未知错误'));
          } finally {
            b.setDisabled(false);
            b.setButtonText('验证并保存');
          }
        })
    );

    new Setting(containerEl)
      .setName('获取令牌')
      .setDesc('GitHub 不提供「读取已有令牌」的接口，令牌只在生成时显示一次；下面会打开预填好的创建页。')
      .addButton((b) =>
        b.setButtonText('生成新令牌').onClick(() => {
          window.open(TOKEN_NEW_URL, '_blank');
        })
      )
      .addButton((b) =>
        b.setButtonText('打开令牌列表').onClick(() => {
          window.open(TOKEN_LIST_URL, '_blank');
        })
      );

    containerEl.createEl('div', {
      cls: 'windata-token-hint',
      text:
        '创建时：Repository access 选 Only select repositories → windata；Permissions → Contents 选 Read and write；' +
        'Metadata 会自动带上 Read-only。生成后复制以 github_pat_ 开头的字符串粘到上面。',
    });

    this.resultEl = containerEl.createDiv({ cls: 'windata-verify-slot' });
    if (this.plugin.settings.lastVerifyAt) {
      this.renderCachedResult();
    }

    // ---------- 推送默认值 ----------
    new Setting(containerEl).setName('推送').setHeading();

    new Setting(containerEl)
      .setName('默认分区')
      .setDesc('打开推送面板时默认选中的栏目')
      .addDropdown((d) => {
        for (const s of SECTIONS) d.addOption(s.value, s.label);
        d.setValue(this.plugin.settings.defaultSection).onChange(async (v) => {
          this.plugin.settings.defaultSection = v;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName('同步图片')
      .setDesc('把笔记里的本地图片上传到 docs/public/images/{栏目}/{文件名}/ 并重写引用')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.syncImages).onChange(async (v) => {
          this.plugin.settings.syncImages = v;
          await this.plugin.saveSettings();
        })
      );

    containerEl.createEl('div', {
      cls: 'windata-footnote',
      text: '插件版本 0.1.0 · 字段与站点 admin.html 写作后台保持一致',
    });
  }

  private setDirty(): void {
    if (!this.resultEl) return;
    this.resultEl.empty();
  }

  private renderCachedResult(): void {
    if (!this.resultEl) return;
    this.resultEl.empty();
    const s = this.plugin.settings;
    const box = this.resultEl.createDiv({
      cls: 'windata-verify ' + (s.lastVerifyOk ? 'is-ok' : 'is-fail'),
    });
    box.createDiv({ cls: 'windata-verify-head', text: s.lastVerifyOk ? '上次验证通过' : '上次验证未通过' });
    box.createDiv({ cls: 'windata-verify-sub', text: s.lastVerifySummary });
  }

  private renderResult(res: VerifyResult): void {
    if (!this.resultEl) return;
    this.resultEl.empty();

    const box = this.resultEl.createDiv({
      cls: 'windata-verify ' + (res.ok ? 'is-ok' : 'is-fail'),
    });

    const head = box.createDiv({ cls: 'windata-verify-head' });
    head.createSpan({ text: res.ok ? '验证通过' : '验证未通过' });
    if (res.login) {
      head.createSpan({ cls: 'windata-verify-user', text: `@${res.login}` });
    }

    const meta = box.createDiv({ cls: 'windata-verify-meta' });
    meta.createSpan({ text: tokenKindLabel(res.tokenKind) });
    if (res.expiresAt || res.expiresRaw) {
      meta.createSpan({ text: '到期 ' + expiryText(res.expiresAt) });
    }
    if (res.repoPrivate !== undefined) {
      meta.createSpan({ text: res.repoPrivate ? '私有仓库' : '公开仓库' });
    }

    const list = box.createDiv({ cls: 'windata-checks' });
    for (const c of res.checks) {
      const row = list.createDiv({ cls: 'windata-check is-' + c.level });
      row.createSpan({ cls: 'windata-check-dot' });
      const txt = row.createDiv({ cls: 'windata-check-txt' });
      txt.createDiv({ cls: 'windata-check-label', text: c.label });
      txt.createDiv({ cls: 'windata-check-detail', text: c.detail });
    }
  }
}
