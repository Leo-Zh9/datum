import { coverageText } from "@/lib/coverage";
import { BrowserLimits, ExactLimits } from "@/components/Limits";
import { fmt } from "@/lib/format";
import { noChanges, onlyRemarks, partsOf } from "@/lib/remarks";
import { displayName } from "@/lib/review";
import { asset } from "@/lib/paths";
import { short } from "@/lib/samples";
import { kind } from "@/formats/settings";
import type { Report, SampleInfo } from "@/types";

function Parts({ of }: { of: ReturnType<typeof partsOf> }) {
  if (!of) return null;
  return (
    <ul className="mt-2 space-y-1 text-xs">
      {of.listed.map(({ name, count, size }) => (
        <li key={name} className="flex justify-between gap-4">
          <span className="wrap-anywhere">{count}{displayName(name)}</span>
          <span className="shrink-0">{size}</span>
        </li>
      ))}
      {of.more > 0 && <li>and {of.more} more</li>}
    </ul>
  );
}

// Result details, source attribution, report notes and comparison limits.
export function AboutPanel({
  report,
  sample,
  formats,
  several,
  notes,
}: {
  report: Report;
  sample?: SampleInfo;
  formats: string[]; // the extensions of the compared files
  several: boolean; // the model has more than one part
  notes: string[];
}) {
  const exact = report.mode === "exact";
  const reg = report.registration;
  const spins = report.symmetric_spins;
  const a = (href: string, text: string) => (
    <a className="link" href={href} rel="noopener">
      {text}
    </a>
  );

  return (
    <div className="space-y-6 py-5 text-sm">
      <section className="space-y-3">
        {sample && <p className="text-muted">{sample.summary}</p>}
        {!report.changes.length && !onlyRemarks(report) && <p>{noChanges(report, reg ? "other changes" : "changes")}.</p>}
        {report.coverage && <p className="text-muted">{coverageText(report)}</p>}
        {exact && (
          <p className="text-muted">Computed with the exact STEP pipeline. Sample geometry is rendered as meshes.</p>
        )}
        {reg && (
          <p className="text-muted">
            The whole {reg.drawing ? "drawing" : "model"} sits {fmt(Math.hypot(...(reg.translation_mm as [number, number, number])), 0)} mm elsewhere
            in the new file ({reg.translation_mm.map((v) => fmt(v)).join(", ")} mm
            {reg.rotation_deg ? `, turned ${fmt(reg.rotation_deg)}°` : ""}). {reg.agreeing_occurrences} of{" "}
            {reg.of_occurrences}{" "}
            {reg.drawing ? "matched entities" : exact ? "matched parts with known frames" : "matched parts"} moved by the
            same amount. {reg.drawing ? "The changes are measured apart from it." : "The viewer aligns the two exports before measuring individual moves."}
          </p>
        )}
        {report.reframed_placements > 0 && (
          <p className="text-muted">
            {report.reframed_placements} placement{report.reframed_placements > 1 ? "s" : ""} changed only because the
            exporter moved a part or sub-assembly frame. Nothing moved in world space, so{" "}
            {report.reframed_placements > 1 ? "they are" : "it is"} not listed.
          </p>
        )}
        {spins > 0 && (
          <p className="text-muted">
            {spins} part{spins > 1 ? "s" : ""} only turned about {spins > 1 ? "their" : "its"} own axis of symmetry,
            centre fixed, and {spins > 1 ? "are not listed as moves" : "is not listed as a move"}.
          </p>
        )}
        {notes.map((n) => (
          <div key={n} className="text-muted">
            <p>{n}</p>
            <Parts of={partsOf(report, n)} />
          </div>
        ))}
        {!exact && formats.some((x) => kind("." + x) === "model") && (
          <p className="text-muted">
            {several && "Each solid is compared on its own, so a moved sub-assembly shows as each of its parts moving. "}
            Mirrored parts, small reshapes and parts flipped in place can be missed.
          </p>
        )}
      </section>

      {sample && (
        <section className="space-y-3">
          <h3 className="text-base font-medium">Source and licence</h3>
          <p className="text-muted">
            {sample.project}, {sample.repo}, licensed {sample.license} ({a(sample.license_url, "licence")}).
          </p>
          <p className="flex flex-wrap gap-x-4 gap-y-2">
            {a(asset(`/samples/${sample.name}/SOURCE.txt`), "Source files and attribution")}
            {a(asset(`/samples/${sample.name}/LICENSE.txt`), "Full licence text")}
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-faint">Old</dt>
            <dd className="min-w-0 wrap-anywhere font-mono text-xs leading-5">
              {`${sample.base.path} @ ${short(sample.base.commit)}`}
            </dd>
            <dt className="text-faint">New</dt>
            <dd className="min-w-0 wrap-anywhere font-mono text-xs leading-5">
              {`${sample.head.path} @ ${short(sample.head.commit)}`}
            </dd>
          </dl>
          <p className="text-muted">
            {sample.source === "demo"
              ? "Designed for demonstration. These are generated revisions of a gantry assembly, compared with the same pipeline as the public hardware samples."
              : "The meshes are derived from the STEP revisions above."}
          </p>
        </section>
      )}

      <section className="divide-y divide-line border-y border-line">
        <details className="disclosure" open={!exact}>
          <summary>Browser comparison limits</summary>
          <div className="pb-5">
            <BrowserLimits formats={formats} />
          </div>
        </details>
        {(exact || formats.some((x) => /^ste?p$/.test(x))) && (
          <details className="disclosure">
            <summary>Exact STEP comparison limits</summary>
            <div className="pb-5">
              <ExactLimits />
            </div>
          </details>
        )}
      </section>
    </div>
  );
}
