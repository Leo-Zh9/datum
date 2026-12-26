import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { freshWhenFull } from "../src/formats/model.ts";
import { defaults, ext } from "../src/formats/settings.ts";
import { CUT, open, pack, parse, unpack, Unreadable } from "../src/lib/packed.ts";
import { openResult } from "../src/lib/checkResult.ts";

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
    assert.ok(Object.is(now, was), `${at}: ${now}, not ${was}`);
    return 1;
  }
  assert.ok([Object.prototype, Array.prototype].includes(Object.getPrototypeOf(was)), at);
  assert.equal(Object.getPrototypeOf(now), Object.getPrototypeOf(was), at);
  const [keys, found] = [was, now].map((from) => Object.keys(from).filter((k) => from[k] !== undefined).sort());
  assert.deepEqual(found, keys, at);
  return keys.reduce((count, k) => count + same(now[k], was[k], at + "." + k), 0);
}

const box = (w, d, h, name = "plate", first = 0) => {
  const corners = [[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, h], [w, 0, h], [w, d, h], [0, d, h]];
  const faces = [[1, 3, 2], [1, 4, 3], [5, 6, 7], [5, 7, 8], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 4, 8], [3, 8, 7], [4, 1, 5], [4, 5, 8]];
  return `o ${name}\n` + corners.map((p) => "v " + p.join(" ")).join("\n") + "\n" + faces.map((f) => "f " + f.map((v) => v + first).join(" ")).join("\n") + "\n";
};
const dxf = (...entities) =>
  ["0", "SECTION", "2", "ENTITIES", ...entities.flatMap(([type, ...codes], i) => ["0", type, 5, (0x2f + i).toString(16), ...codes]), "0", "ENDSEC", "0", "EOF"].join("\n");
const sheet = ["LWPOLYLINE", 8, "0", 90, 4, 70, 1, ...[[0, 0], [100, 0], [100, 60], [0, 60]].flatMap(([x, y]) => [10, x, 20, y])];
const circle = (x, y, r) => ["CIRCLE", 8, "0", 10, x, 20, y, 40, r];
const mount = read("../../examples/bench-arm/mount.stl"); // a plate of 100 x 60 x 8 mm with a hole
const gantry = (side) => file(side + ".step", read(`../../examples/gantry-review/${side}.step`));
const marks = ({ scene }) => scene.meshes.filter((m) => m.changedFaces?.includes(1));

// Each: the two files, and what makes it the case that its name says.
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
};
test("a 3MF review retains disabled print item remarks through packing and validation", async () => {
  const make = (printable) => file("plate.3mf", zipSync({ "3D/3dmodel.model": strToU8(
    `<model unit="millimeter"><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/><item objectid="1" transform="1 0 0 0 1 0 0 0 1 20 0 0" printable="${printable}"/></build></model>`) }));
  const was = await review(make("1"), make("0"));
  const remark = was.report.remarks.find(({ kind }) => kind === "printable_items");
  assert.deepEqual(remark, { kind: "printable_items", differs: true, text: "Build items disabled for printing: 0 before, 1 after." });
  assert.deepEqual(openResult(pack(was)).report.remarks, was.report.remarks);
});
const built = new Map();
const finished = (name) => {
  const [files, , settings] = pairs[name];
  if (!built.has(name)) built.set(name, review(...files(), settings));
  return built.get(name);
};

for (const [name, [, proves]] of Object.entries(pairs)) {
  test(`${name} comes back from its block with every field as it was`, async (t) => {
    const was = await finished(name);
    proves(was);
    const block = pack(was), now = open(block), fields = same(now, was);
    t.diagnostic(`${fields} values compared, ${block.length} bytes`);
    assert.ok(fields > 300);
    // Nothing is shared with the block or with the comparison, and packing again gives the same block.
    assert.ok(now.scene.meshes.every((m, g) => m.positions.buffer !== block.buffer && m.positions.buffer !== was.scene.meshes[g].positions.buffer));
    assert.ok(Buffer.from(pack(now)).equals(Buffer.from(block)));
    assert.equal(same(open(pack(was, 0)), was), fields);
  });
}

