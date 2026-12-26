import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import occt from "occt-import-js";
import { ExtrudeGeometry, Path, Shape, Vector2 } from "three";
import { compare } from "../src/formats/compare.ts";
import { belowThreshold, byName, perPart } from "../src/formats/remarks.ts";
import { flatGap } from "../src/formats/remeshed.ts";
import { partsOf } from "../src/lib/remarks.ts";
import { defaults } from "../src/formats/settings.ts";
import { facts } from "../src/lib/review.ts";
import { besideRows } from "../src/lib/remarks.ts";
import { changeRows } from "../src/lib/rows.ts";

// Round parts as a CAD program exports them: the corners of the flat facets lie on the curve, and
// no facet is further from it than the deviation.
const turn = (radius, deviation) => Math.max(6, Math.ceil(Math.PI / Math.acos(1 - deviation / radius)));
const at = (r, i, n, z, x = 0) => [x + r * Math.cos((2 * Math.PI * (i % n)) / n + 0.1), r * Math.sin((2 * Math.PI * (i % n)) / n + 0.1), z];
// A disc or, with a bore, a ring. The bore can be off the centre.
const tube = (outer, bore, height, deviation, off = 0) => {
  const [n, m] = [turn(outer, deviation), turn(bore, deviation)], list = [];
  const [out, inner] = [(i, z) => at(outer, i, n, z), (i, z) => at(bore, i, m, z, off)];
  for (let i = 0; i < n; i++) list.push([out(i, 0), out(i + 1, 0), out(i + 1, height)], [out(i, 0), out(i + 1, height), out(i, height)]);
  for (let i = 0; i < m; i++) list.push([inner(i, 0), inner(i + 1, height), inner(i + 1, 0)], [inner(i, 0), inner(i, height), inner(i + 1, height)]);
  for (let i = 0, j = 0; i < n || j < m; ) {
    if (j === m || (i < n && (i + 1) / n <= (j + 1) / m)) list.push([out(i, height), out(i + 1, height), inner(j, height)], [out(i + 1, 0), out(i, 0), inner(j, 0)]), i++;
    else list.push([out(i, height), inner(j + 1, height), inner(j, height)], [out(i, 0), inner(j, 0), inner(j + 1, 0)]), j++;
  }
  return list;
};
// A ball, or a ball that is flat on one side when it is cut at a height.
const ball = (radius, deviation, cut = -radius) => {
  const n = turn(radius, deviation / 2), low = Math.asin(cut / radius), rows = Math.ceil((n * (Math.PI / 2 - low)) / (2 * Math.PI)), list = [];
  const ring = (k) => low + ((Math.PI / 2 - low) * k) / rows, point = (k, i) => at(radius * Math.cos(ring(k)), i, n, radius * Math.sin(ring(k)));
  for (let k = 0; k < rows; k++) for (let i = 0; i < n; i++) {
    if (k > 0 || cut > -radius) list.push([point(k, i), point(k, i + 1), point(k + 1, i + 1)]);
    if (k < rows - 1) list.push([point(k, i), point(k + 1, i + 1), point(k + 1, i)]);
  }
  if (cut > -radius) for (let i = 0; i < n; i++) list.push([[0, 0, cut], point(0, i + 1), point(0, i)]);
  return list;
};
// An outline that sees its first corner from everywhere, as a bar of the given length.
const bar = (outline, length) => outline.flatMap((a, i) => {
  const b = outline[(i + 1) % outline.length], o = outline[0], up = ([x, y], z) => [x, y, z];
  return [[up(a, 0), up(b, 0), up(b, length)], [up(a, 0), up(b, length), up(a, length)],
    ...(i && i < outline.length - 1 ? [[up(o, length), up(a, length), up(b, length)], [up(o, 0), up(b, 0), up(a, 0)]] : [])];
});
const arc = (radius, from, to, deviation) => {
  const n = Math.ceil(((to - from) / (2 * Math.PI)) * turn(radius, deviation));
  return Array.from({ length: n + 1 }, (_, i) => [radius * Math.cos(from + ((to - from) * i) / n), radius * Math.sin(from + ((to - from) * i) / n)]);
};
// A shaft with a flat at this distance from its axis, and a block with one round end.
const flatted = (radius, flat, deviation) => bar(arc(radius, Math.acos(flat / radius), 2 * Math.PI - Math.acos(flat / radius), deviation), 40);
const rounded = (deviation) => bar([[-60, 20], [-60, -20], ...arc(20, -Math.PI / 2, Math.PI / 2, deviation)], 10);
const shapes = {
  spacer: (d, edit = 0, off = 0) => tube(4, 1.7 + edit, 6, d, off),
  "small bushing": (d, edit = 0, off = 0) => tube(2.5, 1.2 + edit, 3, d, off),
  ring: (d, edit = 0, off = 0) => tube(20, 18 + edit, 3, d, off),
  "300 mm ring": (d, edit = 0, off = 0) => tube(150, 100 + edit, 10, d, off),
  ball: (d, edit = 0) => ball(8 + edit, d),
  "flat ball": (d, edit = 0) => ball(8 + edit, d, -3),
};
const stl = (triangles, scale = 1) => {
  const view = new DataView(new ArrayBuffer(84 + 50 * triangles.length));
  view.setUint32(80, triangles.length, true);
  triangles.forEach((t, i) => t.flat().forEach((v, k) => view.setFloat32(96 + 50 * i + 4 * k, v * scale, true)));
  return { name: "part.stl", bytes: new Uint8Array(view.buffer) };
};
const obj = (bodies) => {
  let first = 1;
  return { name: "parts.obj", bytes: strToU8(Object.entries(bodies).map(([name, triangles], i) => `o ${name}\n` + triangles.map((t) =>
    t.map(([x, y, z]) => `v ${x + 400 * i} ${y} ${z}\n`).join("") + `f ${first++} ${first++} ${first++}\n`).join("")).join("")) };
};
const run = async (a, b, settings) => {
  const { changes, remarks = [] } = (await compare(a, b, () => {}, { ...defaults, ...settings })).report;
  return { changes, text: remarks.map((r) => r.text).join(" "), differs: remarks.some((r) => r.differs) };
};
const peak = ({ changes }) => changes[0]?.evidence?.max_sample_mm;

