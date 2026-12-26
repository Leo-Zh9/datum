"""Render the pull request comment, or the same table for the job summary, without running CAD again."""

import json
import math
import os
import re
import sys
from collections import Counter
from decimal import Decimal
from pathlib import Path
from urllib.parse import quote, urlencode

MARK = "<!-- datum-revision-report -->"
# What readers see, the same as in site/src/lib/site.ts. site/scripts/name.test.mjs finds the rest.
NAME = "Compair"
SITE = "https://compair-cad.vercel.app/"
BRAND = f'<img src="{SITE}icon.svg" width="22" height="22" alt=""> **{NAME}**'
GUIDE = "https://github.com/Leo-Zh9/compair/blob/main/docs/github-review.md"
UNCERTAIN = {"geometry_inconclusive", "unresolved_identity"}
LABEL = {
    "geometry_modified": "shape changed",
    "position_modified": "placement changed",
    "quantity_changed": "quantity",
    "geometry_inconclusive": "inconclusive geometry",
    "unresolved_identity": "uncertain match",
}


def plain_code(value):
    """A name as literal text outside a table."""
    clean = re.sub(r"[\x00-\x1f\x7f-\x9f\u2028\u2029`]", " ", str(value)).strip()
    clean = clean.encode("utf-8", "replace").decode()
    clean = clean[:117] + "…" if len(clean) > 120 else clean or "—"
    return "`" + clean + "`"


def code(value):
    # GitHub splits tables on pipes even inside inline code.
    return plain_code(value).replace("|", r"\|")


NUMBER = re.compile(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d{1,3})?")
BOX = re.compile(r"((?:visual|collision)(?: \d+)?) geometry box size \(m\)")
UNITS = re.compile(r"(.+) \((kg|rad|m|mm|m/s|rad/s|N|N·m|kg·m²|°)\)")


def measurements(before, after, *, scale=1, separator="", minimum=2, computed=False):
    """Match decimal places across the whole row without rounding a change away. That is for values from a file.
    Computed ones always differ in the last digits, so they get three decimals, and None when these agree."""
    sides = [before or [], after or []]
    if not all(NUMBER.fullmatch(str(x)) for side in sides for x in side):
        return None
    values = [[Decimal(str(x)) * scale for x in side] for side in sides]
    if computed:
        values = [[Decimal(mm(x)) for x in side] for side in values]
        if values[0] == values[1]:
            return None
    digits = max([minimum] + [min(3, -x.normalize().as_tuple().exponent) for side in values for x in side])
    pairs = list(zip(*values))
    turn = Decimal(360 if separator == " – " else "Infinity")  # an arc that starts at 360° starts at 0°
    while digits < 16 and any((a - b) % turn and not (round(a, digits) - round(b, digits)) % turn for a, b in pairs):
        digits += 1
    scientific = not computed and any(x and (abs(x) < Decimal("1e-12") or abs(x) >= Decimal("1e12"))
                     for side in values for x in side) or digits == 16

    def cell(side):
        parts = []
        for i, x in enumerate(side):
            n = f"{x:.16e}" if scientific else f"{round(x, digits) + 0:.{digits}f}"  # no minus before a zero
            changed = len(side) > 1 and i < len(pairs) and pairs[i][0] != pairs[i][1]
            parts.append(f"**{n}**" if changed else n)
        return separator.join(parts) or "—"

    return tuple(cell(side) for side in values)


def mm(value):
    text = f"{value:.3f}".rstrip("0").rstrip(".")
    return "0" if text == "-0" else text


def hole_changes(title, holes):
    """The row for holes the exact check named. Several kinds of change share one row."""
    groups = Counter((h["change"], mm(h["diameter_mm"]), mm(h.get("before_mm", 0)), mm(h.get("distance_mm", 0)))
                     for h in holes)
    lines = []
    for (kind, size, before, distance), n in groups.items():
        some, noun = (f"{n} ", "holes") if n > 1 else ("", "hole")
        if kind == "resized" and len(groups) == 1:
            return f"{title} " + (f"diameter of {n} holes (mm)" if n > 1 else "hole diameter (mm)"), before, size
        lines.append({"added": f"{some}new {size} mm {noun}",
                      "removed": f"removed {some}{size} mm {noun}",
                      "moved": f"{size} mm {noun} moved {distance} mm",
                      "resized": f"{some}{noun} resized from {before} to {size} mm"}[kind])
    return f"{title} " + "<br>".join(lines), "—", "—"


def moves(distance, angle):
    """Words for a movement. Kernel noise next to a real turn is not a distance."""
    small = bool(angle) and (distance or 0) < 0.0005
    return ([f"moved {distance:.4g} mm"] if distance and not small else []) + ([f"rotated {angle:.4g}°"] if angle else [])


