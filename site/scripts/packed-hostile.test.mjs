import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import occt from "occt-import-js";
import { BufferAttribute, BufferGeometry } from "three";
import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { freshWhenFull } from "../src/formats/model.ts";
import { defaults, ext } from "../src/formats/settings.ts";
import { openResult, roomToOpen } from "../src/lib/checkResult.ts";
import { markdown } from "../src/lib/markdown.ts";
import { markedGeometry } from "../src/lib/marks.ts";
import { CUT, open, pack, parse, unpack, Unreadable } from "../src/lib/packed.ts";
import { partChanges } from "../src/lib/partChanges.ts";
import { firstChange, groupsFor, tellApart } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

const read = (path) => new Uint8Array(readFileSync(new URL(path, import.meta.url)));
const file = (name, from) => ({ name, bytes: typeof from === "string" ? new TextEncoder().encode(from) : from });
const bytesOf = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const made = { by: "site", app: "12a94134", at: "2026-12-24T10:15Z" };
const kernel = freshWhenFull(occt);

// A finished comparison as the page holds it: compared and marked as its worker does, with the words of the page.
async function review(base, head, settings = defaults) {
  const { report, scene, timing } = await compare(base, head, kernel, settings);
  outlined(scene);
  return {
    made, title: `${base.name} → ${head.name}`, files: { old: base.name, new: head.name }, formats: [ext(base.name), ext(head.name)], settings,
    notes: report.notes ?? [], timing: `Read both files in ${timing.readMs / 1000} s and compared them in ${Math.round(timing.diffMs)} ms, in this browser.`,
    report, scene,
  };
}

// Compares every field and counts them. Numbers, words and marks must be the same, and the numbers of a mesh bit for
// bit. Only two things may differ, as in a sample: a field without a value is left out, and the corners of the
// triangles take two bytes each where that holds them.
function same(now, was, at = "review") {
  if (ArrayBuffer.isView(was)) {
    if (was instanceof Float32Array || was instanceof Uint8Array) {
      assert.equal(now?.constructor, was.constructor, at);
      assert.ok(bytesOf(now).equals(bytesOf(was)), at);
    } else {
      assert.ok(now instanceof Uint16Array || now instanceof Uint32Array, at);
      assert.equal(now.length, was.length, at);
      for (let k = 0; k < was.length; k++) if (now[k] !== was[k]) assert.fail(`${at}[${k}]: ${now[k]}, not ${was[k]}`);
    }
    return was.length;
  }
  if (was === null || typeof was !== "object") {
    assert.ok(Object.is(now, was), `${at}: ${JSON.stringify(now)}, not ${JSON.stringify(was)}`);
    return 1;
  }
  assert.ok([Object.prototype, Array.prototype].includes(Object.getPrototypeOf(was)), at);
  assert.equal(Object.getPrototypeOf(now), Object.getPrototypeOf(was), at);
  const [keys, found] = [was, now].map((from) => Object.keys(from).filter((k) => from[k] !== undefined).sort());
  assert.deepEqual(found, keys, at);
  return keys.reduce((count, k) => count + same(now[k], was[k], at + "." + k), 0);
}

// Opening looks at each value of the head, each letter of a text and each number of the geometry, and counts that.
// It is never more than the block is long, whether the block opens or not.
const DAMAGED = "This shared review is damaged and cannot be shown.";
function opens(block) {
  const work = { steps: 0 }, now = openResult(block, work);
  assert.ok(work.steps > 0 && work.steps <= block.length, `${work.steps} steps for ${block.length} bytes`);
  // What it holds is the geometry once, and the pieces that stood in two bytes as numbers of four.
  const held = new Set(now.scene.meshes.flatMap((m) => [m.positions, m.index, m.changedFaces, m.changedCuts]).map((list) => list?.buffer));
  assert.ok([...held].reduce((sum, buffer) => sum + (buffer?.byteLength ?? 0), 0) <= 3 * block.length);
  return now;
}
function refused(block, what = "") {
  const work = { steps: 0 };
  assert.throws(() => openResult(block, work), (error) => error instanceof Unreadable && error.why === "damaged" && error.message === DAMAGED, `not refused: ${what}`);
  assert.ok(work.steps <= block.length, `${work.steps} steps for ${block.length} bytes: ${what}`);
}

const box = (w, d, h, name = "plate", first = 0, x = 0, y = 0) => {
  const corners = [[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, h], [w, 0, h], [w, d, h], [0, d, h]];
  const faces = [[1, 3, 2], [1, 4, 3], [5, 6, 7], [5, 7, 8], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 4, 8], [3, 8, 7], [4, 1, 5], [4, 5, 8]];
  return `o ${name}\n` + corners.map(([a, b, c]) => "v " + [a + x, b + y, c].join(" ")).join("\n") + "\n" + faces.map((f) => "f " + f.map((v) => v + first).join(" ")).join("\n") + "\n";
};
const dxf = (...entities) =>
  ["0", "SECTION", "2", "ENTITIES", ...entities.flatMap(([type, ...codes], i) => ["0", type, 5, (0x2f + i).toString(16), ...codes]), "0", "ENDSEC", "0", "EOF"].join("\n");
const sheet = ["LWPOLYLINE", 8, "0", 90, 4, 70, 1, ...[[0, 0], [100, 0], [100, 60], [0, 60]].flatMap(([x, y]) => [10, x, 20, y])];
const circle = (x, y, r) => ["CIRCLE", 8, "0", 10, x, 20, y, 40, r];
const mount = read("../../examples/bench-arm/mount.stl"); // a plate of 100 x 60 x 8 mm with a hole
const gantry = (side) => file(side + ".step", read(`../../examples/gantry-review/${side}.step`));
const marks = ({ scene }) => scene.meshes.filter((m) => m.changedFaces?.includes(1));
const five = (shift, tall) => [[60, 40, 8], [10, 10, 30], [5, 6, 7], [12, 3, 9], [20, 20, tall]].map(([w, d, h], k) => box(w, d, h, "part" + k, 8 * k, 70 * k + shift, 3 * k)).join("");

// The kinds of comparison of the tests of the format, and one more. Each: the two files, and what makes it the case
// that its name says.
const pairs = {
  "an assembly in STEP with marks on the faces that changed": [
    () => [gantry("base"), gantry("head")],
    (r) => {
      assert.deepEqual(Object.keys(r.report.counts).sort(), ["added", "geometry_modified", "position_modified", "quantity_changed", "removed"]);
      assert.equal(marks(r).length, 4);
      assert.ok(marks(r).some((m) => m.changedCuts?.length >= CUT));
    },
  ],
  "a mesh pair with a plate that got thicker": [
    () => [file("mount.stl", mount), file("mount v2.STL", new TextDecoder().decode(mount).replace(/(vertex \S+ \S+) 8\.0+e\+00/g, "$1 9.5e+00"))],
    (r) => assert.deepEqual([r.report.counts, marks(r).length, r.settings.tolerance], [{ geometry_modified: 1 }, 2, 0.5]),
    { ...defaults, tolerance: 0.5 },
  ],
  "a robot": [
    () => ["arm-v1.urdf", "arm-v2.urdf"].map((name) => file(name, read("../public/examples/" + name))),
    (r) => assert.deepEqual([r.report.counts, r.scene.meshes.length], [{ property_changed: 6 }, 14]),
  ],
  "a drawing": [
    () => [file("plate.dxf", dxf(sheet, circle(15, 30, 4), circle(85, 30, 4))), file("plate.dxf", dxf(sheet, circle(15, 30, 4), circle(80, 30, 5)))],
    (r) => assert.deepEqual([r.scene.flat, r.report.changes.map((c) => c.field)], [true, ["center (mm)", "radius (mm)"]]),
  ],
  "a comparison with nothing changed": [
    () => [gantry("base"), gantry("base")],
    (r) => assert.deepEqual([r.report.changes, r.report.counts, marks(r)], [[], {}, []]),
  ],
  "a comparison with a remark about a part": [
    () => [[8, 30], [8.05, 30.02]].map(([plate, post]) => file("parts.obj", box(60, 40, plate) + box(10, 10, post, "post", 8))),
    (r) => assert.deepEqual(r.report.remarks.map((x) => [x.kind, x.differs, x.parts]), [["below_threshold", true, [{ name: "post", count: 1, mm: 0.020000457763671875 }]]]),
  ],
  "a model that moved as a whole, with one part reshaped": [
    () => [file("parts.obj", five(0, 20)), file("parts.obj", five(25, 22))],
    (r) => assert.deepEqual([r.report.registration.translation_mm, r.scene.registration, r.report.counts], [[25, 0, 0], [1, 0, 0, 25, 0, 1, 0, 0, 0, 0, 1, 0], { geometry_modified: 1 }]),
  ],
};