test("another export of a round part is not a change", async () => {
  for (const [name, shape] of Object.entries(shapes)) {
    for (const [from, to] of [[0.1, 0.02], [0.02, 0.1], [0.1, 0.05]]) {
      const found = await run(stl(shape(from)), stl(shape(to)));
      assert.deepEqual(found.changes, [], `${name} ${from} ${to}`);
      assert.match(found.text, /^The surfaces differ by up to 0\.\d+ mm( \(\d+ µm\))?, too little .* That can be a small edit or another export of the same shape\./, name);
      assert.ok(found.differs && +/up to ([\d.]+)/.exec(found.text)[1] <= 0.12, found.text);
    }
  }
});

test("a small edit of a round part is found, also with another export", async () => {
  for (const [name, shape] of Object.entries(shapes)) {
    for (const [from, to] of [[0.05, 0.05], [0.1, 0.02]]) {
      for (const edit of [0.05, 0.1, -0.1]) { // 0.1 makes a hole 0.2 mm larger
        const found = await run(stl(shape(from)), stl(shape(to, edit)));
        const said = peak(found) ?? +/up to ([\d.]+)/.exec(found.text)?.[1];
        assert.ok(said >= 0.9 * Math.abs(edit), `${name} ${from} ${to} ${edit}: ${said}`);
        assert.doesNotMatch(found.text, /another export/, `${name} ${from} ${to} ${edit}`);
      }
      assert.ok(peak(await run(stl(shape(from)), stl(shape(to, 0.2)))) > 0.15);
      if (/ring|spacer|bushing/.test(name)) assert.ok(peak(await run(stl(shape(from)), stl(shape(to, 0, 0.2)))) > 0.15);
    }
  }
  // The issue's own hole: 3.4 mm to 3.5 and to 3.6 mm.
  for (const edit of [0.05, 0.1]) assert.ok(peak(await run(stl(shapes.spacer(0.05)), stl(shapes.spacer(0.01, edit)))) >= edit - 0.001);
});

