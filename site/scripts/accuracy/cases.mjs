// Ground truth is defined by construction, not by Compair, the renderer or a CAD kernel.
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";

const input = (name, bytes) => ({ name, bytes: typeof bytes === "string" ? strToU8(bytes) : new Uint8Array(bytes) });
const mesh = (vertices, triangles) => ({ vertices, triangles });
export function box(width = 10, x = 0, reverse = false) {
  const vertices = [[x, 0, 0], [x + width, 0, 0], [x + width, 10, 0], [x, 10, 0],
    [x, 0, 10], [x + width, 0, 10], [x + width, 10, 10], [x, 10, 10]];
  const quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  return mesh(vertices, quads.flatMap(([a, b, c, d]) => reverse ? [[a, b, d], [b, c, d]] : [[a, b, c], [a, c, d]]));
}

// Open planar square, with the optional open interior deleted. Its symmetric Hausdorff
// distance from the original plate is exactly half the opening width (the center is furthest).
export function plate(hole = 0) {
  const side = 200, x = 51.123, y = 70.321;
  const rectangles = hole ? [[0, 0, side, y], [0, y + hole, side, side], [0, y, x, y + hole],
    [x + hole, y, side, y + hole]] : [[0, 0, side, side]];
  const vertices = [], triangles = [];
  for (const [x0, y0, x1, y1] of rectangles) {
    const i = vertices.length;
    vertices.push([x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]);
    triangles.push([i, i + 1, i + 2], [i, i + 2, i + 3]);
  }
  return mesh(vertices, triangles);
}

const obj = ({ vertices, triangles }, k = 1) => input("part.obj", "o part\n"
  + vertices.map((p) => "v " + p.map((v) => v * k).join(" ")).join("\n")
  + "\n" + triangles.map((t) => "f " + t.map((i) => i + 1).join(" ")).join("\n") + "\n");
const normal = (a, b, c) => {
  const v = b.map((x, i) => x - a[i]), w = c.map((x, i) => x - a[i]);
  const n = [v[1] * w[2] - v[2] * w[1], v[2] * w[0] - v[0] * w[2], v[0] * w[1] - v[1] * w[0]];
  const norm = Math.hypot(...n);
  return n.map((x) => x / norm);
};
const stl = ({ vertices, triangles }) => input("part.stl", "solid part\n" + triangles.map((t) => {
  const v = t.map((i) => vertices[i]);
  return "facet normal " + normal(...v).join(" ") + "\nouter loop\n" + v.map((p) => "vertex " + p.join(" ")).join("\n") + "\nendloop\nendfacet";
}).join("\n") + "\nendsolid part\n");
const binaryStl = ({ vertices, triangles }) => {
  const bytes = new Uint8Array(84 + 50 * triangles.length), view = new DataView(bytes.buffer);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((t, j) => {
    const v = t.map((i) => vertices[i]);
    [normal(...v), ...v].flat().forEach((n, i) => view.setFloat32(84 + 50 * j + 4 * i, n, true));
  });
  return input("part.stl", bytes);
};
const threeMF = ({ vertices, triangles }, unit = "millimeter", k = 1) => input("part.3mf", zipSync({
  "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
  "_rels/.rels": strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
  "3D/3dmodel.model": strToU8('<model unit="' + unit + '" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" name="part" type="model"><mesh><vertices>'
    + vertices.map(([x,y,z]) => '<vertex x="' + x*k + '" y="' + y*k + '" z="' + z*k + '"/>').join("")
    + '</vertices><triangles>' + triangles.map(([a,b,c]) => '<triangle v1="' + a + '" v2="' + b + '" v3="' + c + '"/>').join("")
    + '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>'),
}));
const gltf = ({ vertices, triangles }, binary = false, shift = 0) => {
  // glTF positions use meters and FLOAT accessors. The node offset is separate JSON data.
  const v = triangles.flatMap((t) => t.map((i) => vertices[i].map((x) => Math.fround(x / 1000))));
  const bin = Buffer.alloc(v.length * 12);
  v.flat().forEach((x, i) => bin.writeFloatLE(x, i * 4));
  const min = [0,1,2].map((axis) => Math.min(...v.map((p) => p[axis])));
  const max = [0,1,2].map((axis) => Math.max(...v.map((p) => p[axis])));
  const doc = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: "part", mesh: 0, translation: [shift / 1000, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, type: "VEC3", componentType: 5126, count: v.length, min, max }],
  };
  if (!binary) {
    doc.buffers[0].uri = "data:application/octet-stream;base64," + bin.toString("base64");
    return input("part.gltf", JSON.stringify(doc));
  }
  const raw = JSON.stringify(doc), json = Buffer.from(raw.padEnd(Math.ceil(raw.length / 4) * 4));
  const words = (...n) => {
    const b = Buffer.alloc(4 * n.length);
    n.forEach((x, i) => b.writeUInt32LE(x, 4 * i));
    return b;
  };
  return input("part.glb", Buffer.concat([words(0x46546c67, 2, json.length + bin.length + 28, json.length, 0x4e4f534a), json, words(bin.length, 0x004e4942), bin]));
};
const dxf = (radius, x = 3, y = 2) => input("drawing.dxf", [
  0, "SECTION", 2, "ENTITIES", 0, "CIRCLE", 5, "A", 10, x, 20, y, 40, radius, 0, "ENDSEC", 0, "EOF",
].join("\n"));
const urdf = (mass, limit = "1") => input("robot.urdf", '<robot name="r"><link name="base"><inertial><mass value="' + mass + '"/></inertial></link><link name="tip"/><joint name="joint" type="revolute"><parent link="base"/><child link="tip"/><limit lower="0" upper="' + limit + '" effort="1" velocity="1"/></joint></robot>');
const cad = (ext, name) => input("part." + ext, readFileSync(new URL("../../../fixtures/accuracy/" + name + "." + ext, import.meta.url)));

