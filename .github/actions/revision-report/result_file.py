"""Read what a comparison left behind. The files come from programs that worked on somebody's models, so nothing
in them is taken for granted: a result that is not exactly what the comment expects does not count as one."""

import json
import math
import os
import re
import stat

LARGEST = 20_000_000  # bytes. A pair with 1,600 parts needs far less.
# What GitHub would turn into a link, a mention or a reference, also in plain text.
LINK = re.compile(r"://|www\.|GH-\d", re.I)
SENTENCE = re.compile(r"[\w .,:;()'\"%°²³×·+/-]{1,600}")
# Text between single backticks is literal, unless a table splits it at a pipe.
LITERAL = re.compile(r"(?<![`\\])`(?:[^`\n|]|(?<=\\)\|)+`(?!`)")
MARKS = {"&": "&amp;", "\\": "&#92;", "`": "&#96;", "[": "&#91;", "]": "&#93;", "$": "&#36;"}
CATEGORIES = {"added", "removed", "geometry_modified", "geometry_inconclusive", "position_modified", "hierarchy_changed",
              "quantity_changed", "property_changed", "metadata_changed", "unresolved_identity"}
DISTANCES = ("max_sample_mm", "translation_mm", "world_translation_mm", "centroid_moved_mm", "rotation_deg", "world_rotation_deg")


def read(path, largest=LARGEST):
    """The bytes of a regular file. A link, a pipe or a file that is too large is an error, and so is no file."""
    folder = os.open(path.parent, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY)
    try:
        file = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    finally:
        os.close(folder)
    with os.fdopen(file, "rb") as source:
        about = os.fstat(file)
        if not stat.S_ISREG(about.st_mode) or about.st_nlink != 1:
            raise ValueError("not a file of its own")
        data = source.read(largest + 1)
    if len(data) > largest:
        raise ValueError("too large")
    return data


def need(condition, what):
    if not condition:
        raise ValueError(f"unexpected {what}")


def number(value):
    return type(value) in (int, float) and abs(value) < 1e18  # NaN is not smaller


def whole(value):
    return type(value) is int and 0 <= value < 1e12


def numbers(value, length):
    return isinstance(value, list) and len(value) == length and all(map(number, value))


def optional(value, kind):
    return value is None or type(value) is kind


def check_change(change):
    need(type(change) is dict and type(change.get("category")) is str and change["category"] in CATEGORIES, "change")
    need(all(optional(change.get(key), str) for key in ("name", "field")) and optional(change.get("repeats"), bool), "name")
    quantity = change.get("quantity")
    need(quantity is None or (numbers(quantity, 2) and all(map(whole, quantity))), "quantity")
    for side in (change.get("before"), change.get("after")):
        if type(side) is dict:
            need(side.get("dims_mm") is None or numbers(side["dims_mm"], 3), "size")
            need(all(number(side[key]) for key in ("area_mm2", "volume_mm3", "faces") if key in side), "measurement")
        else:
            need(side is None or type(side) in (str, bool) or number(side) or numbers(side, 3), "value")
    evidence = change.get("evidence")
    if type(evidence) is dict:
        need(all(evidence.get(key) is None or (number(evidence[key]) and evidence[key] >= 0) for key in DISTANCES), "distance")
        holes = evidence.get("holes") or []
        need(type(holes) is list, "holes")
        for hole in holes:
            need(type(hole) is dict and type(hole.get("change")) is str and hole["change"] in ("added", "removed", "moved", "resized") and number(hole.get("diameter_mm"))
                 and all(number(hole.get(key, 0)) for key in ("before_mm", "distance_mm")), "hole")


def check(report):
    """Raise a ValueError when something in the report has another type than the comment expects."""
    need(type(report) is dict and type(report.get("changes") or []) is list, "report")
    for change in report.get("changes") or []:
        check_change(change)
    shift = report.get("registration")
    if shift is not None:
        need(type(shift) is dict and numbers(shift.get("translation_mm"), 3) and number(shift.get("rotation_deg", 0))
             and all(whole(shift.get(key, 0)) for key in ("agreeing_occurrences", "of_occurrences")), "registration")
    need(whole(report.get("symmetric_spins") or 0), "number of turned parts")
    coverage = report.get("coverage")
    if coverage is not None:
        need(type(coverage) is dict and coverage.get("method") in ("mesh", "drawing", "robot")
             and coverage.get("state") in ("limited", "partial", "inconclusive")
             and ("parsed_triangles_match" not in coverage or
                  (coverage["method"] == "mesh" and coverage["parsed_triangles_match"] is True)), "coverage")
    remarks = report.get("remarks") or []
    need(type(remarks) is list and len(remarks) <= 20, "remarks")
    for remark in remarks:
        need(type(remark) is dict and type(remark.get("differs")) is bool and type(remark.get("kind")) is str
             and sentence(remark.get("text")), "remark")


def finite(text):
    value = float(text)
    need(math.isfinite(value), "number")
    return value


def load(path, largest=LARGEST):
    """The report of one comparison."""
    try:
        report = json.loads(read(path, largest), parse_float=finite, parse_constant=finite)
    except (RecursionError, MemoryError) as error:
        raise ValueError(type(error).__name__) from None
    check(report)
    return report


def sentence(text):
    """Whether this is plain words and numbers, which GitHub shows as they are."""
    return type(text) is str and SENTENCE.fullmatch(text) is not None and not LINK.search(text)


def plain(markdown):
    """Markdown without links, pictures, mentions and HTML. Headings, tables, bold and literal text stay."""
    def clean(text):
        text = re.sub(r"[&`\[\]$]|\\(?!\|)", lambda mark: MARKS[mark[0]], text)
        text = re.sub(r"<(?!br>)", "&lt;", text).replace("~~~", "&#126;~~")
        # Something in between keeps GitHub from seeing an address, a name or a number of an issue.
        return re.sub(r"@|(?<!&)#(?=\w)|://|www(?=\.)|GH-(?=\d)", lambda found: found[0] + "<!-- -->", text, flags=re.I)

    parts, end = [], 0
    # A line that starts with a tag would be HTML up to the next empty line, also what is literal text otherwise.
    markdown = re.sub(r"(?m)^([\s>*+\-\d.)]*)(?:<br>\s*)+", r"\1", markdown.replace("\r", ""))
    for literal in LITERAL.finditer(markdown):
        parts += [clean(markdown[end:literal.start()]), literal[0]]
        end = literal.end()
    return "".join([*parts, clean(markdown[end:])])