def model_shift(file):
    """What to say about a move that the model's parts share, and whether all of them do."""
    shift = file.get("report", {}).get("registration")
    words = shift and " · ".join(moves(math.hypot(*shift["translation_mm"]), shift.get("rotation_deg")))
    if not words:
        return None, False
    together, total = shift.get("agreeing_occurrences", 0), shift.get("of_occurrences", 0)
    if together == total:
        return f"Whole {'drawing' if shift.get('drawing') else 'model'} {words}", True
    return f"{together} of {total} {'entities' if shift.get('drawing') else 'parts'} {words} together", False


def spins(file):
    """Parts that turned about their axis of mass symmetry. Whether that changes the part was not checked."""
    return file.get("report", {}).get("symmetric_spins") or 0


# States without a result. A file that is not finished is one that a stopped run did not come to.
MISSING = ("comparison_failed", "not_finished", "unsupported")
REMARKS = {"below_threshold": "differences below the threshold", "left_out": "differences in what was left out",
           "not_compared": "differences in what was not compared", "open_mesh": "meshes that are no longer closed", "large_surface": "surfaces too large to check closely",
           "fewer_decimals": "differences in the last decimals"}


def remarks(file, differs=True):
    """Sentences for what is not in the list of changes. A file with one that differs is not unchanged."""
    return [r["text"] for r in file.get("report", {}).get("remarks") or [] if r["differs"] is differs]


def coverage(file):
    return file.get("report", {}).get("coverage") or {}


def coverage_note(file):
    scope = coverage(file)
    method = scope.get("method")
    if method == "mesh":
        text = ("Parsed triangles match, not necessarily the original files." if scope.get("parsed_triangles_match")
                else "Mesh comparison does not prove complete surface equivalence.")
    elif method == "drawing":
        text = "Only supported drawing entities and properties were compared."
    elif method == "robot":
        text = "Only supported robot properties were compared, not external mesh contents."
    else:
        return ""
    state = scope.get("state")
    return text + (" Some input data was not fully compared." if state == "partial" else
                   " Some results are inconclusive." if state == "inconclusive" else "")


def differences(files):
    """How many files have a remark of each kind that differs, by the words for it."""
    kinds = Counter(words for f in files for words in {REMARKS.get(r["kind"], "other differences")
                                                       for r in f.get("report", {}).get("remarks") or [] if r["differs"]})
    return {words: kinds[words] for words in (*REMARKS.values(), "other differences") if kinds[words]}


# The print files by what to do with them. The words stand for themselves when the list is copied elsewhere.
PRINTS = {
    "again": "Print again",
    "unknown": "May have changed, check before printing",
    "unfinished": "Not compared, the run was stopped",
    "new": "New",
    "removed": "Removed",
    "same": "Same shape",
}


def is_print(path):
    return re.search(r"\.(stl|3mf|obj)$", path, re.I) is not None


def print_group(file):
    """What a changed STL, 3MF or OBJ file means for its prints, or None for another file."""
    old, new = file.get("basePath"), file.get("headPath")
    if not is_print(new or old):
        return None
    if file["state"] in ("added", "deleted"):
        return "new" if file["state"] == "added" else "removed"
    if file["state"] == "not_finished":
        return "unfinished"
    if "changes" not in file.get("report", {}):
        return "unknown"
    items = changes(file)
    found = {c["category"] for c in items}
    names = {"hierarchy_changed", "metadata_changed"}
    # A smaller print list is a change, but an item taken off the print bed cannot need another print.
    if ((new or "").lower().endswith(".3mf")
        and any(r["kind"] == "printable_items" and r["differs"] for r in file["report"].get("remarks") or [])
        and found <= names | {"removed", "quantity_changed"}
        and all(c["category"] != "quantity_changed"
                or type(c.get("before")) is int and type(c.get("after")) is int and c["after"] <= c["before"]
                for c in items)):
        return "unknown"
    if found - UNCERTAIN - names - {"position_modified"}:
        return "again"
    # The list of changes comes from samples and has a threshold, so a file without one is no proof. This is.
    same = file["report"].get("same_triangles") is True and found <= names
    return "same" if same and not any(r["differs"] for r in file["report"].get("remarks") or []) else "unknown"


