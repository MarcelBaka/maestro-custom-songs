/**
 * Reader for UE 4.27 *tagged* (versioned) property streams — the format used by Maestro's cooked
 * assets (PKG_UnversionedProperties is not set). Each property carries its own FPropertyTag, so no
 * external mappings are needed. Unknown or native-serialized payloads are kept as raw bytes, which
 * keeps the reader honest: it never guesses a binary layout.
 */
import { Cursor, PakError } from "./reader";

export type PropValue =
  | { kind: "int"; value: number }
  | { kind: "int64"; value: bigint }
  | { kind: "float"; value: number }
  | { kind: "double"; value: number }
  | { kind: "bool"; value: boolean }
  | { kind: "byte"; value: number }
  | { kind: "enum"; value: string; /** enum name from the property tag (ByteProperty/EnumProperty) */ enumType?: string }
  | { kind: "name"; value: string }
  | { kind: "str"; value: string }
  | { kind: "object"; value: number }
  | { kind: "softObject"; assetPath: string; subPath: string }
  | { kind: "text"; text: TextValue }
  | { kind: "struct"; structName: string; fields: Property[] }
  | { kind: "array"; innerType: string; innerStruct?: string; innerTagName?: string; items: PropValue[] }
  | { kind: "map"; keyType: string; valueType: string; entries: Array<[PropValue, PropValue]> }
  /** tagTypes keeps the tag's inner/key/value type names so the tag can be rewritten exactly. */
  | { kind: "raw"; type: string; bytes: Buffer; tagTypes?: string[] };

export type TextValue =
  | { history: "none"; flags: number; invariant?: string }
  | { history: "base"; flags: number; namespace: string; key: string; source: string }
  | { history: "stringTable"; flags: number; table: string; key: string }
  | { history: "other"; flags: number; historyType: number; bytes: Buffer };

export interface Property {
  name: string;
  type: string;
  arrayIndex: number;
  value: PropValue;
}

/** Structs whose payload is native binary in UE 4.27, not a tagged stream. Known sizes only. */
const NATIVE_STRUCT_SIZES: Record<string, number> = {
  Guid: 16,
  Vector: 12,
  Vector2D: 8,
  Vector4: 16,
  Rotator: 12,
  Quat: 16,
  LinearColor: 16,
  Color: 4,
  IntPoint: 8,
  IntVector: 12,
  Box: 25,
  Box2D: 17,
  DateTime: 8,
  Timespan: 8,
  FrameNumber: 4,
};

export class PropertyReader {
  constructor(private readonly names: string[]) {}

  private fname(c: Cursor): string {
    const i = c.i32();
    const n = c.i32();
    const base = this.names[i];
    if (base === undefined) throw new PakError("CORRUPT", `name index ${i} out of range at ${c.pos - 8}`);
    return n > 0 ? `${base}_${n - 1}` : base;
  }

  /** Reads tagged properties until the "None" terminator. */
  readProperties(c: Cursor): Property[] {
    const out: Property[] = [];
    for (let guard = 0; guard < 100000; guard++) {
      const name = this.fname(c);
      if (name === "None") return out;
      const type = this.fname(c);
      const size = c.i32();
      const arrayIndex = c.i32();
      let structName = "";
      let enumName = "";
      let innerType = "";
      let valueType = "";
      let boolVal = false;
      if (type === "StructProperty") {
        structName = this.fname(c);
        c.bytes(16);
      } else if (type === "BoolProperty") {
        boolVal = c.u8() !== 0;
      } else if (type === "ByteProperty" || type === "EnumProperty") {
        enumName = this.fname(c);
      } else if (type === "ArrayProperty" || type === "SetProperty") {
        innerType = this.fname(c);
      } else if (type === "MapProperty") {
        innerType = this.fname(c);
        valueType = this.fname(c);
      }
      if (c.u8()) c.bytes(16); // property guid
      const start = c.pos;
      let value: PropValue;
      if (type === "MapProperty") value = this.readMap(c, innerType, valueType, size);
      else if (type === "SetProperty") value = { kind: "raw", type, bytes: Buffer.from(c.bytes(size)), tagTypes: [innerType] };
      else value = this.readValue(c, type, size, { structName, enumName, innerType, boolVal });
      if (type !== "BoolProperty" && c.pos !== start + size) {
        throw new PakError("CORRUPT", `property ${name}:${type} read ${c.pos - start} of ${size} bytes`);
      }
      out.push({ name, type, arrayIndex, value });
    }
    throw new PakError("CORRUPT", "property stream did not terminate");
  }

