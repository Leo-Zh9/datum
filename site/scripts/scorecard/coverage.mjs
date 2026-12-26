// Report each format independently. An aggregate can hide a regression in a less common format.
import { extensions, ext } from "../../src/formats/settings.ts";
import { judge } from "./judge.mjs";

const canonical = (extension) => ({ stp: "step", igs: "iges" })[extension] ?? extension;
const formats = [...new Set(extensions.map(canonical))];
const pathOf = (side) => Array.isArray(side) ? side[1] : side;

export function formatOf(pair) {
  const [old, next] = [pair.old, pair.new].map((side) => canonical(ext(pathOf(side) ?? "")) || "unknown");
  return old === next ? old : old + " → " + next;
}

export function formatMetrics(pairs, results) {
  const rows = pairs.map((pair) => {
    const seen = results.get(pair.id);
    return { pair, seen, ...judge(pair, seen) };
  });
  const count = (test) => rows.filter(test).length;
  const times = rows.filter(({ compared, seen }) => compared && Number.isFinite(seen.ms) && seen.ms >= 0)
    .map(({ seen }) => seen.ms).sort((a, b) => a - b);
  return {
    cases: rows.length,
    compared: count((r) => r.compared),
    incorrect: count((r) => r.missed || r.alarm || r.wrongPart || r.counts.length > 0 || r.quiet),
    uncertain: count((r) => r.uncertain || r.unsure || r.seen?.changes?.some(({ category }) => category === "geometry_inconclusive" || category === "unresolved_identity")),
    manual: count((r) => r.open || r.sentence),
    visual: count((r) => r.unseen || r.lost || r.broken || (r.seen?.faults?.length ?? 0) > 0),
    refused: count((r) => r.seen?.answer === "refused" && !r.late),
    timeout: count((r) => r.late),
    missing: count((r) => !r.compared && r.seen?.answer !== "refused"),
    p95: times.length ? times[Math.ceil(times.length * 0.95) - 1] : null,
    longest: times.at(-1) ?? null,
  };
}

const seconds = (ms) => ms === null ? "—" : (ms / 1000).toFixed(2);
const cell = (value) => String(value).replace(/[|\r\n]/g, " ");
export function formatTable(pairs, runs) {
  const groups = new Map(formats.map((format) => [format, []]));
  for (const pair of pairs) {
    const format = formatOf(pair);
    if (!groups.has(format)) groups.set(format, []);
    groups.get(format).push(pair);
  }
  const header = ["Format", "Cases", "Compared", "Incorrect", "Inconclusive", "Needs manual review", "Visual/script faults", "Refused", "Timeout", "No result", "p95 (s)", "Longest (s)"];
  const line = (items) => "| " + items.map(cell).join(" | ") + " |";
  return [
    "## Format coverage",
    "",
    "Counts are per format, not percentages pooled across formats. A refusal, missing result, uncertainty, or manual review is not a verified correct comparison. Fault categories can overlap. Refusals of intentionally invalid files can be correct; inspect their reasons. Measurements and locations still need independent ground truth.",
    "",
    ...runs.flatMap(({ where, results }) => [
      "### " + cell(where),
      "",
      line(header),
      line(header.map(() => "---")),
      ...[...groups].map(([format, items]) => {
        const m = formatMetrics(items, results);
        return line([format, m.cases, m.compared, m.incorrect, m.uncertain, m.manual, m.visual, m.refused, m.timeout, m.missing, seconds(m.p95), seconds(m.longest)]);
      }),
      "",
    ]),
  ].join("\n");
}
