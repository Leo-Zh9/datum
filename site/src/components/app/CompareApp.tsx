"use client";

// The app at /compare/: a sample (?sample=<name>) or two files of your own, the 3D
// view on one side and the result on the other.

import dynamic from "next/dynamic";
import { Brand } from "@/components/Brand";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { remark } from "@/formats/remarks";
import { defaults, ext, kind, unitNames, validate, type Settings, type Unit } from "@/formats/settings";
import { fetchPreview, findPreview, parsePreview, previewNote, previewParams, type Preview } from "@/lib/githubPreview";
import { compareFiles, loadSample, prepareReader, readPair } from "@/data";
import { fmt } from "@/lib/format";
import { markdown } from "@/lib/markdown";
import { seen, type Page } from "@/lib/analytics";
import { dropSetup, openSetup, SetupDialog, setupInAddress } from "../Integration";
import { firstChange, githubLink, partName, revision, savedDecisions, type Decision, type Decisions } from "@/lib/review";
import type { CameraStore } from "./Viewer3D";
import { BASE_PATH } from "@/lib/paths";
import { changeRows } from "@/lib/rows";
import { SAMPLES, sampleByName, short } from "@/lib/samples";
import { DEFAULT_SAMPLE, SITE_NAME } from "@/lib/site";
import { ReviewColors, useReviewColors } from "./ReviewColors";
import { LABEL } from "@/types";
import type { Change, Report, SampleInfo, Scene, Side } from "@/types";
import { partChanges } from "@/lib/partChanges";
import { changeView, followView, indexParts, maskFor, onlyPart, type Part, type View, type VisibilityAction } from "@/lib/visibility";
import { PartsPanel } from "./PartsPanel";
import { AboutPanel } from "./AboutPanel";
import { BomPanel } from "./BomPanel";
import { ChangeList, type Expanded } from "./ChangeList";
import { ViewerGuard } from "./ViewerGuard";
import { FilesDialog } from "./FilesDialog";
import { addFiles, placed, type Files } from "@/lib/filePair";
import type { ViewMode } from "./Viewer3D";
import type { Place } from "@/lib/clearView";

// three.js and the 3D view load only here, after the page is up
const loadViewer = () => import("./Viewer3D");
const Viewer3D = dynamic(loadViewer, { ssr: false });
// Get that code while files are chosen or compared. If it fails, the view asks again and reports it.
const prepareViewer = () => void loadViewer().catch(console.warn);

interface Result {
  report: Report;
  scene: Scene;
  sample?: SampleInfo;
  title: string;
  file?: string; // the new revision
  notes: string[];
  timing?: string; // for the exports only
  refit?: { side: Side; unit: Unit; run: () => void }; // compares the same files again in the unit that fits
  formats: string[]; // the extensions of both files
  key: string;
}

type Tab = "parts" | "changes" | "bom" | "about";

const sampleCache = new Map<string, Promise<{ scene: Scene; report: Report }>>();
const fetchSample = (name: string) => {
  let p = sampleCache.get(name);
  if (!p) {
    p = loadSample(name);
    p.catch(() => sampleCache.delete(name));
    sampleCache.set(name, p);
  }
  return p;
};

