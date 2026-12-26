import test from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import occt from "occt-import-js";
import { ExtrudeGeometry, Path, Shape, Vector2 } from "three";
import { approximateDiff, DEFAULT_TOL } from "../src/approx/diff.ts";
import { compare } from "../src/formats/compare.ts";
import { recolored } from "../src/formats/colors.ts";
import { timeLimit } from "../src/formats/limits.ts";
import { patience } from "../src/formats/limits.ts";
import { freshWhenFull, model } from "../src/formats/model.ts";
import { joinFaces } from "../src/formats/shells.ts";
import { drawing } from "../src/formats/drawing.ts";
import { outlineChange } from "../src/formats/corners.ts";
import { describe, fieldsLike } from "../src/formats/entities.ts";
import { outline as readOutline } from "../src/formats/outline.ts";
import { ownTriangles } from "../src/formats/spread.ts";
import { fmt, propertyDisplay } from "../src/lib/format.ts";
import { defaults } from "../src/formats/settings.ts";
import { Unsupported } from "../src/formats/unsupported.ts";
import { markdown } from "../src/lib/markdown.ts";
import { besideRows, noChanges, partsOf, withoutChanges } from "../src/lib/remarks.ts";
import { outlined } from "../src/formats/cuts.ts";
import { surfaces } from "../src/formats/surface.ts";
import { delta, facts, modelShift, partName, SAME_AFTER_TURN } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

const file = (name, text) => ({
  name,
  bytes: typeof text === "string" ? strToU8(text) : (text ?? new Uint8Array(readFileSync(name))),
});
const noCad = () => {
  throw new Error("Unexpected CAD reader");
};
const triangle = (width = 1) => file("plate.obj", "v 0 0 0\nv " + width + " 0 0\nv 0 " + width + " 0\nf 1 2 3\n");
const stl = file(
  "plate.STL",
  "solid s\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid s\n",
);

test("detects a 2 mm moved hole and locates the altered faces", async () => {
  const path = "../fixtures/controlled/c16_hole_shift/";
  let cad;
  const { report, scene } = await compare(file(path + "base.step"), file(path + "head.step"), () => (cad ??= occt()));
  const change = report.changes.find((c) => c.category === "geometry_modified" && c.name.includes("carriage_plate"));
  assert.ok(change?.evidence?.max_sample_mm > 1.8);
  for (const side of ["base", "head"]) {
    const mesh = scene.meshes[scene[side][change.occ[side][0]].g];
    assert.ok(mesh.changedFaces.some(Boolean));
    assert.ok(mesh.changedFaces.includes(0));
  }
});

test("cross-format comparison normalizes units and excludes exporter names", async () => {
  const { report } = await compare(stl, triangle(25.4), noCad, { ...defaults, base: "in" });
  assert.deepEqual(report.counts, {});
  assert.equal((await compare(stl, triangle(25.4), noCad)).report.counts.geometry_modified, 1);
});
test("an only part without a name in its file is shown with the name of the new file", async () => {
  const square = (name, size, objects = [""]) => file(name, objects.map((o, i) => `${o && `o ${o}\n`}v ${i * 90} 0 0\nv ${i * 90 + size} 0 0\nv ${i * 90} ${size} 0\nf ${3 * i + 1} ${3 * i + 2} ${3 * i + 3}\n`).join(""));
  const ascii = (name, size) => file(name, `solid s\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex ${size} 0 0\nvertex 0 ${size} 0\nendloop\nendfacet\nendsolid s\n`);
  const binary = (name, size) => {
    const bytes = new Uint8Array(134), view = new DataView(bytes.buffer);
    view.setUint32(80, 1, true);
    view.setFloat32(84 + 12 + 12, size, true);
    view.setFloat32(84 + 12 + 24 + 4, size, true);
    return file(name, bytes);
  };
  const threeMF = (name, size, label = "", beside = {}) => file(name, zipSync({ ...beside, "3D/3dmodel.model": strToU8(
    `<model unit="millimeter"><resources><object id="1"${label}><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="${size}" y="0" z="0"/><vertex x="0" y="${size}" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`) }));
  const show = async (base, head) => {
    const { report, scene } = await compare(base, head, noCad);
    assert.ok(report.changes.length);
    const rows = changeRows(report, scene, head.name);
    // The report and the export keep the name that the comparison used.
    assert.ok(!markdown({ report, scene, title: "", notes: [] }, rows, {}, "", "").includes(head.name));
    return [...new Set(rows.map(partName))];
  };
  assert.deepEqual(await show(ascii("a.stl", 10), ascii("my_mount-v2.stl", 20)), ["my_mount-v2.stl"]);
  assert.deepEqual(await show(binary("a.stl", 10), binary("b.STL", 20)), ["b.STL"]);
  assert.deepEqual(await show(square("a.obj", 10), square("b.obj", 20)), ["b.obj"]);
  assert.deepEqual(await show(ascii("a.stl", 10), square("b.obj", 20, ["plate"])), ["b.obj"]); // read as "Model"
  assert.deepEqual(await show(threeMF("a.3mf", 10), threeMF("b.3mf", 20)), ["b.3mf"]);
  assert.deepEqual(await show(threeMF("a.3mf", 10, ' name="clip"'), threeMF("b.3mf", 20, ' name="clip"')), ["Clip"]);
  const slicer = { "Metadata/model_settings.config": strToU8('<config><object id="1"><metadata key="name" value="hook"/></object></config>') };
  assert.deepEqual(await show(threeMF("a.3mf", 10, "", slicer), threeMF("b.3mf", 20, "", slicer)), ["Hook"]);
  assert.deepEqual(await show(square("a.obj", 10, ["Mesh"]), square("b.obj", 20, ["Mesh"])), ["Mesh"]);
  assert.deepEqual(await show(square("a.obj", 10, ["my_plate"]), square("b.obj", 20, ["my_plate"])), ["My plate"]);
  assert.deepEqual(await show(square("a.obj", 10, ["Mesh"]), square("b.obj", 20, ["Mesh", "Pin"])), ["Mesh", "Pin"]);
});

test("3MF compares only the build items enabled for printing", async () => {
  const resources = '<resources><object id="1" name="clip"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="2" y="0" z="0"/><vertex x="0" y="2" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources>';
  const plate = (...flags) => file("plate.3mf", zipSync({ "3D/3dmodel.model": strToU8(
    "<model>" + resources + "<build>" + flags.map((flag, i) =>
      `<item objectid="1" transform="1 0 0 0 1 0 0 0 1 ${i * 10} 0 0"${flag === "" ? "" : ` printable="${flag}"`}/>`).join("") + "</build></model>"),
  }));
  for (const [before, after] of [[["", "1"], ["true", "0"]], [["true"], ["false"]], [["0"], ["1"]], [["false"], ["0"]]]) {
    const { report, scene } = await compare(plate(...before), plate(...after), noCad);
    const off = (flags) => flags.filter((f) => f === "0" || f === "false").length;
    assert.equal(scene.base.length, before.length - off(before));
    assert.equal(scene.head.length, after.length - off(after));
    assert.ok(report.remarks.some((r) => r.text ===
      `Build items disabled for printing: ${off(before)} before, ${off(after)} after.` && r.differs === (off(before) !== off(after))));
  }
  const normal = await compare(plate(""), plate(""), noCad);
  assert.ok(!normal.report.remarks?.some((r) => r.text.includes("disabled for printing")));
});

test("3MF expands nested build transforms and units", async () => {
  const xml =
    '<model unit="inch"><resources><object id="1" name="bracket"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object><object id="2" name="frame"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 1 0 0"/></components></object></resources><build><item objectid="2"/><item objectid="2"/></build></model>';
  const make = (text) => file("assembly.3mf", zipSync({ "3D/3dmodel.model": strToU8(text) }));
  const { parts } = await model(make(xml), "mm", noCad);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[0].path, ["frame", "bracket"]);
  assert.ok(Math.abs(parts[0].positions[0] - 25.4) < 1e-5);
  await assert.rejects(model(make(xml.replace('objectid="1"', 'objectid="2"')), "mm", noCad), /nested/);
  const damaged = { message: "This 3MF file is damaged, and parts may be missing from it. Download or export it again." };
  await assert.rejects(model(file("assembly.3mf", "not a zip"), "mm", noCad), damaged);
  await assert.rejects(model(file("assembly.3mf", make(xml).bytes.slice(0, 200)), "mm", noCad), damaged);
  await assert.rejects(model(make(xml.slice(0, 300)), "mm", noCad), damaged);
  const two = zipSync({ "3D/a.model": strToU8(xml), "3D/b.model": strToU8(xml) });
  await assert.rejects(model(file("assembly.3mf", two), "mm", noCad), /one self-contained/);
});