for (const [name, [files, proves, settings]] of Object.entries(pairs)) {
  test(`${name} passes the check with every field as it was`, async (t) => {
    const was = await review(...files(), settings);
    proves(was);
    for (const filter of [1, 0]) {
      const block = pack(was, filter), now = opens(block), fields = same(now, was);
      t.diagnostic(`${fields} values compared, ${block.length} bytes`);
      assert.ok(fields > 300);
      // Nothing was put in another order or written another way: the checked review packs to the same block.
      assert.ok(Buffer.from(pack(now, filter)).equals(Buffer.from(block)));
      same(now, open(block));
    }
  });
}

// A comparison that is only its meshes, each shown once in each revision unless `more` says otherwise.
const part = (g, more = {}) => ({ id: "p" + g, name: "plate", path: "top / plate", m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], g, ...more });
const scene = (meshes, more = {}) => ({
  made, title: "old → new", files: { old: "old.stl", new: "new.stl" }, formats: ["stl", "stl"], settings: defaults, notes: [],
  report: { mode: "approximate", registration: null, reframed_placements: 0, symmetric_spins: 0, counts: {}, changes: [], bom: [], geometry_bom: null, impacted_assemblies: [] },
  scene: { pairs: [], registration: null, meshes, base: meshes.map((_, g) => part(g)), head: meshes.map((_, g) => part(g)) },
  ...more,
});

const samples = readdirSync(new URL("../public/samples", import.meta.url));
// What a sample has and the page does not read, so no review has a place for it.
const without = (thing, names) => Object.fromEntries(Object.entries(thing).filter(([name]) => !names.includes(name)));
test("every sample of the site passes the check and comes back as the page shows it", () => {
  assert.equal(samples.length, 6);
  let left = 0;
  for (const name of samples) {
    const dir = `../public/samples/${name}/`, json = (from) => JSON.parse(new TextDecoder().decode(read(dir + from)));
    const stored = json("scene.json"), bin = read(dir + "geometry.bin"), report = { mode: "exact", ...json("report.json") };
    const shown = { pairs: stored.pairs, registration: stored.registration, meshes: unpack(stored.meshes, bin.buffer), base: stored.base, head: stored.head };
    const was = scene([], { title: name, report, scene: shown }), block = pack(was), now = opens(block);
    const kept = {
      ...without(report, ["defs", "match_summary", "matcher"]),
      changes: report.changes.map((c) => without(c, ["quantity", "repeats"])),
      bom: report.bom.map((line) => without(line, ["base", "head"])),
    };
    left += JSON.stringify(report).length - JSON.stringify(kept).length;
    assert.ok(same(now, { ...was, report: kept }) > 10_000, name);
    same(now.scene, open(block).scene, name);
    same(opens(pack(now)), now, name);
  }
  assert.ok(left > 10_000); // the samples do hold such fields
});

// The head as JSON. A text that is INF or -INF becomes a number too large for a number, and -0 stays -0.
const INF = "@@inf";
const written = (head) => JSON.stringify(head, (_, value) => (Object.is(value, -0) ? "@@-0" : value)).replaceAll('"@@-0"', "-0").replaceAll(`"${INF}"`, "1e999").replaceAll(`"-${INF}"`, "-1e999");
// A block with this head and these bytes after it.
function blockOf(head, rest = Buffer.alloc(0), pad = 0) {
  const text = Buffer.from(typeof head === "string" || Buffer.isBuffer(head) ? head : written(head)), start = Buffer.alloc(8);
  start.write("CPR1");
  start.writeUInt32LE(text.length, 4);
  return new Uint8Array(Buffer.concat([start, text, Buffer.alloc((4 - (text.length % 4)) % 4, pad), rest]));
}
const headOf = (block) => JSON.parse(Buffer.from(block.subarray(8, 8 + new DataView(block.buffer, block.byteOffset).getUint32(4, true))).toString());
assert.ok(Object.is(headOf(blockOf({ at: [-0, 0] })).at[0], -0) && headOf(blockOf({ at: [INF, "-" + INF] })).at.join() === "Infinity,-Infinity");
const geometryOf = (block) => block.subarray(block.length - headOf(block).geometry.bytes);
// The same block with another head.
function changed(block, change) {
  const head = headOf(block), next = change(head);
  return blockOf(next === undefined ? head : next, geometryOf(block));
}
// Where a path as "report.changes.0.name" leads: the thing that holds the value, and the name of the value in it.
const at = (head, path) => {
  const names = path.split("."), last = names.pop();
  return [names.reduce((thing, name) => thing[name], head), last];
};
const set = (path, value) => (head) => {
  const [thing, name] = at(head, path);
  if (value === undefined) delete thing[name];
  else thing[name] = value;
};

// A review that has every field that a review can have.
const triangle = { positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), index: Uint32Array.of(0, 1, 2) };
const sizes = (faces) => ({ volume_mm3: 10.5, area_mm2: 40, faces });
const full = () => ({
  made, title: "old → new", files: { old: "old.step", new: "new.stp" }, formats: ["step", "stp"], settings: { base: "mm", head: "in", tolerance: 0.15 },
  notes: ["Exact comparison."], timing: "Compared in 12 ms.",
  report: {
    mode: "approximate",
    registration: { translation_mm: [1, -2, 3.5], rotation_deg: 0.5, agreeing_occurrences: 2, next_largest_group: 0, of_occurrences: 2, drawing: true },
    reframed_placements: 1, symmetric_spins: 2, counts: { geometry_modified: 1, position_modified: 1, metadata_changed: 1 },
    changes: [
      {
        category: "geometry_modified", level: "part", base: "d1", head: "d2", name: "plate", before: sizes(6), after: sizes(7), occ: { base: [0], head: [0] },
        evidence: { max_sample_mm: 0.4, other_changes: true, round_faces: [{ hollow: true, before: 3, after: 4, count: 2 }, { hollow: false, after: 5, distance: 1.5, count: 1 }] },
      },
      {
        category: "position_modified", level: "part", name: "top / post", before: [0, 0, 0], after: [1, 0, -0], occ: { base: [1], head: [1] },
        evidence: { centroid_moved_mm: 1, turned: true, turn: [1, 0, 0, 0], own_axis: [0, 0, 1], shape_gap_mm: 0 },
      },
      {
        category: "metadata_changed", level: "definition", name: "screw", field: "part number", before: null, after: ["M3", 4, true], occ: { base: [], head: [] },
        evidence: [{ signal: "name", value: 0.9, detail: { deep: [{ deeper: "five levels" }] } }], numbers: [{ name: "screw", count: 2, before: "A1", after: "A2" }],
      },
    ],
    bom: [{ name: "plate", kind: "part", base_qty: 1, head_qty: 2, delta: 1 }], geometry_bom: [{ name: "post", kind: "part", base_qty: 2, head_qty: 1.5, delta: -0.5 }],
    impacted_assemblies: [{ head: "d0", name: "top", because: ["plate: geometry_modified"] }],
    notes: ["Exact comparison."], remarks: [{ kind: "below_threshold", text: "One part differs by less.", differs: true, parts: [{ name: "post", count: 1, mm: 0.02 }] }],
    threshold_mm: 0.15, same_triangles: true, undrawn: [{ name: "plate", base: 1, head: 0 }],
  },
  scene: {
    flat: false, pairs: [[0, 0], [1, 1]], registration: [1, 0, 0, 1, 0, 1, 0, -2, 0, 0, 1, 3.5],
    meshes: [
      { ...triangle, changedFaces: Uint8Array.of(1), changedCuts: Float32Array.of(0, 1, 1, 0, 0, 1, 0, 0) },
      { ...triangle, changedFaces: Uint8Array.of(0), changedCuts: Float32Array.of(0, 0, 1 / 3, 0.25, 0, 1, 0, 0) },
    ],
    base: [part(0, { def: "d1", s: "geometry_modified", unnamed: true, partOf: 0, undrawn: 1 }), part(1, { s: "position_modified" })],
    head: [part(0, { def: "d2", s: "geometry_modified", unnamed: false, partOf: 0, undrawn: 2 }), part(-1)],
  },
});