test("the numbers of the pieces of a cut triangle come back bit for bit, also where two bytes cannot hold them", async () => {
  const was = await finished("an assembly in STEP with marks on the faces that changed");
  const { head } = parse(pack(was)), exact = head.scene.meshes.filter((m) => m.marks?.exact);
  assert.ok(exact.length); // a weight such as a third is not a step of 1/4095
  // A triangle beyond number 65,535, and a part whose cuts left no piece: each is as it was.
  const count = 70_000, positions = new Float32Array(9 * count).map((_, k) => Math.sin(k)), index = Uint32Array.from({ length: 3 * count }, (_, k) => k);
  const changedFaces = new Uint8Array(count).fill(1, 69_990);
  const far = { positions, index, changedFaces, changedCuts: Float32Array.of(69_999, 1, 1, 0, 0, 1, 0, 0) };
  const none = { positions: positions.slice(0, 9), index: index.slice(0, 3), changedFaces: Uint8Array.of(1), changedCuts: new Float32Array() };
  const whole = { ...none, changedCuts: undefined };
  const now = open(pack(scene([far, none, whole])));
  same(now.scene.meshes, [far, none, whole]);
  // -0 is not 0, as a weight or as the number of a triangle, also where everything else fits two bytes.
  const minus = [3, 0].map((at) => ({ ...none, changedCuts: Float32Array.of(0, 1, 1, 0, 0, 1, 0, 0).fill(-0, at, at + 1) }));
  assert.ok(Object.is(minus[0].changedCuts[3], -0) && Object.is(minus[1].changedCuts[0], -0));
  same(open(pack(scene(minus))).scene.meshes, minus);
  assert.deepEqual([now.scene.meshes[0].changedCuts[0], now.scene.meshes[1].changedCuts.length, now.scene.meshes[2].changedCuts], [69_999, 0, undefined]);
});

// A comparison that is only its meshes.
const scene = (meshes, more = {}) => ({
  made, title: "old → new", files: { old: "old.stl", new: "new.stl" }, formats: ["stl", "stl"], settings: defaults, notes: [],
  report: { mode: "approximate", registration: null, reframed_placements: 0, symmetric_spins: 0, counts: {}, changes: [], bom: [], geometry_bom: null, impacted_assemblies: [] },
  scene: { pairs: [], registration: null, meshes, base: [], head: [] },
  ...more,
});

function sample(name) {
  const dir = `../public/samples/${name}/`, json = (part) => JSON.parse(new TextDecoder().decode(read(dir + part)));
  const stored = json("scene.json"), bin = read(dir + "geometry.bin");
  // As the page loads it.
  const shown = { pairs: stored.pairs, registration: stored.registration, meshes: unpack(stored.meshes, bin.buffer), base: stored.base, head: stored.head };
  return { stored, bin, was: scene([], { title: name, report: { mode: "exact", ...json("report.json") }, scene: shown }) };
}
const samples = readdirSync(new URL("../public/samples", import.meta.url));

test("every sample of the site packs to its own geometry.bin and comes back as the page shows it", () => {
  assert.equal(samples.length, 6);
  for (const name of samples) {
    const { stored, bin, was } = sample(name), block = pack(was), { head, bin: geometry } = parse(block), meshes = head.scene.meshes;
    // The file of the sample byte for byte. Where the sample has the same mesh twice, the second one is left out.
    const twice = meshes.length - new Set(meshes.map((m) => [m.po, m.v, m.i].join())).size;
    assert.equal(Buffer.from(geometry).equals(Buffer.from(bin)), !twice, name);
    assert.equal(geometry.byteLength < bin.length, twice > 0, name);
    assert.ok(meshes.every((m) => !m.marks?.exact), name);
    same(unpack(meshes, geometry), unpack(stored.meshes, bin.buffer), name);
    assert.ok(same(open(block), was) > 10_000, name);
  }
});