test("3MF projects of Bambu Studio keep each part in a model of its own", async () => {
  const space = 'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"';
  const wrap = (inside, attributes = space) => `<model unit="millimeter" ${attributes}>${inside}</model>`;
  const mesh = (id, width) => `<object id="${id}"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="${width}" y="0" z="0"/><vertex x="0" y="${width}" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>`;
  const use = (path, id, x) => `<component p:path="${path}" objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${x} 0 0"/>`;
  const root = wrap(`<resources><object id="3"><components>${use("/3D/Objects/Two parts.model", 1, 0)}${use("/3D/Objects/Two parts.model", 2, 5)}</components></object>
    <object id="5"><components>${use("/3d/objects/LID.model", 1, 0)}</components></object></resources>
    <build><item objectid="3" transform="1 0 0 0 1 0 0 0 1 100 0 0"/><item objectid="5" transform="1 0 0 0 1 0 0 0 1 400 0 0"/></build>`);
  const project = {
    // The one to print is neither the first one nor called 3dmodel.model.
    "3D/Objects/Two parts.model": wrap(`<resources>${mesh(1, 10)}${mesh(2, 2)}</resources><build/>`),
    "3D/Objects/Lid.model": wrap(`<resources>${mesh(4, 20)}<object id="1"><components><component objectid="4"/></components></object></resources><build/>`),
    "3D/plate.model": root,
    "_rels/.rels": '<Relationships><Relationship Target="/Metadata/plate_1.png" Type="x/thumbnail"/><Relationship Target="/3D/plate.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
    "Metadata/model_settings.config": `<config><object id="3"><metadata key="name" value="Box &amp; logo"/><part id="1" subtype="normal_part"><metadata key="name" value="Box"/><metadata key="source_file" value="/home/me/secret.step"/></part>
      <part id="2" subtype="negative_part"><metadata key="name" value="Logo"/></part></object><object id="5"><metadata key="name" value="Lid"/></object><plate><metadata key="name" value="Plate 1"/></plate></config>`,
  };
  const pack = (changes = {}, level = 6) => file("project.3mf", zipSync(Object.fromEntries(
    Object.entries({ ...project, ...changes }).filter(([, text]) => text !== null).map(([name, text]) => [name, strToU8(text)])), { level }));
  const open = async (changes) => (await model(pack(changes), "mm", noCad)).parts;
  const tree = (parts) => parts.map(({ path }) => path.join(" / "));
  const parts = await open();
  assert.deepEqual(tree(parts), ["Box & logo / Box", "Lid / Object 1 / Object 4"]);
  assert.deepEqual(parts.map(({ positions }) => positions[0]), [100, 400]);
  assert.deepEqual(parts.map(({ positions }) => positions[3] - positions[0]), [10, 20]);

  // An edit in one of the models is found, at its part.
  const edit = { "3D/Objects/Lid.model": project["3D/Objects/Lid.model"].replaceAll('"20"', '"24"') };
  const { report } = await compare(pack(), pack(edit), noCad);
  assert.deepEqual(report.changes.map(({ category, name }) => [category, name]), [["geometry_modified", "Object 4"]]);

  // What the slicer cuts away is no body. It is counted, and an edit of it is said.
  const says = async (changes) => {
    const { report, scene } = await compare(pack(), pack(changes), noCad);
    // The settings hold a path on the computer of the author.
    assert.doesNotMatch(JSON.stringify([report, scene]), /secret/);
    return [report.changes.map(({ category }) => category), report.remarks.map(({ text, differs }) => [text, differs])];
  };
  const inTwo = (from, to) => ({ "3D/Objects/Two parts.model": project["3D/Objects/Two parts.model"].replaceAll(from, to) });
  const inRoot = (from, to) => ({ "3D/plate.model": root.replaceAll(from, to) });
  const same = ["Left out: 1 negative part. The same in both files.", false], other = ["Left out: 1 negative part. 1 negative part differs.", true];
  assert.deepEqual(await says(), [[], [same]]);
  assert.deepEqual(await says(inTwo('x="2"', 'x="3"')), [[], [other]]);
  assert.deepEqual(await says(inRoot(" 5 0 0", " 6 0 0")), [[], [other]]);
  // The object moved on the plate, and what is in it came along.
  assert.deepEqual(await says(inRoot(" 100 0 0", " 130.1 0 0")), [["position_modified"], [same]]);

  // It belongs to one object. In another one at the same place it cuts something else, also when both have one name.
  const cutter = use("/3D/Objects/Two parts.model", 2, 5);
  const moved = root.replace(cutter, "").replace(/(LID\.model" [^>]*>)/, "$1" + cutter);
  const settings = project["Metadata/model_settings.config"], logo = settings.match(/<part id="2".*?<\/part>/s)[0];
  for (const lid of ["Lid", "Box &amp; logo"]) {
    const [before, after] = [settings, settings.replace(logo, "").replace('value="Lid"/>', 'value="Lid"/>' + logo)].map((text) => text.replace('"Lid"', `"${lid}"`));
    const { report } = await compare(pack({ "Metadata/model_settings.config": before }), pack({ "3D/plate.model": moved, "Metadata/model_settings.config": after }), noCad);
    assert.deepEqual([report.changes.length, report.remarks.map((r) => [r.text, r.differs])], [0, [other]], lid);
  }

  // Every kind has its name, and several of one kind are all counted and compared.
  for (const [subtype, noun] of [["modifier_part", "modifier"], ["support_blocker", "support blocker"], ["support_enforcer", "support enforcer"]]) {
    const all = (text) => text.replace("negative_part", subtype).replace('"normal_part"', `"${subtype}"`);
    const { report } = await compare(pack({ "Metadata/model_settings.config": all(settings) }),
      pack({ "Metadata/model_settings.config": all(settings), ...inTwo('"10"', '"11"') }), noCad);
    assert.deepEqual(report.remarks.map((r) => r.text), [`Left out: 2 ${noun}s. 1 ${noun} differs.`]);
  }

  // Only the name of the object or the part is its name, wherever it stands.
  const late = settings.replace(/(<object id="3">)(<metadata[^>]*>)(.*?)(<\/object>)/s, "$1$3$2$4").replace("<config>", '<config><metadata key="name" value="Project"/>');
  assert.deepEqual(tree(await open({ "Metadata/model_settings.config": late })), tree(parts));
  assert.deepEqual(tree(await open({ "Metadata/model_settings.config": settings.replace('<part id="1"', '</object><metadata key="name" value="Stray"/><object id="3"><part id="1"') })), tree(parts));

  // Without the settings nobody knows the names, and that the logo is no body.
  assert.deepEqual(tree(await open({ "Metadata/model_settings.config": null })),
    ["Object 3 / Object 1", "Object 3 / Object 2", "Object 5 / Object 1 / Object 4"]);

  const refused = async (changes, reason, sound) => {
    await assert.rejects(open(changes), (e) => reason.test(e.message) && e instanceof Unsupported === sound, reason);
  };
  // Nothing outside the file is ever looked for.
  for (const path of ["https://example.com/a.model", "../a.model", "/3D/a.model", "3D/Objects/Lid.model", ""])
    await refused(inRoot("/3d/objects/LID.model", path), /uses a model that is not in the file\. Export the parts as STL/, false);
  await refused({ "3D/Objects/Lid.model": wrap(`<resources><object id="1"><components>${use("/3D/plate.model", 5, 0)}</components></object></resources><build/>`) }, /nested 3MF assembly\. Export/, false);
  await refused(inRoot('objectid="2"', 'objectid="9"'), /Invalid or deeply nested/, false);
  await refused({ "3D/Objects/Lid.model": project["3D/Objects/Lid.model"].replace("millimeter", "inch") }, /mixes units/, true);
  await refused({ "3D/Objects/Lid.model": project["3D/Objects/Lid.model"].replace("</model>", "") }, /^This 3MF file is damaged, and parts may be missing from it\. Download or export it again\.$/, false);
  await refused({ "3D/Objects/lid.model": project["3D/Objects/Lid.model"] }, /^This 3MF file is damaged, and parts may be missing from it\. Download or export it again\.$/, false);
  // The shapes open without the settings, and that is said.
  const cut = { "Metadata/model_settings.config": project["Metadata/model_settings.config"].slice(0, -20) };
  assert.deepEqual(tree(await open(cut)), tree(await open({ "Metadata/model_settings.config": null })));
  for (const [a, b] of [[pack(), pack(cut)], [pack(cut), pack(cut)]])
    assert.deepEqual((await compare(a, b, noCad)).report.remarks.filter((r) => /damaged/.test(r.text)).map((r) => [r.text, r.differs]),
      [["The slicer settings in the 3MF are damaged. Names are missing, and negative parts and modifiers count as bodies.", false]]);
  await refused({ "_rels/.rels": null }, /self-contained/, true);
  // The same letter can stand for another extension, and a second one can be needed.
  await refused(inRoot("production/2015/06", "slice/2015/07"), /^External 3MF components/, true);
  await refused({ "3D/Objects/Lid.model": project["3D/Objects/Lid.model"].replace("production/2015/06", "slice/2015/07") }, /needs an extension/, true);
  await refused({ "3D/Objects/Lid.model": project["3D/Objects/Lid.model"].replace('requiredextensions="p"', 'requiredextensions="p b"') }, /needs an extension/, true);

  // The limits hold for all models together.
  const heavy = Buffer.from(pack({}, 0).bytes), last = heavy.lastIndexOf("3D/plate.model"); // its place in the directory
  heavy.writeUInt32LE(200 * 1024 * 1024, last - 46 + 24); // allowed for one model, and the others are small
  await assert.rejects(model(file("project.3mf", new Uint8Array(heavy)), "mm", noCad), /unpacks to 201 MB/);
  // What is too large is not even unpacked: these bytes would be damage.
  const noise = Array.from({ length: 400000 }, (_, i) => String.fromCharCode(33 + ((i * i * 7919 + i * 31) >> 5) % 90)).join("");
  const bomb = Buffer.from(pack({ "3D/plate.model": root + noise }).bytes), entry = bomb.lastIndexOf("3D/plate.model") - 46;
  const start = bomb.readUInt32LE(entry + 42);
  bomb.fill(255, start + 30 + bomb.readUInt16LE(start + 26), start + 60 + bomb.readUInt16LE(start + 26));
  await assert.rejects(model(file("project.3mf", new Uint8Array(bomb)), "mm", noCad), /^Error: This 3MF file is damaged, and parts may be missing from it\. Download or export it again\.$/);
  bomb.writeUInt32LE(200 * 1024 * 1024, entry + 24);
  await assert.rejects(model(file("project.3mf", new Uint8Array(bomb)), "mm", noCad), /unpacks to 201 MB/);
  const many = '<item objectid="5"/>'.repeat(2501); // two visits each
  await refused(inRoot("</build>", many + "</build>"), /Invalid or deeply nested/, false);
});

test("files in two units and unrelated parts get a hint, and an edit gets none", async () => {
  // A bracket as OBJ: two boxes of the given sizes in one mesh.
  const box = ([x, y, z], [w, d, h], k, first) => [
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `v ${[x + w * (i & 1), y + d * ((i >> 1) & 1), z + h * (i >> 2)].map((n) => (n * k).toFixed(6)).join(" ")}`),
    ...["1 3 4 2", "5 6 8 7", "1 2 6 5", "3 7 8 4", "1 5 7 3", "2 4 8 6"].map((f) => "f " + f.split(" ").map((n) => Number(n) + first).join(" ")),
  ];
  const obj = (name, boxes, k = 1) => file(name, "o part\n" + boxes.flatMap(([at, size], i) => box(at, size, k, 8 * i)).join("\n") + "\n");
  const bracket = [[[0, 0, 0], [120, 80, 10]], [[0, 0, 10], [120, 10, 40]]];
  const edited = [[[0, 0, 0], [120, 86, 10]], bracket[1]];
  const old = obj("old.obj", bracket);
  const hints = async (a, b, settings) => ((await compare(a, b, noCad, settings)).report.remarks ?? []).filter((r) => r.kind === "check_files").map((r) => r.text);
  const units = (which, times) => [`The ${which} file is ${times} times as large as the other one. Check the units.`];
  assert.deepEqual(await hints(old, obj("new.obj", edited, 0.1)), units("old", 10));
  assert.deepEqual(await hints(old, obj("new.obj", edited, 1 / 25.4)), units("old", 25.4));
  assert.deepEqual(await hints(obj("old.obj", bracket, 0.001), obj("new.obj", edited)), units("new", 1000));
  assert.deepEqual(await hints(old, obj("new.obj", edited, 0.1), { ...defaults, head: "cm" }), []);
  // The unit to compare with instead: that of the smaller file, or else of the larger one.
  const fits = async (...input) => (await compare(input[0], input[1], noCad, input[2])).fits;
  assert.deepEqual(await fits(old, obj("new.obj", edited, 0.001)), { side: "head", unit: "m" });
  assert.deepEqual(await fits(obj("old.obj", bracket, 1 / 25.4), old), { side: "base", unit: "in" });
  assert.deepEqual(await fits(old, obj("new.obj", edited, 0.1), { ...defaults, base: "cm", head: "cm" }), { side: "base", unit: "mm" });
  assert.equal(await fits(old, obj("new.obj", edited)), undefined);
  // Two sides grew by such a step and one stayed: an edit. When all three did, one can still be as long as another was.
  const plate = (...size) => obj("plate.obj", [[[0, 0, 0], size]]);
  for (const [before, after] of [[[10, 10, 3], [100, 100, 3]], [[10, 10, 50], [25.4, 25.4, 50]], [[10, 10, 100], [1000, 1000, 100]]]) {
    assert.deepEqual(await hints(plate(...before), plate(...after)), [], after.join());
    assert.deepEqual(await hints(plate(...after), plate(...before)), [], before.join());
  }
  assert.deepEqual(await hints(plate(3, 30, 300), plate(30, 300, 3000)), units("new", 10));
  // The hint is no difference, and it hides no change.
  const { report } = await compare(old, obj("new.obj", edited, 0.1), noCad);
  assert.equal(report.counts.geometry_modified, 1);
  assert.equal(report.remarks[0].differs, false);

  const unrelated = ["These two parts have little in common. Check that they are two versions of the same part."];
  // Sloped sides on a flat base, which lies on the flat base of the bracket.
  const knob = (name, [w, d, h] = [30, 22, 17]) => file(name, "o part\n" + [[w, d, 0], [w * 0.4, d * 0.4, h]].flatMap(([x, y, z]) =>
    [[-x, -y], [x, -y], [-x, y], [x, y]].map((at) => `v ${at.join(" ")} ${z}\n`)).join("") + "f 1 3 4 2\nf 5 6 8 7\nf 1 2 6 5\nf 3 7 8 4\nf 1 5 7 3\nf 2 4 8 6\n");
  assert.deepEqual(await hints(old, knob("new.obj")), unrelated);
  assert.deepEqual(await hints(knob("old.obj"), obj("new.obj", bracket)), unrelated);
  const none = [
    ["an edit", edited],
    ["the same part elsewhere", bracket.map(([[x, y, z], size]) => [[x + 300, y - 40, z], size])],
    ["longer in every direction and elsewhere, with one corner as before", [[[300, 0, 0], [131, 91, 10]], [[300, 0, 10], [131, 10, 57]]]],
  ];
  for (const [what, boxes] of none) assert.deepEqual(await hints(old, obj("new.obj", boxes)), [], what);
  assert.deepEqual(await hints(knob("old.obj"), knob("new.obj", [30, 50, 60])), [], "one side as before");
});

test("3MF projects of PrusaSlicer keep names and purposes for ranges of one mesh", async () => {
  // Every body is one triangle: its width, and where it starts.
  const mesh = (id, bodies) => `<object id="${id}"><mesh><vertices>${bodies.map(({ w, x = 0 }) =>
    `<vertex x="${x}" y="0" z="0"/><vertex x="${x + w}" y="0" z="0"/><vertex x="${x}" y="${w}" z="0"/>`).join("")}</vertices>
    <triangles>${bodies.map((_, i) => `<triangle v1="${3 * i}" v2="${3 * i + 1}" v3="${3 * i + 2}"/>`).join("")}</triangles></mesh></object>`;
  const note = (type, key, value) => `<metadata type="${type}" key="${key}" value="${value}"/>`;
  const project = (objects, change = (text) => text) => file("project.3mf", zipSync({
    "3D/3dmodel.model": strToU8(`<model unit="millimeter"><resources>${objects.map(({ bodies }, i) => mesh(i + 1, bodies)).join("")}</resources>
      <build>${objects.map(({ at = 0 }, i) => `<item objectid="${i + 1}" transform="1 0 0 0 1 0 0 0 1 ${at} 0 0"/>`).join("")}</build></model>`),
    "Metadata/Slic3r_PE_model.config": strToU8(change(`<config>${objects.map(({ name, bodies }, i) => `<object id="${i + 1}">${note("object", "name", name)}
      ${bodies.map((b, k) => `<volume firstid="${k}" lastid="${k}">${note("volume", "name", b.name ?? name)}${note("volume", "volume_type", b.type ?? "ModelPart")}
      ${note("volume", "source_file", "/home/me/secret.stl")}</volume>`).join("")}</object>`).join("")}</config>`)),
  }));
  const joint = { name: "joint.stl", at: 100, bodies: [{ w: 30 }] }, clip = { name: "clip.stl", at: 200, bodies: [{ w: 10 }] };
  const tree = async (input) => (await model(input, "mm", noCad)).parts.map((p) => p.path.join(" / "));
  const says = async (a, b) => {
    const { report, scene } = await compare(a, b, noCad);
    assert.doesNotMatch(JSON.stringify([report, scene]), /secret/);
    return [report.changes.map((c) => c.category + " " + c.name), report.remarks?.filter((r) => !/^Colors/.test(r.text)).map((r) => [r.text, r.differs])];
  };
  assert.deepEqual(await tree(project([joint, clip])), ["joint.stl / joint.stl", "clip.stl / clip.stl"]);
  // In another order, both on another place and both edited. The names tell which is which.
  assert.deepEqual((await says(project([joint, clip]), project([{ ...clip, at: 0, bodies: [{ w: 11 }] }, { ...joint, at: 300, bodies: [{ w: 33 }] }])))[0].filter((c) => /added|removed/.test(c)), []);

  // One mesh holds a body and what is no body.
  const leg = (cut = {}, body = {}, at = 0) => project([{ name: "leg", at, bodies: [{ w: 40, name: "shin", ...body }, { w: 5, x: 10, name: "cut", type: "NegativeVolume", ...cut }] }]);
  const same = ["Left out: 1 negative part. The same in both files.", false], other = ["Left out: 1 negative part. 1 negative part differs.", true];
  const { parts } = await model(leg(), "mm", noCad);
  assert.deepEqual(parts.map((p) => [p.path, p.positions.length, p.index.length]), [[["leg", "shin"], 9, 3]]);
  assert.deepEqual(await says(leg(), leg()), [[], [same]]);
  assert.deepEqual(await says(leg(), leg({ x: 10.000004 })), [[], [same]]);
  assert.deepEqual(await says(leg(), leg({ x: 10.3 })), [[], [other]]);
  assert.deepEqual(await says(leg(), leg({}, {}, 50)), [["position_modified shin"], [same]]);
  assert.deepEqual(await says(leg(), leg({}, { w: 41 })), [["geometry_modified shin"], [same]]);
  for (const [type, noun] of [["ParameterModifier", "modifier"], ["SupportBlocker", "support blocker"], ["SupportEnforcer", "support enforcer"]])
    assert.deepEqual((await says(leg({ type }), leg({ type })))[1], [[`Left out: 1 ${noun}. The same in both files.`, false]]);

  // When the ranges are not those of the mesh, all of it is one body with the name of its object.
  for (const change of [['lastid="1"', 'lastid="2"'], ['firstid="1"', 'firstid="0"'], [/lastid="0"(.*)firstid="1"/s, 'lastid="1"$1firstid="2"'], ['lastid="1"', ""]])
    assert.deepEqual(await tree(project([{ name: "leg", bodies: [{ w: 40 }, { w: 5, x: 10 }] }], (text) => text.replace(...change))), ["leg"], change.join());
  assert.deepEqual(await tree(project([joint], (text) => text.slice(0, -20))), ["Object 1"]);
  assert.match((await model(project([joint], (text) => text.slice(0, -20)), "mm", noCad)).warning, /settings in the 3MF are damaged/);
  assert.equal((await model(project([joint]), "mm", noCad)).warning, undefined);

  // A place on the edge of any rounding, and the digits that change with each save.
  for (const at of [3.002, 3.005, 3, 2.997]) assert.deepEqual(await says(leg({ x: at }), leg({ x: at + 4e-7 })), [[], [same]], String(at));
  // Before there were kinds, a modifier had a mark of its own.
  const old = (text) => text.replace(note("volume", "volume_type", "NegativeVolume"), note("volume", "modifier", "1")).replaceAll(note("volume", "volume_type", "ModelPart"), "");
  const marked = project([{ name: "leg", bodies: [{ w: 40 }, { w: 5, type: "NegativeVolume" }] }], old);
  assert.deepEqual((await says(marked, marked))[1], [["Left out: 1 modifier. The same in both files.", false]]);

  // The second copy of an object is an object of its own that points to the first. It has no name in the settings.
  const copies = (places, { first = 1, turned = false } = {}) => {
    const objects = first > 1 ? [clip, ...copied] : copied, parts = project(objects);
    const files = unzipSync(parts.bytes), text = strFromU8(files["3D/3dmodel.model"]);
    const pointers = places.slice(1).map((_, i) => `<object id="${10 + i}"><components><component objectid="${first}"/></components></object>`).join("");
    const items = places.map((x, i) => `<item objectid="${i ? 9 + i : first}" transform="1 0 0 0 1 0 0 0 1 ${x} 0 0"/>`);
    files["3D/3dmodel.model"] = strToU8(text.replace("</resources>", pointers + "</resources>")
      .replace(new RegExp(`<item objectid="${first}"[^>]*>`), (turned ? items.reverse() : items).join("")));
    return file("project.3mf", zipSync(files));
  };
  const copied = [{ name: "leg", bodies: [{ w: 40, name: "shin" }, { w: 5, x: 10, name: "box", type: "ParameterModifier" }] }];
  const three = ["Left out: 3 modifiers. The same in both files.", false];
  assert.deepEqual(await tree(copies([0, 50, 100])), ["leg / shin", "leg / shin", "leg / shin"]);
  assert.deepEqual((await model(copies([0, 50, 100]), "mm", noCad)).parts.map((p) => p.positions[0]), [0, 50, 100]);
  assert.deepEqual(await says(copies([0, 50, 100]), copies([0, 50, 100], { turned: true })), [[], [three]]);
  // Two objects with two copies each, listed in another order.
  const pairs = (order) => {
    const files = unzipSync(project([...copied, { ...copied[0], name: "arm" }]).bytes);
    files["3D/3dmodel.model"] = strToU8(strFromU8(files["3D/3dmodel.model"]).replace(/<build>.*<\/build>/s,
      `<build>${order.map((id) => `<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${50 * id} 0 0"/>`).join("")}</build>`)
      .replace("</resources>", [1, 2].map((id) => `<object id="${id + 2}"><components><component objectid="${id}"/></components></object>`).join("") + "</resources>"));
    return file("project.3mf", zipSync(files));
  };
  assert.deepEqual(await says(pairs([1, 3, 2, 4]), pairs([2, 4, 1, 3])), [[], [["Left out: 4 modifiers. The same in both files.", false]]]);
  const [changes, remarks] = await says(copies([0, 50, 100]), copies([0, 50, 100], { first: 2 }));
  assert.deepEqual([changes.filter((c) => !/clip/.test(c)), remarks], [[], [three]]);
});

test("URDF detects mass, collision and limit changes and normalizes numeric spelling", async () => {
  const a = file("public/examples/arm-v1.urdf"),
    b = file("public/examples/arm-v2.urdf");
  const { report } = await compare(a, b, noCad);
  assert.equal(report.counts.property_changed, 6);
  assert.ok(report.changes.some((c) => c.field === "limit upper (rad)" && c.after === "1.2"));
  assert.ok(report.changes.some((c) => c.field.includes("mass") && c.after === "0.82"));
  assert.ok(report.changes.some((c) => c.field.startsWith("collision")));
  const xml = new TextDecoder().decode(a.bytes);
  assert.deepEqual((await compare(a, file("arm.xacro", xml.replace("0.6", "0.6000")), noCad)).report.counts, {});
  await assert.rejects(
    compare(a, file("arm.xacro", xml.replace("<link", '<xacro:include filename="other"/><link')), noCad),
    /Expand Xacro/,
  );
  await assert.rejects(
    compare(a, file("arm.urdf", xml.replace('parent link="base"', 'parent link="forearm"')), noCad),
    /circular/,
  );
});

test("DXF compares circle radii in millimeters and rejects unsupported entities", async () => {
  const dxf = (r, type = "CIRCLE") =>
    file(
      "drawing.dxf",
      [
        "0",
        "SECTION",
        "2",
        "ENTITIES",
        "0",
        type,
        "5",
        "A",
        "10",
        "3",
        "20",
        "2",
        "40",
        String(r),
        "0",
        "ENDSEC",
        "0",
        "EOF",
      ].join("\n"),
    );
  const { report } = await compare(dxf(1), dxf(2), noCad, { ...defaults, head: "in" });
  assert.deepEqual(
    report.changes.map((c) => [c.field, c.after]),
    [
      ["center (mm)", "76.2, 50.8"],
      ["radius (mm)", "50.8"],
    ],
  );
  await assert.rejects(compare(dxf(1), dxf(1, "REGION"), noCad), /Unsupported DXF/);
});

// Entities are lists of DXF codes and values. Handles count up from first unless one is given.
const dxf = (entities, first = 0x2f) =>
  file("plate.dxf", ["0", "SECTION", "2", "ENTITIES", ...entities.flatMap(([type, ...codes], i) =>
    ["0", type, ...(codes[0] === 5 ? [] : [5, (first + i).toString(16)]), ...codes]), "0", "ENDSEC", "0", "EOF"].join("\n"));
const circle = (x, y, r = 4, layer = "0") => ["CIRCLE", 8, layer, 10, x, 20, y, 40, r];
const line = (x, y, u, v) => ["LINE", 8, "0", 10, x, 20, y, 11, u, 21, v];
const arc = (start, end) => ["ARC", 8, "0", 10, 50, 20, 30, 40, 6, 50, start, 51, end];
const outline = (closed, ...points) =>
  ["LWPOLYLINE", 8, "0", 90, points.length, 70, closed, ...points.flatMap(([x, y]) => [10, x, 20, y])];
const corners = [[0, 0], [100, 0], [100, 60], [0, 60]];
const plate = [outline(1, ...corners), circle(15, 30), circle(85, 30), line(40, 10, 60, 10), arc(270, 90)];
const drawn = async (...pair) => (await compare(...pair.map((p) => Array.isArray(p) ? dxf(p) : p), noCad)).report.changes
  .map((c) => [c.name, c.field ?? c.category, ...(c.field ? [c.before, c.after] : [])]);

test("a new DXF entity does not change the entities that are numbered after it", async () => {
  assert.deepEqual(await drawn(plate, [circle(50, 50, 2), ...plate]), [["CIRCLE 2f", "added"]]);
  assert.deepEqual(await drawn([circle(50, 50, 2), ...plate], plate), [["CIRCLE 2f", "removed"]]);
  // An edit in the same revision is still one row, named by the new file.
  const edited = [plate[0], circle(50, 50, 2), plate[1], circle(80, 30), ...plate.slice(3)];
  assert.deepEqual(await drawn(plate, edited), [["CIRCLE 32", "center (mm)", "85, 30", "80, 30"], ["CIRCLE 30", "added"]]);
  // Nothing after the new hole is unchanged, so the handles alone would pair the wrong holes.
  const last = [plate[0], circle(50, 50), circle(15, 31), circle(85, 31)];
  assert.deepEqual(await drawn(plate.slice(0, 3), last),
    [["CIRCLE 31", "center (mm)", "15, 30", "15, 31"], ["CIRCLE 32", "center (mm)", "85, 30", "85, 31"], ["CIRCLE 30", "added"]]);
});

test("equal DXF geometry has no changes however it is written", async () => {
  assert.deepEqual(await drawn(plate, dxf(plate, 0x900)), []);
  assert.deepEqual(await drawn(plate, plate.toReversed()), []);
  const turned = [...corners.slice(2), ...corners.slice(0, 2)];
  const same = [outline(1, ...turned), circle(15.0000004, 30), circle(85, 29.9999996), line(60, 10, 40, 10), arc(-90, 90)];
  assert.deepEqual(await drawn(plate, same), []);
  assert.deepEqual(await drawn(plate, [outline(1, ...turned.toReversed()), ...plate.slice(1)]), []);
  assert.deepEqual(await drawn([outline(0, ...corners, corners[0])], [outline(0, ...turned, turned[0])]), []);
  // The other arc of the same circle, an opened outline and a small move are changes.
  assert.deepEqual(await drawn(plate, plate.with(4, arc(90, 270))), [["ARC 33", "arc (°)", "270 – 450", "90 – 270"]]);
  assert.deepEqual(await drawn(plate, plate.with(0, outline(0, ...corners))), [["LWPOLYLINE 2f", "closed", "true", "false"]]);
  assert.deepEqual(await drawn(plate, plate.with(1, circle(15.001, 30))), [["CIRCLE 30", "center (mm)", "15, 30", "15.001, 30"]]);
});

test("stable DXF handles explain an edit", async () => {
  assert.deepEqual(await drawn(plate, [plate[0], circle(70, 50), ...plate.slice(2), circle(16, 30)]),
    [["CIRCLE 30", "center (mm)", "15, 30", "70, 50"], ["CIRCLE 34", "added"]]);
  assert.deepEqual(await drawn(plate, plate.with(1, circle(15, 30, 4, "drill"))), [["CIRCLE 30", "layer", "0", "drill"]]);
  // One corner moved and the outline is written from another corner, the other way round.
  const moved = [[0, 60], [100, 60], [110, 0], [0, 0]];
  assert.deepEqual(await drawn(plate, plate.with(0, outline(1, ...moved))), [["LWPOLYLINE 2f", "point 2 (mm)", "100, 0", "110, 0"]]);
});

// Each corner is x, y and the bulge of the edge that follows.
const bent = (closed, ...list) => ["LWPOLYLINE", 8, "0", 90, list.length, 70, closed,
  ...list.flatMap(([x, y, bulge]) => [10, x, 20, y, ...(bulge ? [42, bulge] : [])])];
const quarter = Math.tan(Math.PI / 8);
// A plate with two rounded corners at the bottom.
const rounded = (left, right) => [[left, 0], [100 - right, 0, quarter], [100, right], [100, 60], [0, 60], [0, left, quarter]];
const shift = (list, n) => [...list.slice(n), ...list.slice(0, n)];
const backward = (list) => list.map((_, i) => [...list.at(-1 - i).slice(0, 2), -(list.at(i === list.length - 1 ? -1 : -2 - i)[2] ?? 0)]);

test("a rounded DXF outline is compared by its corners", async () => {
  const run = (a, b) => drawn([bent(1, ...a)], [bent(1, ...b)]);
  const radius = [["LWPOLYLINE 2f", "point 1 corner radius (mm)", "4", "6"]];
  // However the outline is written, only the new radius is a change.
  for (let n = 0; n < 6; n++)
    for (const way of [(list) => list, backward]) {
      assert.deepEqual(await run(rounded(4, 4), way(shift(rounded(4, 4), n))), []);
      assert.deepEqual(await run(rounded(4, 4), way(shift(rounded(4, 6), n))), radius);
    }
  assert.deepEqual(await drawn([bent(0, ...rounded(4, 4), [4, 0])], [bent(0, ...shift(rounded(4, 4), 2), [100, 4])]), []);
  const sharp = [[4, 0], [100, 0], ...rounded(4, 4).slice(3)];
  assert.deepEqual(await run(sharp, rounded(4, 4)), [["LWPOLYLINE 2f", "point 1 corner radius (mm)", undefined, "4"]]);
});

test("DXF arcs that do not round a corner keep their radius, side and angle", async () => {
  const slot = (bulge) => [bent(1, [10, 10], [30, 10, bulge], [30, 20], [10, 20, bulge])];
  assert.deepEqual(await drawn(slot(1), [bent(1, [30, 20], [10, 20, 1], [10, 10], [30, 10, 1])]), []);
  assert.deepEqual(await drawn([slot(1)[0].with(-1, 0.5)], slot(1)), [
    ["LWPOLYLINE 2f", "arc after point 4", "radius 6.25, 106.260205°", "radius 5, 180°"],
  ]);
  assert.deepEqual(await drawn(slot(1), slot(-1)), [
    ["LWPOLYLINE 2f", "outline", "4 corners", "4 corners: 2 arcs changed, up to 10 mm"],
  ]);
  // A small step in the angle of a long arc is a long way in its middle, however little the corners moved.
  const long = (x, bulge) => [bent(1, [x, 0, bulge], [x + 1414, 0], [x + 1414, 900], [x, 900])];
  assert.deepEqual(await drawn(long(0, 0.4142136), long(0.0005, 0.414)), [
    ["LWPOLYLINE 2f", "outline", "4 corners", "4 corners: moved 0.0005 mm, 1 arc changed, up to 0.151 mm"],
  ]);
  // A straight edge that becomes an arc, and back.
  const arched = [["LWPOLYLINE 2f", "arc after point 2", "straight", "radius 5, 180°"]];
  const box = (bulge) => [bent(1, [10, 10], [30, 10, bulge], [30, 20], [10, 20])];
  assert.deepEqual(await drawn(box(0), box(1)), arched);
  assert.deepEqual(await drawn(box(1), box(0)), arched.map(([name, field, was, now]) => [name, field, now, was]));
  // Two half circles have the same two corners in both directions.
  assert.deepEqual(await drawn([bent(1, [0, 0, 1], [8, 0, 1])], [bent(1, [8, 0, 1], [0, 0, 1])]), []);
});

// Control points are x, y and an optional weight.
const spline = (points, { degree = 3, knots, flags = 8 } = {}) => {
  const n = points.length, inner = n - degree;
  knots ??= [...Array(degree).fill(0), ...Array.from({ length: inner + 1 }, (_, i) => i), ...Array(degree).fill(inner)];
  return ["SPLINE", 8, "0", 210, 0, 220, 0, 230, -1, 70, flags, 71, degree, 72, knots.length, 73, n, 74, 0, 42, 0.0000001,
    ...knots.flatMap((k) => [40, k]), ...points.flatMap(([, , w]) => (w ? [41, w] : [])),
    ...points.flatMap(([x, y]) => [10, x, 20, y, 30, "0.0000000000000232"])];
};
const wave = [[0, 0], [10, 20], [30, 25], [45, -10], [60, 5], [70, 30]];

test("a DXF spline that did not change has no row, and one that did has one", async () => {
  const run = (a, b) => drawn([circle(90, 90), a], [circle(90, 90), b]);
  const row = (before, after) => [["SPLINE 30", "curve", before, after]];
  const long = "104.8 mm long";
  assert.deepEqual(await run(spline(wave), spline(wave)), []);
  // The other way round, with knots in other units and weights of another size.
  const weights = [1, 2, 1, 1, 0.5, 1], heavy = wave.map((p, i) => [...p, weights[i]]);
  const back = heavy.toReversed().map(([x, y, w]) => [x, y, 4 * w]);
  assert.deepEqual(await run(spline(heavy), spline(back, { knots: [5, 5, 5, 5, 7, 9, 11, 11, 11, 11] })), []);
  assert.deepEqual(await drawn([circle(90, 90), spline(wave)], dxf([spline(wave.toReversed()), circle(90, 90)], 0x900)), []);

  const moved = wave.map(([x, y]) => [x + 5, y - 2]);
  assert.deepEqual(await run(spline(wave), spline(moved)), row(long, "same shape, moved by 5, -2 mm"));
  assert.deepEqual(await run(spline(wave), spline(moved.toReversed())), row(long, "same shape, moved by 5, -2 mm"));
  assert.deepEqual(await run(spline(wave), spline(wave.map(([x, y]) => [x + 0.0003, y]))), row(long, "same shape, moved by 0.0003, 0 mm"));
  assert.deepEqual(await run(spline(wave), spline(wave.with(0, [0, -3]))), row(long, "107 mm long, up to about 3 mm from the old curve"));
  for (const other of [spline(wave, { knots: [0, 0, 0, 0, 2, 2.5, 3, 3, 3, 3] }), spline(heavy)])
    assert.match((await run(spline(wave), other))[0][3], /^[\d.]+ mm long, up to about [\d.]+ mm from the old curve$/);
  assert.deepEqual((await run(spline(wave), spline(wave).with(2, "logo"))).map((r) => r.slice(1)), [["layer", "0", "logo"]]);
  // A straight cubic that starts to bend, and the same line with fewer control points.
  const straight = [[0, 0], [100, 0], [200, 0], [300, 0]];
  assert.deepEqual(await run(spline(straight), spline(straight.with(1, [100, 1]))), row("300 mm long", "300 mm long, up to about 0.44 mm from the old curve"));
  assert.deepEqual(await run(spline(straight), spline([[0, 0], [300, 0]], { degree: 1 })),
    row("300 mm long", "same curve from 2 control points of degree 1 instead of 4 control points of degree 3"));
});

test("the furthest point of a DXF spline is found on a long straight piece", async () => {
  // The new curve lacks one side of a triangle. The point of that side furthest from the other two
  // is 346.5 mm along it, between the points that are measured first, and 321.7 mm away.
  const [a, b, c] = [[0, 0], [900, 0], [200, 500]];
  assert.deepEqual(await drawn([circle(90, 90), spline([a, b, c, a], { degree: 1 })], [circle(90, 90), spline([b, c, a], { degree: 1 })]),
    [["SPLINE 30", "curve", "2299 mm long", "1399 mm long, up to about 320 mm from the old curve"]]);
});

test("a DXF spline can have fit points only", async () => {
  const fit = (points, closed = 0) => ["SPLINE", 8, "0", 70, closed, 71, 3, 74, points.length, 12, 1, 22, 0, 32, 0,
    ...points.flatMap(([x, y]) => [11, x, 21, y, 31, 0])];
  assert.deepEqual(await drawn([fit(wave)], [fit(wave)]), []);
  assert.deepEqual((await drawn([fit(wave)], [fit(wave).with(10, 0).with(12, 1)])).map((r) => r[3]), ["same fit points, other end directions"]);
  assert.match((await drawn([fit(wave)], [fit(wave.with(2, [30, 28]))]))[0][3], /, up to about 2.8 mm from the old curve$/);
  assert.match((await drawn([fit(wave)], [fit(wave, 1)]))[0][3], /from the old curve$/);
  for (const flag of ["1x", ""]) await assert.rejects(drawn([fit(wave)], [fit(wave, flag)]), /invalid numeric value/);
  // The report says that these are not exact, also when only one file has them.
  const notes = async (...pair) => (await compare(...pair.map((e) => dxf([e])), noCad)).report.notes.filter((n) => /approximately/.test(n)).length;
  assert.deepEqual([await notes(fit(wave), spline(wave)), await notes(spline(wave), fit(wave)), await notes(spline(wave), spline(wave))], [1, 1, 0]);
});

test("DXF limits and refusals name their reason", async () => {
  const many = (n) => dxf(Array.from({ length: n }, (_, i) => circle(10 * (i % 100), 10 * Math.floor(i / 100), 3)));
  assert.deepEqual(await drawn(many(5000), many(5000)), []);
  await assert.rejects(drawn(many(5001), many(1)), /at most 5,000 entities/);
  await assert.rejects(drawn([["REGION"]], plate), /Unsupported DXF entity REGION/);
  await assert.rejects(drawn([[...circle(1, 1), 30, 5]], plate), /The file has a CIRCLE outside it/);
  await assert.rejects(drawn([[...spline(wave), 30, 5]], plate), /The file has a SPLINE outside it/);
  await assert.rejects(drawn([spline(wave, { knots: [0, 0, 0, 0, 1, 1, 1] })], plate), /Invalid DXF spline/);
});

test("the DXF preview passes through every corner and along every arc", async () => {
  const preview = async (entity) => {
    const { scene } = await compare(dxf([entity]), dxf([entity]), noCad);
    const { positions } = scene.meshes[0], rings = [];
    for (let i = 0; i < positions.length; i += 21) // 7 vertices around each point of the path
      rings.push([0, 1].map((k) => [0, 1, 2, 3, 4, 5].reduce((sum, v) => sum + positions[i + 3 * v + k], 0) / 6));
    return rings;
  };
  const near = ([x, y]) => ([u, v]) => Math.hypot(x - u, y - v) < 1e-3;
  const plain = await preview(outline(1, ...corners));
  assert.equal(plain.length, 5);
  for (const corner of corners) assert.ok(plain.some(near(corner)));
  // The arc from (0, 0) to (0, 60) bulges to x = -30, beyond every corner in the file.
  const round = await preview(bent(1, [0, 60, 1], [0, 0], [100, 0], [100, 60]));
  assert.ok(round.some(near([-30, 30])));
  const arc = round.filter(([x]) => x < 0);
  assert.ok(arc.length > 20 && arc.every(([x, y]) => Math.abs(Math.hypot(x, y - 30) - 30) < 1e-3));
  // A quarter circle as a rational spline
  const bow = await preview(spline([[30, 0, 1], [30, 30, Math.SQRT1_2], [0, 30, 1]], { degree: 2 }));
  assert.ok(bow.length > 12 && bow.every((p) => Math.abs(Math.hypot(...p) - 30) < 1e-3));
  assert.ok(bow.some(near([30, 0])) && bow.some(near([0, 30])));
});

test("DXF entities are never paired on a guess, and equal ones are counted", async () => {
  const twice = [plate[0], circle(15, 30), circle(15, 30)];
  assert.deepEqual(await drawn(twice, twice.slice(0, 2)), [["CIRCLE 31", "removed"]]);
  assert.deepEqual(await drawn(twice.slice(0, 2), twice), [["CIRCLE 31", "added"]]);
  // The new hole is as near to one old hole as to the other.
  assert.deepEqual(await drawn([circle(10, 30), circle(16, 30), plate[0]], dxf([plate[0], circle(13, 30)], 0x900)),
    [["CIRCLE 2f", "removed"], ["CIRCLE 30", "removed"], ["CIRCLE 901", "added"]]);
  // Too far to be the same hole without a handle that says so.
  assert.deepEqual(await drawn([plate[0], circle(15, 30)], dxf([plate[0], circle(85, 30)], 0x900)),
    [["CIRCLE 30", "removed"], ["CIRCLE 901", "added"]]);
});

test("a damaged closed flag of a DXF outline is refused", async () => {
  const [open, ...rest] = [outline(0, ...corners), ...plate.slice(1)];
  for (const flag of ["1x", ""]) await assert.rejects(drawn([open, ...rest], [outline(flag, ...corners), ...rest]), /invalid numeric value/);
  // Without the flag an outline is open. Its other bits do not close it.
  const without = open.toSpliced(open.indexOf(70), 2);
  assert.deepEqual(await drawn([without, ...rest], [outline(128, ...corners), ...rest]), []);
});

test("a drawing that moved, was turned or was mirrored as a whole is said once, apart from its edits", async () => {
  // Twelve holes of two sizes, without any symmetry
  const at = [[10, 10], [30, 14], [55, 9], [80, 12], [92, 25], [71, 33], [48, 29], [22, 38], [12, 52], [37, 47], [64, 55], [88, 49]];
  const lay = (to, list = at) => [outline(1, ...corners.map(to)), ...list.map((p, i) => circle(...to(p), i % 2 ? 1.7 : 1.6))];
  const same = (p) => p, run = async (...pair) => (await compare(...pair.map((p) => dxf(p)), noCad)).report;
  const told = ({ changes, registration }) => [registration && [registration.translation_mm, registration.rotation_deg, registration.agreeing_occurrences === registration.of_occurrences], changes.map((c) => [c.name, c.field ?? c.category, c.before, c.after])];
  const far = ([x, y]) => [x + 23303.25, y - 3703.5];
  assert.deepEqual(told(await run(lay(same), lay(far))), [[[23303.25, -3703.5, 0], 0, true], []]);
  // Two edits: one hole moved by 5 mm, one is new.
  const edited = [...at.with(3, [80, 17]), [50, 50]];
  assert.deepEqual(told(await run(lay(same), lay(far, edited))), [[[23303.25, -3703.5, 0], 0, true],
    [["CIRCLE 33", "center (mm)", "23383.25, -3691.5", "23383.25, -3686.5"], ["CIRCLE 3c", "added", undefined, undefined]]]);
  assert.deepEqual(told(await run(lay(same), lay(([x, y]) => [-y, x])))[0].slice(1), [90, true]);
  for (const [to, words] of [[([x, y]) => [x, -y], "top to bottom and moved 60 mm"], [([x, y]) => [x, 60 - y], "top to bottom"], [([x, y]) => [100 - x, y], "left to right"], [([x, y]) => [y, x], "across a diagonal and moved 28.284 mm"]]) {
    const report = await run(lay(same), lay(to));
    assert.deepEqual(told(report), [null, [["Drawing", "mirrored", "no", words]]]);
    assert.deepEqual(report.counts, { property_changed: 1 });
  }
  // The holes moved together, in an outline that stayed, or that became longer at one end or at both.
  const holes = lay(([x, y]) => [x + 3, y + 1]).slice(1), box = (l, r) => [[l, 0], [r, 0], [r, 60], [l, 60]];
  const lines = (l, r) => box(l, r).map((p, i, all) => line(...p, ...all[(i + 1) % 4]));
  for (const [before, after] of [[[0, 100], [0, 100]], [[0, 100], [0, 104]], [[0, 100], [-2, 102]], [[0, 100], [3.5, 100]]]) {
    for (const plan of [(ends) => [outline(1, ...box(...ends))], (ends) => lines(...ends)]) {
      const { registration, changes } = await run([...plan(before), ...lay(same).slice(1)], [...plan(after), ...holes]);
      assert.equal(registration, null);
      assert.ok(changes.length >= 12 && changes.every((c) => c.name !== "Drawing"));
      const told = changes.filter((c) => c.field === "center (mm)" && c.name.startsWith("CIRCLE")).map((c) => c.before);
      assert.ok(told.length && told.every((text) => at.some((p) => p.join(", ") === text)), "the old places are those in the old file");
    }
  }
  // More than half of the holes changed, and nothing moved as a whole.
  const other = at.map(([x, y], i) => (i % 2 ? [x + 1 + i, y - 2] : [x, y]));
  assert.equal((await run(lay(same), lay(same, other))).registration, null);
  // The words say that the old values are those on the moved sheet.
  assert.equal(modelShift(await run(lay(same), lay(far, edited))), "Whole drawing moved 23595.707 mm. Old places below are given after that move.");
  // One hole that moved in a drawing that stayed
  assert.deepEqual(told(await run(lay(same), lay(same, at.with(2, [55, 14])))), [null, [["CIRCLE 32", "center (mm)", "55, 9", "55, 14"]]]);
  // Texts go with the sheet. In a mirrored one only their words are compared.
  const note = (words, x, y) => ["TEXT", 8, "0", 10, x, 20, y, 40, 3, 1, words], first = ({ remarks }) => remarks[0].text;
  assert.equal(first(await run([...lay(same), note("A", 5, 5)], [...lay(far), note("A", ...far([5, 5]))])), "Left out: 1 text. The same in both files.");
  assert.equal(first(await run([...lay(same), note("A", 5, 5)], [...lay(far), note("A", 5, 5)])), "Left out: 1 text. 1 text differs.");
  const flip = ([x, y]) => [x, -y];
  assert.equal(first(await run([...lay(same), note("A", 5, 5)], [...lay(flip), note("A", 9, -9)])), "Left out: 1 text. Their places were not compared.");
  assert.equal(first(await run([...lay(same), note("A", 5, 5)], [...lay(flip), note("B", 5, -5)])), "Left out: 1 text. 1 text differs. Their places were not compared.");
  assert.equal(first(await run([...lay(same), hatch(70)], [...lay(flip), hatch(10)])), "Left out: 1 filled area. Their places and the shapes of filled areas were not compared.");
  // A filled area as programs write it: a height, a straight edge, an ellipse with its axis, and a spline with directions
  const area = (to) => {
    const p = (code, x, y) => [code, to([x, y])[0], code + 10, to([x, y])[1]];
    return ["HATCH", 8, "0", 10, 0, 20, 0, 30, 0, 2, "SOLID", 91, 1, 92, 1, 93, 3, 72, 1, ...p(10, 5, 5), ...p(11, 9, 5),
      72, 3, ...p(10, 7, 5), 11, 2, 21, 0, 40, 0.5, 50, 0, 51, 180, 72, 4, 94, 3, ...p(10, 5, 5), ...p(10, 6, 7), ...p(11, 5, 5), 12, 1, 22, 1, 13, 0, 23, 1];
  };
  assert.equal(first(await run([...lay(same), area(same)], [...lay(far), area(far)])), "Left out: 1 filled area. The same in both files.");
  assert.equal(first(await run([...lay(same), area(same)], [...lay(far), area(same)])), "Left out: 1 filled area. 1 filled area differs.");
  // The view shows the old drawing where it was when it was mirrored, and on the new sheet when it only moved.
  const width = async (to) => (await compare(dxf(lay(same)), dxf(lay(to)), noCad)).scene.meshes[0].positions[0];
  assert.ok(Math.abs(await width(far) - 23303.25) < 101 && Math.abs(await width(flip)) < 101);
  // Blocks go with it too.
  const PORT = ["PORT", [0, 0], [circle(0, 0, 3), line(0, 0, 7, 2), circle(9, 1, 1)]];
  const placed = (to, ...more) => withBlocks([PORT], [...lay(to), put("PORT", ...to([50, 40]), ...more)]);
  const change = async (...pair) => told((await compare(...pair, noCad)).report)[1];
  assert.deepEqual(await change(placed(same), placed(far)), []);
  assert.deepEqual(await change(placed(same, 50, 30), placed(flip, 50, -30, 42, -1)), [["Drawing", "mirrored", "no", "top to bottom and moved 60 mm"]]);
});

test("another export of a DXF text can differ in the last digits", async () => {
  const note = (x) => [...plate, ["TEXT", 8, "0", 10, x, 20, 21728.86071703727, 40, 3, 1, "A"]];
  const said = async (x) => (await compare(dxf(note("48.9657541063616")), dxf(note(x)), noCad)).report.remarks[0].text;
  assert.equal(await said("48.96575410636069"), "Left out: 1 text. The same in both files.");
  assert.equal(await said("48.97"), "Left out: 1 text. 1 text differs.");
});

test("shifted DXF handles do not explain an edit", async () => {
  const [left, middle, right] = [circle(15, 30), circle(50, 10), circle(85, 30)], bar = line(40, 50, 60, 50);
  const center = (handle, before, after) => ["CIRCLE " + handle, "center (mm)", before, after];
  // The handle of the moved hole now belongs to a new one. The entity after it shows the shift.
  assert.deepEqual(await drawn([plate[0], left, bar, plate[4]], [plate[0], circle(70, 50), circle(15, 31), bar, plate[4]]),
    [center(31, "15, 30", "15, 31"), ["CIRCLE 30", "added"]]);
  // Here only the entity before it does.
  assert.deepEqual(await drawn([bar, left, middle, right, plate[0]], [circle(70, 50), circle(30, 50), bar, circle(15, 31), plate[0]]),
    [center(32, "15, 30", "15, 31"), ["CIRCLE 31", "removed"], ["CIRCLE 32", "removed"], ["CIRCLE 2f", "added"], ["CIRCLE 30", "added"]]);
  // Nothing is unchanged, and the counts differ.
  assert.deepEqual(await drawn([left, right], [circle(50, 50), circle(15, 31), circle(85, 31)]),
    [center(30, "15, 30", "15, 31"), center(31, "85, 30", "85, 31"), ["CIRCLE 2f", "added"]]);
  // No entity kept its handle, and the last old one is the first new one.
  assert.deepEqual(await drawn([left, middle, right], dxf([circle(15, 31), middle, circle(85, 31)], 0x31)),
    [center(31, "15, 30", "15, 31"), center(33, "85, 30", "85, 31")]);
});

test("DXF handles that were kept explain long moves", async () => {
  // Each hole lands close to where the next one was.
  assert.deepEqual(await drawn([plate[0], circle(10, 30), circle(30, 30), circle(50, 30)], [plate[0], circle(28, 30), circle(48, 30), circle(68, 30)]),
    [["30", "10, 30", "28, 30"], ["31", "30, 30", "48, 30"], ["32", "50, 30", "68, 30"]].map(([h, a, b]) => ["CIRCLE " + h, "center (mm)", a, b]));
  // The line before the hole was drawn again and has a new handle.
  const again = ([type, ...codes]) => [type, 5, "99", ...codes];
  assert.deepEqual(await drawn([plate[0], plate[3], plate[1], plate[4]], [plate[0], again(plate[3]), circle(70, 50), plate[4]]),
    [["CIRCLE 31", "center (mm)", "15, 30", "70, 50"]]);
  // The outline moved as a whole and starts at another corner.
  const moved = corners.map(([x, y]) => [x + 5, y + 7]);
  assert.deepEqual(await drawn(plate, plate.with(0, outline(1, ...moved.slice(2), ...moved.slice(0, 2)))), [["LWPOLYLINE 2f", "center (mm)", "50, 30", "55, 37"]]);
});

test("a DXF outline is one row, and a notch does not renumber the corners after it", async () => {
  const holes = plate.slice(1), run = async (a, b) => (await compare(dxf([a, ...holes]), dxf([b, ...holes]), noCad)).report.changes;
  const row = async (a, b) => (await run(a, b)).map((c) => [c.field, c.before, c.after]);
  // A comb with a tooth every 10 mm, and a notch in the edge at its left
  const comb = [[0, 0], [0, 40], ...[10, 20, 30, 40, 50].flatMap((x, i) => [[x, 40], [x, 50 + i], [x + 5, 50 + i], [x + 5, 40]]), [70, 40], [70, 0]];
  const notch = [[0, 0], [0, 15], [6, 15], [6, 22], [0, 22], ...comb.slice(1)];
  const ways = (list) => [list, [...list.slice(9), ...list.slice(0, 9)], [...list.slice(5), ...list.slice(0, 5)].reverse()];
  for (const list of ways(notch)) assert.deepEqual(await row(outline(1, ...comb), outline(1, ...list)), [["outline", "24 corners", "28 corners: 4 corners added"]]);
  for (const list of ways(comb)) assert.deepEqual(await row(outline(1, ...notch), outline(1, ...list)), [["outline", "28 corners", "24 corners: 4 corners removed"]]);
  // The notch moves along the edge.
  const lower = notch.map((p, i) => (i > 0 && i < 5 ? [p[0], p[1] - 10] : p));
  for (const list of ways(lower)) assert.deepEqual(await row(outline(1, ...notch), outline(1, ...list)), [["outline", "28 corners", "28 corners: 4 corners moved, up to 10 mm"]]);
  const [change] = await run(outline(1, ...notch), outline(1, ...lower));
  assert.deepEqual(change.evidence.entities.map((e) => [e.field, e.before, e.after]), [["point 2 (mm)", "0, 15", "0, 5"], ["point 3 (mm)", "6, 15", "6, 5"], ["point 4 (mm)", "6, 22", "6, 12"], ["point 5 (mm)", "0, 22", "0, 12"]]);
  assert.deepEqual([change.occ.base.length, change.occ.head.length], [1, 1]);
  // One edit keeps the row that says it all, and another layer is a row of its own.
  assert.deepEqual(await row(outline(1, ...comb), outline(1, ...comb.with(3, [10, 53]))), [["point 4 (mm)", "10, 50", "10, 53"]]);
  assert.deepEqual((await row(outline(1, ...notch), outline(1, ...lower).with(2, "cut"))).map(([field]) => field), ["outline", "layer"]);
  // A slot has a size, also when nothing of it stayed.
  const slot = (x, y, w, h) => outline(1, [x, y], [x + w, y], [x + w, y + h], [x, y + h]);
  assert.deepEqual(await row(slot(10, 10, 32.25, 21.5), slot(8, 14, 42.5, 6.25)), [["size (mm)", "32.25 × 21.5", "42.5 × 6.25, center moved 4.786 mm"]]);
  // Nothing says which tooth became which: no corner is said to have moved.
  const gear = (n, r) => outline(1, ...Array.from({ length: 2 * n }, (_, i) => [50 + (r + (i % 2) * 3) * Math.cos((i * Math.PI) / n), 30 + (r + (i % 2) * 3) * Math.sin((i * Math.PI) / n)]));
  assert.deepEqual(await row(gear(12, 20), gear(14, 21)), [["outline", "24 corners, 44.433 × 44.433 mm", "28 corners, 46.797 × 48 mm"]]);
  // A slot whose round ends became flat, corners with another radius, and a difference that three decimals hide
  const ends = (bulge, y) => bent(1, [10, 10], [40, 10, bulge], [40, y], [10, y, bulge]);
  assert.deepEqual(await row(ends(1, 20), ends(0, 24)), [["outline", "4 corners", "4 corners: 2 corners moved, up to 4 mm, 2 arcs or radii changed"]]);
  assert.deepEqual(await row(ends(1, 20), bent(1, [9, 8], [41, 8], [41, 22], [9, 22])), [["size (mm)", "40 × 10", "32 × 14, other arcs or radii"]]);
  // Corner radii that changed in one way or in two, with the outline or without it
  const round = ([w, h], ...r) => [[0, 0], [w, 0], [w, h], [0, h]].flatMap(([x, y], i) => {
    const [a, b] = [[0, r[i]], [-r[i], 0], [0, -r[i]], [r[i], 0]][i], [c, d] = [[r[i], 0], [0, r[i]], [-r[i], 0], [0, -r[i]]][i];
    return [[x + a, y + b, Math.SQRT2 - 1], [x + c, y + d]];
  }).map(([x, y, bulge]) => [x + 50 - w / 2, y + 30 - h / 2, bulge]);
  const cut = (...args) => bent(1, ...round(...args));
  assert.deepEqual(await row(cut([40, 20], 3, 3, 3, 3), cut([40, 20], 2.5, 2.5, 2.5, 2.5)), [["outline", "4 corners", "4 corners: corner radius 3 → 2.5 mm"]]);
  assert.deepEqual(await row(cut([40, 20], 3, 3, 3, 3), cut([40, 20], 2.5, 2.5, 3, 3)), [["outline", "4 corners", "4 corners: 2 corner radii 3 → 2.5 mm"]]);
  assert.deepEqual(await row(cut([40, 20], 3, 3, 3, 1), cut([39, 19], 2, 2, 2, 2)), [["size (mm)", "40 × 20", "39 × 19, 3 corner radii 3 → 2 mm, 1 corner radius 1 → 2 mm"]]);
  assert.deepEqual(await row(cut([40, 20], 1, 2, 3, 4), cut([39, 19], 2, 3, 4, 5)), [["size (mm)", "40 × 20", "39 × 19, other arcs or radii"]]);
  // Each corner is listed with the one closest to it, wherever the new outline begins and whichever way it runs.
  const split = round([39, 19], 2, 2, 2, 2);
  const back = split.map((_, i) => [...split[(11 - i) % 8].slice(0, 2), -(split[(10 - i) % 8][2] ?? 0)]);
  for (const list of [split, [...split.slice(5), ...split.slice(0, 5)], back]) {
    const [{ evidence }] = await run(cut([40, 20], 3, 3, 3, 3), bent(1, ...list));
    const points = evidence.entities.filter((e) => /^point \d \(mm\)$/.test(e.field)).map((e) => [e.before, e.after].map((p) => p.split(", ").map(Number)));
    assert.ok(points.length === 4 && points.every(([[x, y], [u, v]]) => Math.hypot(x - u, y - v) < 1), JSON.stringify(points));
  }
  // Another way of writing the numbers is not told next to an edit, but it is in the details.
  const [noisy] = await run(outline(1, ...comb), outline(1, ...comb.map(([x, y], i) => (i === 4 ? [x + 3, y] : i % 5 ? [x, y] : [x + 0.0003, y]))));
  assert.equal(noisy.after, "24 corners: 1 corner moved, up to 3 mm");
  assert.equal(noisy.evidence.entities.length, 6);
  const tiny = (d) => outline(1, [10 - d, 10 - d], [40 + d, 10 - d], [40 + d, 24 + d], [10 - d, 24 + d]);
  assert.deepEqual(await row(tiny(0), tiny(0.0006)), [["outline", "4 corners", "4 corners: 4 corners moved, up to 0.000849 mm"]]);
  // A line that enters and leaves a slot at one place has two corners there.
  const keyhole = (x) => outline(1, [0, 0], [100, 0], [100, 60], [x, 60], [x, 30], [x + 4, 30], [x, 30], [x, 60], [0, 60]);
  assert.deepEqual(await row(keyhole(50), keyhole(55)), [["outline", "9 corners", "9 corners: 5 corners moved, up to 5 mm"]]);
  assert.deepEqual(await row(keyhole(50), outline(1, ...corners)), [["outline", "9 corners", "4 corners: 5 corners removed"]]);
  assert.deepEqual(await row(outline(1, ...comb), outline(0, ...comb.with(3, [10, 53]))), [["outline", "24 corners", "24 corners: 1 corner moved, up to 3 mm, now open"]]);
});

test("the row of a DXF outline and its details hold every edit", async () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 * n, whole = (n) => Math.floor(random(n));
  const layer = "0", close = (a, b) => Math.abs(a - b) < 5e-4;
  const entity = (list) => {
    const { shape } = readOutline(list.map(([x, y]) => [x, y]), list.map(([, , bulge = 0]) => bulge), true);
    return { name: "P", handle: "1", layer, shape, fields: describe(layer, shape), parts: [] };
  };
  const cornersOf = ({ points, rounds, bends }) => points.map((p, i) => [...p, rounds[i], bends[i].radius, bends[i].sweep]);
  const around = (list) => list.flatMap((_, i) => {
    const turned = [...list.slice(i), ...list.slice(0, i)], back = turned.toReversed();
    return [turned, back.map((c, k) => [...c.slice(0, 3), back[(k + 1) % back.length][3], -back[(k + 1) % back.length][4]])];
  });
  const read = (words) => {
    const [x, y, ...rest] = words.split(", "), more = rest.join(", ");
    return [+x, +y, ...arcOf(more.replace("then an arc of ", ""))];
  };
  const arcOf = (words) => {
    const [, radius, sweep] = /^radius ([\d.]+), (-?[\d.]+)°$/.exec(words) ?? [];
    return radius ? [0, +radius, +sweep] : [+(/radius ([\d.]+)/.exec(words)?.[1] ?? 0), 0, 0];
  };
  const seen = { corners: 0, values: 0 };
  for (let n = 0; n < 400; n++) {
    const size = 4 + whole(14), bulge = () => (whole(3) ? 0 : [0.4, -0.3, 1][whole(3)]);
    const fix = (v) => Math.round(v * 1e4) / 1e4;
    const old = Array.from({ length: size }, (_, i) => [50 + (20 + random(9)) * Math.cos(i * 6.283 / size), 50 + (20 + random(9)) * Math.sin(i * 6.283 / size)].map(fix).concat(bulge()));
    const often = [2, 5, 9][n % 3]; // from hardly anything that stayed to a few edits
    let now = old.flatMap(([x, y, b]) => {
      if (whole(often)) return [[x, y, b]];
      const kind = whole(5);
      return kind === 0 ? [] : kind === 1 ? [[x, y, bulge()]] : kind === 2 ? [[x, y, b], [fix(x * 0.9), fix(y * 0.95), bulge()]] : [[fix(x + 2), fix(y - 1), kind === 3 ? b : bulge()]];
    });
    if (now.length < 3) continue;
    if (whole(2)) now = now.map(([x, y, b]) => [x + 3, y - 4, b]);
    const start = whole(now.length);
    now = [...now.slice(start), ...now.slice(0, start)];
    if (whole(2)) now = now.toReversed().map(([x, y], i, all) => [x, y, -all[(i + 1) % all.length][2] || 0]);
    const [a, b] = [entity(old), entity(now)], fields = fieldsLike(a, b);
    const values = [...new Set([...a.fields.keys(), ...fields.keys()])].filter((f) => a.fields.get(f) !== fields.get(f))
      .map((field) => ({ name: "P", category: "property_changed", field, before: a.fields.get(field), after: fields.get(field) }));
    const row = outlineChange(a, b, values);
    if (!row) continue;
    if (row.entities.length && row.entities.every((e) => values.includes(e))) {
      seen.values++; // the same list as before, with nothing left out
      assert.equal(row.entities.length, values.length);
      continue;
    }
    // Put the details into the old outline. That gives the new one.
    seen.corners++;
    let list = cornersOf(a.shape).map((corner, i) => [{ number: i + 1, corner }]);
    const slot = (field) => list[+/point (\d+)/.exec(field)[1] - 1];
    const middle = ({ extents: [low, high] }) => [0, 1].map((k) => (low[k] + high[k]) / 2);
    const shift = row.field === "center (mm)" ? middle(b.shape).map((v, k) => v - middle(a.shape)[k]) : (row.entities.find((e) => e.field === "whole outline (mm)")?.after ?? "0, 0").split(", ").map(Number);
    for (const one of list) for (const k of [0, 1]) one[0].corner[k] += shift[k];
    for (const { field, before, after } of row.entities) {
      if (/^point/.test(field)) {
        assert.ok(cornersOf(a.shape)[+/\d+/.exec(field)[0] - 1].every((v, k) => close(v, read(before)[k])), "the old values are those of the old file");
        slot(field)[0].corner = after && read(after);
      } else if (/^new after/.test(field)) slot(field).push({ corner: read(after) });
      else if (/^(arc|corner) /.test(field)) slot(field)[0].corner = [...slot(field)[0].corner.slice(0, 2), ...arcOf(after)];
    }
    const built = list.flat().map(({ corner }) => corner).filter(Boolean), want = cornersOf(b.shape);
    // The radius of an arc follows from its ends and its angle.
    const equal = (p, q) => [0, 1, 2, 4].every((k) => close(p[k], q[k]));
    assert.ok(built.length === want.length && around(want).some((way) => way.every((p, i) => equal(p, built[i]))), JSON.stringify({ old, now, row }));
  }
  assert.ok(seen.corners > 150 && seen.values > 30, JSON.stringify(seen));
});

test("DXF entities without a handle to follow pair by kind, layer and size", async () => {
  const later = (...list) => dxf(list, 0x900);
  // Equal geometry goes to the same layer, then to the same handle, and only when it is equal.
  const [a, b] = [circle(15, 30, 4, "a"), circle(15, 30, 4, "b")];
  assert.deepEqual(await drawn([a, b], [b, a]), []);
  assert.deepEqual(await drawn([a, a], dxf([a], 0x30)), [["CIRCLE 2f", "removed"]]);
  assert.deepEqual(await drawn([circle(15, 30), circle(15.003, 30)], [circle(15.003, 30)]), [["CIRCLE 2f", "removed"]]);
  assert.deepEqual(await drawn([arc(0, 90)], [arc(-0.0000001, 90)]), []);
  // Further than its size, or on another layer, it may be another hole.
  const other = [["CIRCLE 30", "removed"], ["CIRCLE 901", "added"]];
  assert.deepEqual(await drawn([plate[0], circle(15, 30)], later(plate[0], circle(15, 50))), other);
  assert.deepEqual(await drawn([plate[0], circle(15, 30)], later(plate[0], circle(16, 30, 4, "drill"))), other);
  // Two holes with one center move together. Each stays with its own size.
  assert.deepEqual(await drawn([plate[0], circle(15, 30), circle(15, 30, 8)], later(plate[0], circle(20, 30), circle(20, 30, 8))),
    ["901", "902"].map((h) => ["CIRCLE " + h, "center (mm)", "15, 30", "20, 30"]));
  assert.deepEqual(await drawn([plate[0], line(40, 10, 60, 10)], later(plate[0], line(63, 10, 40, 10))),
    [["LINE 901", "point 2 (mm)", "60, 10", "63, 10"]]);
});

const text = (words, ...more) => ["TEXT", 8, "0", 10, 5, 20, 5, 40, 3, 1, words, ...more];
const dimension = (words, ...more) => ["DIMENSION", 8, "0", 2, "*D1", 10, 0, 20, -10, 70, 0, 1, words, 3, "ISO-25", ...more];
const hatch = (x) => ["HATCH", 8, "0", 2, "SOLID", 91, 1, 92, 2, 93, 3, 10, x, 20, 20, 10, x + 10, 20, 20, 10, x + 5, 20, 30];
const leader = (x) => ["LEADER", 8, "0", 3, "ISO-25", 76, 2, 10, 0, 20, 0, 10, x, 20, 9];

test("DXF texts, dimensions, leaders and filled areas are left out, counted and compared as written", async () => {
  const run = async (a, b) => {
    const { report } = await compare(dxf(a), dxf(b), noCad);
    for (const { text } of report.remarks ?? []) assert.ok(report.notes.includes(text));
    assert.ok((report.remarks ?? []).every((r) => r.kind === "left_out"));
    return [report.changes.length, ...(report.remarks ?? []).flatMap((r) => [r.text, r.differs])];
  };
  assert.deepEqual(await run(plate, plate), [0]);
  const noted = [...plate, text("PLATE A"), text("4x M6"), ["MTEXT", 8, "0", 10, 1, 20, 1, 3, "first part, ", 1, "last part"], dimension("100"), leader(5), hatch(40)];
  const all = "Left out: 1 dimension, 1 filled area, 1 leader, 3 texts. ";
  assert.deepEqual(await run(noted, noted), [0, all + "The same in both files.", false]);
  // The shapes are compared as before.
  assert.deepEqual(await run(noted, noted.with(1, circle(17, 30))), [1, all + "The same in both files.", false]);
  // Handles, order, references and the way a number is written are no difference.
  const again = noted.toReversed().map(([type, ...codes]) =>
    [type, 102, "{ACAD_REACTORS", 330, "1F", 102, "}", 330, "2A", ...codes.map((v, i) => (v === "*D1" ? "*D77" : i % 2 && v === 40 ? "40.00" : v))]);
  assert.deepEqual(await run(noted, [plate[0], ...again]), [1, all + "The same in both files.", false]);
  for (const [at, edited, words] of [
    [6, text("4x M8"), "1 text differs."],
    [6, text("4x M6 "), "1 text differs."],
    [7, ["MTEXT", 8, "0", 10, 1, 20, 1, 3, "other part, ", 1, "last part"], "1 text differs."],
    [8, dimension("100.01"), "1 dimension differs."],
    [8, dimension("100", 1001, "ACAD", 1000, "DSTYLE", 1070, 47, 1040, 0.1), "1 dimension differs."],
    [9, leader(6), "1 leader differs."],
    [10, hatch(70), "1 filled area differs."],
  ]) assert.deepEqual(await run(noted, noted.with(at, edited)), [0, all + words, true]);
  assert.deepEqual(await run(noted, [...noted.with(5, text("PLATE B")).with(6, text("4x M8")).with(10, hatch(0))]), [0, all + "1 filled area differs, 2 texts differ.", true]);
  // Equal texts are counted, and so are added and removed ones.
  const two = [...plate, text("A"), text("A")];
  assert.deepEqual(await run(two, two.slice(0, -1)), [0, "Left out: 2 texts. 1 text differs.", true]);
  assert.deepEqual(await run(two.slice(0, -1), two), [0, "Left out: 2 texts. 1 text differs.", true]);
  assert.deepEqual(await run(plate, two), [0, "Left out: 2 texts. 2 texts differ.", true]);
  // A drawing without any shape, a damaged number and any other type are still refused.
  await assert.rejects(run([text("A")], plate), /^Error: The drawing has only texts\.$/);
  await assert.rejects(run([...plate, text("A", 50, "1x")], plate), /invalid numeric value/);
  for (const type of ["REGION", "MULTILEADER", "TOLERANCE"]) await assert.rejects(run([...plate, [type]], plate), new RegExp("Unsupported DXF entity " + type));
  await assert.rejects(run([...plate, ["NEWTEXT"]], plate), /Unknown DXF entity/);
});

test("a drawing with a layout, points or block attributes is read, and the report says what was not compared", async () => {
  const run = async (a, b) => {
    const [x, y] = [a, b].map((list) => (Array.isArray(list) ? dxf(list) : list));
    const { changes, remarks = [] } = (await compare(x, y, noCad)).report;
    assert.ok(remarks.every((r) => r.kind === (r.text.startsWith("Left") ? "left_out" : "not_compared")));
    return [changes.length, ...remarks.map((r) => [r.text, r.differs])];
  };
  // The first viewport of a layout is the sheet itself. The frame of the layout is a shape there, and its texts are texts.
  const view = (id, height = 210) => ["VIEWPORT", 67, 1, 8, "0", 10, 150, 20, 100, 30, 0, 40, 297, 41, height, 69, id];
  const paper = ([type, ...codes]) => [type, 67, 1, ...codes], note = (words) => paper(text(words));
  const sheet = [...plate, view(1), view(2), paper(line(0, 0, 297, 0)), paper(["INSERT", 8, "0", 2, "FRAME", 66, 1, 10, 0, 20, 0]),
    paper(["ATTRIB", 8, "0", 10, 5, 20, 5, 40, 3, 1, "REV A", 2, "REV", 70, 0]), paper(["SEQEND", 8, "0"]), note("PLATE")];
  const found = "Left out: 1 block attribute, 1 text. ", skipped = "Not compared: 2 layout shapes, 1 viewport";
  assert.deepEqual(await run([...plate, view(1)], plate), [0]);
  assert.deepEqual(await run(sheet, sheet), [0, [found + "The same in both files.", false], [skipped + ".", false]]);
  // Nobody can say that these are the same, so the report does not.
  assert.deepEqual(await run(sheet, sheet.with(6, view(2, 100))), [0, [found + "The same in both files.", false], [skipped + ".", false]]);
  assert.deepEqual(await run(sheet, sheet.with(1, circle(17, 30)).with(9, paper(["ATTRIB", 8, "0", 10, 5, 20, 5, 40, 3, 1, "REV B", 2, "REV", 70, 0]))),
    [1, [found + "1 block attribute differs.", true], [skipped + ".", false]]);
  // Only the first viewport with number 1 is the sheet.
  assert.deepEqual(await run([...plate, view(1), view(1)], [...plate, view(1), view(1)]), [0, ["Not compared: 1 viewport.", false]]);
  // The page keeps saying it beside another difference.
  const { report } = await compare(dxf(sheet), dxf([...sheet, note("B")]), noCad);
  assert.equal(withoutChanges(report), "Left out: 1 block attribute, 2 texts. 1 text differs. Not compared: 2 layout shapes, 1 viewport. Comparison covers supported drawing entities and properties only. Some input data was not fully compared. Review the limitations.");
  assert.equal(besideRows(report).text, withoutChanges(report));
  // Layouts that were not open are stored as blocks, each with its own sheet. Which one was open makes no difference.
  const stored = (...lists) => withBlocks(lists.map((list, i) => ["*Paper_Space" + (i || ""), [0, 0], list]), plate);
  const [one, other] = [sheet.slice(plate.length), [view(1), view(2), paper(circle(5, 5)), note("PLATE")]];
  const both = [0, ["Left out: 1 block attribute, 2 texts. The same in both files.", false], ["Not compared: 3 layout shapes, 2 viewports.", false]];
  assert.deepEqual(await run(stored(one, other), stored(one, other)), both);
  assert.deepEqual(await run(stored(one, other), withBlocks([["*Paper_Space", [0, 0], []], ["*Paper_Space0", [0, 0], one]], [...plate, ...other])), both);
  assert.deepEqual(await run(stored(one, other), stored(one, other.with(3, note("B")).with(2, paper(circle(5, 9))))),
    [0, ["Left out: 1 block attribute, 2 texts. 1 text differs.", true], both[2]]);
  assert.deepEqual(await run(plate, stored([paper(circle(5, 5)), paper(["NEWSHAPE"])])), [0, ["Not compared in the old file: nothing. In the new one: 2 layout shapes.", true]]);
  await assert.rejects(run(plate, stored(Array(50_001).fill(text("A")))), /at most 50,000 entities/);
  assert.deepEqual(await run(sheet, sheet.toSpliced(6, 1)), [0, [found + "The same in both files.", false], ["Not compared in the old file: 2 layout shapes, 1 viewport. In the new one: 2 layout shapes.", true]]);
  assert.deepEqual(await run(plate, [...plate, ["ACAD_TABLE", 8, "0", 10, 0, 20, 0]]), [0, ["Not compared in the old file: nothing. In the new one: 1 table.", true]]);
  // Points and filled corners are compared as they are written, also in a block, where each place counts.
  const point = (x) => ["POINT", 8, "0", 10, x, 20, 5, 30, 0], solid = (x) => ["SOLID", 8, "0", ...[[x, 1], [9, 1], [9, 4], [9, 4]].flatMap(([u, v], i) => [10 + i, u, 20 + i, v])];
  const marked = (x, y) => [...plate, point(x), point(8), solid(y)];
  assert.deepEqual(await run(marked(5, 6), marked(5, 6)), [0, ["Left out: 1 filled area, 2 points. The same in both files.", false]]);
  assert.deepEqual(await run(marked(5, 6), marked(5.01, 7)), [0, ["Left out: 1 filled area, 2 points. 1 filled area differs, 1 point differs.", true]]);
  const tagged = (x, value) => withBlocks([["TAG", [0, 0], [circle(0, 0), point(x), ["ATTDEF", 8, "0", 10, 0, 20, 0, 40, 3, 1, "?", 2, "NAME"], ["ACAD_TABLE", 8, "0"]]]],
    [frame, ...[20, 60].flatMap((at) => [put("TAG", at, 30, 66, 1), ["ATTRIB", 8, "0", 10, at, 20, 30, 40, 3, 1, value, 2, "NAME"], ["SEQEND", 8, "0"]])]);
  const inBlocks = "Left out: 2 attribute definitions, 2 block attributes, 2 points. ", tables = ["Not compared: 2 tables.", false];
  assert.deepEqual(await run(tagged(1, "A"), tagged(1, "A")), [0, [inBlocks + "The same in both files.", false], tables]);
  assert.deepEqual(await run(tagged(1, "A"), tagged(2, "B")), [0, [inBlocks + "2 block attributes differ, 2 points differ.", true], tables]);
  // The texts of a layout stay when the drawing moves.
  const lots = (dx) => [...Array.from({ length: 12 }, (_, i) => circle(dx + 20 * i, (7 * i * i) % 50, 2 + i / 10)), note("PLATE")];
  const { registration, remarks } = (await compare(dxf(lots(0)), dxf(lots(500)), noCad)).report;
  assert.deepEqual([registration.translation_mm, remarks.map((r) => r.text)], [[500, 0, 0], ["Left out: 1 text. The same in both files."]]);
  // Shapes in space are still refused, and so are a drawing with nothing else and a damaged number.
  for (const [more, why] of [[["3DFACE"], /Unsupported DXF entity 3DFACE/], [["REGION"], /Unsupported DXF entity REGION/], [["VIEWPORT", 10, "1x"], /invalid numeric value/], [["NEWSHAPE"], /Unknown DXF entity/]])
    await assert.rejects(run([...plate, more], plate), why);
  assert.deepEqual(await run(withBlocks([], [...plate, put("GONE", 0, 0, 67, 1)]), plate), [0, ["Not compared in the old file: 1 layout shape. In the new one: nothing.", true]]);
  await assert.rejects(run([point(1), view(2)], plate), /^Error: The drawing has only points, viewports\.$/);
});

test("the command line does not say that nothing changed when a DXF text did", () => {
  const folder = mkdtempSync(join(tmpdir(), "datum-text-"));
  const say = (a, b) => {
    const paths = [a, b].map((words, i) => join(folder, i + ".dxf"));
    [a, b].forEach((words, i) => writeFileSync(paths[i], dxf([...plate, text(words)]).bytes));
    const { status, stdout } = spawnSync(process.execPath, ["--no-warnings", "scripts/review.mjs", ...paths],
      { encoding: "utf8", env: { ...process.env, FAIL_ON: "added,removed,property_changed,left_out" } });
    assert.equal(status, 0);
    return stdout;
  };
  try {
    assert.match(say("A", "A"), /> Left out: 1 text\. The same in both files\.\n> Comparison covers supported drawing entities and properties only\. Some input data was not fully compared\. Review the limitations\.\n\nNo changes detected above 0\.0001 mm in compared data\.\n/);
    const edited = say("A", "B");
    assert.match(edited, /> Left out: 1 text\. 1 text differs\.\n/);
    assert.doesNotMatch(edited, /no changes/i);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("a tolerance in the style of a DXF dimension is noticed", async () => {
  const styled = (tolerance, entity, first = "10", standard = "1") => {
    const { name, bytes } = dxf([plate[0], entity]);
    const table = ["0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "DIMSTYLE", "70", "2",
      "0", "DIMSTYLE", "105", first, "2", "Iso-25", "71", "1", "47", tolerance, "48", tolerance,
      "0", "DIMSTYLE", "105", "11", "2", "OTHER", "47", "9",
      "0", "DIMSTYLE", "105", "12", "2", "Standard", "47", standard, "0", "ENDTAB", "0", "ENDSEC"].join("\n");
    return file(name, table + "\n" + new TextDecoder().decode(bytes));
  };
  const differs = async (a, b) => (await compare(a, b, noCad)).report.remarks[0].differs;
  for (const entity of [dimension("<>"), leader(5)]) {
    assert.equal(await differs(styled("0.1", entity), styled("0.10", entity, "2F")), false);
    assert.equal(await differs(styled("0.1", entity), styled("0.01", entity)), true);
  }
  assert.equal(await differs(styled("0.1", text("A")), styled("0.01", text("A"))), false);
  // Without a style, or with an empty name, the style is STANDARD.
  const [bare, blank] = [["LEADER", 8, "0", 76, 2, 10, 0, 20, 0, 10, 5, 20, 9], dimension("<>").with(-1, "")];
  for (const entity of [bare, blank]) {
    assert.equal(await differs(styled("0.1", entity), styled("0.01", entity)), false);
    assert.equal(await differs(styled("0.1", entity), styled("0.1", entity, "10", "0.01")), true);
  }
});

// Blocks are [name, base point, entities, more codes of the header]. An entity inside keeps its own handle.
const withBlocks = (blocks, entities, first) => {
  const own = (list, start) => list.flatMap(([type, ...codes], i) => ["0", type, 5, (start + i).toString(16), ...codes]);
  const section = blocks.flatMap(([name, [x, y], list, ...more], i) =>
    ["0", "BLOCK", 8, "0", 2, name, ...more, 70, 0, 10, x, 20, y, 30, 0, ...own(list, 0x1000 + 16 * i), "0", "ENDBLK", 8, "0"]);
  const { name, bytes } = dxf(entities, first);
  return file(name, ["0", "SECTION", "2", "BLOCKS", ...section, "0", "ENDSEC", new TextDecoder().decode(bytes)].join("\n"));
};
const put = (name, x, y, ...more) => ["INSERT", 8, "0", 2, name, 10, x, 20, y, 30, 0, ...more];
const frame = outline(1, ...corners);

test("a drawing moved as a whole only when enough of it says so, and in the simplest way", async () => {
  const far = ([x, y]) => [x + 500, y - 300], flip = ([x, y]) => [x, -y], same = (p) => p;
  const run = async (a, b) => {
    const { registration, changes } = (await compare(a instanceof Array ? dxf(a) : a, b instanceof Array ? dxf(b) : b, noCad)).report;
    return [registration ? "moved" : changes[0]?.field === "mirrored" ? changes[0].after : "listed", changes.length];
  };
  const lay = (to, list) => [outline(1, ...corners.map(to)), ...list.map(([x, y, r]) => circle(...to([x, y]), r))];
  const some = (n) => Array.from({ length: n }, (_, i) => [7 + ((i * 37) % 87), 6 + ((i * 23) % 49), 1 + i / 10]);
  // Ten entities are enough, nine are not.
  assert.deepEqual(await run(lay(same, some(9)), lay(far, some(9))), ["moved", 0]);
  assert.equal((await run(lay(same, some(8)), lay(far, some(8))))[0], "listed");
  // Half of the drawing is enough. The others have another size here.
  const resized = (n) => some(23).map(([x, y, r], i) => [x, y, i < n ? r + 5 : r]);
  assert.deepEqual(await run(lay(same, some(23)), lay(far, resized(12))), ["moved", 12]);
  assert.equal((await run(lay(same, some(23)), lay(far, resized(13))))[0], "listed");
  // The border and the holes moved together, but the plate between them kept two corners where they were.
  const inside = (to, end) => [...lay(to, some(12)), outline(1, [5, 5], [end, 5], [end, 58], [5, 58])], near = ([x, y]) => [x + 2, y + 1];
  assert.equal((await run(inside(same, 95), inside(near, 98)))[0], "listed");
  // A round plate became larger, and its holes moved together with its center.
  const round = (to, r) => [circle(...to([50, 30]), r), ...some(12).map(([x, y, q]) => circle(...to([30 + x / 3, 15 + y / 2]), q / 3))];
  assert.equal((await run(round(same, 40), round(near, 43)))[0], "listed");
  assert.deepEqual(await run(round(same, 40), round(near, 40)), ["moved", 0]);
  // Its middle is that of the plate, not of the holes in it.
  const { registration } = (await compare(dxf(round(same, 40)), dxf(round(([x, y]) => [-y, x], 40)), noCad)).report;
  assert.deepEqual([registration.translation_mm, registration.rotation_deg], [[-80, 20, 0], 90]);
  // A pattern looks the same when it is turned or mirrored. That is only said when it explains all, or clearly more.
  const pattern = [10, 30, 50, 70, 90].flatMap((x) => [10, 20, 30, 40, 50].map((y) => [x, y, 2]));
  assert.deepEqual(await run(lay(same, pattern), lay(far, pattern)), ["moved", 0]);
  const [left, right, extra] = [[15, 25, 1], [85, 25, 1], [44, 26, 3]];
  assert.equal((await run(lay(same, [...pattern, left]), lay(far, [...pattern, right, extra])))[0], "moved");
  assert.equal((await run(lay(same, [...pattern, left]), lay(far, [...pattern, right])))[0].split(" and ")[0], "left to right");
  // Blocks go with the sheet, with the arcs in them.
  const part = ["PART", [0, 0], [["ARC", 8, "0", 10, 0, 20, 0, 40, 3, 50, 10, 51, 80], line(0, 0, 4, 1)]];
  const placed = (to, ...more) => withBlocks([part], [...lay(to, some(11)), put("PART", ...to([40, 30]), ...more)]);
  assert.deepEqual(await run(placed(same), placed(far)), ["moved", 0]);
  assert.deepEqual(await run(placed(same), placed(flip, 41, 1, 42, -1)), ["top to bottom and moved 60 mm", 1]);
});

test("a drawing is read in the unit that it names, also in micrometers", async () => {
  const inUnit = (unit, entities) => {
    const { name, bytes } = dxf(entities);
    return file(name, ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", unit, "0", "ENDSEC", new TextDecoder().decode(bytes)].join("\n"));
  };
  const drawn = (unit, scale, edit = 0) => {
    const at = (v) => +(v / scale).toPrecision(12), cut = ([x, y]) => outline(1, ...[[x, y], [x + 0.02, y], [x + 0.02, y + 0.1], [x, y + 0.1]].map((p) => p.map(at)));
    return inUnit(unit, [cut([0, 0]), cut([0.15 + edit, 0]), cut([0.3, 0]), circle(at(0.2), at(0.3), at(0.05))]);
  };
  const rows = async (...pair) => (await compare(...pair, noCad)).report.changes.map((c) => [c.name, c.field, c.before, c.after]);
  for (const [unit, scale] of [[1, 25.4], [2, 304.8], [5, 10], [6, 1000], [9, 0.0254], [10, 914.4], [13, 0.001], [14, 100]]) {
    assert.deepEqual(await rows(drawn(4, 1), drawn(unit, scale)), []);
    assert.deepEqual(await rows(drawn(unit, scale), drawn(unit, scale, 0.01)), [["LWPOLYLINE 30", "center (mm)", "0.16, 0.05", "0.17, 0.05"]]);
  }
  for (const [unit, name] of [[3, "miles"], [7, "kilometers"], [8, "microinches"], [11, "angstroms"], [12, "nanometers"]])
    await assert.rejects(rows(drawn(unit, 1), drawn(4, 1)), (error) => error.message === `The drawing is in ${name}. Export it in millimeters or micrometers.`);
  await assert.rejects(rows(drawn(99, 1), drawn(4, 1)), /Unsupported DXF units/);
  // An arc that does not touch its edges smoothly is no rounded corner, however small it is.
  const at = (v) => +(v / 0.001).toPrecision(12), cut = (bulge) => inUnit(13, [bent(1, [at(0), at(0)], [at(0.018), at(0), bulge], [at(0.02), at(0.002)], [at(0.02), at(0.03)], [at(0), at(0.03)])]);
  const [[, field, before, after]] = await rows(cut(Math.tan(Math.PI / 8)), cut(0.3));
  assert.deepEqual([field, before, after], ["outline", "4 corners", "5 corners: 2 corners added, 1 corner removed"]);
  // Rounding to whole micrometers is listed. Rounding to thousandths of one is no difference.
  const holes = (digits) => inUnit(13, Array.from({ length: 12 }, (_, i) => circle(...[60, 40, 5].map((v, k) => (v + 37.1234567 * i + k * Math.sqrt(i + 2)).toFixed(digits)))));
  assert.equal(new Set((await rows(holes(3), holes(0))).map(([name]) => name)).size, 12);
  const { changes, remarks } = (await compare(holes(6), holes(3), noCad)).report;
  assert.deepEqual([changes, remarks], [[], undefined]);
});

test("a drawing with fewer decimals has no edits, and an edit does not hide behind them", async () => {
  // Numbers without an end, of every kind of shape, and a block and a text
  const wild = (n) => 7 + ((n * 61.803398875) % 90), long = (v) => v.toFixed(8), brief = (digits) => (v) => v.toFixed(digits);
  // The places are shown one way, and after an edit, and the sizes another way.
  const plan = (show, edit = (i, p) => p, size = show) => {
    const spot = (code, i, dx = 0, dy = 0) => { const [x, y] = edit(i, [wild(i) + dx, wild(3 * i + 1) + dy]); return [code, show(x), code + 10, show(y)]; };
    const shapes = Array.from({ length: 24 }, (_, i) => [
      () => ["CIRCLE", 8, "0", ...spot(10, i), 40, size(1 + wild(i) / 40)],
      () => ["LINE", 8, "0", ...spot(10, i), ...spot(11, i, 5.1234567, 3.7654321)],
      () => ["LWPOLYLINE", 8, "0", 90, 4, 70, 1, ...spot(10, i), 42, size(0.41421356), ...spot(10, i, 6.0123456), ...spot(10, i, 6.0123456, 4.3210987), ...spot(10, i, 0, 4.3210987)],
      () => ["ARC", 8, "0", ...spot(10, i), 40, size(2 + wild(i) / 30), 50, size(wild(i)), 51, size(100 + wild(i))],
    ][i % 4]());
    const text = ["TEXT", 8, "0", 10, size(5.5555555), 20, size(6.6666666), 40, size(2.5), 1, "A"];
    return withBlocks([["PART", [0, 0], [circle(size(1.2345678), size(2.3456789), size(0.7654321))]]], [...shapes, put("PART", size(33.3333333), size(44.4444444)), text]);
  };
  const run = async (a, b) => (await compare(a, b, noCad)).report;
  const sentence = (side, n) => new RegExp(`^The ${side} file has fewer decimals\\. ${n} shapes differ only by that, up to 0\\.00\\d+ mm, and are not listed\\.`);
  for (const [a, b, side] of [[plan(long), plan(brief(3)), "new"], [plan(brief(3)), plan(long), "old"]]) {
    const { changes, remarks } = await run(a, b);
    assert.deepEqual([changes, remarks.map((r) => [r.kind, r.differs])], [[], [["fewer_decimals", true], ["left_out", false]]]);
    assert.match(remarks[0].text, sentence(side, 25));
  }
  // One circle moved by 0.002 mm, a corner by 0.3 mm. They are listed with the numbers of the files, and nothing else is.
  const moved = (i, [x, y]) => (i === 4 ? [x + 0.002, y] : i === 6 ? [x + 0.3, y] : [x, y]);
  const { changes, remarks } = await run(plan(long), plan(brief(3), moved)), at = [wild(4), wild(13)];
  assert.deepEqual(changes.map((c) => [c.name, c.field]), [["CIRCLE 33", "center (mm)"], ["LWPOLYLINE 35", "center (mm)"]]);
  assert.deepEqual([changes[0].before, changes[0].after], [at.map((v) => String(+v.toFixed(8))).join(", "), `${+(at[0] + 0.002).toFixed(3)}, ${+at[1].toFixed(3)}`]);
  assert.match(remarks[0].text, sentence("new", 23));
  // Edits that a file with more decimals can hold: a drawing that moved, was stretched or turned a little, and a few shapes
  const tiny = [([x, y]) => [x + 0.0003, y], ([x, y]) => [x * 1.000004, y * 1.000004], ([x, y]) => [x - y * 4e-6, y + x * 4e-6]];
  const round = (i, p) => p.map((v) => +v.toFixed(3));
  for (const edit of [...tiny.map((move) => (i, p) => move(round(i, p))), ...[(v, n) => v + 0.0001 * (1 + (n % 4)), (v, n) => v + 0.0004 * Math.sin(1 + n * v)].map((own) => (i, p) => (i < 9 ? round(i, p).map((v, k) => own(v, i + k)) : round(i, p)))]) {
    const report = await run(plan(brief(3)), plan(long, edit, brief(3)));
    assert.ok((report.changes.length >= 5 || report.registration) && !report.remarks?.some((r) => r.kind === "fewer_decimals"));
  }
  // A rounded bulge, angle or scale takes a point far away, so such a shape is listed and the others are not.
  const many = (show) => Array.from({ length: 12 }, (_, i) => circle(show(wild(i)), show(wild(i + 20)), show(1 + wild(i) / 40)));
  const wide = (...bulges) => [long, brief(3)].map((show) => dxf([...many(show), bent(1, [0, 0, show(bulges.at(show === long ? 0 : -1))], [1414, 0], [1414, 900], [0, 900])]));
  const scaled = [long, brief(3)].map((show) => withBlocks([["ARM", [0, 0], [circle(800, 0, 5)]]], [...many(show), put("ARM", 10, 10, 41, show(1.00049), 42, show(1.00049))]));
  const turned = [long, brief(3)].map((show) => dxf([...many(show), ["ARC", 8, "0", 10, 0, 20, 0, 40, 1500, 50, show(10.00049), 51, show(80)]]));
  for (const [pair, name, field] of [[wide(0.4142136), "LWPOLYLINE 3b", /^arc after point 1/], [wide(0.4142, 0.4139), "LWPOLYLINE 3b", /^arc after point 1/], [wide(0.10049), "LWPOLYLINE 3b", /^arc after point 1/], [scaled, "ARM 3b", /^place/], [turned, "ARC 3b", /^arc/]]) {
    const { changes, remarks } = await run(...pair);
    assert.ok(changes.length && changes.every((c) => c.name === name && (field.test(c.field) || c.field === "outline")), JSON.stringify(changes));
    assert.match(remarks[0].text, sentence("new", "1[12]"));
  }
  // What was rounded can be a radius alone, or the scale of a block that holds only a text.
  const radii = await run(...[long, brief(3)].map((show) => dxf(Array.from({ length: 12 }, (_, i) => circle(20 * i, 5, show(1 + wild(i) / 40))))));
  assert.match(radii.remarks[0].text, /\d+ shapes differ only by that, up to 0\.000[1-5]\d* mm/);
  const label = await run(...[long, brief(3)].map((show) => withBlocks([["TAG", [0, 0], [["TEXT", 8, "0", 10, 800, 20, 0, 40, 3, 1, "A"]]]], [...many(show), put("TAG", 10, 10, 41, show(1.00049), 42, show(1.00049))])));
  assert.equal(label.remarks[1].text, "Left out: 1 text. 1 text differs.");
  // Too few numbers to be sure, cut off and not rounded, and two decimals
  const small = (show) => [outline(1, ...corners), circle(show(15.12345678), show(30.87654321))];
  assert.equal((await run(dxf(small(long)), dxf(small(brief(3))))).changes.length, 1);
  assert.ok((await run(plan(long), plan((v) => (Math.trunc(v * 1000) / 1000).toFixed(3)))).changes.length > 5);
  assert.ok((await run(plan(long), plan(brief(2)))).changes.length > 20);
});

test("a DXF block is compared by the geometry that it places", async () => {
  const port = (r = 4) => ["PORT", [0, 0], [circle(0, 0, r), line(-9, 0, 9, 0)]];
  const same = async (a, b) => assert.deepEqual(await drawn(a, b), []);
  assert.deepEqual(await drawn(withBlocks([port()], [frame, put("Port", 50, 30)]), withBlocks([port()], [frame, put("PORT", 60, 30)])), [
    ["PORT 30", "place (mm)", "50, 30", "60, 30"],
  ]);
  // Only the definition changed. The block is placed twice.
  const two = [frame, put("PORT", 20, 30), put("PORT", 60, 30)];
  assert.deepEqual(await drawn(withBlocks([port()], two), withBlocks([port(6)], two)),
    [["PORT (2 places), CIRCLE 1000", "radius (mm)", "4", "6"]]);
  // Drawn directly it is the same, whatever the handles, and a block that is not placed does not count.
  await same(withBlocks([port()], [frame, put("PORT", 50, 30)]), [frame, line(41, 30, 59, 30), circle(50, 30)]);
  await same(withBlocks([port(), ["SPARE", [0, 0], [["REGION"]]]], two, 0x900), withBlocks([port()], two));

  // One of each shape. The base point lands on the insertion point.
  const half = Math.tan(Math.PI / 4);
  const all = ["ALL", [1, 2], [line(1, 2, 11, 2), circle(5, 6, 2), ["ARC", 8, "0", 10, 1, 20, 2, 40, 3, 50, 0, 51, 90],
    bent(0, [1, 2, half], [5, 2], [5, 8]), spline([[1, 2], [4, 9], [8, 2], [11, 4]])]];
  const placed = (...more) => withBlocks([all], [frame, put("ALL", 50, 30, ...more)]);
  const arcAt = (x, y, r, start, end) => ["ARC", 8, "0", 10, x, 20, y, 40, r, 50, start, 51, end];
  await same(placed(), [frame, line(50, 30, 60, 30), circle(54, 34, 2), arcAt(50, 30, 3, 0, 90),
    bent(0, [50, 30, half], [54, 30], [54, 36]), spline([[50, 30], [53, 37], [57, 30], [60, 32]])]);
  await same(placed(50, 90, 41, 2, 42, 2), [frame, line(50, 30, 50, 50), circle(42, 38, 4), arcAt(50, 30, 6, 90, 180),
    bent(0, [50, 30, half], [50, 38], [38, 38]), spline([[50, 30], [36, 36], [50, 44], [46, 50]])]);
  await same(placed(41, -1), [frame, line(50, 30, 40, 30), circle(46, 34, 2), arcAt(50, 30, 3, 90, 180),
    bent(0, [50, 30, -half], [46, 30], [46, 36]), spline([[50, 30], [47, 37], [43, 30], [40, 32]])]);
  // A block inside a mirrored one: its arc and the arc in its outline turn the other way.
  const inner = ["INNER", [0, 0], [["ARC", 8, "0", 10, 0, 20, 0, 40, 3, 50, 0, 51, 90], bent(0, [0, 0, half], [4, 0], [4, 6])]];
  await same(withBlocks([inner, ["OUTER", [0, 0], [put("INNER", 10, 0)]]], [frame, put("OUTER", 50, 30, 41, -1)]),
    [frame, arcAt(40, 30, 3, 90, 180), bent(0, [40, 30, -half], [36, 30], [36, 36])]);
  // In a drawing in inches, the base point and the steps of a grid are inches too.
  const inches = await compare(withBlocks([["HOLE", [1, 2], [circle(1, 2)]]], [put("HOLE", 3, 4, 70, 2, 44, 5)]), dxf([circle(76.2, 101.6, 101.6), circle(203.2, 101.6, 101.6)]), noCad, { ...defaults, base: "in" });
  assert.deepEqual(inches.report.changes, []);
  // A grid is turned with the block, but its steps are not scaled.
  const holes = (...points) => points.map(([x, y]) => circle(x, y, 8));
  await same(withBlocks([port()], [put("PORT", 50, 30, 41, 2, 42, 2, 50, 90, 70, 2, 71, 2, 44, 20, 45, 10)]),
    [...holes([50, 30], [50, 50], [40, 30], [40, 50]), ...[[50, 30], [50, 50], [40, 30], [40, 50]].map(([x, y]) => line(x, y - 18, x, y + 18))]);
  await same(withBlocks([port()], [put("PORT", 50, 30, 70, 0, 71, 0)]), [circle(50, 30), line(41, 30, 59, 30)]);
  // The directions at the ends of a curve through fit points turn too.
  const fit = (u, v, ...points) => ["SPLINE", 8, "0", 70, 0, 71, 3, 74, points.length, 12, u, 22, v, ...points.flatMap(([x, y]) => [11, x, 21, y])];
  await same(withBlocks([["FIT", [0, 0], [fit(1, 0, [0, 0], [9, 4], [12, 1])]]], [put("FIT", 50, 30, 50, 90)]), [fit(0, 1, [50, 30], [46, 39], [49, 42])]);
  // Blocks in blocks. Layer 0 inside a block is the layer that it is placed on.
  const nested = [["HOLE", [0, 0], [circle(3, 0, 2), circle(9, 0, 2, "drill")]], ["PAIR", [0, 0], [put("HOLE", 10, 0, 50, 90)]]];
  const deep = [frame, ["INSERT", 8, "cut", 2, "PAIR", 10, 50, 20, 30, 50, 180]];
  await same(withBlocks(nested, deep), [frame, circle(40, 27, 2, "cut"), circle(40, 21, 2, "drill")]);
  const drill = [[nested[0][0], [0, 0], [circle(3, 0, 2), circle(9, 0, 3, "drill")]], nested[1]];
  assert.deepEqual(await drawn(withBlocks(nested, deep), withBlocks(drill, deep)),
    [["PAIR (1 place), HOLE 1010, CIRCLE 1001", "radius (mm)", "2", "3"]]);
});

test("a DXF block that moved, changed, came or went is one row", async () => {
  const lid = (...list) => ["LID", [0, 0], [outline(1, [0, 0], [30, 0], [30, 20], [0, 20]), circle(5, 5, 2), circle(25, 5, 2), ...list]];
  const at = (x, y, ...more) => put("LID", x, y, ...more), other = put("LID", 300, 300);
  const run = (a, b, first) => drawn(withBlocks([a[0]], a[1]), withBlocks([b[0]], b[1], first));
  const place = (h, from, to) => ["LID " + h, "place (mm)", from, to];
  // Moved, turned, mirrored and repeated in a grid
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [lid(), [frame, at(900, 30)]]), [place(30, "50, 30", "900, 30")]);
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [lid(), [frame, at(50, 30, 50, 90)]]), [place(30, "50, 30, turned 0°", "50, 30, turned 90°")]);
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [lid(), [frame, at(50, 30, 41, -1)]]), [place(30, "50, 30, scaled 1", "50, 30, scaled -1 × 1")]);
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [lid(), [frame, at(50, 30, 70, 2, 44, 60)]]), [place(30, "50, 30, once", "50, 30, 2 × 1 every 60, 0")]);
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [lid(), [frame, at(50, 30).with(2, "cut")]]), [["LID 30", "layer", "0", "cut"]]);
  // With other handles a short move is still one, and a long one came and went.
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [lid(), [at(55, 30), frame]], 0x900), [place(900, "50, 30", "55, 30")]);
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [lid(), [at(900, 30), frame]], 0x900), [["LID 30", "removed"], ["LID 900", "added"]]);
  // A step as long as the distance between the holes puts one hole on the old place of the other.
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [lid(), [frame, at(70, 30)]]), [place(30, "50, 30", "70, 30")]);
  // Two that touch share an edge. Only one of them moved.
  assert.deepEqual(await run([lid(), [frame, at(50, 30), at(80, 30)]], [lid(), [frame, at(50, 90), at(80, 30)]]), [place(30, "50, 30", "50, 90")]);

  // The definition changed, in every place, and one of the places moved too.
  const edited = lid(circle(15, 10), circle(15, 15), circle(9, 15), circle(21, 15));
  const definition = ["LID (2 places)", "definition", "3 entities", "7 entities: added CIRCLE 1003 + CIRCLE 1004 + CIRCLE 1005 and 1 more"];
  assert.deepEqual(await run([lid(), [frame, at(50, 30), other]], [edited, [frame, at(50, 30), other]]), [definition]);
  assert.deepEqual(await run([lid(), [frame, at(50, 30), other]], [edited, [frame, at(60, 30), other]]), [place(30, "50, 30", "60, 30"), definition]);
  // The same name on another block is not the same block, and the same block can get another name.
  const valve = ["LID", [0, 0], [line(0, 0, 9, 9)]];
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [valve, [frame, at(50, 30)]]), [["LID 30", "removed"], ["LID 30", "added"]]);
  const renamed = ["*U7", ...lid().slice(1)];
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [renamed, [frame, put("*U7", 60, 30)]]), [["*U7 30", "place (mm)", "50, 30", "60, 30"]]);
  // Drawn directly at the old place, the block did not move.
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [lid(), [frame, at(300, 30), outline(1, [50, 30], [80, 30], [80, 50], [50, 50]), circle(55, 35, 2), circle(75, 35, 2)]]),
    [["LID 30", "added"]]);

  // The other way round: the block now stands where the same was drawn directly, and nothing stands at its old place.
  const direct = [outline(1, [50, 30], [80, 30], [80, 50], [50, 50]), circle(55, 35, 2), circle(75, 35, 2)];
  assert.deepEqual(await run([lid(), [at(300, 30), frame, ...direct]], [lid(), [at(50, 30), frame]]), [["LID 2f", "removed"]]);
  // Drawn directly with one hole moved, the rest of the block is still there.
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [lid(), [frame, ...direct.with(1, circle(56, 35, 2))]]), [["CIRCLE 31", "center (mm)", "55, 35", "56, 35"]]);
  // Another block near the old one is not that block, however alike its entities are.
  const [one, two] = [["ONE", [0, 0], [circle(0, 0)]], ["TWO", [0, 0], [circle(0, 0), circle(40, 0, 1)]]];
  const kept = async (a, b) => (await compare(a, b, noCad)).report.changes.map((c) => [c.name, c.evidence.entities.map((e) => e.category).join()]);
  assert.deepEqual(await kept(withBlocks([one], [frame, put("ONE", 50, 30)]), withBlocks([two], [frame, put("TWO", 51, 30)])),
    [["ONE 30", "removed"], ["TWO 30", "added,added"]]);
  assert.deepEqual((await drawn([frame, circle(50, 30)], withBlocks([two], [frame, put("TWO", 51, 30)]))).map((row) => row.slice(0, 2)),
    [["CIRCLE 30", "removed"], ["TWO 30", "added"]]);
  // A hole went, and the block moved so that another one stands in its old place.
  const [name, base, list] = lid(), less = [name, base, list.slice(0, 2)];
  assert.deepEqual(await run([lid(), [frame, at(50, 30)]], [less, [frame, at(70, 30)]]),
    [place(30, "50, 30", "70, 30"), ["LID (1 place)", "definition", "3 entities", "2 entities: removed CIRCLE 1002"]]);
  // Blocks in a block, each in a grid
  const plates = [["HOLE", [0, 0], [circle(0, 0, 2)]], ["PLATE", [0, 0], [line(0, 0, 0, 9), put("HOLE", 5, 5, 70, 2, 44, 10)]]];
  const grid = (x, first) => withBlocks(plates, [frame, put("PLATE", x, 200, 70, 2, 44, 300)], first);
  assert.deepEqual(await drawn(grid(0), grid(50)), [["PLATE 30", "place (mm)", "0, 200", "50, 200"]]);
  // Two lines with two ends, and four holes that moved by more than their size, with other handles
  assert.deepEqual(await kept(grid(0), grid(5, 0x900)), [["PLATE 901", Array(8).fill("property_changed").join()]]);
  // A round block looks the same when it is turned, and so does the hole in the middle of another.
  const turned = async (...list) => (await compare(...[0, 90].map((angle) => withBlocks([["R", [0, 0], list]], [frame, put("R", 50, 30, 50, angle)])), noCad)).report.changes;
  assert.deepEqual(await turned(circle(0, 0)), []);
  assert.deepEqual((await turned(circle(0, 0), line(0, 0, 9, 0))).map((c) => c.occ), [{ base: [2], head: [2] }]);

  // The report keeps every entity, and the drawing marks those that changed.
  const { report, scene } = await compare(withBlocks([lid()], [frame, at(50, 30), other]), withBlocks([edited], [frame, at(60, 30), other]), noCad);
  assert.deepEqual(report.counts, { property_changed: 2 });
  assert.deepEqual(report.changes.map((c) => [c.level, c.occ.base.length, c.occ.head.length, c.evidence.entities.length]), [["block", 3, 3, 6], ["block", 0, 8, 4]]);
  assert.deepEqual(report.changes[0].evidence.entities.at(-1), { name: "LID 30, CIRCLE 1002", category: "property_changed", field: "center (mm)", before: "75, 35", after: "85, 35" });
  assert.deepEqual(scene.head.map((o) => o.s), [undefined, ...Array(3).fill("property_changed"), ...Array(3).fill(undefined), ...Array(8).fill("added")]);
  assert.ok(changeRows(report, scene).every((row) => row.placements === 1));
});

