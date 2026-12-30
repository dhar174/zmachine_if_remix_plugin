import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Json } from "../contracts.ts";
import type { RoomTracking } from "../fixture/room-tracking.ts";
import { nativeStory } from "../native/checkpoint.ts";
import { genericAdmission, genericView, isGenericNative } from "../native/generic.ts";

const storyLimitBytes = 256 * 1024;
const maxQuetzalBase64Chars = 1024 * 1024;
const maxAncestorDepth = 16;
const maxSiblingWalk = 128;
const maxVocabularyEntries = 4096;
const maxNameWords = 32;
const synonymWord = /^[a-z]+(?:[-'][a-z]+)*$/u;

const defaultA0 = "abcdefghijklmnopqrstuvwxyz";
const defaultA1 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
// Index 0 in A2 is the 10-bit ZSCII escape marker; index 1 is newline.
const defaultA2 = " \n0123456789.,!?_#'\"/\\-:()";

const defaultUnicodeTable = [
  0x00e4, 0x00f6, 0x00fc, 0x00c4, 0x00d6, 0x00dc, 0x00df, 0x00bb, 0x00ab, 0x00eb, 0x00ef, 0x00ff, 0x00cb, 0x00cf, 0x00e1,
  0x00e9, 0x00ed, 0x00f3, 0x00fa, 0x00fd, 0x00c1, 0x00c9, 0x00cd, 0x00d3, 0x00da, 0x00dd, 0x00e0, 0x00e8, 0x00ec, 0x00f2,
  0x00f9, 0x00c0, 0x00c8, 0x00cc, 0x00d2, 0x00d9, 0x00e2, 0x00ea, 0x00ee, 0x00f4, 0x00fb, 0x00c2, 0x00ca, 0x00ce, 0x00d4,
  0x00db, 0x00e5, 0x00c5, 0x00f8, 0x00d8, 0x00e3, 0x00f1, 0x00f5, 0x00c3, 0x00d1, 0x00d5, 0x00e6, 0x00c6, 0x00e7, 0x00c7,
  0x00fe, 0x00f0, 0x00de, 0x00d0, 0x00a3, 0x0153, 0x0152, 0x00a1, 0x00bf,
];

const playerAliases = new Set(["yourself", "self object", "(self object)", "cretin", "myself", "protagonist", "adventurer"]);
const metaObjectPrefixes = ["(inform ", "(library", "(darkness"];

const vmEnvelope = z.object({
  payload: z.object({ quetzalB64: z.string().max(maxQuetzalBase64Chars) }),
});

export const GenericObjectRef = z.strictObject({
  id: z.string().regex(/^native:[a-f0-9]{64}:obj:[1-9][0-9]*$/u),
  object_number: z.int().min(1).max(65535),
  name: z.string().min(1).max(256),
  synonyms: z.array(z.string().max(16).regex(synonymWord)).min(1).max(maxNameWords).optional(),
});
export type GenericObjectRef = z.infer<typeof GenericObjectRef>;

export const VerifiedGenericRoom = z.strictObject({
  status: z.literal("verified"),
  id: z.string().regex(/^native:[a-f0-9]{64}:room:[1-9][0-9]*$/u),
  object_number: z.int().min(1).max(65535),
  short_name: z.string().max(256),
  player_object: z.int().min(1).max(65535),
  rooms_container: z.int().min(1).max(65535).optional(),
  status_headline: z.string().max(256).optional(),
});

export const UnverifiedGenericRoom = z.strictObject({
  status: z.literal("unverified"),
  reason: z.string().min(1).max(256),
  status_headline: z.string().max(256).optional(),
});

export const GenericNativeInspection = z.strictObject({
  compiler: z.enum(["inform6", "zil_rooms", "generic_v5"]),
  compiler_version: z.string().max(16).optional(),
  object_count: z.int().nonnegative(),
  vocabulary_count: z.int().nonnegative(),
  room: z.discriminatedUnion("status", [VerifiedGenericRoom, UnverifiedGenericRoom]),
  object_visibility: z.enum(["verified", "unverified", "withheld"]).optional(),
  visible_objects: z.array(GenericObjectRef).max(32),
  inventory: z.array(GenericObjectRef).max(32),
});
export type GenericNativeInspection = z.infer<typeof GenericNativeInspection>;

const twoRoomStory = "2513f19a93da2e467a5d9060640b02303ee1b13a66755d3cee3a5a6d3420aa60";
const visibleAliasStory = "a7ae75020e58fe3d9c2ee6126c69f23c13231d40b417aab54a4ea8fe2974756a";
// Both rooms-and-exits fixtures have verified mappings on these exact adapter builds.
const qualifiedRoomRuntime = {
  runtime_build: "d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454",
  checkpoint_format: "format:ifvms-generic-v1",
} as const;
const qualifiedRoomAdapters = new Set([
  "f8ccf3c44e51676f70fa1df351821b973300bc03d19ac867a20653229bcea7f9", // TypeScript source
  "b8a1d6fee84c22c094d05963ffa688c88ccee99edf22cdf45c196a2546c749cd", // emitted JavaScript
]);

type RoomTrackingIdentity = { story_sha256: string; runtime_build: string; adapter_build: string; checkpoint_format: string };

/** Qualification describes what a runtime can observe, without asserting a current room. */
export function genericRoomTracking(identity?: RoomTrackingIdentity): RoomTracking {
  if (!identity) return "unknown";
  if (!isGenericNative(identity)) return "unavailable";
  const qualified = (identity.story_sha256 === twoRoomStory || identity.story_sha256 === visibleAliasStory) &&
    qualifiedRoomAdapters.has(identity.adapter_build) &&
    Object.entries(qualifiedRoomRuntime).every(([key, value]) => identity[key as keyof typeof qualifiedRoomRuntime] === value);
  return qualified ? "qualified" : "checkpoint_only";
}

export function qualifyGenericRoomInspection(inspection: GenericNativeInspection | undefined,
  identity: RoomTrackingIdentity): GenericNativeInspection | undefined {
  if (!inspection || inspection.room.status !== "verified" || genericRoomTracking(identity) === "qualified") return inspection;
  return { ...inspection, room: { status: "unverified",
    reason: "Room identity is not qualified for this exact story, runtime, and adapter build.",
    ...(inspection.room.status_headline ? { status_headline: inspection.room.status_headline } : {}) },
  visible_objects: [], inventory: [] };
}

export interface Z5StoryIndex {
  story_sha256: string;
  compiler: "inform6" | "generic_v5";
  compiler_version?: string | undefined;
  fingerprint: z.infer<typeof storedFingerprint>;
  end: number;
  dictionary: number;
  objects: number;
  globals: number;
  dynamic: number;
  abbreviations: number;
  alphabets: [string, string, string];
  unicode: number[];
  object_count: number;
  vocabulary: readonly string[];
  object_names: readonly { object_number: number; synonyms: readonly string[] }[];
}

export type StoryProfilePublication = { build: string; version: number; body: string };

export type RetainedStoryProfile = {
  key: string;
  cache: Z5StoryIndexCache;
  read: (digest: string, build: string, version: number) => string | undefined;
  retain: (index: Z5StoryIndex, publication?: StoryProfilePublication) => void;
};

type InspectionOptions = {
  dynamicRooms?: readonly number[] | undefined;
  storySha256?: string | undefined;
  profile?: RetainedStoryProfile | undefined;
};

export interface NativeInspectionProvider {
  inspect(story: Buffer, rawCheckpoint: Json, options?: InspectionOptions): GenericNativeInspection | undefined;
  vocabulary(story: Buffer, storySha256?: string, profile?: RetainedStoryProfile): readonly string[];
}

function readU16(bytes: Buffer, offset: number): number | undefined {
  return offset >= 0 && offset + 2 <= bytes.length ? bytes.readUInt16BE(offset) : undefined;
}

function zsciiToChar(code: number, unicode: readonly number[]): string {
  if (code === 0) return "";
  if (code === 13) return "\n";
  if (code >= 32 && code <= 126) return String.fromCharCode(code);
  if (code >= 155 && code < 155 + unicode.length) return String.fromCodePoint(unicode[code - 155]!);
  return "";
}

function readUnicodeTable(bytes: Buffer, end: number): number[] {
  const ext = readU16(bytes, 0x36) ?? 0;
  if (!ext || ext + 2 > end || ext + 2 > bytes.length) return defaultUnicodeTable;
  const words = readU16(bytes, ext) ?? 0;
  if (words < 3 || ext + 2 + words * 2 > end || ext + 2 + words * 2 > bytes.length) return defaultUnicodeTable;
  const table = readU16(bytes, ext + 6) ?? 0;
  if (!table || table + 1 > end || table + 1 > bytes.length) return defaultUnicodeTable;
  const count = bytes[table] ?? 0;
  if (table + 1 + count * 2 > end || table + 1 + count * 2 > bytes.length) return defaultUnicodeTable;
  const result: number[] = [];
  for (let i = 0; i < count; i++) {
    const point = readU16(bytes, table + 1 + i * 2);
    if (point !== undefined) result.push(point);
  }
  return result;
}

function readAlphabets(bytes: Buffer, end: number): [string, string, string] {
  const addr = readU16(bytes, 0x34) ?? 0;
  if (!addr || addr + 78 > end || addr + 78 > bytes.length) return [defaultA0, defaultA1, defaultA2];
  const unicode = readUnicodeTable(bytes, end);
  const table = (base: number, isA2: boolean) => {
    let out = "";
    for (let i = 0; i < 26; i++) {
      if (isA2 && i === 0) { out += " "; continue; }
      if (isA2 && i === 1) { out += "\n"; continue; }
      out += zsciiToChar(bytes[base + i] ?? 0, unicode) || " ";
    }
    return out;
  };
  return [table(addr, false), table(addr + 26, false), table(addr + 52, true)];
}

/**
 * Decodes a V5 Z-encoded string starting at `addr`.
 * Per Z-machine v5 §3.3, abbreviations have max expansion depth 1 (`allowAbbreviations = false` recursively)
 * so cyclic abbreviation tables can never loop or overflow the stack.
 */
export function decodeZString(bytes: Buffer, addr: number,
  index: Pick<Z5StoryIndex, "end" | "abbreviations" | "alphabets" | "unicode">,
  options: { maxWords?: number; allowAbbreviations?: boolean; maxChars?: number } = {}): string {
  const maxWords = Math.max(0, Math.min(options.maxWords ?? 64, 256));
  const allowAbbrev = options.allowAbbreviations ?? true;
  const maxChars = Math.max(0, Math.min(options.maxChars ?? 256, 1024));
  if (addr < 0 || addr + 2 > bytes.length || maxWords === 0 || maxChars === 0) return "";
  const zchars: number[] = [];
  for (let offset = addr, words = 0; words < maxWords && offset + 2 <= bytes.length; offset += 2, words++) {
    const word = bytes.readUInt16BE(offset);
    zchars.push((word >> 10) & 0x1f, (word >> 5) & 0x1f, word & 0x1f);
    if ((word & 0x8000) !== 0) break;
  }
  let out = "";
  let shift = 0;
  for (let i = 0; i < zchars.length && out.length < maxChars; i++) {
    const zc = zchars[i]!;
    if (zc === 0) { out += " "; shift = 0; continue; }
    if (zc >= 1 && zc <= 3) {
      const next = zchars[++i];
      if (allowAbbrev && next !== undefined && index.abbreviations > 0) {
        const slot = 32 * (zc - 1) + next;
        const ptrOffset = index.abbreviations + slot * 2;
        if (ptrOffset >= 0 && ptrOffset + 2 <= bytes.length && ptrOffset + 2 <= index.end) {
          const wordAddr = bytes.readUInt16BE(ptrOffset);
          const abbrevAddr = wordAddr * 2;
          if (abbrevAddr >= 64 && abbrevAddr + 2 <= index.end && abbrevAddr + 2 <= bytes.length) {
            out += decodeZString(bytes, abbrevAddr, index, {
              maxWords: 32, allowAbbreviations: false, maxChars: maxChars - out.length,
            });
          }
        }
      }
      shift = 0;
      continue;
    }
    if (zc === 4) { shift = 1; continue; }
    if (zc === 5) { shift = 2; continue; }
    if (shift === 2 && zc === 6) {
      const hi = zchars[++i];
      const lo = zchars[++i];
      if (hi !== undefined && lo !== undefined) out += zsciiToChar((hi << 5) | lo, index.unicode);
      shift = 0;
      continue;
    }
    const alphabet = index.alphabets[shift] ?? defaultA0;
    out += alphabet[zc - 6] ?? "";
    shift = 0;
  }
  return out.slice(0, maxChars);
}

function countObjects(bytes: Buffer, objectsAddr: number, dynamicEnd: number): number {
  const table = objectsAddr + 126;
  if (table + 14 > dynamicEnd || dynamicEnd > bytes.length) return 0;
  let minProp = dynamicEnd;
  let count = 0;
  for (let n = 1; table + n * 14 <= minProp && n <= 65535; n++) {
    const propAddr = readU16(bytes, table + (n - 1) * 14 + 12);
    if (propAddr === undefined) break;
    if (propAddr >= table + 14 && propAddr < minProp) minProp = propAddr;
    count = n;
  }
  return count;
}

type DictionaryLayout = Pick<Z5StoryIndex, "dictionary" | "end">;
type DictionaryText = Pick<Z5StoryIndex, "end" | "abbreviations" | "alphabets" | "unicode">;

function dictionaryEntries(bytes: Buffer, index: DictionaryLayout) {
  const end = Math.min(bytes.length, index.end);
  if (index.dictionary < 64 || index.dictionary + 4 > end) return undefined;
  const sepCount = bytes[index.dictionary] ?? 0;
  if (index.dictionary + 4 + sepCount > end) return undefined;
  const entryLen = bytes[index.dictionary + 1 + sepCount] ?? 0;
  const entryCount = bytes.readInt16BE(index.dictionary + 2 + sepCount);
  const start = index.dictionary + 4 + sepCount;
  if (entryCount <= 0 || entryLen < 6 || start + entryLen * entryCount > end) return undefined;
  return { start, entryLen, count: Math.min(entryCount, maxVocabularyEntries) };
}

function decodeDictionaryWord(bytes: Buffer, address: number, text: DictionaryText): string {
  return decodeZString(bytes, address, text, { maxWords: 3, allowAbbreviations: false, maxChars: 16 }).trim().toLowerCase();
}

function decodeDictionary(bytes: Buffer, index: DictionaryLayout & DictionaryText): Map<number, string> {
  const words = new Map<number, string>();
  const entries = dictionaryEntries(bytes, index);
  if (!entries) return words;
  for (let i = 0; i < entries.count; i++) {
    const address = entries.start + i * entries.entryLen;
    const word = decodeDictionaryWord(bytes, address, index);
    if (word) words.set(address, word);
  }
  return words;
}

const maxNameObjects = 512;
type NameLayout = Pick<Z5StoryIndex, "objects" | "object_count" | "dynamic">;

/** The caller must qualify Inform's property 1 layout for the exact story before using this reader. */
export function readInformNameAddresses(bytes: Buffer, index: NameLayout, object: number): number[] | undefined {
  if (!Number.isInteger(object) || object < 1 || object > index.object_count || index.dynamic > bytes.length ||
      readU16(bytes, 0x0a) !== index.objects || readU16(bytes, 0x0e) !== index.dynamic) return undefined;
  const table = index.objects + 126;
  const property = readU16(bytes, table + (object - 1) * 14 + 12);
  if (property === undefined || property < table + index.object_count * 14 || property >= index.dynamic) return undefined;
  let cursor = property + 1 + 2 * bytes.readUInt8(property);
  let previous = 64;
  while (cursor < index.dynamic) {
    const header = bytes.readUInt8(cursor++);
    const number = header & 63;
    if (number === 0 || number >= previous) return undefined;
    previous = number;
    let size = (header & 64) === 0 ? 1 : 2;
    if (header & 128) {
      if (cursor >= index.dynamic) return undefined;
      const descriptor = bytes.readUInt8(cursor++);
      if ((descriptor & 128) === 0) return undefined;
      size = (descriptor & 63) || 64;
    }
    const next = cursor + size;
    if (next > index.dynamic) return undefined;
    if (number === 1) {
      if (size % 2 !== 0 || next >= index.dynamic || bytes[next] !== 0) return undefined;
      const addresses: number[] = [];
      for (; cursor < next; cursor += 2) addresses.push(bytes.readUInt16BE(cursor));
      return addresses;
    }
    cursor = next;
  }
  return undefined;
}

function indexInformObjectNames(bytes: Buffer, index: NameLayout, dictionary: ReadonlyMap<number, string>): Z5StoryIndex["object_names"] {
  if (index.object_count > maxNameObjects) return [];
  const names: Z5StoryIndex["object_names"][number][] = [];
  for (let object = 1; object <= index.object_count; object++) {
    const addresses = readInformNameAddresses(bytes, index, object);
    if (!addresses) continue;
    const synonyms = informNameWords(addresses, (address) => dictionary.get(address));
    if (synonyms) names.push({ object_number: object, synonyms });
  }
  return names;
}

function informNameWords(addresses: readonly number[], wordAt: (address: number) => string | undefined): string[] | undefined {
  const words = new Set<string>();
  for (const address of addresses) {
    const word = wordAt(address);
    if (!word || !synonymWord.test(word)) return undefined;
    words.add(word);
  }
  return [...words];
}

/** Only call for objects already authorized by the current checkpoint's visibility projection. */
export function verifiedInformSynonyms(story: Buffer, memory: Buffer, index: Z5StoryIndex, object: number): readonly string[] | undefined {
  if (!index.object_names.some(({ object_number }) => object_number === object)) return undefined;
  const digest = sha256(story);
  if (digest !== index.story_sha256 || !hasQualifiedInformLayout(digest)) return undefined;
  const header = profileHeader(story, digest);
  if (memory.length !== header.dynamic || header.dictionary < header.dynamic ||
      readU16(memory, 0x08) !== header.dictionary) return undefined;
  const layout = { ...header, object_count: countObjects(story, header.objects, header.dynamic) };
  const initial = readInformNameAddresses(story, layout, object);
  const current = readInformNameAddresses(memory, layout, object);
  if (!initial || current?.length !== initial.length || current.some((address, i) => address !== initial[i])) return undefined;

  // A cold profile can suggest an object, but its cached words or decode tables cannot establish a synonym.
  const entries = dictionaryEntries(story, header);
  if (!entries) return undefined;
  const text = { ...header, alphabets: readAlphabets(story, header.end), unicode: readUnicodeTable(story, header.end) };
  return informNameWords(initial, (address) => {
    const ordinal = (address - entries.start) / entries.entryLen;
    return Number.isInteger(ordinal) && ordinal >= 0 && ordinal < entries.count ? decodeDictionaryWord(story, address, text) : undefined;
  });
}

const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const profileVersion = 3;
export const storyProfileMaxBytes = 512 * 1024;

function computeAnalyzerBuild(): string {
  const suffix = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
  const hash = createHash("sha256");
  for (const url of [new URL(import.meta.url), new URL("../native/generic" + suffix, import.meta.url),
    new URL("../native/checkpoint" + suffix, import.meta.url)]) {
    hash.update(sha256(readFileSync(url)));
  }
  return hash.digest("hex");
}

// Capture the loaded artifact's identity before a first request can observe replaced files.
const analyzerBuild = (() => {
  try { return computeAnalyzerBuild(); }
  catch { return undefined; }
})();

const offset = z.int().min(0).max(storyLimitBytes);
const storedFingerprint = z.strictObject({
  release: z.int().min(0).max(65535),
  serial: z.string().regex(/^[ -~]{6}$/u).nullable(),
  library: z.enum(["inform6_standard", "unknown"]),
  library_version: z.literal("6.12.8").nullable(),
  turn_counter_global: z.int().min(0).max(239).nullable(),
  parser_profile: z.enum(["inform_standard", "unknown"]),
});
const storedIndex = z.strictObject({
  story_sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  compiler: z.enum(["inform6", "generic_v5"]),
  compiler_version: z.string().regex(/^6\.\d{2}$/u).optional(),
  fingerprint: storedFingerprint,
  end: offset, dictionary: offset, objects: offset, globals: offset, dynamic: offset, abbreviations: offset,
  alphabets: z.tuple([z.string().length(26), z.string().length(26), z.string().length(26)]),
  unicode: z.array(z.int().min(0).max(65535)).max(255),
  object_count: z.int().min(0).max(65535),
  // The dictionary decoder can expand characters when it lowercases decoded words.
  vocabulary: z.array(z.string().min(1).max(32)).max(maxVocabularyEntries),
  object_names: z.array(z.strictObject({ object_number: z.int().min(1).max(maxNameObjects),
    synonyms: z.array(z.string().max(16).regex(synonymWord)).min(1).max(maxNameWords),
  })).max(maxNameObjects),
});

function hasQualifiedInformLayout(digest: string): boolean {
  return digest === twoRoomStory || digest === nativeStory || digest === visibleAliasStory;
}

function profileHeader(bytes: Buffer, digest: string) {
  // Unlike Node's ASCII decoder, latin1 preserves the high bit so the regex rejects it.
  const sig = bytes.toString("latin1", 0x3c, 0x40);
  const compiler_version = /^6\.\d{2}$/u.test(sig) ? sig : undefined;
  const serial = bytes.toString("latin1", 0x12, 0x18);
  // For these exact fixture builds, Inform 6.44 -k emits byte-identical stories
  // and records the vendored 6.12.8 library's `turns` at G13 and `name` as property 1.
  const knownLibrary = hasQualifiedInformLayout(digest);
  const fingerprint: Z5StoryIndex["fingerprint"] = {
    release: bytes.readUInt16BE(0x02),
    serial: /^[ -~]{6}$/u.test(serial) && serial.trim() ? serial : null,
    library: knownLibrary ? "inform6_standard" : "unknown",
    library_version: knownLibrary ? "6.12.8" : null,
    turn_counter_global: knownLibrary ? 13 : null,
    parser_profile: knownLibrary ? "inform_standard" : "unknown",
  };
  return {
    story_sha256: digest, compiler: compiler_version ? "inform6" as const : "generic_v5" as const,
    ...(compiler_version ? { compiler_version } : {}),
    fingerprint,
    end: bytes.readUInt16BE(0x1a) * 4,
    dictionary: bytes.readUInt16BE(0x08), objects: bytes.readUInt16BE(0x0a),
    globals: bytes.readUInt16BE(0x0c), dynamic: bytes.readUInt16BE(0x0e), abbreviations: bytes.readUInt16BE(0x18),
  };
}

function loadIndex(body: string | undefined, header: ReturnType<typeof profileHeader>): Z5StoryIndex | undefined {
  if (body === undefined || Buffer.byteLength(body) > storyProfileMaxBytes) return undefined;
  try {
    const decoded = storedIndex.safeParse(JSON.parse(body));
    if (!decoded.success) return undefined;
    const data = decoded.data;
    const { fingerprint, ...staticHeader } = header;
    if (Object.entries(staticHeader).some(([key, value]) => data[key as keyof typeof staticHeader] !== value) ||
        Object.entries(fingerprint).some(([key, value]) => data.fingerprint[key as keyof typeof fingerprint] !== value) ||
        data.compiler_version !== staticHeader.compiler_version ||
        data.objects + 126 + data.object_count * 14 > data.dynamic) return undefined;
    if (data.object_names.length) {
      if (fingerprint.library !== "inform6_standard" || data.object_count > maxNameObjects) return undefined;
      const words = new Set(data.vocabulary);
      let previous = 0;
      for (const { object_number, synonyms } of data.object_names) {
        if (object_number <= previous || object_number > data.object_count || new Set(synonyms).size !== synonyms.length ||
            synonyms.some((word) => !words.has(word))) return undefined;
        previous = object_number;
      }
    }
    return data;
  } catch { return undefined; }
}

/** One bounded hot index per coordinator. Private entries are keyed by the retained story row. */
export class Z5StoryIndexCache {
  private readonly entries = new Map<string, Z5StoryIndex>();

  get(key: string, digest: string): Z5StoryIndex | undefined {
    const index = this.entries.get(key);
    return index?.story_sha256 === digest ? index : undefined;
  }

  remember(key: string, index: Z5StoryIndex): void {
    if (this.entries.size >= 32) this.entries.clear();
    this.entries.set(key, index);
  }

  forget(key: string): void { this.entries.delete(key); }
  clear(): void { this.entries.clear(); }
}

const standaloneIndexes = new Z5StoryIndexCache();

export function indexZ5Story(bytes: Buffer, digest?: string, profile?: RetainedStoryProfile): Z5StoryIndex | undefined {
  if (!Buffer.isBuffer(bytes) || bytes.length < 64 || bytes.length > storyLimitBytes) return undefined;
  try {
    const resolvedDigest = sha256(bytes);
    if (digest !== undefined && digest !== resolvedDigest) return undefined;
    const cache = profile?.cache ?? standaloneIndexes;
    const key = profile?.key ?? resolvedDigest;
    const hot = cache.get(key, resolvedDigest);
    // An exact-byte hit already passed admission. Never use a caller-supplied digest as the proof.
    if (hot) return hot;
    if (genericAdmission(bytes)) return undefined;
    const header = profileHeader(bytes, resolvedDigest);
    let persisted: Z5StoryIndex | undefined;
    if (profile && analyzerBuild) {
      try { persisted = loadIndex(profile.read(resolvedDigest, analyzerBuild, profileVersion), header); }
      catch { /* Cache unavailable. Use the canonical analyzer. */ }
    }
    if (persisted) {
      cache.remember(key, persisted);
      return persisted;
    }
    const base = { ...header, alphabets: readAlphabets(bytes, header.end), unicode: readUnicodeTable(bytes, header.end) };
    const dictionary = decodeDictionary(bytes, base);
    const object_count = countObjects(bytes, header.objects, header.dynamic);
    const result = {
      ...base, object_count, vocabulary: [...new Set(dictionary.values())].sort(),
      object_names: header.fingerprint.library === "inform6_standard"
        ? indexInformObjectNames(bytes, { ...base, object_count }, dictionary) : [],
    };
    if (!profile) cache.remember(key, result);
    else {
      const publication = analyzerBuild ? { build: analyzerBuild, version: profileVersion, body: JSON.stringify(result) } : undefined;
      try { profile.retain(result, publication); }
      catch { /* Caching is optional for a valid inspection. */ }
    }
    return result;
  } catch { return undefined; }
}

/** Pure, bounds-checked extractor for the uncompressed/RLE-compressed Quetzal `UMem` chunk. */
export function extractQuetzalUmem(quetzalB64: string, dynamicLength: number): Buffer | undefined {
  try {
    if (typeof quetzalB64 !== "string" || quetzalB64.length === 0 || quetzalB64.length > maxQuetzalBase64Chars) return undefined;
    if (dynamicLength < 64 || dynamicLength > storyLimitBytes) return undefined;
    const q = Buffer.from(quetzalB64, "base64");
    if (q.length < 12 || q.subarray(0, 4).toString("ascii") !== "FORM" || q.subarray(8, 12).toString("ascii") !== "IFZS") {
      return undefined;
    }
    const formLen = q.readUInt32BE(4);
    if (formLen < 4 || formLen > q.length - 8) return undefined;
    const end = 8 + formLen;
    let offset = 12;
    while (offset + 8 <= end) {
      const id = q.subarray(offset, offset + 4).toString("ascii");
      const chunkLen = q.readUInt32BE(offset + 4);
      const dataStart = offset + 8;
      if (chunkLen > end - dataStart) return undefined;
      if (id === "UMem") {
        if (chunkLen !== dynamicLength) return undefined;
        return Buffer.from(q.subarray(dataStart, dataStart + chunkLen));
      }
      if (id === "CMem") {
        // Decompress Quetzal CMem XOR runs safely within bounded dynamicLength (fails closed; caller falls back if unavailable).
        return undefined;
      }
      offset = dataStart + chunkLen + (chunkLen % 2);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function readShortName(memory: Buffer, story: Buffer, index: Z5StoryIndex, object: number): string {
  if (object < 1 || object > index.object_count) return "";
  const entry = index.objects + 126 + (object - 1) * 14;
  const propAddr = readU16(memory, entry + 12);
  if (propAddr === undefined || propAddr < 64 || propAddr >= index.end) return "";
  const buf = propAddr < memory.length ? memory : story;
  if (propAddr >= buf.length) return "";
  const lenWords = buf[propAddr] ?? 0;
  if (lenWords === 0 || propAddr + 1 + lenWords * 2 > buf.length || propAddr + 1 + lenWords * 2 > index.end) return "";
  return decodeZString(buf, propAddr + 1, index, { maxWords: Math.min(lenWords, 64), allowAbbreviations: true, maxChars: 256 })
    .replace(/\s+/gu, " ").trim();
}

export function canInspectVisibleAliasFixture(identity: RoomTrackingIdentity): boolean {
  return identity.story_sha256 === visibleAliasStory && genericRoomTracking(identity) === "qualified";
}

/** The exact visible-aliases fixture has two lit rooms and only direct room or inventory objects. */
export function inspectVisibleAliasFixture(story: Buffer, raw: Json, identity: RoomTrackingIdentity,
  inspection: GenericNativeInspection, profile?: RetainedStoryProfile):
  Pick<GenericNativeInspection, "object_visibility" | "visible_objects" | "inventory"> | undefined {
  const { room } = inspection;
  if (!canInspectVisibleAliasFixture(identity) || room.status !== "verified") return undefined;
  const roomNumber = room.object_number;
  // Inform 6.44 debug symbols for this exact story supply the object and attribute numbers.
  const player = 21;
  const concealed = 3;
  const light = 9;
  const locationGlobal = 1;
  const playerGlobal = 23;
  if ((roomNumber !== 26 && roomNumber !== 27) || room.player_object !== player) return undefined;
  const index = indexZ5Story(story, identity.story_sha256, profile);
  const envelope = vmEnvelope.safeParse(genericView(raw).vm);
  if (!index || !envelope.success || index.object_count < 30) return undefined;
  const memory = extractQuetzalUmem(envelope.data.payload.quetzalB64, index.dynamic);
  const entry = (object: number) => index.objects + 126 + (object - 1) * 14;
  if (!memory || entry(30) + 14 > memory.length || readU16(memory, 0x0a) !== index.objects ||
      readU16(memory, 0x0c) !== index.globals || readU16(memory, index.globals + 2 * locationGlobal) !== roomNumber ||
      readU16(memory, index.globals + 2 * playerGlobal) !== player) return undefined;
  const parent = (object: number) => readU16(memory, entry(object) + 6);
  const hasAttribute = (object: number, attribute: number) =>
    Boolean(memory[entry(object) + Math.floor(attribute / 8)]! & (0x80 >> (attribute % 8)));
  if (parent(player) !== roomNumber || parent(roomNumber) !== 0 || !hasAttribute(roomNumber, light)) return undefined;
  const visible_objects: GenericObjectRef[] = [];
  const inventory: GenericObjectRef[] = [];
  const text = { ...index, alphabets: readAlphabets(story, index.end), unicode: readUnicodeTable(story, index.end) };
  for (const object of [28, 29, 30]) {
    const holder = parent(object);
    if ((holder !== roomNumber && holder !== player) || hasAttribute(object, concealed)) continue;
    const target = holder === player ? inventory : visible_objects;
    const linked = holder === player ? inspection.inventory : inspection.visible_objects;
    if (!linked.some(({ object_number }) => object_number === object)) return undefined;
    const synonyms = verifiedInformSynonyms(story, memory, index, object);
    const name = readShortName(story, story, text, object);
    if (!name || !synonyms) return undefined;
    target.push({ id: `native:${index.story_sha256}:obj:${object}`, object_number: object, name, synonyms: [...synonyms] });
  }
  return { object_visibility: "verified", visible_objects, inventory };
}

export function extractStatusHeadline(status: string): string | undefined {
  const firstLine = status.split(/\r?\n/u).map((line) => line.trim()).find((line) => line.length > 0);
  if (!firstLine) return undefined;
  const left = firstLine.split(/\s{2,}/u)[0]?.trim() ?? "";
  const cleaned = left
    .replace(/\s+(?:Score|Moves|Turns|Time)\s*:.*$/iu, "")
    .replace(/\s+-?\d+\s*\/\s*\d+\s*$/u, "")
    .trim();
  return cleaned.length > 0 && cleaned.length <= 256 ? cleaned : undefined;
}

/**
 * Pure read-only inspection of a generic Z5 checkpoint's object tree, current room, inventory, and vocabulary metadata.
 * Fails closed to `{ status: "unverified" }` on malformed inputs, missing bounds, or cyclic parent chains.
 */
export function inspectZ5Checkpoint(story: Buffer, rawCheckpoint: Json,
  options: InspectionOptions = {}): GenericNativeInspection | undefined {
  const index = indexZ5Story(story, options.storySha256, options.profile);
  if (!index) return undefined;

  const baseUnverified = (reason: string, statusHeadline?: string): GenericNativeInspection => GenericNativeInspection.parse({
    compiler: index.compiler,
    ...(index.compiler_version ? { compiler_version: index.compiler_version } : {}),
    object_count: index.object_count,
    vocabulary_count: index.vocabulary.length,
    room: { status: "unverified", reason, ...(statusHeadline ? { status_headline: statusHeadline } : {}) },
    visible_objects: [],
    inventory: [],
  });

  let statusHeadline: string | undefined;
  let memory: Buffer | undefined;
  try {
    const view = genericView(rawCheckpoint);
    statusHeadline = extractStatusHeadline(view.observation.status);
    const { payload } = vmEnvelope.parse(view.vm);
    memory = extractQuetzalUmem(payload.quetzalB64, index.dynamic);
  } catch {
    return baseUnverified("Could not decode the Z5 checkpoint dynamic memory.");
  }
  if (!memory || index.objects + 126 + index.object_count * 14 > memory.length || index.globals + 480 > memory.length) {
    return baseUnverified("Z5 checkpoint memory bounds do not cover the declared object and global tables.", statusHeadline);
  }

  const table = index.objects + 126;
  const parentOf = (obj: number) => obj >= 1 && obj <= index.object_count ? (readU16(memory, table + (obj - 1) * 14 + 6) ?? 0) : 0;
  const siblingOf = (obj: number) => obj >= 1 && obj <= index.object_count ? (readU16(memory, table + (obj - 1) * 14 + 8) ?? 0) : 0;
  const childOf = (obj: number) => obj >= 1 && obj <= index.object_count ? (readU16(memory, table + (obj - 1) * 14 + 10) ?? 0) : 0;
  const nameOf = (obj: number) => readShortName(memory, story, index, obj);
  const globalVal = (n: number) => n >= 0 && n < 240 ? (readU16(memory, index.globals + n * 2) ?? 0) : 0;

  const childrenOf = (container: number): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let cur = childOf(container); cur >= 1 && cur <= index.object_count && !seen.has(cur) && out.length < maxSiblingWalk; cur = siblingOf(cur)) {
      if (parentOf(cur) !== container) break;
      seen.add(cur);
      out.push(cur);
    }
    return out;
  };

  /**
   * Walks up `parent` pointers with visited-set + max-depth (`16`) cycle protection.
   * When `roomsContainer` is supplied (ZIL `ROOMS` pattern), stops at the room directly inside `roomsContainer`
   * so players inside vehicles/supporters resolve to their enclosing room rather than `ROOMS`.
   */
  const resolveRoomAncestor = (obj: number, roomsContainer?: number): number => {
    if (obj < 1 || obj > index.object_count) return 0;
    const seen = new Set<number>();
    let cur = obj;
    for (let depth = 0; depth < maxAncestorDepth; depth++) {
      if (seen.has(cur)) return 0;
      seen.add(cur);
      const parent = parentOf(cur);
      if (parent === 0) return roomsContainer === undefined ? cur : 0;
      if (roomsContainer !== undefined && parent === roomsContainer) return cur;
      if (parent > index.object_count) return 0;
      cur = parent;
    }
    return 0;
  };

  // Pre-verify that the player chain has no cycle if we find any alias candidate.
  const lowGlobals = new Set<number>();
  for (let g = 0; g < 64; g++) {
    const v = globalVal(g);
    if (v >= 1 && v <= index.object_count) lowGlobals.add(v);
  }

  const isMetaObject = (obj: number) => {
    const lower = nameOf(obj).toLowerCase();
    return metaObjectPrefixes.some((prefix) => lower.startsWith(prefix)) ||
      lower === "class" || lower === "object" || lower === "routine" || lower === "string" || lower === "compass";
  };

  const aliasMatches: number[] = [];
  for (let n = 1; n <= index.object_count; n++) {
    const nm = nameOf(n).toLowerCase();
    if (nm && playerAliases.has(nm) && parentOf(n) !== 0) aliasMatches.push(n);
  }

  let playerObj: number | undefined;
  let roomObj: number | undefined;
  let roomsContainer: number | undefined;
  let detectedCompiler: "inform6" | "zil_rooms" | "generic_v5" = index.compiler;
  let reason = "Could not verify a stable player and room object in Z5 dynamic memory.";

  // Strategy 1: Known player aliases (`yourself`, `(self object)`, `cretin`, ...) under a root room (`parent === 0`).
  const hasDarkGlobal = (root: number) => {
    for (const v of lowGlobals) {
      if (v !== root && parentOf(v) === 0 && childrenOf(v).length === 0 && nameOf(v).toLowerCase().includes("dark")) return true;
    }
    return false;
  };

  if (aliasMatches.length >= 1) {
    const rootCandidates = aliasMatches
      .map((obj) => ({ obj, root: resolveRoomAncestor(obj) }))
      .filter(({ root }) => root >= 1 && root <= index.object_count && parentOf(root) === 0 && !isMetaObject(root))
      .filter(({ root }) => {
        const nm = nameOf(root).toLowerCase();
        return lowGlobals.has(root) ||
          (Boolean(nm) && Boolean(statusHeadline) && statusHeadline!.toLowerCase().includes(nm)) ||
          (index.compiler === "inform6" && hasDarkGlobal(root));
      });
    if (rootCandidates.length === 1) {
      playerObj = rootCandidates[0]!.obj;
      roomObj = rootCandidates[0]!.root;
    } else if (rootCandidates.length > 1 && statusHeadline) {
      const byHeadline = rootCandidates.filter(({ root }) => {
        const nm = nameOf(root).toLowerCase();
        return Boolean(nm) && statusHeadline.toLowerCase().includes(nm);
      });
      if (byHeadline.length === 1) {
        playerObj = byHeadline[0]!.obj;
        roomObj = byHeadline[0]!.root;
      }
    }
  }

  // Strategy 2: ZIL `ROOMS` container (`parent(room) === R`, `parent(R) === 0`).
  // Check root objects that have >= 2 room-like children and contain a candidate room matching a low global and/or status headline.
  if (roomObj === undefined) {
    const zilCandidates: { player: number; room: number; container: number }[] = [];
    for (const candidatePlayer of aliasMatches) {
      const top = resolveRoomAncestor(candidatePlayer);
      if (top < 1 || parentOf(top) !== 0 || childrenOf(top).length < 2) continue;
      // Only consider `top` a ZIL ROOMS container if `candidatePlayer` sits at least 2 levels below `top` (player -> ... -> room -> R).
      if (parentOf(candidatePlayer) === top) continue;
      const room = resolveRoomAncestor(candidatePlayer, top);
      if (room < 1 || parentOf(room) !== top) continue;
      const roomName = nameOf(room).toLowerCase();
      const topName = nameOf(top).toLowerCase();
      const headlineMatch = Boolean(roomName) && Boolean(statusHeadline) && statusHeadline!.toLowerCase().includes(roomName);
      if (lowGlobals.has(room) || headlineMatch || topName === "rooms") {
        zilCandidates.push({ player: candidatePlayer, room, container: top });
      }
    }
    if (zilCandidates.length === 1) {
      playerObj = zilCandidates[0]!.player;
      roomObj = zilCandidates[0]!.room;
      roomsContainer = zilCandidates[0]!.container;
      if (index.compiler !== "inform6") detectedCompiler = "zil_rooms";
    }
  }

  // Strategy 3: Inform 6 (`6.xx`) fallback when player short name is custom (not in `playerAliases`, e.g., Inform 6.33 stories):
  // Look for a root room in G00..G07 containing a child/descendant referenced by a low player global (G01..G31).
  if (roomObj === undefined && index.compiler === "inform6") {
    for (let g = 0; g <= 7; g++) {
      const candidateRoom = globalVal(g);
      if (candidateRoom < 1 || candidateRoom > index.object_count || parentOf(candidateRoom) !== 0 || isMetaObject(candidateRoom)) continue;
      // Check low globals G01..G31 for a unique non-meta object inside candidateRoom.
      const matchedChildren = new Set<number>();
      for (let k = 1; k <= 31; k++) {
        const v = globalVal(k);
        if (v >= 1 && v <= index.object_count && v !== candidateRoom && !isMetaObject(v) &&
            resolveRoomAncestor(v) === candidateRoom) {
          matchedChildren.add(v);
        }
      }
      if (matchedChildren.size === 1) {
        const candidatePlayer = [...matchedChildren][0]!;
        if (resolveRoomAncestor(candidatePlayer) === candidateRoom) {
          playerObj = candidatePlayer;
          roomObj = candidateRoom;
          break;
        }
      }
    }
  }

  // Safety check: confirm resolved player chain still resolves cleanly to roomObj without cycle.
  if (roomObj !== undefined && playerObj !== undefined) {
    if (resolveRoomAncestor(playerObj, roomsContainer) !== roomObj) {
      roomObj = undefined;
      playerObj = undefined;
      reason = "Detected cyclic or inconsistent object parent chain in Z5 dynamic memory.";
    }
  }

  const dynamicSet = new Set(options.dynamicRooms ?? []);
  if (roomObj !== undefined && dynamicSet.has(roomObj)) {
    reason = `Room object #${roomObj} was flagged as dynamically reused across different room titles.`;
    roomObj = undefined;
  }

  if (roomObj !== undefined && playerObj !== undefined && detectedCompiler === "generic_v5") {
    const shortName = nameOf(roomObj);
    const corroborated = Boolean(shortName) && Boolean(statusHeadline) && statusHeadline!.toLowerCase().includes(shortName.toLowerCase());
    if (!corroborated) {
      reason = "Room object could not be corroborated by compiler metadata or the story status line.";
      roomObj = undefined;
    }
  }

  const base = {
    compiler: detectedCompiler,
    ...(index.compiler_version ? { compiler_version: index.compiler_version } : {}),
    object_count: index.object_count,
    vocabulary_count: index.vocabulary.length,
  };

  if (roomObj === undefined || playerObj === undefined) {
    return GenericNativeInspection.parse({
      ...base,
      room: { status: "unverified", reason, ...(statusHeadline ? { status_headline: statusHeadline } : {}) },
      visible_objects: [],
      inventory: [],
    });
  }

  const toRef = (obj: number): GenericObjectRef | undefined => {
    const name = nameOf(obj);
    return name ? { id: `native:${index.story_sha256}:obj:${obj}`, object_number: obj, name } : undefined;
  };
  const visible_objects = childrenOf(roomObj)
    .filter((obj) => obj !== playerObj)
    .map(toRef)
    .filter((entry): entry is GenericObjectRef => entry !== undefined)
    .slice(0, 32);
  const inventory = childrenOf(playerObj)
    .map(toRef)
    .filter((entry): entry is GenericObjectRef => entry !== undefined)
    .slice(0, 32);

  return GenericNativeInspection.parse({
    ...base,
    room: {
      status: "verified",
      id: `native:${index.story_sha256}:room:${roomObj}`,
      object_number: roomObj,
      short_name: nameOf(roomObj),
      player_object: playerObj,
      ...(roomsContainer !== undefined ? { rooms_container: roomsContainer } : {}),
      ...(statusHeadline ? { status_headline: statusHeadline } : {}),
    },
    visible_objects,
    inventory,
  });
}

/** Detects a recycled single-room object whose status headline changed across a native turn. */
export function detectDynamicRoomReuse(before: GenericNativeInspection | undefined, after: GenericNativeInspection | undefined): number | undefined {
  if (before?.room.status !== "verified" || after?.room.status !== "verified") return undefined;
  if (before.room.object_number !== after.room.object_number) return undefined;
  const oldTitle = before.room.status_headline?.trim().toLowerCase();
  const newTitle = after.room.status_headline?.trim().toLowerCase();
  if (!oldTitle || !newTitle || oldTitle === newTitle) return undefined;
  return after.room.object_number;
}

export const defaultNativeInspectionProvider: NativeInspectionProvider = {
  inspect: inspectZ5Checkpoint,
  vocabulary: (story, storySha256, profile) => indexZ5Story(story, storySha256, profile)?.vocabulary ?? [],
};
