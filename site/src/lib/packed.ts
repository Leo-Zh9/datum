import type { Settings } from "../formats/settings.ts";
import type { MeshData, Report, Scene } from "../types.ts";

// A mesh of a sample in geometry.bin: how many numbers it has, and where they start.
export interface PackedMesh {
  v: number;
  i: number;
  po: number;
  io: number;
  u16: boolean;
  // What changed on a reshaped part, see MeshData. `exact`: each number of the cuts takes four bytes and is as it was.
  marks?: { fo: number; co: number; c: number; exact?: true };
}

// Rows of a changedCuts array: triangle, 1 if changed, then two weights for each of three corners.
export const CUT = 8;
const FULL = 4095; // the weights take two bytes, and few different ones pack well: on a part of 100 mm this is 0.02 mm

export const packCuts = (cuts: Float32Array = new Float32Array()) => Uint16Array.from(cuts, (v, k) => (k % CUT < 2 ? v : Math.round(Math.min(1, Math.max(0, v)) * FULL)));

export function unpack(packed: PackedMesh[], bin: ArrayBuffer): MeshData[] {
  // Cuts in two bytes become a list of their own. Meshes that name the same place share it, as they share the rest.
  const made = new Map<string, Float32Array>();
  const wide = (co: number, c: number) => {
    const place = co + " " + c, short = new Uint16Array(bin, co, c);
    let list = made.get(place);
    if (!list) {
      made.set(place, (list = new Float32Array(c)));
      for (let k = 0; k < c; k++) list[k] = k % CUT < 2 ? short[k] : short[k] / FULL;
    }
    return list;
  };
  return packed.map((m) => ({
    positions: new Float32Array(bin, m.po, m.v * 3),
    index: m.u16 ? new Uint16Array(bin, m.io, m.i) : new Uint32Array(bin, m.io, m.i),
    ...(m.marks && {
      changedFaces: new Uint8Array(bin, m.marks.fo, m.i / 3),
      changedCuts: m.marks.exact ? new Float32Array(bin, m.marks.co, m.marks.c) : m.marks.c ? wide(m.marks.co, m.marks.c) : undefined,
    }),
  }));
}

// A finished comparison with what the page says about it. A shared link stores this, and not the two files.
export interface Review {
  made: { by: "site" | "check"; app: string; at: string }; // the commit of the code that compared, and the minute in UTC
  title: string;
  files: { old: string; new: string };
  formats: string[]; // the extensions of both files
  settings: Settings;
  notes: string[];
  timing?: string;
  report: Report;
  scene: Scene;
}

// A review packed into one block, version 1. Numbers are little endian.
//   bytes 0-3   "CPR1"
//   bytes 4-7   the length of the head, at most 4 MiB
//   the head    JSON in UTF-8 without a byte order mark, then zeros up to a multiple of 4
//   the rest    the geometry: the geometry.bin of a sample, with meshes that have the same numbers stored once
// The head is the review, with the places of the numbers of each mesh instead of the numbers, as in the scene.json
// of a sample. Two things are not in a sample. A number that is -0 stands in the head as -0. And the `c` numbers of
// the cuts of a mesh take two bytes each as in a sample, or with `exact` four bytes each, as the floats that they are,
// at a multiple of 4: two bytes hold a weight in steps of 1/4095 and a triangle up to number 65,535.
// With filter 1 the bytes of a mesh stand in another order, which compresses to about half. Its coordinates: the
// first bytes of all x, then their second, third and fourth bytes, then y and z in the same way. Its corners: each
// becomes the step from the corner before it (the first from 0). The step is counted around the end of the two or
// four bytes of a corner, so from 65,535 to 0 in two bytes it is 1, and it has its sign in the lowest bit, so that
// 0, -1, 1, -2 are 0, 1, 2, 3. Then all first bytes, all second bytes and so on. Marks stay as they are.
// A reader of this version passes over a field that it does not know. So a later writer may add what a reader can
// do without. For anything else it takes a higher digit as the fourth byte, or a higher `v` or `filter` or another
// `kind` in the head, and this reader then says "newer".
// The largest head seen is 2 MB, for 5,000 parts in each revision. Reading a head made to be costly takes memory and
// time by its length whatever is checked afterwards, so the limit is twice that and not more.
export type Head = Omit<Review, "scene"> & {
  v: 1;
  kind: "result";
  scene: Omit<Scene, "meshes"> & { meshes: PackedMesh[] };
  geometry: { bytes: number; filter: 0 | 1 };
};