test("a very coarse export is not called a change, and not the same either", async () => {
  const ring = shapes["300 mm ring"];
  for (const [from, to] of [[0.4, 0.02], [0.02, 0.4]]) {
    const { report, scene } = await compare(stl(ring(from)), stl(ring(to)), () => {});
    assert.deepEqual(report.changes.map((c) => c.category), ["geometry_inconclusive"]);
    assert.ok(report.changes[0].evidence.max_sample_mm > 0.3);
    const [said] = facts(changeRows(report, scene)[0]).slice(-1);
    assert.match(said.text, /^The shape may be the same or changed\. .* another export of the same shape\. .* export both revisions with the same settings\.$/);
    // An edit next to it is one, whatever the export.
    const edited = await run(stl(ring(from)), stl(ring(to, 0.5)));
    assert.deepEqual(edited.changes.map((c) => c.category), ["geometry_modified"]);
  }
});

test("a flat that is cut deeper into a shaft is an edit, not one of its facets", async () => {
  for (const [from, to] of [[0.1, 0.1], [0.1, 0.02], [0.02, 0.1]])
    for (const deeper of [0.3, 0.8]) {
      const found = await run(stl(flatted(8, 6.5, from)), stl(flatted(8, 6.5 - deeper, to)));
      assert.deepEqual(found.changes.map((c) => c.category), ["geometry_modified"], `${from} ${to} ${deeper}`);
      assert.ok(Math.abs(peak(found) - deeper) < 0.01);
    }
  assert.deepEqual((await run(stl(flatted(8, 6.5, 0.1)), stl(flatted(8, 6.5, 0.02)))).changes, []);
});

test("an edit that is smaller than the facets is one when the file has the same triangles", async () => {
  // 0.08 mm deeper, where the facets cut the shaft 0.1 mm short
  const [before, after] = [flatted(8, 7.6, 0.1), flatted(8, 7.52, 0.1)];
  assert.equal(before.length, after.length);
  const found = await run(stl(before), stl(after));
  assert.ok(Math.abs((peak(found) ?? +/up to ([\d.]+)/.exec(found.text)?.[1]) - 0.08) < 0.005);
  assert.doesNotMatch(found.text, /another export/);
  // The same triangles in another order are the same part.
  assert.deepEqual(await run(stl(before), stl(before.toReversed())), { changes: [], text: "", differs: false });
});

test("other facets shift the centre of a part, but it did not move", async () => {
  for (const [from, to] of [[0.14, 0.01], [0.01, 0.14]]) {
    const found = await run(stl(rounded(from)), stl(rounded(to)));
    assert.deepEqual(found.changes, []);
    assert.match(found.text, /another export of the same shape/);
  }
  const moved = stl(rounded(0.05).map((t) => t.map(([x, y, z]) => [x + 0.1, y, z])));
  assert.deepEqual((await run(stl(rounded(0.05)), moved)).changes.map((c) => c.category), ["position_modified"]);
});