test("a policy sees what was added to a DXF block or removed from it", () => {
  const folder = mkdtempSync(join(tmpdir(), "datum-policy-"));
  const holes = (...x) => [["PLATE", [0, 0], [outline(1, [0, 0], [40, 0], [40, 20], [0, 20]), ...x.map((x) => circle(x, 9, 2))]]];
  const at = (...more) => [frame, put("PLATE", 50, 30, ...more)];
  const grid = (n) => withBlocks(holes(9), at(70, n, 44, 50));
  const exits = (a, b) => {
    const paths = [a, b].map(({ bytes }, i) => {
      writeFileSync(join(folder, i + ".dxf"), bytes);
      return join(folder, i + ".dxf");
    });
    return ["added", "removed", "property_changed", "geometry_modified"].filter((policy) =>
      spawnSync(process.execPath, ["--no-warnings", "scripts/review.mjs", ...paths], { env: { ...process.env, FAIL_ON: policy } }).status === 1);
  };
  try {
    const [two, one] = [withBlocks(holes(9, 30), at()), withBlocks(holes(9), at())];
    assert.deepEqual(exits(two, one), ["removed", "property_changed"]);
    assert.deepEqual(exits(one, two), ["added", "property_changed"]);
    assert.deepEqual(exits(grid(4), grid(3)), ["removed", "property_changed"]);
    assert.deepEqual(exits(one, withBlocks(holes(9), [frame, put("PLATE", 55, 30)])), ["property_changed"]);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

const degree = Math.PI / 180;
// An ellipse as DXF has it: half of its first axis, and how long the other one is next to that
const ellipse = (x, y, [u, v], ratio, from = 0, to = 360, ...more) =>
  ["ELLIPSE", 8, "0", 10, x, 20, y, 30, 0, 11, u, 21, v, 31, 0, 40, ratio, 41, from * degree, 42, to * degree, ...more];

test("a DXF ellipse has a center, a size, a direction and an arc", async () => {
  const flat = ellipse(50, 30, [5, 0], 0.6), row = async (a, b) => (await drawn([...plate, a], [...plate, b])).map(([name, ...rest]) => (assert.equal(name, "ELLIPSE 34"), rest));
  assert.deepEqual(await row(flat, ellipse(50, 30, [6, 0], 0.5)), [["size (mm)", "10 × 6", "12 × 6"]]);
  assert.deepEqual(await row(flat, ellipse(50, 32, [5, 0], 0.6)), [["center (mm)", "50, 30", "50, 32"]]);
  assert.deepEqual(await row(flat, ellipse(50, 30, [3, 4], 0.6)), [["turned (°)", "0", "53.130102"]]);
  assert.deepEqual(await row(flat, ellipse(50, 30, [0, 5], 0.6)), [["turned (°)", "0", "90"]]);
  // The side that was the shorter one stays the second number when it grows, and 179 degrees are 1 degree from 0.
  assert.deepEqual(await row(flat, ellipse(50, 30, [0, 6], 5 / 6)), [["size (mm)", "10 × 6", "10 × 12"]]);
  const at = (angle, ...more) => ellipse(50, 30, [5 * Math.cos(angle * degree), 5 * Math.sin(angle * degree)], 0.6, ...more);
  assert.deepEqual(await row(flat, at(179)), [["turned (°)", "0", "-1"]]);
  const half = at(30, 0, 90);
  assert.deepEqual(await row(half, at(30, 0, 100)), [["arc (°)", "0 – 90", "0 – 100"]]);
  assert.deepEqual(await row(half, at(30)), [["arc (°)", "0 – 90", undefined]]);
  // Other words for the same curve: from the other end of the axis, from the other axis, and from the back
  for (const same of [at(210, 180, 270), ellipse(50, 30, [-3 * Math.sin(30 * degree), 3 * Math.cos(30 * degree)], 5 / 3, -90, 0), at(30, 270, 360, 230, -1)])
    assert.deepEqual(await row(half, same), []);
  assert.deepEqual(await row(at(30), at(210)), []);
  // A round one has no direction, and 0.0001 mm is no edit.
  assert.deepEqual(await row(ellipse(50, 30, [5, 0], 1), ellipse(50, 30, [3, 4], 1)), []);
  assert.deepEqual(await row(flat, ellipse(50.00005, 30, [5.00005, 0], 0.6)), []);
  assert.deepEqual(await row(flat, ellipse(50, 30, [5.001, 0], 3 / 5.001)), [["size (mm)", "10 × 6", "10.002 × 6"]]);
  // It is drawn where it is: 10 wide and 6 high, and the arc of a quarter reaches one end of each axis.
  const across = async (e) => {
    const { positions } = (await compare(dxf([e]), dxf([e]), noCad)).scene.meshes[0], xs = positions.filter((_, i) => i % 3 === 0), ys = positions.filter((_, i) => i % 3 === 1);
    return [xs, ys].flatMap((list) => [Math.min(...list), Math.max(...list)]);
  };
  for (const [e, box] of [[flat, [45, 55, 27, 33]], [ellipse(50, 30, [5, 0], 0.6, 90, 180), [45, 50, 30, 33]]])
    (await across(e)).forEach((v, i) => assert.ok(Math.abs(v - box[i]) < 0.16, `${v} is not ${box[i]}`));
  // In a block it is stretched, turned and mirrored with it, and on a sheet it moves along.
  const inBlock = (...more) => withBlocks([["E", [0, 0], [at(30, 0, 90)]]], [frame, put("E", 0, 0, ...more)]);
  const [cos, sin] = [Math.cos(30 * degree), Math.sin(30 * degree)], wide = [[10 * cos, 5 * sin], [-6 * sin, 3 * cos]];
  const points = [0, 45, 90].map((t) => wide[0].map((v, k) => [100, 30][k] + v * Math.cos(t * degree) + wide[1][k] * Math.sin(t * degree)));
  const { items: [, stretched] } = { items: [...drawing(new TextDecoder().decode(inBlock(41, 2).bytes), "mm").items.values()] };
  const { axes: { size, turned }, start, span } = stretched.shape;
  points.forEach((p, i) => {
    const t = (start + (span * i) / 2) * degree, [a, b, w] = [size[0] / 2, size[1] / 2, turned * degree];
    const q = [100 + a * Math.cos(t) * Math.cos(w) - b * Math.sin(t) * Math.sin(w), 30 + a * Math.cos(t) * Math.sin(w) + b * Math.sin(t) * Math.cos(w)];
    if (i !== 1) assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-5, `${q} is not ${p}`);
  });
  assert.deepEqual(await drawn(inBlock(41, -1), [frame, ellipse(-50, 30, [-5 * cos, 5 * sin], 0.6, 270, 360)]), []);
  const many = (dx, dy) => [...Array.from({ length: 12 }, (_, i) => circle(dx + 20 * i, dy + ((7 * i * i) % 50), 2 + i / 10)), ellipse(dx + 300, dy, [5, 2], 0.6, 0, 200)];
  const moved = (await compare(dxf(many(0, 0)), dxf(many(500, -20)), noCad)).report;
  assert.deepEqual([moved.changes, moved.registration.translation_mm], [[], [500, -20, 0]]);
  // One without a size draws nothing, and one without a second axis is damaged. A tilted one is not flat.
  const report = async (e) => (await compare(dxf([...plate, e]), dxf([...plate, e]), noCad)).report;
  assert.equal((await report(ellipse(5, 5, [0, 0], 0))).remarks[0].text, "Left out: 1 single-point ellipse. The same in both files.");
  await assert.rejects(report(ellipse(5, 5, [5, 0], 0)), /Invalid DXF ellipse/);
  await assert.rejects(report(ellipse(5, 5, [5, 0], 0.5).with(14, 2)), /has a ELLIPSE outside it/);
});

test("a DXF block that is stretched in one direction has no circles", async () => {
  const wide = (...list) => withBlocks([["WIDE", [0, 0], list]], [frame, put("WIDE", 50, 30, 41, 2, 42, 1)]);
  const flat = [line(0, 0, 5, 5), outline(1, [0, 0], [4, 0], [4, 3]), spline([[0, 0], [4, 9], [8, 2], [11, 4]])];
  assert.deepEqual(await drawn(wide(...flat),
    [frame, line(50, 30, 60, 35), outline(1, [50, 30], [58, 30], [58, 33]), spline([[50, 30], [58, 39], [66, 32], [72, 34]])]), []);
  for (const round of [circle(0, 0), arc(0, 90), bent(1, [0, 0, 1], [4, 0], [4, 3])])
    await assert.rejects(drawn(wide(round), plate), new RegExp("makes an ellipse of its " + round[0]));
  // Turned by 45 degrees inside it, both sides grow alike and the right angle between them goes.
  const askew = withBlocks([["HOLE", [0, 0], [circle(0, 0)]], ["WIDE", [0, 0], [put("HOLE", 0, 0, 50, 45)]]], [frame, put("WIDE", 50, 30, 41, 2)]);
  await assert.rejects(drawn(askew, plate), /makes an ellipse of its CIRCLE/);
});

test("texts in a DXF block are left out with it, and a move of the block shows", async () => {
  const label = [["LABEL", [0, 0], [text("M6")]]];
  const at = (x, blocks = label) => withBlocks(blocks, [frame, put("LABEL", x, 30)]);
  const said = async (a, b) => {
    const { changes, remarks } = (await compare(a, b, noCad)).report;
    return [changes.length, remarks[0].text];
  };
  assert.deepEqual(await said(at(50), withBlocks(label, [put("LABEL", 50, 30), frame], 0x900)), [0, "Left out: 1 text. The same in both files."]);
  assert.deepEqual(await said(at(50), at(60)), [0, "Left out: 1 text. 1 text differs."]);
  for (const x of [50.0000001, 49.9999999]) assert.deepEqual(await said(at(50), at(x)), [0, "Left out: 1 text. The same in both files."]);
  assert.deepEqual(await said(at(50), at(50.01)), [0, "Left out: 1 text. 1 text differs."]);
  // A long text that is placed many times is kept once: 24,000 copies of this one do not fit in memory.
  const story = [["LABEL", [0, 0], [text("word ".repeat(20_000))]]];
  const often = () => withBlocks(story, [frame, ...Array(24_000).fill(put("LABEL", 0, 0))]);
  assert.deepEqual(await said(often(), often()), [0, "Left out: 24000 texts. The same in both files."]);
  assert.deepEqual(await said(at(50), at(50, [["LABEL", [0, 0], [text("M8")]]])), [0, "Left out: 1 text. 1 text differs."]);
});

test("a DXF block that cannot be placed is refused before it is expanded", async () => {
  const hole = ["HOLE", [0, 0], [circle(0, 0)]];
  const refuses = (blocks, entities, reason) => assert.rejects(drawn(withBlocks(blocks, entities), plate), reason);
  await refuses([], [frame, put("GONE", 0, 0)], /does not define/);
  await refuses([["A", [0, 0], [put("B", 0, 0)]], ["B", [0, 0], [put("A", 0, 0)]]], [frame, put("A", 0, 0)], /contains itself/);
  await refuses([[...hole, 70, 4]], [frame, put("HOLE", 0, 0)], /in another file/);
  await refuses([hole], [frame, put("HOLE", 0, 0, 41, 0)], /Invalid DXF block/);
  await refuses([["A", [0, 0], [[...circle(0, 0), 67, 1]]]], [frame, put("A", 0, 0)], /has a CIRCLE outside it/);
  await refuses([hole], [frame, put("HOLE", 0, 0, 230, 0.5)], /has a INSERT outside it/);
  await refuses([["A", [0, 0], [["REGION"]]]], [frame, put("A", 0, 0)], /Unsupported DXF entity REGION/);
  await refuses([["A", [0, 0], []]], [put("A", 0, 0)], /has no shapes/);
  await refuses([[...hole, 30, 5]], [frame, put("HOLE", 0, 0)], /has a block outside it/);
  for (const n of [1.5, -2, "x"]) await refuses([hole], [frame, put("HOLE", 0, 0, 70, n)], /Invalid DXF block|invalid numeric/);
  // 71 by 71 holes are too many, and 70 by 71 are not. The first is not even read.
  await refuses([["HOLE", [0, 0], [circle(0, 0, "x")]]], [put("HOLE", 0, 0, 70, 71, 71, 71, 44, 9, 45, 9)], /at most 5,000 entities/);
  assert.deepEqual(await drawn(...[0, 0].map(() => withBlocks([hole], [put("HOLE", 0, 0, 70, 70, 71, 71, 44, 9, 45, 9)]))), []);
  // Ten in ten in ten and so on, with circles, texts or nothing at the end.
  for (const end of [[circle(0, 0)], [text("A")], []]) {
    const tower = Array.from({ length: 12 }, (_, i) => ["B" + i, [0, 0], i ? Array(10).fill(put("B" + (i - 1), 0, 0)) : end]);
    const start = performance.now();
    await refuses(tower, [frame, put("B11", 0, 0)], /at most 5,000 entities/);
    assert.ok(performance.now() - start < 2000);
  }
  // Blocks inside each other: 20 are read, and 2,000 do not overflow the stack.
  const chain = (n) => Array.from({ length: n }, (_, i) => ["B" + i, [0, 0], [i ? put("B" + (i - 1), 1, 0) : circle(0, 0)]]);
  const inside = (n) => withBlocks(chain(n), [frame, put("B" + (n - 1), 0, 0)]);
  assert.deepEqual(await drawn(inside(20), inside(20)), []);
  for (const n of [21, 2000]) await assert.rejects(drawn(inside(n), plate), /at most 20 blocks inside each other/);
  // The other way round, the shallow blocks are counted first.
  await refuses(chain(21), [frame, ...chain(21).map((_, i) => put("B" + i, 0, 0))], /at most 20 blocks inside each other/);
  // Each entity repeats these names.
  const long = "x".repeat(501);
  await refuses([[long, [0, 0], [circle(0, 0)]]], [frame, put(long, 0, 0)], /name is too long/);
  await refuses([hole], [frame, put("HOLE", 0, 0).with(2, long)], /name is too long/);
  // More entities than a drawing can place are not kept, and matter only where the block is placed.
  const many = [["MANY", [0, 0], Array(50_001).fill(text("A"))]];
  await refuses(many, [frame, put("MANY", 0, 0)], /at most 50,000 entities and 325,000 polyline corners in its blocks/);
  assert.deepEqual(await drawn(withBlocks(many, [frame]), [frame]), []);
  const texts = [["T", [0, 0], Array(500).fill(text("A"))]];
  await refuses(texts, [frame, ...Array(200).fill(put("T", 0, 0))], /at most 5,000 entities/);
});

test("a small DXF file cannot cost minutes or all the memory", async () => {
  const often = put("A", 0, 0, 70, 30, 71, 30, 44, 20, 45, 20), many = (n, ...codes) => Array(n).fill(codes).flat();
  const placed = (list, ...more) => withBlocks([["A", [0, 0], [list]]], [[...often, ...more]]);
  const text = ({ bytes }) => new TextDecoder().decode(bytes);
  for (const [made, reason] of [
    [placed(["MESH", ...many(1e5, 10, 0)]), /Unsupported DXF entity MESH/],
    [placed([...line(0, 0, 9, 0), ...many(1e5, 30, 0)])],
    [placed([...circle(0, 0), ...many(1e5, 50, 0)], 41, 2), /stretched in one direction/],
    [placed(["SPLINE", 8, "0", 71, 3, 11, 0, 21, 0, 11, 5, 21, 5, ...many(1e5, 12, 1, 22, 1)])],
    [placed(["SPLINE", 8, "0", 71, 3, ...many(9000, 40, 0), ...many(4, 40, 1),
      ...Array.from({ length: 9000 }, (_, i) => [10, i % 7, 20, i % 5]).flat()]), /too complex/],
    [placed(["LINE", 8, "0", 10, "0".repeat(1e6), 20, 0, 11, 1, 21, 1]), /invalid numeric value/],
  ]) {
    const cpu = () => process.cpuUsage().user / 1e6, start = cpu(), read = () => drawing(text(made), "mm");
    if (reason) assert.throws(read, reason);
    else assert.equal(read().items.size, 900);
    assert.ok(cpu() - start < 4, (reason ?? "a drawing") + " took " + (cpu() - start) + " s");
  }
  // One long style for many dimensions, and a long text in many places
  const style = ["0", "SECTION", "2", "TABLES", "0", "DIMSTYLE", "2", "ISO-25", "3", "y".repeat(2e6), "0", "ENDSEC", ""].join("\n");
  const styled = () => file("plate.dxf", style + text(dxf([...plate, ...Array(3000).fill(dimension("9"))])));
  const noted = () => withBlocks([["A", [0, 0], [circle(0, 0), ["TEXT", 8, "0", 1, "y".repeat(2e6)]]]], [often]);
  for (const make of [styled, noted]) assert.deepEqual(await drawn(make(), make()), []);
  // An unused block with more corners than a drawing can show is not kept.
  const outlines = Array(40).fill(oldStyle(0, Array.from({ length: 10_000 }, (_, i) => [i, i % 2]))).flat();
  assert.deepEqual(await drawn(withBlocks([["A", [0, 0], outlines]], [frame]), [frame]), []);
  await assert.rejects(drawn(withBlocks([["A", [0, 0], outlines]], [put("A", 0, 0)]), plate), /325,000 polyline corners/);
});

test("a DXF block is defined once, before it is used", async () => {
  const hole = ["HOLE", [0, 0], [circle(0, 0)]];
  await assert.rejects(drawn(withBlocks([hole, ["hole", [0, 0], [circle(9, 9)]]], [frame]), plate), /defines a DXF block twice/);
  const [blocks, entities] = new TextDecoder().decode(withBlocks([hole], [frame, put("HOLE", 50, 30)]).bytes).split(/(?<=ENDSEC\n)/);
  const late = entities.replace("0\nEOF", "") + blocks + "0\nEOF";
  await assert.rejects(drawn(file("plate.dxf", late), plate), /has its blocks after the entities that use them/);
});

test("a DXF polyline with one corner is left out", async () => {
  const point = (x) => ["LWPOLYLINE", 8, "0", 90, 1, 70, 1, 10, x, 20, 3];
  const said = async (...pair) => {
    const { changes, remarks } = (await compare(...pair.map((p) => Array.isArray(p) ? dxf(p) : p), noCad)).report;
    assert.deepEqual(changes, []);
    return remarks[0].text;
  };
  assert.equal(await said([...plate, point(5)], [...plate, point("5.0")]), "Left out: 1 single-point polyline. The same in both files.");
  assert.equal(await said([...plate, point(5), point(7)], [...plate, point(5), point(8)]), "Left out: 2 single-point polylines. 1 single-point polyline differs.");
  assert.equal(await said([...plate, point(5)], [...plate, ...oldStyle(1, [[5, 3]])]), "Left out: 1 single-point polyline. The same in both files.");
  const inBlock = (x) => withBlocks([["P", [0, 0], [point(5)]]], [...plate, put("P", x, 0)]);
  assert.match(await said(inBlock(0), inBlock(9)), /1 single-point polyline differs/);
  await assert.rejects(drawn([point(5)], plate), /has only single-point polylines/);
  // Corners that are not in the count would be lost without a word.
  for (const n of [1, 3, 5]) await assert.rejects(drawn([outline(1, ...corners).with(4, n)], plate), /Invalid polyline length/);
});

// The form before LWPOLYLINE: each corner is an entity. The handles do not matter, and the first point is a dummy.
const oldStyle = (closed, list, { flags = 0, more = [], corner = [], end = [["SEQEND"]] } = {}) =>
  [["POLYLINE", 8, "0", 66, 1, 70, closed + flags, 10, 0, 20, 0, 30, 0, ...more],
    ...list.map(([x, y, bulge]) => ["VERTEX", 8, "0", 10, x, 20, y, 30, 0, ...(bulge ? [42, bulge] : []), ...corner]), ...end];

test("an old-style DXF polyline is the outline that it draws", async () => {
  const same = async (a, b) => assert.deepEqual(await drawn(a, b), []);
  const arcs = [[4, 0], [96, 0, quarter], [100, 4], [100, 60, -0.3], [0, 60], [0, 4, quarter]];
  for (const closed of [0, 1])
    for (const list of [corners, arcs])
      await same([...oldStyle(closed, list), circle(15, 30)], [bent(closed, ...list), circle(15, 30)]);
  // Bit 128 is about dashes. The name is the one in the file.
  await same([...oldStyle(1, corners, { flags: 128 })], [outline(1, ...corners)]);
  assert.deepEqual(await drawn([...oldStyle(1, corners)], [...oldStyle(1, corners.with(1, [110, 0]))]), [["POLYLINE 2f", "point 2 (mm)", "100, 0", "110, 0"]]);
  await same(withBlocks([["P", [0, 0], oldStyle(1, corners)]], [put("P", 5, 7)]), [outline(1, ...corners.map(([x, y]) => [x + 5, y + 7]))]);

  const refused = (list, reason) => assert.rejects(drawn(list, plate), reason);
  // 3D, meshes and fitted curves, for the whole or for one corner, and widths
  for (const flags of [2, 4, 8, 16, 64]) await refused(oldStyle(1, corners, { flags }), /^Error: Unsupported DXF entity POLYLINE in 3D, with a width/);
  for (const flag of [1, 8, 16, 32, 128]) await refused(oldStyle(1, corners, { corner: [70, flag] }), /Unsupported DXF entity POLYLINE/);
  await refused(oldStyle(1, corners, { more: [40, 2] }), /Unsupported DXF entity POLYLINE/);
  await refused(oldStyle(1, corners, { corner: [41, 2] }), /Unsupported DXF entity POLYLINE/);
  await refused(oldStyle(1, corners).with(2, ["VERTEX", 8, "0", 10, 100, 20, 0, 30, 5]), /has a POLYLINE outside it/);
  await refused(oldStyle(1, corners, { more: [39, 5] }), /has a POLYLINE outside it/);
  // Real drawings hold such heights and directions. They are flat.
  await same([...oldStyle(1, corners, { corner: [30, -0.0003915553], more: [210, 0, 220, 5.8e-7, 230, 0.9999999999998319] })], [outline(1, ...corners)]);
  await refused(oldStyle(1, corners, { corner: [30, 0.002] }), /has a POLYLINE outside it/);
  await refused(oldStyle(1, corners, { more: [210, 0, 220, 1e-5, 230, 1] }), /has a POLYLINE outside it/);
  // Damaged: without an end, without a coordinate, or with one corner
  for (const end of [[], [circle(1, 1)]]) await refused(oldStyle(1, corners, { end }), /Incomplete DXF polyline/);
  await refused([...oldStyle(1, corners), ["VERTEX", 10, 0, 20, 0]], /Unsupported DXF entity VERTEX/);
  await refused(oldStyle(1, corners).with(2, ["VERTEX", 8, "0", 10, 5]), /invalid numeric value/);
  await refused(oldStyle(1, []), /Invalid polyline length/);
  await refused(oldStyle(0, Array(20_000).fill([1, 1])), /Invalid polyline length/);
  // The corners of a block that is too large to keep are not kept either.
  const large = [["MANY", [0, 0], [...Array(50_001).fill(text("A")), ...oldStyle(1, corners)]]];
  assert.deepEqual(await drawn(withBlocks(large, [frame]), [frame]), []);
  // The last entity that is kept can be an outline, with its corners and its end.
  for (const before of [49_998, 49_999, 50_000]) {
    const full = [["MANY", [0, 0], [...Array(before).fill(text("A")), ...oldStyle(1, corners), ...oldStyle(1, corners)]]];
    assert.deepEqual(await drawn(withBlocks(full, [frame]), [frame]), []);
  }
  // Corners are not entities: six outlines with 54,000 of them together can be placed.
  const wavy = (y) => Array.from({ length: 9000 }, (_, i) => [i, y + (i % 2)]);
  const fine = () => withBlocks([["FINE", [0, 0], [0, 1, 2, 3, 4, 5].flatMap((y) => oldStyle(0, wavy(9 * y)))]], [put("FINE", 0, 0)]);
  await same(fine(), fine());
});

test("a DXF entity that was mirrored to the back of the sheet is where one sees it", async () => {
  const same = async (a, b) => assert.deepEqual(await drawn(a, b), []);
  const back = (entity, z = -1) => [...entity, 210, 0, 220, 0, 230, z];
  const arcAt = (x, y, r, start, end) => ["ARC", 8, "0", 10, x, 20, y, 40, r, 50, start, 51, end];
  const outlined = [[0, 0, 0.4], [10, 0], [10, 5]], flipped = [[0, 0, -0.4], [-10, 0], [-10, 5]];
  await same([back(circle(15, 30))], [circle(-15, 30)]);
  await same([back(arcAt(15, 30, 6, 0, 60))], [arcAt(-15, 30, 6, 120, 180)]);
  await same([back(bent(1, ...outlined))], [bent(1, ...flipped)]);
  await same([back(oldStyle(1, outlined)[0]), ...oldStyle(1, outlined).slice(1)], [bent(1, ...flipped)]);
  // The format gives lines and splines in the drawing itself.
  await same([back(line(1, 2, 3, 4)), back(spline(wave).toSpliced(3, 6))], [line(1, 2, 3, 4), spline(wave)]);
  // A block, with its turn and its grid. Twice on the back is the front.
  const blocks = [["K", [1, 0], [circle(5, 0, 2), arcAt(1, 0, 3, 0, 90)]], ["B", [0, 0], [back(circle(5, 0, 2))]]];
  await same(withBlocks(blocks, [back(put("K", 50, 30))]), [circle(-54, 30, 2), arcAt(-50, 30, 3, 90, 180)]);
  await same(withBlocks(blocks, [back(put("K", 50, 30, 50, 90))]), [circle(-50, 34, 2), arcAt(-50, 30, 3, 0, 90)]);
  await same(withBlocks(blocks, [back(put("B", 50, 30))]), [circle(-45, 30, 2)]);
  await same(withBlocks(blocks, [back(put("B", 50, 30, 70, 2, 44, 20))]), [circle(-45, 30, 2), circle(-65, 30, 2)]);
  assert.deepEqual(await drawn(withBlocks(blocks, [frame, back(put("K", 50, 30))]), withBlocks(blocks, [frame, back(put("K", 60, 30))])),
    [["K 30", "place (mm)", "-50, 30", "-60, 30"]]);
  for (const entity of [circle(1, 1), line(1, 1, 2, 2), outline(1, ...corners)])
    await assert.rejects(drawn([back(entity, 0.7)], plate), new RegExp("has a " + entity[0] + " outside it"));
  await assert.rejects(drawn([[...back(circle(1, 1)), 39, 2]], plate), /has a CIRCLE outside it/);
});

test("a stack of equal DXF lines takes about as long as separate ones", async () => {
  const time = async (at) => {
    const rows = (up) => Array.from({ length: 2000 }, (_, i) => line(at(i), up ? 0 : 10, at(i) + 10, up ? 10 : 0));
    const start = performance.now();
    assert.equal((await drawn(rows(true), rows(false))).length, 4000);
    return performance.now() - start;
  };
  const apart = await time((i) => 20 * i), stacked = await time(() => 0);
  assert.ok(stacked < 10 * apart, stacked + " ms against " + apart + " ms"); // it was 40 times
});

test("reads self-contained glTF and GLB, rejects external resources", async () => {
  const bin = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const doc = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, type: "VEC3", componentType: 5126, count: 3, min: [0, 0, 0], max: [1, 1, 0] }],
  };
  const text = JSON.stringify(doc),
    json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4));
  const words = (...n) => Buffer.from(new Uint32Array(n).buffer);
  const glb = Buffer.concat([
    words(0x46546c67, 2, json.length + bin.length + 28, json.length, 0x4e4f534a),
    json,
    words(bin.length, 0x004e4942),
    bin,
  ]);
  doc.buffers[0].uri = "data:application/octet-stream;base64," + bin.toString("base64");
  const { report, scene } = await compare(
    file("model.glb", new Uint8Array(glb)),
    file("model.gltf", JSON.stringify(doc)),
    noCad,
  );
  assert.equal(scene.meshes[0].positions[3], 1000);
  assert.deepEqual(report.counts, {});
  doc.buffers[0].uri = "https://example.invalid/mesh.bin";
  await assert.rejects(model(file("model.gltf", JSON.stringify(doc)), "mm", noCad), /External/);
});

