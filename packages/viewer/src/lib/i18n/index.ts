import React, { createContext, useContext, useMemo } from "react";
import { en } from "./en";
import { zh } from "./zh";

export type UiLocale = "zh" | "en";
export type UiLang = "system" | UiLocale;

type DeepString<T> = T extends string
  ? string
  : T extends (...args: infer A) => string
    ? (...args: A) => string
    : T extends readonly unknown[]
      ? { [K in keyof T]: DeepString<T[K]> }
      : T extends Record<string, unknown>
        ? { [K in keyof T]: DeepString<T[K]> }
        : T;

export type Messages = DeepString<typeof zh>;

export { zh, en };

export function detectBrowserLocale(
  nav?: Pick<Navigator, "language" | "languages">,
): UiLocale {
  const target = nav ?? (typeof navigator !== "undefined" ? navigator : undefined);
  if (!target) return "zh";
  const candidates = target.languages?.length
    ? target.languages
    : target.language
      ? [target.language]
      : [];
  for (const raw of candidates) {
    const tag = raw.trim().toLowerCase();
    if (!tag) continue;
    if (tag === "zh" || tag.startsWith("zh-")) return "zh";
    if (tag === "en" || tag.startsWith("en-")) return "en";
    return "en";
  }
  return "zh";
}

export function resolveUiLocale(
  uiLang: UiLang,
  browserLocale?: UiLocale,
): UiLocale {
  return uiLang === "system" ? (browserLocale ?? detectBrowserLocale()) : uiLang;
}

export function getMessages(locale: UiLocale = "zh"): Messages {
  return locale === "en" ? en : zh;
}

interface I18nContextValue {
  locale: UiLocale;
  t: Messages;
}

const I18nContext = createContext<I18nContextValue>({
  locale: "zh",
  t: zh,
});

export const I18nProvider: React.FC<{
  locale: UiLocale;
  children: React.ReactNode;
}> = ({ locale, children }) => {
  const value = useMemo<I18nContextValue>(
    () => ({ locale, t: getMessages(locale) }),
    [locale],
  );
  return React.createElement(I18nContext.Provider, { value }, children);
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