  private readValue(c: Cursor, type: string, size: number, t: { structName: string; enumName: string; innerType: string; boolVal: boolean }): PropValue {
    switch (type) {
      case "IntProperty": return { kind: "int", value: c.i32() };
      case "Int64Property": return { kind: "int64", value: c.i64() };
      case "UInt32Property": return { kind: "int", value: c.u32() };
      case "FloatProperty": { const v = c.buf.readFloatLE(c.pos); c.pos += 4; return { kind: "float", value: v }; }
      case "DoubleProperty": { const v = c.buf.readDoubleLE(c.pos); c.pos += 8; return { kind: "double", value: v }; }
      case "BoolProperty": return { kind: "bool", value: t.boolVal };
      case "ByteProperty": return t.enumName === "None" ? { kind: "byte", value: c.u8() } : { kind: "enum", value: this.fname(c), enumType: t.enumName };
      case "EnumProperty": return { kind: "enum", value: this.fname(c), enumType: t.enumName };
      case "NameProperty": return { kind: "name", value: this.fname(c) };
      case "StrProperty": return { kind: "str", value: c.fstring() };
      case "ObjectProperty": return { kind: "object", value: c.i32() };
      case "SoftObjectProperty": return { kind: "softObject", assetPath: this.fname(c), subPath: c.fstring() };
      case "TextProperty": return { kind: "text", text: this.readText(c, size) };
      case "StructProperty": return this.readStruct(c, t.structName, size);
      case "ArrayProperty": return this.readArray(c, t.innerType, size);
      default: return { kind: "raw", type, bytes: Buffer.from(c.bytes(size)) };
    }
  }

  /** Map with simple key/value types; anything else (struct keys, pending removals) stays raw. */
  private readMap(c: Cursor, keyType: string, valueType: string, size: number): PropValue {
    const start = c.pos;
    const simple = new Set(["NameProperty", "StrProperty", "IntProperty", "EnumProperty", "ObjectProperty", "SoftObjectProperty", "FloatProperty"]);
    const raw = (): PropValue => { c.pos = start; return { kind: "raw", type: "MapProperty", bytes: Buffer.from(c.bytes(size)), tagTypes: [keyType, valueType] }; };
    if (!simple.has(keyType) || !simple.has(valueType)) return raw();
    const removed = c.i32();
    if (removed !== 0) return raw();
    const n = c.i32();
    const entries: Array<[PropValue, PropValue]> = [];
    const none = { structName: "", enumName: "", innerType: "", boolVal: false };
    for (let i = 0; i < n; i++) {
      const k = this.readValue(c, keyType, 0, none);
      const v = this.readValue(c, valueType, 0, none);
      entries.push([k, v]);
    }
    if (c.pos !== start + size) return raw();
    return { kind: "map", keyType, valueType, entries };
  }

  private readText(c: Cursor, size: number): TextValue {
    const start = c.pos;
    const flags = c.u32();
    const historyType = c.buf.readInt8(c.pos++);
    if (historyType === -1) {
      const has = c.u32() !== 0;
      return { history: "none", flags, invariant: has ? c.fstring() : undefined };
    }
    if (historyType === 0) return { history: "base", flags, namespace: c.fstring(), key: c.fstring(), source: c.fstring() };
    if (historyType === 11) return { history: "stringTable", flags, table: this.fname(c), key: c.fstring() };
    return { history: "other", flags, historyType, bytes: Buffer.from(c.bytes(size - (c.pos - start))) };
  }