test("the block of one triangle is these bytes", () => {
  const triangle = {
    positions: Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9.5), index: Uint32Array.of(0, 2, 1),
    changedFaces: Uint8Array.of(1), changedCuts: Float32Array.of(0, 1, 1, 0, 0, 1, 1 / 3, 0.25),
  };
  const part = { id: "a", name: "plate", path: "plate", m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], g: 0, s: "geometry_modified" };
  const was = scene([triangle], { timing: "Compared in 12 ms." });
  Object.assign(was.scene, { pairs: [[0, 0]], base: [part], head: [part] });
  const head =
    '{"v":1,"kind":"result","made":{"by":"site","app":"12a94134","at":"2026-12-24T10:15Z"},"title":"old → new","files":{"old":"old.stl","new":"new.stl"},' +
    '"formats":["stl","stl"],"settings":{"base":"mm","head":"mm","tolerance":0.15},"notes":[],"timing":"Compared in 12 ms.",' +
    '"report":{"mode":"approximate","registration":null,"reframed_placements":0,"symmetric_spins":0,"counts":{},"changes":[],"bom":[],"geometry_bom":null,"impacted_assemblies":[]},' +
    '"scene":{"pairs":[[0,0]],"registration":null,"base":[{"id":"a","name":"plate","path":"plate","m":[1,0,0,0,0,1,0,0,0,0,1,0],"g":0,"s":"geometry_modified"}],' +
    '"head":[{"id":"a","name":"plate","path":"plate","m":[1,0,0,0,0,1,0,0,0,0,1,0],"g":0,"s":"geometry_modified"}],' +
    '"meshes":[{"v":3,"i":3,"po":0,"io":36,"u16":true,"marks":{"fo":42,"co":44,"c":8,"exact":true}}]},"geometry":{"bytes":76,"filter":1}}';
  const text = Buffer.from(head, "utf8");
  assert.equal(text.length, 841); // the arrow takes three bytes
  const geometry =
    "000000" + "000000" + "8080e0" + "3f4040" + // x of the three corners: 1, 4, 7. All first bytes, then all second ones, and so on
    "000000" + "000000" + "00a000" + "404041" + // y: 2, 5, 8
    "000000" + "000000" + "40c018" + "404041" + // z: 3, 6, 9.5
    "000401" + "000000" + // corners 0, 2, 1 as steps 0, +2, -1, which are 0, 4, 1 without a sign
    "01" + "00" + // the triangle is marked; then to a multiple of 4
    "00000000" + "0000803f" + "0000803f" + "00000000" + "00000000" + "0000803f" + "abaaaa3e" + "0000803e"; // its one piece
  const block = Buffer.concat([Buffer.from("CPR1"), Buffer.from([0x49, 3, 0, 0]), text, Buffer.alloc(3), Buffer.from(geometry, "hex")]);
  assert.equal(Buffer.from(pack(was)).toString("hex"), block.toString("hex"));
  same(open(new Uint8Array(block)), was);
});

