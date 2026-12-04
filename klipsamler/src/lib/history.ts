/**
 * Husker hvilke klip der er importeret før (gemt lokalt i browseren med localStorage).
 * Kun filnavn og størrelse gemmes – aldrig selve videoerne.
 */
const KEY = 'klipsamler.importhistorik.v1';
const MAX_ENTRIES = 50000;
const SESSION_START = Date.now();

type History = Record<string, number>;

function load(): History {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as History;
  } catch {
    return {};
  }
}

export const fingerprint = (name: string, size: number) => `${name}|${size}`;

/** Var klippet importeret i en tidligere session? */
export function seenBefore(name: string, size: number): boolean {
  const first = load()[fingerprint(name, size)];
  return first != null && first < SESSION_START;
}

export function remember(files: { name: string; size: number }[]) {
  const h = load();
  const now = Date.now();
  for (const f of files) {
    const k = fingerprint(f.name, f.size);
    if (h[k] == null) h[k] = now;
  }
  let entries = Object.entries(h);
  if (entries.length > MAX_ENTRIES) {
    entries = entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_ENTRIES);
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* fuld eller utilgængelig localStorage – historikken er kun en hjælp */
  }
}

export function historySize(): number {
  return Object.keys(load()).length;
}

export function forgetAll() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignorer */
  }
}