test("tells a file outside the supported formats from a damaged one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "datum-"));
  const review = (old, next) => {
    const paths = [old, next].map(({ name, bytes }, i) => {
      const path = join(dir, i + name);
      writeFileSync(path, bytes);
      return path;
    });
    const { status, stdout, stderr } = spawnSync(process.execPath, ["--no-warnings", "scripts/review.mjs", ...paths], { encoding: "utf8" });
    return { status, stdout, stderr };
  };
  const gltf = (more) => JSON.stringify({ asset: { version: "2.0" }, ...more });
  const glb = (text) => {
    const json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4));
    return new Uint8Array(Buffer.concat([Buffer.from(new Uint32Array([0x46546c67, 2, json.length + 28, json.length, 0x4e4f534a]).buffer), json, new Uint8Array(8)]));
  };
  const dae = (tag) => `<?xml version="1.0"?><COLLADA><${tag} id="a"></${tag}></COLLADA>`;
  const dxf = (type, ...fields) => ["0", "SECTION", "2", "ENTITIES", "0", type, "5", "A", ...fields, "0", "ENDSEC", "0", "EOF"].join("\n");
  const triangle = '<vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/><triangle v1="0" v2="1" v3="2"/>';
  const xml = (attributes, item = "") =>
    `<model ${attributes}><resources><object id="1">${triangle}</object></resources><build>${item}</build></model>`;
  const zip = (...models) => zipSync(Object.fromEntries(models.map((text, i) => [`3D/${i}.model`, strToU8(text)])), { level: 0 });
  const extended = xml('requiredextensions="p"'), external = xml("", '<item objectid="1" p:path="/3D/a.model"/>');
  const binary = new Uint8Array([...strToU8("AutoCAD Binary DXF\r\n"), 26, 0, 0, 0, 255, 254, 0, ...strToU8("EOF"), 0]);
  // One triangle that a morph target can bend.
  const morph = gltf({
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, targets: [{ POSITION: 0 }] }] }],
    buffers: [{ byteLength: 36, uri: "data:application/octet-stream;base64," + Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer).toString("base64") }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, type: "VEC3", componentType: 5126, count: 3, min: [0, 0, 0], max: [1, 1, 0] }],
  });
  const flat = ["10", "0", "20", "0", "11", "1", "21", "1"];
  const xacro = '<robot name="r"><xacro:include filename="a"/><link name="a"/></robot>';
  const cut = (bytes) => bytes.slice(0, -5);
  try {
    for (const [name, bytes, reason] of [
      ["arm.xacro", xacro, /^Expand Xacro/],
      ["arm.urdf", '<robot name="r"><link name="${prefix}a"/></robot>', /^Expand Xacro/],
      ["arm.gltf", morph, /without morph targets/],
      ["arm.gltf", gltf({ buffers: [{ uri: "arm.bin" }] }), /^External assets/],
      // The file may call these optional. The page would still show another shape, or another place, than the file.
      ...["extensionsUsed", "extensionsRequired"].flatMap((list) => [
        ...["KHR_draco_mesh_compression", "EXT_mesh_gpu_instancing", "KHR_node_visibility", "CESIUM_RTC", "AGI_articulations", "MSFT_lod"]
          .map((name) => ["arm.glb", glb(gltf({ [list]: ["KHR_materials_unlit", name] })), new RegExp(`^Export the glTF without the extension ${name}\\.$`)]),
        ["arm.gltf", gltf({ [list]: ["ACME_[link](x)"] }), /^Export the glTF without extensions\. It uses one that is not supported, listed under extensionsUsed in the file\.$/],
      ]),
      ["arm.gltf", gltf({ extensions: { CESIUM_RTC: { center: [5, 0, 0] } } }), /CESIUM_RTC/],
      ["arm.gltf", gltf({ nodes: [{ extensions: { KHR_node_visibility: { visible: false } } }] }), /KHR_node_visibility/],
      ["arm.dae", dae("morph"), /^Export the DAE without morph targets/],
      ["arm.dae", dae("asset").replace("?>", "?><!DOCTYPE x>"), /^Export the DAE without a DOCTYPE/],
      ["arm.dae", dae("tristrips"), /^Export the DAE with triangles\. Its "tristrips"/],
      ["plate.dxf", dxf("REGION"), /^Unsupported DXF entity REGION\. /],
      ["plate.dxf", dxf("LINE", ...flat, "30", "5"), /^Use flat DXF/],
      ["plate.dxf", binary, /ASCII DXF/],
      ["plate.3mf", zip(extended), /needs an extension/],
      ["plate.3mf", zip(external), /^External 3MF/],
      ["plate.3mf", zip(xml(""), xml("")), /self-contained/],
    ]) {
      const whole = file(name, bytes);
      const is = (error) => error instanceof Unsupported && reason.test(error.message);
      await assert.rejects(compare(whole, whole, noCad), is, name + reason);
      const broken = file(name, cut(bytes));
      await assert.rejects(compare(broken, broken, noCad), (error) => !(error instanceof Unsupported), "damaged " + name + reason);
    }
    const surface = file("plate.obj", "v 0 0 0\nsurf 0 1 0 1 1\n"); // damage in an OBJ cannot be told
    await assert.rejects(compare(surface, surface, noCad), Unsupported);

    // Damage counts wherever it is, also behind the mark that makes the file unsupported.
    const fails = (old, next, note) => assert.rejects(compare(old, next, noCad), (error) => !(error instanceof Unsupported), note);
    for (const text of [extended, external])
      for (let i = 0; i < text.length; i++) {
        const part = file("plate.3mf", zip(text.slice(0, i)));
        await fails(part, part, "3MF cut at " + i);
      }
    // The last file of the zip says in the directory that it unpacks to 201 MB.
    const large = (...models) => {
      const bytes = Buffer.from(zip(...models));
      bytes.writeUInt32LE(201 * 1024 * 1024, bytes.lastIndexOf("PK\x01\x02") + 24);
      return new Uint8Array(bytes);
    };
    for (const bytes of [
      zip(xml(""), xml("").slice(0, -5)),
      zip(extended.replace('v3="2"', 'v3="3"')),
      zip(extended.replace('z="0"', 'z="O"')),
      zip(xml('unit="mile" requiredextensions="p"')),
    ]) {
      const part = file("plate.3mf", bytes);
      await fails(part, part);
    }
    for (const bytes of [large(extended), large(extended, extended)]) {
      const part = file("plate.3mf", bytes);
      const is = (error) => !(error instanceof Unsupported) && /unpacks to 20[12] MB.*under 200 MB/.test(error.message);
      await assert.rejects(compare(part, part, noCad), is);
    }
    for (let i = 0; i < binary.length; i++) {
      const part = file("plate.dxf", binary.slice(0, i));
      await fails(part, part, "DXF cut at " + i);
    }
    const region = dxf("REGION", "10", "0", "70", "8");
    for (const text of [region.replace("REGION", "REG?ON"), region.replace("10\n0", "10\n0..1"), region.replace("70\n8", "70\n"),
      dxf("LINE", "10", "0", "20", "0", "30", "5"), dxf("LINE", "30", "x", "10", "0", "20", "0", "11", "1", "21", "1")]) {
      const part = file("plate.dxf", text);
      await fails(part, part, text);
    }
    await fails(file("plate.dxf", cut(dxf("LINE", ...flat))), file("plate.dxf", binary));
    // A field that is not used may hold anything.
    const line = file("plate.dxf", dxf("LINE", ...flat, "62", "", "48", "1D5"));
    assert.deepEqual((await compare(line, line, noCad)).report.changes, []);

    const good = file("arm.urdf", '<robot name="r"><link name="a"/></robot>');
    const macros = file("arm.xacro", xacro),
      damaged = file("arm.xacro", cut(xacro));
    const reason = "Expand Xacro locally to URDF before comparing. Macros and includes are disabled.\n";
    for (const [old, next] of [[good, macros], [macros, good], [macros, macros]])
      assert.deepEqual(review(old, next), { status: 65, stdout: reason, stderr: "" });
    for (const [old, next] of [[macros, damaged], [damaged, macros], [good, damaged]]) {
      const { status, stdout, stderr } = review(old, next);
      assert.deepEqual([status, stdout], [2, ""]);
      assert.match(stderr, /^The files could not be compared\. /);
    }
    // The file chooses its entity types, so an unknown one is not repeated.
    const hostile = file("plate.dxf", dxf("![x](https://example.com)"));
    assert.deepEqual(review(hostile, hostile), { status: 2, stdout: "", stderr: "The files could not be compared. Unknown DXF entity.\n" });
    const drawing = file("plate.dxf", binary), torn = file("plate.dxf", binary.slice(0, 20));
    assert.deepEqual([review(drawing, drawing), review(drawing, torn), review(torn, drawing)].map((r) => r.status), [65, 2, 2]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("the letters of a drawing are read in the code page that it names", async () => {
  const plan = (layer, page, r = 5) => {
    const text = ["0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1014", ...(page ? ["9", "$DWGCODEPAGE", "3", page] : []), "0", "ENDSEC",
      "0", "SECTION", "2", "ENTITIES", "0", "CIRCLE", "5", "A", "8", "LAYER", "10", "0", "20", "0", "40", r, "0", "TEXT", "8", "LAYER", "1", "LAYER", "0", "ENDSEC", "0", "EOF"].join("\n");
    return file("plan.dxf", new Uint8Array(Buffer.concat(text.split("LAYER").flatMap((part, i) => [...(i ? [Buffer.from(layer)] : []), Buffer.from(part)]))));
  };
  const layers = async (a, b) => {
    const { changes, remarks } = (await compare(a, b, noCad)).report;
    return [changes.map((c) => [c.field, c.before, c.after]), remarks[0].text];
  };
  const same = [[], "Left out: 1 text. The same in both files."];
  // Two bytes of each page and what they say
  for (const [page, bytes, word] of [["ANSI_1252", [0xfc, 0x93], "ü“"], ["ansi_1251", [0xe6, 0xff], "жя"], ["ANSI_932", [0x95, 0x5c], "表"],
    ["ANSI_936", [0xb0, 0xe5], "板"], ["ANSI_949", [0xc6, 0xc7], "판"], ["ANSI_950", [0xaa, 0x4f], "板"], ["ANSI_874", [0xa1, 0xa2], "กข"]])
    assert.deepEqual(await layers(plan(bytes, page), plan(word, page)), same, page);
  assert.deepEqual(await layers(plan([0xfc]), plan("ü")), same); // no page is named
  assert.deepEqual(await layers(plan("\\U+00FC", "ANSI_1251"), plan("ü")), same);
  // A page that nobody knows, and bytes that are not in the page: a difference is still one.
  for (const page of ["DOS850", "ANSI_932", "hello"])
    assert.deepEqual(await layers(plan([0x80, 0xff], page), plan([0x81, 0xff], page)), [[["layer", "\u20ac\u00ff", "\u0081\u00ff"]], "Left out: 1 text. 1 text differs."], page);
  // Such a sign cannot end the line.
  assert.deepEqual((await layers(plan("a\\U+000Ab"), plan("a")))[0], [["layer", "a\\U+000Ab", "a"]]);
});

test("a robot description is read in the encoding that it names", async () => {
  const robot = (encoding, name) => Buffer.from(`<?xml version="1.0"${encoding && ` encoding="${encoding}"`}?><robot name="r"><link name="${name}"/></robot>`, "latin1");
  const same = async (bytes) => assert.deepEqual((await compare(file("arm.urdf", bytes), file("arm.urdf", '<robot name="r"><link name="f\u00fc\u00df"/></robot>'), noCad)).report.changes, []);
  await same(robot("ISO-8859-1", "f\u00fc\u00df"));
  await same(robot("windows-1252", "f\u00fc\u00df"));
  await same(Buffer.from('\ufeff<robot name="r"><link name="f\u00fc\u00df"/></robot>', "utf16le"));
  for (const encoding of ["utf-16", "UTF-16LE", "ISO-10646-UCS-2"]) // named, but written in UTF-8, with an even and an odd number of bytes
    for (const mass of ["1", "10"]) {
      const text = `<?xml version="1.0" encoding="${encoding}"?><robot name="r"><link name="a"><inertial><mass value="MASS"/></inertial></link></robot>`;
      const [a, b] = [mass, mass.replace("1", "2")].map((value) => file("arm.urdf", text.replace("MASS", value)));
      assert.deepEqual((await compare(a, b, noCad)).report.changes.map((c) => c.after), [mass.replace("1", "2")]);
    }
  for (const encoding of ["", "UTF-8", "nonsense"])
    await assert.rejects(same(robot(encoding, "f\u00fc\u00df")), /^Error: The letters of this file cannot be read\. Save it as UTF-8\.$/);
});

test("a damaged file never shows the words of a library", async () => {
  const words = async (name, text, where = "") => {
    const part = file(name, text), error = await compare(part, part, noCad).then(() => assert.fail(name), (error) => error);
    assert.equal(error.message, `This ${name.split(".")[1].toUpperCase()} file cannot be read. It may be damaged, incomplete or too large.${where} Export it again.`);
    assert.ok(error.cause);
    assert.ok(!(error instanceof Unsupported));
  };
  await words("part.gltf", '{"asset": {"version": "2.0"}, "nodes": [');
  await words("part.gltf", '{"asset": {"version": "3.0"}}');
  await words("part.glb", new Uint8Array([1, 2, 3]));
  await words("part.dae", "<COLLADA><library_geometries>");
  await words("part.dae", "<COLLADA>\n<tristrips></COLLADA>", " The fault is at line 2, character 21.");
  await words("arm.urdf", '<robot name="r"><link name="a"></joint></robot>', " The fault is at line 1, character 39.");
  const old = JSON.stringify({ asset: { version: "1.0" }, nodes: {} }), head = Buffer.alloc(20);
  [0x46546c67, 1, 20 + old.length, old.length, 0].forEach((n, i) => head.writeUInt32LE(n, 4 * i));
  for (const part of [file("part.gltf", old), file("part.glb", new Uint8Array(Buffer.concat([head, Buffer.from(old)])))])
    await assert.rejects(compare(part, part, noCad), (error) => error instanceof Unsupported && error.message === "Export the file as glTF 2.0. It holds glTF 1.0.");
  const crash = async () => ({ ReadStepFile: () => { throw new WebAssembly.RuntimeError("null function or function signature mismatch"); } });
  await assert.rejects(compare(file("a.step", "x"), file("a.step", "x"), crash), /^Error: This STEP file cannot be read\./);
});

test("a large CAD file gets a kernel of its own, and one without room says so", async () => {
  const box = { success: true, root: { name: "", meshes: [], children: [{ name: "box", meshes: [0], children: [] }] }, meshes: [{ name: "box",
    attributes: { position: { array: [0, 0, 0, 9, 0, 0, 0, 9, 0, 0, 0, 9] } }, index: { array: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3] } }] };
  const none = { success: true, root: { name: "", meshes: [], children: [] }, meshes: [] };
  const run = async (length, result) => {
    let kernels = 0;
    const load = freshWhenFull(async () => { kernels++; const kernel = { HEAP8: { length: 1e8 }, ReadStepFile: () => { kernel.HEAP8 = { length }; return result; } }; return kernel; });
    const part = file("part.step", "x");
    const said = await compare(part, part, load).then(({ report }) => report.changes.length, (error) => error.message);
    return [kernels, said];
  };
  assert.deepEqual(await run(5e8, box), [1, 0]);
  assert.deepEqual(await run(2 ** 31 - 65536, box), [2, 0]);
  assert.match((await run(2 ** 31 - 65536, none))[1], /^This STEP file needs more memory than a browser gives to it\./);
  assert.match((await run(2 ** 31, { success: false }))[1], /needs more memory/);
  // The Action reads IGES with the same kernel, so it is no way out there.
  const iges = file("part.igs", "x"), told = (part, method) => compare(part, part, async () => ({ HEAP8: { length: 2 ** 31 }, [method]: () => none })).catch((error) => error.message);
  assert.match(await told(file("part.step", "x"), "ReadStepFile"), /both revisions, or try the GitHub Action\.$/);
  assert.match(await told(iges, "ReadIgesFile"), /^This IGS file needs more memory .* both revisions\.$/);
  // The room can also run out later, while it makes the triangles: of every part, or of some.
  const bare = { ...box.meshes[0], index: { array: [] } }, out = 2 ** 31 - 65536;
  assert.match((await run(out, { ...box, meshes: [bare] }))[1], /needs more memory/);
  const said = async (length, meshes) => {
    const root = { name: "", meshes: meshes.map((_, i) => i), children: [] }, part = file("part.step", "x");
    const { report } = await compare(part, part, async () => ({ HEAP8: { length }, ReadStepFile: () => ({ success: true, root, meshes }) }));
    return report.remarks?.map((r) => r.text) ?? [];
  };
  const open = { ...box.meshes[0], index: { array: [0, 2, 1, 0, 1, 3, 1, 2, 3] }, brep_faces: [[0, 0], [1, 1], [2, 2], [3, 2]].map(([first, last]) => ({ first, last, color: null })) };
  for (const short of [bare, open]) {
    assert.ok((await said(out, [box.meshes[0], short])).some((text) => /^Faces or whole parts are missing, because/.test(text)));
    assert.ok(!(await said(1e8, [box.meshes[0], short])).some((text) => /memory/.test(text)));
  }
  assert.deepEqual(await said(out, box.meshes), []);
  assert.equal((await run(1e8, none))[1], "No surface or solid was found in this STEP file. Export the part again.");
});

test("the page says which file it reads, and that a large STEP file takes long", async () => {
  const said = async (length) => {
    const words = [], load = async () => { throw new Error("no kernel"); };
    await assert.rejects(compare(file("a.step", new Uint8Array(length).fill(32)), file("b.step", "x"), load, defaults, (text) => words.push(text)), /no kernel/);
    return words;
  };
  assert.deepEqual(await said(8e6), ["Reading the old revision…"]);
  assert.deepEqual(await said(8e6 + 1), ["Reading the old revision… A file of this size can take some minutes."]);
  const words = [];
  await compare(triangle(1), triangle(2), noCad, defaults, (text) => words.push(text));
  assert.deepEqual(words, ["Reading the old revision…", "Reading the new revision…", "Comparing revisions…"]);
});

test("a STEP comparison may take longer the larger it is", () => {
  assert.deepEqual([timeLimit(90e6, false), timeLimit(1e6, true), timeLimit(90e6, true)], [120_000, 126_000, 660_000]);
});

test("another reader can have the new file of a STEP pair, and what either of them could not read is read here", async (t) => {
  const box = (height) => ({ success: true, root: { name: "", meshes: [], children: [{ name: "box", meshes: [0], children: [] }] }, meshes: [{ name: "box",
    attributes: { position: { array: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((v, i) => 10 * v * (i % 3 === 2 ? height : 1)) } },
    index: { array: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7] } }] });
  const read = [], warned = t.mock.method(console, "warn", () => {});
  let refused = 0; // how many times the next readers get no memory
  const load = async () => ({ ReadStepFile: ([height]) => {
    read.push(height);
    if (height === 9) throw new Error("no");
    const shape = box(height), { position } = shape.meshes[0].attributes;
    if (refused-- > 0)
      try {
        new WebAssembly.Memory({ initial: 1, maximum: 1 }).grow(1);
      } catch {
        position.array = position.array.map((v) => v / 2); // something is wrong with it
      }
    return shape;
  } });
  const step = (height) => file("part.step", new Uint8Array([height]));
  const run = async (old, now, second) => {
    read.length = 0;
    const { report } = await compare(step(old), step(now), load, defaults, undefined, second);
    return [report.changes.map((c) => c.category), [...read]];
  };
  assert.deepEqual(await run(1, 2), [["geometry_modified"], [1, 2]]);
  assert.deepEqual(await run(1, 2, async (spent) => { assert.ok(spent >= 0 && read.join() === "1"); return model(step(2), "mm", async () => ({ ReadStepFile: ([height]) => box(height) })); }),
    [["geometry_modified"], [1]]);
  const fails = async () => { throw new Error("out of memory"); };
  assert.deepEqual(await run(1, 2, fails), [["geometry_modified"], [1, 2]]);
  assert.equal(warned.mock.callCount(), 1);
  // A reader that got too little memory leaves parts or triangles out and does not say so.
  assert.deepEqual(await run(1, 2, async () => ({ parts: [] })), [["geometry_modified"], [1, 2]]);
  const other = (height) => () => model(step(height), "mm", load);
  for (const [old, now, times, reads] of [[1, 1, 0, [1, 1]], [1, 1, 1, [1, 1, 1]], [1, 1, 2, [1, 1, 1, 1]], [1, 2, 2, [1, 2, 1, 2]]]) {
    refused = times;
    assert.deepEqual(await run(old, now, other(now)), [old === now ? [] : ["geometry_modified"], reads]);
  }
  await assert.rejects(run(9, 1, other(1)), /^Error: no$/);
  // The kernel itself may not start while the other reader has the memory.
  let starts = 0;
  const late = freshWhenFull(async () => { if (!starts++) throw new Error("no room"); return load(); });
  assert.equal((await compare(step(1), step(2), late, defaults, undefined, other(2))).report.changes.length, 1);
  assert.equal(starts, 2);
  await assert.rejects(run(1, 9, fails), /^Error: no$/);
});