test("meshes with the same numbers are stored once", async () => {
  const was = await finished("a comparison with nothing changed");
  const { head } = parse(pack(was)), meshes = head.scene.meshes;
  const distinct = new Set(meshes.map((m) => m.po));
  assert.equal(meshes.length, 90);
  assert.equal(distinct.size, 45); // each part of the old file, which the new file has again
  const once = [...distinct].map((po) => was.scene.meshes[meshes.findIndex((m) => m.po === po)]);
  assert.equal(head.geometry.bytes, parse(pack(scene(once))).head.geometry.bytes);
  // Not the same: other marks on the same triangles, a zero with another sign, or the same numbers in another order.
  const positions = Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), index = Uint32Array.of(0, 1, 2);
  const list = [{ positions, index }, { positions: positions.slice(), index: Uint16Array.from(index) }, { positions, index, changedFaces: Uint8Array.of(1) },
    { positions, index, changedFaces: Uint8Array.of(0) }, { positions: positions.map((v) => v || -0), index },
    { positions: Float32Array.of(0, 0, 0, 0, 1, 0, 1, 0, 0), index }, { positions, index: Uint32Array.of(0, 2, 1) }];
  const stored = parse(pack(scene(list))).head.scene.meshes;
  assert.deepEqual(stored.map((m) => m.po), [0, 0, 44, 88, 132, 176, 220]);
  same(open(pack(scene(list))).scene.meshes, list);
  // With their marks.
  const plate = (await finished("an assembly in STEP with marks on the faces that changed")).scene.meshes.find((m) => m.changedCuts?.length);
  const copy = { ...plate, changedCuts: plate.changedCuts.slice() };
  assert.equal(parse(pack(scene([plate, copy, plate]))).head.geometry.bytes, parse(pack(scene([plate]))).head.geometry.bytes);
  // Looking for them compares no mesh with another where 400 parts have the same numbers with their triangles in
  // another order. Counted, not timed: how often a part is taken up.
  const corners = Float32Array.from({ length: 9000 }, (_, k) => Math.sin(k));
  let taken = 0;
  const counted = (positions, index) => ({
    get positions() {
      taken++;
      return positions;
    },
    index,
  });
  const takes = (meshes) => {
    taken = 0;
    return [pack(scene(meshes)), taken];
  };
  const turned = Array.from({ length: 400 }, (_, n) => counted(corners, Uint32Array.from({ length: 3000 }, (_, k) => (k + 3 * n) % 3000)));
  const [, apart] = takes(turned.map(({ index }, n) => counted(corners.map((v) => v + n), index))), [many, turns] = takes(turned);
  assert.ok(apart >= turned.length);
  assert.equal(turns, apart); // as often as parts that share no number
  assert.equal(new Set(parse(many).head.scene.meshes.map((m) => m.po)).size, 400);
  same(open(many).scene.meshes, turned);
  // Different meshes can have one sum. The sum goes through the numbers of a mesh one by one, so two meshes have the
  // same one if their first number differs and their second makes up for it. The first four with one sum are
  // each stored once, however often they come. A later one is stored each time, and so no mesh is compared with
  // more than four others.
  const sameSum = (first) => {
    const numbers = new Uint32Array(Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0).buffer), step = (n) => Math.imul(-2128831035 ^ n, 16777619);
    numbers[1] = step(numbers[0]) ^ numbers[1] ^ step(first);
    numbers[0] = first;
    return new Float32Array(numbers.buffer);
  };
  const five = [1, 2, 3, 4, 5].map((first) => ({ positions: sameSum(first), index })), again = [...five, ...five.map((m) => ({ ...m, positions: m.positions.slice() })), ...five];
  assert.deepEqual(parse(pack(scene(again))).head.scene.meshes.map((m) => m.po / 44), [0, 1, 2, 3, 4, 0, 1, 2, 3, 5, 0, 1, 2, 3, 6]);
  same(open(pack(scene(again))).scene.meshes, again);
  const [alike, most] = takes(Array.from({ length: 400 }, (_, n) => counted(sameSum(n + 1), index)));
  assert.equal(new Set(parse(alike).head.scene.meshes.map((m) => m.po)).size, 400);
  assert.ok(most > apart && most < 4 * apart, `${most}, and ${apart} without comparing`);
});

test("equal parts on a grid are each stored once", () => {
  // A post of 48 corners at 1,000 places, the same in both revisions: 2,000 meshes, of which no two of one revision are equal.
  const post = Array.from({ length: 24 }, (_, k) => [4 * Math.cos((k * Math.PI) / 12), 4 * Math.sin((k * Math.PI) / 12)]).flatMap(([x, y]) => [[x, y, 0], [x, y, 6]]);
  const index = Uint32Array.from({ length: 3 * 46 }, (_, k) => (Math.floor(k / 3) + (k % 3)) % 48);
  const revision = () => Array.from({ length: 1000 }, (_, n) => ({ positions: Float32Array.from(post.flatMap(([x, y, z]) => [x + 14 * (n % 10), y + 14 * (Math.floor(n / 10) % 10), z + 14 * Math.floor(n / 100)])), index }));
  const grid = [...revision(), ...revision()], block = pack(scene(grid)), stored = parse(block).head.scene.meshes.map((m) => m.po);
  assert.equal(new Set(stored).size, 1000);
  assert.deepEqual(stored.slice(1000), stored.slice(0, 1000));
  same(open(block).scene.meshes, grid);
});