const MAGIC = "CPR1";
export const HEAD_LIMIT = 4 << 20;

// Why a block does not open: a later version packed it, or it is cut off, changed or something else.
export class Unreadable extends Error {
  why: "damaged" | "newer";
  constructor(why: "damaged" | "newer", cause?: unknown) {
    super(why === "newer"
      ? "This review was shared with a newer version. Reload the page."
      : "This shared review is damaged and cannot be shown.", { cause });
    this.why = why;
  }
}

const padded = (length: number) => length + ((4 - (length % 4)) % 4);
const leaf = (path: string) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
const LISTS = ["positions", "index", "changedFaces", "changedCuts"];
const bits = (numbers: Float32Array) => new Uint32Array(numbers.buffer, numbers.byteOffset, numbers.length);
const lists = (m: MeshData) => [bits(m.positions), m.index, m.changedFaces, m.changedCuts && bits(m.changedCuts)];
// Only meshes with the same sum can be the same, which saves comparing each mesh with all others. The sum takes the
// numbers one after the other, so the same numbers in another order give another sum, and so do equal parts at
// different places of a grid. Different meshes can still have one sum: `alike` decides.
const sum = (m: MeshData) => lists(m).reduce((total, list) => {
  for (let k = 0; k < (list?.length ?? 0); k++) total = Math.imul(total ^ list![k], 16777619);
  return total;
}, -2128831035);
// The same numbers, bit for bit, and the same marks.
function alike(a: MeshData, b: MeshData) {
  const other = lists(b);
  return lists(a).every((one, n) => {
    const two = other[n];
    if (!one || !two || one.length !== two.length) return one === two;
    for (let k = 0; k < one.length; k++) if (one[k] !== two[k]) return false;
    return true;
  });
}

// Filter 1 for one mesh of `geometry`, or back from it.
function filter(geometry: Uint8Array<ArrayBuffer>, { v, i, po, io, u16 }: PackedMesh, back: boolean) {
  const corners = new (u16 ? Uint16Array : Uint32Array)(geometry.buffer, geometry.byteOffset + io, i), spare = u16 ? 16 : 0;
  if (!back)
    for (let n = i - 1; n >= 0; n--) {
      const step = ((corners[n] - (n && corners[n - 1])) << spare) >> spare;
      corners[n] = (step << 1) ^ (step >> 31);
    }
  for (const [at, count, each] of [[po, v, 12], [io, i, u16 ? 2 : 4]]) {
    const here = geometry.subarray(at, at + count * each), from = here.slice();
    for (let byte = 0, n = 0; byte < each; byte++)
      for (let k = byte; k < from.length; k += each, n++) back ? (here[k] = from[n]) : (here[n] = from[k]);
  }
  if (back) for (let n = 0; n < i; n++) corners[n] = (n && corners[n - 1]) + ((corners[n] >>> 1) ^ -(corners[n] & 1));
}

const refuse = () => new Error("This comparison holds something that cannot be stored, so it cannot be shared.");