def print_list(files, detail):
    """Say which prints to make again, as Markdown without links or tables."""
    groups = {}
    for file in files:
        if group := print_group(file):
            groups.setdefault(group, []).append(file.get("headPath") or file["basePath"])
    heads = {group: f"{PRINTS[group]} ({len(groups[group])})" for group in PRINTS if group in groups}
    if detail == "brief":
        return ["", " · ".join(heads.values())] if heads else []
    last = Counter(path.rsplit("/", 1)[-1] for paths in groups.values() for path in paths)
    lines = []
    for group, head in heads.items():
        # What has to be printed or checked is listed for as long as the comment has room. The rest is a number when it is long.
        needed = group in ("again", "unknown", "unfinished", "new")
        names, size = [], 0
        for path in groups[group]:
            name = path.rsplit("/", 1)[-1]
            name = name if last[name] == 1 else path
            name = plain_code(name if len(name) <= 120 else "…" + name[-119:])  # the end tells two files apart
            size += len(name.encode()) + 2
            if size > (2500 if needed else 200):
                break
            names.append(name)
        left = len(groups[group]) - len(names)
        if left:
            names = [*names, f"and {left} more"] if needed else []
        lines.append(f"- **{head}**" + (": " + ", ".join(names) if names else ""))
    return ["", *lines] if lines else []


def unchecked_prints(files):
    """Say which print checks are missing, so that nobody takes the missing list for nothing to print."""
    found = [f for f in files if f.get("printCheck")]
    if not found:
        return []
    names = [f"{plain_code(f['headPath'])} ({f['printCheck']})" for f in found[:5]]
    more = f" and {len(found) - 5} more" if len(found) > 5 else ""
    return ["", f"**Not known which prints changed.** The print check was not finished for {', '.join(names)}{more}."]


def describe(change):
    """Return change, before and after. A distance between surfaces has no baseline."""
    category = change["category"]
    title = code(change.get("name") or "Part")
    field = change.get("field") or ""
    before, after = change.get("before"), change.get("after")
    evidence = change.get("evidence")
    evidence = evidence if isinstance(evidence, dict) else {}
    if category in UNCERTAIN:
        why = ", the shape check ran out of time" if evidence.get("timed_out") else ""
        if evidence.get("remeshed"):
            why = ", an export with other settings can explain the difference"
        if evidence.get("rounding_mm"):
            why = f", same shape to within the rounding of the files ({evidence['rounding_mm']:.2g} mm)"
        return f"{title} · **{LABEL[category]}**{why}", "—", "—"
    if change.get("quantity"):
        return f"{title} · {category} · quantity", *map(str, change["quantity"])
    if field or category in ("quantity_changed", "hierarchy_changed"):
        if not field:
            field = "parent" if category == "hierarchy_changed" else "quantity"
        match = UNITS.fullmatch(field)
        label, unit = (match[1], match[2]) if match else (field, "")
        box = BOX.fullmatch(field)
        position = label.endswith("origin xyz")
        if box or position:
            sides = [str(v).split() if v is not None else None for v in (before, after)]
            if all(side is None or len(side) == 3 for side in sides):
                pair = measurements(*sides, scale=1000, separator=" x " if box else ", ", minimum=0)
                if pair:
                    name = box[1] + " size" if box else code(label.replace("xyz", "XYZ"))
                    return f"{title} {name} (mm)", *pair
        label = {"limit upper": "upper limit", "limit lower": "lower limit",
                 "mass": "mass", "quantity": "quantity"}.get(label) or code(label)
        if unit or category == "quantity_changed":
            between = " – " if unit == "°" else ", "  # a point has two numbers, and so has an arc
            sides = [str(v).split(between) if v is not None else None for v in (before, after)]
            pair = measurements(*sides, separator=between, minimum=2 if unit and all(len(side or []) < 2 for side in sides) else 0)
            if unit:
                label += f" ({unit})"
            if pair:
                return f"{title} {label}", *pair
        return f"{title} {label}", code(before) if before is not None else "—", code(after) if after is not None else "—"
    if category == "geometry_modified":
        if evidence.get("holes"):
            return hole_changes(title, evidence["holes"])
        if evidence.get("mirrored"):
            return f"{title} replaced by its mirror image, or a feature moved to the mirrored place", "—", "—"
        label = title + " shape changed"
        if evidence.get("position_unclear"):
            label += "<br>The old and the new shape lie apart and fit nowhere on each other, so there is no distance for this change"
        if evidence.get("max_sample_mm") is not None:
            prefix = "" if change.get("name") == "Mesh" else title + " · "
            label = f"{prefix}Peak sampled difference · {evidence['max_sample_mm']:.4g} mm"
        if isinstance(before, dict) and isinstance(after, dict):
            a, b = before.get("dims_mm"), after.get("dims_mm")
            if isinstance(a, list) and isinstance(b, list) and len(a) == len(b) == 3 and a != b:
                size = measurements(a, b, separator=" x ", minimum=0, computed=True)
                if size:
                    return f"{title} size (mm)", *size
            for key, metric in (("area_mm2", "Surface area (mm²)"), ("volume_mm3", "Volume (mm³)"), ("faces", "Faces")):
                if key in before and key in after and before[key] != after[key]:
                    pair = measurements([before[key]], [after[key]], minimum=0 if key == "faces" else 2, computed=True)
                    if pair:
                        name = metric + "<br>" + label if "max_sample_mm" in evidence else f"{title} {metric}"
                        return name, *pair
        return label, "—", "—"
    if category == "position_modified":
        # The world values leave out a shift of the whole model.
        distance = evidence.get("world_translation_mm", evidence.get("translation_mm", evidence.get("centroid_moved_mm")))
        angle = evidence.get("world_rotation_deg", evidence.get("rotation_deg"))
        movement = moves(distance, angle)
        if movement and evidence.get("stayed_in_place"):
            return f"{title} stayed behind when the model moved ({', '.join(movement).replace('moved ', '')})", "—", "—"
        if not angle and evidence.get("turned"):
            movement.append("rotated")
        if movement:
            again = evidence.get("same_shape_after_turn")
            if again and movement[0].startswith("moved"):  # a hole that seems to have moved went much further
                movement[0] += " at its centre"
            label = title + " " + " · ".join(movement)
            if again:
                label += ("<br>The shape is the same after this turn. It can also mean that a hole or other feature moved, "
                          "for example to the mirrored place")
            if evidence.get("shape_compared") is False:
                label += "<br>Its shape was not compared with the old one"
            # Positions in a shifted or turned frame are further apart than the part moved.
            if (all(isinstance(v, list) and len(v) == 3 for v in (before, after))
                    and abs(math.dist(before, after) - (distance or 0)) < 0.001):
                old, new = ([mm(v) for v in side] for side in (before, after))
                if old != new:
                    return label + "<br>XYZ (mm)", *(", ".join(x if old[i] == new[i] else f"**{x}**" for i, x in enumerate(side))
                                                     for side in (old, new))
            return label, "—", "—"
    return title + " · " + LABEL.get(category, category.replace("_", " ")), "—", "—"