test("flat sides that meet at a small angle are no facets of a curve", async () => {
  const polygon = (n, r) => Array.from({ length: n }, (_, i) => new Vector2(...at(r, i, n, 0)));
  const bevelled = (w, h, c) => [[c, 0], [w - c, 0], [w, c], [w, h - c], [w - c, h], [c, h], [0, h - c], [0, c]].map((p) => new Vector2(...p));
  // Each with a hole of so many facets, as another export would change it.
  const prism = (outline, x, y, facets) => {
    const shape = new Shape(outline);
    shape.holes.push(new Path(polygon(facets, 2.5).map((p) => p.add(new Vector2(x, y)))));
    const p = new ExtrudeGeometry(shape, { depth: 8, bevelEnabled: false }).getAttribute("position").array;
    return Array.from({ length: p.length / 9 }, (_, t) => [0, 1, 2].map((k) => [...p.slice(9 * t + 3 * k, 9 * t + 3 * k + 3)]));
  };
  const edits = {
    ...Object.fromEntries([[5, 5.5], [5, 6], [5, 7], [2, 3]].map(([from, to]) => [`bevel ${from} to ${to}`, [(n) => prism(bevelled(40, 25, from), 20, 12, n), (n) => prism(bevelled(40, 25, to), 20, 12, n)]])),
    ...Object.fromEntries([[8, 12, 12.6], [16, 15, 15.5], [6, 8, 8.4]].map(([sides, from, to]) => [sides + " sides", [(n) => prism(polygon(sides, from), 0, 0, n), (n) => prism(polygon(sides, to), 0, 0, n)]])),
  };
  for (const [name, [before, after]] of Object.entries(edits)) {
    for (const [old, now, again] of [[24, 24, (t) => t], [24, 24, (t) => t.toReversed()], [16, 48, (t) => t], [48, 16, (t) => t.toReversed()]]) {
      const found = await run(stl(before(old)), stl(again(after(now))));
      assert.deepEqual(found.changes.map((c) => c.category), ["geometry_modified"], `${name}, hole ${old} to ${now}`);
      if (old === now) continue;
      const same = await run(stl(before(old)), stl(again(before(now)))); // the hole alone is another export
      assert.deepEqual([same.changes, same.differs], [[], true], `${name}, unchanged, hole ${old} to ${now}`);
    }
  }
  // Nothing in the directions tells that a bevel at another angle is no facet, but its size does.
  const flat = (run) => prism([[0, 0], [40, 0], [40, 18], [40 - run, 25], [0, 25]].map((p) => new Vector2(...p)), 15, 12, 24);
  assert.deepEqual((await run(stl(flat(7)), stl(flat(9)))).changes.map((c) => c.category), ["geometry_modified"]);
});

test("a hole through a thin sheet is an edit although every corner lies on the old sheet", async () => {
  // 0.2 mm thick: no corner and no middle of a triangle is further than that from the old surface.
  const sheet = (bore) => {
    const n = 24, z = 0.2, list = [], corner = [[-60, -60], [60, -60], [60, 60], [-60, 60]];
    if (!bore) for (const [a, b, c] of [[0, 1, 2], [0, 2, 3]]) list.push([[...corner[a], z], [...corner[b], z], [...corner[c], z]], [[...corner[c], 0], [...corner[b], 0], [...corner[a], 0]]);
    for (let i = 0; i < 4; i++) {
      const [a, b] = [corner[i], corner[(i + 1) % 4]];
      list.push([[...a, 0], [...b, 0], [...b, z]], [[...a, 0], [...b, z], [...a, z]]);
      if (!bore) continue;
      const rim = (k, h) => { const w = (2 * Math.PI * (k - n / 2 - n / 8)) / n; return [bore * Math.cos(w), bore * Math.sin(w), h]; };
      list.push([[...a, z], [...b, z], rim((i + 1) * n / 4, z)], [[...b, 0], [...a, 0], rim((i + 1) * n / 4, 0)]);
      for (let k = i * n / 4; k < (i + 1) * n / 4; k++) list.push([[...a, z], rim(k + 1, z), rim(k, z)], [[...a, 0], rim(k, 0), rim(k + 1, 0)], [rim(k, 0), rim(k, z), rim(k + 1, z)], [rim(k, 0), rim(k + 1, z), rim(k + 1, 0)]);
    }
    return list;
  };
  assert.ok(peak(await run(stl(sheet(0)), stl(sheet(10)))) > 5);
});

test("each body of a file is judged on its own", async () => {
  const bodies = (d, edit = 0, height = 6) => obj({ spacer: shapes.spacer(d), post: tube(3, 1, height, d), ring: shapes.ring(d, edit) });
  const same = await run(bodies(0.1), bodies(0.02));
  assert.deepEqual(same.changes, []);
  assert.match(same.text, /another export of the same shape/);
  const one = await run(bodies(0.1), bodies(0.02, 0, 8));
  assert.deepEqual(one.changes.map((c) => c.name), ["post"]);
  assert.match(one.text, /^The surfaces of 2 other parts differ by up to 0\.\d+ mm \(\d+ µm\), .* another export of the same shape/);
  assert.deepEqual((await run(bodies(0.1), bodies(0.02, 0.1))).changes.map((c) => c.name), ["ring"]);
});