test("the second reader gets time in proportion to its file", () => {
  // A second file that is three times as large may take three times as long, and a little more.
  assert.ok(patience(2000, 3) > 1.5 * 6000 && patience(0, 1) >= 5000);
});

test("COLLADA honors declared units", async () => {
  const xml =
    '<COLLADA version="1.4.1"><asset><unit meter="0.001"/><up_axis>Y_UP</up_axis></asset><library_geometries><geometry id="plate"><mesh><source id="p"><float_array id="v" count="9">0 0 0 1 0 0 0 1 0</float_array><technique_common><accessor source="#v" count="3" stride="3"/></technique_common></source><vertices id="verts"><input semantic="POSITION" source="#p"/></vertices><triangles count="1"><input semantic="VERTEX" source="#verts" offset="0"/><p>0 1 2</p></triangles></mesh></geometry></library_geometries><library_visual_scenes><visual_scene id="s"><node id="n"><instance_geometry url="#plate"/></node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>';
  const result = await model(file("plate.dae", xml), "mm", noCad);
  assert.equal(result.parts[0].positions[3], 1);
});

test("fails closed on invalid inputs and incompatible pairs", async () => {
  await assert.rejects(compare(stl, file("bad.stl", "broken"), noCad), /Incomplete/);
  await assert.rejects(compare(stl, file("bad.sldprt", "unsupported"), noCad), /Unsupported/);
  await assert.rejects(compare(stl, file("arm.urdf", "<robot/>"), noCad), /Select two/);
  await assert.rejects(compare(stl, stl, noCad, { ...defaults, tolerance: NaN }), /threshold/);
});

test("one STL compared with grouped OBJ uses the combined surface", async () => {
  const multi = file("pair.obj", "o A\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\no B\nv 1 1 0\nf 2 4 3\n");
  const { report, scene } = await compare(stl, multi, noCad);
  assert.equal(scene.pairs.length, 1);
  assert.equal(report.bom.length, 0);
  assert.equal(report.counts.geometry_modified, 1);
  assert.match(report.notes[0], /Combined/);
});

test("box dimensions use millimetres and preserve axis order and distinguish coordinates", () => {
  const a = "0.2 0.045 0.045", b = "0.28 0.045 4.5e-2";
  assert.deepEqual(propertyDisplay("visual geometry box size (m)", a, b), {
    field: "visual size (mm)", before: "200 x 45 x 45", after: "280 x 45 x 45",
  });
  assert.equal(propertyDisplay("collision 2 geometry box size (m)", undefined, b).after, "280 x 45 x 45");
  assert.equal(propertyDisplay("visual origin xyz (m)", a, b).before, "200, 45, 45");
  assert.equal(propertyDisplay("mass (kg)", "0.6", "0.82").before, "0.60");
  assert.equal(propertyDisplay("limit upper (rad)", "1.57", "1.2").after, "1.20");
  assert.equal(propertyDisplay("mass (kg)", "1.00001", "1.00002").after, "1.00002");
  assert.equal(propertyDisplay("axis xyz", a, b).after, b);
});

