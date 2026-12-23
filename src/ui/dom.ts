/** Tiny DOM helpers shared by the interface parts. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, html = '', parent?: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (html) e.innerHTML = html;
  parent?.appendChild(e);
  return e;
}

/** localStorage throws inside sandboxed iframes and private windows; the interface must not care. */
export const store = {
  get(k: string): string | null {
    try { return localStorage.getItem('mote.' + k); } catch { return null; }
  },
  set(k: string, v: string): void {
    try { localStorage.setItem('mote.' + k, v); } catch { /* not remembered, nothing lost */ }
  },
};

export const stamp = (): string => {
  const d = new Date(), p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
