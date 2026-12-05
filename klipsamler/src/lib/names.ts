/** Tidsstempel til filnavne: 2025-09-06_16-31-28 (lokal tid). */
export const stampOf = (ms: number) => {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
};

/** Gør et brugernavn sikkert som filnavn. */
export const safeName = (t: string) => t.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

/** "<base> <navn>" – eller bare base, hvis navnet er tomt eller kun består af ulovlige tegn. */
export const withTitle = (base: string, title?: string) => {
  const t = title ? safeName(title) : '';
  return t ? `${base} ${t}` : base;
};