// Every value of a head with where it stands, the lists and objects too.
function* walk(thing, path = "") {
  for (const [name, value] of Object.entries(thing)) {
    const here = path ? path + "." + name : name;
    yield [here, value];
    if (typeof value === "object" && value !== null) yield* walk(value, here);
  }
}
const kind = (value) => (value === null ? "null" : Array.isArray(value) ? "list" : typeof value);
// What stands for each kind where another kind belongs.
const OTHERS = { string: [5, true, null, ["plate"], { name: "plate" }], number: ["1", true, null, [1], INF, "-" + INF], boolean: [1, 0, "true", null, [true]], list: [{ length: 1 }, "list", 3, null], object: [[], "object", 3, null], null: [0, false, ""] };
// The fields that a review can be without, those that can be null, and what a change gives as before, after and evidence.
const OPTIONAL = /^(timing|report\.(notes|remarks|threshold_mm|same_triangles|undrawn|registration\.drawing|counts\.\w+)|report\.changes\.[02]\.(base|head|field|before|after|evidence|numbers)|report\.changes\.1\.evidence|report\.remarks\.0\.parts|scene\.(flat|(base|head)\.\d\.(def|unnamed|partOf|s|undrawn)|meshes\.\d\.marks))$/;
const NULLABLE = /^(report\.(registration|geometry_bom)|scene\.registration|report\.changes\.\d\.(before|after|evidence))$/;
const FREE = /^report\.changes\.\d\.(before|after|evidence)(\.|$)/;
const AMOUNT = /^(settings\.tolerance|report\.(registration\.(translation_mm\.\d|rotation_deg)|threshold_mm|(bom|geometry_bom)\.0\.\w+|remarks\.0\.parts\.0\.\w+)|scene\.registration\.\d+|scene\.(base|head)\.\d\.m\.\d+)$/;

test("a review with every field passes the check, and not with a field of another kind, without a field that it needs or with a number that is none", () => {
  const was = full(), block = pack(was), head = headOf(block);
  assert.equal(same(opens(block), was), 245);
  assert.ok(Buffer.from(pack(opens(block))).equals(Buffer.from(block)));
  let wrong = 0, gone = 0, spared = 0;
  for (const [path, value] of walk(head)) {
    if (FREE.test(path) && !NULLABLE.test(path)) continue;
    for (const other of FREE.test(path) ? [] : OTHERS[kind(value)]) {
      if (other === null && NULLABLE.test(path)) continue;
      refused(changed(block, set(path, other)), `${path} = ${JSON.stringify(other)}`);
      wrong++;
    }
    if (/\.\d+$/.test(path) || path === "scene.meshes.1.marks.exact") continue; // a list without one of its values is a shorter list
    const less = changed(block, set(path));
    if (OPTIONAL.test(path)) {
      const [thing, name] = at(opens(less), path.replace(/marks$/, "changedFaces"));
      assert.equal(thing[name], undefined, path);
      spared++;
    } else {
      refused(less, "without " + path);
      gone++;
    }
    // A whole number is not a fraction, and none is below 0 but the mesh of a part, which is -1 for none.
    if (typeof value === "number" && !AMOUNT.test(path)) {
      refused(changed(block, set(path, value + 0.5)), `${path} + 0.5`);
      if (!/\.g$/.test(path)) refused(changed(block, set(path, -1)), `${path} = -1`);
      wrong++;
    }
  }
  assert.deepEqual([wrong, gone, spared], [1312, 122, 36]);
  // One of a few words, true where only true says something, and a number within its limits.
  const words = {
    "made.by": ["Site", "", "owner"], "settings.base": ["km", "MM", "toString"], "settings.head": ["", "ft"], "report.mode": ["Exact", "both"], "report.changes.0.category": ["changed", "geometry"],
    "report.remarks.0.kind": ["other", "constructor"], "scene.base.0.s": ["", "geometry"], "report.registration.drawing": [false], "report.same_triangles": [false], "scene.meshes.1.marks.exact": [false],
    "settings.tolerance": [0, -0.15, 1000.5, 1e21], "report.threshold_mm": [-0.001], "scene.base.0.m.3": [1.1e9, -1.1e9], "scene.registration.7": [1e9 + 1, -1e12], "scene.base.0.g": [-2, 2], "scene.head.1.g": [-1.5],
    "report.reframed_placements": [2 ** 53, 1e300], "report.counts.added": [-1, 1.5, "2"],
  };
  for (const [path, values] of Object.entries(words)) for (const value of values) refused(changed(block, set(path, value)), `${path} = ${value}`);
  const fine = { "settings.tolerance": [5e-324, 1000], "report.threshold_mm": [0], "scene.base.0.m.3": [1e9, -1e9], "scene.registration.7": [-1e9], "scene.head.1.g": [0, 1], "scene.flat": [true], "made.by": ["check"], "report.counts.added": [0], "report.reframed_placements": [2 ** 53 - 1] };
  for (const [path, values] of Object.entries(fine))
    for (const value of values) {
      const [thing, name] = at(opens(changed(block, set(path, value))), path);
      assert.equal(thing[name], value, path);
    }
});

// A list or object with so many of `one`.
const many = (count, one) => Array.from({ length: count }, (_, k) => (typeof one === "function" ? one(k) : one));
test("each list of a review ends at its limit", () => {
  const block = pack(full()), row = headOf(block).report.changes[2], space = { ...part(-1), id: "none" };
  const limits = {
    formats: [2, "step"], notes: [50, "note"], "report.notes": [50, "note"], "report.changes": [20_000, { category: "added", level: "part", name: "post", occ: { base: [], head: [1] } }], "report.changes.0.occ.base": [5000, 1], "report.changes.0.occ.head": [5000, 0],
    "report.changes.2.numbers": [200, row.numbers[0]], "report.bom": [10_000, { name: "plate", kind: "part", base_qty: 1, head_qty: 1, delta: 0 }], "report.geometry_bom": [10_000, { name: "plate", kind: "part", base_qty: 1, head_qty: 1, delta: 0 }],
    "report.impacted_assemblies": [5000, { head: "d0", name: "top", because: [] }], "report.impacted_assemblies.0.because": [50, "plate: added"], "report.remarks": [100, { kind: "left_out", text: "One part was left out.", differs: false }],
    "report.remarks.0.parts": [200, { name: "post", count: 1, mm: 0.02 }], "report.undrawn": [5000, { name: "plate", base: 1, head: 0 }], "scene.pairs": [10_000, [1, 0]], "scene.base": [5000, space], "scene.head": [5000, space],
    "report.changes.2.after": [5000, 1], "report.changes.2.evidence": [5000, "word"],
  };
  for (const [path, [most, one]] of Object.entries(limits)) {
    const [thing, name] = at(opens(changed(block, set(path, many(most, one)))), path);
    assert.equal(thing[name].length, most, path);
    refused(changed(block, set(path, many(most + 1, one))), `${most + 1} in ${path}`);
  }
  // Lists of a fixed length.
  for (const [path, value] of [["report.registration.translation_mm", 0], ["scene.registration", 0], ["scene.base.0.m", 0], ["scene.pairs.0", 0]])
    for (const less of [true, false]) refused(changed(block, (head) => {
      const [thing, name] = at(head, path);
      if (less) thing[name].pop();
      else thing[name].push(value);
    }), path);
  // Meshes: 10,000 names of one mesh are one mesh.
  const name = headOf(block).scene.meshes[0];
  assert.equal(new Set(opens(changed(block, set("scene.meshes", many(10_000, name)))).scene.meshes).size, 1);
  refused(changed(block, set("scene.meshes", many(10_001, name))), "10,001 meshes");
});