test("a difference below the threshold is named beside a change of another part", async () => {
  const plate = (half) => bar([[-half, -20], [half, -20], [half, 20], [-half, 20]], 5);
  const found = await run(obj({ plate: plate(200), post: plate(5) }), obj({ plate: plate(200.07), post: plate(6) }));
  assert.deepEqual(found.changes.map((c) => c.name), ["post"]);
  assert.match(found.text, /^The surfaces of 1 other part differ by up to 0\.07 mm \(70 µm\), too little/);
  // A mark on a chip that lies 0.01 mm deep moved, and so did the lid beside it.
  const chip = (x) => [...bar([[-8, -8], [8, -8], [8, 8], [-8, 8]], 1), ...tube(1, 0.5, 0.01, 0.01).map((t) => t.map(([a, b, z]) => [a + x, b, z + 1]))];
  const [before, after] = [obj({ chip: chip(-5), lid: plate(5) }), obj({ chip: chip(-4), lid: plate(6) })];
  const marked = await run(before, after);
  assert.deepEqual(marked.changes.map((c) => c.name), ["lid"]);
  assert.equal(marked.text, "The surfaces of 1 other part differ by up to 0.01 mm (10 µm), too little to be listed as a change at the threshold of 0.15 mm. " +
    "A surface threshold of 0.001 mm shows where.");
  const close = await run(before, after, { tolerance: 0.001 });
  assert.deepEqual([close.changes.map((c) => c.name).sort(), close.text], [["chip", "lid"], ""]);
});

test("a part that moved by a little more than the threshold is listed", async () => {
  // The first move is shorter than what a new export can shift a centre, the second is far below 0.02 % of the size.
  const post = (half, by) => bar([[by - half, -half], [by + half, -half], [by + half, half], [by - half, half]], 2 * half);
  for (const [half, by, tolerance] of [[5, 0.01, 0.001], [5, 0.019, 0.01], [600, 0.2, 0.15]]) {
    const other = bar([[2000, 0], [2100, 0], [2100, 100], [2000, 100]], 10);
    const { changes, text } = await run(obj({ post: post(half, 0), other }), obj({ post: post(half, by), other }), { tolerance });
    assert.deepEqual([changes.map((c) => [c.name, c.category]), text], [[["post", "position_modified"]], ""], `${half} ${by}`);
    assert.ok(Math.abs(changes[0].evidence.centroid_moved_mm - by) < 0.0002 + 2e-7 * half * 200, String(changes[0].evidence.centroid_moved_mm));
  }
});

test("the bodies of one part count once, with the largest difference", () => {
  const gaps = perPart([{ mm: 0.02, sure: 0.01, name: "lid", partOf: 1 }, { mm: 0.05, sure: 0, name: "lid", partOf: 1 }, { mm: 0.01, sure: 0, name: "lid" }]);
  assert.deepEqual(byName(gaps), [{ name: "lid", count: 2, mm: 0.05 }]);
  assert.deepEqual(gaps.map((gap) => gap.sure), [0.01, 0]);
});

