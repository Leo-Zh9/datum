import { maxParts, maxTriangles } from "../formats/limits.ts";
import { units, type Unit } from "../formats/settings.ts";
import { PRIORITY } from "../types.ts";
import type { BOMLine, Change, Impact, MeshData, Occurrence, Registration, Remark, Report } from "../types.ts";
import { CUT, HEAD_LIMIT, parse, unpack, Unreadable } from "./packed.ts";
import type { Head, PackedMesh, Review } from "./packed.ts";

// A review that comes with a link was packed by whoever made the link, so nothing in it is taken as it is. `openResult`
// gives a review that holds only what is written down here, each value of the kind and within the limits that the
// page counts on, or it says that the review is damaged. It is the only way for a page to read a block.

const damaged = () => new Unreadable("damaged");
type Check<T> = (value: unknown) => T; // the value as the review gets it, or it throws
type Fields = Record<string, unknown>;
const plain = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

// How much was looked at: one for each value of the head, letter of a text and number of the geometry.
let steps = 0;
let loose = 0; // the values without a fixed form in this report

// Characters that do not show, that turn the direction of reading, or that are half a character.
const UNSEEN = /[\0-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd]|\p{Surrogate}/gu;
const FAR = 1e9; // mm. No place of a model is farther from its origin
const MESHES = 10_000, PAIRS = 10_000, CHANGES = 20_000, LINES = 10_000, LOOSE = 200_000;

// A text loses those characters and what is beyond `most`. Cutting can leave half a character behind.
const text = (most: number): Check<string> => (value) => {
  if (typeof value !== "string") throw damaged();
  steps += 1 + value.length;
  return value.replace(UNSEEN, "").slice(0, most).replace(UNSEEN, "");
};
// A number from `least` to `most`, which leaves out what is too large to be a number.
const number = (least = -Number.MAX_VALUE, most = Number.MAX_VALUE): Check<number> => (value) => {
  steps++;
  if (typeof value !== "number" || !(value >= least && value <= most)) throw damaged();
  return value;
};
const whole = (most = Number.MAX_SAFE_INTEGER, least = 0): Check<number> => (value) => {
  if (!Number.isInteger(number(least, most)(value))) throw damaged();
  return value as number;
};
const only = <const T>(...values: T[]): Check<T> => (value) => {
  steps++;
  if (!values.includes(value as T)) throw damaged();
  return value as T;
};
const maybe = <T>(check: Check<T>): Check<T | undefined> => (value) => (value === undefined ? undefined : check(value));
const orNull = <T>(check: Check<T>): Check<T | null> => (value) => (value === null ? (steps++, null) : check(value));
const list = <T>(item: Check<T>, most: number, least = 0): Check<T[]> => (value) => {
  steps++;
  if (!Array.isArray(value) || value.length > most || value.length < least) throw damaged();
  return value.map((one) => item(one));
};
// A new object with the fields named here, in the order in which the block has them. Any other field is left behind.
const record = <T extends object>(fields: { [K in keyof T]-?: Check<T[K]> }): Check<T> => {
  const all = Object.keys(fields) as (keyof T & string)[];
  return (value) => {
    if (!plain(value)) throw damaged();
    const names = Object.keys(value), out: Fields = {};
    steps += 1 + names.length;
    for (const name of names) if (Object.hasOwn(fields, name)) out[name] = fields[name as keyof T](value[name]);
    for (const name of all) if (!Object.hasOwn(out, name)) fields[name](undefined); // which throws for a field that a review needs
    return out as T;
  };
};

// What a change says about before and after, and its evidence, has no fixed form: a text, a number, true, false or
// null, or a list or an object of those, five deep at most. No name in it is one that every object answers to, as
// "toString".
function free(value: unknown, depth = 0): unknown {
  if (++loose > LOOSE) throw damaged();
  if (typeof value === "string") return text(2000)(value);
  if (typeof value === "number") return number()(value);
  steps++;
  if (value === null || typeof value === "boolean") return value;
  if (depth === 5) throw damaged();
  if (Array.isArray(value)) {
    if (value.length > 5000) throw damaged();
    return value.map((one) => free(one, depth + 1));
  }
  const names = plain(value) ? Object.keys(value) : [];
  steps += names.length;
  if (!plain(value) || names.length > 64 || names.some((name) => name.length > 64 || name in Object.prototype || name.replace(UNSEEN, "") !== name)) throw damaged();
  return Object.fromEntries(names.map((name) => [name, free(value[name], depth + 1)]));
}

