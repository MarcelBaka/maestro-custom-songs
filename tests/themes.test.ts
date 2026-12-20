import { describe, expect, it } from "vitest";
import { contrast, DEFAULT_THEME, sanitizeThemeId, THEME_IDS, THEMES, themeCssVars } from "../src/core/themes";

describe("themes", () => {
  it("has the seven looks from the design file, studio first as the default", () => {
    expect(THEME_IDS).toHaveLength(7);
    expect(DEFAULT_THEME).toBe("studio");
    for (const id of THEME_IDS) expect(THEMES[id].id).toBe(id);
    expect(THEME_IDS.map((id) => THEMES[id].name[0]).join("")).toBe("ABCDEFG");
  });
  it("falls back to the default for unknown stored values", () => {
    expect(sanitizeThemeId("pastel")).toBe("pastel");
    expect(sanitizeThemeId("nope")).toBe("studio");
    expect(sanitizeThemeId(null)).toBe("studio");
  });
  it("exports every CSS variable the stylesheet uses", () => {
    const vars = themeCssVars(THEMES.sheet);
    for (const k of ["--bg", "--panel", "--line", "--text", "--muted", "--accent", "--on-accent", "--ok", "--warn", "--bad", "--btn", "--btn-line", "--input", "--font", "--font-head", "--radius"]) expect(vars[k]).toBeTruthy();
    expect(vars["color-scheme"]).toBe("light");
    expect(themeCssVars(THEMES.neon)["color-scheme"]).toBe("dark");
  });
  it.each(THEME_IDS)("%s stays readable", (id) => {
    const t = THEMES[id];
    expect(contrast(t.text, t.bg)).toBeGreaterThanOrEqual(7);
    expect(contrast(t.text, t.panel)).toBeGreaterThanOrEqual(7);
    expect(contrast(t.muted, t.panel)).toBeGreaterThanOrEqual(3);
    expect(contrast(t.onAccent, t.accent)).toBeGreaterThanOrEqual(3);
    for (const lane of t.lanes) expect(contrast(t.canvas.noteText, lane)).toBeGreaterThanOrEqual(2.4);
    expect(new Set(t.lanes).size).toBe(6);
  });
});