const surface = (value) => ({ kind: "surface", unit: "mm", value, errorLimit: 0.001 });
const moved = (value) => ({ kind: "movement", unit: "mm", value, errorLimit: 0.001 });
const property = (field, value, unit, errorLimit = 1e-9) => ({ kind: "property", unit, field, value, errorLimit });

// One known change per pair (or none). Numeric expectations describe input geometry rather than
// guessed exporter intent. For binary meshes, use the values actually representable in the source.
export function cases() {
  const all = [];
  const add = (format, name, base, head, category = null, measurement = null, settings = {}, detail) =>
    all.push({ id: format + "/" + name, format, base, head, settings: { base: "mm", head: "mm", tolerance: 0.001, ...settings },
      expected: { category, measurement }, detail });
  const resize = (format, id, codec, delta, origin = 0, encodedDelta = delta) =>
    add(format, id, codec(box(10, origin)), codec(box(10 + delta, origin)), encodedDelta === 0 ? null : "geometry_modified",
      encodedDelta === 0 ? null : surface(encodedDelta), {}, encodedDelta === 0 ? "Source coordinates round to the same binary values." : undefined);
  // Repeat the reported OBJ precision failures at several distances from the origin.
  for (const x of [0, 1000, 100000, 1000000]) resize("OBJ", "grow-0.02-at-" + x, obj, 0.02, x);
  for (const delta of [0.005, 0.05]) resize("OBJ", "grow-" + delta, obj, delta);
  for (const width of [0.02, 0.1, 0.5, 2]) add("OBJ", "opening-" + width, obj(plate()), obj(plate(width)), "geometry_modified", surface(width / 2));
  add("OBJ", "move-0.5", obj(box()), obj(box(10, 0.5)), "position_modified", moved(0.5));
  add("OBJ", "retriangulated", obj(box()), obj(box(10, 0, true)));
  add("OBJ", "same-at-1000000", obj(box(10, 1000000)), obj(box(10, 1000000)));
  add("OBJ", "unit-reexport", obj(box()), obj(box(), 1/25.4), null, null, { head: "in" });
  for (const x of [0, 1000000]) resize("STL-ASCII", "grow-0.02-at-" + x, stl, 0.02, x);
  add("STL-ASCII", "retriangulated", stl(box()), stl(box(10, 0, true)));
  resize("STL-binary", "grow-0.02", binaryStl, 0.02, 0, Math.fround(10.02) - Math.fround(10));
  // At a large x, 0.02 mm is not present in the actual binary STL input. Do not score this as a missed edit.
  resize("STL-binary", "source-quantization-control", binaryStl, 0.02, 1000000, Math.fround(1000010.02) - Math.fround(1000010));
  resize("3MF", "grow-0.02", threeMF, 0.02);
  resize("3MF", "grow-0.02-at-1000000", threeMF, 0.02, 1000000);
  add("3MF", "unit-reexport", threeMF(box()), threeMF(box(), "inch", 1/25.4));
  const deltaFloatMeters = (Math.fround(10.02 / 1000) - Math.fround(10 / 1000)) * 1000;
  resize("glTF", "grow-0.02", gltf, 0.02, 0, deltaFloatMeters);
  add("glTF", "grow-0.02-at-node-offset", gltf(box(), false, 1000000), gltf(box(10.02), false, 1000000), "geometry_modified", surface(deltaFloatMeters));
  add("glTF", "node-move-0.5", gltf(box()), gltf(box(), false, 0.5), "position_modified", moved(0.5));
  add("GLB", "grow-0.02", gltf(box(), true), gltf(box(10.02), true), "geometry_modified", surface(deltaFloatMeters));
  add("glTF/GLB", "encoding-reexport", gltf(box()), gltf(box(), true));
  add("OBJ/STL", "encoding-reexport", obj(box()), stl(box()));
  for (const ext of ["step", "iges", "brep"]) {
    const format = ext.toUpperCase();
    add(format, "grow-0.02", cad(ext, "box"), cad(ext, "box-grown"), "geometry_modified", surface(0.02));
    add(format, "move-0.5", cad(ext, "box"), cad(ext, "box-moved"), "position_modified", moved(0.5));
    add(format, "same", cad(ext, "box"), cad(ext, "box"));
  }
  add("DXF", "radius-0.02", dxf(5), dxf(5.02), "property_changed", property("radius (mm)", 0.02, "mm"));
  add("DXF", "radius-0.02-at-1000000", dxf(5, 1000000), dxf(5.02, 1000000), "property_changed", property("radius (mm)", 0.02, "mm"));
  add("DXF", "unit-reexport", dxf(5, 0, 0), dxf(5/25.4, 0, 0), null, null, { head: "in" });
  add("URDF", "mass-0.00001", urdf("1"), urdf("1.00001"), "property_changed", property("mass (kg)", 0.00001, "kg"));
  add("URDF", "limit-0.001", urdf("1"), urdf("1", "1.001"), "property_changed", property("limit upper (rad)", 0.001, "rad"));
  add("URDF", "numeric-spelling", urdf("1"), urdf("1.0000", "1.0000"));
  // Named source entities and before/after values below are prescribed by
  // the constructors, not derived from any comparator output.
  const expectedDetails = {
    "OBJ/move-0.5": { identity: "part", direction: { before: [5, 5, 5], after: [5.5, 5, 5] } },
    "glTF/node-move-0.5": { identity: "part", direction: { before: [5, 5, 5], after: [5.5, 5, 5] } },
    "STEP/move-0.5": { direction: { before: [5, 5, 5], after: [5.5, 5, 5] } },
    "IGES/move-0.5": { direction: { before: [5, 5, 5], after: [5.5, 5, 5] } },
    "BREP/move-0.5": { direction: { before: [5, 5, 5], after: [5.5, 5, 5] } },
    "DXF/radius-0.02": { identity: "CIRCLE A", direction: { before: 5, after: 5.02 } },
    "DXF/radius-0.02-at-1000000": { identity: "CIRCLE A", direction: { before: 5, after: 5.02 } },
    "URDF/mass-0.00001": { identity: "base", direction: { before: 1, after: 1.00001 } },
    "URDF/limit-0.001": { identity: "joint", direction: { before: 1, after: 1.001 } },
  };
  for (const test of all) Object.assign(test.expected, expectedDetails[test.id] ?? {});
  return all;
}