const name = text(300), words = text(2000), count = whole(), amount = number(), place = number(-FAR, FAR), flag = only(true, false);
const category = only(...PRIORITY), unit = only(...(Object.keys(units) as Unit[]));
const KINDS: Record<Remark["kind"], true> = {
  below_threshold: true, printable_items: true, left_out: true, not_compared: true, open_mesh: true, large_surface: true, loose_surfaces: true, fewer_decimals: true, check_files: true,
};
const lines = list(record<BOMLine>({ name, kind: name, base_qty: amount, head_qty: amount, delta: amount }), LINES);
const occurrences = list(record<Occurrence>({
  def: maybe(name), id: name, name, unnamed: maybe(flag), partOf: maybe(count), path: words, m: list(place, 12, 12), g: whole(undefined, -1), s: maybe(category), undrawn: maybe(count),
}), maxParts);
const mesh = record<PackedMesh>({
  v: count, i: count, po: count, io: count, u16: flag, marks: maybe(record({ fo: count, co: count, c: count, exact: maybe(only(true)) })),
});
const change = record<Change>({
  category, level: text(32), base: maybe(name), head: maybe(name), name: words, field: maybe(text(100)),
  before: maybe(free), after: maybe(free), evidence: maybe(free) as Check<Change["evidence"]>,
  occ: record({ base: list(count, maxParts), head: list(count, maxParts) }),
  numbers: maybe(list(record({ name, count, before: name, after: name }), 200)),
});
type Stored = Omit<Head, "v" | "kind" | "geometry">;
const stored = record<Stored>({
  made: record({ by: only("site", "check"), app: text(64), at: text(32) }),
  title: name,
  files: record({ old: name, new: name }),
  formats: list(text(8), 2),
  settings: record({ base: unit, head: unit, tolerance: number(Number.MIN_VALUE, 1000) }),
  notes: list(words, 50),
  timing: maybe(text(200)),
  report: record<Report>({
    mode: only("exact", "approximate"),
    coverage: maybe(record({ method: only("mesh", "drawing", "robot"), state: only("limited", "partial", "inconclusive"), parsed_triangles_match: maybe(only(true)) })),
    registration: orNull(record<Registration>({
      translation_mm: list(amount, 3, 3), rotation_deg: amount, agreeing_occurrences: count, next_largest_group: count, of_occurrences: count, drawing: maybe(only(true)),
    })),
    reframed_placements: count,
    symmetric_spins: count,
    counts: record(Object.fromEntries(PRIORITY.map((of) => [of, maybe(count)]))) as Check<Report["counts"]>,
    changes: list(change, CHANGES),
    bom: lines,
    geometry_bom: orNull(lines),
    impacted_assemblies: list(record<Impact>({ head: name, name, because: list(words, 50) }), maxParts),
    notes: maybe(list(words, 50)),
    remarks: maybe(list(record<Remark>({
      kind: only(...(Object.keys(KINDS) as Remark["kind"][])), text: words, differs: flag, parts: maybe(list(record({ name, count: amount, mm: amount }), 200)),
    }), 100)),
    threshold_mm: maybe(number(0)),
    same_triangles: maybe(only(true)),
    undrawn: maybe(list(record({ name, base: count, head: count }), maxParts)),
  }),
  scene: record<Stored["scene"]>({
    flat: maybe(flag), pairs: list(list(count, 2, 2), PAIRS) as Check<[number, number][]>, registration: orNull(list(place, 12, 12)),
    meshes: list(mesh, MESHES), base: occurrences, head: occurrences,
  }),
});

const numbers = (value: unknown, length?: number) => Array.isArray(value) && value.length === (length ?? value.length) && value.every((n) => typeof n === "number");
const numbered = (value: Fields, ...names: string[]) => names.every((name) => value[name] === undefined || typeof value[name] === "number");
// The page reads some of what `free` lets through as what it is in a report of this site: the place of a moved part
// as three numbers, the sizes of a reshaped part, the turn of a part, and the holes that changed, each with its
// size before or after.
function read({ category: of, before, after, evidence }: Change) {
  const sizes = (value: unknown) => value === undefined || (plain(value) && numbered(value, "volume_mm3", "area_mm2", "faces"));
  const round = (faces: unknown) => faces === undefined
    || (Array.isArray(faces) && faces.every((face) => plain(face) && typeof face.hollow === "boolean" && typeof face.count === "number" && numbered(face, "before", "after", "distance")
      && (face.before ?? face.after) !== undefined));
  if ((of === "position_modified" && !(numbers(before, 3) && numbers(after, 3))) || (of === "geometry_modified" && !(sizes(before) && sizes(after)))
    || (plain(evidence) && !(round(evidence.round_faces) && [evidence.turn, evidence.own_axis].every((axis) => axis === undefined || numbers(axis)))))
    throw damaged();
}

