import test from "node:test";
import assert from "node:assert/strict";
import { formatMetrics, formatOf, formatTable } from "./scorecard/coverage.mjs";

const pair = (id, old, next, fields = {}) => ({ id, old, new: next, changed: false, ...fields });
const seen = (fields = {}) => ({
  answer: "compared", rows: 0, clicks: 0, colored: null, changes: [], remarks: [],
  faults: [], requests: [], said: "No changes found.", ms: 1000, ...fields,
});

test("aliases share a format; different representations have their own row", () => {
  assert.equal(formatOf(pair("a", ["sha", "chip.STP"], ["sha", "chip.step"])), "step");
  assert.equal(formatOf(pair("b", "base.igs", "head.iges")), "iges");
  assert.equal(formatOf(pair("c", "plate.step", "plate.stl")), "step → stl");
  assert.equal(formatOf(pair("d", "base.glb", "head.gltf")), "glb → gltf");
});

test("incorrect, uncertain, refused, timeout and absent comparisons remain visible", () => {
  const cases = ["a", "b", "c", "d", "e", "f"].map((id) => pair(id, "old.obj", "new.obj", { changed: id === "a" || id === "b" }));
  const results = new Map([
    ["a", seen()],
    ["b", seen({ rows: 1, said: "Shape inconclusive", changes: [{ category: "geometry_inconclusive" }], ms: 3000 })],
    ["c", { answer: "refused", said: "Unsupported extension" }],
    ["d", { answer: "refused", said: "Comparison timed out" }],
    ["e", seen({ ms: 2000, faults: ["WebGL error"] })],
  ]);
  const result = formatMetrics(cases, results);
  assert.deepEqual(result, { cases: 6, compared: 3, incorrect: 1, uncertain: 1, manual: 2, visual: 1, refused: 1, timeout: 1, missing: 1, p95: 3000, longest: 3000 });
});

test("a known change beside an unresolved match does not conceal uncertainty", () => {
  const cases = [pair("a", "base.glb", "head.glb", { changed: true })];
  const results = new Map([["a", seen({ rows: 2, said: "Two changes", changes: [
    { category: "geometry_modified", name: "housing" }, { category: "unresolved_identity", name: "pin" },
  ] })]]);
  assert.equal(formatMetrics(cases, results).uncertain, 1);
});

test("an untested format is reported as zero coverage rather than omitted or passed", () => {
  const cases = [pair("a", "base.step", "head.step")];
  const table = formatTable(cases, [{ where: "release", results: new Map([["a", seen()]]) }]);
  assert.match(table, /\| step \| 1 \| 1 \| 0 \|/);
  assert.match(table, /\| brep \| 0 \| 0 \| 0 \|/);
  assert.match(table, /\| gltf \| 0 \| 0 \| 0 \|/);
  assert.match(table, /A refusal, missing result, uncertainty, or manual review is not a verified correct comparison/);
});