test("every body of an ASCII STL is read, or the file is refused", async () => {
  const facet = (z) => `facet normal 0 0 1\nouter loop\nvertex 0 0 ${z}\nvertex 1.e+00 0 ${z}\nvertex 0 +.5 ${z}\nendloop\nendfacet\n`;
  const body = (name, z) => `solid ${name}\n${facet(z)}${facet(z + 1)}endsolid ${name}\n`;
  const read = async (text) => (await model(file("part.stl", text), "mm", noCad)).parts;
  const corners = (...levels) => levels.flatMap((z) => [0, 0, z, 1, 0, z, 0, 0.5, z]);
  const two = body("a", 0) + body("b", 5);
  for (const text of [
    two,
    two.replace("endsolid b\n", ""),
    two.replace("endsolid a\n", ""),
    two.replace("solid b\n", ""),
    two.replaceAll(/(end)?solid.*\n/g, "").replace(/^/, "solid\n"),
    body("a", 0) + body("b", 5).toUpperCase(),
    two.toUpperCase(),
    two.replaceAll("\n", "\r\n"),
    two.replaceAll("\n", "\r"),
    two.replaceAll("\n", "\n\t  "),
    two.replaceAll("\n", " "),
    body("endsolid", 0) + body("solid facet vertex 1 2 mount", 5),
  ]) {
    const parts = await read(text);
    assert.equal(parts.length, 1);
    assert.deepEqual([...parts[0].positions], corners(0, 1, 5, 6), text);
    assert.deepEqual([...parts[0].index], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  }
  const changed = await compare(file("a.stl", body("a", 0)), file("a.stl", two.replace("endsolid b\n", "")), noCad);
  assert.notEqual(changed.report.changes.length, 0);
  assert.deepEqual([...(await model(file("part.stl", body("a", 0)), "in", noCad)).parts[0].positions],
    [...Float32Array.from(corners(0, 1), (v) => v * 25.4)]);

  const second = body("b", 5);
  for (const broken of [
    second.replace("vertex 0 0 5", "vertex 0,0 0,0 5,0"),
    second.replace("vertex 0 0 5", "vertex 0 0, 5"),
    second.replace("vertex 0 0 5", "vertex 0 0"),
    second.replace("vertex 0 0 5", "vertex 0 0 nan"),
    second.replace("vertex 0 0 5", "vertex 0 0 1.0D+01"),
    second.replace("vertex 0 0 5", "vertex0 0 5"),
    second.replace("vertex 0 0 5\n", ""),
    second.replace("vertex 0 0 5\n", "vertex 0 0 5\nvertex 9 9 5\n"),
    second.replace("endsolid", "vertex 9 9\nendsolid"),
    second.replace("endsolid", "vertex 9 9 5\nendsolid"),
    second.replace("endfacet\n", ""),
    second.replace("endfacet\nendsolid b\n", ""),
    second.replace("facet normal 0 0 1\n", ""),
    second.replace("facet normal 0 0 1\nouter loop\n", "vertex 9 9 5\n"),
    second.replaceAll("normal 0 0 1", "").replaceAll("\n", " "),
    second.replace("endloop\nendfacet\nfacet normal 0 0 1\nouter loop\n", ""),
    second.replaceAll(/vertex.*\n/g, ""),
    second.replaceAll(/.*facet.*\n/g, ""),
    second.slice(0, second.lastIndexOf("vertex")),
    second.slice(0, second.lastIndexOf("vertex") + 8),
  ]) await assert.rejects(read(body("a", 0) + broken), /ASCII STL is cut off or has a facet that cannot be read/, broken);
  await assert.rejects(compare(file("a.stl", body("a", 0)), file("a.stl", "solid a\nendsolid a\n"), noCad), /No surface or solid was found in this STL file/);
});

test("an ASCII STL that is cut off is refused, unless it ends after a whole facet", async () => {
  const facet = (z) => `  facet normal 0 0 1\n    outer loop\n      vertex 0 0 ${z}\n      vertex 12.5 0 ${z}\n      vertex 0 27.5 ${z}\n    endloop\n  endfacet\n`;
  const text = `solid cut\n${[0, 1, 2].map(facet).join("")}endsolid cut\n`, last = text.lastIndexOf("endsolid");
  const read = [];
  for (let end = 20; end <= text.length; end++) {
    const parsed = await model(file("part.stl", text.slice(0, end)), "mm", noCad).catch((error) => assert.match(error.message, /cut off|Incomplete/));
    if (!parsed) continue;
    // What is read ends in 27.5 and has every facet before the cut.
    const { positions } = parsed.parts[0];
    assert.equal(positions.length, 9 * (text.slice(0, end).match(/endfacet/g)?.length ?? 0));
    if (positions.length) assert.equal(positions.at(-2), 27.5);
    if (positions.length && end < last + "endsolid".length) read.push(end);
  }
  // After the line break, and after the spaces of the next line.
  const breaks = [...text.matchAll(/endfacet\n( *)/g)].flatMap((m) => Array.from({ length: m[1].length + 1 }, (_, i) => m.index + 9 + i));
  assert.deepEqual(read, breaks);
});

test("the coordinates of a point have at most three decimals, more only to show a change", () => {
  const pair = (before, after) => { const { before: a, after: b } = propertyDisplay("center (mm)", before, after); return [a, b]; };
  assert.deepEqual(pair("176, 240.392304845", "196, 228.392304845"), ["176.000, 240.392", "196.000, 228.392"]);
  assert.deepEqual(pair("170, 230", "190, 218"), ["170, 230", "190, 218"]);
  assert.deepEqual(pair("1, 2.00001", "1, 2.00002"), ["1.00000, 2.00001", "1.00000, 2.00002"]);
  assert.deepEqual(pair(undefined, "1.23456, 2"), ["—", "1.235, 2.000"]);
  assert.deepEqual(pair("left, right", "1, 2"), ["left, right", "1, 2"]);
  // Zero has no sign, and a small move across it is still a move.
  assert.deepEqual(pair("0, 20", "-0.0004, 20"), ["0.0000, 20.0000", "-0.0004, 20.0000"]);
  assert.deepEqual(pair("-0.0004, 20", "-0.0004, 25"), ["0.000, 20.000", "0.000, 25.000"]);
  assert.equal(propertyDisplay("mass (kg)", "-0.0001", "1").before, "0.000");
  const arc = propertyDisplay("arc (°)", "0 – 90.123456789", "0 – 180");
  assert.deepEqual([arc.before, arc.after], ["0.000 – 90.123", "0.000 – 180.000"]);
  // 360° and 0° are one direction, so a small turn across them needs its decimals too.
  const turned = propertyDisplay("arc (°)", "359.9996 – 449.9996", "0.0004 – 90.0004");
  assert.deepEqual([turned.before, turned.after], ["359.9996 – 449.9996", "0.0004 – 90.0004"]);
  assert.equal(propertyDisplay("arc (°)", "360 – 450", "0 – 80").before, "360 – 450");
});

test("binary STL reads vertices directly, honors units and ignores attribute bytes", async () => {
  const bytes = new Uint8Array(84 + 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, 1, true);
  view.setFloat32(108, 1, true);
  view.setFloat32(124, 1, true);
  view.setUint16(132, 12, true);
  const parsed = await model(file("part.STL", bytes), "m", noCad);
  assert.deepEqual([...parsed.parts[0].positions], [0,0,0, 1000,0,0, 0,1000,0]);
  assert.deepEqual([...parsed.parts[0].index], [0,1,2]);
  await assert.rejects(model(file("part.stl", bytes.subarray(1)), "mm", noCad), /triangle count/);
});

test("5,000 identical names keep their placements with one moved instance", async () => {
  const pins = (n, move) => file("pins.obj", Array.from({ length: n }, (_, i) => {
    const x = 4 * i + (i === 7 ? move : 0);
    return `o pin\nv ${x} 0 0\nv ${x+1} 0 0\nv ${x} 1 0\nf -3 -2 -1\n`;
  }).join(""));
  const { report, scene } = await compare(pins(5000, 0), pins(5000, 2), noCad);
  assert.deepEqual(report.counts, { position_modified: 1 });
  assert.equal(scene.pairs.length, 5000);
  assert.deepEqual(report.changes[0].occ, { base: [7], head: [7] });
  await assert.rejects(compare(pins(5001, 0), triangle(), noCad), /too large|5,000/);
});

test("repeated parts use the globally closest available match with stable ties", async () => {
  const plates = xs => file("plates.obj", xs.map(x =>
    `o plate\nv ${x} 0 0\nv ${x+1} 0 0\nv ${x} 1 0\nf -3 -2 -1\n`
  ).join(""));
  const { scene } = await compare(plates([0, 5, 40, 40]), plates([4, 40, 10, 40]), noCad);
  assert.deepEqual(scene.pairs, [[2,1], [3,3], [1,0], [0,2]]);
});

test("repeated parts follow the assembly they moved with", async () => {
  const path = "../fixtures/controlled/c08_move_carriage/";
  let cad;
  const { report } = await compare(file(path + "base.step"), file(path + "head.step"), () => (cad ??= occt()));
  const moves = report.changes.map((c) => Math.round(c.evidence.centroid_moved_mm * 100) / 100);
  assert.deepEqual([...new Set(moves)], [40]);
  assert.equal(moves.length, 15);
});

// One named tetrahedron per entry, at the given x.
const tetras = (list) =>
  file("parts.obj", list.map(([name, x, s = 1], i) =>
    `o ${name}\nv ${x} 0 0\nv ${x + s} 0 0\nv ${x} ${2 * s} 0\nv ${x} 0 ${3 * s}\n` +
    [[1, 3, 2], [1, 2, 4], [2, 3, 4], [1, 4, 3]].map((f) => "f " + f.map((v) => v + 4 * i).join(" ")).join("\n")).join("\n") + "\n");
const moved = ({ report }) => report.changes.filter((c) => c.category === "position_modified")
  .map((c) => [c.name, Math.round(c.after[0] - c.before[0])]).sort();

test("repeated parts keep their own distances when no other part moved the same way", async () => {
  const base = tetras([["pin", 0], ["pin", 50], ["plate", 200, 5]]);
  assert.deepEqual(moved(await compare(base, tetras([["pin", 3], ["pin", 57], ["plate", 200, 5]]), noCad)), [["pin", 3], ["pin", 7]]);
  // The plate moves 40 mm. Neither pin has a copy 40 mm away, so they are not made to follow it.
  assert.deepEqual(moved(await compare(base, tetras([["pin", 3], ["pin", 57], ["plate", 240, 5]]), noCad)),
    [["pin", 3], ["pin", 7], ["plate", 40]]);
});

test("copies that stayed put are not dragged along", async () => {
  const base = tetras([["pin", 0], ["pin", 40], ["pin", 80], ["plate", 200, 5]]);
  const head = tetras([["pin", 0], ["pin", 40], ["pin", 120], ["plate", 240, 5]]);
  assert.deepEqual(moved(await compare(base, head, noCad)), [["pin", 40], ["plate", 40]]);
});

test("evenly spaced copies are not matched to another part's distance by chance", async () => {
  const row = (d) => [0, 20, 40, 60].map((x) => ["pin", x + d]);
  // The lid moves -15 mm, which also fits three of the four pins that moved 5 mm.
  assert.deepEqual(moved(await compare(tetras([["lid", 200, 5], ...row(0)]), tetras([["lid", 185, 5], ...row(5)]), noCad)),
    [["lid", -15], ["pin", 5], ["pin", 5], ["pin", 5], ["pin", 5]]);
  assert.deepEqual(moved(await compare(tetras([["plate", 200, 5], ["pin", 0], ["pin", 37]]),
    tetras([["plate", 240, 5], ["pin", 3], ["pin", 40]]), noCad)), [["pin", 3], ["pin", 3], ["plate", 40]]);
});

test("copies that moved together keep one distance", async () => {
  assert.deepEqual(moved(await compare(tetras([["pin", 0], ["pin", 20], ["pin", 50]]), tetras([["pin", 45], ["pin", 65], ["pin", 95]]), noCad)),
    [["pin", 45], ["pin", 45], ["pin", 45]]);
  // The lid's 25 mm and the cover's -15 mm would also explain both pins between them.
  assert.deepEqual(moved(await compare(tetras([["lid", 300, 5], ["cover", 600, 6], ["pin", 0], ["pin", 20]]),
    tetras([["lid", 325, 5], ["cover", 585, 6], ["pin", 5], ["pin", 25]]), noCad)),
    [["cover", -15], ["lid", 25], ["pin", 5], ["pin", 5]]);
});

// What the review lists, apart from quantities.
const listed = ({ report }) => report.changes.filter((c) => c.category !== "quantity_changed").map((c) => `${c.name} ${c.category}`);

test("one more part does not change the parts that the exporter numbered after it", async () => {
  const shapes = [[0, 5], [40, 4], [80, 3], [120, 2], [160, 2]];
  const numbered = (list, word = "Body", first = 1) => tetras(list.map(([x, s], i) => [word + (i + first), x, s]));
  const clip = [200, 1];
  const run = async (head) => listed(await compare(numbered(shapes), numbered(head), noCad));
  assert.deepEqual(await run([clip, ...shapes]), ["Body1 added"]);
  assert.deepEqual(await run(shapes.slice(1)), ["Body1 removed"]);
  assert.deepEqual(await run([clip, ...shapes.slice(0, 4), [167, 2]]), ["Body6 position_modified", "Body1 added"]);
  assert.deepEqual(await run([clip, [0, 5.5], ...shapes.slice(1)]), ["Body2 geometry_modified", "Body1 added"]);
  for (const word of ["Part__Feature00", "Solid", "", "Open CASCADE STEP translator 8.0 "])
    assert.deepEqual(listed(await compare(numbered(shapes, word), numbered([clip, ...shapes], word), noCad)), [word + "1 added"]);

  const unnamed = (list, first) => file("parts.3mf", zipSync({ "3D/3dmodel.model": strToU8(
    `<model unit="millimeter"><resources>${list.map(([x, s], i) =>
      `<object id="${first + i}"><mesh><vertices>${[[0, 0, 0], [s, 0, 0], [0, 2 * s, 0], [0, 0, 3 * s]].map((v) => `<vertex x="${v[0] + x}" y="${v[1]}" z="${v[2]}"/>`).join("")
      }</vertices><triangles>${[[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]].map((t) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join("")
      }</triangles></mesh></object>`).join("")}</resources><build>${list.map((_, i) => `<item objectid="${first + i}"/>`).join("")}</build></model>`) }));
  assert.deepEqual(listed(await compare(unnamed(shapes, 1), unnamed([clip, ...shapes], 1), noCad)), ["Object 1 added"]);
  assert.deepEqual((await compare(unnamed(shapes, 1), unnamed(shapes, 9), noCad)).report.counts, {});
});

test("the parts list counts parts that nobody named by shape, not by number", async () => {
  const run = async (a, b) => (await compare(tetras(a), tetras(b), noCad)).report.bom
    .filter((line) => line.delta).map((line) => `${line.name} ${line.base_qty} to ${line.head_qty}`);
  const bodies = [["Body1", 0, 5], ["Body2", 40, 4], ["Body3", 80, 3]];
  const more = [["Body1", 200, 1], ["Body2", 0, 5], ["Body3", 40, 4], ["Body4", 80, 3]];
  assert.deepEqual(await run(bodies, more), ["Body1 0 to 1"]);
  assert.deepEqual(await run(more, bodies), ["Body1 1 to 0"]);
  assert.deepEqual(await run(bodies, bodies.map(([, ...at], i) => ["Body" + (i + 5), ...at])), []);
  // The third body was replaced by another one with its number.
  assert.deepEqual(await run([...bodies, ["Body4", 120, 2]], [...bodies.slice(0, 2), ["Body3", 300, 9]]), ["Body4 1 to 0"]);
});

test("names that changed in place are renames", async () => {
  const run = async (a, b) => listed(await compare(tetras(a), tetras(b), noCad));
  assert.deepEqual(await run([["lid", 0, 5], ["base", 40, 3]], [["base", 0, 5], ["lid", 40, 3]]), ["base metadata_changed", "lid metadata_changed"]);
  assert.deepEqual(await run([["Body1", 0, 5], ["base", 40, 3]], [["lid", 0, 5], ["base", 40, 3]]), ["lid metadata_changed"]);
  // A name that both files have counts for more than the shape.
  assert.deepEqual(await run([["bracket", 0, 5], ["base", 40, 3]], [["bracket", 0, 5.5], ["bracket_old", 0, 5], ["base", 40, 3]]),
    ["bracket geometry_modified", "bracket_old added"]);
  assert.deepEqual(await run([["left", 0], ["right", 100]], [["right", 0]]), ["right position_modified", "left removed"]);
  assert.deepEqual(await run([["left", 0], ["right", 100]], [["right", 0], ["left", 100]]), ["left position_modified", "right position_modified"]);
  // So the posts moved one place along, although two of them stand where another stood.
  assert.deepEqual(await run([["left", 0], ["middle", 20], ["right", 40]], [["left", 23], ["middle", 40], ["right", 60]]),
    ["left position_modified", "middle position_modified", "right position_modified"]);
});

test("two groups of the same part each follow their own assembly", async () => {
  const at = (a, b) => tetras([["left", 200 + a, 5], ["right", 900 + b, 6], ["pin", a], ["pin", 30 + a], ["pin", 500 + b], ["pin", 533 + b]]);
  assert.deepEqual(moved(await compare(at(0, 0), at(40, 15), noCad)),
    [["left", 40], ["pin", 15], ["pin", 15], ["pin", 40], ["pin", 40], ["right", 15]]);
});

test("a mirror image is a shape change, a turn is not", async () => {
  let cad;
  const pair = async (name) => {
    const path = `../fixtures/controlled/${name}/`;
    const { report } = await compare(file(path + "base.step"), file(path + "head.step"), () => (cad ??= occt()));
    return report.changes.map((c) => [c.name, c.category, Boolean(c.evidence.mirrored)]);
  };
  assert.deepEqual(await pair("c15_mirror_bracket"), [["motor_mount", "geometry_modified", true], ["motor_mount", "geometry_modified", true]]);
  assert.ok((await pair("c09_rotate_motor")).every(([, category, mirrored]) => category === "position_modified" && !mirrored));
});

// Blocks joined into one part. Each is [corner, size]; place maps a point to its final position.
const blocks = (list, place = (p) => p, flip = false) => {
  const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const quads = [[4, 3, 2, 1], [5, 6, 7, 8], [1, 2, 6, 5], [2, 3, 7, 6], [3, 4, 8, 7], [4, 1, 5, 8]];
  return file("part.obj", "o part\n" + list.map(([at, size], n) =>
    corners.map((c) => "v " + place(c.map((v, i) => at[i] + v * size[i])).join(" ")).join("\n") + "\n" +
    quads.map((q) => "f " + (flip ? q.toReversed() : q).map((v) => v + 8 * n).join(" ")).join("\n")).join("\n") + "\n");
};
const turn = ([x, y, z]) => [0.8 * x - 0.6 * y + 30, 0.6 * x + 0.8 * y, z];
const mirror = ([x, y, z]) => [-x, y, z];
const only = ({ report }) => report.changes.map((c) => [c.category, Boolean(c.evidence.mirrored)]);

test("mirroring is told apart from turning, symmetry and other edits", async () => {
  const bracket = [[[0, 0, 0], [40, 24, 4]], [[0, 0, 4], [6, 24, 20]], [[30, 2, 4], [4, 5, 3]]];
  const plain = [[[0, 0, 0], [40, 24, 4]], [[0, 0, 4], [6, 24, 20]]]; // symmetric about y = 12
  const run = async (a, b) => only(await compare(a, b, noCad));
  assert.deepEqual(await run(blocks(bracket), blocks(bracket, mirror, true)), [["geometry_modified", true]]);
  assert.deepEqual(await run(blocks(bracket), blocks(bracket, (p) => turn(mirror(p)), true)), [["geometry_modified", true]]);
  assert.deepEqual(await run(blocks(bracket), blocks(bracket, turn)), [["position_modified", false]]);
  assert.deepEqual(await run(blocks(plain), blocks(plain, (p) => turn(mirror(p)), true)), [["position_modified", false]]);
  // The stop moves almost to where a mirrored plate would have it.
  const stop = (y) => [[[0, 0, 0], [250, 200, 6]], [[0, 0, 6], [6, 200, 30]], [[140, y, 6], [20, 20, 20]]];
  assert.deepEqual(await run(blocks(stop(20)), blocks(stop(146))), [["geometry_modified", false]]);
  assert.deepEqual(await run(blocks(stop(20)), blocks(stop(160))), [["geometry_modified", true]]);
  const edited = [...bracket.slice(0, 2), [[30, 9, 4], [4, 5, 3]]];
  assert.deepEqual(await run(blocks(bracket), blocks(edited)), [["geometry_modified", false]]);
});

test("left- and right-hand parts are paired by hand", async () => {
  const bracket = [[[0, 0, 0], [40, 24, 4]], [[0, 0, 4], [6, 24, 20]], [[30, 2, 4], [4, 5, 3]]];
  // Each part is [name, x, y, hand, extra blocks].
  const parts = (...list) => {
    let offset = 0;
    return file("parts.obj", list.map(([name, x, y, right = false, extra = []]) => {
      const shape = [...bracket, ...extra], place = ([u, v, w]) => [x + (right ? -u : u), y + v, w];
      const text = new TextDecoder().decode(blocks(shape, place, right).bytes).replace("o part", "o " + name)
        .replace(/^f .*$/gm, (line) => line.replace(/\d+/g, (v) => Number(v) + offset));
      offset += 8 * shape.length;
      return text;
    }).join(""));
  };
  const run = async (base, head) => {
    const { report } = await compare(parts(...base), parts(...head), noCad);
    return report.changes.filter((c) => !["metadata_changed", "quantity_changed"].includes(c.category))
      .map((c) => c.evidence?.mirrored ? "mirrored" : c.evidence?.centroid_moved_mm ? Math.round(c.evidence.centroid_moved_mm) : c.category).sort();
  };
  const L = (name, x, y = 0, extra) => [name, x, y, false, extra], R = (name, x, y = 0, extra) => [name, x, y, true, extra];
  assert.deepEqual(await run([L("b", 0), R("b", 100)], [L("b", 60), R("b", 155)]), [55, 60]);
  assert.deepEqual(await run([L("left", 0), R("right", 100)], [L("lh", 95), R("rh", 140)]), [40, 95]);
  assert.deepEqual(await run([L("b", 0), R("b", 100)], [L("b", 60), R("b", 155, 0, [[[20, 10, 4], [6, 6, 8]]])]), [55, 60, "geometry_modified"]);
  assert.deepEqual(await run([L("b", 0), R("b", 40, 26)], [L("b", 5, 14)]), [15, "removed"]);
  assert.deepEqual(await run([L("b", 0)], [L("b", 0, -20), R("b", 40, 4)]), [20, "added"]);
  assert.deepEqual(await run([L("b", 0)], [R("b", 50)]), ["mirrored"]);
  // One right part became a left one while the group moved. Two pairs cannot both claim it.
  assert.ok(!(await run([L("left", 0), R("right", 100), R("right", 200)], [L("left", 60), R("right", 160), L("left", 260)]))
    .some((c, i, all) => c === "mirrored" && all.indexOf(c) !== i));
  assert.deepEqual(await run([L("b", 0), L("b", 100), R("b", 200)], [L("b", 0), R("b", 150), R("b", 200)]), ["mirrored"]);
});

test("small differences between exports do not make moved parts look mirrored", async () => {
  // A left and a right part that both move. Each export of each part is a little larger or smaller,
  // to either side of the shape tolerance and of the point where a part's axes become uncertain.
  const long = (d) => [[[0, 0, 0], [40 + d, 24, 4]], [[0, 0, 4], [6, 24, 20]], [[30, 2, 4], [4, 5, 3]]];
  const square = (d) => [[[0, 0, 0], [30, 29.34 + d, 14]], [[4, 3, 14], [5, 4, 3]], [[20, 2, 14], [3, 3, 6]], [[22, 8, 14], [4, 3, 2]]];
  const pair = (shape, names, xs, sizes) => file("pair.obj", names.map((name, n) => {
    const list = shape(sizes[n]);
    return new TextDecoder().decode(blocks(list, ([x, y, z]) => [xs[n] + (n ? -x : x), y, z], n === 1).bytes)
      .replace("o part", "o " + name).replace(/^f .*$/gm, (line) => line.replace(/\d+/g, (v) => Number(v) + 8 * list.length * n));
  }).join(""));
  const sizes = [-0.06, -0.04, -0.03, 0, 0.03, 0.04];
  const quick = { ...DEFAULT_TOL, turnPoints: 0 }; // what is a mirror image is decided before the search for turns
  for (const shape of [long, square]) for (const names of [["b", "b"], ["c", "d"]])
    for (const one of sizes) for (const two of sizes) for (const three of sizes) for (const four of sizes) {
      const [old, now] = [pair(shape, ["b", "b"], [0, 100], [one, two]), pair(shape, names, [70, 5], [three, four])];
      const { report } = approximateDiff(await model(old, "mm", noCad), await model(now, "mm", noCad), quick, surfaces(0.15, 2));
      assert.ok(report.changes.every((c) => !c.evidence?.mirrored), `${shape.name} ${names} ${[one, two, three, four]}`);
    }
});

test("a coarse round part that turned is not called mirrored", async () => {
  // 30 facets whose seam is off the plate's symmetry plane, so only the mirrored mesh fits exactly.
  const flange = (place, flip) => {
    const ring = Array.from({ length: 30 }, (_, i) => 0.05 + (i * Math.PI) / 15).map((a) => [50 * Math.cos(a), 50 * Math.sin(a)]);
    const v = [...ring.map(([x, y]) => [x, y, 0]), ...ring.map(([x, y]) => [x, y, 12]), [0, 0, 0], [0, 0, 12]];
    const f = ring.flatMap((_, i) => {
      const j = (i + 1) % 30;
      return [[i, j, 30 + j], [i, 30 + j, 30 + i], [60, j, i], [61, 30 + i, 30 + j]];
    });
    const plate = [[-5, -40, 12], [5, -40, 12], [5, 40, 12], [-5, 40, 12], [-5, -40, 40], [5, -40, 40], [5, 40, 40], [-5, 40, 40]];
    const sides = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    const all = [...f, ...sides.map((t) => t.map((i) => i + 62))];
    return file("flange.obj", "o f\n" + [...v, ...plate].map((p) => "v " + place(p).join(" ")).join("\n") + "\n" +
      all.map((t) => "f " + (flip ? t.toReversed() : t).map((i) => i + 1).join(" ")).join("\n") + "\n");
  };
  const { report } = await compare(flange((p) => p, false), flange((p) => turn(mirror(p)), true), noCad);
  assert.ok(report.changes.every((c) => !c.evidence?.mirrored));
});

test("an area that agrees to within rounding is not shown as a change", async () => {
  // The pin moves on its plate. Its corners round differently there, so the last digits of the area change.
  const pin = (x, y, height) => blocks([[[0.1, 0.7, 0.3], [70, 50, 4]], [[x, y, 4.3], [7, 9, height]]]);
  const old = pin(11.3, 12.7, 6), dir = mkdtempSync(join(tmpdir(), "datum-"));
  try {
    for (const [next, shown] of [[pin(31.9, 25.1, 6), false], [pin(11.3, 12.7, 6.5), true]]) {
      const { report, scene } = await compare(old, next, noCad);
      const [change] = report.changes;
      assert.equal(change.category, "geometry_modified");
      assert.notEqual(change.after.area_mm2, change.before.area_mm2); // the report keeps what was measured
      assert.equal(/area/.test(changeRows(report, scene)[0].detail), shown);
      const paths = [0, 1].map((i) => join(dir, i + ".obj"));
      [old, next].forEach(({ bytes }, i) => writeFileSync(paths[i], bytes));
      const text = spawnSync(process.execPath, ["--no-warnings", "scripts/review.mjs", ...paths], { encoding: "utf8" }).stdout;
      assert.match(text, /Peak sampled difference/);
      assert.equal(/Surface area/.test(text), shown);
      assert.doesNotMatch(text, /\d\.\d{4}/);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("the viewer names a mirrored part", async () => {
  const bracket = [[[0, 0, 0], [40, 24, 4]], [[0, 0, 4], [6, 24, 20]], [[30, 2, 4], [4, 5, 3]]];
  const { report, scene } = await compare(blocks(bracket), blocks(bracket, mirror, true), noCad);
  assert.equal(delta(changeRows(report, scene)[0]), "Mirrored");
});

test("an edit is not mistaken for a move", async () => {
  // Moving or resizing the boss shifts the plate's centre and tilts its principal axes.
  const plate = (x, y, size = 12) => [[[0, 0, 0], [120, 80, 6]], [[0, 0, 6], [6, 80, 30]], [[x, y, 6], [size, size, 12]]];
  const shift = ([x, y, z]) => [x + 25, y, z];
  const run = async (head, place) => {
    const { report } = await compare(blocks(plate(60, 20)), blocks(head, place), noCad);
    return report.changes.map(({ category, evidence: e }) =>
      category === "geometry_modified" ? `edited ${e.max_sample_mm.toFixed(1)}` : `moved ${e.centroid_moved_mm.toFixed(0)}${e.turned ? " turned" : ""}`);
  };
  assert.deepEqual(await run(plate(60, 30)), ["edited 10.0"]);
  assert.deepEqual(await run(plate(60, 30), shift), ["edited 10.0", "moved 25"]);
  assert.deepEqual(await run(plate(60, 30), turn), ["edited 10.0", "moved 21 turned"]);
  assert.deepEqual(await run(plate(60, 20, 12.3), shift), ["edited 0.4", "moved 25"]);
  assert.deepEqual(await run(plate(60, 20)), []);
  assert.deepEqual(await run(plate(60, 20), shift), ["moved 25"]);
  assert.deepEqual(await run(plate(60, 20), turn), ["moved 21 turned"]);
});

test("a part that was edited and moved keeps the two apart", async () => {
  const plate = (x = 0, length = 120) => [[[x, 0, 0], [length, 80, 6]], [[20, 10, 6], [12, 12, 12]], [[70, 50, 6], [8, 20, 30]]];
  const boss = [[45, 30, 6], [25, 25, 9]], shift = ([x, y, z]) => [x + 30, y - 20, z];
  const run = async (head, place) => {
    const { report, scene } = await compare(blocks(plate()), blocks(head, place), noCad);
    return changeRows(report, scene).map(delta);
  };
  const added = [...plate(), boss];
  assert.deepEqual(await run(added), ["Reshaped · up to 9 mm"]);
  assert.deepEqual(await run(added, shift), ["Reshaped · up to 9 mm", "Whole model moved 36.056 mm"]);
  assert.deepEqual(await run(plate(), shift), ["Whole model moved 36.056 mm"]);
  // The edit is marked as in place, also along a line through a large triangle.
  const wider = [plate()[0], [[20, 10, 6], [16, 12, 12]], plate()[2]];
  const marks = async (place) => {
    const { scene } = await compare(blocks(plate()), blocks(wider, place), noCad);
    outlined(scene);
    return scene.meshes.map(({ changedFaces, changedCuts }) => [changedFaces, changedCuts?.length]);
  };
  assert.ok((await marks()).some(([, cuts]) => cuts));
  assert.deepEqual(await marks(shift), await marks());
  // One end or both ends moved, or the plate slid under parts that stayed: that is no move.
  for (const [x, length] of [[0, 150], [-30, 150], [-20, 155], [30, 120]])
    assert.equal((await run(plate(x, length))).length, 1);
  // One end grew, so the two ends went 20 and 30 mm. The rest of the part tells which is right.
  assert.deepEqual(await run(plate(-10, 130), shift), ["Reshaped · up to 10 mm", "Whole model moved 36.056 mm"]);
  // It grew at the bottom, which says nothing about the move along the other axes.
  assert.deepEqual(await run([[[0, 0, -4], [120, 80, 10]], ...plate().slice(1)], shift), ["Reshaped · up to 4 mm", "Whole model moved 36.056 mm"]);
  // The plate slid under two thin studs that stayed.
  const studs = [[[40, 30, 6], [4, 4, 20]], [[80, 50, 6], [4, 4, 22]]], slab = (x) => [[[x, 0, 0], [120, 80, 6]], ...studs];
  assert.deepEqual((await compare(blocks(slab(0)), blocks(slab(20)), noCad)).report.counts, { geometry_modified: 1 });
  // Both ends moved out, so either may be right. A drift below the threshold is not clear either.
  for (const [x, length] of [[-10, 140], [-10, 132]]) assert.equal((await run(plate(x, length), shift)).length, 1);
  assert.deepEqual(await run(added, ([x, y, z]) => [x + 0.1, y, z]), ["Reshaped · up to 9 mm"]);
});

test("an edit in place is measured once", async () => {
  const slab = (x, length) => [[x, 0, 0], [length, 80, 6]], boss = (height) => [[20, 10, 6], [12, 12, height]];
  const calls = async (base, head) => {
    let count = 0;
    const check = surfaces(0.15, 1);
    approximateDiff(await model(blocks(base), "mm", noCad), await model(blocks(head), "mm", noCad), undefined,
      (...args) => { count++; return check(...args); });
    return count;
  };
  assert.equal(await calls([slab(0, 120)], [slab(-10, 140)]), 1); // the box fits nowhere better
  assert.equal(await calls([slab(0, 120), boss(40)], [slab(0.1, 120), boss(40), [[70, 40, 6], [20, 20, 30]]]), 1); // it hardly moved
});

test("the only part of a model is drawn where the old one lies on it, also when it was edited", async () => {
  const part = (width) => [[[0, 0, 0], [60, 30, 8]], [[5, 5, 8], [width, 12, 20]], [[40, 2, 8], [6, 20, 5]]];
  const points = ({ bytes }) => [...new TextDecoder().decode(bytes).matchAll(/^v (.+)$/gm)].map((m) => m[1].split(" ").map(Number));
  const [cos, sin] = [Math.cos(0.6), Math.sin(0.6)];
  const shift = ([x, y, z]) => [x + 200, y + 100, z], turned = ([x, y, z]) => [x * cos - y * sin + 50, x * sin + y * cos - 20, z + 9];
  const old = blocks(part(10));
  for (const way of [shift, turned]) for (const width of [10, 12]) {
    const now = blocks(part(width), way), { report, scene: { registration: g } } = await compare(old, now, noCad);
    assert.equal(report.registration, null); // the list names the move as one of the part
    assert.ok(report.changes.some((c) => c.category === "position_modified"));
    // The plate below did not change, so its corners lie on each other.
    const after = points(now);
    points(old).slice(0, 8).forEach((p, i) => [0, 1, 2].forEach((k) =>
      assert.ok(Math.abs(g[4 * k] * p[0] + g[4 * k + 1] * p[1] + g[4 * k + 2] * p[2] + g[4 * k + 3] - after[i][k]) < 0.01)));
  }
  assert.equal((await compare(old, blocks(part(12)), noCad)).scene.registration, null);
});

test("the shift of a whole model is found and named", async () => {
  const model = [["plate", 0, 9], ["lid", 100, 7], ["pin", 200], ["pin", 230], ["pin", 270]];
  const move = (list, d) => list.map(([name, x, s]) => [name, x + d, s]);
  const run = async (base, head) => {
    const { report } = await compare(tetras(base), tetras(head), noCad);
    return [modelShift(report), ...listed({ report })];
  };
  const whole = (d) => `Whole model moved ${d} mm. No other changes detected above 0.15 mm in compared data.`;
  assert.deepEqual(await run(model, model), [""]);
  assert.deepEqual(await run(model, move(model, 25)), [whole(25)]);
  assert.deepEqual(await run(model, [["plate", 5, 9], ...move(model.slice(1), 25)]),
    ["4 of 5 parts moved 25 mm together. Moves below are relative to that.", "plate position_modified"]);
  const bodies = model.map(([, x, s], i) => ["Body" + (i + 1), x, s]);
  const more = [["Body1", 400, 4], ...move(bodies, 25).map(([, x, s], i) => ["Body" + (i + 2), x, s])];
  assert.deepEqual(await run(bodies, more), ["Whole model moved 25 mm.", "Body1 added"]);
  // An edited part counts by where its centre went.
  const [base, ...others] = model, frame = ["frame", 400, 5];
  assert.match((await run([...model, frame], [["plate", 0, 9.3], ...move([...others, frame], 25)]))[0], /^5 of 6 parts moved 25 mm together\./);
  assert.equal((await run([...model, frame], [["plate", 25, 9.3], ...move([...others, frame], 25)]))[0], "Whole model moved 25 mm.");
  // Half of the kinds of part stayed: the screws and the lid moved, and not the model.
  assert.equal((await run([...model, frame], [base, ...move(others, 25), frame]))[0], "");
  assert.equal((await run(model, [["plate", 0, 9.3], ...move(others, 25)]))[0], "");
  // Three parts moved and ten equal bolts stayed.
  const bolts = Array.from({ length: 10 }, (_, i) => ["bolt", 500 + 20 * i]), three = [base, ["lid", 100, 7], frame];
  assert.deepEqual(await run([...three, ...bolts], [...move(three, 25), ...bolts]), ["", ...three.map(([name]) => name + " position_modified")]);
  // Nor is it a shift if one of the bolts was deleted, added or edited too.
  for (const [now, ...said] of [[bolts.slice(1), "bolt removed"], [[...bolts, ["bolt", 900]], "bolt added"],
    [[["bolt", 500, 1.1], ...bolts.slice(1)], "bolt geometry_modified"]])
    assert.deepEqual((await run([...three, ...bolts], [...move(three, 25), ...now])).sort(),
      ["", ...three.map(([name]) => name + " position_modified"), ...said].sort());
  // A part that the model left behind counts, also when a copy of it came.
  assert.deepEqual(await run([...model, frame], [...move(model, 25), frame, ["frame", 700, 5]]),
    ["5 of 6 parts moved 25 mm together. Moves below are relative to that.", "frame position_modified", "frame added"]);
  // Equal bodies without a name are one kind each. Copies of a named part are not.
  const equal = (name) => [0, 40, 90, 150].map((x, i) => [name(i), x]);
  assert.equal((await run(equal((i) => "Body" + i), move(equal((i) => "Body" + i), 25)))[0], whole(25));
  assert.equal((await run(equal(() => "pin"), move(equal(() => "pin"), 25)))[0], "");
  // The pins went 10, 20, 30 and 40 mm. Their average says nothing.
  assert.equal((await run([base, ["lid", 100, 7], ...equal(() => "pin")],
    [...move([base, ["lid", 100, 7]], 25), ...equal(() => "pin").map(([name, x], i) => [name, x + 10 * (i + 1)])]))[0], "");
  // A difference that only the threshold hides is said after the shift.
  const hidden = await compare(tetras(model), tetras([["plate", 25, 9.004], ...move(others, 25)]), noCad);
  assert.equal(modelShift(hidden.report), "Whole model moved 25 mm.");
  assert.match(withoutChanges(hidden.report, ""), /^The surfaces differ by up to 0\.01\d* mm \(1\d µm\), too little to be listed/);
  // Pins that moved, parts that moved apart and parts that were only nudged are no shift.
  assert.equal((await run(model, [...model.slice(0, 2), ...move(model.slice(2), 25)]))[0], "");
  assert.equal((await run(model, model.map(([name, x, s], i) => [name, x + 10 * (i + 1), s])))[0], "");
  const parts = ["a", "b", "c", "d", "e", "f"].map((name, i) => [name, 50 * i, i + 2]);
  assert.equal((await run(parts, parts.map(([name, x, s], i) => [name, x + 0.03 * (i % 2), s])))[0], "");
  assert.equal((await run(parts, parts.map(([name, x, s], i) => [name, x + (i < 5 ? 0.04 : 0), s])))[0], "");
  assert.equal((await run(parts, parts.map(([name, x, s], i) => [name, x + (i < 3 ? 25 : i < 5 ? 40 : 60 * i), s])))[0], "");
  // The shift is the one most parts have, although the first is a little off and many went elsewhere.
  assert.deepEqual(await run(parts, parts.map(([name, x, s], i) => [name, x + (i ? 25 : 25.024), s])),
    ["5 of 6 parts moved 25 mm together. Moves below are relative to that.", "a position_modified"]);
  const many = Array.from({ length: 150 }, (_, i) => ["part " + String.fromCharCode(97 + i / 26, 97 + i % 26), 20 * i]);
  assert.match((await run(many, many.map(([name, x], i) => [name, x + (i < 60 ? 3 * i + 1 : 1000)])))[0], /^90 of 150 parts moved 1000 mm together/);
});

test("half a turn is found, and said to look like an edit", async () => {
  const bracket = [[[0, 0, 0], [60, 20, 5]], [[0, 0, 5], [5, 20, 40]], [[40, 3, 5], [6, 4, 9]]];
  const plate = (x, y) => [[[0, 0, 0], [100, 60, 6]], [[x, y, 6], [12, 12, 20]]];
  const round = ([x, y, z]) => [100 - x, 60 - y, z], apart = ([x, y, z]) => [120 - x, 60 - y, z];
  const run = async (a, b, place) => {
    const { report, scene } = await compare(blocks(a), blocks(b, place), noCad);
    return changeRows(report, scene).map((r) => delta(r).replace(/ [\d.]+ mm/, "") + (facts(r).some((f) => f.text === SAME_AFTER_TURN) ? ", or an edit" : ""));
  };
  assert.deepEqual(await run(bracket, bracket, round), ["Whole model moved · turned, or an edit"]);
  assert.deepEqual(await run(bracket, bracket, ([x, y, z]) => [31.2 - x, y, 28.6 - z]), ["Whole model moved · turned, or an edit"]);
  assert.deepEqual(await run(plate(10, 12), plate(10, 12), apart), ["Whole model moved · turned, or an edit"]);
  // Inertia says nothing about a turn of this one. Nothing is marked on it as changed.
  const angle = [[[0, 0, 0], [60, 8, 20]], [[0, 8, 0], [8, 32, 20]]];
  assert.deepEqual(await run(angle, angle, ([x, y, z]) => [80 - x, 40 - y, z]), ["Whole model moved · turned, or an edit"]);
  const { scene } = await compare(blocks(angle), blocks(angle, ([x, y, z]) => [60 - x, 40 - y, z]), noCad);
  assert.ok(scene.meshes.every((mesh) => !mesh.changedFaces && !mesh.outline));
  // The boss moved to where a turned plate has it.
  assert.deepEqual(await run(plate(10, 12), plate(78, 36)), ["Whole model moved · turned, or an edit"]);
  // It stopped 4 mm short of there.
  assert.deepEqual(await run(plate(10, 12), plate(74, 36)), ["Reshaped · up to"]);
  // So does a slab that slid 10 mm under its two studs, although it almost fits after half a turn.
  const slab = (x) => [[[x, 0, 0], [120, 80, 6]], [[40, 30, 6], [4, 4, 12]], [[80, 50, 6], [4, 4, 14]]];
  assert.deepEqual(await run(slab(0), slab(10)), ["Reshaped · up to"]);
  // A turn that changes the outline is no hole that moved. Rounding in the file is no distance.
  const lean = (degrees) => ([x, y, z]) => [Math.cos(degrees * Math.PI / 180) * x - Math.sin(degrees * Math.PI / 180) * y, Math.sin(degrees * Math.PI / 180) * x + Math.cos(degrees * Math.PI / 180) * y, z];
  for (const degrees of [30, 170, 179.5]) assert.deepEqual(await run(bracket, bracket, lean(degrees)), ["Whole model moved · turned"]);
  // Neither is one that was edited too.
  const corner = (y) => [[[0, 0, 0], [100, 100, 6]], [[0, 0, 6], [6, 100, 30]], [[50, y, 6], [8, 8, 8]]];
  for (const degrees of [15, 90]) assert.deepEqual(await run(corner(20), corner(28), lean(degrees)), ["Reshaped · up to", "Whole model moved · turned"]);
  const middle = [[[0, 0, 0], [100, 60, 6]], [[25.6, 28, 6], [4, 4, 9]], [[83.2, 28, 6], [4, 4, 5]]]; // its centre is at x = 50
  assert.deepEqual(await run(middle, middle, ([x, y, z]) => [100.01 - x, 60 - y, z]), ["Whole model turned, or an edit"]);
  // These look the same after half a turn.
  assert.deepEqual(await run(plate(44, 24), plate(44, 24), round), []);
  assert.deepEqual(await run(plate(44, 24), plate(44, 24), apart), ["Whole model moved"]);
});

test("a part without axes of its own is not called edited when it turned and moved", async () => {
  const square = [[[-10, -10, 0], [20, 20, 5]], [[-3, -3, 5], [6, 6, 30]]];
  const spin = ([x, y, z]) => [0.8 * x - 0.6 * y + 30, 0.6 * x + 0.8 * y, z];
  const { report } = await compare(blocks(square), blocks(square, spin), noCad);
  assert.deepEqual(report.changes.map((c) => c.category), ["position_modified"]);
});

test("a part that turned in place is not called moved", () => {
  const row = (mm, deg) => delta({ cat: "position_modified", movedMm: mm, movedDeg: deg });
  assert.equal(row(0.000003, 19.231), "Turned 19.231°");
  assert.equal(row(0.247152, 70.864), "Moved 0.247 mm · 70.864°");
  assert.equal(row(0.0004, 0), "Moved 0.00040 mm");
  assert.equal(delta({ cat: "position_modified", movedMm: 0.0001, turned: true }), "Turned");
});

test("loose lines and points do not hide the faces of an OBJ part", async () => {
  const text = (list, name) => new TextDecoder().decode(blocks(list).bytes).replace("o part", "o " + name);
  const obj = (height, loose = "", rest = "") => file("parts.obj", text([[[0, 0, 0], [40, 24, height]]], "bracket") + loose + rest +
    text([[[90, 0, 0], [5, 5, 5]]], "bolt").replace(/^f .*$/gm, (line) => line.replace(/\d+/g, (v) => Number(v) + 8)));
  const run = async (a, b) => (await compare(a, b, noCad)).report.changes.map((c) => [c.name, c.category]);
  for (const loose of ["l 1 7\n", "  l 1/1 2/2 \\\n 7/3\n", "l 1 2 \\\r\n3 4 \\\r\n7\r\n", "p 1 2\n", "l 1 7\r\np 3\r\n"]) {
    assert.deepEqual(await run(obj(8, loose), obj(16, loose)), [["bracket", "geometry_modified"]]);
    assert.deepEqual(await run(obj(8, loose), obj(8)), []);
  }
  const { parts } = await model(obj(8, "", "o axis\nl 1 7\no centre\np 1\n"), "mm", noCad);
  assert.deepEqual(parts.map((p) => p.name), ["bracket", "bolt"]);
  await assert.rejects(model(obj(8, "surf 0 1 0 1 1 2 3 4\n"), "mm", noCad), /free-form/);
});

test("a DAE with surfaces the loader skips is refused by name", async () => {
  const input = '<input semantic="VERTEX" source="#v" offset="0"/>';
  const dae = (...elements) => file("box.dae", '<COLLADA version="1.4.1"><asset><unit meter="0.001"/><up_axis>Y_UP</up_axis></asset><library_geometries><geometry id="g"><mesh><source id="p"><float_array id="a" count="12">0 0 0 4 0 0 4 3 0 0 3 0</float_array><technique_common><accessor source="#a" count="4" stride="3"/></technique_common></source><vertices id="v"><input semantic="POSITION" source="#p"/></vertices>' +
    elements.map(([name, body]) => `<${name} count="1">${input}${body}</${name}>`).join("") +
    '</mesh></geometry></library_geometries><library_visual_scenes><visual_scene id="s"><node id="n"><instance_geometry url="#g"/></node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>');
  const one = "<p>0 1 2</p>", two = "<p>0 2 3</p>";
  for (const [name, body] of [["tristrips", one], ["trifans", one], ["polygons", one + two], ["polygons", one + `<ph>${two}</ph>`]])
    await assert.rejects(model(dae([name, body]), "mm", noCad), new RegExp(`triangles.*"${name}"`));
  // One polygon in each element is read in full.
  const { parts } = await model(dae(["polygons", one], ["polygons", two]), "mm", noCad);
  assert.deepEqual([...parts[0].positions], [0, 0, 0, 4, 0, 0, 4, 3, 0, 0, 0, 0, 4, 3, 0, 0, 3, 0]);
});

test("an OBJ face with an inward corner keeps its shape", async () => {
  const outline = [[0, 0], [60, 0], [60, 10], [10, 10], [10, 40], [0, 40]];
  const area = ({ positions: p, index }) => {
    const at = (i) => [0, 1, 2].map((k) => p[3 * index[i] + k]);
    let sum = 0;
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = [at(i), at(i + 1), at(i + 2)], [u, v] = [b, c].map((q) => q.map((x, k) => x - a[k]));
      sum += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
    return sum;
  };
  // The outline pulled up by 30 mm, after a box so that the faces belong to the second part.
  const bracket = (caps, place = (p) => p) => {
    const box = new TextDecoder().decode(blocks([[[100, 0, 0], [5, 5, 5]]]).bytes);
    const v = [0, 30].flatMap((z) => outline.map(([x, y]) => "v " + place([x, y, z]).join(" ")));
    const sides = outline.map((_, i) => [i, (i + 1) % 6, 6 + ((i + 1) % 6), 6 + i]);
    const f = [...caps.map((c) => c.toReversed()), ...caps.map((c) => c.map((i) => i + 6)), ...sides];
    return file("part.obj", box + ["o bracket", ...v, ...f.map((c) => "f " + c.map((i) => i + 9).join(" ").replace(/ (\d+)$/, " \\\n $1"))].join("\n"));
  };
  const cut = [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5]];
  for (const place of [(p) => p, turn, ([x, y, z]) => [y, z, x], ([x, y, z]) => [z, x, y]])
    for (let first = 0; first < 6; first++) {
      const whole = bracket([outline.map((_, i) => (i + first) % 6)], place);
      const { report } = await compare(whole, bracket(cut, place), noCad);
      assert.deepEqual(report.changes, []);
      const { parts } = await model(whole, "mm", noCad);
      assert.ok(Math.abs(area(parts[1]) - (2 * 900 + 200 * 30)) < 0.01);
    }

  const read = async (points) => (await model(file("face.obj", points.map((p) => "v " + p.join(" ") + " 0\n").join("") +
    "f " + points.map((_, i) => i + 1).join(" ") + "\n"), "mm", noCad)).parts[0];
  // A square hole joined to the outline by a cut, and an inward corner next to one on a straight edge.
  assert.equal(area(await read([[0, 0], [9, 0], [9, 9], [0, 9], [0, 0], [3, 3], [3, 6], [6, 6], [6, 3], [3, 3]])), 72);
  assert.equal(area(await read([[0, 0], [2, 0], [4, 0], [4, 4], [2, 1], [0, 4]])), 10);
  await assert.rejects(compare(file("bad.obj", "v 0 0 0\nv 4 0 0\nv 1 1 0\nv 0 4 0\nf 1 2 3 4 5\n"), triangle(), noCad), /Invalid vertices/);
  // A convex face is still a fan from its first corner.
  assert.deepEqual([...(await read([[0, 0], [4, 0], [5, 3], [0, 2]])).positions], [0, 0, 0, 4, 0, 0, 5, 3, 0, 0, 0, 0, 5, 3, 0, 0, 2, 0]);
});

test("glTF parts keep the names in the file and one node is one part", async () => {
  // Two boxes of 12 triangles. The bracket's triangles can be split over several materials.
  const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const box = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  const bin = Buffer.concat([
    ...[[0.006, 0.006, 0.02], [0.06, 0.04, 0.008]].map((size) => Buffer.from(new Float32Array(corners.flatMap((c) => c.map((v, i) => v * size[i]))).buffer)),
    Buffer.from(new Uint32Array(box).buffer),
  ]);
  const gltf = (nodes, split = [36], names = ["screw", "bracket"], more = {}) => {
    let start = 0;
    const cuts = split.map((count) => ({ bufferView: 2, byteOffset: 4 * ((start += count) - count), componentType: 5125, type: "SCALAR", count }));
    return file("model.gltf", JSON.stringify({
      asset: { version: "2.0" }, scene: 0, nodes,
      scenes: [{ nodes: nodes.map((_, i) => i).filter((i) => !nodes.some((n) => n.children?.includes(i))) }],
      meshes: [
        { name: names[0], primitives: [{ attributes: { POSITION: 0 }, indices: 2 }] },
        { name: names[1], primitives: cuts.map((_, i) => ({ attributes: { POSITION: 1 }, indices: 3 + i })) },
      ],
      buffers: [{ byteLength: bin.length, uri: "data:application/octet-stream;base64," + bin.toString("base64") }],
      bufferViews: [[0, 96], [96, 96], [192, 144]].map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
      accessors: [
        ...[0, 1].map((bufferView) => ({ bufferView, componentType: 5126, type: "VEC3", count: 8, min: [0, 0, 0], max: [1, 1, 1] })),
        { bufferView: 2, componentType: 5125, type: "SCALAR", count: 36 }, ...cuts,
      ],
      ...more,
    }));
  };
  const bolt = (x, name = "bolt") => ({ name, mesh: 0, translation: [x, 0, 0] });
  const bracket = { name: "bracket", mesh: 1, translation: [0, 0.02, 0] };
  const run = async (a, b) => (await compare(a, b, noCad)).report.changes.map((c) => [c.name, c.category, c.before, c.after]);
  const base = gltf([bracket, bolt(0), bolt(0.053), bolt(0.133)]);
  assert.deepEqual(await run(base, gltf([bracket, bolt(0.053), bolt(0.133)])),
    [["bolt", "removed", undefined, undefined], ["bolt", "quantity_changed", 3, 2]]);
  assert.deepEqual(await run(base, gltf([bolt(0.133), bolt(0), bracket, bolt(0.053)])), []);
  assert.deepEqual(await run(base, gltf([bracket, bolt(0), bolt(0.053), bolt(0.133)], [6, 30])), []);

  // Names with characters the loader removes, nodes without a name, a group and a child of a split part.
  const tree = [{ name: "Top [A]", children: [1, 3], translation: [1, 0, 0] }, { ...bracket, name: "Rib.004", children: [2] }, bolt(0, "M3 x 10"),
    { mesh: 0 }, { mesh: 0 }];
  const named = async (...rest) => (await model(gltf(tree, ...rest), "mm", noCad)).parts;
  for (const split of [[36], [6, 12, 18]]) {
    const parts = await named(split);
    assert.deepEqual(parts.map((p) => p.path), [["Top [A]", "Rib.004"], ["Top [A]", "Rib.004", "M3 x 10"], ["Top [A]", "screw"], ["screw"]]);
    assert.equal(parts[0].index.length, 36);
    assert.ok(Math.abs(parts[1].positions[0] - 1000) < 1e-3 && Math.abs(parts[1].positions[1] - 20) < 1e-3);
  }
  assert.deepEqual((await named([36], [undefined, "bracket"])).map((p) => p.name), ["Rib.004", "M3 x 10", "mesh_0", "mesh_0"]);

  // An extension that only changes the look is no reason to refuse a file that can be read without it.
  const extensionsUsed = ["KHR_materials_clearcoat", "KHR_materials_pbrSpecularGlossiness", "KHR_texture_transform", "KHR_lights_punctual",
    "ADOBE_materials_clearcoat_tint", "MSFT_packing_occlusionRoughnessMetallic", "GRIFFEL_bim_data", "KHR_node_selectability"];
  assert.deepEqual(await run(base, gltf([bracket, bolt(0), bolt(0.053), bolt(0.133)], [36], undefined, { extensionsUsed })), []);

  // Of several scenes, the one to show is read. Without a choice that is the first.
  const scenes = [{ nodes: [0, 1] }, { nodes: [2] }, { nodes: [1, 2] }];
  for (const [scene, expected] of [[undefined, ["bracket", "a"]], [0, ["bracket", "a"]], [1, ["b"]], [2, ["a", "b"]]]) {
    const { parts } = await model(gltf([bracket, bolt(0, "a"), bolt(0.053, "b")], [6, 30], undefined, { scenes, scene }), "mm", noCad);
    assert.deepEqual(parts.map((p) => p.name), expected);
  }
});

test("URDF defaults and the order of shapes are not changes", async () => {
  const arm = ({ link = "", joint = "", mesh = "", type = "revolute" } = {}) => file("arm.urdf", `<robot name="r"><link name="base"/><link name="tip">
    <inertial>${link}<mass value="1"/></inertial>
    <visual>${link}<geometry><mesh filename="tip.stl"${mesh}/></geometry></visual></link>
    <link name="finger"/><joint name="j" type="${type}"><parent link="base"/><child link="tip"/>${joint || '<limit effort="1" velocity="2"/>'}</joint>
    <joint name="m" type="prismatic"><parent link="tip"/><child link="finger"/><limit upper="0.10" effort="1e0" velocity="1.0"/>
    <mimic joint="j"${mesh && ' multiplier="1" offset="0.0"'}/></joint></robot>`);
  const run = async (a, b) => (await compare(a, b, noCad)).report.changes.map((c) => [c.name, c.field, c.before, c.after]);
  const zero = '<origin xyz="0 0 0" rpy="0.0 0 -0"/>';
  const written = arm({ link: zero, mesh: ' scale="1 1.0 1e0"',
    joint: zero + '<axis xyz="1 0 0"/><dynamics damping="0" friction="0"/><limit lower="0" upper="0" effort="1" velocity="2"/>' });
  assert.deepEqual(await run(arm(), written), []);
  assert.deepEqual(await run(written, arm()), []);
  // Another value is listed, with the default as the old one.
  assert.deepEqual((await run(arm(), arm({ link: '<origin xyz="0 0 0.1"/>', mesh: ' scale="0.001 0.001 0.001"',
    joint: '<axis xyz="0 1 0"/><dynamics friction="0.5"/><limit upper="2" effort="1" velocity="2"/>' }))).sort(), [
    ["tip", "inertial origin xyz (m)", "0 0 0", "0 0 0.1"],
    ["tip", "visual origin xyz (m)", "0 0 0", "0 0 0.1"],
    ["tip", "visual geometry mesh scale", "1 1 1", "0.001 0.001 0.001"],
    ["j", "limit upper (rad)", "0", "2"],
    ["j", "axis xyz", "1 0 0", "0 1 0"],
    ["j", "dynamics friction", "0", "0.5"],
  ].sort());
  // A joint that cannot turn has no axis, and one without stops has no limits.
  assert.deepEqual(await run(arm({ type: "fixed" }), arm({ type: "fixed", joint: '<axis xyz="1 0 0"/><limit effort="1" velocity="2"/>' })), []);
  assert.deepEqual(await run(arm({ joint: '<limit lower="-1" upper="1" effort="1" velocity="2"/>' }), arm({ type: "continuous" })),
    [["j", "type", "revolute", "continuous"], ["j", "limit lower (rad)", "-1", undefined], ["j", "limit upper (rad)", "1", undefined]]);

  // A second element that repeats the first one adds nothing. With other values it is listed, also when they are the
  // defaults, because some programs take the last element.
  const turned = '<origin rpy="1.57 0 0"/>', extra = (kind) => [
    ["tip", kind + " origin 2 xyz (m)", "0 0 0", undefined], ["tip", kind + " origin 2 rpy (rad)", "0 0 0", undefined]];
  assert.deepEqual(await run(arm({ link: turned + zero }), arm({ link: turned })), [...extra("inertial"), ...extra("visual")]);
  assert.notDeepEqual(await run(arm({ link: turned + zero }), arm({ link: turned + zero + turned })), []);
  const limit = '<limit effort="1" velocity="2" upper="1"/>', axis = '<axis xyz="0 0 1"/>';
  assert.deepEqual((await run(arm({ joint: limit + axis }), arm({ joint: limit + '<limit effort="1" velocity="2"/>' + axis + '<axis xyz="1 0 0"/>' }))).map(([, field]) => field),
    ["limit 2 lower (rad)", "limit 2 upper (rad)", "limit 2 effort (N·m)", "limit 2 velocity (rad/s)", "axis 2 xyz"]);
  assert.deepEqual(await run(arm({ link: zero + zero, joint: zero + zero + '<limit effort="1" velocity="2"/><limit velocity="2.0" effort="1" lower="0"/>' }), arm()), []);
  assert.deepEqual(await run(arm({ link: zero }), arm({ link: zero + '<origin xyz="0 0 1"/>' })), [
    ["tip", "inertial origin 2 xyz (m)", undefined, "0 0 1"], ["tip", "inertial origin 2 rpy (rad)", undefined, "0 0 0"],
    ["tip", "visual origin 2 xyz (m)", undefined, "0 0 1"], ["tip", "visual origin 2 rpy (rad)", undefined, "0 0 0"],
  ]);

  // A joint between the same two links is the same one, whatever its name, and so is the one that others mimic.
  const renamed = (text, ...names) => file("arm.urdf", names.reduce((t, [from, to]) => t.replaceAll(`"${from}"`, `"${to}"`), new TextDecoder().decode(text.bytes)));
  const categories = async (a, b) => (await compare(a, b, noCad)).report.changes.map((c) => c.category);
  assert.deepEqual(await run(arm(), renamed(arm(), ["j", "tip_joint"])), [["tip_joint", "name", "j", "tip_joint"]]);
  assert.deepEqual(await categories(arm(), renamed(arm(), ["j", "tip_joint"])), ["metadata_changed"]);
  const once = await compare(arm(), renamed(arm({ joint: '<origin xyz="0 0 1"/><limit effort="1" velocity="2"/>' }), ["j", "tip_joint"]), noCad);
  assert.deepEqual(changeRows(once.report, once.scene).map((row) => row.placements), [1, 1]);
  // A mimic that keeps the old name, follows another joint or is gone is listed with the name that it had.
  const only = file("arm.urdf", new TextDecoder().decode(arm().bytes).replace('<joint name="j"', '<joint name="tip_joint"'));
  assert.deepEqual(await run(arm(), only), [["tip_joint", "name", "j", "tip_joint"]]);
  const mimic = (joint) => file("arm.urdf", new TextDecoder().decode(only.bytes).replace(/<mimic joint="j"\/>/, joint && `<mimic joint="${joint}"/>`));
  for (const other of ["else", ""])
    assert.deepEqual((await run(arm(), mimic(other))).filter(([name]) => name === "m")[0], ["m", "mimic joint", "j", other || undefined]);
  // What changed as well is listed with its old value.
  assert.deepEqual(await run(arm(), renamed(arm({ joint: '<limit effort="1" velocity="3"/>' }), ["j", "tip_joint"])),
    [["tip_joint", "limit velocity (rad/s)", "2", "3"], ["tip_joint", "name", "j", "tip_joint"]]);
  // A joint that leads elsewhere is another one, and a name that both files have stays with its joint.
  assert.deepEqual((await categories(arm(), renamed(arm(), ["j", "tip_joint"], ["tip", "hand"]))).sort(),
    ["added", "added", "property_changed", "property_changed", "removed", "removed"]);
  for (const names of [[["j", "x"], ["m", "j"], ["x", "m"]], [["m", "k"], ["j", "m"]]])
    assert.deepEqual((await run(arm(), renamed(arm(), ...names))).filter(([, field]) => field === "name"), []);

  const hand = (...shapes) => file("hand.urdf", `<robot name="r"><link name="hand">${shapes.join("")}</link></robot>`);
  const shape = (geometry, x = 0, name) => `<collision${name ? ` name="${name}"` : ""}>${x ? `<origin xyz="${x} 0 0"/>` : ""}<geometry>${geometry}</geometry></collision>`;
  const box = '<box size="1 2 3"/>', ball = '<sphere radius="1"/>', big = '<sphere radius="2"/>';
  assert.deepEqual(await run(hand(shape(box), shape(ball, 1), shape(ball)), hand(shape(ball), shape(box), shape(ball, 1))), []);
  assert.deepEqual(await run(hand(shape(box), shape(ball)), hand(shape(ball, 4), shape(box))),
    [["hand", "collision 2 origin xyz (m)", "0 0 0", "4 0 0"]]);
  assert.deepEqual(await run(hand(shape(ball, 0, "a"), shape(ball, 0, "b")), hand(shape(ball, 0, "b"), shape(big, 0, "a"))),
    [["hand", "collision geometry sphere radius (m)", "1", "2"]]);
  // Swapped names alone are no change. Of two shapes with one name, the one that was edited is listed.
  assert.deepEqual(await run(hand(shape(box, 0, "a"), shape(ball, 0, "b")), hand(shape(box, 0, "b"), shape(ball, 0, "a"))), []);
  assert.deepEqual(await run(hand(shape(ball, 0, "a"), shape(ball, 1, "a")), hand(shape(ball, 1, "a"), shape(big, 0, "a"))),
    [["hand", "collision geometry sphere radius (m)", "1", "2"]]);
  assert.deepEqual(await run(hand(shape(box), shape(ball)), hand(shape(big), shape(ball), shape(box))),
    [["hand", "collision 3 geometry sphere radius (m)", undefined, "2"]]);
  assert.deepEqual(await run(hand(shape(box), shape(ball)), hand(shape(ball))),
    [["hand", "collision geometry box size (m)", "1 2 3", undefined]]);
  const many = Array.from({ length: 5000 }, (_, i) => shape('<mesh filename="a.stl"/>', i + 1));
  assert.deepEqual(await run(hand(...many), hand(...many.toReversed())), []);
});

// A cup of 48 segments as triangles. The corner that starts each of them can differ.
const cup = ({ height = 60, lid = false, start = 0 } = {}) => {
  const at = (i, r, z) => [r * Math.cos((Math.PI * i) / 24), r * Math.sin((Math.PI * i) / 24), z];
  const triangles = Array.from({ length: 48 }, (_, i) => [
    [at(i, 30, 0), at((i + 1) % 48, 30, 0), at((i + 1) % 48, 40, height)],
    [at(i, 30, 0), at((i + 1) % 48, 40, height), at(i, 40, height)],
    [[0, 0, 0], at((i + 1) % 48, 30, 0), at(i, 30, 0)],
    ...(lid ? [[[0, 0, height], at(i, 40, height), at((i + 1) % 48, 40, height)]] : []),
  ]).flat();
  return triangles.map((t) => [0, 1, 2].map((k) => t[(k + start) % 3]));
};
const asStl = (triangles) => file("cup.stl", `solid cup\n${triangles.map((t) =>
  `facet normal 0 0 0\nouter loop\n${t.map((v) => `vertex ${v.join(" ")}\n`).join("")}endloop\nendfacet\n`).join("")}endsolid cup\n`);

const binaryStl = (triangles) => {
  const view = new DataView(new ArrayBuffer(84 + 50 * triangles.length));
  view.setUint32(80, triangles.length, true);
  triangles.forEach((t, i) => t.flat().forEach((v, k) => view.setFloat32(96 + 50 * i + 4 * k, v, true)));
  return file("part.stl", new Uint8Array(view.buffer));
};

// A plate with 24-sided holes [x, y, diameter], cut into as few triangles as possible.
const sheet = (width, depth, thick, ...holes) => {
  const shape = new Shape([[0, 0], [width, 0], [width, depth], [0, depth]].map(([x, y]) => new Vector2(x, y)));
  shape.holes = holes.map(([x, y, d]) => new Path().absarc(x, y, d / 2, 0, 2 * Math.PI, true));
  const p = new ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false, curveSegments: 24 }).getAttribute("position").array;
  return Array.from({ length: p.length / 9 }, (_, t) => [0, 1, 2].map((k) => [...p.slice(9 * t + 3 * k, 9 * t + 3 * k + 3)]));
};
const shuffled = (triangles) => triangles.map(([a, b, c]) => [b, c, a]).reverse();

test("a small hole in a large flat face is found", async () => {
  const run = async (a, b) => (await compare(binaryStl(a), binaryStl(b), noCad)).report;
  const [plain, places] = [sheet(120, 120, 0.3), [[23.7, 91.3], [101.9, 77.7], [64.3, 10.1]]];
  for (const d of [2, 3])
    for (const [x, y] of places) {
      const drilled = sheet(120, 120, 0.3, [x, y, d]);
      for (const pair of [[plain, drilled], [drilled, plain], [plain, shuffled(drilled)]])
        assert.deepEqual((await run(...pair)).changes.map((c) => c.category), ["geometry_modified"], `${d} mm at ${x}, ${y}`);
    }
  // A hole that only moved keeps the area.
  assert.equal((await run(sheet(120, 120, 0.3, [50, 50, 2]), sheet(120, 120, 0.3, [57, 50, 2]))).changes.length, 1);
  const same = await run(plain, shuffled(plain));
  assert.deepEqual([same.changes, same.remarks], [[], undefined]);
});

test("only triangles that both files have as often are left out of the measurement", () => {
  const mesh = (...triangles) => ({ positions: new Float32Array(triangles.flat(2)), index: Uint32Array.from({ length: 3 * triangles.length }, (_, i) => i) });
  const [one, two] = [[[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 0, 0], [1, 0, 0], [0, 0, 1]]], turned = [one[1], one[2], one[0]];
  assert.deepEqual(ownTriangles(mesh(one, two, one), mesh(turned)).map((own) => [...own]), [[1, 2], []]);
  assert.deepEqual(ownTriangles(mesh(one), mesh(two)).map((own) => [...own]), [[0], [0]]);
  assert.deepEqual(ownTriangles(mesh([[0, -0, 0], one[1], one[2]]), mesh(one)).map((own) => [...own]), [[], []]);
});

test("a report says when only sampling was possible on a large surface", async () => {
  const run = async (a, b) => (await compare(binaryStl(a), binaryStl(b), noCad)).report;
  // The same plate, with each large face cut along its other diagonal.
  // The small triangle set now admits bounded continuous verification.
  const other = (width, depth) => sheet(width, depth, 0.3).map((t) => t.map(([x, y, z]) => [width - x, y, z]).reverse());
  const large = await run(sheet(2000, 1000, 0.3), other(2000, 1000));
  assert.deepEqual([large.changes, large.remarks], [[], undefined]);
  // The larger triangle count falls back to sampling even on a flat sheet.
  const grid = (other) => Array.from({ length: 200 }, (_, i) => {
    const x = 100 * (i % 20), y = 100 * Math.floor(i / 20);
    const a = [x, y, 0], b = [x + 100, y, 0], c = [x + 100, y + 100, 0], d = [x, y + 100, 0];
    return other ? [[a, b, d], [b, c, d]] : [[a, b, c], [a, c, d]];
  }).flat();
  const sampled = await run(grid(false), grid(true));
  const text = "On surfaces this large, a hole of up to 4 mm could be missed.";
  assert.deepEqual([sampled.changes, sampled.remarks], [[], [{ kind: "large_surface", text, differs: true }]]);
  assert.equal(withoutChanges(sampled), text + " Mesh comparison uses surface samples and geometric checks, not proof of complete surface equivalence. Some results are inconclusive. Review the evidence and limitations.");
  assert.ok(sampled.notes.includes(text));
  assert.equal((await run(sheet(500, 500, 0.3), other(500, 500))).remarks, undefined);
  // What is the same in both files needs no points, whatever its size.
  assert.equal((await run(sheet(2000, 1000, 0.3), shuffled(sheet(2000, 1000, 0.3)))).remarks, undefined);
  assert.equal((await run(sheet(2000, 1000, 0.3), sheet(2000, 1000, 0.3, [700, 300, 6]))).changes.length, 1);
});

test("a volume counts only when the mesh is closed", async () => {
  const run = async (a, b) => (await compare(asStl(a), asStl(b), noCad)).report.changes;
  for (const lid of [false, true])
    for (const start of [0, 1, 2]) assert.deepEqual(await run(cup({ lid }), cup({ lid, start }).reverse()), []);
  // An edit of an open mesh is found by its surface.
  const [open] = await run(cup(), cup({ height: 62 }));
  assert.equal(open.category, "geometry_modified");
  assert.equal(open.evidence.max_sample_mm.toFixed(1), "2.0");
  assert.deepEqual([Object.keys(open.before), Object.keys(open.after)], [["area_mm2"], ["area_mm2"]]);
  const [closed] = await run(cup({ lid: true }), cup({ lid: true, height: 62 }));
  assert.equal((closed.after.volume_mm3 / closed.before.volume_mm3).toFixed(3), (62 / 60).toFixed(3));
  // The area says how much an open mesh changed when no surface does. Otherwise it is folded.
  const said = (change) => facts(changeRows({ changes: [change] }, { base: [], head: [] })[0]).map(({ text, folded }) => [text, folded]);
  assert.deepEqual(said({ ...open, evidence: undefined }), [[`area ${fmt(open.before.area_mm2)} → ${fmt(open.after.area_mm2)} mm²`, false]]);
  assert.equal(said(open).at(-1)[1], true);
  assert.equal(said({ ...closed, evidence: undefined }).at(-1)[1], true);
  assert.deepEqual(said({ ...open, evidence: { mirrored: true } }), [["mirror image of the old shape, or a feature moved to the mirrored place", false]]);
  // One triangle that is missing or turned round leaves a gap.
  const full = cup({ lid: true });
  for (const damaged of [full.slice(1), [full[0].toReversed(), ...full.slice(1)]])
    assert.equal((await run(damaged, cup({ lid: true, height: 62 })))[0].before.volume_mm3, undefined);
});

test("a comparison without changes says what it could not see", async () => {
  const say = async (a, b, reader = noCad, settings = defaults) => {
    const { report } = await compare(a, b, reader, settings);
    assert.deepEqual(report.changes, []);
    return withoutChanges(report);
  };
  const step = (height) => file("a.step", JSON.stringify(cup({ lid: true, height })));
  const reader = async () => ({
    ReadStepFile: (bytes) => {
      const array = JSON.parse(new TextDecoder().decode(bytes)).flat(2);
      const mesh = { name: "Cup", attributes: { position: { array } }, index: { array: array.slice(0, array.length / 3).map((_, i) => i) } };
      return { success: true, root: { name: "", meshes: [0], children: [] }, meshes: [mesh] };
    },
  });
  assert.equal(await say(step(60), step(60), reader), "No changes detected above 0.15 mm in compared data. Mesh comparison uses surface samples and geometric checks, not proof of complete surface equivalence.");
  assert.equal(await say(step(60), step(60), reader, { ...defaults, tolerance: 0.4 }), "No changes detected above 0.4 mm in compared data. Mesh comparison uses surface samples and geometric checks, not proof of complete surface equivalence.");
  assert.equal((await compare(step(60), step(60.02), reader, { ...defaults, tolerance: 0.01 })).report.changes.length, 1);
  // A difference that was seen is named instead. Drawings have a threshold of their own, robots have none.
  assert.match(await say(step(60), step(60.02), reader), /^The surfaces differ by up to 0\.02 mm/);
  assert.match(await say(asStl(cup({ lid: true })), asStl(cup({ lid: true, height: 60.02 }))), /^The surfaces differ by up to 0\.02 mm/);
  assert.equal(await say(asStl(cup()), asStl(cup())), "No changes detected above 0.15 mm in compared data. Parsed triangles match. This does not establish equivalence of the original files.");
  assert.equal(await say(dxf([line(0, 0, 9, 0)]), dxf([line(0, 0, 9.00005, 0)])), "No changes detected above 0.0001 mm in compared data. Comparison covers supported drawing entities and properties only.");
  const robot = file("arm.urdf", `<robot name="r"><link name="base"/></robot>`);
  assert.equal(await say(robot, robot), "No changes detected in compared data. Comparison covers supported robot properties only, not the contents of external meshes.");
  assert.equal(noChanges({ threshold_mm: 0.15 }, "design changes"), "No design changes found above 0.15 mm");
});

test("a mesh that is no longer closed is a difference", async () => {
  const run = async (a, b) => (await compare(a, b, noCad)).report;
  const full = cup({ lid: true }), turned = full.map((t, i) => (i % 10 ? t : t.toReversed())), one = "1 part is no longer a closed mesh: faces are missing, turned inside out or do not meet.";
  for (const damaged of [turned, full.slice(1)]) {
    const report = await run(asStl(full), asStl(damaged));
    assert.equal(report.changes.length, damaged === turned ? 0 : 1); // a missing face is also found by its surface
    assert.deepEqual(report.remarks.filter((r) => r.kind === "open_mesh"), [{ kind: "open_mesh", text: one, differs: true }]);
    assert.ok(withoutChanges(report).includes(one) && !withoutChanges(report).includes("No changes"));
    assert.ok(report.notes.includes(one));
    // It was open before, or it is closed again.
    for (const b of [damaged, full]) assert.equal((await run(asStl(damaged), asStl(b))).remarks?.some((r) => r.kind === "open_mesh") ?? false, false);
  }
  // Two bodies of an OBJ file, next to a real change of a third.
  const obj = (...bodies) => file("cups.obj", bodies.map((body, i) => `o cup_${"abc"[i]}\n` + body.map((t, j) =>
    t.map(([x, y, z]) => `v ${x + 100 * i} ${y} ${z}\n`).join("") + "f -3 -2 -1\n").join("")).join(""));
  const report = await run(obj(full, full, full), obj(turned, [full[0].toReversed(), ...full.slice(1)], cup({ lid: true, height: 65 })));
  assert.deepEqual(report.changes.map((c) => c.name), ["cup_c"]);
  assert.deepEqual(report.remarks.map((r) => r.text), ["2 parts are no longer closed meshes: faces are missing, turned inside out or do not meet."]);
});

test("the volume finds a sheet that got thicker, and says nothing about a flat one", async () => {
  // A sheet from z = 0 up, as triangles. The first two may write their zero as -0.
  const sheet = (thick, zero = 0) => {
    const quads = [];
    for (const [a, b, c, d] of [[[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
      [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
      [[1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 1, 1]], [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]]]) quads.push([a, b, c], [a, c, d]);
    return quads.map((t, i) => t.map(([x, y, z]) => [100 * x, 80 * y, z ? thick : i < 2 ? zero : 0]));
  };
  const run = async (a, b) => (await compare(binaryStl(a), binaryStl(b), noCad)).report.changes;
  // 0.05 mm is below the threshold of the surfaces, but 2.5 % of the volume.
  for (const zero of [0, -0]) {
    const [thicker] = await run(sheet(2, zero), sheet(2.05));
    assert.equal(thicker.category, "geometry_modified");
    assert.deepEqual([thicker.before, thicker.after].map((v) => v.volume_mm3.toFixed(0)), ["16000", "16400"]);
  }
  assert.deepEqual(await run(sheet(2, -0), sheet(2)), []);
  // Both sides of a tilted plane make a closed mesh without a volume, only with rounding.
  const plane = (start) => {
    const at = (i, j) => [i * 7.3, j * 5.1, i * 0.37 + j * 0.91], list = [];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++)
      for (const t of [[at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)]]) list.push(t, t.toReversed());
    return list.map((t) => [0, 1, 2].map((k) => t[(k + start) % 3]));
  };
  for (const start of [0, 1, 2]) assert.deepEqual(await run(plane(0), plane(start).reverse()), []);
});

test("a vertex that no triangle uses does not count", async () => {
  // A triangle whose corners are the vertices that order names. The other vertices are 300 away.
  const corners = [[0, 0, 0], [40, 0, 0], [0, 40, 0]], far = [300, 0, 0];
  const vertices = (count, order) => Array.from({ length: count }, (_, i) => corners[order.indexOf(i)] ?? far);
  const threeMF = (count, order) => file("part.3mf", zipSync({ "3D/3dmodel.model": strToU8(
    `<model unit="millimeter"><resources><object id="1" name="part"><mesh><vertices>${vertices(count, order).map(([x, y, z]) =>
      `<vertex x="${x}" y="${y}" z="${z}"/>`).join("")}</vertices><triangles><triangle v1="${order[0]}" v2="${order[1]}" v3="${order[2]}"/></triangles></mesh></object></resources>` +
    '<build><item objectid="1"/></build></model>') }));
  const glTF = (count, order) => {
    const data = Buffer.concat([Buffer.from(new Float32Array(vertices(count, order).flat().map((v) => v / 1000)).buffer), Buffer.from(new Uint32Array(order).buffer)]);
    return file("part.gltf", JSON.stringify({
      asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: "part" }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      buffers: [{ byteLength: data.length, uri: "data:application/octet-stream;base64," + data.toString("base64") }],
      bufferViews: [{ buffer: 0, byteLength: 12 * count }, { buffer: 0, byteOffset: 12 * count, byteLength: 12 }],
      accessors: [{ bufferView: 0, type: "VEC3", componentType: 5126, count, min: [0, 0, 0], max: [1, 1, 1] }, { bufferView: 1, type: "SCALAR", componentType: 5125, count: 3 }],
    }));
  };
  for (const make of [threeMF, glTF]) {
    for (const [a, b] of [[make(3, [0, 1, 2]), make(4, [0, 1, 2])], [make(5, [0, 1, 3]), make(5, [4, 2, 1])]]) {
      const { report, scene } = await compare(a, b, noCad);
      assert.deepEqual([report.changes, report.remarks], [[], undefined]);
      // The view fits what is in the scene.
      for (const { positions, index } of scene.meshes) {
        assert.equal(positions.length, 9);
        assert.ok(Math.max(...positions) < 41);
        assert.deepEqual([...index].sort(), [0, 1, 2]);
      }
    }
  }
});

test("a difference below the threshold is not reported as no change", async () => {
  // A 300 mm plate with a 6 mm block, in the unit that scale gives. ASCII STL, one facet per triangle.
  const plate = (scale, x = 40, height = 6, note = "plate") => {
    const list = [[[0, 0, 0], [300, 300, 10]], [[x, 40, 10], [6, 6, height]]];
    const quads = [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
    const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
    const facets = list.flatMap(([at, size]) => quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]]).map((t) =>
      "facet normal 0 0 0\nouter loop\n" + t.map((i) => "vertex " + corners[i].map((v, k) => (at[k] + v * size[k]) * scale).join(" ") + "\n").join("") + "endloop\nendfacet\n"));
    return file("plate.stl", `solid ${note}\n${facets.join("")}endsolid ${note}\n`);
  };
  const run = async (a, b, settings = {}) => (await compare(a, b, noCad, { ...defaults, ...settings })).report;
  const peak = (report) => report.changes.map((c) => +c.evidence.max_sample_mm.toFixed(2));
  const hidden = async (...args) => {
    const { changes, remarks = [], notes } = await run(...args);
    const [{ kind, text, differs } = {}] = remarks;
    assert.deepEqual([changes.length, kind, differs], text ? [0, "below_threshold", true] : [0, undefined, undefined]);
    assert.equal(notes.includes(text), Boolean(text));
    return text;
  };
  for (const [edited, gap] of [[plate(0.001, 100), 6], [plate(0.001, 40, 9), 3]]) {
    assert.equal(await hidden(plate(0.001), edited), `The surfaces differ by up to ${gap / 1000} mm (${gap} µm), too little to be listed as a change at the threshold of 0.15 mm. ` +
      "A surface threshold of 0.001 mm shows where. " +
      "The model is 0.42 mm across, read as mm. If that is not its size, change the unit setting.");
    assert.deepEqual(peak(await run(plate(0.001), edited, { base: "m", head: "m" })), [gap]);
  }
  // The size of the model does not matter. A found change needs no such text.
  assert.match(await hidden(plate(0.005), plate(0.005, 100)), /up to 0\.03 mm \(30 µm\).* 2\.1 mm across/);
  const { changes, remarks } = await run(plate(1), plate(1, 100));
  assert.deepEqual([changes[0].category, remarks], ["geometry_modified", undefined]);
  // The same surfaces are unchanged, also with a new header or other triangles.
  assert.equal(await hidden(plate(0.001), plate(0.001, 40, 6, "exported again")), undefined);
  assert.equal(await hidden(plate(0.001), file("plate.obj", new TextDecoder().decode(blocks([[[0, 0, 0], [0.3, 0.3, 0.01]], [[0.04, 0.04, 0.01], [0.006, 0.006, 0.006]]]).bytes))), undefined);
  // A one-part-per-million scale change actually moves the outer corners of a
  // 300 mm plate by about 0.42 µm (hypot(0.0003, 0.0003, 0.00001)). The
  // decimal STL contains this change, so do not treat it as unchanged merely
  // because the old world-coordinate rounding heuristic missed it.
  assert.match(await hidden(plate(1), plate(1.000001)), /up to 0\.00042 mm \(0\.42 µm\), too little/);
  const chip = (d) => blocks([[[0, 0, 0], [2 + d, 1.2, 0.6]]]);
  assert.equal(await hidden(chip(0), chip(0.00005)), undefined);
  // The smallest threshold may not show a difference of its own size.
  assert.match(await hidden(chip(0), chip(0.001)), /up to 0\.001 mm \(1 µm\), too little (?!.*shows where)/);
  // The triangles of an exact model are ours. Written in another way it gets other ones, which can hide a tiny edit.
  const path = "../fixtures/controlled/c03_reexport_nurbs/";
  let cad;
  const { report } = await compare(file(path + "base.step"), file(path + "head.step"), () => (cad ??= occt()));
  const text = "The surfaces differ by up to 0.05 mm (50 µm), too little to be listed as a change at the threshold of 0.15 mm. That can be a small edit or another export of the same shape.";
  assert.deepEqual([report.changes, report.remarks], [[], [{ kind: "below_threshold", text, differs: true, parts: report.remarks[0].parts }]]);
  assert.deepEqual(partsOf(report, text).listed.map(({ name, count, size }) => count + name + " " + size), ["4 × foot_pad up to 0.05 mm", "2 × motor_mount up to 0.049 mm", "4 × leg_tube up to 0.049 mm",
    "base_plate 0.021 mm", "12 × m5_screw up to 0.018 mm", "2 × carriage_plate up to 0.018 mm", "2 × linear_rail up to 0.016 mm", "8 × m3_screw up to 0.012 mm"]);
});