// The head holds text, finite numbers, true, false, null, lists and plain objects. JSON.stringify would write
// something else for the rest, or leave it out, so that stops here: a gap or a named field in a list, a date or
// anything else with a class or its own way to JSON, a function, a symbol as a value or as a name, a number too
// large for a number. -0 is written as these letters, which then give way to -0, so no text may hold them.
const MINUS_ZERO = "\0-0";
function sayable(this: unknown, key: string, value: unknown) {
  const raw = (this as Record<string, unknown>)[key], thing = typeof raw === "object" && raw !== null && raw;
  if ((typeof raw === "number" && !Number.isFinite(raw)) || (raw === undefined && Array.isArray(this)) || ["function", "symbol", "bigint"].includes(typeof raw)
    || (thing && (![Object.prototype, Array.prototype].includes(Object.getPrototypeOf(thing)) || "toJSON" in thing || Object.getOwnPropertySymbols(thing).length
      || (Array.isArray(thing) && Object.keys(thing).length !== thing.length)))
    || [key, raw].some((text) => typeof text === "string" && text.includes(MINUS_ZERO)))
    throw refuse();
  return Object.is(raw, -0) ? MINUS_ZERO : value;
}

const FIELDS = ["made", "title", "files", "formats", "settings", "notes", "timing", "report", "scene"], TWINS = 4;
const others = (thing: object, known: string[]) => Object.entries(thing).some(([name, value]) => value !== undefined && !known.includes(name));

// Two things do not come back from `open` as they are: a field without a value is left out, and a file name loses its
// folders. Everything else does, or this throws and says "cannot be shared": for a field of the review, of its files
// or of a mesh that this version does not store, as marks that are not worked out; for lists of a mesh that do not
// fit each other or a corner beyond its vertices; for what `sayable` stops; and for a head above the limit.
export function pack(review: Review, filtered: 0 | 1 = 1) {
  const { made, title, files, formats, settings, notes, timing, report, scene: { meshes, ...scene } } = review;
  if (others(review, FIELDS) || others(files, ["old", "new"])) throw refuse();
  const writes: ((geometry: Uint8Array<ArrayBuffer>) => void)[] = [], packed: PackedMesh[] = [], seen = new Map<number, number[]>();
  let end = 0;
  const place = (bytes: number, align: number, write: (geometry: Uint8Array<ArrayBuffer>, at: number) => void) => {
    const at = Math.ceil(end / align) * align;
    writes.push((geometry) => write(geometry, at));
    end = at + bytes;
    return at;
  };
  const add = (data: ArrayBufferView, align: number) =>
    place(data.byteLength, align, (geometry, at) => geometry.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), at));
  meshes.forEach((m, g) => {
    const v = m.positions.length / 3, i = m.index.length, u16 = v < 65536, each = u16 ? 2 : 4;
    if (m.positions.length % 3 || i % 3 || (m.changedFaces ? m.changedFaces.length * 3 !== i : m.changedCuts) || others(m, LISTS) || m.index.some((corner) => corner >= v))
      throw refuse();
    // Stored once: an unchanged part has the same triangles in both revisions. Looking for it stays cheap when many
    // different meshes have one sum: only the first few of them are looked at, and a mesh like a later one is stored twice.
    const key = sum(m), like = seen.get(key) ?? [], twin = like.find((other) => alike(meshes[other], m));
    if (twin !== undefined) return void (packed[g] = packed[twin]);
    if (like.length < TWINS) seen.set(key, [...like, g]);
    const corners = (geometry: Uint8Array<ArrayBuffer>, at: number) => new (u16 ? Uint16Array : Uint32Array)(geometry.buffer, geometry.byteOffset + at, i).set(m.index);
    packed[g] = { v, i, po: add(m.positions, 4), io: place(i * each, each, corners), u16 };
  });
  // The marks follow all meshes, as in a sample. Cuts take two bytes a number where that loses nothing.
  for (const [g, { changedFaces, changedCuts: cuts }] of meshes.entries()) {
    if (!changedFaces || packed[g].marks) continue;
    const short = packCuts(cuts), exact = cuts && (!cuts.length || short.some((n, k) => !Object.is(k % CUT < 2 ? n : Math.fround(n / FULL), cuts[k])));
    packed[g].marks = { fo: add(changedFaces, 2), co: add(exact ? cuts : short, exact ? 4 : 2), c: short.length, ...(exact && { exact }) };
  }
  const head: Head = {
    v: 1, kind: "result", made, title, files: { old: leaf(files.old), new: leaf(files.new) }, formats, settings, notes, timing, report,
    scene: { ...scene, meshes: packed }, geometry: { bytes: end, filter: filtered },
  };
  const text = new TextEncoder().encode(JSON.stringify(head, sayable).replaceAll(JSON.stringify(MINUS_ZERO), "-0")), start = 8 + padded(text.length);
  if (text.length > HEAD_LIMIT) throw new Error("This comparison has too many parts and changes, so it cannot be shared.");
  const block = new Uint8Array(start + end), geometry = block.subarray(start);
  block.set(Uint8Array.from(MAGIC, (letter) => letter.charCodeAt(0)));
  new DataView(block.buffer).setUint32(4, text.length, true);
  block.set(text, 8);
  for (const write of writes) write(geometry);
  if (filtered) for (const mesh of new Set(packed)) filter(geometry, mesh, false);
  return block;
}