test("a part, a pair and a change name only what is there", () => {
  const block = pack(full());
  for (const [path, end] of [["scene.pairs.0.0", 2], ["scene.pairs.1.1", 2], ["scene.base.1.g", 2], ["scene.head.0.g", 2], ["report.changes.0.occ.base.0", 2], ["report.changes.1.occ.head.0", 2]]) {
    const [thing, name] = at(opens(changed(block, set(path, end - 1))), path);
    assert.equal(thing[name], end - 1);
    refused(changed(block, set(path, end)), `${path} = ${end}`);
    refused(changed(block, set(path, 2 ** 32)), `${path} = 2^32`);
  }
  // With fewer parts in the new file, what named the last one names nothing.
  refused(changed(block, (head) => void head.scene.head.pop()), "a part less");
  refused(changed(block, (head) => void head.scene.meshes.pop()), "a mesh less");
});

test("names and texts come back without characters that do not show or turn the reading around, and cut at their length", () => {
  const block = pack(full()), head = headOf(block);
  const lengths = [
    [/^made\.app$/, 64], [/^made\.at$/, 32], [/^formats\./, 8], [/^timing$/, 200], [/\.level$/, 32], [/\.field$/, 100],
    [/^(notes\.|report\.notes\.)|\.because\.|\.text$|\.path$|^report\.changes\.\d\.name$|^report\.changes\.\d\.(before|after|evidence)\./, 2000], [/./, 300],
  ];
  let texts = 0;
  for (const [path, value] of walk(head)) {
    if (typeof value !== "string" || /^(kind|made\.by|settings\.|report\.mode)|\.(category|kind|s)$/.test(path)) continue;
    const most = lengths.find(([where]) => where.test(path))[1], read = (text) => {
      const [thing, name] = at(opens(changed(block, set(path, text))), path);
      return thing[name];
    };
    texts++;
    assert.equal(read("x".repeat(most)), "x".repeat(most), path);
    assert.equal(read("x".repeat(10_000)), "x".repeat(most), path);
    // A line break, a tab, a delete, a name written from right to left, what stands for a byte that was no letter, and half a character.
    assert.equal(read("pl\0a\nt\te\x7f \u202egnp.exe\u202c \u2066\u2069\ufffd\ud83d\udd29 \ud83d \udd29"), "plate gnp.exe \ud83d\udd29  ".slice(0, most), path);
    assert.equal(read("x".repeat(most - 1) + "\ud83d\udd29"), "x".repeat(most - 1), path); // not cut in the middle of a character
    assert.equal(read("é → 板".repeat(2).slice(0, most)), "é → 板".repeat(2).slice(0, most), path);
  }
  assert.equal(texts, 47);
  // A name with such characters is still one name in both revisions.
  const names = opens(changed(block, (head) => void (head.scene.base[0].name = head.scene.head[0].name = "pl\u0007ate \ufffd")));
  assert.deepEqual([names.scene.base[0].name, names.scene.head[0].name], ["plate ", "plate "]);
});