def prints_checked(file):
    """Whether report.sh looked for the prints of this file. It does so for a STEP file that it compared."""
    return (file["state"] in ("analyzed", "review_required")
            and all(re.search(r"\.ste?p$", file.get(side) or "", re.I) for side in ("basePath", "headPath")))


def changes(file):
    """What a reader sees as one change each. The exact report marks the records that repeat another one."""
    return [c for c in file.get("report", {}).get("changes") or [] if not c.get("repeats")]


def revision_link(title, file, key, report, repo):
    """Link the file as it was at that commit. The page on GitHub has a download button, also in a private repository."""
    escaped = quote(os.fsencode(file[key + "Path"]))
    if not repo or len(escaped) > 1500:
        return title
    return f"[{title}]({repo}/blob/{report[key + 'Commit']}/{escaped})"


def source(file, report, repo, compact=False):
    """Link the matching revision even for deleted and renamed files."""
    def side(key):
        path = file[key + "Path"]
        return revision_link(code(path.rsplit("/", 1)[-1] if compact else path), file, key, report, repo)

    if file["fileStatus"].startswith("R"):
        return side("base") + " → " + side("head")
    return side("head" if file.get("headPath") else "base")


def other_revisions(file, report, repo, named=False):
    """Link the compared revisions of a file. The name can link the new one already, and a renamed file links both."""
    if not (repo and file.get("basePath") and file.get("headPath")) or file["fileStatus"].startswith("R"):
        return ""
    links = [revision_link(title, file, key, report, repo) for title, key in (("before", "base"), ("after", "head"))]
    return " · ".join(link for link in links[:1 if named else 2] if link.startswith("["))


def count(n, unit):
    return f"{n} {unit}" + ("" if n == 1 else "s")