// A block with this head and these bytes after it.
function blockOf(head, rest) {
  const text = Buffer.from(JSON.stringify(head)), start = Buffer.alloc(8);
  start.write("CPR1");
  start.writeUInt32LE(text.length, 4);
  return new Uint8Array(Buffer.concat([start, text, Buffer.alloc((4 - (text.length % 4)) % 4), rest]));
}

test("opening a block takes memory and work by its length, whatever its head says", () => {
  // 300 meshes without triangles that name the same 131,072 numbers of cuts, or nearly the same.
  const count = 131_072, entries = 300, lists = ({ scene }) => scene.meshes.flatMap((m) => [m.positions, m.index, m.changedFaces, m.changedCuts]);
  const naming = (marks, bytes, corners = () => 0, names = entries) =>
    blockOf({ ...scene([]), v: 1, kind: "result", scene: { pairs: [], registration: null, base: [], head: [], meshes: Array.from({ length: names }, (_, k) => ({ v: 0, i: corners(k), po: 0, io: 0, u16: true, marks: marks(k) })) }, geometry: { bytes, filter: 1 } }, Buffer.alloc(bytes, 1));
  for (const exact of [undefined, true]) {
    const block = naming(() => ({ fo: 0, co: 0, c: count, exact }), count * (exact ? 4 : 2)), now = open(block);
    assert.equal(now.scene.meshes[entries - 1].changedCuts.length, count);
    // One list for all of them, and nothing but that and the one copy of the geometry.
    assert.equal(new Set(now.scene.meshes.map((m) => m.changedCuts)).size, exact ? entries : 1);
    const held = [...new Set(lists(now).map((list) => list.buffer))].reduce((sum, buffer) => sum + buffer.byteLength, 0);
    assert.ok(held <= 3 * block.length, `${held} for ${block.length}`);
  }
  // Different lists that lie over each other would each be read: together they are more than the block holds.
  for (const exact of [undefined, true]) {
    refused(naming((k) => ({ fo: 0, co: 0, c: count - 8 * k, exact }), count * (exact ? 4 : 2)), "damaged", /damaged and cannot be shown/);
    refused(naming((k) => ({ fo: 0, co: 8 * k, c: count - 4 * k, exact }), count * (exact ? 4 : 2)), "damaged", /damaged and cannot be shown/);
    // Lists of one length that begin at different places, and one list with marks that begin at different places.
    refused(naming((k) => ({ fo: 0, co: 4 * k, c: count - entries, exact }), count * (exact ? 4 : 2)), "damaged", /damaged and cannot be shown/);
    refused(naming((k) => ({ fo: k, co: 0, c: count, exact }), count * (exact ? 4 : 2)), "damaged", /damaged and cannot be shown/);
    // Ten meshes with one list of pieces and 0, 3, 6 and more corners: ten lists, in a block with room for one and
    // for the corners.
    const few = (corners) => naming(() => ({ fo: 0, co: 0, c: count, exact }), count * (exact ? 4 : 2) + 1024, corners, 10);
    assert.equal(open(few(() => 6)).scene.meshes.length, 10);
    refused(few((k) => 3 * k), "damaged", /damaged and cannot be shown/);
  }
  // One place read as numbers of two bytes and as numbers of four is two lists.
  for (const order of [0, 1]) refused(naming((k) => ({ fo: 0, co: 0, c: count, ...(k % 2 === order && { exact: true }) }), count * 4, undefined, 2), "damaged", /damaged and cannot be shown/);
  // Two that fit side by side are not too much.
  const half = (k) => ({ fo: 0, co: k % 2 ? count : 0, c: count / 2 });
  assert.equal(open(naming(half, 2 * count)).scene.meshes.length, entries);
});

