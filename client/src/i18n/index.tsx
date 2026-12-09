/* English / Urdu strings (generated from the Android resources) with Android-style %1$d formatting and RTL. */
import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { en, ur, type StringKey } from './strings';
import type { Language } from '../data/settings';

export type { StringKey };

/** Android/Java-style positional formatting: %1$d %2$s %1$.1f and %% (Locale.US digits, like the app). */
export function format(template: string, args: readonly (string | number)[]): string {
  let auto = 0;
  return template.replace(/%(?:(\d+)\$)?(\.\d+)?([dsf%])/g, (_m, pos: string | undefined, prec: string | undefined, conv: string) => {
    if (conv === '%') return '%';
    const v = args[pos ? Number(pos) - 1 : auto++];
    if (v === undefined) return '';
    if (conv === 'd') return String(Math.trunc(Number(v)));
    if (conv === 'f') return Number(v).toFixed(prec ? Number(prec.slice(1)) : 6);
    return String(v);
  });
}

export function translate(lang: Language, key: StringKey, ...args: (string | number)[]): string {
  const t = (lang === 'ur' ? ur[key] : undefined) ?? en[key] ?? key;
  return args.length ? format(t, args) : t;
}

export type T = ((key: StringKey, ...args: (string | number)[]) => string) & { lang?: Language };

/** A translator bound to one language (carries `.lang` for web-only strings). */
export function translator(lang: Language): T {
  return Object.assign((k: StringKey, ...a: (string | number)[]) => translate(lang, k, ...a), { lang });
}

interface I18n { lang: Language; t: T; dir: 'ltr' | 'rtl' }
const Ctx = createContext<I18n>({ lang: 'en', t: translator('en'), dir: 'ltr' });

export function I18nProvider({ lang, children }: { lang: Language; children: ReactNode }) {
  const value = useMemo<I18n>(() => ({ lang, dir: lang === 'ur' ? 'rtl' : 'ltr', t: translator(lang) }), [lang]);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = value.dir;
  }, [lang, value.dir]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useI18n = () => useContext(Ctx);
export const useT = () => useContext(Ctx).t;