// A plate and a bolt as a glTF with materials, in metres. The image stands for any file: nothing decodes it.
const painted = ({ thick = 0.008, image = "red", uri, wide = 1, colour = [1, 1, 1, 1], names = ["wood", "steel"], order = [0, 1], plain = false, bin = [], edit } = {}) => {
  const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const box = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  const views = [
    ...[[0.06, 0.04, thick], [0.006, 0.006, 0.02]].map((size) => new Float32Array(corners.flatMap((c) => c.map((v, i) => v * size[i])))),
    new Uint32Array(box), new Float32Array(corners.flatMap(([x, y]) => [x * wide, y])),
    Buffer.from(image.padEnd(16)), ...bin,
  ].map((v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength));
  const bytes = Buffer.concat(views);
  const starts = views.map((_, i) => views.slice(0, i).reduce((n, v) => n + v.length, 0));
  const vec = (bufferView, type) => ({ bufferView, componentType: type === "SCALAR" ? 5125 : 5126, type, count: type === "SCALAR" ? 36 : 8, min: [0, 0, 0], max: [1, 1, 1] });
  const material = (i) => (i ? { name: names[1], pbrMetallicRoughness: { metallicFactor: 0.5 } }
    : { name: names[0], pbrMetallicRoughness: { baseColorFactor: colour, ...(plain ? {} : { baseColorTexture: { index: order.indexOf(0) } }) } });
  const doc = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: "plate", mesh: 0 }, { name: "bolt", mesh: 1, translation: [0.01, 0.01, 0.008] }],
    meshes: [0, 1].map((i) => ({ primitives: [{ attributes: { POSITION: i, TEXCOORD_0: 3 }, indices: 2, material: order[i] }] })),
    materials: order.map(material),
    ...(plain ? {} : { textures: order.map((_, source) => ({ source })), images: order.map((i) => (!i && uri ? { uri } : { bufferView: i ? 0 : 4, mimeType: "image/png" })) }),
    accessors: [vec(0, "VEC3"), vec(1, "VEC3"), vec(2, "SCALAR"), vec(3, "VEC2")],
    bufferViews: views.map((v, i) => ({ buffer: 0, byteOffset: starts[i], byteLength: v.length })),
    buffers: [{ byteLength: bytes.length, uri: "data:application/octet-stream;base64," + bytes.toString("base64") }],
  };
  edit?.(doc);
  return file("model.gltf", JSON.stringify(doc));
};
const reviewed = async (a, b) => (await compare(a, b, noCad)).report;

