import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cases } from "./accuracy/cases.mjs";
import { extendedCases, gridPlate } from "./accuracy/extended-cases.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

test("extended accuracy corpus is distinct, deterministic and uses source-grounded expectations", () => {
  const all = extendedCases();
  const main = new Set(cases().map(c => c.id));
  const ids = new Set(all.map(c => c.id));
  assert.equal(all.length, 27);
  assert.equal(ids.size, all.length);
  assert.equal(all.filter(c => c.expected.category).length, 19);
  assert.ok(all.every(c => !main.has(c.id)));
  const fingerprints = list => list.map(c => [c.id, hash(c.base.bytes), hash(c.head.bytes), c.expected]);
  assert.deepEqual(fingerprints(all), fingerprints(extendedCases()));
  for (const c of all) {
    assert.ok(c.base.bytes.length && c.head.bytes.length, c.id);
    assert.equal(c.settings.tolerance, 0.001);
    if (c.expected.category) assert.notEqual(hash(c.base.bytes), hash(c.head.bytes), c.id);
    if (c.expected.measurement) assert.ok(c.expected.measurement.value > 0 && c.expected.measurement.errorLimit > 0, c.id);
  }
});

test("large open surface cases exceed verifier limits while keeping analytic opening truth", () => {
  const before = gridPlate(), after = gridPlate(0.5);
  assert.equal(before.triangles.length, 288);
  assert.equal(after.triangles.length, 1152);
  // The area comes from the actual fixture triangles, independently of Compair.
  const area = mesh => mesh.triangles.reduce((sum, t) => {
    const [a,b,c] = t.map(i => mesh.vertices[i]);
    return sum + Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])) / 2;
  }, 0);
  assert.ok(Math.abs(area(before) - 40000) < 1e-7);
  assert.ok(Math.abs(area(after) - 39999.75) < 1e-7);
  const byId = new Map(extendedCases().map(c => [c.id, c]));
  assert.equal(byId.get("OBJ/large-grid-opening-0.5").expected.measurement.value, 0.25);
  const inverse = byId.get("OBJ/large-grid-opening-reversed-0.5");
  assert.deepEqual(inverse.head.bytes, byId.get("OBJ/large-grid-opening-0.5").base.bytes);
  assert.equal(inverse.expected.measurement.value, 0.25);
  assert.equal(byId.get("OBJ/large-grid-retriangulated").expected.category, null);
});

test("extended runner records exact input provenance without adding cases to the qualified gate", () => {
  const dir = mkdtempSync(join(tmpdir(), "compair-extended-"));
  try {
    const output = join(dir, "report.json");
    const id = "DAE/grow-0.02";
    const run = spawnSync(process.execPath, ["scripts/accuracy/run.mjs", "--suite", "extended", "--only", id, "--json", output], {
      cwd: new URL("../", import.meta.url), encoding: "utf8", timeout: 20000,
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
    const report = JSON.parse(readFileSync(output, "utf8"));
    const fixture = extendedCases().find(c => c.id === id);
    assert.equal(report.suite, "extended");
    assert.equal(report.rows.length, 1);
    assert.equal(report.rows[0].id, id);
    assert.equal(report.rows[0].inputs.base.sha256, hash(fixture.base.bytes));
    assert.equal(report.rows[0].inputs.head.sha256, hash(fixture.head.bytes));
    assert.equal(report.rows[0].inputs.base.bytes, fixture.base.bytes.length);
    assert.equal(report.rows[0].expected.measurement.value, 0.02);
    assert.equal(cases().length, 43);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
