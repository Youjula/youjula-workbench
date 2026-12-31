/** Interface language is a host preference. Never use localized labels as file or record IDs. */
export type UiLanguage = "zh" | "en";
export type LanguagePreference = "auto" | UiLanguage;

export function normalizeLanguage(value: unknown): LanguagePreference {
  return value === "zh" || value === "en" ? value : "auto";
}

export function resolveUiLanguage(value: LanguagePreference, hostLocale: string): UiLanguage {
  if (value !== "auto") return value;
  return /^zh(?:$|[-_])/i.test(hostLocale) ? "zh" : "en";
}

let current: UiLanguage = "zh";
const listeners = new Set<() => void>();

export function getUiLanguage(): UiLanguage {
  return current;
}

export function setUiLanguage(language: UiLanguage) {
  if (language === current) return;
  current = language;
  for (const listener of listeners) listener();
}

export function subscribeUiLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function tr(zh: string, en: string): string {
  return current === "en" ? en : zh;
}