// What one part of a review names in another part is there.
function fitting({ report, scene }: Stored) {
  const below = (indexes: number[], end: number) => {
    steps += indexes.length;
    if (indexes.some((index) => index >= end)) throw damaged();
  };
  for (const [n, side] of [scene.base, scene.head].entries()) {
    below(scene.pairs.map((pair) => pair[n]), side.length);
    below(side.map(({ g }) => g), scene.meshes.length);
    // As many triangles as the site reads from one file, with those of a mesh counted for each part that shows it.
    if (side.reduce((sum, { g }) => sum + (g < 0 ? 0 : scene.meshes[g].i / 3), 0) > maxTriangles) throw damaged();
  }
  for (const found of report.changes) {
    below(found.occ.base, scene.base.length);
    below(found.occ.head, scene.head.length);
    read(found);
  }
}

// The lists of each mesh with every number checked. Two meshes of a block either say the same in every field, which
// is one mesh stored once and comes back as one, or no list of one lies over a list of the other. So each number of
// the geometry is read once.
function sound(packed: PackedMesh[], bin: ArrayBuffer): MeshData[] {
  const keys = packed.map(({ v, i, po, io, u16, marks }) => [v, i, po, io, u16, marks?.fo, marks?.co, marks?.c, marks?.exact].join());
  const once = [...new Map(keys.map((key, g) => [key, packed[g]]))];
  const spans = once.flatMap(([, { v, i, po, io, u16, marks }]) => {
    if (i % 3 || (u16 && v > 65536) || (marks && marks.c % CUT)) throw damaged();
    return [[po, 12 * v], [io, (u16 ? 2 : 4) * i], [marks?.fo ?? 0, marks ? i / 3 : 0], [marks?.co ?? 0, (marks?.c ?? 0) * (marks?.exact ? 4 : 2)]];
  }).filter(([, bytes]) => bytes).sort((a, b) => a[0] - b[0]);
  steps += spans.length;
  if (spans.some(([from], n) => n > 0 && from < spans[n - 1][0] + spans[n - 1][1])) throw damaged();
  const data = unpack(once.map(([, m]) => m), bin);
  once.forEach(([, { v, i, marks }], n) => {
    const { positions, index, changedFaces: faces = [], changedCuts: cuts = [] } = data[n];
    // A weight in two bytes ends at 1. One in four bytes is as the comparison found it, which can be a little beyond.
    const least = marks?.exact ? -FAR : 0, most = marks?.exact ? FAR : 1;
    steps += positions.length + index.length + faces.length + cuts.length;
    for (let k = 0; k < positions.length; k++) if (!(Math.abs(positions[k]) <= FAR)) throw damaged();
    for (let k = 0; k < index.length; k++) if (index[k] >= v) throw damaged();
    for (let k = 0; k < faces.length; k++) if (faces[k] > 1) throw damaged();
    for (let k = 0; k < cuts.length; k++) {
      const n = cuts[k], kind = k % CUT;
      if (kind === 0 ? !(Number.isInteger(n) && n >= 0 && n < i / 3) : kind === 1 ? n !== 0 && n !== 1 : !(n >= least && n <= most)) throw damaged();
    }
  });
  const found = new Map(once.map(([key], n) => [key, data[n]]));
  return keys.map((key) => found.get(key)!);
}

// The review of a block, checked. Its meshes are lists that lie in one copy of the geometry, which nothing else
// holds, and meshes that the block stores once are the same lists: they are as they were checked for as long as
// nobody writes to them or passes their memory on. `work.steps` says how much was looked at, also when the block is
// refused. It is never more than the block is long.
export function openResult(block: Uint8Array, work = { steps: 0 }): Review {
  const { head, bin } = parse(block);
  steps = loose = 0;
  try {
    const { scene: { meshes, ...scene }, ...review } = stored(head);
    fitting({ ...review, scene: { ...scene, meshes } });
    return { ...review, scene: { ...scene, meshes: sound(meshes, bin) } };
  } finally {
    work.steps = steps;
  }
}

// The most memory that opening a block of `length` bytes takes beside the block itself, in bytes, whatever the block
// holds. With the block or its first eight bytes as `start`, it is the most for a head as long as this one, which is
// far less for a review with few parts. Reading a head takes up to a hundred times its length. The geometry is
// copied once, and its marks can take twice their length again.
export function roomToOpen(length: number, start?: Uint8Array) {
  const told = start && start.length >= 8 ? new DataView(start.buffer, start.byteOffset).getUint32(4, true) : HEAD_LIMIT;
  const head = Math.min(told, HEAD_LIMIT, Math.max(0, length - 8));
  return 100 * head + 3 * (length - head) + (32 << 20);
}
