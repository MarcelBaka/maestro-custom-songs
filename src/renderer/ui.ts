export function $<T extends HTMLElement = HTMLElement>(sel: string): T {
  const e = document.querySelector<T>(sel);
  if (!e) throw new Error(`missing element ${sel}`);
  return e;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Array<string | Node>): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

export function button(label: string, onClick: () => void, cls = ""): HTMLButtonElement {
  const b = el("button", cls ? { class: cls } : {}, label);
  b.onclick = onClick;
  return b;
}

export function toast(msg: string, kind: "info" | "warn" | "error" = "info"): void {
  const t = el("div", { class: `toast ${kind}` }, msg);
  document.querySelector("#toasts")!.append(t);
  setTimeout(() => t.remove(), kind === "error" ? 8000 : 4000);
}