test("a glTF with textures is compared by its shape, and its look by what is written", async () => {
  const rows = (report) => report.changes.map((c) => [c.name, c.category]);
  const taller = [["plate", "geometry_modified"]];
  const plain = await reviewed(painted({ plain: true }), painted({ plain: true, thick: 0.016 }));
  assert.deepEqual([rows(plain), plain.remarks], [taller, undefined]);
  const textured = await reviewed(painted(), painted({ thick: 0.016 }));
  assert.deepEqual(rows(textured), taller);
  // The part is listed already, so this counts as no other difference.
  assert.deepEqual(textured.remarks, [{ kind: "left_out", differs: false, text: "Left out: 1 texture. Where colours and textures sit on 1 part was not compared." }]);

  const said = async (a, b) => {
    const report = await reviewed(a, b);
    assert.deepEqual(report.changes, []);
    return report.remarks?.map((r) => r.text.replace(/^Left out: \d+ (texture|material)s?\. /, "") + r.differs).join();
  };
  const same = "The same in both files.false", differs = "The material or texture of 1 part differs.true";
  const open = "Where colours and textures sit on 1 part was not compared.true";
  // The same picture packed in another way is another file too, and nobody unpacks it.
  const packed = "The image files of 1 part differ, and may still show the same.true";
  assert.equal(await said(painted(), painted({ image: "blue" })), packed);
  assert.equal(await said(painted(), painted({ image: "blue", colour: [1, 0, 0, 1] })), differs);
  assert.equal(await said(painted(), painted({ image: "blue", wide: 2 })), differs); // the place of the picture too
  // Two materials with a picture each. When a picture went elsewhere, more than its file changed.
  const two = ({ wood = "red", steel = "gray", edit } = {}) => painted({ image: wood, bin: [Buffer.from(steel.padEnd(16))], edit: (d) => {
    d.images[1].bufferView = 5;
    d.materials[1].pbrMetallicRoughness.baseColorTexture = { index: 1 };
    edit?.(d);
  } });
  const again = { wood: "red again", steel: "gray again" }, both = differs.replace("1 part differs", "2 parts differs");
  const swap = (list, key) => { [list[0][key], list[1][key]] = [list[1][key], list[0][key]]; };
  const meshes = (d) => swap(d.meshes.map((m) => m.primitives[0]), "material");
  assert.equal(await said(two(), two(again)), packed.replace("1 part", "2 parts"));
  assert.equal(await said(two(), two({ ...again, wood: "red" })), packed);
  assert.equal(await said(two(), two({ edit: (d) => swap(d.textures, "source") })), both);
  assert.equal(await said(two(), two({ edit: (d) => { d.textures[0].source = 1; } })), differs); // the picture of the other
  assert.equal(await said(two(), two({ edit: meshes })), both);
  assert.equal(await said(two(), two({ ...again, edit: meshes })), both);
  const bumps = (index) => (d) => {
    d.materials[0].normalTexture = { index: 1 - index };
    d.materials[0].pbrMetallicRoughness.baseColorTexture.index = index;
  };
  assert.equal(await said(two({ edit: bumps(0) }), two({ edit: bumps(1) })), differs);
  assert.equal(await said(two({ edit: bumps(0) }), two({ ...again, edit: bumps(0) })), packed.replace("1 part", "2 parts"));
  for (const other of [{ colour: [1, 0, 0, 1] }, { names: ["oak", "steel"] },
    { edit: (d) => { d.materials[0].pbrMetallicRoughness.baseColorTexture.extensions = { KHR_texture_transform: { scale: [2, 2] } }; } },
    { edit: (d) => { d.materials[0].extensions = { KHR_materials_unlit: {} }; } },
    { edit: (d) => { d.materials[0].extensions = { KHR_materials_ior: { ior: 1.4 } }; } },
    { edit: (d) => { d.textures[0].sampler = 0; d.samplers = [{ magFilter: 9728 }]; } },
    { edit: (d) => { d.textures[0].extensions = { EXT_texture_webp: { source: 1 } }; } },
    { edit: (d) => { d.accessors.push({ ...d.accessors[1], componentType: 5126 }); d.meshes[0].primitives[0].attributes.COLOR_0 = 4; } }])
    assert.equal(await said(painted(), painted(other)), differs, JSON.stringify(other));
  // Another place of a texture cannot be told from another export of the same one. A turn of a part that looks
  // the same without its texture is not listed, so it is no better.
  assert.equal(await said(painted(), painted({ wide: 2 })), open);
  const half = { rotation: [0, 0, 1, 0], translation: [0.06, 0.04, 0] };
  assert.equal(await said(painted(), painted({ edit: (d) => { Object.assign(d.nodes[0], half); } })), open);
  assert.equal(await said(painted({ plain: true }), painted({ plain: true, edit: (d) => { Object.assign(d.nodes[0], half); } })), undefined);
  assert.equal(await said(painted(), painted({ edit: (d) => { d.meshes.forEach((m, i) => { m.primitives[0].material = 1 - i; }); } })),
    "The material or texture of 2 parts differs.true");
  // Several materials on one part. The same faces in other pieces are the same. Area, centre and spread can tell
  // that something is different, but not that nothing is.
  const cut = (...runs) => (d) => {
    d.materials.push({ name: "red", pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } });
    let start = 0;
    d.meshes[1].primitives = runs.map(([material, count]) => {
      d.accessors.push({ ...d.accessors[2], count, byteOffset: 4 * ((start += count) - count) });
      return { attributes: { POSITION: 1 }, indices: d.accessors.length - 1, material };
    });
  };
  for (const plain of [true, false]) {
    const of = (...runs) => painted({ plain, edit: cut(...runs) }), none = plain ? undefined : same;
    const end = of([2, 6], [1, 30]);
    assert.equal(await said(end, of([2, 3], [2, 3], [1, 12], [1, 18])), none);
    assert.equal(await said(end, of([1, 30], [2, 6])), differs);
    assert.equal(await said(of([1, 12], [2, 6], [1, 6], [2, 6], [1, 6]), of([1, 18], [2, 6], [1, 6], [2, 6])), differs); // same area and centre
    const turned = (rotation, translation) => painted({ plain, edit: (d) => { cut([2, 6], [1, 30])(d); Object.assign(d.nodes[1], { rotation, translation }); } });
    // Half a turn puts the red end on top, and nothing else shows it. A quarter turn on its side is listed.
    assert.equal(await said(end, turned([1, 0, 0, 0], [0.01, 0.016, 0.028])), open);
    const { report } = await compare(end, turned([Math.SQRT1_2, 0, 0, Math.SQRT1_2], [0.01, 0.01, 0.008]), noCad);
    assert.deepEqual([rows(report), report.remarks?.map((r) => r.differs)], [[["bolt", "position_modified"]], plain ? undefined : [false]]);
  }
  // A checker with its two colours exchanged has the same area, and almost the same centre and spread.
  const checker = (odd, n = 20) => {
    const fields = [0, 1].map((colour) => Array.from({ length: n * n }, (_, i) => [i % n, Math.floor(i / n)])
      .filter(([x, y]) => (x + y + odd) % 2 === colour)
      .flatMap(([x, y]) => [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]].flatMap(([u, v]) => [(x + u) / 200, (y + v) / 200, 0])));
    return painted({ plain: true, bin: fields.map((f) => Float32Array.from(f)), edit: (d) => {
      d.meshes[0].primitives = fields.map((f, i) => ({ material: i, attributes: { POSITION: d.accessors.push({ ...d.accessors[0], bufferView: 5 + i, count: f.length / 3 }) - 1 } }));
    } });
  };
  assert.equal(await said(checker(0), checker(0)), undefined);
  assert.equal(await said(checker(0), checker(1)), open);

  // A triangle can start at any corner. One that is turned inside out does not look the same.
  const first = (...corners) => painted({ bin: [new Uint32Array(corners)], edit: (d) => {
    const { primitives } = d.meshes[0], part = (view) => ({ ...primitives[0], indices: d.accessors.push({ ...d.accessors[2], ...view }) - 1 });
    d.meshes[0].primitives = [part({ count: 3, bufferView: 5 }), part({ count: 33, byteOffset: 12 })];
  } });
  assert.equal(await said(first(0, 2, 1), first(2, 1, 0)), same);
  const turned = "1 part is no longer a closed mesh: faces are missing, turned inside out or do not meet.true";
  assert.equal(await said(first(0, 2, 1), first(0, 1, 2)), turned + "," + open);

  // Another order, defaults that are written out, rounded numbers and numbers from an exporter are no difference.
  assert.equal(await said(painted(), painted({ order: [1, 0] })), same);
  assert.equal(await said(painted({ colour: [0.8, 0.1, 0.1, 1] }), painted({ colour: [0.8, 0.1, 0.1, 1].map(Math.fround), names: ["wood.001", "steel"], edit: (d) => {
    Object.assign(d.materials[0], { doubleSided: false, alphaMode: "OPAQUE", emissiveFactor: [0, 0, 0], extras: { tool: 1 } });
    d.textures[0].sampler = 0;
    d.samplers = [{ magFilter: 9729, wrapS: 10497 }];
    d.materials[0].extensions = { KHR_materials_ior: { ior: 1.5 }, KHR_materials_clearcoat: { clearcoatFactor: 0 } };
  } })), same);

  assert.equal(await said(painted({ colour: [0.20005, 0.1, 0.1, 1] }), painted({ colour: [0.20005, 0.1, 0.1, 1].map(Math.fround) })), same);

  // A colour counts without a texture as well.
  assert.equal(await said(painted({ plain: true }), painted({ plain: true })), undefined);
  assert.equal(await said(painted({ plain: true }), painted({ plain: true, colour: [1, 0, 0, 1] })), differs);
  // A file beside the model is not opened. An image inside the text is.
  assert.equal(await said(painted({ uri: "wood.png" }), painted({ uri: "wood.png" })), "1 texture in a separate file was not compared.true");
  assert.equal(await said(painted(), painted({ uri: "data:image/png;base64," + Buffer.from("red".padEnd(16)).toString("base64") })), same);
  assert.equal(await said(painted({ uri: "data:image/svg+xml,%3Csvg/%3E" }), painted({ uri: "data:image/svg+xml,%3Csvg/%3E" })), same);
  // The fallback of a WebP image, and a material that is only described in the list of its extension.
  const webp = (image) => painted({ image, edit: (d) => { d.textures[0] = { source: 0, extensions: { EXT_texture_webp: { source: 1 } } }; } });
  assert.equal(await said(webp("red"), webp("blue")), packed);
  const listed = (name) => painted({ edit: (d) => {
    d.extensions = { NV_materials_mdl: { functionCalls: [{ functionName: name }] } };
    d.materials[0].extensions = { NV_materials_mdl: { functionCall: 0 } };
  } });
  assert.equal(await said(listed("oak"), listed("pine")), differs);
  const box = (name, at, size, n) => new TextDecoder().decode(blocks([[at, size]]).bytes).replace("o part", "o " + name)
    .replace(/^f .*$/gm, (line) => line.replace(/\d+/g, (v) => Number(v) + 8 * n));
  const obj = file("model.obj", box("plate", [0, 0, 0], [60, 40, 8], 0) + box("bolt", [10, 10, 8], [6, 6, 20], 1));
  assert.equal(await said(painted(), obj), "Only one of the files is a glTF, so the look was not compared.true");
  assert.equal(await said(painted({ plain: true }), obj), undefined);
});

test("quantized and meshopt-compressed glTF files are read", async () => {
  const plain = painted({ plain: true });
  const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  // The corners as whole numbers of a 65535th, which the node scales back.
  const whole = painted({ plain: true, bin: [Uint16Array.from(corners.flatMap((c) => [...c.map((v) => v * 65535), 0]))], edit: (d) => {
    d.bufferViews[5].byteStride = 8;
    d.accessors.push({ ...d.accessors[0], bufferView: 5, componentType: 5123, normalized: true });
    d.meshes[0].primitives[0].attributes.POSITION = 4;
    d.nodes[0].scale = [0.06, 0.04, 0.008];
    d.extensionsUsed = d.extensionsRequired = ["KHR_mesh_quantization"];
  } });
  // The corners and triangles of the plate, written by meshoptimizer 1.1.1.
  const packed = [
    "oAEzMwAA4eLh4gEzMwAAe3x7fAEzMwAA6unq6QEzMwAAenl6eQEMzAAAFBMUAQzMAABRUlEBDMwAAEZFRgEMzAAAenl6AQDAAADeAQDAAAAkAQDAAAAGAQDAAAB4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    "4f4u/w5yA8EC3wKFH/AE/wICAgAAAHaHVmd4qYZliWiYAWkAAA==",
  ].map((text) => Uint8Array.from(Buffer.from(text, "base64")));
  const compressed = (count = 8, name = "EXT_meshopt_compression") => painted({ plain: true, bin: packed, edit: (d) => {
    const unpack = (view, more) => d.bufferViews.push({ buffer: 1, byteOffset: more.at, byteLength: more.byteStride * more.count,
      extensions: { [name]: { ...d.bufferViews[view], ...more } } }) - 1;
    d.accessors.push({ ...d.accessors[0], bufferView: unpack(5, { at: 0, byteStride: 12, count, mode: "ATTRIBUTES" }) },
      { ...d.accessors[2], bufferView: unpack(6, { at: 96, byteStride: 4, count: 36, mode: "TRIANGLES" }) });
    d.meshes[0].primitives[0] = { ...d.meshes[0].primitives[0], attributes: { POSITION: 4 }, indices: 5 };
    d.buffers.push({ byteLength: 240, extensions: { [name]: { fallback: true } } });
    d.extensionsUsed = d.extensionsRequired = [name];
  } });
  for (const other of [whole, compressed(), compressed(8, "KHR_meshopt_compression")]) {
    const report = await reviewed(plain, other);
    assert.deepEqual([report.changes, report.remarks], [[], undefined]);
    assert.deepEqual((await reviewed(painted({ plain: true, thick: 0.016 }), other)).changes.map((c) => c.name), ["plate"]);
  }
  await assert.rejects(model(compressed(1e9), "mm", noCad), /larger than 100 MB when unpacked/);
});

test("only the images that a glTF uses are read, and each one once", async () => {
  // Many views of the same 2 MB. Reading them all would be 4 GB.
  const shared = (used, size = 2 ** 21) => painted({ image: "x".repeat(size), edit: (d) => {
    const { byteOffset } = d.bufferViews[4];
    d.images = Array.from({ length: 2000 }, (_, i) => ({ bufferView: d.bufferViews.push({ buffer: 0, byteOffset: byteOffset + 4 * i, byteLength: size - 8000 }) - 1 }));
    d.textures = d.images.map((_, source) => ({ source }));
    d.materials.push(...d.images.slice(0, used).map((_, index) => ({ emissiveTexture: { index } })));
    d.meshes[1].primitives = d.meshes[1].primitives.concat(d.materials.slice(2).map((_, i) => ({ ...d.meshes[1].primitives[0], material: 2 + i })));
  } });
  const { images } = await model(shared(3), "mm", noCad);
  assert.equal(images.length, 1); // the same bytes
  await assert.rejects(model(shared(60), "mm", noCad), /images in the glTF are larger than 100 MB/);
});

test("a part with other colors is listed, and where colors are not read that is said", async () => {
  // A box of six faces. Each has its color as the CAD kernel gives it, from 0 to 1.
  const corners = [[0, 0, 0], [30, 0, 0], [30, 20, 0], [0, 20, 0], [0, 0, 10], [30, 0, 10], [30, 20, 10], [0, 20, 10]];
  const sides = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const box = ({ colors = [], color, width = 30, x = 0, mark, ranges, name = "gear", map = (at) => at, other }) => {
    const faces = sides.map((side) => side.map((n) => corners[n].map((v, k) => (k ? v : x + (v * width) / 30))));
    if (mark) faces.push([[0, 0], [2, 0], [2, 2], [0, 2]].map(([u, v]) => [mark.x + u, 9 + v, mark.z ?? 9.99])); // a small one in the top
    const order = faces.map((_, i) => (other ? faces.length - 1 - i : i));
    const array = order.map((n) => faces[n]).flatMap((face) => { const [a, b, c, d] = face.map(map); return [a, b, c, a, c, d].flat(); });
    return { name, color, attributes: { position: { array } }, index: { array: Array.from({ length: 6 * faces.length }, (_, i) => i) },
      brep_faces: ranges ?? order.map((n, i) => ({ first: 2 * i, last: 2 * i + 1, color: colors[n] ?? null })) };
  };
  const read = ([n], revisions) => ({ success: true, root: { name: "", meshes: revisions[n].map((_, i) => i), children: [] }, meshes: revisions[n].map((part) => part.mesh ?? box(part)) });
  const review = async (old, now, names = ["a.step", "b.stp"]) => {
    const reader = () => ({ ReadStepFile: (bytes) => read(bytes, [old, now]), ReadIgesFile: (bytes) => read(bytes, [old, now]) });
    const { report } = await compare(...names.map((name, i) => file(name, new Uint8Array([i]))), reader);
    return [report.changes.map((c) => [c.category, c.name, ...(c.field ? [c.field, c.before, c.after] : [])]), report.remarks?.map((r) => r.text)];
  };
  const red = [1, 0, 0], gray = [0.5, 0.5, 0.5], black = [0, 0, 0];
  const other = (before, after) => [[["metadata_changed", "gear", "color", before, after]], undefined];
  const none = [[], undefined];
  assert.deepEqual(await review([{ color: red }], [{ color: gray }]), other("#ff0000", "#bcbcbc"));
  assert.deepEqual(await review([{}], [{ color: red }]), other("none", "#ff0000"));
  assert.deepEqual(await review([{ color: red }], [{ color: red, colors: [gray] }]), other("#ff0000", "#ff0000, #bcbcbc"));
  // The top is gray now, and the bottom was. Both files have the same colors, and the same share of each.
  assert.deepEqual(await review([{ color: red, colors: [gray] }], [{ color: red, colors: [red, gray] }]), other("#ff0000, #bcbcbc", "#ff0000, #bcbcbc on other faces"));
  assert.deepEqual(await review([{ color: red, colors: [gray] }], [{ color: red, colors: [gray, gray] }]), other("#ff0000, #bcbcbc", "#bcbcbc, #ff0000 on other faces"));
  // Top and bottom were gray, now the front and the back are: the centre is the same, the share is not.
  assert.deepEqual(await review([{ color: red, colors: [gray, gray] }], [{ color: red, colors: [red, red, gray, red, gray] }]), other("#bcbcbc, #ff0000", "#ff0000, #bcbcbc on other faces"));
  // A mark that lies a little deeper moved and took its color along. That is an edit of the shape, too small to be
  // listed, and no face has another color. Without a depth it is the surface around it that has other colors now.
  const marked = (x, z) => [{ color: red, colors: [,,,,,, gray], mark: { x, z } }];
  const [rows, [below]] = await review(marked(4), marked(4.8));
  assert.deepEqual(rows, []);
  assert.match(below, /^The surfaces differ by up to/);
  assert.deepEqual((await review(marked(4, 10), marked(14, 10)))[0], other("#ff0000, #bcbcbc", "#ff0000, #bcbcbc on other faces")[0]);
  assert.deepEqual((await review(marked(4), [{ ...marked(4)[0], colors: [, red, , , , , gray] }]))[0], []);
  assert.deepEqual((await review(marked(4), [{ ...marked(4)[0], colors: [, , gray, , , , red] }]))[0], other("#ff0000, #bcbcbc", "#ff0000, #bcbcbc on other faces")[0]);
  assert.deepEqual((await review(marked(4), marked(8)))[0], []);
  // A color can also cover many faces in one range, as in a mesh. Here one face went to the other color.
  const upTo = (n) => [{ ranges: [{ first: 0, last: 2 * n - 1, color: red }, { first: 2 * n, last: 11, color: gray }] }];
  assert.deepEqual(await review(upTo(3), upTo(4)), other("#ff0000, #bcbcbc", "#ff0000, #bcbcbc on other faces"));
  const back = (n) => [{ other: true, ranges: [{ first: 0, last: 11 - 2 * n, color: gray }, { first: 12 - 2 * n, last: 11, color: red }] }];
  assert.deepEqual(await review(upTo(3), back(3)), none);
  assert.deepEqual((await review(upTo(3), back(4)))[0].map(([, , , , after]) => after), ["#ff0000, #bcbcbc on other faces"]);
  // A small face with another color is less than 1% of the surface, and still a face.
  const spot = (color) => [{ color: red, colors: [gray, , , , , , color], mark: { x: 4 } }];
  assert.deepEqual((await review(spot(gray), spot(red)))[0].map(([, , , , after]) => after), ["#ff0000, #bcbcbc on other faces"]);
  // The whole model moved with its colors. One part has them on another face as well.
  const row = (shift, last) => [0, 100, 250, 450, 700, 1000].map((x, i) => ({ x: x + shift, name: "part " + "abcdef"[i], width: 20 + 3 * i, color: red, colors: i === 5 && last ? [, gray] : [gray] }));
  assert.deepEqual(await review(row(0), row(70)), none);
  assert.deepEqual((await review(row(0), row(70, true)))[0], [["metadata_changed", "part f", "color", "#ff0000, #bcbcbc", "#ff0000, #bcbcbc on other faces"]]);
  // Two faces swapped their colors, and the part moved, turned or shifted a little as well, or no face is quite
  // where it was. The faces still lie on each other. Without the swap no color is listed.
  const colors = ({ report }) => [report.changes.filter((c) => c.field === "color").map((c) => c.after), report.changes.some((c) => c.field !== "color")];
  const whole = async (old, now) => compare(file("a.step", new Uint8Array([0])), file("b.step", new Uint8Array([1])),
    () => ({ ReadStepFile: (bytes) => read(bytes, [old, now]) }));
  const swapped = "#ff0000, #bcbcbc on other faces", top = [, gray], bottom = [gray];
  const turn = ([x, y, z]) => [-y, x, z], nudge = (at) => at.map((v) => v + 0.003), grow = (at) => at.map((v) => 0.003 + 1.0005 * v);
  for (const [how, change, listed] of [["moved", { x: 50 }, true], ["shifted", { map: nudge }, false], ["grown", { map: grow }, false]]) {
    const old = [{ color: red, colors: bottom }];
    assert.deepEqual(colors(await whole(old, [{ color: red, colors: top, ...change }])), [[swapped], listed], how);
    assert.deepEqual(colors(await whole(old, [{ color: red, colors: bottom, ...change }])), [[], listed], how);
    // The same with the faces in another order, so that no triangle has its number any more.
    assert.deepEqual(colors(await whole(old, [{ color: red, colors: top, ...change, other: true }])), [[swapped], listed], how);
    assert.deepEqual(colors(await whole(old, [{ color: red, colors: bottom, ...change, other: true }])), [[], listed], how);
  }
  // A box fits after several turns, so nobody can say which side became which. A color on a larger face is found.
  const turned = "Whether the same colors are on other faces of 1 part was not compared.", side = [, , , gray];
  // Beside a list of changes, that is a detail for the Report tab.
  for (const [now, found, said] of [[top, [], [turned]], [side, ["#ff0000, #bcbcbc on other faces"], []]]) {
    const result = await whole([{ color: red, colors: bottom }], [{ color: red, colors: now, map: turn }]);
    assert.deepEqual(colors(result), [found, true]);
    assert.deepEqual([result.report.remarks, result.report.notes.filter((text) => /colors/.test(text))], [undefined, said]);
  }
  // A drum with an oval base, its side gray, drawn with other triangles after it turned. The share of a color is then a
  // little different, and that is no change of color.
  const drum = (n, map = (at) => at) => {
    const rim = (i, z) => map([30 * Math.cos((2 * Math.PI * i) / n), 20 * Math.sin((2 * Math.PI * i) / n), z]);
    const round = Array.from({ length: n }, (_, i) => i), triangles = [
      ...round.flatMap((i) => [[rim(i, 0), rim(i + 1, 0), rim(i + 1, 12)], [rim(i, 0), rim(i + 1, 12), rim(i, 12)]]),
      ...round.map((i) => [map([0, 0, 12]), rim(i, 12), rim(i + 1, 12)]), ...round.map((i) => [map([0, 0, 0]), rim(i + 1, 0), rim(i, 0)])];
    return { mesh: { name: "drum", attributes: { position: { array: triangles.flat(2) } }, index: { array: Array.from({ length: 12 * n }, (_, i) => i) },
      brep_faces: [[0, 2, gray], [2, 3, red], [3, 4, red]].map(([from, to, color]) => ({ first: from * n, last: to * n - 1, color })) } };
  };
  const { report: finer } = await whole([drum(48)], [drum(64, turn)]);
  assert.deepEqual(finer.changes.map((c) => [c.category, c.field]), [["position_modified", undefined]]);
  // The mark moved within the part, and the part moved as well.
  assert.deepEqual(colors(await whole(marked(4), [{ ...marked(4.8)[0], x: 50, mark: { x: 54.8 } }])), [[], true]);
  // Another shape has other faces, so the places are not compared there, and that is said.
  const { report: wide } = await whole([{ color: red, colors: bottom }], [{ color: red, colors: top, width: 60 }]);
  assert.deepEqual(colors({ report: wide }), [[], true]);
  assert.deepEqual([wide.remarks, wide.notes.at(-1)], [undefined, turned]);
  // Written in another way, rounded by another program, or in a part that moved or grew: the same colors.
  assert.deepEqual(await review([{ color: red }], [{ colors: sides.map(() => red) }]), none);
  assert.deepEqual(await review([{ color: gray }], [{ color: gray.map((v) => v + 0.007) }]), none);
  assert.deepEqual((await review([{ color: red, colors: [gray] }], [{ color: red, colors: [gray], x: 50 }]))[0].map(([category]) => category), ["position_modified"]);
  assert.deepEqual((await review([{ color: red, colors: [gray] }], [{ color: red, colors: [gray], width: 60 }]))[0].map(([category]) => category), ["geometry_modified"]);
  // Shades one step apart count as one in both files, and in a chain of them the order does not matter.
  const shades = [0.2158, 0.2195, 0.2232].map((v) => [v, v, v]);
  for (const some of [shades.slice(0, 2), shades])
    assert.deepEqual(await review([{ color: red, colors: some }], [{ color: red, colors: some }]), none);
  for (const [a, b, c] of [[0, 1, 2], [1, 0, 2], [2, 1, 0], [0, 2, 1]].map((order) => order.map((i) => shades[i])))
    assert.deepEqual(await review([{ color: red, colors: shades }], [{ color: red, colors: [a, b, c] }]), none);
  assert.deepEqual(await review([{ color: shades[0] }], [{ color: shades[2] }]), other("#808080", "#828282"));
  assert.deepEqual(await review([{ color: shades[1] }], [{ color: shades[0], colors: [red] }]), other("#818181", "#808080, #ff0000"));
  // An edit of the shape does not hide a new color.
  assert.deepEqual((await review([{ color: red }], [{ color: black, width: 60 }]))[0].map(([category]) => category), ["geometry_modified", "metadata_changed"]);
  // Two formats seldom agree about colors.
  assert.deepEqual(await review([{ color: red }], [{ color: gray }], ["a.step", "b.igs"]), [[], ["Colors were not compared."]]);
  assert.deepEqual(await review([{}], [{ color: gray }], ["a.step", "b.igs"]), none);

  // Faces that the reader gives as bodies of their own keep their colors when they are joined.
  const apart = (color) => sides.map((side, i) => ({ ...box({}), color: i ? red : color, index: { array: [0, 1, 2, 3, 4, 5] },
    attributes: { position: { array: box({}).attributes.position.array.slice(18 * i, 18 * i + 18) } }, brep_faces: [{ first: 0, last: 1, color: null }] }));
  const { root, meshes } = joinFaces({ name: "", meshes: sides.map((_, i) => i), children: [] }, apart(gray));
  assert.equal(root.meshes.length, 1);
  assert.deepEqual(meshes[root.meshes[0]].brep_faces.map((face) => face.color), [gray, red, red, red, red, red]);

  const dae = (diffuse) => file("part.dae", `<COLLADA version="1.4.1"><asset><unit meter="0.001"/><up_axis>Z_UP</up_axis></asset>
    <library_effects><effect id="e"><profile_COMMON><technique sid="common"><lambert><diffuse><color>${diffuse} 1</color></diffuse></lambert></technique></profile_COMMON></effect></library_effects>
    <library_materials><material id="m"><instance_effect url="#e"/></material></library_materials>
    <library_geometries><geometry id="g"><mesh><source id="p"><float_array id="pa" count="9">0 0 0 10 0 0 0 10 0</float_array><technique_common><accessor source="#pa" count="3" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>
    <vertices id="v"><input semantic="POSITION" source="#p"/></vertices><triangles count="1" material="s"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1 2</p></triangles></mesh></geometry></library_geometries>
    <library_visual_scenes><visual_scene id="s"><node id="n" name="cover"><instance_geometry url="#g"><bind_material><technique_common><instance_material symbol="s" target="#m"/></technique_common></bind_material></instance_geometry></node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>`);
  const { changes } = (await compare(dae("0.24706 0.24706 0.24706"), dae("0 0 0"), noCad)).report;
  assert.deepEqual(changes.map((c) => [c.category, c.field, c.before, c.after]), [["metadata_changed", "color", "#3f3f3f", "#000000"]]);
  const painted = await compare(dae("1 0 0"), dae("0 0 1"), noCad);
  assert.equal(changeRows(painted.report, painted.scene)[0].detail, "color #ff0000 → #0000ff");

  // These hold colors that nobody reads. Nothing is said when the files write the same about them.
  const mesh = (color) => file("part.3mf", zipSync({ "3D/3dmodel.model": strToU8(`<model unit="millimeter"><resources><basematerials id="2"><base name="a" displaycolor="${color}"/></basematerials>
    <object id="1" pid="2" pindex="0"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="9" y="0" z="0"/><vertex x="0" y="9" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`) }));
  const says = async (a, b) => (await compare(a, b, noCad)).report.remarks?.map((r) => [r.text, r.differs]);
  assert.deepEqual(await says(mesh("#FF0000"), mesh("#0000FF")), [["Colors, materials and slicer settings were not compared.", false]]);
  assert.equal(await says(mesh("#FF0000"), mesh("#FF0000")), undefined);
  const plate = (use) => file("plate.obj", `v 0 0 0\nv 1 0 0\nv 0 1 0\n${use}f 1 2 3\n`);
  assert.deepEqual(await says(plate("usemtl red\n"), plate("usemtl blue\n")), [["Colors and materials were not compared.", false]]);
  assert.equal(await says(plate("usemtl red\n"), plate("usemtl red \n# new\n")), undefined);
});

test("a search for the faces of swapped colors ends after 500,000 triangles, and that is said", async () => {
  // A strip of n triangles, half of them red. Reversed, no triangle has its number any more.
  const strip = (n, colors, reversed) => {
    const triangles = Array.from({ length: n }, (_, i) => [i, 0, 0, i + 1, 0, 0, i, 1, 0]);
    const painted = colors.map((color) => ({ color, indices: (3 * n) / 2 }));
    if (reversed) [triangles, painted].forEach((list) => list.reverse());
    return { positions: Float32Array.from(triangles.flat()), index: Uint32Array.from({ length: 3 * n }, (_, i) => i), painted };
  };
  const colors = ["#ff0000", "#808080"], swapped = ["#808080", "#ff0000"];
  const review = (...pairs) => {
    const scene = { pairs: pairs.map((_, i) => [i, i]), head: pairs.map((_, i) => ({ name: "strip " + i })) };
    const laid = pairs.map(([from]) => ({ from, offset: [0, 0, 0] }));
    const { found, open } = recolored({ parts: pairs.map(([old]) => old) }, { parts: pairs.map(([, now]) => now) }, scene, [], laid, 0.15);
    return [found.map((c) => c.name), open];
  };
  const pair = (n, reversed) => [strip(n, colors), strip(n, swapped, reversed)];
  assert.deepEqual(review(pair(260000, true)), [[], 1]);
  assert.deepEqual(review(pair(200000, true), pair(60000, true), pair(1000, true)), [["strip 0", "strip 2"], 1]);
  assert.deepEqual(review(pair(260000, false)), [["strip 0"], 0]); // the same triangles need no search
  // The page says so at once where nothing else is listed.
  const reader = () => ({ ReadStepFile: ([reversed]) => {
    const { positions, index } = strip(260000, colors, reversed), faces = [[1, 0, 0], [0.5, 0.5, 0.5]];
    if (reversed) faces.reverse();
    return { success: true, root: { name: "", meshes: [0], children: [] }, meshes: [{ name: "strip", attributes: { position: { array: positions } }, index: { array: index },
      brep_faces: faces.map((color, i) => ({ first: 130000 * i, last: 130000 * i + 129999, color })) }] };
  } });
  const { report } = await compare(file("a.step", new Uint8Array([0])), file("b.step", new Uint8Array([1])), reader);
  assert.deepEqual([report.changes, report.remarks.map((x) => [x.text, x.differs])], [[], [["Whether the same colors are on other faces of 1 part was not compared.", false]]]);
});

test("faces that the CAD kernel cannot draw are counted and are no difference", async () => {
  // A box of six faces. Some can be without triangles, and one can have a slit from corner to corner.
  const corners = [[0, 0, 0], [30, 0, 0], [30, 20, 0], [0, 20, 0], [0, 0, 10], [30, 0, 10], [30, 20, 10], [0, 20, 10]];
  const sides = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const box = ({ missing = [], slit = 0, width = 30, x = 0 }) => {
    const array = [], brep_faces = [];
    sides.forEach((side, i) => {
      const [a, b, c, d] = side.map((n) => corners[n].map((v, k) => (k ? v : x + (v * width) / 30)));
      const middle = a.map((v, k) => (v + c[k]) / 2 + (k === 2 ? slit : 0));
      const drawn = missing.includes(i) ? [] : i === 2 && slit ? [a, b, c, a, middle, d, middle, c, d] : [a, b, c, a, c, d];
      const first = array.length / 9;
      array.push(...drawn.flat());
      brep_faces.push({ first, last: array.length / 9 - 1 });
    });
    if (slit) brep_faces.push({ first: array.length / 9, last: array.length / 9 - 1 });
    return { name: "gear", attributes: { position: { array } }, index: { array: Array.from({ length: array.length / 3 }, (_, i) => i) }, brep_faces };
  };
  const review = async (...revisions) => {
    const reader = () => ({ ReadStepFile: ([n]) => ({ success: true, root: { name: "", meshes: revisions[n].map((_, i) => i), children: [] }, meshes: revisions[n].map(box) }) });
    return compare(file("a.step", new Uint8Array([0])), file("b.step", new Uint8Array([1])), reader);
  };
  const said = ({ report }) => [report.changes.map((c) => c.category), report.undrawn, report.remarks?.map((r) => r.text)];
  assert.deepEqual(said(await review([{}], [{}])), [[], undefined, undefined]);
  const both = await review([{ missing: [4] }], [{ missing: [4] }]);
  assert.deepEqual(said(both), [[], [{ name: "gear", base: 1, head: 1 }], ["The 3D view leaves out 1 face of 1 part that could not be drawn."]]);
  assert.deepEqual([both.report.remarks[0].differs, both.scene.head[0].undrawn], [false, 1]);
  assert.deepEqual(said(await review([{ missing: [4] }], [{ missing: [4], width: 40 }]))[0], ["geometry_modified"]);
  // Copies of a part are one part.
  const copies = [{ missing: [4] }, { missing: [4], x: 100 }, { missing: [3], x: 200 }];
  assert.deepEqual(said(await review(copies, copies))[2], ["The 3D view leaves out 2 faces of 2 parts that could not be drawn."]);
  // Only one revision has the hole. What else differs cannot be told.
  const one = await review([{}], [{ missing: [0, 1] }]);
  assert.deepEqual(said(one), [["geometry_inconclusive"], [{ name: "gear", base: 0, head: 2 }], ["The 3D view leaves out 2 faces of 1 part that could not be drawn."]]);
  assert.equal(one.scene.head[0].s, "geometry_inconclusive");
  assert.match(changeRows(one.report, one.scene)[0].detail, /One revision has a face that could not be drawn/);
  // Whichever faces are missing, a part that stayed is not called moved. One that moved still is.
  for (let faces = 1; faces < 63; faces++) {
    const missing = sides.flatMap((_, i) => (faces & (1 << i) ? [i] : []));
    for (const pair of [[{}, { missing }], [{ missing }, {}]]) {
      const kinds = said(await review([pair[0]], [pair[1]]))[0];
      assert.ok(!kinds.includes("position_modified"), "without " + missing);
    }
  }
  const away = await review([{}], [{ missing: [4], x: 50 }]);
  assert.deepEqual(said(away)[0], ["geometry_inconclusive", "position_modified"]);
  assert.equal(away.report.changes[1].evidence.centroid_moved_mm, 50);
  // Nobody can see a slit of 0.03 mm.
  assert.deepEqual(said(await review([{ slit: 0.03 }], [{ slit: 0.03 }])), [[], undefined, undefined]);
  assert.equal(said(await review([{ slit: 0.3 }], [{ slit: 0.3 }]))[1][0].head, 1);
});

test("exact marks change no row, so the comment and the site say the same", async () => {
  let cad;
  const read = async (path) => model(file(path), "mm", () => (cad ??= occt()));
  const pairs = [];
  for (const name of ["c04_resize_rail", "c05_add_hole", "c08_move_carriage", "c13_combined", "c15_mirror_bracket", "c16_hole_shift"])
    pairs.push(["base", "head"].map((side) => () => read(`../fixtures/controlled/${name}/${side}.step`)));
  const plate = (extra = []) => [[[0, 0, 0], [120, 80, 6]], [[20, 10, 6], [12, 12, 12]], [[70, 50, 6], [8, 20, 30]], ...extra];
  const notch = [[[45, 30, 6], [25, 25, 9]]];
  for (const place of [undefined, ([x, y, z]) => [x + 30, y - 20, z], ([x, y, z]) => [x, y, z + 1]])
    pairs.push([() => model(blocks(plate()), "mm", noCad), () => model(blocks(plate(notch), place), "mm", noCad)]);
  // A sensor of the Tap sample, whose large triangles are only off in part where it was.
  const sample = (name) => readFileSync("public/samples/voron-tap-r6-r8/" + name);
  const scene = JSON.parse(sample("scene.json")), bin = new Uint8Array(sample("geometry.bin")).buffer;
  const sensor = (side) => () => {
    const { g, m } = scene[side].find((o) => o.path.endsWith("OPB990P51Z v1 (1):1 / SOLID")), { po, v, io, i, u16 } = scene.meshes[g];
    const local = new Float32Array(bin, po, 3 * v), at = (k, axis) => m[4 * axis] * local[k] + m[4 * axis + 1] * local[k + 1] + m[4 * axis + 2] * local[k + 2] + m[4 * axis + 3];
    return { parts: [{ name: "sensor", node: "", path: [], positions: local.map((_, k) => at(k - (k % 3), k % 3)), index: Uint32Array.from(u16 ? new Uint16Array(bin, io, i) : new Uint32Array(bin, io, i)) }] };
  };
  // It rose by 1 mm and was trimmed by 0.5 mm.
  const { changes } = approximateDiff(sensor("base")(), sensor("head")(), undefined, surfaces(0.15, 1)).report;
  assert.deepEqual(changes.map(({ evidence: e }) => Number((e.max_sample_mm ?? e.centroid_moved_mm).toFixed(2))), [0.5, 1]);
  pairs.push([sensor("base"), sensor("head")]);
  let marked = 0;
  for (const [base, head] of pairs) {
    const [plain, eager] = [surfaces(0.15, 1), surfaces(0.15, 1)];
    // Marks as early as possible: every place that is tried gets them at once.
    const check = (a, b, ...rest) => {
      const found = eager(a, b, ...rest);
      if (found && a.outline) {
        for (const part of [a, b]) Object.assign(part, part.outline());
        marked++;
      }
      return found;
    };
    const run = async (surface) => approximateDiff(await base(), await head(), undefined, surface).report;
    assert.deepEqual(await run(check), await run(plain));
  }
  assert.ok(marked > pairs.length);
});
