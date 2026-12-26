import assert from "node:assert/strict";
import test from "node:test";
import { zipSync, strToU8 } from "fflate";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";

const noCAD = () => { throw new Error("Unexpected CAD reader"); };
const corners = edit => [[0,0,0],[10+edit,0,0],[10+edit,10,0],[0,10,0],[0,0,10],[10+edit,0,10],[10+edit,10,10],[0,10,10]];
const faces = [[1,4,3],[1,3,2],[5,6,7],[5,7,8],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,4,8],[3,8,7],[4,1,5],[4,5,8]];
const box = (offset, edit = 0, unit = 1, moved = 0, relative = false) => {
  const vertices = corners(edit);
  const text = [
    "o cube",
    ...vertices.map(([x,y,z]) => "v " + [(offset+x+moved)/unit,y/unit,z/unit].join(" ")),
    ...faces.map((f) => "f " + f.map(i => relative ? i - 9 : i).join(" ")),
  ].join("\n") + "\n";
  return { name: "cube.obj", bytes: new TextEncoder().encode(text) };
};
const settings = { base: "mm", head: "mm", tolerance: 0.001 };
const near = (actual, expected, eps = 1e-6) => assert.ok(Math.abs(actual - expected) < eps, String(actual) + " vs " + expected);

test("OBJ edits retain their magnitude even one kilometer from the origin", async () => {
  for (const offset of [0, 1000, 100000, 1000000, -1000000]) {
    const { report, scene } = await compare(box(offset), box(offset, .02, 1, 0, true), noCAD, settings);
    assert.equal(report.counts.geometry_modified, 1, JSON.stringify(report));
    near(report.changes[0].evidence.max_sample_mm, .02);
    assert.equal(report.same_triangles, undefined);
    // Local Float32 render geometry stays accurate, while the occurrence's matrix
    // retains the original world placement for both revisions.
    for (const [side, extra] of [["base", 0], ["head", .02]]) {
      const occ = scene[side][0], mesh = scene.meshes[occ.g];
      assert.ok(mesh.positions instanceof Float32Array);
      const xs = [...mesh.positions].filter((_, i) => i % 3 === 0).map(x => x + occ.m[3]);
      near(Math.min(...xs), offset);
      near(Math.max(...xs), offset + 10 + extra);
    }
  }
});

test("source unit conversion cannot round away a distant OBJ edit", async () => {
  const offset = 1e6;
  const base = box(offset, 0, 1000);
  const head = box(offset, .02, 1000);
  const unitSettings = { ...settings, base: "m", head: "m" };
  const parsed = await model(head, "m", noCAD);
  assert.ok(parsed.parts[0].positions instanceof Float64Array);
  const { report } = await compare(base, head, noCAD, unitSettings);
  assert.equal(report.counts.geometry_modified, 1);
  near(report.changes[0].evidence.max_sample_mm, .02);
  const same = (await compare(box(offset), base, noCAD, { ...settings, head: "m" })).report;
  assert.equal(same.changes.length, 0, JSON.stringify(same));
});

test("high-precision paths preserve unchanged meshes and world-space motion", async () => {
  const base = box(1e6, .02);
  const same = (await compare(base, base, noCAD, settings)).report;
  assert.equal(same.same_triangles, true);
  assert.equal(same.changes.length, 0);
  const { report } = await compare(base, box(1e6, .02, 1, .25), noCAD, settings);
  assert.equal(report.counts.position_modified, 1, JSON.stringify(report));
  near(report.changes[0].evidence.centroid_moved_mm, .25);
  near(report.changes[0].before[0], 1e6 + 5.01);
  near(report.changes[0].after[0], 1e6 + 5.26);
});

test("ASCII STL coordinates and 3MF build transforms retain distant decimal edits", async () => {
  const stl = edit => {
    const points = corners(edit).map(([x, y, z]) => [x + 1e6, y, z]);
    const text = "solid cube\n" + faces.map(ids =>
      "facet normal 0 0 0\nouter loop\n" + ids.map(i => "vertex " + points[i-1].join(" ")).join("\n") + "\nendloop\nendfacet"
    ).join("\n") + "\nendsolid cube\n";
    return { name: "cube.stl", bytes: strToU8(text) };
  };
  const threeMF = edit => {
    const model = '<model unit="millimeter"><resources><object id="1"><mesh><vertices>' +
      corners(edit).map(([x,y,z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join("") +
      "</vertices><triangles>" +
      faces.map(([a,b,c]) => `<triangle v1="${a-1}" v2="${b-1}" v3="${c-1}"/>`).join("") +
      '</triangles></mesh></object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 1000000 0 0"/></build></model>';
    return { name: "cube.3mf", bytes: zipSync({ "3D/3dmodel.model": strToU8(model) }) };
  };
  for (const make of [stl, threeMF]) {
    const { report } = await compare(make(0), make(.02), noCAD, settings);
    assert.equal(report.counts.geometry_modified, 1, JSON.stringify(report));
    near(report.changes[0].evidence.max_sample_mm, .02);
  }
});