test("the filter makes a block much smaller once compressed, and undoing it gives every byte back", () => {
  const { bin, was } = sample("jubilee-groovemount"), [plain, filtered] = [0, 1].map((filter) => pack(was, filter));
  assert.equal(plain.length, filtered.length);
  assert.ok(Buffer.from(plain.subarray(plain.length - bin.length)).equals(Buffer.from(bin)));
  for (const block of [plain, filtered]) assert.ok(Buffer.from(parse(block).bin).equals(Buffer.from(bin)));
  const [before, after] = [plain, filtered].map((block) => deflateRawSync(block).length);
  assert.ok(after < 0.7 * before, `${after} of ${before}`);
  // Corners far apart in the list, in two bytes and in four: the steps between them wrap around and come back.
  const jumps = (corners) => ({ positions: new Float32Array(3 * corners).map((_, k) => Math.fround(Math.tan(k))), index: Uint32Array.of(corners - 1, 0, corners - 2, 1, corners - 1, 0, 40_000, 3, 32_768) });
  const list = [jumps(65_535), jumps(65_536), jumps(70_001)], block = pack(scene(list));
  assert.deepEqual(parse(block).head.scene.meshes.map((m) => m.u16).filter((_, g) => g !== 1), [true, false]);
  same(open(block).scene.meshes, list);
});

// The same block with another head, or with other bytes in front.
function changed(block, change) {
  const size = new DataView(block.buffer).getUint32(4, true), head = JSON.parse(Buffer.from(block.subarray(8, 8 + size)).toString());
  const next = change(head);
  return blockOf(next === undefined ? head : next, block.subarray(8 + size + ((4 - (size % 4)) % 4)));
}
const refused = (block, why, message) =>
  assert.throws(() => open(block), (error) => error instanceof Unreadable && error.why === why && message.test(error.message), `expected "${why}"`);

test("a block of a later version is refused and says that the page is too old for it", async () => {
  const block = pack(await finished("a drawing")), later = /^This review was shared with a newer version\. Reload the page\.$/;
  same(open(changed(block, () => {})), open(block));
  refused(changed(block, (head) => void (head.v = 2)), "newer", later);
  refused(changed(block, (head) => void (head.kind = "set")), "newer", later);
  refused(changed(block, (head) => ({ v: 1, kind: "set", made, title: "Three reviews", items: [] })), "newer", later);
  refused(changed(block, (head) => void (head.geometry.filter = 2)), "newer", later);
  // A later version has a higher digit as its fourth byte. Any other byte there is damage.
  const fourth = (letter) => Uint8Array.from(block, (byte, at) => (at === 3 ? letter.charCodeAt(0) : byte));
  for (const digit of "29") refused(fourth(digit), "newer", later);
  for (const letter of "0\0A:/ \xff") refused(fourth(letter), "damaged", /damaged/);
  // What a reader of this version does not know, it leaves alone.
  assert.equal(open(changed(block, (head) => void (head.later = { v: 2 }))).title, "plate.dxf → plate.dxf");
});

