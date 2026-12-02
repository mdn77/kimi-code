import { createI18n, type I18n } from 'vue-i18n';
import en from './locales/en';
import ru from './locales/ru';
import zh from './locales/zh';
import { russianPluralRule } from './pluralRules';

export const messages = { en, zh, ru };

const LOCALE_STORAGE_KEY = 'kimi-locale';

export function detect(): 'en' | 'zh' | 'ru' {
  let stored: string | null = null;
  try {
    stored = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY) ?? null;
  } catch {
    stored = null;
  }
  if (stored === 'en' || stored === 'zh' || stored === 'ru') return stored;
  const language = globalThis.navigator?.language?.toLowerCase() ?? '';
  if (language.startsWith('zh')) return 'zh';
  if (language.startsWith('ru')) return 'ru';
  return 'en';
}

export type KimiI18n = I18n<typeof messages, {}, {}, string, false>;

export function createKimiI18n(opts: { locale?: string }): KimiI18n {
  const locale = opts.locale ?? detect();
  return createI18n({
    legacy: false,
    locale,
    fallbackLocale: 'en',
    messages,
    pluralRules: { ru: russianPluralRule },
    warnHtmlMessage: false,
  });
}