test("the parts behind the count have names, the largest difference first and no more than a dozen", async () => {
  // Posts of 100 mm that grew by some hundredths. Every fifth has the same name.
  const post = (at, by) => bar([[at, 0], [at + 100 + by, 0], [at + 100 + by, 100], [at, 100]], 100);
  const file = (grown, name = (i) => (i % 5 ? "post " + i : "screw_a")) => ({ name: "a.obj", bytes: strToU8(grown.map((by, i) => {
    const triangles = post(150 * i, by);
    return `o ${name(i)}\n` + triangles.flat().map((p) => "v " + p.join(" ")).join("\n") + "\n" +
      triangles.map((_, k) => "f " + [1, 2, 3].map((c) => c - 1 + 3 * k - 3 * triangles.length).join(" ")).join("\n");
  }).join("\n") + "\n") });
  const said = async (count, name) => {
    const { report } = await compare(file(Array(count).fill(0), name), file(Array.from({ length: count }, (_, i) => 0.03 + i / 500), name), () => {});
    const [{ text }] = report.remarks;
    assert.ok(!/post|screw/.test(text)); // the comment on GitHub prints the sentence
    const { listed, more } = partsOf(report, text) ?? { listed: [], more: 0 };
    return listed.map(({ name, count, size }) => `${count}${name} ${size}`).join(", ") + (more ? ` and ${more} more` : "");
  };
  assert.equal(await said(3), "post 2 0.034 mm, post 1 0.032 mm, screw_a 0.03 mm");
  assert.equal(await said(16), "4 × screw_a up to 0.06 mm, post 14 0.058 mm, post 13 0.056 mm, post 12 0.054 mm, post 11 0.052 mm, post 9 0.048 mm, " +
    "post 8 0.046 mm, post 7 0.044 mm, post 6 0.042 mm, post 4 0.038 mm, post 3 0.036 mm, post 2 0.034 mm and 1 more");
  assert.equal(await said(1), ""); // the only part
});

// A STEP file with parts of one solid each: a box [corner, size] and the bumps on top of it.
const solids = (parts) => {
  const lines = [], add = (text) => "#" + lines.push(text), list = (names) => "(" + names.join(",") + ")", real = (v) => (Number.isInteger(v) ? v + "." : String(v));
  const place = (at = add("CARTESIAN_POINT('',(0.,0.,0.))"), axis = [0, 0, 1], along = [1, 0, 0]) =>
    add(`AXIS2_PLACEMENT_3D('',${at},${[axis, along].map((d) => add(`DIRECTION('',${list(d.map(real))})`))})`);
  const units = ["LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.)", "NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.)", "NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT()"].map((u) => add(`(${u})`));
  const normals = [[0, 0, -1], [0, 0, 1], [0, -1, 0], [0, 1, 0], [-1, 0, 0], [1, 0, 0]];
  const near = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),${units[0]},'accuracy','')`);
  const space = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${near}))GLOBAL_UNIT_ASSIGNED_CONTEXT(${list(units)})REPRESENTATION_CONTEXT('',''))`);
  const app = add("APPLICATION_CONTEXT('mechanical design')"), context = add(`PRODUCT_CONTEXT('',${app},'mechanical')`), stage = add(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`);
  for (const [name, boxes] of Object.entries(parts)) {
    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    const corners = boxes.map(([at, size]) => [0, 1, 2, 3, 4, 5, 6, 7].map((n) =>
      add(`CARTESIAN_POINT('',${list([0, 1, 2].map((k) => real(+(at[k] + ((n >> k) & 1) * size[k]).toFixed(4))))})`)));
    const bound = (kind, points, quad) => add(`${kind}('',${add(`POLY_LOOP('',${list(quad.map((n) => points[n]))})`)},.T.)`);
    const faces = corners.flatMap((points, box) => quads.map((quad, i) => {
      if (box && !i) return; // a bump is open where it stands on the first box
      const stand = box || i !== 1 ? [] : corners.slice(1).map((bump) => bound("FACE_BOUND", bump, quads[0]));
      const plane = add(`PLANE('',${place(points[quad[0]], normals[i], normals[(i + 2) % 6].map(Math.abs))})`);
      return add(`FACE_SURFACE('',${list([bound("FACE_OUTER_BOUND", points, quad), ...stand])},${plane},.T.)`);
    }).filter(Boolean));
    const solid = add(`FACETED_BREP('${name}',${add(`CLOSED_SHELL('',${list(faces)})`)})`);
    const shape = add(`FACETED_BREP_SHAPE_REPRESENTATION('',(${place()},${solid}),${space})`);
    const product = add(`PRODUCT('${name}','${name}','',(${context}))`), version = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(${add(`PRODUCT_DEFINITION_SHAPE('','',${add(`PRODUCT_DEFINITION('design','',${version},${stage})`)})`)},${shape})`);
  }
  const body = lines.map((text, i) => `#${i + 1}=${text};`).join("\n");
  return { name: "chip.step", bytes: strToU8(`ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`) };
};

