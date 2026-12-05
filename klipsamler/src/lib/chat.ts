/**
 * Kobler videoer til samtaler ud fra Snapchats chat_history.json.
 *
 * Udtrækket har (i nyere versioner) en liste af beskeder pr. samtale, og beskeder med medier har
 * et felt med medie-ID'er (fx "Media IDs": "b~EiASF… | b~Ab12…"). Videofilerne i chat_media/
 * hedder "<dato>_<medie-ID>.mp4". Formatet er ikke dokumenteret og har ændret sig over tid, så
 * fortolkningen er bevidst løs: alle tekstfelter i en besked, der ligner medie-ID'er, bruges.
 */

export type ChatIndex = Map<string, string>;

const ID_RE = /(b~[A-Za-z0-9_\-+=/.]{6,}|media[A-Za-z0-9_\-]{6,})/g;

function idsIn(value: unknown, out: string[]) {
  if (typeof value === 'string') {
    for (const m of value.matchAll(ID_RE)) out.push(m[1]);
  } else if (Array.isArray(value)) value.forEach((v) => idsIn(v, out));
}

function messageTitle(msg: Record<string, unknown>, fallback: string): string {
  const t = msg['Conversation Title'];
  return typeof t === 'string' && t.trim() ? t.trim() : fallback;
}

/** Læser chat_history.json og returnerer medie-ID → samtalenavn. */
export function parseChatHistory(text: string): ChatIndex {
  const index: ChatIndex = new Map();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return index;
  }
  if (!data || typeof data !== 'object') return index;
  const visit = (name: string, messages: unknown) => {
    if (!Array.isArray(messages)) return;
    for (const msg of messages) {
      if (!msg || typeof msg !== 'object') continue;
      const m = msg as Record<string, unknown>;
      const ids: string[] = [];
      for (const [k, v] of Object.entries(m)) if (/media/i.test(k) || /id/i.test(k)) idsIn(v, ids);
      const title = messageTitle(m, name);
      for (const id of ids) if (!index.has(id)) index.set(id, title);
    }
  };
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (Array.isArray(value)) visit(key, value);
    // Ældre format: { "Received Saved Chat History": [...], ... } med "From"/"To" pr. besked.
    else if (value && typeof value === 'object') for (const [k2, v2] of Object.entries(value)) visit(k2, v2);
  }
  // Ældre format med samtalen i "From"/"To": navngiv efter modparten.
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (!/chat history/i.test(key) || !Array.isArray(value)) continue;
    for (const msg of value) {
      if (!msg || typeof msg !== 'object') continue;
      const m = msg as Record<string, unknown>;
      const who = typeof m.From === 'string' ? m.From : typeof m.To === 'string' ? m.To : null;
      if (!who) continue;
      const ids: string[] = [];
      Object.values(m).forEach((v) => idsIn(v, ids));
      for (const id of ids) index.set(id, who);
    }
  }
  return index;
}

/** Finder samtalen for en videofil ud fra dens navn. */
export function conversationFor(fileName: string, index: ChatIndex): string | null {
  if (!index.size) return null;
  const base = fileName.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/^\d{4}-\d{2}-\d{2}_/, '');
  const direct = index.get(base);
  if (direct) return direct;
  for (const m of base.matchAll(ID_RE)) {
    const hit = index.get(m[1]);
    if (hit) return hit;
  }
  // Delvise ID'er (filnavnet kan være afkortet, eller ID'et i JSON kan have et præfiks).
  if (base.length >= 8) for (const [id, name] of index) if (id.includes(base) || base.includes(id)) return name;
  return null;
}