def preview_links(report, files, repo, public, pr, run, unit, tolerance):
    # Only public GitHub.com revisions are eligible. Private paths never enter a viewer URL.
    if not public or not repo or not re.fullmatch(r"https://github.com/[\w.-]+/[\w.-]+", repo):
        return None, {}
    # The page opens only with the numbers of a pull request and a run.
    if not all(re.fullmatch(r"[1-9][0-9]*", n) for n in (pr, run)):
        return None, {}
    if not all(re.fullmatch(r"[0-9a-f]{40}", report[k]) for k in ("baseCommit", "headCommit")):
        return None, {}
    args = dict(repo=repo.removeprefix("https://github.com/"), pr=pr, run=run,
                base=report["baseCommit"], head=report["headCommit"], unit=unit, t=tolerance)
    prefix = SITE + "compare/?preview=1#" + urlencode(args)
    total = f"&total={len(files)}"
    pairs = []
    indices = {}
    for f in files:
        if f["state"] not in ("analyzed", "review_required") or not (f.get("basePath") and f.get("headPath")) or not f.get("previewable", True):
            continue
        paths = (f["basePath"], f["headPath"])
        if any(re.search(r"[\x00-\x1f\x7f\\\ud800-\udfff\ufffd]", path) for path in paths):
            continue
        pair = "&" + urlencode({"old": paths[0], "new": paths[1]})
        if len(prefix) + sum(map(len, pairs)) + len(pair) + len(total) + len("&index=2") <= 1800:
            indices[paths] = len(pairs)
            pairs.append(pair)
        if len(pairs) == 3:
            break
    if not pairs:
        return None, {}
    link = prefix + "".join(pairs)
    suffix = ""
    if len(files) > len(pairs):
        link += total  # so that the page also says that files are missing
        suffix = f" · {len(pairs)} of {count(len(files), 'file')}"
    # Preserve GitHub source links when the primary preview already opens the only pair.
    direct = {paths: f"{link}&index={i}" for paths, i in indices.items()} if len(pairs) > 1 else {}
    return f"**[🔗 Preview in browser]({link})**{suffix}", direct


COLUMNS = (("File", "---"), ("Change", "---"), ("Before", "---:"), ("After", "---:"))


ORDER = ["geometry_modified", "added", "removed", "position_modified", "quantity_changed", "hierarchy_changed"]


def priority(change):
    """What a reviewer most needs comes first. Names and colours come last."""
    category, field = change["category"], change.get("field") or ""
    if category in UNCERTAIN:
        return 0
    if BOX.fullmatch(field) and field.startswith("visual"):
        return 1
    if field.startswith(("limit ", "mass ")):
        return 2
    if category in ORDER:
        return 2 + ORDER.index(category)
    return 3 if BOX.fullmatch(field) else 10 + (category == "metadata_changed")


# Words for what is left out, in the order of the table. Each of the first five has a row when it occurs.
KINDS = {
    "inconclusive": "inconclusive",
    "geometry_modified": "reshaped",
    "added": "added",
    "removed": "removed",
    "position_modified": "moved",
    "property_changed": "with another property",
    "quantity_changed": "with another quantity",
    "hierarchy_changed": "under another parent",
    "metadata_changed": "renamed or recoloured",
}


def kind(change):
    return "inconclusive" if change["category"] in UNCERTAIN else change["category"]


def reshaped(file):
    """Whether a shape or a size in the file changed, or parts came or went."""
    return any(c["category"] in ORDER[:3] or BOX.fullmatch(c.get("field") or "") for c in changes(file))


QUIET = 6  # the rank of a file without anything to report


def rank(file):
    """The order of the files: what needs attention, then shapes, then the rest, and names and colours after that."""
    if file["state"] in ("comparison_failed", "not_finished", "review_required"):
        return 0
    if any(c["category"] in UNCERTAIN for c in changes(file)):
        return 1
    if reshaped(file):
        return 2
    if model_shift(file)[0] or spins(file) or any(c["category"] != "metadata_changed" for c in changes(file)):
        return 3
    if changes(file):
        return 4
    return 5 if file["state"] == "unsupported" or remarks(file) or print_group(file) == "unknown" else QUIET


def new_name(change):
    return change["category"] == "metadata_changed" and change.get("field") == "name"


def join_names(rows):
    """Several new names in one file are one row. A file that was exported without names would fill the table."""
    names = [change for _, (change,) in rows if new_name(change)]
    if len(names) < 2:
        return rows
    return [*(row for row in rows if not new_name(row[1][0])), ((f"{len(names)} parts renamed", "—", "—"), names)]