test("a tiny feature that is gone from a STEP part is not without changes", async () => {
  // A die with bumps of 0.05 mm, and a lid.
  const bumps = [-0.4, -0.2, 0, 0.2, 0.4].flatMap((x) => [-0.2, 0, 0.2].map((y) => [[x, y, 0.75], [0.05, 0.05, 0.05]]));
  const chip = (list, height = 2) => solids({ die: [[[-10, -10, 0], [20, 20, 0.75]], ...list], lid: [[[30, 0, 0], [24, 24, height]]] });
  const cad = await occt(), judge = async (head, settings) => {
    const { report } = await compare(chip(bumps), head, async () => cad, { ...defaults, ...settings });
    return [report.changes.map((c) => c.name).join(), (report.remarks ?? []).map((r) => r.text).join(" ")];
  };
  const said = (gap, others = "") => `The surfaces ${others}differ by up to ${gap}, too little to be listed as a change at the threshold of 0.15 mm. A surface threshold of 0.001 mm shows where.`;
  const gone = bumps.toSpliced(7, 1), moved = bumps.with(7, [[0.01, 0, 0.75], [0.05, 0.05, 0.05]]);
  assert.deepEqual(await judge(chip(bumps)), ["", ""]);
  assert.deepEqual(await judge(chip(gone)), ["", said("0.05 mm (50 µm)")]);
  assert.deepEqual(await judge(chip(moved)), ["", said("0.01 mm (10 µm)")]);
  assert.deepEqual(await judge(chip(gone, 3)), ["lid", said("0.05 mm (50 µm)", "of 1 other part ")]);
  assert.deepEqual(await judge(chip(moved, 3)), ["lid", said("0.01 mm (10 µm)", "of 1 other part ")]);
  assert.deepEqual(await judge(chip(gone), { tolerance: 0.001 }), ["die", ""]);
  assert.deepEqual(await judge(chip(moved), { tolerance: 0.001 }), ["die", ""]);
});

test("pads that moved a little are said beside a new name of the part", async () => {
  // As in a chip package: the outer pads moved by 0.05 mm, and the part got another name.
  const chip = (name, y) => solids({ [name]: [[[-1.5, -1.5, 0], [3, 3, 0.9]], ...[-1.4, 1].flatMap((x) => [-y, y - 0.35].map((at) => [[x, at, 0.9], [0.4, 0.35, 0.2]]))] });
  const cad = await occt(), { report } = await compare(chip("DFN 6 1mm", 0.95), chip("DFN 6 0.95mm", 1), async () => cad);
  assert.deepEqual(report.changes.map((c) => [c.category, c.field]), [["metadata_changed", "name"]]);
  // The list of a preview, and that of files whose remarks are on the page already.
  const text = "The surfaces differ by up to 0.05 mm (50 µm), too little to be listed as a change at the threshold of 0.15 mm. A surface threshold of 0.001 mm shows where.";
  const scope = "Mesh comparison uses surface samples and geometric checks, not proof of complete surface equivalence.";
  assert.deepEqual(besideRows(report), { heading: "Reported: differences below the threshold", text: text + " " + scope });
  assert.deepEqual(besideRows(report, true), { heading: "Reported: differences below the threshold", text: scope });
  assert.deepEqual(besideRows({ threshold_mm: 0.15 }), { heading: "No design changes found above 0.15 mm", text: "" });
});

test("a STEP part that is hardly longer is not without changes", async () => {
  // The rail is 360 mm long, and 0.1 mm longer afterwards.
  const text = readFileSync(new URL("../../fixtures/controlled/c04_resize_rail/base.step", import.meta.url), "utf8");
  const longer = text.replaceAll("'',(360.,", "'',(360.1,");
  assert.notEqual(longer, text);
  const cad = await occt(), step = (body) => ({ name: "frame.step", bytes: strToU8(body) });
  const { report } = await compare(step(text), step(longer), async () => cad);
  assert.deepEqual([report.changes, report.remarks.map((r) => [r.kind, r.differs])], [[], [["below_threshold", true]]]);
  assert.match(report.remarks[0].text, /^The surfaces differ by up to 0\.1 mm, too little/);
});

