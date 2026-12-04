import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from 'vue';
import { createI18n } from 'vue-i18n';
import { createKimiI18n, detect, KimiI18nKey, messages, useKimiI18n } from '../src';

type MessageTree = { [key: string]: string | MessageTree };

function flattenMessages(tree: MessageTree, prefix = ''): Record<string, string> {
  return Object.fromEntries(
    Object.entries(tree).flatMap(([key, value]) => {
      const path = prefix === '' ? key : `${prefix}.${key}`;
      return typeof value === 'string' ? [[path, value]] : Object.entries(flattenMessages(value, path));
    }),
  );
}

function placeholders(message: string): string[] {
  return [...new Set([...message.matchAll(/\{[^{}]+\}/g)].map(([placeholder]) => placeholder))].toSorted();
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createKimiI18n', () => {
  it('returns the Russian message for locale "ru"', () => {
    const i18n = createKimiI18n({ locale: 'ru' });
    expect(i18n.global.t('common.confirm')).toBe('Подтвердить');
  });

  it('uses Russian plural forms for counted messages', () => {
    const { t } = createKimiI18n({ locale: 'ru' }).global;
    expect(t('browser.downloads.timeLeft.days', 1)).toBe('1 день');
    expect(t('browser.downloads.timeLeft.days', 2)).toBe('2 дня');
    expect(t('browser.downloads.timeLeft.days', 5)).toBe('5 дней');
    expect(t('browser.downloads.timeLeft.days', 11)).toBe('11 дней');
    expect(t('browser.downloads.timeLeft.days', 21)).toBe('21 день');
  });

  it('keeps Russian keys and placeholders aligned with English', () => {
    const en = flattenMessages(messages.en);
    const ru = flattenMessages((messages as unknown as Record<string, MessageTree>).ru ?? {});
    expect(Object.keys(ru).toSorted()).toEqual(Object.keys(en).toSorted());
    const mismatches = Object.entries(en)
      .filter(([key, message]) => JSON.stringify(placeholders(ru[key] ?? '')) !== JSON.stringify(placeholders(message)))
      .map(([key]) => key);
    expect(mismatches).toEqual([]);
  });

  it('provides three complete Russian forms for every plural message', () => {
    const en = flattenMessages(messages.en);
    const ru = flattenMessages((messages as unknown as Record<string, MessageTree>).ru);
    const invalid = Object.entries(en)
      .filter(([, message]) => message.includes(' | '))
      .filter(([key, message]) => {
        const forms = ru[key]?.split(' | ') ?? [];
        return forms.length !== 3 || forms.some((form) => JSON.stringify(placeholders(form)) !== JSON.stringify(placeholders(message)));
      })
      .map(([key]) => key);
    expect(invalid).toEqual([]);
  });

  it('detects Russian from the saved preference', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'ru' });
    vi.stubGlobal('navigator', { language: 'en-US' });
    expect(detect()).toBe('ru');
  });

  it('detects Russian from the browser language', () => {
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('navigator', { language: 'ru-RU' });
    expect(detect()).toBe('ru');
  });
  it('returns the Chinese message for locale "zh"', () => {
    const i18n = createKimiI18n({ locale: 'zh' });
    expect(i18n.global.t('filePreview.copyCode')).toBe('复制代码');
  });

  it('returns the English message for locale "en"', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('filePreview.copyCode')).toBe('Copy code');
  });

  it('names the conversation being submitted and reports rating and attachment failures in Chinese', () => {
    const { t } = createKimiI18n({ locale: 'zh' }).global;
    expect(t('feedback.uploadConversation')).toBe('同时提交本次会话记录');
    expect(t('feedback.undoFailed')).toBe('取消评价失败');
    expect(t('feedback.uploadFailed', { names: '诊断日志' })).toBe('诊断日志提交失败');
    expect(t('feedback.retryUpload')).toBe('重试提交');
  });

  it('provides paste-image auto-mention settings copy in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('settings.composerSection')).toBe('Composer');
    expect(i18n.global.t('settings.pasteImageAutoMention')).toBe('Auto-mention pasted images');
    expect(i18n.global.t('settings.pasteImageAutoMentionHint')).toBe('Add an @ mention when you paste an image into the composer');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('settings.composerSection')).toBe('输入框');
    expect(i18n.global.t('settings.pasteImageAutoMention')).toBe('粘贴图片时自动提及');
    expect(i18n.global.t('settings.pasteImageAutoMentionHint')).toBe('在输入框中粘贴图片时自动添加 @ 提及');
  });

  it('provides inline slash trigger settings copy in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('settings.inlineSlashTrigger')).toBe('Use / for skills in drafts');
    expect(i18n.global.t('settings.inlineSlashTriggerHint')).toBe(
      'Type / in a draft to open the skills list and insert a skill tag',
    );
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('settings.inlineSlashTrigger')).toBe('正文中使用 / 唤起技能');
    expect(i18n.global.t('settings.inlineSlashTriggerHint')).toBe('在正文中输入 / 打开技能列表，选中后插入技能标签');
  });

  it('renders effort switch confirmation titles in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('model.switchEffortConfirmTitle', { from: 'high', to: 'max' })).toBe(
      'Confirm effort switch from high to max?',
    );
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('model.switchEffortConfirmTitle', { from: 'high', to: 'max' })).toBe(
      '确认把思考强度由 high 切换到 max？',
    );
  });

  it('renders the /goal description in full (pipe chars are escaped literals, not plural separators)', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('commands.goal.desc')).toBe(
      'Create/control a goal: /goal <objective>, /goal pause|resume|cancel',
    );
  });

  it('renders cron field labels in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('tools.cron.field.id')).toBe('ID');
    expect(i18n.global.t('tools.cron.field.cron')).toBe('Cron expression');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('tools.cron.field.id')).toBe('标识符');
    expect(i18n.global.t('tools.cron.field.cron')).toBe('Cron 表达式');
  });

  it('renders the worktree base row copy in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('worktreeSession.createdFrom', { ref: 'origin/main' })).toBe('Worktree from origin/main');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('worktreeSession.createdFrom', { ref: 'origin/main' })).toBe('工作树-基于 origin/main 创建');
  });

  it('renders workspace section heading in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('account.workspaceSection')).toBe('Workspace');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('account.workspaceSection')).toBe('工作空间');
  });
});

describe('useKimiI18n', () => {
  it('prefers the app-provided KimiI18nKey over the global vue-i18n', () => {
    const globalI18n = createI18n({
      legacy: false,
      locale: 'en',
      messages: { en: { filePreview: { copyCode: 'GLOBAL' } } },
    });
    const app = createApp({});
    app.use(globalI18n);
    app.provide(KimiI18nKey, { t: (key: string) => `INJECTED:${key}` });

    let resolved = '';
    app.runWithContext(() => {
      resolved = useKimiI18n().t('filePreview.copyCode');
    });
    expect(resolved).toBe('INJECTED:filePreview.copyCode');
  });
});
