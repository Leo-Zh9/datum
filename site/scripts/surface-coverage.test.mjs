import test from "node:test";
import assert from "node:assert/strict";
import { Vector3 } from "three";
import { compare } from "../src/formats/compare.ts";
import { verifySurface } from "../src/formats/coverage.ts";

const noCad = () => { throw new Error("Unexpected CAD reader"); };
const settings = { base: "mm", head: "mm", tolerance: 0.001 };
const size = 200, x = 51.123, y = 70.321;

function obj(rectangles, other = false) {
  let text = "o plate\n", i = 1;
  for (const [left, bottom, right, top] of rectangles) {
    for (const [px, py] of [[left, bottom], [right, bottom], [right, top], [left, top]]) text += `v ${px} ${py} 0\n`;
    text += other
      ? `f ${i} ${i+1} ${i+3}\nf ${i+1} ${i+2} ${i+3}\n`
      : `f ${i} ${i+1} ${i+2}\nf ${i} ${i+2} ${i+3}\n`;
    i += 4;
  }
  return { name: "plate.obj", bytes: new TextEncoder().encode(text) };
}

const plate = () => obj([[0, 0, size, size]]);
const opening = (width) => obj([
  [0, 0, size, y], [0, y + width, size, size],
  [0, y, x, y + width], [x + width, y, size, y + width],
]);

test("bounded refinement finds a square opening missed by fixed samples", async () => {
  for (const width of [0.02, 0.1, 0.5, 2]) {
    // For a cutout in a plane, the true maximum is the inscribed radius:
    // the distance from its centre to the nearest of the four sides.
    // Allow 5e-6 mm for input Float32 polygon-vertex rounding.
    const truth = width / 2;
    for (const pair of [[plate(), opening(width)], [opening(width), plate()]]) {
      const { report } = await compare(...pair, noCad, settings);
      assert.equal(report.changes.length, 1, `width ${width}`);
      const { category, evidence } = report.changes[0];
      assert.equal(category, "geometry_modified");
      assert.equal(evidence.surface_refinement_complete, 1);
      assert.ok(evidence.surface_lower_mm <= truth + 5e-6);
      assert.ok(evidence.surface_upper_mm >= truth - 5e-6);
      assert.ok(evidence.surface_upper_mm - evidence.surface_lower_mm <= settings.tolerance / 4 + 5e-6);
    }
  }
});

test("different triangulations of a large plane are verified without a spurious change", async () => {
  const { report } = await compare(plate(), obj([[0, 0, size, size]], true), noCad, settings);
  assert.deepEqual(report.changes, []);
  assert.equal(report.remarks, undefined);
});

test("a verification work limit retains an upper bound rather than certifying a fit", () => {
  const mesh = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    index: new Uint32Array([0, 1, 2]),
  };
  const answer = verifySurface(mesh, mesh, new Vector3(), settings.tolerance, 0,
    () => { throw new Error("No queries should run with no budget"); }, { remaining: 0 });
  assert.equal(answer.complete, false);
  assert.equal(answer.lower, 0);
  assert.ok(answer.upper >= 1);
});