def select_rows(files, limit):
    """Return the rows of each file as cells and the changes they stand for. Without a limit each change has a row."""
    found = [[(describe(c), [c]) for c in sorted(changes(f), key=priority)] for f in files]
    if limit is None:
        return found
    found = [join_names(rows) for rows in found]
    if sum(map(len, found)) <= limit:
        return found
    # They do not fit. Changes with the same text share a row.
    for i, rows in enumerate(found):
        same = {}
        for cells, group in rows:
            same.setdefault(cells, []).append(group)
        found[i] = [((f"{cells[0]} (×{len(groups)})", *cells[1:]) if len(groups) > 1 else cells, [c for group in groups for c in group])
                    for cells, groups in same.items()]
    every = [(j, i, kind(group[0])) for i, rows in enumerate(found) for j, (_, group) in enumerate(rows)]
    names = [row for row in every if row[2] == "metadata_changed"]
    others = [row for row in every if row[2] != "metadata_changed"]
    important = [row for row in others if row[2] in list(KINDS)[:5]]

    # Whoever comes first gets a row: one for every file, each important kind once, the top three of each file,
    # the rest from the first file on, and names and colours at the end.
    kinds = {row[2]: row for row in sorted(important, reverse=True)}.values()
    claims = [*(row for row in every if row[0] == 0), *kinds, *sorted(row for row in others if row[0] < 3), *others, *names]
    chosen = set(list(dict.fromkeys(claims))[:limit])
    return [[row for j, row in enumerate(rows) if (j, i, kind(row[1][0])) in chosen] for i, rows in enumerate(found)]


def table_row(cells):
    return "| " + " | ".join(cells) + " |"


def other_rows(file):
    """The rows of a file that come before its list of changes."""
    items = changes(file)
    shift, whole = model_shift(file)
    if shift and any(c["category"] == "position_modified" for c in items):
        shift += "<br>Moves below are relative to that"
    if shift and file["report"]["registration"].get("drawing") and any(c.get("before") is not None for c in items):
        shift += "<br>Old places below are given after that move"
    texts = [shift] if shift else []
    turned = spins(file)
    if turned:
        texts.append(f"{count(turned, 'part')} only turned about {'its own axis' if turned == 1 else 'their own axes'}")
    texts.extend(remarks(file))
    if not items and not turned and not remarks(file) and (whole or not shift):
        state = {"added": "Added", "deleted": "Deleted"}.get(
            file["state"], "No other changes detected" if texts else "No changes detected within supported checks")
        if file["state"] in MISSING:
            reason = file.get("reason", "the comparison failed")
            state = f"**Not compared.** {reason}" if reason.endswith(".") else f"**Not compared**, {reason}"
        elif file["state"] == "analyzed" and print_group(file) == "unknown":
            state = "No other change found, but small ones can be missed" if texts else "No change found, but the file is not identical"
        texts.append(state)
    return [(text, "—", "—") for text in [*texts, *remarks(file, differs=False), *filter(None, [coverage_note(file)])]]


def table_files(ordered, limit):
    """The files that fit, the rows that are left for their changes, and whether the notes of a file share its first row.

    They share it when a file would have no row otherwise.
    """
    # From the fourth file on, one without anything to report only takes what the changes of the others leave.
    first = [f for i, f in enumerate(ordered) if i < 3 or rank(f) != QUIET]
    joined = sum(len(other_rows(f)) + bool(changes(f)) for f in first) > limit
    files = first[:limit]

    def notes(file):
        return not changes(file) if joined else len(other_rows(file))

    room = limit - sum(map(notes, files))
    spare = room - sum(map(len, select_rows(files, room)))
    for file in ordered[len(first):]:
        spare -= notes(file)
        if spare < 0:
            break
        files.append(file)
    return files, room, joined


def change_table(report, ordered, detail, repo, direct):
    # Reserve space for the preview and report links. Share the row budget across files.
    files, room, joined = (ordered, None, False) if detail == "full" else table_files(ordered, 12)
    names = [(f.get("headPath") or f["basePath"]).rsplit("/", 1)[-1] for f in files]
    frequencies = Counter(names)
    table = []
    budget = 52000
    listed = 0
    hidden = Counter(kind(c) for f in ordered for c in changes(f))
    for file, name, selected in zip(files, names, select_rows(files, room)):
        if budget < 0:
            break
        compact = frequencies[name] == 1 and not file["fileStatus"].startswith("R")
        link = direct.get((file.get("basePath"), file.get("headPath")))
        if link and not file["fileStatus"].startswith("R"):
            title = f'[{code(name if compact else file["headPath"])}]({link} "Open 3D review")'
        else:
            title = source(file, report, repo, compact)
        if links := other_revisions(file, report, repo, named=not link):
            title += "<br>" + links
        rows = [*((cells, []) for cells in other_rows(file)), *selected]
        if joined:
            shared = rows[:len(rows) - len(selected) + 1]
            (_, *values), group = shared[-1]
            rows[:len(shared)] = [(("<br>".join(cells[0] for cells, _ in shared), *values), group)]
        for j, (cells, group) in enumerate(rows):
            row = (title if j == 0 else "", *cells)
            budget -= 1 + len(table_row(row).encode())
            if budget < 0:
                break
            table.append(row)
            listed += j == 0
            hidden.subtract(map(kind, group))
    # Without any value before or after, those two columns would only take the space of the others on a phone.
    width = 4 if any(cell != "—" for row in table for cell in row[2:]) else 2
    lines = [table_row(row[:width]) for row in (*zip(*COLUMNS), *table)]
    return ["", *lines], hidden, ordered[listed:]