function revisionUrl(preview: Preview, side: Side) {
  const pair = preview.files[preview.index];
  const path = side === "base" ? pair.old : pair.next;
  return `https://github.com/${preview.repo}/blob/${preview[side]}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

function setUrl(url: string) {
  history.replaceState(history.state, "", url);
}

async function fingerprint(file: Uint8Array<ArrayBuffer>) {
  const bytes = await crypto.subtle.digest("SHA-256", file);
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

// The end of the slider that shows a part of one revision only.
const onlySide = (base: boolean, head: boolean) => (base === head ? null : base ? 0 : 100);
const partSide = (part: Part) => onlySide(part.base !== undefined, part.head !== undefined);
// The revision that shows a change, if only one does. That can be a part which exists on one side only, or
// a reshaped one with marks on one side only: an insert that is gone from a mesh is marked in the old file.
function changeSide({ category, occ }: Change, scene: Scene) {
  const marked = (side: Side) => occ[side].some((i) => scene.meshes[scene[side][i].g]?.changedFaces?.includes(1));
  const [base, head] = [occ.base.length > 0, occ.head.length > 0];
  return category === "geometry_modified" && base && head ? onlySide(marked("base"), marked("head")) : onlySide(base, head);
}

const angles: Record<string, [number, number, number]> = {
  "jubilee-groovemount": [-1.45, -1, 0.85],
  "stealthburner-cw2": [-1.4, 1, 0.9],
  "voron-tap-r6-r8": [-1, 2.35, 0.7],
};
const discussion: Record<string, string> = {
  "stealthburner-cw2": "https://github.com/VoronDesign/Voron-Stealthburner/issues/24",
  "voron-tap-r6-r8": "https://github.com/VoronDesign/Voron-Tap/pull/62",
};
export function CompareApp() {
  const palette = useReviewColors();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const incoming = useRef<URLSearchParams | null>(null);
  const setup = useRef<HTMLDialogElement>(null);
  const cameras = useRef<CameraStore>({});
  const [introduce, setIntroduce] = useState(false);
  // The reader's slider position, and the one that shows a selected part of one revision meanwhile.
  const [chosen, setChosen] = useState(100);
  const [shown, setShown] = useState<number | null>(null);
  const wipe = shown ?? chosen;
  const setWipe = useCallback((position: number) => {
    setChosen(position);
    setShown(null);
  }, []);
  const [large, setLarge] = useState(false);
  const [notice, setNotice] = useState("");
  const [decisions, setDecisions] = useState<Decisions>({});
  const [issue, setIssue] = useState("");
  const [previous, setPrevious] = useState<string[]>([]);
  const [revisionKey, setRevisionKey] = useState("");
  const decide = (id: number, d?: Decision) => {
    if (!result) return;
    const next = { ...decisions };
    if (d) next[id] = d;
    else delete next[id];
    setDecisions(next);
    try {
      localStorage.setItem(result.key, JSON.stringify(next));
      if (!result.sample && revisionKey) {
        // Store only the flagged names locally. A new comparison never inherits approval.
        localStorage.setItem(
          "datum:check:" + revisionKey,
          JSON.stringify(rows.filter((r) => next[r.i] === "investigate").map((r) => r.file ?? r.name)),
        );
      }
    } catch {
      setNotice("Storage unavailable. Decisions will last for this session.");
    }
  };
  // what is being shown
  // the default sample's heading is in the prerendered page; the URL can change it
  const [sampleName, setSampleName] = useState<string | null>(DEFAULT_SAMPLE); // null: your files
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState("Loading the sample…");
  const loadToken = useRef(0);
  const toResult = useRef(false); // the link that was clicked goes away, so the focus goes on to the new result
  useEffect(() => {
    if (toResult.current) document.getElementById("result")?.focus({ preventScroll: true });
    toResult.current = false;
  }, [result]);

  // The review does not need the 3D view, which a browser can refuse or stop.
  const viewport = useRef<HTMLDivElement>(null);
  const lost = useRef(new Set<Node>());
  const [noView, setNoView] = useState(false);
  const [stopped, setStopped] = useState(false);
  const checkViews = () => {
    lost.current = new Set([...lost.current].filter((canvas) => viewport.current?.contains(canvas)));
    setStopped(lost.current.size > 0);
  };
  useEffect(() => {
    const root = viewport.current!;
    const change = (e: Event) => {
      if (e.type === "webglcontextlost") lost.current.add(e.target as Node);
      else lost.current.delete(e.target as Node);
      checkViews();
    };
    // These events do not bubble.
    for (const type of ["webglcontextlost", "webglcontextrestored"]) root.addEventListener(type, change, true);
    return () => {
      for (const type of ["webglcontextlost", "webglcontextrestored"]) root.removeEventListener(type, change, true);
    };
  }, []);

  // view state
  const [mode, setMode] = useState<ViewMode>("wipe");
  const [linked, setLinked] = useState(true);
  const [dim, setDim] = useState(false);
  const [fitKey, setFitKey] = useState(0);
  const [frameKey, setFrameKey] = useState(0);
  const [opening, setOpening] = useState(false); // on the whole part with the first change
  const closer = useRef<boolean | null>(null); // and one click goes closer to that change, null before the view is there
  const [tab, setTab] = useState<Tab>("changes");
  const [places, setPlaces] = useState<Place[]>([]); // where the selected part changed
  const [goal, setGoal] = useState<{ row: number; place: number } | null>(null); // the one that the reader went to

  // A change may cover several placements. Picking a mesh targets just one.
  const [row, setRow] = useState<number | null>(null);
  const [partFilter, setPartFilter] = useState("all");
  const [partQuery, setPartQuery] = useState("");
  const [pick, setPick] = useState<number | null>(null);
  const [views, setViews] = useState<View[]>([{ hidden: new Set() }]);
  const { hidden, held } = views[views.length - 1];
  const [scrollKey, setScrollKey] = useState(0);

  // table filters
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Expanded>({});

  // your files
  const [dialog, setDialog] = useState(false);
  const [settings, setSettings] = useState<Settings>(defaults);
  const [files, setFiles] = useState<Files>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const show = useCallback((r: Result, view?: URLSearchParams) => {
    setResult(r);
    setLarge(false);
    setIssue(githubLink(view?.get("source") ?? "") || discussion[r.sample?.name ?? ""] || "");
    setNotice("");
    setPrevious([]);
    setRevisionKey("");
    setDecisions({});
    try {
      setDecisions(savedDecisions(localStorage.getItem(r.key), changeRows(r.report, r.scene)));
      if (!r.sample && r.key.startsWith("datum:local:")) {
        const [, , base, head] = r.key.split(":");
        setRevisionKey(head);
        const flags = JSON.parse(localStorage.getItem("datum:check:" + base) ?? "[]");
        if (Array.isArray(flags)) setPrevious(flags.filter((n) => typeof n === "string"));
      }
    } catch {
      /* local storage is optional */
    }
    cameras.current = {};
    setMode("wipe");
    const animate =
      !!r.sample?.focus &&
      !view?.has("view") &&
      !view?.has("change") &&
      !view?.has("files") &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setIntroduce(animate);
    setWipe(animate ? 0 : 100);
    setLinked(true);
    setDim(false);
    if (view?.has("rev") && r.sample && view.get("rev") !== revision(r.sample)) {
      setNotice("This link references an older revision. Showing the current assembly.");
      view = undefined;
    }
    setTab("changes");
    setViews([{ hidden: new Set() }]);
    setPartFilter("all");
    setPartQuery("");
    setCopied("");
    setRow(null);
    setPick(null);
    setQuery("");
    setExpanded({});
    setMessage("");
    setOpening(false);
    closer.current = null;
    setFitKey(0);
    if (view && (view.has("view") || view.has("change"))) {
      const { parts } = indexParts(r.scene);
      const single = !!onlyPart(parts);
      const t = view.get("tab");
      if ((t === "parts" && !single) || (t === "bom" && !single && r.report.bom.length > 0) || t === "about") setTab(t);
      for (const id of ["base", "head", "wipe", "overlay"]) {
        const cam = view.get(id + "Cam");
        if (cam) cameras.current[id] = cam.split(",").map(Number);
      }
      const valid = (id: number) => Number.isInteger(id) && id >= 0 && id < parts.length;
      const ids = (list: string | null) => new Set((list ?? "").split(",").filter(Boolean).map(Number).filter(valid));
      const only = ids(view.get("only"));
      if (!single) setViews([{
        hidden: view.has("only") ? new Set(parts.map((p) => p.id).filter((i) => !only.has(i))) : ids(view.get("hide")),
        held: view.has("held") ? ids(view.get("held")) : undefined,
      }]);
      setMode(view.get("view") === "wipe" ? "wipe" : view.get("view") === "split" ? "split" : "overlay");
      const part = Number(view.get("part"));
      const change = Number(view.get("change"));
      const target = view.has("change") && r.report.changes[change];
      const side = view.has("part") && valid(part) ? partSide(parts[part]) : target ? changeSide(target, r.scene) : null;
      const pos = Number(view.get("pos") ?? side ?? 100);
      if (side === pos) setShown(pos);
      else if (Number.isFinite(pos)) setWipe(Math.min(100, Math.max(0, pos)));
      setDim(!view.has("solid"));
      setLinked(!view.has("unlinked"));
      if (view.has("part") && valid(part)) setPick(part);
      if (view.has("change") && r.report.changes[change]) {
        setRow(change);
        setScrollKey((k) => k + 1);
      }
      // without a camera the link opens on what it selects
      setFrameKey(Object.keys(cameras.current).length ? 0 : (k) => k + 1);
      return;
    }
    setFrameKey(0);
    // a sample can name the change worth looking at first
    const focus = r.sample?.focus;
    if (focus) {
      const i = r.report.changes.findIndex(
        (c) => c.name === focus || c.name.endsWith(`(${focus})`) || c.name.includes(`/ ${focus}`),
      );
      if (i >= 0) {
        setRow(i);
        setScrollKey((k) => k + 1);
        // From here the changed place of a reshaped part can be hidden, so all of it has the color. One click goes closer.
        const { category, occ } = r.report.changes[i];
        closer.current = category === "geometry_modified" && occ.head.some((k) => r.scene.meshes[r.scene.head[k].g]?.changedFaces);
        setOpening(closer.current);
      }
    }
    // your files and pull requests open on the part with their first change
    const first = r.sample ? undefined : firstChange(changeRows(r.report, r.scene), r.scene, r.report);
    if (first !== undefined) {
      setOpening(true);
      setRow(first);
      setDim(true);
      setShown(changeSide(r.report.changes[first], r.scene));
      setScrollKey((k) => k + 1);
    }
  }, [setWipe]);

  // One introductory sweep. Any interaction hands control to the reviewer.
  useEffect(() => {
    if (!introduce || !result) return;
    let frame = 0,
      start = 0;
    const cancel = () => {
      cancelAnimationFrame(frame);
      setIntroduce(false);
    };
    const tick = (time: number) => {
      if (!document.querySelector(".viewport canvas")) {
        frame = requestAnimationFrame(tick);
        return;
      }
      if (!start) start = time;
      const t = Math.min(1, Math.max(0, (time - start - 550) / 1650));
      setWipe(Math.round(100 * t * t * (3 - 2 * t)));
      if (t < 1) frame = requestAnimationFrame(tick);
      else setIntroduce(false);
    };
    frame = requestAnimationFrame(tick);
    window.addEventListener("pointerdown", cancel);
    window.addEventListener("keydown", cancel);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", cancel);
      window.removeEventListener("keydown", cancel);
    };
  }, [introduce, result, setWipe]);

  const openSample = useCallback(
    async (name: string, view?: URLSearchParams) => {
      const s = sampleByName(name);
      const token = ++loadToken.current;
      setSampleName(s.name);
      setPreviewError(false);
      if (!view?.has("view") && !view?.has("change") && !view?.has("source"))
        setUrl("?sample=" + encodeURIComponent(s.name) + (setupInAddress() ? "&setup=1" : ""));
      if (!setupInAddress()) seen(`/compare/sample/${s.name}` as Page);
      setResult(null);
      setMessage("Loading the sample…");
      try {
        const { scene, report } = await fetchSample(s.name);
        if (token !== loadToken.current) return;
        show(
          { report, scene, sample: s, title: s.title, notes: (report.remarks ?? []).map((r) => r.text), formats: ["step"], key: "datum:sample:" + s.name + ":" + revision(s) },
          view,
        );
      } catch (e) {
        if (token === loadToken.current) setMessage(`Could not load this sample: ${(e as Error).message}`);
      }
    },
    [show],
  );

  // first load: the sample in the URL, or the default; ?files=1 opens the file dialog
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.has("setup") && q.has("files")) dropSetup(); // the file window opens instead
    else if (q.has("setup")) openSetup(setup);
    if (q.has("preview")) {
      setSampleName(null);
      try {
        setPreview(parsePreview(new URLSearchParams(location.hash.slice(1))));
      } catch {
        setPreviewError(true);
        setMessage("Invalid preview link. Open the current review on GitHub or compare files locally.");
      }
      return;
    }
    if (q.has("files") && location.hash.length > 1) {
      incoming.current = new URLSearchParams(location.hash.slice(1));
      if (incoming.current.has("units")) {
        const [base, head, t] = incoming.current.get("units")!.split(",");
        const saved = { base, head, tolerance: Number(t) } as Settings;
        try {
          validate(saved);
          setSettings(saved);
        } catch {
          /* ignore invalid URL settings */
        }
      }
      if (incoming.current.has("pair")) setStatus("Choose the same two revisions to restore this view.");
      else if (incoming.current.has("units")) setStatus("Your files are no longer open. Choose both revisions again.");
    }
    if (!q.has("files")) {
      const source = githubLink(new URLSearchParams(location.hash.slice(1)).get("source") ?? "");
      if (source) q.set("source", source);
      openSample(q.get("sample") ?? "", q);
    } else {
      setSampleName(null);
      setMessage("Choose two files to compare.");
      seen("/compare/files");
    }
    if (q.has("files")) setDialog(true);
  }, [openSample]);

  // Forward opens the setup window again. The sample behind it is the one in that address.
  useEffect(() => {
    const follow = () => {
      const q = new URLSearchParams(location.search), name = q.get("sample");
      if (name && sampleName && sampleByName(name).name !== sampleName) openSample(name, q);
    };
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, [sampleName, openSample]);

  // Another link in the same tab may differ only behind the #, which loads nothing by itself.
  useEffect(() => {
    const follow = (e: HashChangeEvent) => {
      if (location.hash === "#result") setUrl(e.oldURL); // the skip link shows nothing else
      else location.reload();
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  useEffect(() => {
    if (!preview) return;
    const controller = new AbortController();
    const { signal } = controller;
    const token = ++loadToken.current;
    const current = () => !signal.aborted && token === loadToken.current;
    const progress = (text: string) => { if (current()) setMessage(text); };
    const source = `https://github.com/${preview.repo}/pull/${preview.pr}`;
    setResult(null);
    setPreviewError(false);
    setIssue(source);
    setNotice(previewNote(preview));
    setMessage("Loading revisions from GitHub…");
    if (!setupInAddress()) seen("/compare/pull-request");
    void (async () => {
      try {
        const download = fetchPreview(preview, signal);
        // The list of changes comes first. The view gets its code when the files and the reader are here.
        const { old, next } = preview.files[preview.index];
        void Promise.allSettled([download, prepareReader([old, next])]).then(() => { if (current()) prepareViewer(); });
        const [base, head] = await download;
        const out = await compareFiles(await readPair(base, head, signal), progress, preview.settings, signal);
        if (!current()) return;
        const view = new URLSearchParams(location.hash.slice(1));
        view.set("source", source);
        if (view.has("change") && !view.has("view")) view.set("view", "wipe");
        const path = preview.files[preview.index];
        show({
          report: out.report, scene: out.scene, title: head.name, file: head.name, formats: [ext(base.name), ext(head.name)],
          key: "datum:github:" + JSON.stringify([preview.repo, preview.base, preview.head, path, preview.settings]),
          notes: [
            `${preview.repo} · ${path.old} → ${path.next}`,
            ...(out.report.notes ?? []),
            ...(kind(head.name) === "model" ?
              ["Highlighted faces contain samples that differ. On coarse meshes, a highlighted triangle can extend beyond the edit."] : []),
            ...(preview.run && /\.ste?p$/i.test(head.name) ? ["See the GitHub report for exact STEP checks."] : []),
          ],
        }, view);
        setNotice(previewNote(preview));
      } catch (error) {
        if (!current()) return;
        setPreviewError(true);
        setMessage(error instanceof TypeError ? "Unable to download these public revisions." : (error as Error).message);
      }
    })();
    return () => controller.abort();
  }, [preview, show]);

  const openPreview = (next: Preview) => {
    setUrl(`?preview=1#${previewParams(next)}`);
    setPreview(next);
  };
  const switchPreview = (index: number) => {
    if (preview && index !== preview.index) openPreview({ ...preview, index });
  };
  const openPull = async (link: string) => {
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setStatus("Reading pull request…");
    try {
      const found = await findPreview(link, controller.signal);
      if (controller.signal.aborted) return;
      incoming.current = null;
      setStatus("");
      setDialog(false);
      setSampleName(null);
      openPreview(found);
    } catch (e) {
      if (!controller.signal.aborted) setStatus((e as Error).message);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  };

  useEffect(() => {
    if (dialog) void prepareReader([files.base?.name ?? "", files.head?.name ?? ""]).then(prepareViewer);
  }, [dialog, files]);

  const add = useCallback((incoming: File[], side?: Side) => {
    setStatus(placed(incoming));
    setFiles((cur) => addFiles(cur, incoming, side));
  }, []);
  useEffect(() => {
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files.length || busy || setup.current?.open) return;
      add(files);
      setDialog(true);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [add, busy]);

  const runCompare = async ({ base, head } = files, chosen = settings) => {
    if (!base || !head) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setStatus("Reading revisions…");
    const title = `${base.name} → ${head.name}`;
    try {
      const selectedSettings = kind(base.name) === "model" ? chosen : { ...chosen, tolerance: defaults.tolerance };
      validate(selectedSettings);
      const pair = await readPair(base, head, controller.signal);
      const ids = crypto.subtle ? await Promise.all(pair.map(file => fingerprint(file.bytes))) : null;
      if (controller.signal.aborted) return;
      const view = incoming.current;
      if (view?.has("pair") && (!ids || view.get("pair") !== ids.join("-"))) {
        throw new Error("This link requires the original file pair in the same order.");
      }
      const out = await compareFiles(pair, setStatus, selectedSettings, controller.signal);
      if (controller.signal.aborted) return;
      if (ids && ids[0] === ids[1])
        remark(out.report, { kind: "check_files", text: "Both files are the same, byte for byte.", differs: false });
      ++loadToken.current;
      setStatus("");
      setDialog(false);
      setSampleName(null);
      setPreview(null);
      setPreviewError(false);
      // Files cannot be kept in an address. After a reload these units bring back the decisions of the same pair.
      const units = [selectedSettings.base, selectedSettings.head, selectedSettings.tolerance].join(",");
      setUrl("?files=1#" + new URLSearchParams({ units }));
      seen("/compare/own-files");
      show(
        {
          key: ids
            ? "datum:local:" +
              ids.join(":") +
              ":" +
              units +
              ":v2"
            : "datum:session:" + Date.now(),
          report: out.report,
          scene: out.scene,
          title,
          file: head.name,
          notes: out.report.notes ?? [],
          timing: `Read both files in ${fmt(out.timing.readMs / 1000)} s and compared them in ${Math.round(out.timing.diffMs)} ms, in this browser.`,
          formats: [ext(base.name), ext(head.name)],
          refit: out.fits && { ...out.fits, run: () => {
            const next = { ...selectedSettings, [out.fits!.side]: out.fits!.unit };
            setFiles({ base, head });
            setSettings(next);
            setDialog(true); // it shows the progress, and the unit
            toResult.current = true;
            void runCompare({ base, head }, next);
          } },
        },
        view ?? undefined,
      );
      incoming.current = null;
    } catch (e) {
      if (!controller.signal.aborted) setStatus("Could not compare. " + (e as Error).message);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  };

  const rows = useMemo(() => (result ? changeRows(result.report, result.scene, result.file) : []), [result]);

  const index = useMemo(() => result && partChanges(result.scene, result.report), [result]);
  useEffect(checkViews, [mode, index]); // another mode or result can have other canvases
  const parts = index?.parts ?? [];
  const emptyPrint = index && !parts.length && result?.report.remarks?.some(({ kind }) => kind === "printable_items");
  const only = onlyPart(parts);
  const targets = useMemo(() => {
    if (!index) return [];
    if (pick !== null) return [pick];
    return result && row !== null ? index.ids(result.report.changes[row].occ) : [];
  }, [index, result, row, pick]);
  const selected = useMemo(
    () =>
      maskFor(
        parts,
        targets.filter((i) => !hidden.has(i)),
      ),
    [parts, targets, hidden],
  );
  const hiddenMask = useMemo(() => maskFor(parts, index ? hidden : []), [parts, hidden, index]);
  const off = targets.length > 0 && targets.every((i) => hidden.has(i));
  // The last request wins, also when several come before the view is there.
  const fit = () => {
    setFitKey((k) => k + 1);
    setFrameKey(0);
  };
  const changeVisibility = (action: VisibilityAction, ids: number[]) => {
    const next = changeView(parts, { hidden, held }, action, ids);
    if (next.hidden.size === hidden.size && [...next.hidden].every((i) => hidden.has(i))) return;
    setViews([...views.slice(-30), next]);
    if (action !== "hide") fit();
  };
  const follow = (ids: number[]) => setViews([...views.slice(0, -1), followView(parts, { hidden, held }, ids)]);

  const changeAt = useCallback(
    (side: Side, occurrence: number) => {
      if (!index) return null;
      const id = index.lookup[side][occurrence];
      if (row !== null && selected[side].has(occurrence)) return row;
      return index.changes[id]?.[0] ?? null;
    },
    [index, row, selected],
  );

  const related = useMemo(() => {
    if (!index || row === null || targets.length !== 1) return [];
    const id = targets[0];
    const seen = new Set([rows[row].cat]);
    const links: { row: number; part: number; overlap?: string }[] = [];
    for (const i of index.changes[id]) {
      if (seen.has(rows[i].cat)) continue;
      seen.add(rows[i].cat);
      links.push({ row: i, part: id });
    }
    for (const side of ["base", "head"] as const) {
      const occurrence = index.parts[id][side];
      if (occurrence === undefined) continue;
      for (const other of index.stacks[side].get(occurrence) ?? []) {
        const part = index.lookup[side][other];
        if (part === id || hidden.has(part) || links.some(link => link.part === part)) continue;
        links.push({ row: index.changes[part][0], part, overlap: index.parts[part].name });
      }
    }
    return links;
  }, [index, row, targets, hidden, rows]);

  const clearSelection = useCallback(() => {
    if (pick === null && row === null) return;
    setFitKey((k) => k + 1);
    setRow(null);
    setPick(null);
    setShown(null);
    setDim(false);
    setIntroduce(false);
    setOpening(false);
    hoverSink.current?.(null);
  }, [row, pick]);

  useEffect(() => {
    if (row === null && pick === null) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector("dialog[open]") ||
          (event.target instanceof HTMLElement && event.target.closest("input, select, textarea"))) return;
      clearSelection();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [row, pick, clearSelection]);

  const place = goal && goal.row === row && goal.place < places.length ? goal.place : null;
  const goTo = (next: number) => {
    if (row === null || !result) return;
    setOpening(false);
    setGoal({ row, place: next });
    setShown(onlySide(places[next].base, places[next].head) ?? changeSide(result.report.changes[row], result.scene));
    setDim(true);
    setFrameKey((k) => k + 1);
  };

  const selectRow = (i: number) => {
    // The first click on what is open already goes closer to the change. The next one clears it.
    if (row === i && opening && !stopped && places.length > 1) return goTo(0);
    if (row === i && !(opening && !stopped && (closer.current ?? (mode === "wipe" && !noView)))) return clearSelection();
    setOpening(false);
    setGoal(null);
    setRow(i);
    setLarge(false);
    const c = result?.report.changes[i];
    const visible = !!c && c.occ.head.length + c.occ.base.length > 0;
    setDim(visible);
    if (visible) setShown(changeSide(c, result!.scene)); // a quantity leaves the view of its part as it is
    setPick(null);
    if (c && index) follow(index.ids(c.occ));
    setFrameKey((k) => k + 1);
  };

  const onPick = useCallback(
    (side: Side, occurrence: number | null) => {
      if (!result || occurrence === null) return clearSelection();
      const chosen = selected[side].has(occurrence);
      if (chosen && opening && places.length > 1) return goTo(0);
      if (chosen && !(opening && closer.current)) return clearSelection();
      setOpening(false);
      setGoal(null);
      const best = changeAt(side, occurrence);
      const id = index?.lookup[side][occurrence];
      setPick(id ?? null);
      // A click on a part of one revision keeps the slider, because the part is visible there.
      if (id !== undefined && partSide(index!.parts[id]) === null) setShown(null);
      setRow(best);
      setFrameKey((k) => k + 1);
      if (best !== null) {
        const name = result.report.changes[best].name.toLowerCase();
        setQuery((q) => (name.includes(q.trim().toLowerCase()) ? q : ""));
        if (tab !== "parts") setTab("changes");
        setScrollKey((k) => k + 1);
      }
    },
    [result, index, tab, changeAt, clearSelection, selected, opening, places, goTo],
  );

  // a part as the caption names it: the change and the part's own name, as in the table
  const describe = useCallback(
    (side: Side, index: number): string => {
      if (!result) return "";
      const i = changeAt(side, index);
      const o = result.scene[side][index];
      const undrawn = notDrawn(o?.undrawn);
      if (i !== null)
        return `${LABEL[result.report.changes[i].category]}: ${partName(rows[i])}${undrawn}`;
      const path = (only && o?.unnamed && result.file) || o?.name || o?.path || "";
      return `${side === "base" ? "old" : "new"}: ${path.split(" / ").pop()} (unchanged)${undrawn}`;
    },
    [result, rows, changeAt, only],
  );

  const caption = useMemo(() => {
    if (!result) return "";
    if (row !== null) {
      const c = result.report.changes[row];
      const n = c.occ.base.length + c.occ.head.length;
      const undrawn = Math.max(0, ...(["base", "head"] as const).flatMap((side) => c.occ[side].map((i) => result.scene[side][i]?.undrawn ?? 0)));
      return `${LABEL[c.category]}: ${partName(rows[row])}${n ? notDrawn(undrawn) : " (not shown in 3D)"}`;
    }
    if (pick !== null) {
      const p = parts[pick];
      if (p.head !== undefined) return describe("head", p.head);
      if (p.base !== undefined) return describe("base", p.base);
    }
    return "";
  }, [result, row, pick, parts, rows, describe]);

  // hover lives in the caption only, so moving the mouse does not re-render the page
  const hoverSink = useRef<((h: { side: Side; index: number } | null) => void) | null>(null);
  const onHover = useCallback((side: Side, index: number | null) => {
    hoverSink.current?.(index === null ? null : { side, index });
  }, []);

  const copyLink = async () => {
    if (!result) return;
    const params = preview ? previewParams(preview) : new URLSearchParams();
    params.set("view", mode);
    params.set("tab", tab);
    if (sampleName) {
      params.set("sample", sampleName);
      params.set("rev", revision(sampleByName(sampleName)));
    } else if (result.key.startsWith("datum:local:")) {
      params.set("pair", result.key.split(":").slice(2, 4).join("-"));
      params.set("units", result.key.split(":")[4]);
    } else if (!preview) return;
    if (mode === "wipe") params.set("pos", String(wipe));
    if (githubLink(issue) && !sampleName && !preview) params.set("source", issue);
    for (const id of mode === "split" ? ["base", "head"] : [mode]) {
      const a = cameras.current[id];
      if (a) params.set(id + "Cam", a.map((n) => +n.toFixed(5)).join(","));
    }
    if (hidden.size > parts.length / 2)
      params.set(
        "only",
        parts
          .filter((p) => !hidden.has(p.id))
          .map((p) => p.id)
          .join(","),
      );
    else if (hidden.size) params.set("hide", [...hidden].join(","));
    if (held) params.set("held", [...held].join(","));
    if (row !== null) params.set("change", String(row));
    if (pick !== null) params.set("part", String(pick));
    if (!linked) params.set("unlinked", "1");
    if (!dim) params.set("solid", "1");
    // Only public previews include repository paths. Local file contents and decisions stay private.
    const sourceFragment = sampleName && githubLink(issue) ? "#" + new URLSearchParams({ source: issue }) : "";
    const url = `${location.origin}${BASE_PATH}/compare/?${sampleName ? "" : preview ? "preview=1#" : "files=1#"}${params}${sourceFragment}`;
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      // no clipboard permission (unfocused tab, old browser): the older route
      const t = document.createElement("textarea");
      t.value = url;
      t.style.position = "fixed";
      t.style.opacity = "0";
      document.body.append(t);
      t.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      t.remove();
    }
    setCopied(ok ? "ok" : "fail");
    setTimeout(() => setCopied(""), 1800);
  };

  const exportSummary = (format: "md" | "json") => {
    if (!result) return;
    const { report, title } = result;
    const notes = [...result.notes, ...(result.timing ? [result.timing] : [])];
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    let content = "";
    let filename = "";
    let mime = "";

    if (format === "json") {
      content = JSON.stringify({ title, notes, report, review: decisions, source: githubLink(issue) }, null, 2);
      filename = SITE_NAME.toLowerCase() + "-review.json";
      mime = "application/json";
    } else {
      content = markdown({ report, scene: result.scene, title, notes }, rows, decisions, githubLink(issue), stamp);
      filename = SITE_NAME.toLowerCase() + "-review.md";
      mime = "text/markdown";
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const unavailable = noView
    ? "3D view is not available in this browser. The list of changes works without it."
    : stopped
      ? "The 3D view has stopped. The list of changes works without it."
      : "";
  const sample = result?.sample ?? (sampleName ? sampleByName(sampleName) : undefined);
  const active = row === null ? undefined : rows[row]?.cat;
  const ref =
    sample && sample.source !== "demo"
      ? "https://github.com/" + sample.repo + "/compare/" + sample.base.commit + "..." + sample.head.commit
      : "";
  const source = githubLink(issue) || ref;
  const tabs: { id: Tab; label: string }[] = [
    { id: "changes", label: "Changes" },
    ...(only ? [] : [{ id: "parts" as const, label: "Parts" }]),
    ...(!only && result?.report.bom.length ? [{ id: "bom" as const, label: "BOM" }] : []),
    { id: "about", label: "Report" },
  ];
  const changeMode = (next: ViewMode) => {
    if (next === "wipe" && result && row !== null) setShown(changeSide(result.report.changes[row], result.scene) ?? shown);
    const saved = cameras.current[mode === "split" ? "base" : mode];
    cameras.current = saved ? (next === "split" ? { base: saved, head: saved } : { [next]: saved }) : {};
    if (mode === "split" || next === "split") cameras.current = {};
    setMode(next);
  };
  const tabKeys = (e: React.KeyboardEvent, k: number) => {
    const next =
      e.key === "ArrowRight" ? (k + 1) % tabs.length : e.key === "ArrowLeft" ? (k + tabs.length - 1) % tabs.length : -1;
    if (next < 0) return;
    e.preventDefault();
    setTab(tabs[next].id);
    document.getElementById(`tab-${tabs[next].id}`)?.focus();
  };

  return (
    <div className={"studio" + (preview ? " pr-preview" : "") + (large ? " expanded" : "")}>
      <a href="#result" className="sr-only focus:not-sr-only">
        Skip to review
      </a>
      <header className="mast">
        <Brand />
        {preview ? (
          <a className="preview-pr" href={`https://github.com/${preview.repo}/pull/${preview.pr}`} title={preview.repo}>
            <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
              <circle cx="4" cy="4" r="2"/><circle cx="4" cy="14" r="2"/><circle cx="14" cy="14" r="2"/>
              <path d="M4 6v6m10 0V7q0-3-3-3H9m3-3L9 4l3 3"/>
            </svg>
            <span>{preview.repo}</span> PR #{preview.pr} ↗
          </a>
        ) : (
          <button onClick={() => openSetup(setup)}>GitHub setup</button>
        )}
        <ReviewColors {...palette} />
        <button className="btn btn-primary" onClick={() => setDialog(true)}>
          Compare files <span aria-hidden>→</span>
        </button>
      </header>
      <main className="workspace">
        <section className="stage" aria-label="3D view">
          <div className="stage-head">
            <nav className={preview ? "models preview-files" : "models"} aria-label={preview ? "Changed files" : "Samples"}>
              {preview ? preview.files.map(({ next }, i) => {
                const name = next.split("/").at(-1);
                const duplicate = preview.files.some((p, j) => i !== j && p.next.split("/").at(-1) === name);
                return (
                  <button key={i} title={next} aria-pressed={preview.index === i} onClick={() => switchPreview(i)}>
                    <span>{duplicate ? next : name}</span>
                  </button>
                );
              }) : SAMPLES.map((s) => (
                <button
                  key={s.name}
                  aria-pressed={sampleName === s.name}
                  onClick={() => sampleName !== s.name && openSample(s.name)}
                >
                  {s.label}
                </button>
              ))}
            </nav>
            <div className="mode-select">
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                width="17"
                height="17"
                stroke="currentColor"
                fill="none"
                strokeWidth="1.5"
              >
                {mode === "overlay" ? <path d="M2 3h11v10H2zM7 13v4h11V7h-5" /> : <path d="M3 4h14v12H3zM10 2v16" />}
              </svg>{" "}
              <select
                aria-label="Comparison mode"
                value={mode}
                onChange={(e) => changeMode(e.target.value as ViewMode)}
              >
                <option value="wipe">Swipe</option>
                <option value="overlay">Overlay</option>
                <option value="split">Side by side</option>
              </select>
            </div>
          </div>
          <div className="viewport" ref={viewport}>
            {index && !emptyPrint && (
              <ViewerGuard retry={mode + result?.key} onFail={setNoView}>
                <Viewer3D
                  key={index.model.flat ? "drawing" : "model"}
                  colors={palette.colors}
                  scene={index.model}
                  stacks={index.stacks}
                  mode={mode}
                  linked={linked}
                  dim={dim}
                  cutaway={sampleName === "voron-tap-r6-r8" && row !== null && rows[row].part.includes("belt cover")}
                  active={active}
                  peak={row === null ? 0 : rows[row]?.peak ?? 0}
                  place={place}
                  onPlaces={setPlaces}
                  framing={
                    preview && mode === "split"
                      ? 0.94
                      : sampleName === "jubilee-groovemount"
                      ? 0.617
                      : sampleName === "stealthburner-cw2"
                        ? 0.74
                        : sampleName === "voron-tap-r6-r8"
                          ? 0.72
                          : 1
                  }
                  angle={angles[sampleName ?? ""] ?? [1, -1.4, 0.9]}
                  wipe={wipe}
                  onWipe={setWipe}
                  cameras={cameras.current}
                  selectionMargin={preview ? 1.15 : 1.45}
                  selected={selected}
                  hidden={hiddenMask}
                  frameKey={frameKey}
                  fitKey={fitKey}
                  openOnPart={opening && !sample && mode === "wipe" && !fitKey}
                  whole={opening && !!sample}
                  onOpen={(near) => {
                    closer.current = near;
                  }}
                  onPick={onPick}
                  onHover={onHover}
                />
              </ViewerGuard>
            )}
            {(message || unavailable) && (
              <div className="absolute inset-0 grid place-content-center gap-2 p-4 text-center text-muted" role="status">
                <p>{message || unavailable}</p>
                {previewError && (preview
                  ? <>
                      <button className="underline" onClick={() => setPreview({ ...preview })}>Retry preview</button>
                      <button className="underline" onClick={() => setDialog(true)}>Choose files</button>
                    </>
                  : <button className="underline" onClick={() => setDialog(true)}>Compare files</button>
                )}
              </div>
            )}
            {emptyPrint && !message && (
              <p className="absolute inset-0 grid place-items-center p-4 text-center text-muted" role="status">
                Both revisions have no items enabled for printing.
              </p>
            )}
            {!unavailable && parts.length > 0 && hidden.size === parts.length && (
              <p className="absolute inset-0 grid place-items-center pointer-events-none">All parts hidden</p>
            )}
            {(pick !== null || row !== null) && (
              <button className="clear-selection" onClick={clearSelection} title="Clear selection (Esc)" aria-label="Clear selection">
                <span aria-hidden>×</span> Clear
              </button>
            )}
            <Caption
              text={off ? "Hidden · " + caption : caption}
              color={off ? undefined : active && palette.colors[active]}
              describe={describe}
              sink={hoverSink}
              resetKey={result}
            />
          </div>
          <div className="tools" data-selection={targets.length > 0 && !only}>
            <div className="revisions">
              {mode === "wipe" && (
                <>
                  <button onClick={() => setWipe(0)} aria-pressed={wipe === 0}>
                    Before
                  </button>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={wipe}
                    onChange={(e) => setWipe(+e.target.value)}
                    aria-label="Before and after"
                    aria-valuetext={wipe + "% after"}
                  />
                  <button onClick={() => setWipe(100)} aria-pressed={wipe === 100}>
                    After
                  </button>
                </>
              )}
              {mode === "overlay" && <span className="view-hint">Old revision shown faintly</span>}
              {mode === "split" && (
                <button onClick={() => setLinked(!linked)} aria-pressed={linked}>
                  {linked ? "Linked" : "Unlinked"}
                </button>
              )}
            </div>
            <div className="actions">
              {!targets.length && !hidden.size && result && (
                <span className="inspect-hint">Select a part to inspect it</span>
              )}
              <button title="Fit visible parts" onClick={fit}>
                <svg aria-hidden="true" viewBox="0 0 16 16">
                  <path d="M6 2H2v4m8-4h4v4M2 10v4h4m4 0h4v-4" />
                </svg>
                Fit
              </button>
              {targets.length > 0 && !only && !off && <button
                title="Fade the other parts"
                aria-pressed={dim && !!targets.length && !off}
                onClick={() => setDim(!dim)}
              >
                <svg aria-hidden="true" viewBox="0 0 16 16">
                  <circle cx="6" cy="8" r="4.5" />
                  <circle cx="10" cy="8" r="4.5" />
                </svg>
                X-ray
              </button>}
              {targets.length > 0 && !only && <button onClick={() => changeVisibility(off ? "show" : "hide", targets)}>
                <svg aria-hidden="true" viewBox="0 0 16 16">
                  <path d="M1 8q7-10 14 0Q8 18 1 8Z" />
                  <circle cx="8" cy="8" r="2" />
                  {!off && <path d="M2 2l12 12" />}
                </svg>
                {off ? "Show" : "Hide"}
              </button>}
              {hidden.size > 0 && views.length > 1 && (
                <button
                  onClick={() => {
                    setViews(views.slice(0, -1));
                    fit();
                  }}
                >
                  Undo
                </button>
              )}
              {hidden.size > 0 ? (
                <button onClick={() => changeVisibility("show", [...hidden])}>Show all</button>
              ) : (
                targets.length > 0 && !only && <button onClick={() => changeVisibility("isolate", targets)}>
                  <svg aria-hidden="true" viewBox="0 0 16 16">
                    <path d="M8 1 14 4.5v7L8 15l-6-3.5v-7L8 1Zm0 14V8l6-3.5M2 4.5 8 8" />
                  </svg>
                  Isolate
                </button>
              )}
            </div>
          </div>
        </section>
        <section id="result" tabIndex={-1} aria-label="Result">
          <div className="report-title">
            <div>
              <h2 title={result?.title}>{sample?.title ?? result?.title ?? (preview ? preview.files[preview.index].next.split("/").at(-1) : "Local files")}</h2>
              <p>
                {preview
                  ? <>
                      <a href={revisionUrl(preview, "base")} target="_blank" rel="noopener noreferrer"
                        title={preview.files[preview.index].old} aria-label="Open original file on GitHub">{short(preview.base)}</a>
                      {" → "}
                      <a href={revisionUrl(preview, "head")} target="_blank" rel="noopener noreferrer"
                        title={preview.files[preview.index].next} aria-label="Open revised file on GitHub">{short(preview.head)}</a>
                    </>
                  : sample
                  ? (sample.hook ?? short(sample.base.commit) + " → " + short(sample.head.commit))
                  : (rows.length > 0 && result?.report.remarks?.length && result.report.remarks.map(({ kind, text }, i) => (
                    <Fragment key={i}>
                      {i > 0 && " "}
                      {text}
                      {kind === "check_files" && result.refit && <>{" "}
                        <button className="link" onClick={result.refit.run}>
                          Compare with the {result.refit.side === "base" ? "old" : "new"} file in {unitNames[result.refit.unit]}
                        </button></>}
                    </Fragment>))) // or the list says it
                  || (result?.notes.some((n) => n.startsWith("Schematic"))
                    ? "Schematic · external meshes excluded"
                    : result?.notes.some((n) => n.startsWith("Combined"))
                      ? "Combined surfaces · no part counts"
                      : "Approximate · on this device")}
              </p>
            </div>
            {result && (sample || preview || revisionKey) && (
              <button
                title={
                  sample || preview
                    ? "Share this view"
                    : "The link does not hold the two files, so send them too. It shares only view settings, file hashes and the linked issue."
                }
                className="copy-view"
                aria-label={copied === "ok" ? "Copied" : copied === "fail" ? "Copy failed" : "Copy link"}
                onClick={copyLink}
                aria-live="polite"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden
                >
                  <path d="m9 15 6-6M10 7l3-3a5 5 0 0 1 7 7l-3 3M14 17l-3 3a5 5 0 0 1-7-7l3-3" />
                </svg>
                <span>
                  {copied === "ok"
                    ? sample || preview
                      ? "Copied"
                      : "Copied · send files too"
                    : copied === "fail"
                      ? "Copy failed"
                      : "Copy link"}
                </span>
              </button>
            )}
            <button
              className="drawer"
              aria-expanded={large}
              aria-label={large ? "Show model ↓" : "Expand review ↑"}
              onClick={() => setLarge(!large)}
            >
              <svg
                aria-hidden
                width="18"
                height="18"
                viewBox="0 0 20 20"
                stroke="currentColor"
                fill="none"
                strokeWidth="1.6"
              >
                <path d={large ? "M3 8h5V3m9 9h-5v5M3 3l5 5m9 9-5-5" : "M8 3H3v5m9 9h5v-5M3 3l5 5m9 9-5-5"} />
              </svg>
            </button>
          </div>
          {notice && <p role="status">{notice}</p>}
          {previous.length > 0 && (
            <button className="link text-xs" onClick={() => setTab("about")}>
              {previous.length} flagged on the prior revision
            </button>
          )}
          <div className="review-tabs" role="tablist" aria-label="Result">
            {tabs.map((t, k) => (
              <button
                key={t.id}
                id={"tab-" + t.id}
                role="tab"
                aria-selected={tab === t.id}
                aria-controls={"panel-" + t.id}
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => setTab(t.id)}
                onKeyDown={(e) => tabKeys(e, k)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div key={tab} id={"panel-" + tab} role="tabpanel" aria-labelledby={"tab-" + tab} className="tab-panel">
            {!result ? null : tab === "changes" ? (
              <ChangeList
                colors={palette.colors}
                key={result.key}
                rows={rows}
                scene={result.scene}
                report={result.report}
                said={!preview && !sample}
                selected={row}
                focus={sample?.focus}
                notes={sample?.notes}
                onSelect={selectRow}
                places={places.length}
                place={place}
                onPlace={goTo}
                related={related}
                onRelated={(i, part) => {
                  setOpening(false);
                  setRow(i);
                  setPick(part);
                  setShown(partSide(parts[part]));
                  follow([part]);
                  setQuery("");
                  setScrollKey((k) => k + 1);
                  hoverSink.current?.(null);
                }}
                scrollKey={scrollKey}
                decisions={decisions}
                decide={decide}
                onClear={clearSelection}
                query={query}
                setQuery={setQuery}
                expanded={expanded}
                setExpanded={setExpanded}
              />
            ) : tab === "parts" ? (
              <PartsPanel
                parts={parts}
                hidden={hidden}
                selected={targets}
                onVisibility={changeVisibility}
                filter={partFilter}
                setFilter={setPartFilter}
                query={partQuery}
                setQuery={setPartQuery}
                onSelect={(id) => {
                  setLarge(false);
                  if (targets.includes(id)) return clearSelection();
                  setOpening(false);
                  setRow(null);
                  setPick(id);
                  setShown(partSide(parts[id]));
                  follow([id]);
                  setDim(false);
                  setFrameKey((k) => k + 1);
                }}
              />
            ) : tab === "bom" ? (
              <BomPanel report={result.report} />
            ) : (
              <div className="report-body">
                <div className="exports">
                  <button onClick={() => exportSummary("md")}>Save Markdown ↓</button>
                  <button onClick={() => exportSummary("json")}>Save JSON ↓</button>
                </div>
                {!sample && !preview && (
                  <p className="mb-4 text-sm text-muted">
                    A view link includes file fingerprints and viewing settings. Teammates need both original files.
                    Share decisions with an export.
                  </p>
                )}
                {!preview && <label className="source">
                  Link a GitHub issue or pull request
                  <input
                    type="url"
                    placeholder="https://github.com/…"
                    value={issue}
                    onChange={(e) => setIssue(e.target.value.trim())}
                  />
                  {issue && !githubLink(issue) && <span>Use a github.com issue or pull request URL.</span>}
                </label>}
                {previous.length > 0 && (
                  <p className="px-4 wrap-anywhere">
                    Flagged on the previous revision · {previous.join(", ")}. Verify each change before accepting.
                  </p>
                )}
                <AboutPanel report={result.report} sample={result.sample} formats={result.formats} several={parts.length > 1} notes={result.notes} />
              </div>
            )}
          </div>
          {preview?.run ? (
            <a className="source-link" href={`https://github.com/${preview.repo}/actions/runs/${preview.run}`} target="_blank" rel="noopener noreferrer">
              Full GitHub report ↗
            </a>
          ) : preview ? !previewError && (
            <button className="source-link" onClick={() => openSetup(setup)}>Get this on every pull request</button>
          ) : source && (
            <a className="source-link" target="_blank" rel="noopener noreferrer" href={source}>
              {githubLink(issue)
                ? issue.includes("/pull/")
                  ? "Open pull request"
                  : "Open issue"
                : "View source revisions"}{" "}
              ↗
            </a>
          )}
        </section>
      </main>

      <SetupDialog setup={setup} />
      <FilesDialog
        open={dialog}
        onClose={() => {
          pending.current?.abort();
          pending.current = null;
          setBusy(false);
          incoming.current = null;
          setDialog(false);
          setStatus("");
          if (!result && !preview) openSample(DEFAULT_SAMPLE);
        }}
        files={files}
        add={add}
        settings={settings}
        setSettings={(s) => {
          setSettings(s);
          setStatus("");
        }}
        onCompare={() => {
          toResult.current = false;
          void runCompare();
        }}
        onPull={openPull}
        onEdit={() => setStatus("")}
        busy={busy}
        status={status}
      />
    </div>
  );
}

const notDrawn = (faces = 0) => (faces ? ` · ${faces} face${faces === 1 ? "" : "s"} not drawn` : "");

// The line under the 3D view: the selected part, and the part under the mouse as a fainter hint.
function Caption({
  text,
  describe,
  color,
  sink,
  resetKey,
}: {
  text: string;
  color?: string;
  describe: (side: Side, index: number) => string;
  sink: React.RefObject<((h: { side: Side; index: number } | null) => void) | null>;
  resetKey: unknown;
}) {
  const [hover, setHover] = useState<{ side: Side; index: number } | null>(null);
  useEffect(() => {
    sink.current = (h) => setHover((cur) => (cur?.side === h?.side && cur?.index === h?.index ? cur : h));
    return () => {
      sink.current = null;
    };
  }, [sink]);
  useEffect(() => setHover(null), [resetKey]);
  const hint = hover ? describe(hover.side, hover.index) : "";
  const showHint = hint && hint !== text;
  if (!text && !showHint) return null;
  return (
    <p className="model-caption">
      {!showHint && color && <i style={{ backgroundColor: color }} />}
      <span className="text-fg" aria-live="polite">
        {showHint ? hint : text}
      </span>
    </p>
  );
}