test("a block that was cut off or changed is refused as damaged, whatever is left of it", async () => {
  const block = pack(await finished("a mesh pair with a plate that got thicker")), damaged = /^This shared review is damaged and cannot be shown\.$/;
  const size = new DataView(block.buffer).getUint32(4, true), bytes = parse(block).head.geometry.bytes;
  for (let length = 0; length < block.length; length += length < 16 || Math.abs(length - 8 - size) < 8 ? 1 : 37) refused(block.subarray(0, length), "damaged", damaged);
  refused(new Uint8Array([...block, 0]), "damaged", damaged);
  const other = block.slice();
  other.set(Buffer.from("glTF"));
  refused(other, "damaged", damaged);
  // A head of more than 4 MiB is not read. Spaces after it are JSON too, so only its length is wrong.
  const long = (length) => {
    const all = new Uint8Array(8 + length + block.length - 8 - size - ((4 - (size % 4)) % 4)).fill(" ".charCodeAt(0));
    all.set(block.subarray(0, 8 + size));
    new DataView(all.buffer).setUint32(4, length, true);
    all.set(block.subarray(block.length - bytes), 8 + length);
    return all;
  };
  same(open(long(4 << 20)), open(block));
  refused(long((4 << 20) + 4), "damaged", damaged);
  const torn = block.slice(), inTitle = Buffer.from(block).indexOf("mount.stl");
  torn[inTitle] = 0xff; // a name that is not UTF-8
  refused(torn, "damaged", damaged);
  torn[inTitle] = block[inTitle];
  torn[8] = "[".charCodeAt(0); // not JSON
  refused(torn, "damaged", damaged);
  const deep = new Uint8Array(8 + 400_000).fill("[".charCodeAt(0));
  deep.set(block.subarray(0, 4));
  new DataView(deep.buffer).setUint32(4, 400_000, true);
  refused(deep, "damaged", damaged);
  for (const change of [
    () => null, () => [], () => "review", (head) => void (head.v = 0), (head) => void delete head.v, (head) => void (head.v = "1"), (head) => void (head.kind = 3),
    (head) => void (head.geometry.bytes -= 4), (head) => void (head.geometry.bytes += 4), (head) => void delete head.geometry, (head) => void (head.geometry.filter = 0.5),
    (head) => void delete head.scene, (head) => void (head.scene.meshes = { length: 2 }), (head) => void (head.scene.meshes[0] = null),
    (head) => void (head.scene.meshes[0].po = bytes), (head) => void (head.scene.meshes[0].po = 2), (head) => void (head.scene.meshes[0].po = -4), (head) => void (head.scene.meshes[0].po = 0.5),
    (head) => void (head.scene.meshes[1].v = 1e9), (head) => void (head.scene.meshes[1].v = "8"), (head) => void (head.scene.meshes[1].i = 2 ** 33), (head) => void (head.scene.meshes[1].io += 1),
    (head) => void (head.scene.meshes[0].marks.fo = bytes), (head) => void (head.scene.meshes[0].marks.c = 1e7),
    (head) => void (head.scene.meshes[0].marks.co = bytes + 2), (head) => void (head.scene.meshes[0].i += 1),
    // Many meshes in the same place, each a little shorter: more work than the block is long.
    (head) => void (head.scene.meshes = Array.from({ length: 30 }, (_, k) => ({ ...head.scene.meshes[0], marks: undefined, v: head.scene.meshes[0].v - k }))),
  ]) refused(changed(block, change), "damaged", damaged);
  // Cuts of four bytes a number need a place for those, and twice the room.
  const third = pack(scene([{ positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), index: Uint32Array.of(0, 1, 2), changedFaces: Uint8Array.of(1), changedCuts: Float32Array.of(0, 1, 1, 0, 0, 1, 1 / 3, 0.25) }]));
  assert.deepEqual(parse(third).head.scene.meshes[0].marks, { fo: 42, co: 44, c: 8, exact: true });
  for (const [field, value] of [["co", 42], ["c", 16]]) refused(changed(third, (head) => void (head.scene.meshes[0].marks[field] = value)), "damaged", damaged);
  // The same mesh named many times is read once.
  const often = changed(block, (head) => void (head.scene.meshes = Array(500).fill(head.scene.meshes[0])));
  same(open(often).scene.meshes[499], open(block).scene.meshes[0]);
  // Also where its corners are said to take two bytes in other words.
  const worded = changed(block, (head) => void head.scene.meshes.push(...[1, "yes", [0], {}].map((u16) => ({ ...head.scene.meshes[1], marks: undefined, u16 }))));
  assert.equal(parse(block).head.scene.meshes[1].u16, true);
  for (const g of [2, 3, 4, 5]) same(open(worded).scene.meshes[g], { ...open(block).scene.meshes[1], changedFaces: undefined, changedCuts: undefined });
  same(open(worded).scene.meshes[1], open(block).scene.meshes[1]);
  // A block of its own that is shorter than its first eight bytes.
  for (let length = 0; length < 8; length++) refused(block.slice(0, length), "damaged", damaged);
});