def file_links(files, report, repo):
    """The files that the table of the job summary leaves out, within a size that leaves room for the full report."""
    lines, size = [], 0
    for file in files:
        line = "- " + " · ".join(filter(None, (source(file, report, repo), other_revisions(file, report, repo, named=True))))
        size += 1 + len(line.encode())
        if size > 50000:
            lines.append(f"- and {len(files) - len(lines)} more")
            break
        lines.append(line)
    return ["<details><summary>Files that are not in the table</summary>", "", *lines, "", "</details>"]


def render(report, detail, url, failed=False, prints=False, repo=None, *, public=False,
           pr="", run="", unit="mm", tolerance="0.15", artifact=""):
    """Return the comment. Without a url it is the top of the job summary, with the full report below it."""
    files = report["files"]
    total = sum(len(changes(f)) for f in files)
    missing = sum(f["state"] in MISSING for f in files)
    policies = sum(f["state"] == "review_required" for f in files)
    uncertain = sum(c["category"] in UNCERTAIN for f in files for c in changes(f))
    unpaired = sum(f["state"] in ("added", "deleted") for f in files)
    differing = differences(files)
    loose = sum(print_group(f) == "unknown" for f in files)

    parts = [count(len(files), "file")]
    if total:
        parts.append(count(total, "change"))
    elif not (missing or unpaired):
        shifts = [whole for shift, whole in map(model_shift, files) if shift]
        turned = sum(map(spins, files))
        if shifts:
            noun = "drawing" if all(f["report"]["registration"].get("drawing") for f in files if model_shift(f)[0]) else "model"
            who = count(len(shifts), noun) if len(files) > 1 else noun
            parts.append(who + (" moved as a whole, no other changes detected" if all(shifts) and not (turned or differing or loose) else " moved"))
        elif loose and not (turned or differing):
            which = "it is" if len(files) == 1 else f"{loose} {'is' if loose == 1 else 'are'}"
            parts.append(f"no change found, but {which} not identical")
        elif not (turned or differing):
            parts.append("no changes detected within supported checks" if files else "no CAD files changed")
        if turned:
            parts.append(f"{count(turned, 'part')} turned")
    parts.extend(f"{words} in {count(n, 'file')}" for words, n in differing.items())
    if unpaired:
        parts.append(f"{unpaired} added or deleted without comparison")
    if missing:
        parts.append(f"**{missing} not compared**")
    if policies:
        parts.append(f"**Policy matched on {count(policies, 'file')}**")
    if uncertain:
        parts.append(f"**{uncertain} inconclusive**")
    restricted = sum(bool(coverage(f)) for f in files)
    if restricted:
        parts.append(f"**Limited or uncertain coverage in {count(restricted, 'file')}**")
    if failed and not policies:
        parts.append("**Check incomplete**")
    if prints:
        parts.append("See job summary for print checks" if url else "See print checks below")

    ordered = sorted(files, key=rank)
    # The preview shows shapes, so a file with a changed shape has a place in it before any other.
    preview, direct = preview_links(report, sorted(ordered, key=lambda file: not reshaped(file)), repo, public, pr, run, unit, tolerance)
    links = []
    if not public:
        preview = f"**[🔗 Compare local files]({SITE}compare/?files=1)**"
    links.append(f"[Full report]({url})")
    if artifact and artifact.startswith(f"{url}/artifacts/") and artifact.rsplit("/", 1)[1].isdigit():
        links.append(f"[JSON]({artifact})")
    commits = []
    for key in ("headCommit",) if detail == "brief" else ("baseCommit", "headCommit"):
        commit = code(report[key][:8])
        commits.append(f"[{commit}]({repo}/commit/{report[key]})" if repo else commit)
    lines = [MARK] if url else []
    lines.append(BRAND + " · " + " · ".join(parts))
    if limit := report.get("timeLimitSeconds"):
        lines += ["", f"**The time limit of {count(limit, 'second')} was not enough to check everything.** For more time, raise "
                      f"`timeout-minutes` and set `DATUM_TIME_LIMIT` in the workflow. [Example]({GUIDE}#give-a-review-more-time)"]
    if preview:
        lines.extend(["", preview])
    lines.extend(print_list(files, detail))
    lines.extend(unchecked_prints(files))
    if detail != "brief" and ordered:
        table, hidden, other = change_table(report, ordered, detail, repo, direct)
        lines.extend(table)
        more = [count(n, unit) for n, unit in ((sum(hidden.values()), "more change"), (len(other), "more file")) if n]
        if more:
            kinds = ", ".join(f"{hidden[k]} {words}" for k, words in KINDS.items() if hidden[k])
            where = "in the full report" if url else "in the detailed report below"
            lines.extend(["", " and ".join(more) + f" {where}{kinds and ': ' + kinds}."])
        if other and not url:
            lines.extend(["", *file_links(other, report, repo)])
    if url:
        lines.extend(["", " · ".join([*links, " → ".join(commits)])])
    return "\n".join(lines)


