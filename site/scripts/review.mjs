// review.mjs OLD NEW [OLD_NAME NEW_NAME REPORT.json]. The names are those in the repository.
import { readFileSync, writeFileSync } from "node:fs";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { freshWhenFull } from "../src/formats/model.ts";
import { count } from "../src/formats/remarks.ts";
import { Damaged, Unsupported } from "../src/formats/unsupported.ts";
import { measurementPair, propertyDisplay } from "../src/lib/format.ts";
import { coverageText } from "../src/lib/coverage.ts";
import { noChanges, onlyRemarks } from "../src/lib/remarks.ts";
import { modelShift, NOT_COMPARED, POSITION_UNCLEAR, SAME_AFTER_TURN } from "../src/lib/review.ts";
import { LABEL } from "../src/types.ts";

const out = (message) => process.stdout.write(message + "\n");
const quote = (value) =>
  String.fromCharCode(96) +
  String(value ?? "—")
    .replace(/[\x00-\x1f\x60\x7f]/g, " ")
    .slice(0, 300)
    .replaceAll("|", "\\|") +
  String.fromCharCode(96);
try {
  const [base, head, old = base, next = head, json] = process.argv.slice(2);
  if (!base || !head) throw new Error("Expected two files.");
  // Libraries may log input strings. Keep diagnostics out of Markdown and workflow commands.
  console.log = console.info = console.warn = console.error = () => {};
  const unit = process.env.DATUM_UNIT || "mm";
  const settings = {
    base: process.env.DATUM_BASE_UNIT || unit,
    head: process.env.DATUM_HEAD_UNIT || unit,
    tolerance: Number(process.env.DATUM_THRESHOLD || 0.15),
  };
  const cad = freshWhenFull(occt);
  const run = (a, b) => compare(a, b, cad, settings);
  const files = [[old, base], [next, head]].map(([name, path]) => ({ name, bytes: new Uint8Array(readFileSync(path)) }));
  const { report } = await run(...files).catch(async (error) => {
    // The old file is read first. A damaged new file must fail even when the old one is unsupported.
    if (error instanceof Unsupported) await run(files[1], files[1]);
    throw error;
  });
  if (json) writeFileSync(json, JSON.stringify(report));
  out("### " + quote(next) + "\n");
  for (const note of report.notes ?? []) out("> " + note);
  if (report.coverage) out("> " + coverageText(report));
  for (const { name, base, head } of report.undrawn ?? []) out("> Not drawn: " + count(Math.max(base, head), "face") + " of " + quote(name));
  out("");
  const shift = modelShift(report);
  if (shift) out(shift + "\n");
  else if (!report.changes.length && !onlyRemarks(report))
    out(/\.(stl|3mf|obj)$/i.test(next) && !report.same_triangles ? `${noChanges(report)}, but the file is not identical.` : noChanges(report) + ".");
  if (report.changes.length) out("| Part | Change | Before | After |\n| --- | --- | ---: | ---: |");
  for (const c of report.changes.slice(0, 30)) {
    let label = LABEL[c.category], before = "—", after = "—";
    if (c.field || c.category === "quantity_changed") {
      const display = propertyDisplay(c.field ?? "quantity", c.before, c.after);
      label = quote(display.field);
      before = quote(display.before);
      after = quote(display.after);
    } else if (c.evidence?.remeshed) {
      label += ", an export with other settings can explain the difference";
    } else if (c.evidence?.mirrored) {
      label = "Replaced by its mirror image, or a feature moved to the mirrored place";
    } else if (c.evidence?.position_unclear) {
      label += "<br>" + POSITION_UNCLEAR;
    } else if (c.evidence?.max_sample_mm != null) {
      label = "Peak sampled difference · " + Number(c.evidence.max_sample_mm.toPrecision(4)) + " mm";
      // A computed area always differs in its last digits.
      const [old, now] = [c.before, c.after].map((side) => Number(side?.area_mm2?.toFixed(3)));
      if (Math.abs(now - old) > 0) {
        label = "Surface area (mm²)<br>" + label;
        ({ before, after } = measurementPair([old], [now]));
      }
    } else if (c.evidence?.centroid_moved_mm != null) {
      const { centroid_moved_mm: mm, turned, same_shape_after_turn: same, shape_compared: compared } = c.evidence;
      label = [mm > 0 && "moved " + Number(mm.toPrecision(4)) + " mm", turned && "rotated"].filter(Boolean).join(" · ");
      label = label[0].toUpperCase() + label.slice(1) + (same ? "<br>" + SAME_AFTER_TURN : "") + (compared === false ? "<br>" + NOT_COMPARED : "");
    }
    out("| " + quote(c.name) + " | " + label + " | " + before + " | " + after + " |");
  }
  if (report.changes.length > 30) out("\nSee the JSON report for all " + report.changes.length + " changes.");
  // A change of a block stands for those of its entities. A hole that went from it is a removal too.
  const found = new Set(report.changes.flatMap((c) => [c.category, ...(c.evidence?.entities ?? []).map((e) => e.category)]));
  if ((process.env.FAIL_ON ?? "").split(",").some((c) => found.has(c.trim()))) process.exitCode = 1;
} catch (error) {
  if (error instanceof Unsupported || error instanceof Damaged) {
    out(error.message);
    process.exitCode = error instanceof Damaged ? 66 : 65; // Node.js itself uses the low numbers
  } else {
    process.stderr.write(
      "The files could not be compared. " +
        String(error.message)
          .replace(/[\r\n:]/g, " ")
          .slice(0, 400) +
        "\n",
    );
    process.exitCode = 2;
  }
}