test("a round part that is read in the wrong unit still gets the warning", async () => {
  const same = await run(stl(shapes.spacer(0.1), 0.001), stl(shapes.spacer(0.02), 0.001));
  assert.deepEqual(same.changes, []);
  assert.match(same.text, /another export of the same shape.* read as mm\. If that is not its size, change the unit setting\.$/);
  const edited = await run(stl(shapes.spacer(0.1), 0.001), stl(shapes.spacer(0.02, 0.1), 0.001));
  assert.ok(peak(edited) > 0.00009);
});

test("only a flat face says for certain that a small gap in our own triangles is an edit", () => {
  const part = (triangles) => ({ positions: new Float32Array(triangles.flat(2)), index: Uint32Array.from({ length: 3 * triangles.length }, (_, i) => i) });
  const gap = (a, b, shift = [0, 0, 0]) => flatGap(part(a), part(b), shift);
  // Another set of facets on the same round part, and a round part that grew: no certain answer. The facets
  // are at most 0.5 rad apart, as in the triangles that we make.
  for (const shape of [shapes.spacer, shapes.ring, shapes.ball]) {
    assert.ok(gap(shape(0.04), shape(0.01)) < 0.001);
    assert.ok(gap(shape(0.04), shape(0.04, 0.05)) < 0.001);
  }
  // A face that is 0.05 mm higher, and a round mark of 0.01 mm height that moved.
  const block = (height) => bar([[-20, -20], [20, -20], [20, 20], [-20, 20]], height), up = (list, x, z) => list.map((t) => t.map(([a, b, c]) => [a + x, b, c + z]));
  assert.ok(Math.abs(gap(block(5), block(5.05)) - 0.05) < 1e-5);
  assert.ok(Math.abs(gap([...block(5), ...up(tube(1, 0.5, 0.01, 0.01), 0, 5)], [...block(5), ...up(tube(1, 0.5, 0.01, 0.01), 3, 5)]) - 0.01) < 1e-5);
  assert.ok(gap(block(5), up(block(5), 7, 0), [7, 0, 0]) < 1e-5);
});

test("a certain edit does not hide that other parts may only be exported again", () => {
  const said = (...gaps) => belowThreshold(gaps.map(([mm, sure]) => ({ mm, sure })), 0.15, false, true).split("0.15 mm. ")[1];
  assert.equal(said([0.02, 0], [0.01, 0]), "That can be a small edit or another export of the same shape.");
  assert.equal(said([0.01, 0.01]), "A surface threshold of 0.001 mm shows where.");
  assert.equal(said([0.02, 0], [0.02, 0], [0.01, 0.01]), "A surface threshold of 0.001 mm shows where. In 2 parts it can also be another export of the same shape.");
});

test("facets that are parallel by chance are no flat faces, and an STL is not ours", async () => {
  const part = (triangles) => ({ positions: new Float32Array(triangles.flat(2)), index: Uint32Array.from({ length: 3 * triangles.length }, (_, i) => i) });
  // Two small plates over each other that lean by 0.3 degrees, as facets of a free-form surface can.
  const plate = (z, degrees) => bar([[-1, -1], [1, -1], [1, 1], [-1, 1]], 0.2).map((t) => t.map(([x, y, h]) => [x, y, h + z + x * Math.tan(degrees * Math.PI / 180)]));
  assert.ok(flatGap(part(plate(0, 0)), part(plate(0.01, 0.3)), [0, 0, 0]) < 0.001);
  assert.ok(Math.abs(flatGap(part(plate(0, 0.3)), part(plate(0.01, 0.3)), [0, 0, 0]) - 0.01) < 1e-5);
  // The same STEP part against a mesh of it that is 0.01 mm lower.
  const cad = await occt(), step = solids({ block: [[[0, 0, 0], [20, 20, 5]]] });
  const { report } = await compare(step, stl(bar([[0, 0], [20, 0], [20, 20], [0, 20]], 4.99)), async () => cad);
  assert.match(report.remarks.map((r) => r.text).join(" "), /up to 0\.01 mm \(10 µm\), .* another export of the same shape\./);
});
