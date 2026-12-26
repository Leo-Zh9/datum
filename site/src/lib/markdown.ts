import { coverageText } from "./coverage.ts";
import { LABEL, PRIORITY, type Category, type Report, type Scene } from "../types.ts";
import { decisionText, delta, facts, groupsFor, groupText, modelShift, SAMPLED, type Decisions } from "./review.ts";
import { noChanges, onlyRemarks, partsOf } from "./remarks.ts";
import type { ChangeRow } from "./rows.ts";
import { SITE_NAME } from "./site.ts";

// Names come from the compared files. In a code span they stay on one line, and Markdown,
// HTML and @mentions in them are plain text. A fence is longer than any run of backticks inside.
// Joiners stay: words and emoji are written with them.
export function code(text: string) {
  const line = text.replace(/(?:(?![\u200c\u200d])[\p{C}\p{Z}])+/gu, " ").trim();
  if (!/[^\u200c\u200d]/.test(line)) return "`Unnamed part`"; // an empty span would open the next one
  if (!line.includes("`")) return "`" + line + "`";
  const fence = "`".repeat(1 + line.match(/`+/g)!.reduce((n, run) => Math.max(n, run.length), 0));
  return fence + " " + line + " " + fence;
}

// Other text can quote a file too. It only needs a code span when Markdown could act on it.
const plain = (text: string) => (/^[\p{L}\p{N} .,:;()+'"%°²³·→—=-]*$/u.test(text) ? text : code(text));

function names(report: Report, sentence: string) {
  const parts = partsOf(report, sentence);
  if (!parts) return "";
  const listed = parts.listed.map(({ name, count, size }) => [count + code(name), size].filter(Boolean).join(" "));
  return ` Parts: ${listed.join(", ")}${parts.more ? ` and ${parts.more} more` : ""}.`;
}

// The exported review: one line per change, with everything the list says about it.
export function markdown(
  { report, scene, title, notes }: { report: Report; scene: Scene; title: string; notes: string[] },
  rows: ChangeRow[],
  decisions: Decisions,
  source: string,
  stamp: string,
) {
  const said = (group: ChangeRow[]) => [...new Set(group.flatMap((r) => facts(r)).map((f) => f.text))].filter((text) => text !== SAMPLED).map(plain).join("; ");
  // The bodies of a part that are one row in the list are one line. Everything else has its own.
  const rowOf = new Map(groupsFor(rows, scene, report).flatMap((group, i) => group.map((r) => [r, i] as const)));
  const lines = new Map<string, ChangeRow[]>();
  for (const r of rows) {
    const key = r.body ? `${rowOf.get(r)} ${r.body.of}` : "row" + r.i;
    lines.set(key, [...(lines.get(key) ?? []), r]);
  }
  const groups = [...lines.values()], counted = (c: Category) => report.counts[c]! - rows.filter((r) => r.cat === c).length + groups.filter(([r]) => r.cat === c).length;
  const counts = PRIORITY.filter((c) => report.counts[c]).map((c) => `- ${counted(c)} ${LABEL[c]}`);
  const only = onlyRemarks(report);
  const changes = groups.map((group) =>
    "- " + [
      `**${group.length > 1 ? groupText(group, report).label : delta(group[0])}**`,
      code(group[0].property ? group[0].part : group[0].name),
      said(group),
      group.length > 1 ? decisionText(group, decisions, report).toLowerCase() : decisions[group[0].i],
    ].filter(Boolean).join(" · "));
  const shift = modelShift(report);
  if (shift) changes.unshift(shift + "\n");
  return `# ${plain(title || "CAD comparison")}

${notes.length ? notes.map((n) => `> ${plain(n)}${names(report, n)}`).join("\n") + "\n\n" : ""}**Mode:** ${report.mode}  
**Generated:** ${stamp}${report.coverage ? `  \n**Coverage:** ${coverageText(report)}` : ""}

## Counts
${counts.join("\n") || (only ? `_${report.coverage ? "Reported:" : "Only"} ${only}_` : `_${noChanges(report, shift ? "other changes" : "changes")}_`)}

${source}

## Changes
${changes.join("\n") || "_None_"}${rows.some((r) => r.peak !== undefined) ? `\n\n${SAMPLED}.` : ""}

---
Reviewed with ${SITE_NAME}.
`;
}
