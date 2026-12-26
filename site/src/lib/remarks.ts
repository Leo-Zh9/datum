import { coverageText } from "./coverage.ts";
import { mm } from "../formats/remarks.ts";
import type { Remark, Report } from "../types.ts";

const ONLY = {
  below_threshold: "differences below the threshold",
  printable_items: "changes to which items are printed",
  left_out: "differences in what was left out",
  not_compared: "differences in what was not compared",
  open_mesh: "meshes that are no longer closed",
  large_surface: "surfaces too large to check closely",
  loose_surfaces: "surfaces that do not meet",
  fewer_decimals: "differences in the last decimals",
  check_files: "files that may not belong together",
};
const differing = ({ remarks = [] }: Pick<Report, "remarks">) => remarks.filter((r) => r.differs);
const sentences = (remarks: Remark[]) => remarks.map((r) => r.text);
// Beside a difference, the others can go, but not that something was never looked at.
const telling = ({ remarks = [] }: Pick<Report, "remarks">) => remarks.filter((r) => r.differs || r.kind === "not_compared");

// The names behind a sentence that counts parts. The sentence itself never has words from a file.
const LISTED = 12;
export function partsOf({ remarks = [] }: Pick<Report, "remarks">, sentence: string) {
  const parts = remarks.find((r) => r.text === sentence)?.parts;
  return parts && {
    listed: parts.slice(0, LISTED).map(({ name, count, mm: size }) => ({
      name, count: count > 1 ? `${count} × ` : "", size: size ? (count > 1 ? "up to " : "") + mm(size) : "",
    })),
    more: parts.slice(LISTED).reduce((sum, { count }) => sum + count, 0),
  };
}

// Smaller edits can be there, so the threshold belongs to every sentence that says nothing was found.
export const noChanges = ({ threshold_mm, coverage }: Pick<Report, "threshold_mm" | "coverage">, what = "changes") =>
  coverage ? `No ${what} detected` + (threshold_mm ? ` above ${threshold_mm} mm` : "") + " in compared data" : `No ${what} found` + (threshold_mm ? ` above ${threshold_mm} mm` : "");

// What to say when a report lists no changes. A remark that differs stands in place of "no changes".
export function withoutChanges(report: Pick<Report, "remarks" | "threshold_mm" | "coverage">, none = noChanges(report) + ".") {
  return [...(differing(report).length ? sentences(telling(report)) : [none, ...sentences(report.remarks ?? [])]), coverageText(report)].filter(Boolean).join(" ");
}

// What to say above a list without design changes, such as one with only a new name. The remarks that differ are
// said there as well, unless the page already does.
export function besideRows(report: Pick<Report, "remarks" | "threshold_mm" | "coverage">, said = false) {
  const only = onlyRemarks(report);
  return { heading: only ? (report.coverage ? "Reported: " : "Only ") + only : noChanges(report, "design changes"), text: [...(said ? [] : sentences(telling(report))), coverageText(report)].filter(Boolean).join(" ") };
}

export const onlyRemarks = (report: Pick<Report, "remarks">) =>
  [...new Set(differing(report).map((r) => ONLY[r.kind]))].join(" and ");
