import { describe, expect, it } from "vitest";
import { cueTarget, customEnsemble, ensembleName, GROUPS, parseEnsemble, playersAt, playersOf, PRESETS, type EnsembleId } from "../src/core/ensemble";
import * as arg from "../src/core/ipc-args";
import { figuresOf } from "../src/core/seating";
import { CUE_INSTRUMENTS } from "../src/core/types";
import { filterMusicians, filterSeats, musicianId, stageSource } from "../unreal-adapter/src/ensembles";
import { CUE_TARGET_NAMES, getProfile } from "../unreal-adapter/src/gesture-mapper";
import type { PropValue } from "../unreal-adapter/src/pak/properties";

const presets = Object.keys(PRESETS) as EnsembleId[];
/** Every mix a player can tick: 127 non-empty sets of the seven groups. */
const mixes = Array.from({ length: 2 ** GROUPS.length - 1 }, (_, n) => customEnsemble(GROUPS.filter((_g, i) => ((n + 1) >> i) & 1)));

describe("who performs a song", () => {
  it("accepts presets and mixes of known groups only", () => {
    for (const e of [...presets, ...mixes]) expect(parseEnsemble(e)).toBe(e);
    expect(parseEnsemble("custom:choirCenter+strings+strings")).toBe("custom:strings+choirCenter");
    for (const bad of ["", "custom:", "custom:strings+", "custom:dragons", "toString", "opera", 3, null, undefined, {}]) expect(parseEnsemble(bad)).toBeNull();
    expect(arg.ensemble("jazz")).toBe("jazz");
    expect(() => arg.ensemble("custom:../../x")).toThrow(arg.IpcArgError);
  });
  it("always points a circle at somebody who is on the stage", () => {
    for (const e of [...presets, ...mixes]) for (const cue of CUE_INSTRUMENTS) {
      const t = cueTarget(e, cue);
      expect(playersAt(e, t).length, `${e}: ${cue} → ${t}`).toBeGreaterThan(0);
    }
  });
  it("keeps every circle where it is with the default orchestra", () => {
    const names = getProfile("maestro-27226664-v2").cueInstruments;
    for (const cue of CUE_INSTRUMENTS) expect(CUE_TARGET_NAMES[cueTarget("orchestra", cue)]).toBe(names[cue]);
    expect(stageSource("orchestra")).toBeNull();
  });
  it("hands circles over to those who are there", () => {
    expect(cueTarget("choir", "tutti")).toBe("choir");
    expect(cueTarget("choir", "violin1")).toBe("choirLeft");
    expect(cueTarget("smallChoir", "timpani")).toBe("choirCenter");
    expect(cueTarget("soloViolin", "tutti")).toBe("violinSolo");
    expect(cueTarget("jazz", "strings")).toBe("piano"); // a lone double bass is not a string section
    expect(cueTarget("jazz", "violin1")).toBe("saxophone");
    expect(cueTarget("jazz", "brass")).toBe("brass");
  });
  it("has a place on the drawn stage for everyone, the nearest last", () => {
    for (const e of [...presets, ...mixes]) {
      const f = figuresOf(e);
      expect(new Set(f.map((x) => x.player)), e).toEqual(new Set(playersOf(e)));
      expect(f.every((x, i) => !i || f[i - 1]!.ahead >= x.ahead)).toBe(true);
    }
    expect(figuresOf("soloViolin")).toHaveLength(1);
    expect(figuresOf("smallChoir")).toHaveLength(27);
    expect(ensembleName("custom:strings+choirCenter")).toBe("Strings, Choir, centre");
  });
});

describe("our copy of a stage setup", () => {
  const seat = (id: number, musician: string, hidden = false): PropValue => ({ kind: "struct", structName: "SeatConfig", fields: [
    { name: "SeatId", type: "IntProperty", arrayIndex: 0, value: { kind: "int", value: id } },
    { name: "MusicianId", type: "NameProperty", arrayIndex: 0, value: { kind: "name", value: musician } },
    { name: "bHideSeat", type: "BoolProperty", arrayIndex: 0, value: { kind: "bool", value: hidden } },
  ] });
  const seats: PropValue = { kind: "array", innerType: "StructProperty", innerStruct: "SeatConfig", items: [seat(0, "BassDrum", true), seat(39, "Viola"), seat(50, "ViolinSolo"), seat(51, "None", true)] };
  const read = (v: PropValue) => (v.kind === "array" ? v.items.map((i) => (i.kind === "struct" ? i.fields.map((f) => ("value" in f.value ? f.value.value : "")).join(" ") : "")) : []);
  it("empties the seats of those who were not picked and leaves the template alone", () => {
    expect(read(filterSeats(seats, new Set(["BassDrum"])))).toEqual(["0 BassDrum true", "39 None true", "50 None true", "51 None true"]);
    expect(read(seats)[1]).toBe("39 Viola false");
  });
  it("seats the soloist in the centre", () => {
    const s = stageSource("soloViolin")!;
    expect(read(filterSeats(seats, s.keep!, s.move))).toEqual(["0 None true", "39 ViolinSolo false", "50 None true", "51 None true"]);
  });
  it("says so when the game's setup has no such musician", () => {
    const map: PropValue = { kind: "map", keyType: "NameProperty", valueType: "ObjectProperty", entries: [[{ kind: "name", value: "Choir_Center" }, { kind: "object", value: -3 }], [{ kind: "name", value: "Viola" }, { kind: "object", value: -4 }]] };
    const only = filterMusicians(map, new Set([musicianId("choirCenter")]));
    expect(only.kind === "map" && only.entries).toHaveLength(1);
    expect(() => filterMusicians(map, new Set(["Theremin"]))).toThrow(/lacks Theremin/);
  });
});
