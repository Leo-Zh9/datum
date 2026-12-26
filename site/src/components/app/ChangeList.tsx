"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { COLOR, LABEL, PRIORITY, type Category, type Report, type SampleInfo, type Scene } from "@/types";
import type { ChangeRow } from "@/lib/rows";
import { copies, decisionText, delta, displayName, facts, groupsFor, isPart, isUncertain, largest, modelShift, ofOnePart, partName, rowText, sectionFor, sections, tellApart, type Section, type Decision, type Decisions } from "@/lib/review";
import { coverageText } from "@/lib/coverage";
import { besideRows, withoutChanges } from "@/lib/remarks";

export type Expanded = Partial<Record<Section, boolean>>; // the groups that are open, once that was decided

// Otherwise nobody knows why Before and After look the same after a move of the whole model.
const LAID = "The view lays both files on each other.";
const PLACES = 8; // to go to, the largest ones

export function ChangeList({
  colors,
  rows,
  scene,
  report,
  said,
  focus,
  notes,
  selected,
  onSelect,
  places: found,
  place: chosen,
  onPlace,
  related,
  onRelated,
  scrollKey,
  decisions,
  decide,
  onClear,
  query,
  setQuery,
  expanded,
  setExpanded,
}: {
  colors: typeof COLOR;
  rows: ChangeRow[];
  scene: Scene;
  report: Report;
  said: boolean; // whether the page already shows the remarks
  focus?: string;
  notes?: SampleInfo["notes"];
  selected: number | null;
  onSelect: (i: number) => void;
  places: number; // where the selected part changed
  place: number | null;
  onPlace: (i: number) => void;
  related: { row: number; part: number; overlap?: string }[];
  onRelated: (i: number, part: number) => void;
  scrollKey: number;
  decisions: Decisions;
  decide: (i: number, d?: Decision) => void;
  onClear: () => void;
  query: string;
  setQuery: (q: string) => void;
  expanded: Expanded;
  setExpanded: Dispatch<SetStateAction<Expanded>>;
}) {
  const [search, setSearch] = useState(!!query);
  const [review, setReview] = useState("");
  const [category, setCategory] = useState<Category | "">("");
  const active = useRef<HTMLLIElement>(null);
  const changes = useRef<HTMLUListElement>(null);
  const groups = useMemo(() => groupsFor(rows, scene, report, focus), [rows, scene, report, focus]);
  const whole = useMemo(() => new Map(groups.flatMap((group) => group.map((r) => [r.i, group] as const))), [groups]);
  const filtered = groups
    .map((group) =>
      group.filter(
        (r) =>
          (!category || category === r.cat) &&
          (r.name + " " + r.part + " " + partName(r) + " " + r.assembly)
            .toLowerCase()
            .includes(query.toLowerCase().trim()) &&
          (!review || (decisions[r.i] ?? "pending") === review) &&
          (review !== "pending" || decisionText(group, decisions, report) !== "Accepted"),
      ),
    )
    .filter((group) => group.length);
  useEffect(() => {
    const element = active.current;
    if (!element) return;
    const list = element.parentElement!;
    const reveal = () => {
      const y = element.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (y < 0 || y + element.offsetHeight > list.clientHeight) list.scrollTop += y;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [scrollKey, selected, review, category]);
  useEffect(() => {
    if (scrollKey) {
      setReview("");
      setCategory("");
    }
  }, [scrollKey]);
  const available = PRIORITY.filter((c) => report.counts[c]);
  const places = tellApart(filtered, report);
  const narrowed = !!(query || category || review);
  const reset = () => {
    setCategory("");
    setQuery("");
    setReview("");
  };
  const large = groups.length > 12;
  const measured = filtered.length > 0 && filtered.every((g) => g.every((r) => r.property));
  const selectedSection = selected === null ? undefined : sectionFor(rows[selected]);
  const activeSection = groups[0] ? sectionFor(groups[0][0]) : undefined;
  // A comparison starts with every group closed when the first one would push a heading out of view.
  useLayoutEffect(() => {
    const last = [...(changes.current?.querySelectorAll(".section-heading") ?? [])].at(-1);
    if (!large || !last || expanded[activeSection!] !== undefined) return;
    const fits = last.getBoundingClientRect().bottom <= changes.current!.getBoundingClientRect().bottom;
    setExpanded({ ...expanded, [activeSection!]: fits || selectedSection === activeSection });
  }, [expanded]);
  const lists = sections.map((name) => {
    const items = filtered.filter((g) => sectionFor(g[0]) === name);
    const heading = !narrowed && (large || (name === "File details" && items.length !== groups.length));
    const open = !heading || selectedSection === name || (expanded[name] ?? name === activeSection);
    return { name, items, heading, open };
  }).filter(({ items }) => items.length);
  const design = filtered.filter(([r]) => !isUncertain(r) && sectionFor(r) !== "File details").length;
  const verify = filtered.filter(([r]) => isUncertain(r)).length;
  const checked = filtered.filter(([r]) => copies(whole.get(r.i)!, report).every((other) => decisions[other.i])).length;
  function renderGroup(group: ChangeRow[]) {
    const current = group.find((r) => r.i === selected);
    const r = current ?? group[0];
    const multi = group.length > 1;
    const repeated = multi && (isPart(group[0], report) || group.every((other) => other.cat === "position_modified"));
    const def = group.find(
      (item) => report.changes[item.i].level === "definition" && item.cat !== "quantity_changed",
    );
    const hint = r.cat === "property_changed" && r.detail.length <= 17
      ? r.detail
      : delta(r);
    const said = facts(r);
    const all = multi && !def ? rowText(group, !!current, report) : undefined;
    const label = all?.label ?? hint;
    const place = places.get(group[0].i);
    const decided = current ? "" : decisionText(whole.get(r.i)!, decisions, report);
    return (
      <li
        key={group[0].i}
        data-current={!!current}
        style={current ? { borderLeftColor: colors[r.cat] } : undefined}
        ref={current ? active : null}
      >
        <button className={measured ? "change measured" : "change"} aria-pressed={!!current} onClick={() => onSelect(r.i)}>
          <i style={{ background: colors[r.cat] }} />
          <strong>
            {measured && r.property
              ? <>{displayName(r.name)}<small>{r.property.field}</small></>
              : all?.name ?? partName(r)}
            {place && <small> · {place}</small>}
            {decided && <small> · {decided}</small>}
          </strong>
          {measured && r.property ? (
            <>
              <span><b className="sr-only">Before </b>{r.property.before}</span>
              <span><b className="sr-only">After </b>{r.property.after}</span>
            </>
          ) : (
            <span style={{ color: current || isUncertain(r) ? colors[r.cat] : undefined }}>
              {(r.round ? label.replace(/(\d) (mm|→)/g, "$1\u00a0$2").replace(/→ /g, "→\u00a0") : label.replace(/up to (\S+) mm$/, "up\u00a0to\u00a0$1\u00a0mm")) /* a line break would split the amount */}
            </span>
          )}
        </button>
        {current && (
          <div className="evidence" key={r.i}>
            {multi && repeated && (
              <div className="placements">
                {ofOnePart(group) ? "Body" : "Placement"}{" "}
                {group.map((p, i) => (
                  <button key={p.i} aria-pressed={p.i === r.i} onClick={() => onSelect(p.i)}>
                    {p.cat === "quantity_changed" ? delta(p) : i + 1}
                  </button>
                ))}
              </div>
            )}
            {r.cat === "geometry_modified" && !(multi && repeated) && found > 1 && (
              <div className="placements">
                Place{" "}
                {Array.from({ length: Math.min(found, PLACES) }, (_, i) => (
                  <span key={i} className="whitespace-nowrap">
                    <button aria-pressed={i === chosen} onClick={() => onPlace(i)}>
                      {i + 1}
                    </button>
                    {i + 1 === PLACES && found > PLACES && " of " + found}
                  </span>
                ))}
              </div>
            )}
            {notes?.[r.part] && <p>{notes[r.part]}</p>}
            {said.filter((f) => !f.folded && !f.caveat && !(r.property && f.text === r.detail && (measured || label === r.detail)))
              .map(({ text }) => <p className="wrap-anywhere" key={text}>{text}</p>)}
            {r.whole && scene.registration && <p>{LAID}</p>}
            {!r.in3d && <p>No linked 3D geometry</p>}
            {related.map(({ row, part, overlap }) => (
              <div className="related-change" key={part + "-" + row}>
                {overlap ? "Overlaps" : "Also on this part"}
                <button onClick={() => onRelated(row, part)} style={{ color: colors[rows[row].cat] }}>
                  {overlap ? displayName(overlap) + " · " : ""}{delta(rows[row])}
                </button>
              </div>
            ))}
            <label className="review-state">
              <span className="sr-only">Review on this device</span>
              <select
                value={decisions[r.i] ?? ""}
                onChange={(e) => {
                  decide(r.i, (e.target.value as Decision) || undefined);
                  if (review && (e.target.value || "pending") !== review) onClear();
                }}
              >
                <option value="">Not reviewed</option>
                <option disabled={isUncertain(r)} value="accepted">
                  Accepted
                </option>
                <option value="investigate">Investigate</option>
              </select>
            </label>
            <details
              onToggle={(e) => {
                if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: "nearest" });
              }}
            >
              <summary>Details</summary>
              <div className="record">
                {multi && !repeated && (
                  <div className="placements">
                    {group.map((p, i) => (
                      <button key={p.i} aria-pressed={p.i === r.i} onClick={() => onSelect(p.i)}>
                        {p.cat === "quantity_changed"
                          ? "Quantity"
                          : report.changes[p.i].level === "definition"
                            ? "Part"
                            : "Placement " + (i + (def ? 0 : 1))}
                      </button>
                    ))}
                  </div>
                )}
                <p>{r.name}</p>
                {said.filter((f) => f.folded).map(({ text }) => <p key={text}>{text}</p>)}
              </div>
            </details>
            {said.filter((f) => f.caveat).map(({ text }) => <p className="clear-both" key={text}>{text}</p>)}
          </div>
        )}
      </li>
    );
  }

  const shift = modelShift(report), beside = besideRows(report, said);
  // Keep routine limited coverage scope below active change rows so mobile viewports
  // do not lose visible rows; keep partial/inconclusive coverage prominently above.
  const foot = !!(design || verify) && report.coverage?.state === "limited";
  const lead = foot ? besideRows({ ...report, coverage: undefined }, said).text : beside.text;
  if (!rows.length) return <p className="py-6 text-muted">{shift} {withoutChanges(report, shift ? "" : undefined)} {shift && scene.registration && LAID}</p>;
  return (
    <>
      {(shift || lead) && <p className="pt-3 text-xs text-muted">{[shift, lead].filter(Boolean).join(" ")}</p>}
      <div className="list-heading">
        <span>
          {narrowed
            ? filtered.length + (filtered.length === 1 ? " match" : " matches")
            : design || verify
              ? [design && (design + (design === 1 ? " design change" : " design changes")),
                 verify && (verify + " to verify")].filter(Boolean).join(" · ")
              : beside.heading}
          {checked > 0 ? " · " + checked + " reviewed" : ""}
        </span>
        <button
          aria-expanded={search}
          onClick={() => {
            if (search) reset();
            setSearch(!search);
          }}
        >
          {search ? "Reset" : "Filter"}
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <path d="M1 5H4M8 5H15M1 11H9M13 11H15" />
            <circle cx="6" cy="5" r="2" />
            <circle cx="11" cy="11" r="2" />
          </svg>
        </button>
      </div>
      {search && (
        <div className="filters">
          <input
            type="search"
            placeholder="Find a part"
            aria-label="Find a change"
            value={query}
            onChange={(e) => { onClear(); setQuery(e.target.value); }}
          />
          <select aria-label="Review status" value={review} onChange={(e) => { onClear(); setReview(e.target.value); }}>
            <option value="">All statuses</option>
            <option value="pending">Not reviewed</option>
            <option value="accepted">Accepted</option>
            <option value="investigate">Investigate</option>
          </select>
          {available.length > 1 && (
            <select aria-label="Change type" value={category}
              onChange={(e) => { onClear(); setCategory(e.target.value as Category | ""); }}>
              <option value="">All types</option>
              {available.map((c) => (
                <option key={c} value={c}>{LABEL[c][0].toUpperCase() + LABEL[c].slice(1)}</option>
              ))}
            </select>
          )}
        </div>
      )}
      {measured && <div className="measure-head"><span>Property</span><span>Before</span><span>After</span></div>}
      <ul className="changes" aria-label="Changes" ref={changes}>
        {lists.flatMap(({ name, items, heading, open }) => [
          heading && (
            <li className="section-heading" key={name}>
              <button aria-expanded={open} onClick={() => {
                if (selectedSection === name) onClear();
                setExpanded((prev) => ({ ...prev, [name]: !open }));
                // On a phone all groups can be closed at first. Then one tap shows a change, and not only its row.
                const change = largest(items.flatMap((group) => group.find((r) => r.in3d) ?? []));
                if (selected === null && change !== undefined && !lists.some((list) => list.open)) onSelect(change);
              }}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                  <path d="m6 3 5 5-5 5" />
                </svg>
                {name === "Needs verification" && <i style={{ backgroundColor: colors.unresolved_identity }} />}
                {name}
                <span>{items.length}</span>
              </button>
            </li>
          ),
          ...(open ? items.map(renderGroup) : []),
        ])}
        {!filtered.length && (
          <li className="py-5 text-muted">
            No matching changes.{" "}
            <button className="link" onClick={reset}>
              Reset filters
            </button>
          </li>
        )}
        {foot && <li className="coverage-footer py-3 text-xs text-muted">{coverageText(report)}</li>}
      </ul>
    </>
  );
}
