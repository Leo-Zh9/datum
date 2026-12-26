// Additional diagnostic pairs: constructed source truth, never comparator-derived.
// These are deliberately separate from the 43 qualified regression cases.
import { readFileSync } from "node:fs";
import { box } from "./cases.mjs";

const input = (name, bytes) => ({ name, bytes: typeof bytes === "string" ? new TextEncoder().encode(bytes) : new Uint8Array(bytes) });
const surface = (value) => ({ kind: "surface", unit: "mm", value, errorLimit: 0.001 });
const movement = (value) => ({ kind: "movement", unit: "mm", value, errorLimit: 0.001 });
const property = (field, unit, before, after) => ({ kind: "property", field, unit, value: Math.abs(after - before), errorLimit: 1e-9 });
const obj = ({ vertices, triangles }) => input("plate.obj", "o plate\n" + vertices.map(p => "v " + p.join(" ")).join("\n") + "\n" + triangles.map(t => "f " + t.map(i => i + 1).join(" ")).join("\n") + "\n");

// The outer square has side 200 mm. A square opening centered away from the
// diagonal is removed by tiling its surrounding rectangles. Each rectangle is
// tessellated into a grid. The maximum symmetric surface separation is exactly
// half the opening width, regardless of its grid or the order of the triangles.
export function gridPlate(hole = 0, divisions = 12) {
  const x = 51.123, y = 70.321, side = 200;
  const rectangles = hole ? [[0, 0, side, y], [0, y + hole, side, side], [0, y, x, y + hole], [x + hole, y, side, y + hole]] : [[0, 0, side, side]];
  const vertices = [], triangles = [];
  for (const [x0, y0, x1, y1] of rectangles) {
    const first = vertices.length;
    for (let j = 0; j <= divisions; j++) for (let i = 0; i <= divisions; i++) {
      // Keep exact common boundaries: interpolation at the endpoint is explicit.
      vertices.push([i === divisions ? x1 : x0 + (x1 - x0) * i / divisions, j === divisions ? y1 : y0 + (y1 - y0) * j / divisions, 0]);
    }
    for (let j = 0; j < divisions; j++) for (let i = 0; i < divisions; i++) {
      const a = first + j * (divisions + 1) + i, b = a + 1, d = a + divisions + 1, c = d + 1;
      triangles.push([a, b, c], [a, c, d]);
    }
  }
  return { vertices, triangles };
}

// Explicit COLLADA document units and Y_UP frame. The positions are decimal
// numbers in the source file, irrespective of the loader's internal precision.
function dae({ width = 10, vertexOffset = 0, parent = 0, child = 0, meter = 0.001, reverse = false } = {}) {
  const { vertices, triangles } = box(width, vertexOffset, reverse);
  const scale = 0.001 / meter;
  const positions = vertices.flat().map(x => x * scale).join(" ");
  return input("part.dae", `<?xml version="1.0" encoding="utf-8"?><COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><unit meter="${meter}"/><up_axis>Y_UP</up_axis></asset><library_geometries><geometry id="g"><mesh><source id="p"><float_array id="a" count="${vertices.length * 3}">${positions}</float_array><technique_common><accessor source="#a" count="${vertices.length}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source><vertices id="v"><input semantic="POSITION" source="#p"/></vertices><triangles count="${triangles.length}"><input semantic="VERTEX" source="#v" offset="0"/><p>${triangles.flat().join(" ")}</p></triangles></mesh></geometry></library_geometries><library_visual_scenes><visual_scene id="s"><node id="parent" name="assembly"><translate>${parent * scale} 0 0</translate><node id="part" name="part"><translate>${child * scale} 0 0</translate><instance_geometry url="#g"/></node></node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#s"/></scene></COLLADA>`);
}