// The head of a block and its geometry with the filter undone: what scene.json, report.json and geometry.bin are to
// a sample. Sizes and places are checked against the block. What else the head says is taken as it is.
export function parse(block: Uint8Array): { head: Head; bin: ArrayBuffer } {
  const magic = String.fromCharCode(...block.subarray(0, 4)), damaged = (cause?: unknown) => new Unreadable("damaged", cause);
  if (block.length < 8 || !/^CPR[1-9]$/.test(magic)) throw damaged();
  if (magic !== MAGIC) throw new Unreadable("newer");
  const size = new DataView(block.buffer, block.byteOffset).getUint32(4, true), start = 8 + padded(size);
  if (size > HEAD_LIMIT || block.subarray(8 + size, start).some(Boolean)) throw damaged();
  let head: Head;
  try {
    head = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(block.subarray(8, 8 + size)));
  } catch (error) {
    throw damaged(error);
  }
  const whole = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
  if (!whole(head?.v) || head.v < 1 || (head.v === 1 && typeof head.kind !== "string")) throw damaged();
  if (head.v > 1 || head.kind !== "result" || (whole(head.geometry?.filter) && head.geometry.filter > 1)) throw new Unreadable("newer");
  const { bytes, filter: filtered } = head.geometry ?? {}, meshes = head.scene?.meshes;
  if (bytes !== block.length - start || !whole(filtered) || !Array.isArray(meshes)) throw damaged();
  // Each list of a mesh lies in the geometry, at a place where numbers of its size can be read. Lists that lie over
  // each other are not found here. But the different meshes and the different marks together cannot be more than
  // the geometry, and each is read once, so the work and the memory of opening follow the length of the block.
  const inside = (at: unknown, count: unknown, each: number, align = each) => whole(at) && whole(count) && at % align === 0 && at + count * each <= bytes;
  const stored = new Map<string, PackedMesh>(), sizes = new Map<string, number>();
  for (const m of meshes) {
    const each = m?.u16 ? 2 : 4, cut = m?.marks?.exact ? 4 : 2;
    if (!m || !inside(m.po, m.v, 12, 4) || !inside(m.io, m.i, each)) throw damaged();
    if (m.marks && !(inside(m.marks.fo, m.i / 3, 1) && inside(m.marks.co, m.marks.c, cut))) throw damaged();
    const where = [m.po, m.v, m.io, m.i, each].join();
    stored.set(where, m);
    sizes.set(where, m.v * 12 + m.i * each);
    if (m.marks) sizes.set([m.marks.fo, m.i, m.marks.co, m.marks.c, cut, "marks"].join(), m.i / 3 + m.marks.c * cut);
  }
  if ([...sizes.values()].reduce((sum, size) => sum + size, 0) > bytes) throw damaged();
  const geometry = block.slice(start);
  if (filtered) for (const mesh of stored.values()) filter(geometry, mesh, true);
  return { head, bin: geometry.buffer };
}

// The review of a block that `pack` made here. A block from somewhere else is for `openResult` of checkResult.ts.
export function open(block: Uint8Array): Review {
  const { head: { v, kind, geometry, scene, ...review }, bin } = parse(block);
  return { ...review, scene: { ...scene, meshes: unpack(scene.meshes, bin) } };
}
