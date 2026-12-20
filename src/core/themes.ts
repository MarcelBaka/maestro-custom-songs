/**
 * Looks for the app, matching the design sets A–G in the Figma prototype file. A theme only changes colours,
 * fonts and corner radius (stored in the app, never in projects or packages).
 */
export interface Theme {
  id: ThemeId;
  name: string;
  description: string;
  dark: boolean;
  /** Page and panels */
  bg: string;
  panel: string;
  line: string;
  text: string;
  muted: string;
  accent: string;
  /** Text on accent-filled buttons */
  onAccent: string;
  ok: string;
  warn: string;
  bad: string;
  /** Buttons and inputs */
  button: string;
  buttonLine: string;
  input: string;
  font: string;
  headFont: string;
  /** Corner radius for buttons and panels, px */
  radius: number;
  /** Lane colours, by lane number: 0=Down, 1=Left, 2=Right, 3=Up, 4=DownLeft, 5=DownRight */
  lanes: [string, string, string, string, string, string];
  /** Timeline canvas */
  canvas: {
    bg: string;
    gutter: string;
    rowLine: string;
    bar: string;
    beat: string;
    sub: string;
    wave: string;
    /** Arrow on a note */
    noteText: string;
    /** Playhead, selection and hover outlines */
    strong: string;
    noteRadius: number;
    previewTop: string;
    previewBottom: string;
  };
}

export const THEME_IDS = ["studio", "concert", "daylight", "neon", "sheet", "terminal", "pastel"] as const;
export type ThemeId = (typeof THEME_IDS)[number];

const SANS = 'system-ui, "Segoe UI", sans-serif';
const SERIF = '"Playfair Display", Georgia, "Times New Roman", serif';
const MONO = '"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace';

