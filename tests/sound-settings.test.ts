import { describe, expect, it } from "vitest";
import { DEFAULT_SOUND, formatSound, sanitizeSound } from "../src/core/sound-settings";

describe("sound settings", () => {
  it("starts with the bass reduced", () => {
    expect(DEFAULT_SOUND.bass).toBeLessThan(0);
    expect(sanitizeSound(null)).toEqual(DEFAULT_SOUND);
  });
  it("clamps values and falls back per field for anything invalid", () => {
    expect(sanitizeSound({ music: 3, bass: -40, mid: "4", treble: "loud", clicks: -1 })).toEqual({ music: 1, bass: -12, mid: 4, treble: DEFAULT_SOUND.treble, clicks: 0 });
    expect(sanitizeSound("garbage")).toEqual(DEFAULT_SOUND);
  });
  it("formats slider values", () => {
    expect(formatSound("bass", -6)).toBe("-6 dB");
    expect(formatSound("treble", 3)).toBe("+3 dB");
    expect(formatSound("mid", 0)).toBe("0 dB");
    expect(formatSound("music", 0.85)).toBe("85%");
  });
});