test("what a change says about before and after is a text, a number, true, false, null, or lists and objects of those, within limits", () => {
  const block = pack(full()), put = (value, field = "evidence", row = 2) => changed(block, set(`report.changes.${row}.${field}`, value));
  const deep = (levels, inner = 1) => many(levels, 0).reduce((value, _, n) => (n % 2 ? [value] : { in: value }), inner);
  for (const field of ["before", "after", "evidence"]) {
    for (const value of ["M3", "", 0, -0, -1.5e300, 5e-324, true, false, null, [], {}, [[], {}], deep(5), deep(5, "x"), { [("n").repeat(64)]: 1 }, Object.fromEntries(many(64, (k) => ["name" + k, k]))])
      same(opens(put(value, field)).report.changes[2][field], value, field);
    for (const value of [INF, "-" + INF, [1, INF], { mm: INF }, deep(6), deep(6, "x"), deep(40), { [("n").repeat(65)]: 1 }, Object.fromEntries(many(65, (k) => ["name" + k, k])), many(5001, 0), { "mm\n": 1 }, { "\u202emm": 1 }])
      refused(put(value, field), `${field} = ${JSON.stringify(value)?.slice(0, 60)}`);
    // A name that every object answers to would stand in the way of what the page asks of an object.
    for (const name of ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty", "toLocaleString", "isPrototypeOf", "propertyIsEnumerable", "__defineGetter__"])
      for (const where of [(inner) => inner, (inner) => [inner], (inner) => ({ in: [inner] })])
        refused(changed(block, (head) => void (head.report.changes[2][field] = where(JSON.parse(`{"${name}": 1, "mm": 2}`)))), `${name} in ${field}`);
    assert.equal(opens(put("x".repeat(2001), field)).report.changes[2][field], "x".repeat(2000));
    assert.deepEqual(opens(put({ note: ["a\tb\u202e"] }, field)).report.changes[2][field], { note: ["ab"] });
  }
  // 200,000 such values in a report, and not one more.
  const spread = (count) => changed(block, (head) => {
    head.report.changes = many(count / 4000, { ...head.report.changes[2], evidence: undefined, before: many(1999, 1), after: many(1999, "") });
  });
  assert.equal(opens(spread(200_000)).report.changes.length, 50);
  refused(changed(spread(200_000), set("report.changes.49.evidence", 1)), "200,001 values");
  // The place of a moved part is three numbers, before and after.
  for (const field of ["before", "after"])
    for (const value of [undefined, null, [0, 0], [0, 0, 0, 0], [0, "0", 0], [0, null, 0], "0, 0, 0", { 0: 0, 1: 0, 2: 0, length: 3 }, 5]) refused(put(value, field, 1), `moved, ${field} = ${JSON.stringify(value)}`);
  // The sizes of a reshaped part are numbers.
  for (const field of ["before", "after"]) {
    for (const value of [undefined, {}, { area_mm2: 4 }, { ...sizes(6), dims_mm: [1, 2, 3], unit: "mm" }]) same(opens(put(value, field, 0)).report.changes[0][field], value);
    for (const value of [null, "10 mm³", 10, [10], ...["volume_mm3", "area_mm2", "faces"].flatMap((name) => [null, "10", [10], true, {}].map((size) => ({ ...sizes(6), [name]: size })))])
      refused(put(value, field, 0), `reshaped, ${field} = ${JSON.stringify(value)}`);
  }
  // The holes that changed, and the turn of a part and its axis.
  const hole = { hollow: true, before: 3, after: 4, distance: 0, count: 2 }, evidence = (more) => put({ max_sample_mm: 0.4, ...more }, "evidence", 0);
  for (const faces of [[], [hole], [{ hollow: false, count: 1, before: 0 }], [{ hollow: true, count: 3, after: 2.5 }], many(5000, hole)]) same(opens(evidence({ round_faces: faces })).report.changes[0].evidence.round_faces, faces);
  for (const faces of [null, "holes", 2, { 0: hole }, [null], [3], ["hole"], [[hole]], [{ hollow: true, count: 1 }], [{ hollow: true, count: 1, distance: 2 }], [{ ...hole, hollow: 1 }], [{ ...hole, hollow: undefined }], [{ ...hole, count: "2" }], [{ ...hole, count: undefined }],
    ...["before", "after", "distance"].flatMap((name) => [null, "3", [3], true].map((size) => [hole, { ...hole, [name]: size }]))])
    refused(evidence({ round_faces: faces }), `round_faces = ${JSON.stringify(faces)}`);
  for (const name of ["turn", "own_axis"]) {
    for (const axis of [[], [0, 0, 1], [1, 0, 0, 0]]) same(opens(evidence({ [name]: axis })).report.changes[0].evidence[name], axis);
    for (const axis of [null, 5, "0, 0, 1", true, { 0: 1 }, [0, "0", 1], [0, null, 1], [[0, 0, 1]]]) refused(evidence({ [name]: axis }), `${name} = ${JSON.stringify(axis)}`);
  }
});

test("a field that no review has is left behind, whatever it holds", () => {
  const block = pack(full()), was = opens(block);
  const nest = '{"a":'.repeat(100_000) + "1" + "}".repeat(100_000), lists = "[".repeat(100_000) + "]".repeat(100_000);
  // In every object of the head: a field of a later version, a name that every object answers to, and something deep.
  let objects = 0;
  const everywhere = (text, where = /^/) => {
    const head = headOf(block), more = JSON.parse(text);
    for (const [path, value] of [["", head], ...walk(head)]) {
      if (kind(value) !== "object" || FREE.test(path) || !where.test(path)) continue;
      for (const [name, inner] of Object.entries(more)) Object.defineProperty(value, name, { value: inner, enumerable: true, configurable: true, writable: true });
      objects++;
    }
    return blockOf(written(head).replaceAll('"@@nest"', nest).replaceAll('"@@lists"', lists), geometryOf(block));
  };
  for (const [text, where] of [['{"later": {"v": 2}, "camera": [0, 0, 1], "units": "mm"}'], ['{"__proto__": {"polluted": true, "name": "other", "g": 5}, "constructor": {"prototype": {"polluted": true}}, "toString": "plate", "valueOf": 5, "hasOwnProperty": null}'],
    ['{"deep": "@@nest", "lists": "@@lists"}', /^(|report|scene|scene\.base\.0)$/]]) {
    const now = opens(everywhere(text, where));
    assert.equal(same(now, was), 245);
    for (const [path, value] of [["", now], ...walk(now)])
      if (kind(value) === "object" && !ArrayBuffer.isView(value)) assert.deepEqual([Object.getPrototypeOf(value), Object.hasOwn(value, "__proto__")], [Object.prototype, false], path);
  }
  assert.equal(objects, 2 * 30 + 4);
  assert.equal({}.polluted, undefined);
  // The same depth where a review has a value is no review.
  const deep = (field, inner) => blockOf(written(headOf(changed(block, set("report.changes.2." + field, "@@deep")))).replace('"@@deep"', inner), geometryOf(block));
  assert.equal(opens(deep("evidence", "[[[[[1]]]]]")).report.changes[2].evidence[0][0][0][0][0], 1);
  refused(deep("evidence", lists), "100,000 lists deep");
  refused(deep("before", nest), "100,000 objects deep");
  refused(blockOf("[".repeat(100_000) + "]".repeat(100_000)), "only lists");
  refused(blockOf("[".repeat(4 << 20)), "4 MiB of lists that do not end");
});

test("the head is JSON in UTF-8 without a mark in front, and the bytes after it up to a multiple of 4 are zeros", () => {
  const block = pack(full()), geometry = geometryOf(block), head = written(headOf(block)), text = head + " ".repeat((5 - (Buffer.byteLength(head) % 4)) % 4);
  assert.equal(Buffer.byteLength(text) % 4, 1); // so three bytes follow it
  same(opens(blockOf(text, geometry)), opens(block));
  for (const pad of [1, 0x20, 0xff]) refused(blockOf(text, geometry, pad), "padding of " + pad);
  for (const at of [0, 1, 2]) {
    const one = blockOf(text, geometry);
    one[8 + Buffer.byteLength(text) + at] = 1;
    refused(one, "one byte of the padding");
  }
  refused(blockOf("\ufeff" + text, geometry), "a byte order mark");
  refused(blockOf(Buffer.concat([Buffer.from(text.slice(0, 40)), Buffer.from([0xc3, 0x28]), Buffer.from(text.slice(40))]), geometry), "not UTF-8");
  refused(blockOf(head.slice(0, -1), geometry), "not JSON");
  refused(blockOf(text.replace('"title"', '"title":1,"title"').replace("{", "{{"), geometry), "not JSON");
  // Spaces around the head are JSON, and the last of two fields with one name is the one that counts.
  assert.equal(opens(blockOf(` ${text.replace('"title"', '"title":"first","title"')}\n\t   `, geometry)).title, "old → new");
});

// What the page does with a review: the rows of its list and how they are grouped, the parts and their colours, the
// change to begin with, the export, and the triangles of each marked mesh with its pieces. Gives the places it draws.
function shown(now) {
  const { report, scene } = now, rows = changeRows(report, scene, now.files.new), groups = groupsFor(rows, scene, report);
  tellApart(groups, report);
  firstChange(rows, scene, report);
  partChanges(scene, report);
  markdown(now, rows, {}, "source", "today");
  return scene.meshes.filter((m) => m.changedFaces && m.index.length).flatMap((m) => {
    const drawn = new BufferGeometry().setAttribute("position", new BufferAttribute(m.positions, 3)).setIndex(new BufferAttribute(m.index, 1));
    drawn.computeVertexNormals();
    return [...markedGeometry(drawn, m).geometry.getAttribute("position").array];
  });
}
const reads = (now, what) => assert.doesNotThrow(() => shown(now), `The page cannot read a review that passed the check. What it counts on has to be checked in checkResult.ts. ${what}`);

test("whatever a head says, its block is a review that the page can read, or it is refused", () => {
  const block = pack(full()), geometry = geometryOf(block), text = written(headOf(block));
  assert.equal(shown(opens(block)).length, 18);
  // The same changes in every run: values of the head are taken out, put where others stand, or give way to these.
  let seed = 303;
  const random = (below) => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * below), pick = (list) => list[random(list.length)];
  const others = [null, true, false, 0, -1, 1, 3, 1.5, INF, "", "x", [], {}, [[]], [0, 0, 0], [1, "a"], { a: 1 }, { length: 3 }, 2 ** 53, 1e308, -5e-324, [null], "geometry_modified", "position_modified", "part", "instance", "definition",
    [{ hollow: true, count: 1 }], { turn: 5 }, { round_faces: [null] }, { turned: true, turn: "x", own_axis: {} }, { volume_mm3: null }, { world_translation_mm: "1" }, { centroid_moved_mm: 1, turned: true }];
  let opened = 0, tried = 0;
  for (; tried < 6000; tried++) {
    // Every second time only where a review has the most room: in what its changes say.
    const head = JSON.parse(text), all = [...walk(head)].filter(([path]) => tried % 2 || /^report\.changes\.\d\.(category|level|field|numbers|before|after|evidence)/.test(path)), said = [];
    for (let changes = 1 + random(3); changes > 0; changes--) {
      const [path] = pick(all), names = path.split("."), name = names.pop(), thing = names.reduce((inner, at) => inner?.[at], head), how = random(20);
      if (typeof thing !== "object" || thing === null) continue;
      const value = how < 3 ? undefined : how < 10 ? JSON.parse(JSON.stringify(pick(all)[1])) : pick(others);
      said.push(`${path} = ${JSON.stringify(value)}`);
      if (value === undefined) delete thing[name];
      else if (how === 19 && Array.isArray(thing)) thing.push(value);
      else thing[name] = value;
    }
    const work = { steps: 0 }, changed = blockOf(written(head), geometry);
    let now;
    try {
      now = openResult(changed, work);
    } catch (error) {
      assert.ok(error instanceof Unreadable, `${said.join(", ")}: ${error.stack}`); // as damaged, or as of a later version
    }
    assert.ok(work.steps <= changed.length, said.join(", "));
    if (!now) continue;
    opened++;
    reads(now, said.join(", "));
  }
  assert.ok(opened > 1000 && opened < 3000, `${opened} of ${tried}`);
});

test("whatever the geometry of a block holds, what the page draws of it lies at places within reach", () => {
  // A mesh with pieces in two bytes and one with pieces in four, with other bytes at a few places.
  const cut = (list) => quad({ faces: Uint8Array.of(1, 0), cuts: list.from([row(0, 1), row(1, 0, 0.5, 0.25), row(1, 1)].flat().map((n, k) => (list === Uint16Array && k % CUT > 1 ? Math.round(n * 4095) : n))) });
  const block = craft([cut(Uint16Array), cut(Float32Array)]), bytes = headOf(block).geometry.bytes;
  assert.equal(shown(opens(block)).length, 2 * 9 * 3); // three pieces of nine numbers in each mesh
  let seed = 304, opened = 0;
  const random = (below) => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * below);
  for (let tried = 0; tried < 4000; tried++) {
    const other = block.slice(), said = [];
    for (let changes = 1 + random(3); changes > 0; changes--) {
      const at = random(bytes), byte = [0, 1, 2, 0x7f, 0x80, 0xff, random(256)][random(7)];
      other[other.length - bytes + at] = byte;
      said.push(`byte ${at} = ${byte}`);
    }
    const work = { steps: 0 };
    let now;
    try {
      now = openResult(other, work);
    } catch (error) {
      assert.ok(error instanceof Unreadable && error.why === "damaged", `${said.join(", ")}: ${error.stack}`);
      continue;
    }
    opened++;
    reads(now, said.join(", "));
    assert.ok(shown(now).every((place) => Math.abs(place) <= 4e18), said.join(", "));
  }
  assert.ok(opened > 400 && opened < 3600, `${opened}`);
});