export const THEMES: Record<ThemeId, Theme> = {
  studio: {
    id: "studio", name: "A · Studio", description: "Dark and calm, indigo accent (the original look)", dark: true,
    bg: "#15171c", panel: "#1d2027", line: "#2c313b", text: "#e6e8ee", muted: "#8a93a6", accent: "#7f8cff", onAccent: "#0f1117",
    ok: "#06d6a0", warn: "#ffd166", bad: "#ff5c5c", button: "#2a2f3a", buttonLine: "#39404d", input: "#101216",
    font: SANS, headFont: SANS, radius: 6, lanes: ["#ff6b6b", "#ffd166", "#06d6a0", "#4cc9f0", "#c77dff", "#ff9f68"],
    canvas: { bg: "#15171c", gutter: "#1d2027", rowLine: "#262a33", bar: "#566070", beat: "#363c48", sub: "#23272f", wave: "#7f8cff", noteText: "#15171c", strong: "#ffffff", noteRadius: 8, previewTop: "#0d0e13", previewBottom: "#1b1d26" },
  },
  concert: {
    id: "concert", name: "B · Concert Hall", description: "Deep burgundy and gold, serif headings", dark: true,
    bg: "#1a1214", panel: "#241a1d", line: "#3a2a2e", text: "#f3e9dc", muted: "#a8968a", accent: "#d4a64a", onAccent: "#1a1214",
    ok: "#7fc98a", warn: "#e8b84f", bad: "#e5626a", button: "#2f2226", buttonLine: "#4a363b", input: "#140d0f",
    font: SANS, headFont: SERIF, radius: 6, lanes: ["#d9666b", "#e0b04f", "#7fbf7f", "#6fa8dc", "#b48ead", "#e39a6b"],
    canvas: { bg: "#1a1214", gutter: "#241a1d", rowLine: "#2e2124", bar: "#6b5357", beat: "#43333a", sub: "#2a1e21", wave: "#d4a64a", noteText: "#1a1214", strong: "#f3e9dc", noteRadius: 8, previewTop: "#120c0e", previewBottom: "#2a1c20" },
  },
  daylight: {
    id: "daylight", name: "C · Daylight", description: "Light and clean, blue accent", dark: false,
    bg: "#f5f7fb", panel: "#ffffff", line: "#dde2ea", text: "#1c2230", muted: "#667085", accent: "#3b5bdb", onAccent: "#ffffff",
    ok: "#0b8a5f", warn: "#b7700a", bad: "#d92d20", button: "#ffffff", buttonLine: "#cfd5df", input: "#ffffff",
    font: SANS, headFont: SANS, radius: 8, lanes: ["#e03131", "#e8890c", "#0ca678", "#1c7ed6", "#9c36b5", "#d9480f"],
    canvas: { bg: "#ffffff", gutter: "#f2f4f8", rowLine: "#e6e9ef", bar: "#a9b1c0", beat: "#d3d8e1", sub: "#eceff4", wave: "#3b5bdb", noteText: "#ffffff", strong: "#1c2230", noteRadius: 8, previewTop: "#eef2fa", previewBottom: "#dfe5f1" },
  },
  neon: {
    id: "neon", name: "D · Neon Stage", description: "Black stage with glowing magenta and cyan", dark: true,
    bg: "#0a0614", panel: "#140c24", line: "#2a1d45", text: "#f1eaff", muted: "#9a8cc0", accent: "#ff2bd6", onAccent: "#0a0614",
    ok: "#4ade80", warn: "#facc15", bad: "#fb7185", button: "#1d1233", buttonLine: "#3a2862", input: "#07040e",
    font: SANS, headFont: SANS, radius: 10, lanes: ["#fb7185", "#facc15", "#4ade80", "#22d3ee", "#c084fc", "#fb923c"],
    canvas: { bg: "#0a0614", gutter: "#140c24", rowLine: "#1c1230", bar: "#5b3f8f", beat: "#2f2150", sub: "#170f29", wave: "#22d3ee", noteText: "#0a0614", strong: "#ffffff", noteRadius: 10, previewTop: "#05020b", previewBottom: "#1c0f33" },
  },
  sheet: {
    id: "sheet", name: "E · Sheet Music", description: "Cream paper, ink black and oxblood red", dark: false,
    bg: "#f6f1e7", panel: "#fffdf8", line: "#ddd2be", text: "#1e1a16", muted: "#7a6f60", accent: "#9e2b25", onAccent: "#fffdf8",
    ok: "#2f6b3a", warn: "#a86b12", bad: "#b3261e", button: "#fffdf8", buttonLine: "#d3c6ae", input: "#fffdf8",
    font: SANS, headFont: SERIF, radius: 3, lanes: ["#9e2b25", "#b07a1f", "#3f7a4a", "#3b5b8c", "#6b4c8a", "#8a5a2b"],
    canvas: { bg: "#fffdf8", gutter: "#f1eadb", rowLine: "#e6dcc8", bar: "#6e6457", beat: "#cfc3ad", sub: "#ece4d4", wave: "#3a332c", noteText: "#fffdf8", strong: "#9e2b25", noteRadius: 3, previewTop: "#fbf7ee", previewBottom: "#efe6d4" },
  },
  terminal: {
    id: "terminal", name: "F · Terminal", description: "Green-on-black monospace, sharp corners", dark: true,
    bg: "#0b0f0c", panel: "#101612", line: "#1f2b22", text: "#c8f7d0", muted: "#6f9a78", accent: "#39ff88", onAccent: "#0b0f0c",
    ok: "#39ff88", warn: "#ffd580", bad: "#ff6e6e", button: "#121a14", buttonLine: "#2a3b2e", input: "#070a08",
    font: MONO, headFont: MONO, radius: 2, lanes: ["#ff6e6e", "#ffd580", "#39ff88", "#5ccfe6", "#c792ea", "#ff9e64"],
    canvas: { bg: "#0b0f0c", gutter: "#101612", rowLine: "#16201a", bar: "#2f6b40", beat: "#1d3324", sub: "#121a15", wave: "#39ff88", noteText: "#0b0f0c", strong: "#c8f7d0", noteRadius: 2, previewTop: "#050806", previewBottom: "#0f1a12" },
  },
  pastel: {
    id: "pastel", name: "G · Pastel", description: "Soft lavender, round white cards and round notes", dark: false,
    bg: "#f5f3ff", panel: "#ffffff", line: "#e6e1f5", text: "#2a2540", muted: "#7c7598", accent: "#7c5cfa", onAccent: "#ffffff",
    ok: "#1f9d6b", warn: "#c27c0e", bad: "#d9465b", button: "#ffffff", buttonLine: "#ddd6f3", input: "#ffffff",
    font: SANS, headFont: SANS, radius: 14, lanes: ["#f06a8e", "#d98a1e", "#23a37e", "#5b9bfa", "#a66cf0", "#e0743a"],
    canvas: { bg: "#ffffff", gutter: "#faf9ff", rowLine: "#efebfa", bar: "#c3b8ec", beat: "#e4def7", sub: "#f3f0fc", wave: "#b9a8ff", noteText: "#ffffff", strong: "#7c5cfa", noteRadius: 17, previewTop: "#f7f5ff", previewBottom: "#e9e4fb" },
  },
};

export const DEFAULT_THEME: ThemeId = "studio";

/** Accepts anything (e.g. a stored value) and returns a known theme id. */
export function sanitizeThemeId(v: unknown): ThemeId {
  return typeof v === "string" && (THEME_IDS as readonly string[]).includes(v) ? (v as ThemeId) : DEFAULT_THEME;
}

/** CSS custom properties for a theme, applied on the document root. */
export function themeCssVars(t: Theme): Record<string, string> {
  return {
    "--bg": t.bg, "--panel": t.panel, "--line": t.line, "--text": t.text, "--muted": t.muted, "--accent": t.accent,
    "--on-accent": t.onAccent, "--ok": t.ok, "--warn": t.warn, "--bad": t.bad, "--btn": t.button, "--btn-line": t.buttonLine,
    "--input": t.input, "--font": t.font, "--font-head": t.headFont, "--radius": `${t.radius}px`, "color-scheme": t.dark ? "dark" : "light",
  };
}

/** WCAG contrast ratio between two #rrggbb colours (used by tests to keep every theme readable). */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