def render_setup(setup, example, detail, url, repo):
    """The answer to the pull request that sets up the review. The example is a report on an earlier commit."""
    def formats(numbers):
        return ", ".join(f"{n} {name}" for name, n in numbers.items())

    lines = [MARK] if url else []
    lines += [f"{BRAND} · the review of CAD files is set up" if setup["new"] else f"{BRAND} · the review workflow changed", ""]
    reviewed, other = sum(setup["reviewed"].values()), sum(setup["other"].values())
    if reviewed:
        lines.append(f"{count(reviewed, 'file')} here can be reviewed: {formats(setup['reviewed'])}. "
                     "A pull request that changes one of them gets a review.")
    elif setup["leftOut"]:
        lines.append(f"**Nothing will be reviewed yet.** The `paths` input leaves out {count(setup['leftOut'], 'file')} that could be read.")
    else:
        lines.append("**Nothing will be reviewed yet.** No file has a format that can be read. Export a model as STEP or STL to start.")
    if other:
        lines += ["", f"{count(other, 'CAD file')} cannot be read: {formats(setup['other'])}. Export such files as STEP, STL or DXF to have them reviewed."]
    if example:
        commit = code(example["headCommit"][:8])
        if repo:
            commit = f"[{commit}]({repo}/commit/{example['headCommit']})"
        files, shown = setup["example"]["files"], len(example["files"])
        part = f" It shows {shown} of its {files} files." if shown < files else ""
        if failed := setup["example"].get("failed"):
            part += f" {failed} could not be compared."
        lines += ["", f"**Example, not a change in this pull request.** This is the review of {commit}, an earlier commit that changed such files.{part}", ""]
        # Without a pull request number there is no preview, which would show the example as a part of this one.
        review = render(example, detail, url, repo=repo, public=True)
        lines += ["> " + line for line in review.removeprefix(MARK + "\n").split("\n")]
    return "\n".join(lines)


def summary_settings():
    """What action.yml gives only to the comment step. A run without a pull request has no number."""
    path = os.getenv("GITHUB_EVENT_PATH")
    event = json.loads(Path(path).read_text(encoding="utf-8")) if path else {}
    return {"COMMENT_DETAIL": "standard", "REPO": os.environ["GITHUB_REPOSITORY"],
            "PR": str(event.get("pull_request", {}).get("number", "")),
            "REPO_VISIBILITY": event.get("repository", {}).get("visibility", "")}


if __name__ == "__main__":
    summary = "--summary" in sys.argv
    if summary:
        os.environ.update(summary_settings())
    folder = Path(os.environ["RUNNER_TEMP"])
    data = json.loads((folder / "datum-report.json").read_text())
    # These two are empty, except in the pull request that sets up the review.
    setup, example = (json.loads(path.read_text()) if path.is_file() and path.stat().st_size else None
                      for path in (folder / "datum-setup.json", folder / "datum-example.json"))
    link = None if summary else "{GITHUB_SERVER_URL}/{REPO}/actions/runs/{GITHUB_RUN_ID}".format_map(os.environ)
    if setup:
        print(render_setup(setup, example, os.environ["COMMENT_DETAIL"], link, "{GITHUB_SERVER_URL}/{REPO}".format_map(os.environ)))
        sys.exit()
    print(render(data, os.environ["COMMENT_DETAIL"], link, os.environ["REPORT_FAILED"] == "true",
                 bool(os.getenv("STL_DIR")) and any(map(prints_checked, data["files"])), "{GITHUB_SERVER_URL}/{REPO}".format_map(os.environ),
                 public=os.getenv("REPO_VISIBILITY") == "public", pr=os.environ["PR"], run=os.environ["GITHUB_RUN_ID"],
                 unit=os.getenv("DATUM_UNIT", "mm"), tolerance=os.getenv("DATUM_THRESHOLD", "0.15"),
                 artifact=os.getenv("ARTIFACT_URL", "")))
