// GitHub project pages on the same origin share browser storage. Keep the
// desktop app's preferences and draft bookkeeping inside this one page.
const values = new Map<string, string>();
export const yjDemoSessionStorage: Storage = {
  get length() { return values.size; },
  key: (index: number) => Array.from(values.keys())[index] ?? null,
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, String(value)); },
  removeItem: (key: string) => { values.delete(key); },
  clear: () => values.clear(),
};
