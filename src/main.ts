import { Notice, Plugin, TFile } from 'obsidian';
import { DEFAULT_SETTINGS, WindataSettingTab, WindataSettings } from './settings';
import { PushModal } from './modal';
import { RepoRef } from './github';
import { verifyToken } from './auth';

export default class WindataPlugin extends Plugin {
  settings: WindataSettings = { ...DEFAULT_SETTINGS };

  async onload(): Promise<void> {
    await this.loadSettings();

    this.addRibbonIcon('send', '推送到枕树听风', () => {
      void this.pushActive();
    });

    this.addCommand({
      id: 'push-current-note',
      name: '推送当前笔记到枕树听风',
      checkCallback: (checking: boolean) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== 'md') return false;
        if (!checking) void this.pushFile(file);
        return true;
      },
    });

    this.addCommand({
      id: 'verify-token',
      name: '验证 GitHub 令牌',
      callback: async () => {
        if (!this.settings.token) {
          new Notice('还没有填写令牌，请先到设置里填写');
          this.openSettings();
          return;
        }
        new Notice('正在验证…');
        try {
          const res = await verifyToken(this.settings.token, this.ref());
          this.settings.lastVerifyAt = res.at;
          this.settings.lastVerifyOk = res.ok;
          this.settings.lastVerifySummary = res.ok
            ? `@${res.login}`
            : (res.checks.find((c) => c.level === 'fail')?.detail ?? '验证未通过');
          await this.saveSettings();
          new Notice(
            res.ok
              ? `验证通过：@${res.login}，可以推送到 ${this.settings.owner}/${this.settings.repo}`
              : `验证未通过：${this.settings.lastVerifySummary}`
          );
        } catch (e: any) {
          new Notice('验证失败：' + (e?.message || '未知错误'));
        }
      },
    });

    // 文件右键菜单
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (file instanceof TFile && file.extension === 'md') {
          menu.addItem((item) =>
            item
              .setTitle('推送到枕树听风')
              .setIcon('send')
              .onClick(() => void this.pushFile(file as TFile))
          );
        }
      })
    );

    this.addSettingTab(new WindataSettingTab(this.app, this));
  }

  onunload(): void {
    // 无后台任务需要清理
  }

  ref(): RepoRef {
    return {
      owner: this.settings.owner,
      repo: this.settings.repo,
      branch: this.settings.branch,
    };
  }

  private async pushActive(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== 'md') {
      new Notice('请先打开一个 Markdown 笔记');
      return;
    }
    await this.pushFile(file);
  }

  private async pushFile(file: TFile): Promise<void> {
    if (!this.settings.token) {
      new Notice('还没有配置 GitHub 令牌，先到设置里填一下');
      this.openSettings();
      return;
    }
    if (!this.settings.lastVerifyOk) {
      new Notice('令牌还没验证通过，正在验证…');
      try {
        const res = await verifyToken(this.settings.token, this.ref());
        this.settings.lastVerifyAt = res.at;
        this.settings.lastVerifyOk = res.ok;
        this.settings.lastVerifySummary = res.ok ? `@${res.login}` : '验证未通过';
        await this.saveSettings();
        if (!res.ok) {
          new Notice('验证未通过：' + (res.checks.find((c) => c.level === 'fail')?.detail ?? ''));
          this.openSettings();
          return;
        }
      } catch (e: any) {
        new Notice('验证失败：' + (e?.message || '未知错误'));
        this.openSettings();
        return;
      }
    }

    const raw = await this.app.vault.read(file);
    new PushModal(this.app, this, file, raw).open();
  }

  private openSettings(): void {
    const setting = (this.app as any).setting;
    if (setting && typeof setting.open === 'function') {
      setting.open();
      if (typeof setting.openTabById === 'function') setting.openTabById(this.manifest.id);
    }
  }

  async loadSettings(): Promise<void> {
    const data = (await this.loadData()) as Partial<WindataSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data ?? {});
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