// Two named occurrences share one mesh, but only the target's local transform
// changes. Coordinates in glTF are meters; node translations are JSON numbers.
function scene({ parent = 30, child = 10, reverse = false, far = 0 } = {}) {
  const { vertices, triangles } = box();
  const positions = triangles.flatMap(t => t.flatMap(i => vertices[i].map(x => Math.fround(x / 1000))));
  const bin = Buffer.alloc(positions.length * 4);
  positions.forEach((x, i) => bin.writeFloatLE(x, i * 4));
  const doc = { asset: { version: "2.0" }, scene: 0,
    scenes: [{ nodes: reverse ? [1, 0] : [0, 1] }],
    nodes: [{ name: "fixed", mesh: 0 }, { name: "assembly", translation: [(parent + far) / 1000, 0, 0], children: [2] }, { name: "target", mesh: 0, translation: [child / 1000, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: bin.length, uri: "data:application/octet-stream;base64," + bin.toString("base64") }],
    bufferViews: [{ buffer: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, type: "VEC3", count: positions.length / 3, min: [0, 0, 0], max: [Math.fround(0.01), Math.fround(0.01), Math.fround(0.01)] }],
  };
  return input("assembly.gltf", JSON.stringify(doc));
}

const robot = (ext, mass = 1, upper = 1) => input("arm." + ext, `<robot name="arm" xmlns:xacro="http://www.ros.org/wiki/xacro"><link name="base"><inertial><mass value="${mass}"/></inertial></link><link name="tip"/><joint name="elbow" type="revolute"><parent link="base"/><child link="tip"/><limit lower="0" upper="${upper}" effort="1" velocity="1"/></joint></robot>`);
const cad = (ext, name) => input("part." + ext, readFileSync(new URL("../../../fixtures/accuracy-extended/" + name + "." + ext, import.meta.url)));
const changed = (category, measurement, extra = {}) => ({ category, measurement, ...extra });
const unchanged = { category: null, measurement: null };

export function extendedCases() {
  const all = [];
  const add = (format, name, base, head, expected = unchanged, detail) => all.push({ id: format + "/" + name, format, base, head, settings: { base: "mm", head: "mm", tolerance: 0.001 }, expected: { ...expected }, detail });
  for (const hole of [0.02, 0.1, 0.5, 2]) {
    add("OBJ", "large-grid-opening-" + hole, obj(gridPlate()), obj(gridPlate(hole)), changed("geometry_modified", surface(hole / 2)), "288 versus 1152 triangles; exceeds small-mesh verifier eligibility. True distance = hole width / 2.");
  }
  add("OBJ", "large-grid-opening-reversed-0.5", obj(gridPlate(0.5)), obj(gridPlate()), changed("geometry_modified", surface(0.25)), "Filling the hole has the same symmetric surface distance.");
  add("OBJ", "large-grid-retriangulated", obj(gridPlate()), obj(gridPlate(0, 15)), unchanged, "Same planar surface; 288 versus 450 triangles.");
  add("DAE", "grow-0.02", dae(), dae({ width: 10.02 }), changed("geometry_modified", surface(0.02)));
  add("DAE", "grow-0.02-at-1000000", dae({ vertexOffset: 1000000 }), dae({ vertexOffset: 1000000, width: 10.02 }), changed("geometry_modified", surface(0.02)), "Decimal positions encode the change before loader conversion.");
  add("DAE", "grow-0.02-at-parent-offset", dae({ parent: 1000000 }), dae({ parent: 1000000, width: 10.02 }), changed("geometry_modified", surface(0.02)), "Node hierarchy places the same small source mesh at a distant origin.");
  add("DAE", "nested-move-0.5", dae({ parent: 30, child: 10 }), dae({ parent: 30, child: 10.5 }), changed("position_modified", movement(0.5), { identity: "part", direction: { before: [45, 5, 5], after: [45.5, 5, 5] } }));
  add("DAE", "unit-reexport", dae(), dae({ meter: 1 }));
  add("DAE", "retriangulated", dae(), dae({ reverse: true }));
  // Centroid values account for the position accessor's encoded float values.
  const center = Math.fround(0.01) * 500;
  for (const far of [0, 1000000]) {
    const before = [40 + far + center, center, center], after = [40.5 + far + center, center, center];
    add("glTF", "shared-nested-move-0.5-at-" + far, scene({ far }), scene({ far, child: 10.5 }), changed("position_modified", movement(0.5), { identity: "target", direction: { before, after } }), "The fixed occurrence does not move; only target moves.");
  }
  add("glTF", "scene-root-order", scene(), scene({ reverse: true }));
  for (const ext of ["step", "iges", "brep"]) {
    const format = ext.toUpperCase();
    add(format, "sphere-radius-0.02", cad(ext, "sphere"), cad(ext, "sphere-grown"), changed("geometry_modified", surface(0.02)), "Concentric analytic sphere radii 5 and 5.02 mm; true symmetric distance is 0.02 mm.");
    add(format, "cylinder-radius-0.02", cad(ext, "cylinder"), cad(ext, "cylinder-grown"), changed("geometry_modified", surface(0.02)), "Coaxial solid cylinders, equal height 8 mm, radial surface separation 0.02 mm.");
    add(format, "sphere-parametrization", cad(ext, "sphere"), cad(ext, "sphere-reoriented"), unchanged, "Equal analytic sphere; pole axis changed, not its material region.");
  }
  add("Xacro-static", "mass-0.00001", robot("xacro"), robot("xacro", 1.00001), changed("property_changed", property("mass (kg)", "kg", 1, 1.00001), { identity: "base", direction: { before: 1, after: 1.00001 } }), "Already expanded XML; no macro execution.");
  add("Xacro-static", "limit-0.001", robot("xacro"), robot("xacro", 1, 1.001), changed("property_changed", property("limit upper (rad)", "rad", 1, 1.001), { identity: "elbow", direction: { before: 1, after: 1.001 } }));
  add("URDF/Xacro-static", "same-expanded-xml", robot("urdf"), robot("xacro"));
  return all;
}