// A block made here, list by list, so that it can say what a block from `pack` never says. Each mesh: its lists, how
// wide its corners and the numbers of its cuts are, and anything else for its entry in the head. No filter.
function craft(parts, { spare = 0, shown } = {}) {
  const lists = [], entries = [];
  let end = 0;
  const add = (list, align = list.BYTES_PER_ELEMENT) => {
    const at = Math.ceil(end / align) * align;
    lists.push([at, list]);
    end = at + list.byteLength;
    return at;
  };
  for (const { positions, index, faces, cuts, more } of parts) {
    const entry = { v: positions.length / 3, i: index.length, po: add(positions), io: add(index), u16: index instanceof Uint16Array };
    if (faces) entry.marks = { fo: add(faces), co: cuts ? add(cuts) : 0, c: cuts?.length ?? 0, ...(cuts instanceof Float32Array && { exact: true }) };
    entries.push({ ...entry, ...more });
  }
  end = Math.ceil(end / 4) * 4 + spare;
  const geometry = Buffer.alloc(end);
  for (const [at, list] of lists) geometry.set(bytesOf(list), at);
  const { scene: { meshes, ...rest }, ...review } = scene(entries);
  return blockOf({ v: 1, kind: "result", ...review, scene: { ...rest, meshes: entries, ...shown }, geometry: { bytes: end, filter: 0 } }, geometry);
}
// Two triangles on four corners.
const quad = (more = {}) => ({ positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0), index: Uint16Array.of(0, 1, 2, 1, 3, 2), ...more });
const row = (triangle, changed, ...weights) => [triangle, changed, ...weights, ...[1, 0, 0, 1, 0, 0].slice(weights.length)];
const meshes = (block) => opens(block).scene.meshes;

test("the numbers of a mesh are places within reach and corners that the mesh has", () => {
  const far = Math.fround(1e9), beyond = new Float32Array(Uint32Array.of(new Uint32Array(Float32Array.of(far).buffer)[0] + 1).buffer)[0];
  assert.deepEqual([far, beyond], [1e9, 1000000064]);
  for (const filter of [0, 1]) {
    const placed = (value, at) => pack(scene([{ positions: quad().positions.fill(value, at, at + 1), index: Uint32Array.of(0, 1, 2, 1, 3, 2) }]), filter);
    for (const at of [0, 5, 11]) {
      for (const value of [far, -far, 5e-324, -0]) assert.ok(Object.is(opens(placed(value, at)).scene.meshes[0].positions[at], Math.fround(value)));
      for (const value of [NaN, Infinity, -Infinity, 1e10, -1e10, beyond, -beyond, 3e38]) refused(placed(value, at), `a place at ${value}`);
    }
  }
  // A corner beyond the vertices, in two bytes and in four. `pack` does not write one.
  for (const wide of [Uint16Array, Uint32Array])
    for (const at of [0, 3, 5]) {
      const cornered = (corner) => craft([quad({ index: wide.of(0, 1, 2, 1, 3, 2).fill(corner, at, at + 1) })]);
      assert.equal(meshes(cornered(3))[0].index[at], 3);
      for (const corner of [4, 5, 65_535, ...(wide === Uint32Array ? [65_536, 2 ** 32 - 1] : [])]) refused(cornered(corner), `corner ${corner} of 4`);
    }
  // Triangles have three corners each, also where no marks count them.
  const flat = craft([quad()]);
  for (const corners of [5, 4, 2, 1]) refused(changed(flat, set("scene.meshes.0.i", corners)), `${corners} corners`);
  assert.deepEqual([3, 0].map((corners) => meshes(changed(flat, set("scene.meshes.0.i", corners)))[0].index.length), [3, 0]);
  // Two bytes hold the corners of a mesh of up to 65,536 vertices.
  const large = (vertices) => craft([{ positions: new Float32Array(3 * vertices), index: Uint16Array.of(0, 65_535, 2) }]);
  assert.equal(meshes(large(65_536))[0].positions.length, 3 * 65_536);
  for (const vertices of [65_537, 70_000]) refused(large(vertices), `${vertices} vertices with two bytes for a corner`);
  // Whether two bytes or four is true or false, and nothing that only counts as one of them.
  for (const word of [1, "true", "", 0, null, [], {}]) refused(changed(flat, set("scene.meshes.0.u16", word)), `u16 = ${JSON.stringify(word)}`);
});

test("the marks of a mesh are about its triangles", () => {
  const marked = (cuts, faces = Uint8Array.of(1, 0), more) => craft([quad({ faces, cuts, more })]);
  const short = (...rows) => Uint16Array.from(rows.flat()), exact = (...rows) => Float32Array.from(rows.flat());
  // In two bytes and in four: the triangle of each piece is one of the mesh, and a piece is changed or not.
  for (const list of [short, exact]) {
    assert.deepEqual([...meshes(marked(list(row(0, 1), row(1, 0), row(1, 1))))[0].changedCuts.filter((_, k) => k % CUT < 2)], [0, 1, 1, 0, 1, 1]);
    for (const rows of [[row(2, 1)], [row(0, 1), row(65_535, 0)], [row(0, 2)], [row(1, 1), row(1, 255)]]) refused(marked(list(...rows)), `rows ${rows}`);
  }
  for (const rows of [[row(0.5, 1)], [row(-1, 1)], [row(NaN, 1)], [row(0, 0.5)], [row(0, -1)], [row(0, NaN)], [row(Infinity, 0)]]) refused(marked(exact(...rows)), `rows ${rows}`);
  // A weight in two bytes ends at 4095, which is 1.
  assert.equal(meshes(marked(short(row(0, 1, 4095, 0, 0, 4095, 0, 0))))[0].changedCuts[2], 1);
  for (const at of [2, 3, 7]) for (const weight of [4096, 65_535]) refused(marked(short(row(0, 1, 4095, 0, 0, 4095, 0, 0)).fill(weight, at, at + 1)), `weight ${weight}`);
  // A weight in four bytes is as it was found, which is a number that leads to a place.
  const found = [-1.0499298912919341e-12, 1 + 2 ** -23, 1 / 3, -0, -0.25, 1.5];
  same(meshes(marked(exact(row(0, 1, ...found))))[0].changedCuts, exact(row(0, 1, ...found)));
  for (const at of [2, 5, 15]) for (const weight of [NaN, Infinity, -Infinity, 1e10, -1e10]) refused(marked(exact(row(0, 1), row(1, 0)).fill(weight, at, at + 1)), `weight ${weight}`);
  // The pieces are rows of eight numbers.
  const two = marked(short(row(0, 1), row(1, 0)));
  for (const c of [4, 12, 15]) refused(changed(two, set("scene.meshes.0.marks.c", c)), `${c} numbers of pieces`);
  assert.deepEqual([8, 0].map((c) => meshes(changed(two, set("scene.meshes.0.marks.c", c)))[0].changedCuts?.length), [8, undefined]);
  refused(changed(marked(exact(row(0, 1), row(1, 0))), set("scene.meshes.0.marks.c", 12)), "12 numbers of pieces in four bytes");
  // A triangle is marked as changed, or it is not.
  assert.deepEqual([...meshes(marked(undefined, Uint8Array.of(0, 1)))[0].changedFaces], [0, 1]);
  for (const mark of [2, 255]) for (const at of [0, 1]) refused(marked(undefined, Uint8Array.of(1, 1).fill(mark, at, at + 1)), `a mark of ${mark}`);
  // `pack` stores marks as they are, so a comparison with such marks does not open either.
  for (const more of [{ changedFaces: Uint8Array.of(3) }, { changedFaces: Uint8Array.of(1), changedCuts: Float32Array.from(row(1, 1)) }, { changedFaces: Uint8Array.of(1), changedCuts: Float32Array.from(row(0, 1, NaN)) }])
    refused(pack(scene([{ ...triangle, ...more }])), "marks that are not about the mesh");
  // Pieces in four bytes are said with true, and pieces in two bytes by saying nothing.
  for (const word of [1, "true", null, 0]) refused(changed(marked(exact(row(0, 1))), set("scene.meshes.0.marks.exact", word)), `exact = ${JSON.stringify(word)}`);
  for (const word of [false, 0, null, ""]) refused(changed(two, set("scene.meshes.0.marks.exact", word)), `exact = ${JSON.stringify(word)}`);
});

