// Runs the real browser comparison engine under Node with independent, generated ground truth.
// Diagnostic by default; --gate fails on any classification or measurement miss.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { platform, arch, cpus } from "node:os";
import { parseArgs } from "node:util";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { compare } from "../../src/formats/compare.ts";
import { cases } from "./cases.mjs";
import { extendedCases } from "./extended-cases.mjs";
import { judge, summarize, passes } from "./measure.mjs";

const { values } = parseArgs({ options: {
  format: { type: "string", multiple: true }, only: { type: "string", multiple: true },
  json: { type: "string" }, gate: { type: "boolean" }, tolerance: { type: "string" },
  suite: { type: "string", default: "qualified" },
} });
const override = values.tolerance === undefined ? undefined : Number(values.tolerance);
if (override !== undefined && (!Number.isFinite(override) || override < 0.001 || override > 100))
  throw new Error("Choose a tolerance between 0.001 and 100 mm.");
if (!["qualified", "extended"].includes(values.suite)) throw new Error("Choose the qualified or extended accuracy suite.");
const all = (values.suite === "extended" ? extendedCases() : cases()).filter((c) => (!values.format || values.format.includes(c.format)) && (!values.only || values.only.includes(c.id)));
if (!all.length) throw new Error("No accuracy cases selected.");
if (values.only?.some((id) => !all.some((c) => c.id === id))) throw new Error("Unknown case or excluded by format filter.");
if (values.format?.some((format) => !all.some((c) => c.format === format))) throw new Error("Unknown format or excluded by case filter.");
const require = createRequire(import.meta.url);
let occt;
const reader = async () => (occt ??= require("occt-import-js")());
const revision = (() => {
  try { return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", cwd: new URL(".", import.meta.url) }).trim(); }
  catch { return null; }
})();
const rows = [];
const fileEvidence = ({ name, bytes }) => ({ name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
for (const { base, head, ...test } of all) {
  if (override !== undefined) test.settings = { ...test.settings, tolerance: override };
  const start = performance.now();
  let result;
  try { result = judge(test, (await compare(base, head, reader, test.settings)).report); }
  catch (error) { result = { outcome: "error", error: String(error?.message ?? error), measurement: null }; }
  const row = { ...test, ...result, inputs: { base: fileEvidence(base), head: fileEvidence(head) }, elapsedMs: Math.round(performance.now() - start) };
  rows.push(row);
  const m = row.measurement;
  const measured = m?.actual === undefined ? "" : " (" + m.actual.toPrecision(5) + " " + m.unit +
    ", expected " + m.expected.toPrecision(5) + ", " + m.status + ")";
  console.log(row.id + ": " + row.outcome + measured + (row.error ? " — " + row.error : ""));
}
const formats = [...new Set(rows.map((r) => r.format))];
const perFormat = Object.fromEntries(formats.map((f) => [f, summarize(rows.filter((r) => r.format === f))]));
const summary = summarize(rows), accepted = rows.filter(passes).length;
console.table(formats.map((format) => ({ format, total: perFormat[format].total, ...perFormat[format].counts,
  numeric_ok: perFormat[format].measurements.within_error, identity_ok: perFormat[format].identity.match,
  direction_ok: perFormat[format].direction.match, partial: perFormat[format].coverage.partial,
  incomplete: perFormat[format].coverage.inconclusive })));
console.log("Accepted " + accepted + "/" + rows.length + " cases; " + JSON.stringify(summary));
if (values.json) writeFileSync(values.json, JSON.stringify({ schema: 2, suite: values.suite, revision, node: process.version, machine: { platform: platform(), arch: arch(), logicalCPUs: cpus().length }, summary, perFormat, accepted, rows }, null, 2) + "\n");
if (values.gate && accepted !== rows.length) process.exitCode = 1;