test("what would not come back as it was is not packed", async () => {
  const was = await finished("a mesh pair with a plate that got thicker"), cannot = { message: "This comparison holds something that cannot be stored, so it cannot be shared." };
  const mesh = was.scene.meshes[0], withMesh = (more) => ({ ...was, scene: { ...was.scene, meshes: [{ ...mesh, ...more }, was.scene.meshes[1]] } });
  const withReport = (more) => ({ ...was, report: { ...was.report, ...more } });
  assert.throws(() => pack(withMesh({ outline: () => ({}) })), cannot); // marks that are not worked out yet
  assert.throws(() => pack(withMesh({ changedFaces: mesh.changedFaces.slice(1) })), cannot);
  assert.throws(() => pack(withMesh({ changedFaces: undefined, changedCuts: new Float32Array(CUT) })), cannot); // cuts without marks
  assert.throws(() => pack(withMesh({ colors: new Uint8Array(3) })), cannot); // something that this version does not store
  assert.throws(() => pack(withMesh({ positions: mesh.positions.slice(1) })), cannot);
  for (const value of [NaN, Infinity, -Infinity]) assert.throws(() => pack(withReport({ threshold_mm: value })), cannot);
  assert.throws(() => pack(withReport({ notes: ["one", undefined] })), cannot);
  assert.throws(() => pack(withReport({ evidence: new Map([["mm", 1]]) })), cannot);
  assert.throws(() => pack(withReport({ evidence: Float32Array.of(1) })), cannot);
  assert.throws(() => pack(withReport({ evidence: () => 1 })), cannot);
  assert.throws(() => pack(scene([{ positions: mesh.positions, index: mesh.index.slice(1) }])), cannot);
  // -0 stays -0 by way of a word, which a name must not hold.
  assert.throws(() => pack({ ...was, title: 'plate "\0-0' }), cannot);
  assert.throws(() => pack(withReport({ counts: { "\0-0": 1 } })), cannot);
  const zeros = open(pack(withReport({ registration: { translation_mm: [-0, 0, -0.5], rotation_deg: -0 }, notes: ["-0", "\0-", '"\\u0000-0"'] })));
  assert.deepEqual([zeros.report.registration, zeros.report.notes], [{ translation_mm: [-0, 0, -0.5], rotation_deg: -0 }, ["-0", "\0-", '"\\u0000-0"']]);
  assert.throws(() => pack(withReport({ notes: Array(2 << 20).fill("") })), { message: "This comparison has too many parts and changes, so it cannot be shared." });
  // A corner beyond the vertices, which two bytes would turn into another corner.
  const three = Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0);
  for (const corner of [3, 70_000, 2 ** 32 - 1]) assert.throws(() => pack(scene([{ positions: three, index: Uint32Array.of(0, 1, corner) }])), cannot);
  assert.throws(() => pack(scene([{ positions: new Float32Array(3 * 70_000), index: Uint32Array.of(0, 1, 70_000) }])), cannot);
  // What JSON would write as something else, or leave out.
  for (const evidence of [new Date(0), { toJSON: () => 5, mm: 1 }, { at: Symbol("mm") }, [Symbol("mm"), 1], { [Symbol("mm")]: 1, at: 1 }, 5n, [5n], Object.create(null), new (class Point {})(), new Set([1]), Object.assign([1], { unit: "mm" })])
    assert.throws(() => pack(withReport({ evidence })), cannot);
  // A field that a review, its files or its scene has no place for.
  assert.throws(() => pack({ ...was, key: "datum:session:1" }), cannot);
  assert.throws(() => pack({ ...was, files: { ...was.files, folder: "/Users/me" } }), cannot);
  assert.throws(() => pack({ ...was, scene: { ...was.scene, camera: new Float32Array(3) } }), cannot);
  same(open(pack({ ...was, sample: undefined, scene: { ...was.scene, units: "mm" } })), { ...was, scene: { ...was.scene, units: "mm" } });
  same(open(pack(withReport({ threshold_mm: 0.15, undrawn: undefined }))), withReport({ threshold_mm: 0.15 }));
  same(open(pack(was)), was); // and none of that changed the comparison
});

test("a block names its files without their folders", async () => {
  const was = await finished("a drawing");
  const now = open(pack({ ...was, files: { old: "/Users/me/Desktop/secret project/plate.dxf", new: "C:\\work\\client\\plate v2.dxf" } }));
  assert.deepEqual(now.files, { old: "plate.dxf", new: "plate v2.dxf" });
  assert.equal(now.title, was.title);
});