test("no list of the geometry lies over another, apart from a whole mesh that is stored once", () => {
  // Everything is zeros, so that each list can be read as any other: only where the lists lie is wrong.
  const zeros = () => ({ positions: new Float32Array(12), index: new Uint32Array(6), faces: new Uint8Array(2), cuts: new Uint16Array(16) });
  const block = craft([zeros(), zeros(), { ...zeros(), cuts: new Float32Array(16) }], { spare: 400 }), [a, b] = headOf(block).scene.meshes;
  assert.deepEqual([a, b], [{ v: 4, i: 6, po: 0, io: 48, u16: false, marks: { fo: 72, co: 74, c: 16 } }, { v: 4, i: 6, po: 108, io: 156, u16: false, marks: { fo: 180, co: 182, c: 16 } }]);
  assert.equal(meshes(block).length, 3);
  const moved = (...changes) => changed(block, (head) => changes.forEach(([path, value]) => set("scene.meshes." + path, value)(head)));
  for (const [what, ...changes] of [
    ["the places of one mesh are those of another, with other triangles", ["1.po", a.po]],
    ["the triangles of one mesh are those of another, at other places", ["1.io", a.io]],
    ["the marks of one mesh are those of another", ["1.marks.fo", a.marks.fo]],
    ["the pieces of one mesh are those of another", ["1.marks.co", a.marks.co]],
    ["places begin in the middle of other places", ["1.po", a.po + 12]],
    ["places end in other places", ["1.po", a.po - 12 + 48], ["1.v", 1], ["1.i", 0], ["1.marks", undefined]],
    ["triangles lie on places", ["1.io", a.po]],
    ["triangles lie on the places of their own mesh", ["0.io", a.po]],
    ["triangles lie on marks and pieces", ["1.io", 72]],
    ["marks lie on triangles", ["1.marks.fo", a.io + 5]],
    ["marks lie on the second half of triangles of four bytes a corner", ["1.marks.fo", a.io + 20]],
    ["marks lie on the second half of pieces of four bytes a number", ["1.marks.fo", 340]],
    ["one mesh again, at other places", ["1", { ...a, po: b.po }]],
    ["one mesh again, with its pieces read as four bytes", ["1", { ...a, marks: { ...a.marks, exact: true } }], ["0.marks.co", 76], ["1.marks.co", 76]],
    ["marks lie on places", ["0.marks.fo", a.po + 47]],
    ["pieces lie on places", ["1.marks.co", a.po + 20]],
    ["pieces lie on the triangles of their own mesh", ["1.marks.co", b.io]],
    ["pieces of four bytes lie on pieces of two", ["2.marks.co", a.marks.co + 2]],
    ["the last byte of a list is the first of another", ["1.marks.fo", a.marks.fo + 1]],
    ["one mesh again, with fewer places", ["1", { ...a, v: 3 }]],
    ["one mesh again, with fewer triangles", ["1", { ...a, i: 3 }]],
    ["one mesh again, with corners of two bytes", ["1", { ...a, u16: true }]],
    ["one mesh again, without its marks", ["1", { ...a, marks: undefined }]],
    ["one mesh again, with other marks", ["1", { ...a, marks: { ...a.marks, fo: b.marks.fo } }]],
    ["one mesh again, with other pieces", ["1", { ...a, marks: { ...a.marks, co: b.marks.co } }]],
    ["one mesh again, with fewer pieces", ["1", { ...a, marks: { ...a.marks, c: 8 } }]],
    ["one mesh again, with half of its pieces read as four bytes", ["1", { ...a, marks: { ...a.marks, c: 8, exact: true } }], ["0.marks.co", 76], ["1.marks.co", 76]],
  ]) {
    refused(moved(...changes), what);
  }
  // Not for another reason: each of these lists opens where the block has room for it.
  for (const [path, value] of [["1.po", 400], ["1.io", 400], ["1.marks.fo", 401], ["1.marks.co", 402], ["2.marks.co", 400], ["0.io", 400], ["0.marks.fo", 403],
    ["1", { ...a, v: 3, po: 400, io: 448, marks: { fo: 472, co: 474, c: 8 } }], ["1", { v: 4, i: 3, po: 400, io: 448, u16: true }], ["1", { ...a, po: 400, io: 448, marks: { fo: 472, co: 476, c: 8, exact: true } }]])
    assert.equal(meshes(moved([path, value])).length, 3, `${path} = ${JSON.stringify(value)}`);
  // One mesh named again in every field is one mesh, and comes back as the same lists.
  const again = meshes(moved(["1", a], ["2", a]));
  assert.ok(again[0] === again[1] && again[1] === again[2]);
  // Lists that end where the next begins, and lists without numbers anywhere.
  assert.equal(meshes(moved(["2.po", 356], ["2.io", 404], ["2.marks.fo", 428], ["2.marks.co", 432], ["1.marks.fo", 106], ["1.marks.co", 204])).length, 3);
  assert.equal(meshes(moved(["1", { v: 0, i: 0, po: 0, io: 48, u16: true, marks: { fo: 73, co: 2, c: 0 } }], ["2", { v: 0, i: 0, po: 4, io: 52, u16: false }])).length, 3);
  // A mesh of a comparison with its places shared and its triangles not: with the filter, opening without the check
  // gives other numbers and no error.
  const real = pack(scene([quad({ index: Uint32Array.of(0, 1, 2, 1, 3, 2) }), { positions: quad().positions.map((v) => v + 1), index: Uint32Array.of(2, 1, 0, 2, 3, 1) }]));
  const shared = changed(real, (head) => void (head.scene.meshes[1].po = head.scene.meshes[0].po));
  assert.notDeepEqual(open(shared).scene.meshes[0].positions, open(real).scene.meshes[0].positions);
  refused(shared, "places shared in a block with the filter");
});

test("the lists of a mesh lie in the geometry, where numbers of their size stand", () => {
  const block = craft([quad({ faces: Uint8Array.of(1, 0), cuts: Float32Array.from(row(0, 1)) }), quad({ faces: Uint8Array.of(1, 0), cuts: Uint16Array.from(row(0, 1)) })], { spare: 64 });
  const bytes = headOf(block).geometry.bytes;
  assert.equal(meshes(block).length, 2);
  for (const [path, values] of Object.entries({
    "0.po": [bytes, bytes - 44, 2, 1, -4, 2 ** 32], "0.io": [bytes, bytes - 10, 61, -2], "0.v": [1e9, 2 ** 40, bytes / 12 + 1], "0.i": [3e9, 3 * 2 ** 40],
    "0.marks.fo": [bytes, bytes - 1, -1], "0.marks.co": [bytes, bytes - 28, 66, 65, -4], "1.marks.co": [bytes - 14, 131, -2], "0.marks.c": [8e9], "1.marks.c": [8e9],
  }))
    for (const value of values) refused(changed(block, set("scene.meshes." + path, value)), `${path} = ${value}`);
});

test("a revision shows at most as many parts and triangles as the site reads from a file", () => {
  // A mesh of 2,000 triangles and one of 1, each with one corner. 2,000 parts show the first.
  const block = craft([{ positions: new Float32Array(3), index: new Uint16Array(6000) }, { positions: new Float32Array(3), index: new Uint16Array(3) }]);
  const showing = (base, head = [0]) => changed(block, (head_) => void Object.assign(head_.scene, { base: base.map((g) => part(g)), head: head.map((g) => part(g)) }));
  const full = many(2000, 0);
  assert.equal(opens(showing(full)).scene.base.length, 2000);
  assert.equal(opens(showing([...full, -1, -1], full)).scene.base.length, 2002);
  refused(showing([...full, 1]), "4,000,001 triangles in the old revision");
  refused(showing([0], [1, ...full]), "4,000,001 triangles in the new revision");
  refused(showing(many(5000, 0)), "10 million triangles");
  assert.equal(opens(showing(many(5000, 1), many(5000, -1))).scene.head.length, 5000);
  refused(showing(many(5001, 1)), "5,001 parts");
  refused(showing([0], many(5001, -1)), "5,001 parts");
});

