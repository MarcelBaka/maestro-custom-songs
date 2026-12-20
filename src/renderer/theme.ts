import { sanitizeThemeId, THEME_IDS, THEMES, themeCssVars, type ThemeId } from "../core/themes";
import { setCanvasTheme } from "./waveform";

const KEY = "mcs.theme";

/** Applies a look to the whole window: CSS variables for the page, palette for the canvases. Remembered. */
export function applyTheme(id: ThemeId): void {
  const t = THEMES[id];
  const root = document.documentElement;
  for (const [k, v] of Object.entries(themeCssVars(t))) root.style.setProperty(k, v);
  root.dataset.theme = id;
  setCanvasTheme(t);
  localStorage.setItem(KEY, id);
  const sel = document.querySelector<HTMLSelectElement>("#theme-select");
  if (sel && sel.value !== id) sel.value = id;
}

export function currentTheme(): ThemeId {
  return sanitizeThemeId(document.documentElement.dataset.theme);
}

/** Fills the header picker and applies the stored choice (call before the first frame is drawn). */
export function initThemePicker(): void {
  const sel = document.querySelector<HTMLSelectElement>("#theme-select")!;
  for (const id of THEME_IDS) {
    const o = document.createElement("option");
    o.value = id;
    o.textContent = THEMES[id].name;
    o.title = THEMES[id].description;
    sel.appendChild(o);
  }
  sel.onchange = () => applyTheme(sanitizeThemeId(sel.value));
  applyTheme(sanitizeThemeId(localStorage.getItem(KEY)));
}
