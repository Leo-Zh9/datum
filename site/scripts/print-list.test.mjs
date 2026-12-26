import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BufferAttribute, BufferGeometry, ExtrudeGeometry, Matrix4, Path, Shape, Vector2 } from "three";
import { strToU8, zipSync } from "fflate";
import { compare } from "../src/formats/compare.ts";
import { sameTriangles } from "../src/formats/triangles.ts";

// What the comment of the Action says about prints, from reports that the engine really makes.
const noCad = () => assert.fail("asked for the CAD kernel");
function printGroup(name, report) {
  const file = { fileStatus: "M", basePath: name, headPath: name, state: "analyzed", report };
  const { stdout, stderr } = spawnSync("python3", ["-c", "import json, sys; from render_comment import PRINTS, print_group; from result_file import check; file = json.load(sys.stdin); check(file['report']); print(PRINTS[print_group(file)])"],
    { cwd: "../.github/actions/revision-report", input: JSON.stringify(file), encoding: "utf8" });
  assert.equal(stderr, "");
  return stdout.trim();
}

const rectangle = (w, h) => new Shape([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map((p) => new Vector2(...p)));
const circle = (x, y, d, sides, Kind) => new Kind(Array.from({ length: sides }, (_, i) =>
  new Vector2(x + (d / 2) * Math.cos((2 * Math.PI * i) / sides), y + (d / 2) * Math.sin((2 * Math.PI * i) / sides))));
// Holes are [x, y, diameter] and go right through. The body stands on z = at.
function body(outline, height, holes = [], at = 0) {
  outline.holes = holes.map(([x, y, d]) => circle(x, y, d, 48, Path));
  return new ExtrudeGeometry(outline, { depth: height, bevelEnabled: false }).translate(0, 0, at);
}
const plate = (w, h, ...holes) => body(rectangle(w, h), 5, holes);
const disc = (...holes) => body(circle(0, 0, 60, 96, Shape), 5, holes);
const cube = ([x, y]) => [body(rectangle(30, 30), 30), body(rectangle(4, 4), 2, [], 30).translate(x, y, 0)];
const corners = (g) => (g.index ? g.toNonIndexed() : g).getAttribute("position").array;
function stl(...bodies) {
  const all = bodies.flat().flatMap((g) => [...corners(g)]), count = all.length / 9, view = new DataView(new ArrayBuffer(84 + 50 * count));
  view.setUint32(80, count, true);
  all.forEach((v, i) => view.setFloat32(84 + 50 * Math.floor(i / 9) + 12 + 4 * (i % 9), v, true));
  return { name: "part.stl", bytes: new Uint8Array(view.buffer) };
}
// One object for each body. Type, item and inside belong to the first one. Edit changes the text of the model, and files adds others.
function threeMF(bodies, names = [], { type = "model", item = "", inside = "", edit = (text) => text, files = {} } = {}) {
  const objects = bodies.map((g, k) => {
    const a = corners(g), vertices = [], faces = [];
    for (let i = 0; i < a.length; i += 3) vertices.push(`<vertex x="${a[i]}" y="${a[i + 1]}" z="${a[i + 2]}"/>`);
    for (let i = 0; i < vertices.length; i += 3) faces.push(`<triangle v1="${i}" v2="${i + 1}" v3="${i + 2}"/>`);
    return `<object id="${k + 1}" name="${names[k] ?? "body " + k}" type="${k ? "model" : type}"><mesh><vertices>${vertices.join("")}</vertices><triangles>${faces.join("")}</triangles>${k ? "" : inside}</mesh></object>`;
  });
  const items = objects.map((_, k) => `<item objectid="${k + 1}" ${k ? "" : item}/>`).join("");
  const model = edit(`<model unit="millimeter"><resources>${objects.join("")}</resources><build>${items}</build></model>`);
  return { name: "part.3mf", bytes: zipSync(Object.fromEntries(Object.entries({ "3D/3dmodel.model": model, ...files }).map(([name, text]) => [name, strToU8(text)]))) };
}
const by = (x) => (g) => g.clone().translate(x, 0, 0);
const turned = (g) => g.clone().applyMatrix4(new Matrix4().makeRotationX(Math.PI / 2));

// The corners of every triangle in another order: [1, 2, 0] is the same triangle, [0, 2, 1] faces the other way.
const reordered = (order) => (g) => {
  const a = corners(g), out = a.slice();
  for (let i = 0; i < a.length; i++) out[i] = a[9 * Math.floor(i / 9) + 3 * order[Math.floor(i / 3) % 3] + (i % 3)];
  return new BufferGeometry().setAttribute("position", new BufferAttribute(out, 3));
};
const inward = reordered([0, 2, 1]);
const backwards = (g) => {
  const a = [...corners(g)], out = [];
  for (let i = a.length - 9; i >= 0; i -= 9) out.push(...a.slice(i, i + 9));
  return new BufferGeometry().setAttribute("position", new BufferAttribute(Float32Array.from(out), 3));
};
const lattice = (radius) => ({ inside: `<b:beamlattice xmlns:b="urn:b" radius="${radius}"><b:beams><b:beam v1="0" v2="1"/></b:beams></b:beamlattice>` });
const setting = (name, text) => ({ files: { ["Metadata/" + name]: text } });
const volume = (kind) => setting("Slic3r_PE_model.config", `<config><volume firstid="0" lastid="11"><metadata type="volume" key="volume_type" value="${kind}"/></volume></config>`);
const obj = (text) => ({ name: "part.obj", bytes: strToU8(text) });
const tetra = "o a\nv 0 0 0\nv 40 0 0\nv 0 40 0\nv 0 0 40\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 1 4 3\n";
const edited = (from, to) => ({ edit: (text) => text.replace(from, to) });
const colours = (n) => edited(/<resources><object id="1"/, `<resources><basematerials id="9"><base name="PLA" displaycolor="#fff"/><base name="PVA" displaycolor="#000"/></basematerials><object pid="9" pindex="${n}" id="1"`);
const date = (day) => edited("<resources>", `<metadata name="CreationDate">2026-01-01</metadata><metadata name="ModificationDate">${day}</metadata><resources>`);
const painted = (n) => ({ edit: (text) => { let i = 0; return text.replace(/<triangle /g, (tag) => (i++ === n ? tag + 'paint_supports="4" ' : tag)); } });
const grouped = (type) => ({ edit: (text) => text.replace("</resources>", `<object id="9" type="${type}"><components><component objectid="1"/></components></object></resources>`).replace(/<build>.*<\/build>/, '<build><item objectid="9"/></build>') });

const again = "Print again", unknown = "May have changed, check before printing", same = "Same shape";
const moved = ["position_modified"], reshaped = ["geometry_modified"];
const four = (d) => [[20, 0, 3.4], [-20, 0, 3.4], [0, 20, 3.4], [0, -20, d]];
const row = (d) => [0, 1, 2, 3, 4].map((i) => plate(60, 40, [15, 5, i === 2 ? d : 3.4]).translate(0, 70 * i, 0));
const bolt = plate(40, 40, [12, 0, 3.4]), wide = plate(60, 40, [15, 5, 3.4]);
const small = body(rectangle(0.2, 0.2), 0.2, [], 9);
// The triangle after number n is replaced by a copy of it.
const twice = (g, n) => new BufferGeometry().setAttribute("position", new BufferAttribute(corners(g).slice().copyWithin(9 * n + 9, 9 * n, 9 * n + 9), 3));

for (const [title, old, next, categories, group] of [
  ["a hole at another angle in a square plate", stl(bolt), stl(plate(40, 40, [8.485, 8.485, 3.4])), reshaped, again],
  ["a boss at another angle on a cube", stl(cube([10, 0])), stl(cube([7.07, 7.07])), reshaped, again],
  ["a larger hole in a disc that moved", stl(disc(...four(3.4))), stl(by(50)(disc(...four(5)))), [...reshaped, ...moved], again],
  ["a new hole in a large plate that moved", stl(plate(200, 200, [50, 50, 5])), stl(by(10)(plate(200, 200, [50, 50, 5], [-50, 20, 3]))), [...reshaped, ...moved], again],
  ["a larger hole in a plate that turned and moved", stl(wide), stl(by(50)(turned(plate(60, 40, [15, 5, 4.2])))), [...reshaped, ...moved], again],
  // The engine says only "moved" here, although the shape changed.
  ["a slightly larger hole in a plate that moved", stl(wide), stl(by(50)(plate(60, 40, [15, 5, 3.6]))), moved, unknown],
  // It says the same for parts that really only moved.
  ["a plate that moved", stl(wide), stl(by(50)(wide)), moved, unknown],
  ["a plate that turned", stl(wide), stl(turned(wide)), moved, unknown],
  ["a square plate with its hole on the other axis", stl(bolt), stl(plate(40, 40, [0, 12, 3.4])), moved, unknown],
  ["one of two bodies that moved", threeMF([wide, by(100)(bolt)]), threeMF([wide, by(110)(bolt)]), moved, unknown],
  // Without a move the surfaces are measured, at samples and with a threshold.
  ["a slightly larger hole", stl(wide), stl(plate(60, 40, [15, 5, 3.6])), [], unknown],
  ["a larger hole", stl(wide), stl(plate(60, 40, [15, 5, 4.4])), reshaped, again],
  ["a new hole in a thin sheet", stl(body(rectangle(100, 100), 0.4)), stl(body(rectangle(100, 100), 0.4, [[20, 10, 4]])), reshaped, again],
  ["the same file", stl(wide), stl(wide), [], same],
  ["triangles in another order", stl(wide, by(100)(bolt)), stl(by(100)(bolt), wide), [], same],
  ["another name", threeMF([wide], ["plate"]), threeMF([wide], ["cover"]), ["metadata_changed"], unknown],
  ["triangles that start at another corner", stl(wide), stl(reordered([1, 2, 0])(wide)), [], same],
  ["a hollow that became solid", stl(cube([5, 0])[0], inward(small)), stl(cube([5, 0])[0], small), [], unknown],
  ["one triangle twice and another one missing", stl(twice(wide, 0)), stl(twice(wide, 3)), [], unknown],
  ["the same body as STL and as 3MF", stl(wide), threeMF([wide]), [], unknown],
  ["two bodies that became one", threeMF([wide, by(100)(bolt)]), stl(wide, by(100)(bolt)), [], unknown],
  ["a body that became support", threeMF([wide]), threeMF([wide], [], { type: "support" }), [], unknown],
  ["a body that is no longer printed", threeMF([wide]), threeMF([wide], [], { item: 'printable="0"' }), ["removed", "quantity_changed"], unknown],
  ["a body enabled again", threeMF([wide], [], { item: 'printable="false"' }), threeMF([wide]), ["added", "quantity_changed"], again],
  ["a disabled body and an edited print", threeMF([wide, by(100)(bolt)]),
    threeMF([wide, by(100)(plate(50, 40, [12, 0, 3.4]))], [], { item: 'printable="0"' }),
    ["geometry_modified", "removed", "quantity_changed"], again],
  ["thicker beams of a lattice", threeMF([wide], [], lattice(1)), threeMF([wide], [], lattice(3)), [], unknown],
  ["a body that is now cut away", threeMF([wide], [], volume("ModelPart")), threeMF([wide], [], volume("NegativeVolume")), [], unknown],
  ["the same slicer settings", threeMF([wide], [], volume("ModelPart")), threeMF([wide], [], volume("ModelPart")), [], same],
  // Everything else in a 3MF has to be equal, and with settings the numbers of the triangles as well.
  ["a 3MF with triangles in another order", threeMF([wide]), threeMF([backwards(reordered([1, 2, 0])(wide))]), [], same],
  ["the same with slicer settings", threeMF([wide], [], volume("ModelPart")), threeMF([reordered([1, 2, 0])(wide)], [], volume("ModelPart")), [], unknown],
  ["two bodies that swapped their numbers", threeMF([wide, by(100)(bolt)], ["a", "b"], volume("NegativeVolume")), threeMF([by(100)(bolt), wide], ["b", "a"], volume("NegativeVolume")), [], unknown],
  ["other holes in the settings", threeMF([wide], [], setting("Slic3r_PE_sla_drain_holes.txt", "object_id=1|0 0 0")), threeMF([wide], [], setting("Slic3r_PE_sla_drain_holes.txt", "object_id=1|5 5 0")), [], unknown],
  ["another compensation in the settings", threeMF([wide], [], setting("Slic3r_PE.config", "; xy_size_compensation = 0")), threeMF([wide], [], setting("Slic3r_PE.config", "; xy_size_compensation = -0.4")), [], unknown],
  ["settings that were added", threeMF([wide]), threeMF([wide], [], volume("ModelPart")), [], unknown],
  ["another picture", threeMF([wide], [], setting("thumbnail.png", "old")), threeMF([wide], [], setting("thumbnail.png", "new")), [], same],
  ["another date", threeMF([wide], [], date("2026-01-01")), threeMF([wide], [], date("2026-12-23")), [], same],
  ["another date in a project of a slicer", threeMF([wide], [], { ...date("2026-01-01"), ...volume("ModelPart") }), threeMF([wide], [], { ...date("2026-12-23"), ...volume("ModelPart") }), [], same],
  ["another colour", threeMF([wide], [], colours(0)), threeMF([wide], [], colours(1)), [], unknown],
  ["support painted on another triangle", threeMF([wide], [], painted(0)), threeMF([wide], [], painted(5)), [], unknown],
  ["support painted on the first triangle, which is another one", threeMF([wide], [], painted(0)), threeMF([backwards(wide)], [], painted(0)), [], unknown],
  ["triangles in another order in a lattice", threeMF([wide], [], lattice(1)), threeMF([backwards(wide)], [], lattice(1)), [], unknown],
  ["a group that became support", threeMF([wide], [], grouped("model")), threeMF([wide], [], grouped("support")), [], unknown],
  ["a second model in another folder", threeMF([wide], [], { files: { "plate.model": "old" } }), threeMF([wide], [], { files: { "plate.model": "new" } }), [], unknown],
  // Lines of an OBJ that the reader skips can hold more of the model.
  ["an OBJ with another comment", obj(tetra), obj("# saved again\n" + tetra), [], same],
  ["an OBJ with a body in capitals", obj(tetra), obj(tetra + tetra.toUpperCase().replaceAll("0", "9")), [], unknown],
  ["an OBJ that calls another file", obj(tetra), obj(tetra + "call other.obj\n"), [], unknown],
  // Bodies that moved together are measured where they are now.
  ["five bodies that moved together", threeMF(row(3.4)), threeMF(row(3.4).map(by(50))), [], unknown],
  ["five bodies that moved together, one with a slightly larger hole", threeMF(row(3.4)), threeMF(row(3.6).map(by(50))), [], unknown],
  ["five bodies that moved together, one with a larger hole", threeMF(row(3.4)), threeMF(row(4.4).map(by(50))), reshaped, again],
])
  test("what to print again: " + title, async () => {
    const { report } = await compare(old, next, noCad);
    assert.deepEqual(report.changes.map((c) => c.category), categories);
    assert.equal(printGroup(next.name, report), group);
  });

test("the job summary does not say more than the list", () => {
  const folder = mkdtempSync(join(tmpdir(), "prints-"));
  const say = (old, next) => {
    const files = [old, next].map(({ name, bytes }, i) => (mkdirSync(join(folder, String(i)), { recursive: true }), writeFileSync(join(folder, String(i), name), bytes), join(folder, String(i), name)));
    return spawnSync("node", ["--no-warnings", "scripts/review.mjs", ...files], { encoding: "utf8" }).stdout;
  };
  try {
    assert.match(say(stl(wide), stl(backwards(wide))), /\nNo changes detected above 0\.15 mm in compared data\./);
    const text = say(stl(cube([5, 0])[0], inward(small)), stl(cube([5, 0])[0], small));
    assert.match(text, /\nNo changes detected above 0\.15 mm in compared data, but the file is not identical\./);
    assert.doesNotMatch(text, /No changes detected above 0\.15 mm in compared data\./);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("two triangles with the same hash are not the same triangle", () => {
  const one = (...positions) => ({ parts: [{ positions: Float32Array.from(positions), index: Uint32Array.of(0, 1, 2) }] });
  const [a, b] = [one(0, 0, 0, 90, 1, 46, 92, 93, 19), one(0, 0, 0, 39, 6, 56, 85, 34, 94)];
  assert.deepEqual([sameTriangles(a, a), sameTriangles(a, b), sameTriangles(a, one(-0, 0, 0, 90, 1, 46, 92, 93, 19))], [true, false, true]);
});

test("a triangle that is there twice counts twice", () => {
  const all = [[0, 0, 0, 9, 0, 0, 0, 9, 0], [0, 0, 5, 9, 0, 5, 0, 9, 5], [0, 0, 7, 9, 0, 7, 0, 9, 7]];
  const mesh = (...list) => ({ parts: [{ positions: Float32Array.from(list.flatMap((n) => all[n])), index: Uint32Array.from(list.flatMap((_, i) => [3 * i, 3 * i + 1, 3 * i + 2])) }] });
  assert.equal(sameTriangles(mesh(0, 0, 1), mesh(0, 1, 0)), true);
  assert.equal(sameTriangles(mesh(0, 0, 1), mesh(0, 1, 1)), false);
  assert.equal(sameTriangles(mesh(0, 1, 1), mesh(0, 0, 1)), false);
  assert.equal(sameTriangles(mesh(0, 0, 1), mesh(0, 1)), false);
  assert.equal(sameTriangles(mesh(0, 1, 2), mesh(0, 0, 1)), false);
});

test("nothing is proven when the rest of a file is not known", () => {
  const file = (besides) => ({ besides, parts: [{ positions: Float32Array.of(0, 0, 0, 9, 0, 0, 0, 9, 0), index: Uint32Array.of(0, 1, 2) }] });
  assert.deepEqual([[undefined, undefined], ["a", "a"], [undefined, "a"], ["a", "b"], [null, null], [null, undefined]].map(([a, b]) => sameTriangles(file(a), file(b))),
    [true, true, false, false, false, false]);
});