  private readStruct(c: Cursor, structName: string, size: number): PropValue {
    const native = NATIVE_STRUCT_SIZES[structName];
    if (native !== undefined && native === size) return { kind: "raw", type: `Struct:${structName}`, bytes: Buffer.from(c.bytes(size)) };
    if (native !== undefined) return { kind: "raw", type: `Struct:${structName}`, bytes: Buffer.from(c.bytes(size)) };
    return { kind: "struct", structName, fields: this.readProperties(c) };
  }

  private readArray(c: Cursor, innerType: string, size: number): PropValue {
    const start = c.pos;
    const count = c.i32();
    if (innerType === "StructProperty") {
      // inner tag: name, type, size, index, struct name, guid, has-guid
      const innerTagName = this.fname(c);
      this.fname(c); c.i32(); c.i32();
      const innerStruct = this.fname(c);
      c.bytes(16);
      if (c.u8()) c.bytes(16);
      const items: PropValue[] = [];
      const native = NATIVE_STRUCT_SIZES[innerStruct];
      for (let i = 0; i < count; i++) {
        if (native !== undefined) items.push({ kind: "raw", type: `Struct:${innerStruct}`, bytes: Buffer.from(c.bytes(native)) });
        else items.push({ kind: "struct", structName: innerStruct, fields: this.readProperties(c) });
      }
      return { kind: "array", innerType, innerStruct, innerTagName, items };
    }
    const items: PropValue[] = [];
    for (let i = 0; i < count; i++) {
      switch (innerType) {
        case "BoolProperty": items.push({ kind: "bool", value: c.u8() !== 0 }); break;
        case "ByteProperty": {
          // Byte arrays store raw bytes when the enum is None; enum arrays store FNames (size tells which)
          const remaining = size - 4;
          if (remaining === count) items.push({ kind: "byte", value: c.u8() });
          else items.push({ kind: "enum", value: this.fname(c) });
          break;
        }
        default: {
          const v = this.readValue(c, innerType, 0, { structName: "", enumName: "None", innerType: "", boolVal: false });
          items.push(v);
        }
      }
    }
    if (c.pos !== start + size) throw new PakError("CORRUPT", `array<${innerType}> read ${c.pos - start} of ${size} bytes`);
    return { kind: "array", innerType, items };
  }
}

/** Convenience lookup: first property with this name. */
export function prop(props: Property[], name: string): PropValue | undefined {
  return props.find((p) => p.name === name)?.value;
}

/** JSON-friendly view (bigint → string, buffers → length) for reports. */
export function toPlain(v: PropValue | Property[]): unknown {
  if (Array.isArray(v)) return Object.fromEntries(v.map((p) => [p.arrayIndex ? `${p.name}[${p.arrayIndex}]` : p.name, toPlain(p.value)]));
  switch (v.kind) {
    case "struct": return { [`<${v.structName}>`]: toPlain(v.fields) };
    case "array": return v.items.map((i) => toPlain(i));
    case "int64": return v.value.toString();
    case "raw": return `<raw ${v.type} ${v.bytes.length}B>`;
    case "map": return Object.fromEntries(v.entries.map(([k, val]) => [String(toPlain(k)), toPlain(val)]));
    case "softObject": return v.subPath ? `${v.assetPath}:${v.subPath}` : v.assetPath;
    case "text": return v.text.history === "stringTable" ? `text(${v.text.table}#${v.text.key})` : v.text.history === "base" ? `text("${v.text.source}")` : v.text.history === "none" ? `text(invariant:"${v.text.invariant ?? ""}")` : `text(history ${v.text.historyType})`;
    default: return v.value;
  }
}