test("checking reads each number of the geometry once, however often the head names it", () => {
  // A mesh of 300,000 numbers, shown by 100 parts under 10,000 names.
  const corners = 60_000, block = craft([{ positions: Float32Array.from({ length: 3 * corners }, (_, k) => Math.sin(k)), index: Uint32Array.from({ length: 3 * 30_000 }, (_, k) => (7 * k) % corners), faces: new Uint8Array(30_000) }]);
  const often = changed(block, (head) => {
    head.scene.meshes = many(10_000, head.scene.meshes[0]);
    head.scene.base = many(100, (k) => part(k * 99));
  });
  const [one, all] = [block, often].map((from) => {
    const work = { steps: 0 }, now = openResult(from, work);
    assert.equal(new Set(now.scene.meshes.map((m) => m.positions)).size, 1);
    return work.steps;
  });
  assert.ok(one > 300_000 && one < 301_000, `${one}`);
  assert.ok(all - one < 25 * 10_000 + 40 * 100, `${all - one} more steps`); // which is what 10,000 names and 100 parts take in the head
  // Refused at its last number, the count is the same: nothing is read twice on the way to a refusal.
  const last = often.slice();
  last[last.length - 1] = 2;
  const work = { steps: 0 };
  assert.throws(() => openResult(last, work), Unreadable);
  assert.ok(Math.abs(work.steps - all) < 100, `${work.steps}, not ${all}`);
});

test("an opened review lies in one copy of the geometry that nothing else holds", () => {
  const was = full(), block = pack(was), kept = block.slice(), now = opens(block), lists = now.scene.meshes.flatMap((m) => [m.positions, m.index, m.changedFaces, m.changedCuts]);
  // One buffer for all lists that the block has as they are, and one for each list of pieces that stood in two bytes.
  assert.deepEqual([...new Set(lists.map((list) => list.buffer))].map((buffer) => buffer.byteLength), [parse(block).head.geometry.bytes, 4 * CUT]);
  assert.ok(lists.every((list) => list.buffer !== block.buffer));
  assert.ok(Buffer.from(block).equals(Buffer.from(kept))); // opening leaves the block as it is
  block.fill(0xff);
  same(now, was); // and what happens to the block afterwards does not reach the review
  // Two reviews of one block share nothing.
  const [one, other] = [opens(kept), opens(kept)];
  one.scene.meshes[0].positions.fill(7);
  one.report.changes[0].name = "other";
  same(other, was);
});

// Runs `build`, which makes a block, in a process of its own and says how much memory opening it took at most. A new
// process starts with the most that the one before it ever held as its own, so the block is opened in the second
// of two: the first is small.
function taken(build) {
  const code = `
    import { execFileSync } from "node:child_process";
    if (process.argv.at(-1) !== "small") process.stdout.write(execFileSync(process.execPath, [...process.execArgv, "small"]));
    else {
      const { openResult, roomToOpen } = await import(${JSON.stringify(new URL("../src/lib/checkResult.ts", import.meta.url).href)});
      const block = (${build})(), before = process.memoryUsage().rss;
      let said = "opened";
      try {
        globalThis.kept = openResult(block);
      } catch (error) {
        said = error.why;
      }
      console.log(JSON.stringify({ said, length: block.length, took: process.resourceUsage().maxRSS * 1024 - before, room: roomToOpen(block.length, block), blind: roomToOpen(block.length) }));
    }`;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" }));
}

test("opening a block takes no more memory than `roomToOpen` says, whatever the block holds", (t) => {
  const MiB = 2 ** 20;
  // By the length alone the head can be the longest there is. With the block, it is the head of the block.
  assert.equal(roomToOpen(48 * MiB), (100 * 4 + 3 * 44 + 32) * MiB);
  assert.equal(roomToOpen(MiB), (100 + 32) * MiB - 800 + 24);
  assert.deepEqual([0, 7, 8].map((length) => roomToOpen(length) - 32 * MiB), [0, 21, 24]);
  const block = pack(full()), size = new DataView(block.buffer).getUint32(4, true);
  assert.equal(roomToOpen(block.length, block), 100 * size + 3 * (block.length - size) + 32 * MiB);
  assert.equal(roomToOpen(block.length, block.subarray(0, 8)), roomToOpen(block.length, block));
  assert.equal(roomToOpen(block.length, block.subarray(0, 7)), roomToOpen(block.length));
  const within = new Uint8Array(block.length + 16).fill(0xff);
  within.set(block, 16);
  assert.equal(roomToOpen(block.length, within.subarray(16)), roomToOpen(block.length, block));
  // A head that says it is longer than a head can be, or than the block.
  const long = block.slice();
  new DataView(long.buffer).setUint32(4, 2 ** 32 - 1, true);
  assert.equal(roomToOpen(48 * MiB, long), roomToOpen(48 * MiB));
  assert.equal(roomToOpen(1000, long), 100 * 992 + 3 * 8 + 32 * MiB);
  // The blocks that take the most for their length. A head of 4 MiB that is lists in lists, in a field that no
  // review has, with a review around it; then 20 MiB that are the pieces of one triangle, which open as numbers of
  // twice the size; then 20 MiB of one mesh with the filter.
  const start = `const head = (inner, bytes, filter = 0) => Buffer.from(JSON.stringify({ v: 1, kind: "result", made: { by: "site", app: "", at: "" }, title: "", files: { old: "", new: "" }, formats: [], settings: { base: "mm", head: "mm", tolerance: 1 }, notes: [],
      report: { mode: "exact", registration: null, reframed_placements: 0, symmetric_spins: 0, counts: {}, changes: [], bom: [], geometry_bom: null, impacted_assemblies: [] },
      scene: { pairs: [], registration: null, meshes: inner.meshes ?? [], base: [], head: [] }, geometry: { bytes, filter }, later: 0 }).replace('"later":0', '"later":' + (inner.later ?? 0)));
    const block = (text, bytes) => { const all = Buffer.alloc(8 + text.length + (4 - text.length % 4) % 4 + bytes); all.write("CPR1"); all.writeUInt32LE(text.length, 4); text.copy(all, 8); return all; };`;
  const cases = {
    "a head of lists in lists": `() => { ${start} const levels = (4 << 20) / 2 - 300, text = head({ later: "[".repeat(levels) + "]".repeat(levels) }, 0); return new Uint8Array(block(text, 0)); }`,
    "the pieces of one triangle": `() => { ${start} const c = 10 << 20, text = head({ meshes: [{ v: 1, i: 3, po: 0, io: 12, u16: true, marks: { fo: 18, co: 20, c } }] }, 20 + 2 * c), all = block(text, 20 + 2 * c);
      const rows = new Uint16Array(all.buffer, all.byteOffset + all.length - 2 * c, c); for (let k = 0; k < c; k += 8) rows[k + 2] = rows[k + 5] = 4095; return new Uint8Array(all.buffer, all.byteOffset, all.length); }`,
    "one mesh with the filter": `() => { ${start} const v = 1 << 20, i = 3 * (2 << 19) + 3 * 300_000, text = head({ meshes: [{ v, i, po: 0, io: 12 * v, u16: false }] }, 12 * v + 4 * i, 1); return new Uint8Array(block(text, 12 * v + 4 * i)); }`,
  };
  for (const [name, build] of Object.entries(cases)) {
    const { said, length, took, room, blind } = taken(build);
    t.diagnostic(`${name}: ${(length / MiB).toFixed(1)} MiB opened with ${(took / MiB).toFixed(0)} MiB, where the most is ${(room / MiB).toFixed(0)} MiB`);
    assert.equal(said, "opened", name);
    assert.ok(length > 4 * MiB - 1200 && took > length && took < room && room <= blind, `${name}: ${took} of ${room}`);
  }
});
