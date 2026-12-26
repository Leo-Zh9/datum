import json
import math
import os
import re
from pathlib import Path
import subprocess
import tempfile
import unittest

from render_comment import NAME, code, describe, render, render_setup


def file(state="analyzed", category="position_modified"):
    return {"fileStatus": "M", "headPath": "arm.step", "state": state,
            "report": {"changes": [{"name": "Joint", "category": category,
                                    "evidence": {"translation_mm": 5}}]}}


def report(*items):
    return {"baseCommit": "def456", "headCommit": "abc123", "files": list(items)}


class CommentTest(unittest.TestCase):
    def test_public_preview(self):
        data = report(dict(file(), basePath="arm v1.step", headPath="arm#2.step", fileStatus="R90"))
        data.update(baseCommit="a" * 40, headCommit="b" * 40)
        repo = "https://github.com/owner/repo"
        url = repo + "/actions/runs/1"
        args = dict(repo=repo, pr="6", run="1", artifact=url + "/artifacts/123")
        for mode in ("brief", "standard", "full"):
            body = render(data, mode, url, public=True, **args)
            for expected in (f"**{NAME}**", "[🔗 Preview in browser]", "old=arm+v1.step", "new=arm%232.step",
                             "[JSON]", "base=" + data["baseCommit"], "head=" + data["headCommit"]):
                self.assertIn(expected, body)
            private = render(data, mode, url, **args)
            self.assertNotIn("preview=1", private)
            self.assertIn("Compare local files", private)

    def test_no_preview_link_that_would_not_open(self):
        data = report(dict(file(), basePath="arm.step"), dict(file(), basePath="leg.step", headPath="leg.step"))
        data.update(baseCommit="a" * 40, headCommit="b" * 40)
        args = dict(repo="https://github.com/owner/repo", public=True)
        self.assertIn("preview=1", render(data, "standard", "url", pr="6", run="1", **args))
        # The page asks for both numbers. A push has no pull request.
        for numbers in (dict(run="1"), dict(pr="6"), dict(pr="0", run="1")):
            body = render(data, "standard", None, **numbers, **args)
            self.assertNotIn("compair-cad.vercel.app/compare", body)
            self.assertIn(f"[`arm.step`](https://github.com/owner/repo/blob/{'b' * 40}/arm.step)", body)
        # One name that the page refuses must not take the link from the other files.
        data["files"][0].update(basePath="\ufffd.step", headPath="\ufffd.step")
        body = render(data, "standard", None, pr="6", run="1", **args)
        self.assertIn("old=leg.step", body)
        self.assertNotIn("old=%EF", body)

    def test_top_of_the_job_summary(self):
        data = report(*[file() for _ in range(14)])
        comment = render(data, "standard", "url", prints=True).splitlines()
        summary = render(data, "standard", None, prints=True).splitlines()
        self.assertEqual([line for line in comment if line.startswith("|")], [line for line in summary if line.startswith("|")])
        self.assertIn("2 more changes and 2 more files in the detailed report below: 2 moved.", summary)
        self.assertIn("See print checks below", summary[0])
        self.assertNotIn("Full report", "".join(summary))
        self.assertNotIn("<!--", "".join(summary))

    def test_files_outside_the_supported_formats(self):
        other = {"fileStatus": "M", "basePath": "arm.xacro", "headPath": "arm.xacro", "state": "unsupported", "reason": "Expand Xacro."}
        same = dict(file(), basePath="same.stl", headPath="same.stl", report={"changes": [], "same_triangles": True})
        for detail, url in (("brief", "url"), ("standard", "url"), ("full", "url"), ("standard", None)):
            body = render(report(other), detail, url)
            self.assertIn("1 file · **1 not compared**", body)
            self.assertNotIn("no changes", body)
            self.assertNotIn("failed", body)
            self.assertEqual("| `arm.xacro` | **Not compared.** Expand Xacro. |" in body, detail != "brief")
        self.assertIn("2 files · **1 not compared**\n", render(report(same, other), "standard", "url"))
        self.assertIn("**1 not compared** · **Check incomplete**", render(report(other), "standard", "url", failed=True))
        # Real changes come first, and files without any last.
        body = render(report(same, other, file()), "standard", "url")
        self.assertLess(body.index("`arm.step`"), body.index("`arm.xacro`"))
        self.assertLess(body.index("| `arm.xacro`"), body.index("| `same.stl`"))

    def test_coverage_is_visible_even_when_no_changes_are_listed(self):
        mesh = dict(file(), basePath="a.obj", headPath="a.obj",
                    report={"changes": [], "coverage": {"method": "mesh", "state": "inconclusive"}})
        for mode in ("brief", "standard", "full"):
            body = render(report(mesh), mode, "url")
            self.assertIn("Limited or uncertain coverage in 1 file", body)
            if mode != "brief":
                self.assertIn("Mesh comparison does not prove complete surface equivalence.", body)
                self.assertIn("Some results are inconclusive.", body)

    def test_differences_below_the_threshold(self):
        text = "The surfaces differ by up to 0.006 mm, too little to be listed as a change at the threshold of 0.15 mm."
        def stl(name, **more):
            return {"fileStatus": "M", "basePath": name, "headPath": name, "state": "analyzed", "report": {"changes": [], **more}}
        hidden = {"remarks": [{"kind": "below_threshold", "text": text, "differs": True}]}
        same, below = stl("same.stl", same_triangles=True), stl("small.stl", **hidden)
        for detail, url in (("brief", "url"), ("standard", "url"), ("full", "url"), ("standard", None)):
            body = render(report(below), detail, url)
            self.assertIn("1 file · differences below the threshold in 1 file", body)
            self.assertNotIn("no changes", body.lower())
            self.assertEqual(f"| `small.stl` | {text} |" in body, detail != "brief")
        # Unchanged files keep their row, and come last.
        body = render(report(same, below, stl("other.stl", **hidden)), "standard", "url")
        self.assertIn("3 files · differences below the threshold in 2 files\n", body)
        self.assertIn("| `same.stl` | No changes detected within supported checks |", body)
        self.assertLess(body.rindex(text), body.index("| `same.stl`"))
        self.assertIn("2 files · no changes detected within supported checks\n", render(report(same, same), "standard", "url"))
        # The model moved, or only names changed.
        shift = {"translation_mm": [60, 80, 0], "rotation_deg": 0}
        body = render(report(stl("a.stl", **hidden, registration=shift)), "standard", "url")
        self.assertIn("1 file · model moved · differences below the threshold in 1 file\n", body)
        self.assertIn(f"| Whole model moved 100 mm |\n|  | {text} |", body)
        self.assertNotIn("no other changes", body.lower())
        renamed = [dict(category="metadata_changed", name="a", field="color", before="a", after=f"b{i}") for i in range(20)]
        item = stl("a.stl", **hidden, changes=renamed)
        body = render(report(item, same), "standard", "url")
        self.assertIn("2 files · 20 changes · differences below the threshold in 1 file\n", body)
        self.assertIn(f"| `a.stl` | {text} | — | — |\n|  | `a` `color` | `a` | `b0` |", body)
        self.assertEqual(body.count("| `a` `color` |"), 10)
        self.assertIn("\n10 more changes in the full report: 10 renamed or recoloured.\n", body)
        # The size limit of a long comment still holds, and the headline counts every file.
        many = [stl(f"{'x' * 80}{i}.stl", **hidden) for i in range(600)]
        body = render(report(same, *many), "full", "url", repo="https://github.com/owner/repo")
        self.assertIn("601 files · differences below the threshold in 600 files\n", body)
        self.assertLess(len(body.encode()), 65000)
        self.assertIn(f"\n{601 - body.count(text)} more files in the full report.\n", body)

    def test_what_was_not_compared(self):
        text = "Not compared in the old file: nothing. In the new one: 1 viewport."
        item = {"fileStatus": "M", "basePath": "a.dxf", "headPath": "a.dxf", "state": "analyzed",
                "report": {"changes": [], "remarks": [{"kind": "not_compared", "text": text, "differs": True}]}}
        body = render(report(item), "standard", "url")
        self.assertIn("1 file · differences in what was not compared in 1 file", body)
        self.assertIn(f"| `a.dxf` | {text} |", body)

    def test_what_was_left_out(self):
        text = "Left out: 3 texts. 1 text differs."
        equal = "Left out: 3 texts. The same in both files."
        def dxf(name, text, differs, changes=(), **more):
            left = {"kind": "left_out", "text": text, "differs": differs}
            return {"fileStatus": "M", "basePath": name, "headPath": name, "state": "analyzed",
                    "report": {"changes": list(changes), "remarks": [left], **more}}
        differs, same = dxf("plate.dxf", text, True), dxf("same.dxf", equal, False)
        moved = [dict(category="property_changed", name="CIRCLE 31", field="radius (mm)", before="4", after="5")]
        for detail, url in (("brief", "url"), ("standard", "url"), ("full", "url"), ("standard", None)):
            body = render(report(differs), detail, url)
            self.assertIn("1 file · differences in what was left out in 1 file", body)
            self.assertNotIn("no changes", body.lower())
            self.assertEqual(f"| `plate.dxf` | {text} |\n" in body + "\n", detail != "brief")
            # Equal ones are counted, without a place at the top.
            body = render(report(same), detail, url)
            self.assertIn("1 file · no changes detected within supported checks", body)
            self.assertNotIn("differences", body)
            self.assertEqual(f"| `same.dxf` | No changes detected within supported checks |\n|  | {equal} |\n" in body + "\n",
                             detail != "brief")
        # Both can stand next to changes, and a file that differs comes before one that does not.
        body = render(report(same, differs, dxf("both.dxf", text, True, moved), dxf("hole.dxf", equal, False, moved)), "full", "url")
        self.assertIn("4 files · 2 changes · differences in what was left out in 2 files\n", body)
        self.assertRegex(body, r"\| `both.dxf` \| Left out: 3 texts. 1 text differs. \| — \| — \|\n\|  \| `CIRCLE 31`")
        self.assertRegex(body, r"\| `hole.dxf` \| Left out: 3 texts. The same in both files. \| — \| — \|\n\|  \| `CIRCLE 31`")
        self.assertLess(body.index("`plate.dxf`"), body.index("`same.dxf`"))
        # Two kinds in one file are both named.
        both = dxf("a.dxf", text, True)
        both["report"]["remarks"].append({"kind": "below_threshold", "text": "Below.", "differs": True})
        body = render(report(both), "standard", "url")
        self.assertIn("differences below the threshold in 1 file · differences in what was left out in 1 file", body)

    def test_time_limits(self):
        part = file(category="geometry_inconclusive")
        part["report"]["changes"][0]["evidence"] = {"timed_out": True}
        late = {"fileStatus": "M", "headPath": "frame.step", "state": "comparison_failed", "reason": "ran out of time"}
        body = render(report(part, late), "standard", "url")
        self.assertIn("`Joint` · **inconclusive geometry**, the shape check ran out of time", body)
        self.assertIn("| `frame.step` | **Not compared**, ran out of time |", body)
        self.assertNotIn("Comparison failed", body)
        self.assertNotIn("time", render(report(file(category="geometry_inconclusive")), "standard", "url"))
        for detail, url in (("brief", "url"), ("standard", "url"), ("standard", None)):
            body = render(dict(report(file()), timeLimitSeconds=90), detail, url)
            self.assertRegex(body, r"\n\*\*The time limit of 90 seconds was not .*`timeout-minutes` and set `DATUM_TIME_LIMIT` .*\]\(https://\S+#give-a-review-more-time\)\n")
        guide = (Path(__file__).parents[3] / "docs/github-review.md").read_text()
        self.assertTrue("\n### Give a review more time\n" in guide)

    def test_rounded_files(self):
        part = file(category="geometry_inconclusive")
        self.assertNotIn("rounding", render(report(part), "standard", "url"))
        part["report"]["changes"][0]["evidence"] = {"rounding_mm": 0.0022997}
        self.assertIn("`Joint` · **inconclusive geometry**, same shape to within the rounding of the files (0.0023 mm) |",
                      render(report(part), "standard", "url"))

    def test_bounded_preview(self):
        data = report(*[dict(file(), basePath="x.stp", headPath=str(i) + ".stp") for i in range(6)])
        data.update(baseCommit="a" * 40, headCommit="b" * 40)
        args = dict(repo="https://github.com/owner/repo", public=True, pr="6", run="1")
        body = render(data, "standard", "url", **args)
        links = re.findall(r"https://compair-cad\.vercel\.app/compare/[^ )]+", body)
        self.assertEqual(len(links), 4)
        for i, link in enumerate(links[1:]):
            self.assertEqual(link, links[0] + f"&index={i}")
            self.assertIn(f'[`{i}.stp`]({link} "Open 3D review")', body)
        private = render(data, "standard", "url", **{**args, "public": False})
        self.assertNotIn("preview=1", private)
        self.assertIn("/blob/", private)
        for link in links:
            self.assertEqual(link.count("&old="), 3)
            self.assertEqual(link.count("&total=6"), 1)
            self.assertLessEqual(len(link), 1800)
        whole = render({**data, "files": data["files"][:3]}, "standard", "url", **args)
        self.assertIn("&old=", whole)
        self.assertNotIn("&total=", whole)
        # One more character in each path, until the third and then the second file no longer fits.
        for length in range(200, 420):
            long = [dict(item, basePath="x" * length, headPath="x" * length) for item in data["files"]]
            for link in re.findall(r"https://compair-cad\.vercel\.app/compare/[^ )]+", render({**data, "files": long}, "brief", "url", **args)):
                self.assertIn("&total=6", link)
                self.assertLessEqual(len(link + "&index=2"), 1800)
        brief = render(data, "brief", "url", **args)
        self.assertIn("3 of 6 files", brief)
        self.assertNotIn("| File |", brief)
        for item in data["files"]:
            item["state"] = "comparison_failed"
        self.assertNotIn("preview=1", render(data, "standard", "url", **args))

    def test_modes(self):
        data = report(file())
        before = json.dumps(data)
        self.assertNotIn("arm.step", render(data, "brief", "url"))
        self.assertIn("| `Joint` moved 5 mm |", render(data, "standard", "url"))
        self.assertNotIn("<details>", render(data, "full", "url"))
        self.assertEqual(json.dumps(data), before)

    def test_exceptions_in_all_modes(self):
        data = report(file(), file(), file(), file("review_required", "geometry_inconclusive"),
                      {"fileStatus": "M", "headPath": "broken.step", "state": "comparison_failed", "reason": "the comparison failed"})
        for mode in ("brief", "standard", "full"):
            body = render(data, mode, "url", True)
            for expected in ("Policy matched", "inconclusive", "**1 not compared**", "[Full report]"):
                self.assertIn(expected, body)

    def test_a_run_that_was_stopped(self):
        body = render(report(file(), {"fileStatus": "M", "basePath": "a.stl", "headPath": "a.stl", "state": "not_finished", "reason": "the run was stopped"}), "standard", "url")
        self.assertIn("2 files · 1 change · **1 not compared**\n", body)
        self.assertIn("| `a.stl` | **Not compared**, the run was stopped |", body)
        self.assertNotIn("identical", body)
        self.assertNotIn("May have", body)

    def test_a_print_check_that_was_not_finished(self):
        many = [dict(file(), headPath=f"{i}\n![x](y).step", printCheck="ran out of time") for i in range(7)]
        for detail, url in (("brief", "url"), ("standard", "url"), ("full", "url"), ("standard", None)):
            body = render(report(*many, file()), detail, url, prints=True)
            said = [line for line in body.splitlines() if "prints changed" in line]
            self.assertEqual(len(said), 1)
            self.assertIn("for `0 ![x](y).step` (ran out of time), ", said[0])
            self.assertTrue(said[0].endswith(" and 2 more."))
            self.assertNotIn("prints changed", render(report(file()), detail, url, prints=True))

    def test_only_additions(self):
        body = render(report({"fileStatus": "A", "headPath": "arm.step", "state": "added"}), "brief", "url")
        self.assertIn("without comparison", body)
        self.assertNotIn("no change", body)

    def test_bounds_and_markdown(self):
        item = file()
        item["headPath"] = "gear`\n@review"
        item["report"]["changes"] *= 2000
        body = render(report(item), "full", "url")
        self.assertNotIn("\n@review", body)
        self.assertLess(len(body.encode()), 65000)
        self.assertNotIn("<details>", body)
        self.assertIn("[Full report](url)", body)
        shown = body.count("moved 5 mm")
        self.assertIn(f"\n{2000 - shown} more changes in the full report: {2000 - shown} moved.\n", body)

    def test_moves_leave_out_a_shift_of_the_whole_model(self):
        def move(after, **evidence):
            return describe(dict(category="position_modified", name="Washer", before=[100, 0, 0], after=after, evidence=evidence))
        shifted = dict(translation_mm=192.2, rotation_deg=1, world_translation_mm=0.067, world_rotation_deg=0)
        self.assertEqual(move([-92.2, 0, 0], **shifted), ("`Washer` moved 0.067 mm", "—", "—"))
        self.assertEqual(move([103, 4, 0], translation_mm=5, world_translation_mm=5, world_rotation_deg=0)[1:],
                         ("**100**, **0**, 0", "**103**, **4**, 0"))
        self.assertEqual(move([100, 0, 0], world_translation_mm=3e-6, world_rotation_deg=90)[0].split("<br>")[0],
                         "`Washer` rotated 90°")

    def test_a_drawing_that_moved(self):
        moved = dict(file(), headPath="plan.dxf", report={"changes": [dict(name="CIRCLE 5f", category="property_changed", field="center (mm)", before="105, 9", after="105, 14")],
                     "registration": {"translation_mm": [100, 0, 0], "rotation_deg": 0, "agreeing_occurrences": 12, "of_occurrences": 12, "drawing": True}})
        self.assertIn("Whole drawing moved 100 mm<br>Old places below are given after that move", render(report(moved), "standard", "url"))
        moved["report"]["changes"] = []
        self.assertIn("1 file · drawing moved as a whole, no other changes detected", render(report(moved), "standard", "url"))

    def test_model_shift(self):
        still, moved, behind = file(), file(), file()
        behind["report"] = {"registration": {"translation_mm": [100, 0, 0], "rotation_deg": 0}, "changes": [dict(
            category="position_modified", name="rail", before=[5, 0, 0], after=[5, 0, 0],
            evidence=dict(translation_mm=0, rotation_deg=0, world_translation_mm=100, world_rotation_deg=0, stayed_in_place=True))]}
        self.assertIn("| `rail` stayed behind when the model moved (100 mm) |", render(report(behind), "standard", "url"))
        del behind["report"]["changes"][0]["evidence"]["stayed_in_place"]
        self.assertIn("`rail` moved 100 mm", render(report(behind), "standard", "url"))
        still["report"] = {"changes": [], "registration": {"translation_mm": [60, 80, 0], "rotation_deg": 0}}
        moved["report"]["registration"] = {"translation_mm": [0, 0, 0], "rotation_deg": 90}
        split = json.loads(json.dumps(still))
        split["report"]["registration"].update(agreeing_occurrences=12, of_occurrences=14)
        body = render(report(split), "standard", "url")
        self.assertIn("1 file · model moved\n", body)
        self.assertIn("| 12 of 14 parts moved 100 mm together |", body)
        self.assertNotIn("other changes", body)
        body = render(report(still), "standard", "url")
        self.assertIn("1 file · model moved as a whole, no other changes detected", body)
        self.assertIn("| Whole model moved 100 mm |\n|  | No other changes detected |", body)
        body = render(report(moved), "standard", "url")
        self.assertIn("1 file · 1 change\n", body)
        self.assertIn("| Whole model rotated 90°<br>Moves below are relative to that |\n|  | `Joint` moved 5 mm", body)
        self.assertNotIn("Whole model", render(report(file()), "standard", "url"))

    def test_files_beyond_the_size_limit_are_counted(self):
        added = [{"fileStatus": "A", "headPath": f"parts/{'x' * 80}{i}.stl", "state": "added"} for i in range(600)]
        body = render(report(*added), "full", "url", repo="https://github.com/owner/repo")
        shown = body.count("| Added |")
        self.assertLess(shown, 600)
        self.assertIn(f"\n{600 - shown} more files in the full report.\n", body)

    def test_parts_that_turned_about_their_own_axis(self):
        for registration in (None, {"translation_mm": [100, 0, 0], "rotation_deg": 0, "agreeing_occurrences": 6, "of_occurrences": 6}):
            item = file()
            item["report"] = {"changes": [], "symmetric_spins": 1, **({"registration": registration} if registration else {})}
            body = render(report(item), "standard", "url")
            self.assertIn("| 1 part only turned about its own axis |", body)
            self.assertIn("1 part turned", body.splitlines()[1])
            self.assertEqual("Whole model moved 100 mm" in body, bool(registration))
            self.assertNotIn("no changes", body.lower())
            self.assertNotIn("no other changes", body.lower())
        item["report"].update(symmetric_spins=2, changes=file()["report"]["changes"])
        self.assertIn("| 2 parts only turned about their own axes |", render(report(item), "standard", "url"))

    def test_the_only_part_of_a_file(self):
        def move(**evidence):
            item = file()
            item["report"]["changes"] = [dict(category="position_modified", level="definition", base="d0", head="d0",
                                              name="plate", evidence=evidence)]
            return render(report(item), "standard", "url")
        self.assertIn("| `plate` moved 30 mm |", move(world_translation_mm=30, world_rotation_deg=0))
        turned = dict(world_translation_mm=0.507, world_rotation_deg=180)
        self.assertIn("| `plate` moved 0.507 mm · rotated 180° |", move(**turned))
        self.assertIn("| `plate` moved 0.507 mm at its centre · rotated 180°<br>The shape is the same after this turn. It can also mean "
                      "that a hole or other feature moved, for example to the mirrored place |",
                      move(**turned, same_shape_after_turn=True))
        self.assertIn("| `plate` moved 10 mm · rotated<br>Its shape was not compared with the old one |",
                      move(centroid_moved_mm=10, turned=True, shape_compared=False))
        self.assertNotIn("not compared", move(centroid_moved_mm=10, turned=True, shape_gap_mm=0.02))

    def test_a_shape_that_fits_nowhere_on_the_old_one(self):
        item = file()
        item["report"]["changes"] = [dict(category="geometry_modified", name="plate", evidence={"position_unclear": True})]
        self.assertIn("| `plate` shape changed<br>The old and the new shape lie apart and fit nowhere on each other, "
                      "so there is no distance for this change |", render(report(item), "standard", "url"))

    def test_names_and_colours_come_last(self):
        item = file()
        item["report"]["changes"] = [dict(category="metadata_changed", name=f"M{i}", field="color", before="a", after="b") for i in range(14)]
        item["report"]["changes"] += [dict(category="quantity_changed", name="bearing", before=8, after=6),
                                      dict(category="removed", name="rail_bearing")]
        body = render(report(item), "standard", "url")
        rows = [line for line in body.splitlines() if line.startswith("|")][2:]
        self.assertIn("`rail_bearing` · removed", rows[0])
        self.assertIn("`bearing` quantity | 8 | 6 |", rows[1])
        self.assertIn("\n4 more changes in the full report: 4 renamed or recoloured.\n", body)
        others = [{"fileStatus": "A", "headPath": f"{i}.step", "state": "added"} for i in range(4)]
        self.assertIn("\n6 more changes and 2 more files in the full report: 6 renamed or recoloured.\n", render(report(item, *others), "standard", "url"))
        item["report"]["changes"] += [dict(category=c, name=c) for c in ("position_modified", "added", "geometry_modified")]
        body = render(report(item), "standard", "url")
        self.assertLess(body.index("shape changed"), body.index("· added"))
        self.assertLess(body.index("· removed"), body.index("placement changed"))

    def test_an_added_part_is_one_row_with_its_quantity(self):
        item = file()
        item["report"]["changes"] = [
            dict(category="added", level="definition", name="chain", quantity=[0, 1]),
            dict(category="added", level="instance", name="gantry / chain", repeats=True),
            dict(category="quantity_changed", level="definition", name="chain", before=0, after=1, repeats=True),
            dict(category="removed", level="instance", name="gantry / leg", quantity=[4, 3])]
        body = render(report(item), "standard", "url")
        self.assertIn(" · 1 file · 2 changes", body)
        self.assertIn("| `chain` · added · quantity | 0 | 1 |", body)
        self.assertIn("| `gantry / leg` · removed · quantity | 4 | 3 |", body)
        self.assertNotIn("gantry / chain", body)
        # What is left out is counted in the same way.
        item["report"]["changes"] *= 7
        for i, change in enumerate(item["report"]["changes"]):
            item["report"]["changes"][i] = dict(change, name=f"{change['name']} {i}")
        body = render(report(item), "standard", "url")
        self.assertIn(" · 14 changes", body)
        self.assertIn("\n2 more changes in the full report: 2 removed.\n", body)

    def rows(self, body):
        """The text of the change column, how many changes it stands for, and how many the body says it left out."""
        rows = [line.removesuffix(" |").split(" | ")[1] for line in body.splitlines() if line.startswith("| ") and "---" not in line][1:]
        more = re.search(r"^(\d+) more changes? .*: (.*)\.$", body, re.M)
        if more:
            self.assertEqual(int(more[1]), sum(int(kind.split()[0]) for kind in more[2].split(", ")))
        listed = sum(int(match[1]) if (match := re.search(r" \(×(\d+)\)$", row)) else 1 for row in rows)
        return rows, listed, int(more[1]) if more else 0

    def test_every_important_kind_has_a_row(self):
        def item(*groups):
            return dict(file(), report={"changes": [dict(category=c, name=f"{c} {i}") for c, n in groups for i in range(n)]})
        kinds = ["unresolved_identity", "geometry_modified", "added", "removed", "position_modified"]
        large = item(*((c, 30) for c in reversed(kinds)), ("metadata_changed", 9), ("quantity_changed", 8), ("hierarchy_changed", 7), ("property_changed", 6))
        body = render(report(large), "standard", "url")
        rows, listed, more = self.rows(body)
        self.assertEqual((len(rows), listed + more), (12, 180))
        first = [next(i for i, row in enumerate(rows) if row.startswith(f"`{c} ")) for c in kinds]
        self.assertEqual(first, sorted(first))
        self.assertEqual(first[0], 0)
        self.assertIn("\n168 more changes in the full report: 22 inconclusive, 29 reshaped, 29 added, 29 removed, 29 moved, "
                      "6 with another property, 8 with another quantity, 7 under another parent, 9 renamed or recoloured.\n", body)
        # The kinds can be spread over the files, in any order, and each file keeps three rows.
        for files in ([item(("position_modified", 30)), item(*((c, 30) for c in kinds[:4])), item(("added", 30))],
                      [item(("added", 30)), item(("added", 30)), item(*((c, 30) for c in kinds))]):
            body = render(report(*files), "standard", "url")
            rows, listed, more = self.rows(body)
            self.assertEqual((len(rows), listed + more), (12, sum(len(f["report"]["changes"]) for f in files)))
            for c in kinds:
                self.assertTrue(any(row.startswith(f"`{c} ") for row in rows), c)
            table = [line for line in body.splitlines() if line.startswith("|")][2:]
            starts = [i for i, line in enumerate(table) if not line.startswith("|  |")] + [len(table)]
            self.assertEqual(len(starts), 4)
            self.assertTrue(all(b - a >= 3 for a, b in zip(starts, starts[1:])))
        # A file without changes needs a row too.
        body = render(report(large, item(), item()), "standard", "url")
        self.assertEqual(len(self.rows(body)[0]), 12)
        self.assertEqual(body.count("No changes detected"), 2)

    def test_a_file_that_was_exported_without_names(self):
        # The review of four files in pull request 196, where the names filled the table and mount.stl was not in it.
        def item(name, *changes):
            path = f"examples/step-review/{name}"
            return dict(fileStatus="M", basePath=path, headPath=path, state="analyzed", report={"changes": list(changes)})
        def shape(name, before, after):
            return dict(category="geometry_modified", name=name, before={"dims_mm": before}, after={"dims_mm": after})
        def renamed(before, after):
            return dict(category="metadata_changed", level="definition", name=after, field="name", before=before, after=after)
        old = ["gantry", "carriage_plate", "rail_bearing", "motor_mount", "m3_screw", "leg_tube", "linear_rail", "m5_screw",
               "nema17_motor", "base_plate", "carriage_assembly", "motor_unit", "foot_pad", "leg_assembly"]
        hole = dict(category="geometry_modified", name="carriage_plate", before={"faces": 10}, after={"faces": 11})
        mesh = dict(category="geometry_modified", name="Mesh", before={"volume_mm3": 47599.374}, after={"volume_mm3": 47198.749})
        files = [item("c05_add_hole.step", hole), item("c10_rename_part.step", renamed("m5_screw", "M5x16 SHCS")),
                 item("c12_anonymized_resize.step", *(renamed(name, f"Part{i:03}") for i, name in enumerate(old)),
                      shape("Part004", [6, 36, 36], [6, 40, 40])),
                 item("mount.stl", mesh)]
        data = dict(report(*files), baseCommit="b" * 40, headCommit="a" * 40)
        args = dict(repo="https://github.com/owner/repo", public=True, pr="196", run="1")
        body = render(data, "standard", "url", **args)
        rows = [line for line in body.splitlines() if line.startswith("|")][2:]
        self.assertEqual([next(iter(re.findall(r"^\| \[`(.*?)`\]", row)), "") for row in rows],
                         ["c05_add_hole.step", "c12_anonymized_resize.step", "", "mount.stl", "c10_rename_part.step"])
        self.assertIn("`Part004`", rows[1])
        self.assertEqual(rows[2], "|  | 14 parts renamed | — | — |")
        self.assertTrue(rows[4].endswith("| `M5x16 SHCS` `name` | `m5_screw` | `M5x16 SHCS` |"))
        self.assertNotIn("in the full report", body)
        # The link takes the three files with a changed shape.
        link = re.search(r"Preview in browser\]\((.*?)\)", body)[1]
        self.assertEqual(re.findall(r"old=[^&]*%2F([\w.]+)", link),
                         ["c05_add_hole.step", "c12_anonymized_resize.step", "mount.stl"])
        # The full table still has every name.
        full = render(data, "full", "url", **args)
        self.assertNotIn("parts renamed", full)
        for name in old:
            self.assertIn(f"`name` | `{name}` |", full)

    def test_every_file_has_a_row_before_any_has_two(self):
        def item(name, *groups):
            return dict(file(), headPath=name, report={"changes": [
                dict(category=c, name=f"{name} {i}", **({"field": "name", "before": "a", "after": "b"} if c == "metadata_changed" else {}))
                for c, n in groups for i in range(n)]})
        def names(body):
            return re.findall(r"^\| `(.*?)` \|", body, re.M)
        # Shapes first, then places and quantities, then names, whatever the order of the paths.
        mixed = [item("name.step", ("metadata_changed", 5)), item("count.step", ("quantity_changed", 5)),
                 item("place.step", ("position_modified", 5)), item("shape.step", ("geometry_modified", 5), ("metadata_changed", 5))]
        shifted = dict(file(), headPath="shift.step", report={"changes": [], "registration": {"translation_mm": [5, 0, 0], "rotation_deg": 0}})
        body = render(report(*mixed, shifted), "standard", "url")
        self.assertEqual(names(body), ["shape.step", "count.step", "place.step", "shift.step", "name.step"])
        self.assertEqual(self.rows(body)[0].count("5 parts renamed"), 1)
        self.assertEqual(len(self.rows(body)[0]), 12)
        self.assertIn("\n11 more changes in the full report: 2 reshaped, 2 moved, 2 with another quantity, 5 renamed or recoloured.\n", body)
        # The names of one file give way to the shapes of another.
        body = render(report(item("a.step", ("geometry_modified", 1), ("metadata_changed", 5)), item("b.step", ("geometry_modified", 12))), "standard", "url")
        self.assertEqual((body.count("shape changed"), body.count("parts renamed")), (12, 0))
        self.assertIn("\n6 more changes in the full report: 1 reshaped, 5 renamed or recoloured.\n", body)
        # In the link, a file with a changed shape also comes before those that need attention for another reason.
        policy = [dict(item(f"{i}.step", ("metadata_changed", 1)), basePath=f"{i}.step", state="review_required") for i in range(3)]
        data = dict(report(*policy, dict(mixed[3], basePath="shape.step")), baseCommit="b" * 40, headCommit="a" * 40)
        body = render(data, "standard", "url", repo="https://github.com/owner/repo", public=True, pr="1", run="1")
        self.assertEqual(re.findall(r"old=([\w.]+)", re.search(r"Preview in browser\]\((.*?)\)", body)[1]), ["shape.step", "0.step", "1.step"])
        self.assertLess(body.index("[`0.step`]"), body.index("[`shape.step`]"))
        # With more files than rows, each file in the table has one.
        many = [item(f"{i:02}.step", ("geometry_modified", 3)) for i in range(15)]
        body = render(report(*many), "standard", "url")
        self.assertEqual(names(body), [f"{i:02}.step" for i in range(12)])
        self.assertEqual(len(self.rows(body)[0]), 12)
        self.assertIn("\n33 more changes and 3 more files in the full report: 33 reshaped.\n", body)
        # A note about a file shares the row of its first change when another file would have no row.
        noted = item("08.step", ("position_modified", 3))
        noted["report"]["registration"] = {"translation_mm": [5, 0, 0], "rotation_deg": 0}
        body = render(report(*many[:11], noted, *mixed[1:3]), "standard", "url")
        self.assertEqual((len(names(body)), len(self.rows(body)[0])), (12, 12))
        self.assertIn("| `08.step` | Whole model moved 5 mm<br>Moves below are relative to that<br>`08.step 0` · placement changed |", body)
        self.assertIn("\n34 more changes and 2 more files in the full report: 22 reshaped, 7 moved, 5 with another quantity.\n", body)
        body = render(report(*[noted] * 9), "standard", "url")
        self.assertEqual((len(names(body)), len(self.rows(body)[0])), (9, 12))
        self.assertEqual(render(report(*many[:10], noted), "standard", "url").count("|  | `08.step 0` · placement changed |"), 1)
        # Files without a change do not take the rows of changes, and fill the table when there is room.
        same = [item(f"same{i}.step") for i in range(20)]
        body = render(report(*same, item("shape.step", ("geometry_modified", 30))), "standard", "url")
        self.assertEqual((len(names(body)), body.count("shape changed")), (3, 10))
        body = render(report(*same, item("shape.step", ("geometry_modified", 4))), "standard", "url")
        self.assertEqual((len(names(body)), body.count("shape changed")), (9, 4))

    def test_rows_with_the_same_text_are_one(self):
        pin = dict(category="added", name="pin")
        twelve = render(report(dict(file(), report={"changes": [pin] * 12})), "standard", "url")
        self.assertEqual(twelve.count("`pin` · added |"), 12)  # everything fits
        others = [dict(category="removed", name=f"r{i}") for i in range(11)]
        changes = [pin, dict(pin, category="removed"), *others, pin, pin]
        body = render(report(dict(file(), report={"changes": changes})), "standard", "url")
        rows, listed, more = self.rows(body)
        self.assertEqual((len(rows), listed, more), (12, 14, 1))
        self.assertIn("`pin` · added (×3)", rows)
        self.assertIn("`pin` · removed", rows)
        body = render(report(dict(file(), report={"changes": [pin] * 13})), "standard", "url")
        self.assertIn("| `arm.step` | `pin` · added (×13) |", body)
        self.assertNotIn("more change", body)
        self.assertEqual(render(report(dict(file(), report={"changes": [pin] * 13})), "full", "url").count("`pin` · added |"), 13)

    def test_source_links(self):
        renamed = {"fileStatus": "R100", "basePath": "a (1).stp", "headPath": "new#1.step", "state": "analyzed"}
        data = dict(report(renamed), baseCommit="123abc")
        body = render(data, "standard", "url", repo="https://github.com/owner/repo")
        self.assertIn("/blob/123abc/a%20%281%29.stp", body)
        self.assertIn("/blob/abc123/new%231.step", body)

    def test_links_to_both_revisions(self):
        repo, old, new = "https://github.com/owner/repo", "a" * 40, "b" * 40
        path = "CAD files/[v2] (final)#1 100%/Träger|x.step"
        address = "CAD%20files/%5Bv2%5D%20%28final%29%231%20100%25/Tr%C3%A4ger%7Cx.step"
        def compared(name, **more):
            return dict(file(), basePath=name, headPath=name, **more)
        def show(*files, detail="standard", url="url", **more):
            return render(dict(report(*files), baseCommit=old, headCommit=new), detail, url, repo=repo, pr="6", run="1", **more)
        # The name links the 3D review when there are several previews, and the new revision otherwise.
        first, second = f"[before]({repo}/blob/{old}/{address})", f"[after]({repo}/blob/{new}/{address})"
        for more in ({}, {"public": True}, {"detail": "full"}, {"url": None}):
            for files in ([compared(path)], [compared(path), compared("b.step")],
                          [dict(compared(path), state="comparison_failed", report={})]):
                body = show(*files, **more)
                previewed = more.get("public") and len(files) == 2
                name = 'index=0 "Open 3D review")' if previewed else f"]({repo}/blob/{new}/{address})"
                self.assertEqual(body.count(f"{name}<br>{first}{' · ' + second if previewed else ''} | "), 1)
                self.assertEqual(body.count(f"/blob/{new}/"), len(files))
                self.assertEqual(body.count("[before]"), len(files))
                for line in body.splitlines():
                    if line.startswith("|"):
                        self.assertEqual(len(re.findall(r"(?<!\\)\|", line)), 3)
        commits = f"[`aaaaaaaa`]({repo}/commit/{old}) → [`bbbbbbbb`]({repo}/commit/{new})"
        self.assertTrue(show(compared(path)).endswith(" · " + commits))
        brief = show(compared(path), detail="brief")
        self.assertTrue(brief.endswith(f"[Full report](url) · [`bbbbbbbb`]({repo}/commit/{new})"))
        self.assertNotIn("before", brief)
        # The name of a renamed file has both links. The others have one revision.
        renamed = {"fileStatus": "R90", "basePath": "old.step", "headPath": "new.step", "state": "analyzed"}
        self.assertIn(f"| [`old.step`]({repo}/blob/{old}/old.step) → [`new.step`]({repo}/blob/{new}/new.step) |", show(renamed))
        added = {"fileStatus": "A", "headPath": "n.step", "state": "added"}
        deleted = {"fileStatus": "D", "basePath": "o.step", "state": "deleted"}
        self.assertIn(f"| [`n.step`]({repo}/blob/{new}/n.step) | Added |", show(added))
        self.assertIn(f"| [`o.step`]({repo}/blob/{old}/o.step) | Deleted |", show(deleted))
        self.assertNotIn("before", render(report(compared(path)), "standard", "url"))
        self.assertNotIn("before", show(compared("x" * 1600 + ".step")))
        # The job summary also links the files that the table leaves out, within a limit.
        many = [compared(f"{i}.step") for i in range(12)]
        body = show(*many, compared(path), renamed, deleted, url=None)
        listed = body.split("<details>")[1]
        self.assertEqual(listed.count("\n- "), 3)
        self.assertIn(f"/{address}) · {first}\n", listed)
        self.assertNotIn("<details>", show(*many, compared(path)))
        self.assertNotIn("<details>", show(*many, url=None))
        body = show(*[compared(f"{'x' * 80}{i}.step") for i in range(900)], url=None)
        self.assertLess(len(body.encode()), 110000)
        listed = body.split("<details>")[1]
        self.assertIn(f"\n- and {888 - listed.count('[before]')} more\n", listed)

    def test_a_drawing_with_fewer_decimals(self):
        text = "The new file has fewer decimals. 1600 shapes differ only by that, up to 0.0007 mm, and are not listed."
        body = render(report(dict(file(), headPath="mask.dxf", report={"changes": [], "remarks": [{"kind": "fewer_decimals", "text": text, "differs": True}]})), "standard", "url")
        self.assertIn("1 file · differences in the last decimals in 1 file\n", body)
        self.assertIn(text, body)
        self.assertNotIn("No change", body)

    def test_a_mesh_that_is_no_longer_closed(self):
        text = "1 part is no longer a closed mesh: faces are missing, turned inside out or do not meet."
        ring = dict(file(), report={"changes": [], "remarks": [{"kind": "open_mesh", "text": text, "differs": True}]})
        body = render(report(ring), "standard", "url")
        self.assertIn("1 file · meshes that are no longer closed in 1 file\n", body)
        self.assertIn(text, body)
        self.assertNotIn("no changes", body.lower())

    def test_a_model_too_large_to_find_a_small_hole(self):
        text = "On surfaces this large, a hole of up to 5 mm could be missed."
        floor = dict(file(), report={"changes": [], "remarks": [{"kind": "large_surface", "text": text, "differs": True}]})
        body = render(report(floor), "standard", "url")
        self.assertIn("1 file · surfaces too large to check closely in 1 file\n", body)
        self.assertIn(text, body)
        self.assertNotIn("no changes", body.lower())

    def test_a_difference_that_an_export_explains(self):
        change = dict(category="geometry_inconclusive", name="ring", evidence={"max_sample_mm": 0.3, "remeshed": True})
        body = render(report(dict(file(), basePath="ring.stl", headPath="ring.stl", report={"changes": [change]})), "standard", "url")
        self.assertIn("`ring` · **inconclusive geometry**, an export with other settings can explain the difference", body)
        self.assertIn("May have changed, check before printing (1)", body)

    def test_columns_without_values_are_left_out(self):
        two, four = "| File | Change |\n| --- | --- |\n", "| File | Change | Before | After |\n| --- | --- | ---: | ---: |\n"
        def item(*changes, **more):
            return dict(file(), report={"changes": list(changes), **more})
        hole = dict(category="geometry_modified", name="plate", evidence={"holes": [{"change": "added", "diameter_mm": 8}]})
        size = dict(category="geometry_modified", name="plate", before={"dims_mm": [1, 2, 3]}, after={"dims_mm": [1, 2, 4]})
        new = dict(category="property_changed", name="arm", field="mesh filename", after="b.stl")
        late = {"fileStatus": "M", "headPath": "b.step", "state": "comparison_failed", "reason": "ran out of time"}
        for files, header in (
            ([item(hole)], two), ([item(dict(category="added", name="pin"))], two), ([late], two), ([item()], two),
            ([item(dict(category="geometry_inconclusive", name="pin"))], two),
            ([item(remarks=[{"kind": "below_threshold", "text": "Small.", "differs": True}])], two),
            ([item(size)], four), ([item(new)], four), ([item(hole), item(hole, size), late], four),
            # The only value is in a row that does not fit.
            ([item(*(dict(category="added", name=f"p{i}") for i in range(12)), dict(new, category="metadata_changed"))], two),
        ):
            for detail, url in (("standard", "url"), ("standard", None)):
                body = render(report(*files), detail, url)
                self.assertIn("\n\n" + header, body)
                rows = [line for line in body.splitlines() if line.startswith("|")]
                self.assertEqual({len(re.findall(r"(?<!\\)\|", row)) for row in rows}, {3 if header == two else 5})
                self.assertFalse("—" in "".join(rows) and header == two)
        self.assertIn(four, render(report(item(*(dict(category="added", name=f"p{i}") for i in range(12)), new)), "full", "url"))

    def test_what_to_print_again(self):
        # site/scripts/print-list.test.mjs does the same with reports on generated files.
        def item(path, *categories, base=None, status="M", state="analyzed", **more):
            result = {"changes": [dict(category=c, name="Mesh") for c in categories], **more}
            return {"fileStatus": status, "basePath": base or path, "headPath": path, "state": state, "report": result}
        def failed(path, state="comparison_failed", **more):
            return {"fileStatus": "M", "basePath": path, "headPath": path, "state": state, **more}
        def lines(*files, detail="standard", url="url"):
            body = render(report(*files), detail, url)
            table = body.find("\n| File |")
            return [line for line in body[:table if table > 0 else None].splitlines() if line.startswith("- ")]
        def remark(kind, differs=True):
            return {"remarks": [{"kind": kind, "text": "Words.", "differs": differs}]}
        again, unknown, same = "- **Print again (1)**: ", "- **May have changed, check before printing (1)**: ", "- **Same shape (1)**: "
        proof = {"same_triangles": True}
        for file_, want in (
            (item("a.stl", "geometry_modified"), again), (item("a.STL", "geometry_modified", state="review_required"), again),
            (item("a.obj", "added"), again), (item("a.3mf", "removed"), again), (item("a.3mf", "quantity_changed"), again),
            (item("a.3mf", "geometry_modified", "geometry_inconclusive"), again),
            (item("a.3mf", "geometry_modified", "position_modified"), again),
            (item("a.stl", "geometry_inconclusive"), unknown), (item("a.3mf", "unresolved_identity"), unknown),
            (failed("a.stl", state="not_finished", reason="the run was stopped"), "- **Not compared, the run was stopped (1)**: "),
            (failed("a.stl"), unknown), (failed("a.stl", reason="ran out of time"), unknown),
            (failed("a.3mf", state="unsupported", reason="Export a plain 3MF model."), unknown),
            # Only the proof says that the shape is the same, and not next to a difference.
            (item("a.stl"), unknown), (item("a.stl", base="old/a.stl", status="R100"), unknown), (item("a.stl", same_triangles="yes"), unknown),
            (item("a.obj", "metadata_changed"), unknown), (item("a.stl", **remark("below_threshold")), unknown),
            (item("a.stl", "position_modified"), unknown), (item("a.stl", base="a.step", status="R60"), unknown), (dict(item("a.stl"), report={}), unknown),
            (item("a.3mf", "position_modified", **proof), unknown), (item("a.3mf", "geometry_inconclusive", **proof), unknown),
            (item("a.stl", **remark("left_out"), **proof), unknown), (item("a.stl", "geometry_modified", **proof), again),
            (item("a.stl", **proof), same), (item("a.obj", "metadata_changed", "hierarchy_changed", **proof), same),
            (item("a.stl", **remark("left_out", False), **proof), same), (item("a.stl", base="old/a.stl", status="R100", **proof), same),
            ({"fileStatus": "A", "headPath": "a.stl", "state": "added"}, "- **New (1)**: "),
            ({"fileStatus": "D", "basePath": "a.stl", "state": "deleted"}, "- **Removed (1)**: "),
        ):
            for detail, url in (("standard", "url"), ("full", "url"), ("standard", None)):
                name = (file_.get("headPath") or file_["basePath"])
                self.assertEqual(lines(file_, detail=detail, url=url), [f"{want}`{name}`"])
        # Other files have no such list.
        for path in ("a.step", "a.stl.step", "a.dxf", "a.glb", "stl"):
            for detail in ("brief", "standard"):
                self.assertNotIn("rint", render(report(item(path, "geometry_modified")), detail, "url"))

    def test_list_and_table_agree(self):
        def stl(name, **more):
            return {"fileStatus": "M", "basePath": name, "headPath": name, "state": "analyzed", "report": {"changes": [], **more}}
        same, loose = stl("same.stl", same_triangles=True), stl("loose.stl")
        def body(*files, detail="standard"):
            return render(report(*files), detail, "url")
        one, two, both = body(loose), body(loose, loose), body(same, loose)
        self.assertIn("1 file · no change found, but it is not identical\n", one)
        self.assertIn("2 files · no change found, but 2 are not identical\n", two)
        self.assertIn("2 files · no change found, but 1 is not identical\n", both)
        self.assertIn("| `loose.stl` | No change found, but the file is not identical |", one)
        # The file to look at comes before the one that is the same.
        self.assertLess(both.index("| `loose.stl`"), both.index("| `same.stl` | No changes detected within supported checks |"))
        self.assertIn("2 files · no change found, but 1 is not identical\n", body(same, loose, detail="brief"))
        moved = body(stl("a.stl", registration={"translation_mm": [60, 80, 0], "rotation_deg": 0, "agreeing_occurrences": 1, "of_occurrences": 1}))
        self.assertIn("1 file · model moved\n", moved)
        self.assertIn("| Whole model moved 100 mm |\n|  | No other change found, but small ones can be missed |", moved)
        failed = {"fileStatus": "M", "basePath": "a.stl", "headPath": "a.stl", "state": "comparison_failed"}
        self.assertIn("| `a.stl` | **Not compared**, the comparison failed |", body(failed))
        # A kind of remark that is new here still counts, in every place.
        new = {"remarks": [{"kind": "something_new", "text": "Something new differs.", "differs": True}]}
        for name in ("a.stl", "a.dxf"):
            for detail in ("brief", "standard", "full"):
                text = body(stl(name, same_triangles=True, **new), detail=detail)
                self.assertIn("1 file · other differences in 1 file\n", text)
                self.assertEqual(f"| `{name}` | Something new differs. |" in text, detail != "brief")
                self.assertNotIn("no change", text.lower())
                self.assertNotIn("Same shape", text)

    def test_print_list_of_many_files(self):
        def item(path, *categories, **more):
            return {"fileStatus": "M", "basePath": path, "headPath": path, "state": "analyzed",
                    "report": {"changes": [dict(category=c, name="Mesh") for c in categories], "same_triangles": not categories, **more}}
        files = [item(f"STL/part_{i:03}.stl", *(["geometry_modified"] if i % 2 else [])) for i in range(100)]
        files += [{"fileStatus": "A", "headPath": "STL/new|[x](y).stl", "state": "added"}, item("left/latch.stl"), item("right/latch.stl", "geometry_modified")]
        body = render(report(*files), "standard", "url")
        start = body.index("- **Print again (51)**: ")
        printed, *others = body[start:body.index("\n| File |")].strip().splitlines()
        # A name is a path only where it has to be, and the list has no links.
        self.assertEqual(printed.split(": ")[1], ", ".join([f"`part_{i:03}.stl`" for i in range(1, 100, 2)] + ["`right/latch.stl`"]))
        self.assertEqual(others, ["- **New (1)**: `new|[x](y).stl`", "- **Same shape (51)**"])
        self.assertLess(start, body.index("| File |"))
        self.assertEqual(render(report(*files), "brief", "url").split("\n\n")[2],
                         "Print again (51) · New (1) · Same shape (51)")
        # What needs work is cut off only with a number, and the longest comment fits.
        long = [item(f"{'ä' * 100}{i}.stl", "geometry_modified") for i in range(300)]
        late = [{"fileStatus": "M", "basePath": f"{'ö' * 100}{i}.stl", "headPath": f"{'ö' * 100}{i}.stl", "state": "comparison_failed"} for i in range(300)]
        rest = [item(f"{'ü' * 100}{i}.stl") for i in range(300)]
        added = [{"fileStatus": "A", "headPath": f"{'ë' * 100}{i}.stl", "state": "added"} for i in range(300)]
        body = render(report(*long, *late, *added, *rest), "full", "url", repo="https://github.com/owner/repo", public=True, pr="5", run="1")
        for label, group in (("Print again", long), ("May have changed, check before printing", late), ("New", added)):
            line = next(line for line in body.splitlines() if line.startswith(f"- **{label} (300)**: "))
            self.assertTrue(line.endswith(f", and {300 - line.count('.stl')} more"))
            self.assertGreater(line.count(".stl"), 5)
        self.assertLess(len(body), 65000)
        # The end of a long path tells two files apart.
        deep = [f"{'folder/' * 20}{side}/latch.stl" for side in ("left", "right")]
        listed = next(line for line in render(report(*(item(p, "geometry_modified") for p in deep)), "standard", "url").splitlines() if "Print again" in line)
        self.assertEqual(listed, "- **Print again (2)**: " + ", ".join(f"`…{p[-119:]}`" for p in deep))
        hostile = "a`\n- **x** <img src=x> @leo.stl"
        self.assertIn("\n- **Print again (1)**: `a  - **x** <img src=x> @leo.stl`\n", render(report(item(hostile, "geometry_modified")), "standard", "url"))

    def test_example_stays_quoted(self):
        # str.splitlines() also splits at the first three, and Markdown must not see them as a new line either.
        for mark in "\u2028\u2029\x85\x0b\x0c\x1c\r\n":
            name = f"a{mark}@leo <img src=x> [x](http://evil) .step"
            self.assertEqual(code(name), "`a @leo <img src=x> [x](http://evil) .step`")
            part = {"name": name, "category": "added"}
            item = dict(file(), basePath=name, headPath=name, report={"changes": [part], "remarks": [
                {"kind": "below_threshold", "text": f"Fixed{mark}words", "differs": True}]})
            setup = {"new": True, "reviewed": {"STEP": 1}, "leftOut": 0, "other": {}, "example": {"files": 1}}
            body = render_setup(setup, report(item), "standard", "url", "https://github.com/owner/repo")
            quoted = body.split("**Example")[1].split("\n")[2:]
            self.assertTrue(all(line.startswith("> ") for line in quoted))
            self.assertEqual(f"Fixed{mark}words" in body, mark != "\n")
            outside = re.sub(r"`[^`\n]*`", "", body)
            for text in ("@leo", "src=x", "[x]"):
                self.assertNotIn(text, outside)

    def test_robot_highlights(self):
        item = file()
        item["report"]["changes"] = [
            dict(name="arm", category="property_changed", field=field, before=a, after=b)
            for field, a, b in [
                ("mass (kg)", "0.6", "0.82"),
                ("visual origin xyz (m)", "0.1 0 0", "0.14 0 0"),
                ("collision geometry box size (m)", "0.2 0.045 0.045", "0.28 0.045 0.045"),
                ("visual geometry box size (m)", "0.2 0.045 0.045", "0.28 0.045 0.045"),
                ("limit upper (rad)", "1.57", "1.2"),
            ]
        ]
        for mode in ("standard", "full"):
            body = render(report(item), mode, "url")
            self.assertEqual(body.count("| File | Change | Before | After |"), 1)
            self.assertNotIn("<details>", body)
            self.assertIn("upper limit (rad) | 1.57 | 1.20 |", body)
            self.assertIn("mass (kg) | 0.60 | 0.82 |", body)
            self.assertIn("visual size (mm) | **200** x 45 x 45 | **280** x 45 x 45 |", body)
            self.assertIn("collision size", body)
            self.assertIn("**100**, 0, 0 | **140**, 0, 0", body)

    def test_exact_and_sampled_results(self):
        shape = dict(category="geometry_modified", name="Plate",
                     before={"dims_mm": [1, 2, 3]}, after={"dims_mm": [1, 2, 3.125]})
        self.assertEqual(describe(shape)[1:], ("1.000 x 2.000 x **3.000**", "1.000 x 2.000 x **3.125**"))
        sampled = dict(shape, name="Mesh", evidence={"max_sample_mm": 3.656412},
                       before={"area_mm2": 10}, after={"area_mm2": 12.3})
        self.assertEqual(describe(sampled), ("Surface area (mm²)<br>Peak sampled difference · 3.656 mm", "10.00", "12.30"))
        self.assertIn("inconclusive", describe(dict(sampled, category="geometry_inconclusive"))[0])
        self.assertEqual(describe(dict(shape, category="position_modified",
                                       evidence={"translation_mm": 2, "rotation_deg": 45})),
                         ("`Plate` moved 2 mm · rotated 45°", "—", "—"))

    def test_names_changed_holes(self):
        def row(*holes, **more):
            return describe(dict(category="geometry_modified", name="Plate", evidence={"holes": list(holes)},
                                 before={"area_mm2": 10, "dims_mm": [1, 2, 3]},
                                 after={"area_mm2": 12, "dims_mm": [1, 2, 3]}, **more))
        added = {"change": "added", "diameter_mm": 8.000000001}
        self.assertEqual(row(added), ("`Plate` new 8 mm hole", "—", "—"))
        self.assertEqual(row(added, added)[0], "`Plate` 2 new 8 mm holes")
        self.assertEqual(row(dict(added, change="removed"))[0], "`Plate` removed 8 mm hole")
        self.assertEqual(row({"change": "moved", "diameter_mm": 6.35, "distance_mm": 2.0000000004}),
                         ("`Plate` 6.35 mm hole moved 2 mm", "—", "—"))
        resized = {"change": "resized", "before_mm": 6.00000001, "diameter_mm": 7.5}
        self.assertEqual(row(resized), ("`Plate` hole diameter (mm)", "6", "7.5"))
        self.assertEqual(row(resized, resized), ("`Plate` diameter of 2 holes (mm)", "6", "7.5"))
        self.assertEqual(row(resized, added), ("`Plate` hole resized from 6 to 7.5 mm<br>new 8 mm hole", "—", "—"))
        self.assertEqual(row(), ("`Plate` Surface area (mm²)", "10.00", "12.00"))

    def test_computed_values_have_no_rounding_noise(self):
        def moved(before, after, distance):
            return describe(dict(category="position_modified", name="Mesh", before=before, after=after,
                                 evidence={"centroid_moved_mm": distance, "turned": False}))
        def shape(before, after):
            return describe(dict(category="geometry_modified", name="Plate", before=before, after=after))
        for noise in (0, 1e-14, 1e-9, 1e-5, -1e-5):
            with self.subTest(noise=noise):
                self.assertEqual(moved([20 + noise, 9, 1.2 - noise], [25, 9 + noise, 1.2], 5),
                                 ("`Mesh` moved 5 mm<br>XYZ (mm)", "**20**, 9, 1.2", "**25**, 9, 1.2"))
                self.assertEqual(moved([noise, 9, 20], [-9, noise, 20], math.dist([0, 9], [-9, 0]))[1:], ("**0**, **9**, 20", "**-9**, **0**, 20"))
                # Too small for the decimals: the distance is there already.
                self.assertEqual(moved([20, 9, 1.2], [20 + noise + 0.0002, 9, 1.2], 0.0002), ("`Mesh` moved 0.0002 mm", "—", "—"))
                same = {"area_mm2": 3808.0187, "volume_mm3": 500, "dims_mm": [1, 2, 3]}
                near = {"area_mm2": 3808.0187 + noise, "volume_mm3": 500 + noise, "dims_mm": [1, 2 + noise, 3]}
                self.assertEqual(shape(same, near), ("`Plate` shape changed", "—", "—"))
                self.assertEqual(shape(same, dict(near, volume_mm3=501.5)), ("`Plate` Volume (mm³)", "500.00", "501.50"))
                self.assertEqual(shape(same, dict(near, dims_mm=[1, 2 + noise, 3.125]))[1:], ("1.000 x 2.000 x **3.000**", "1.000 x 2.000 x **3.125**"))
        self.assertEqual(moved([20.00000001080981, 9.00000000063248, 1.20000004768372], [-9.00000000063248, 20.0000000108, 1.2000000476], 31.0161248)[1:],
                         ("**20**, **9**, 1.2", "**-9**, **20**, 1.2"))
        self.assertEqual(shape({"volume_mm3": 2e12}, {"volume_mm3": 2e12 + 0.5})[1:], ("2000000000000.00", "2000000000000.50"))

    def test_mirror_image(self):
        for before in ({"area_mm2": 3808.0187439}, {"area_mm2": 5, "volume_mm3": 2, "faces": 9, "dims_mm": [1, 2, 3]}):
            after = dict(before, area_mm2=before["area_mm2"] + 5e-7)
            change = dict(category="geometry_modified", name="Plate", before=before, after=after, evidence={"mirrored": True})
            self.assertEqual(describe(change), ("`Plate` replaced by its mirror image, or a feature moved to the mirrored place", "—", "—"))

    def test_precision_preserves_small_deltas_and_counts(self):
        mass = dict(name="motor", category="property_changed", field="mass (kg)", before="1.00001", after="1.00002")
        self.assertEqual(describe(mass)[1:], ("1.00001", "1.00002"))
        center = dict(name="CIRCLE 5f", category="property_changed", field="center (mm)",
                      before="176, 240.392304845", after="196, 240.392304845")
        self.assertEqual(describe(center)[1:], ("**176.000**, 240.392", "**196.000**, 240.392"))
        self.assertEqual(describe(center | dict(before="1, 2.00001", after="1, 2.00002"))[1:],
                         ("1.00000, **2.00001**", "1.00000, **2.00002**"))
        for before, after, shown in [
                ("170, 230", "190, 230", ("**170**, 230", "**190**, 230")),  # whole numbers stay as they are
                ("0, 20", "-0.0004, 20", ("**0.0000**, 20.0000", "**-0.0004**, 20.0000")),
                ("-0.0004, 20", "-0.0004, 25", ("0.000, **20.000**", "0.000, **25.000**"))]:
            self.assertEqual(describe(center | dict(before=before, after=after))[1:], shown)
        arc = center | dict(field="arc (°)", before="0 – 90.123456789", after="0 – 180")
        self.assertEqual(describe(arc)[1:], ("0.000 – **90.123**", "0.000 – **180.000**"))
        self.assertEqual(describe(arc | dict(before="359.9996 – 449.9996", after="0.0004 – 90.0004"))[1:],
                         ("**359.9996** – **449.9996**", "**0.0004** – **90.0004**"))
        self.assertEqual(describe(dict(name="bolt", category="quantity_changed", before=0, after=4))[1:], ("0", "4"))

    def test_pipes_and_missing_fields(self):
        item = dict(file(), headPath="angle|arm.urdf")
        item["report"]["changes"] = [dict(name="A|B", category="property_changed",
                                          field="mesh filename", after="a|b.stl")]
        body = render(report(item), "standard", "url")
        self.assertIn(r"| `angle\|arm.urdf` | `A\|B` `mesh filename` | — | `a\|b.stl` |", body)

    def test_full_table_has_no_duplicates(self):
        data = report(*[dict(file(), headPath=str(i) + ".step") for i in range(14)])
        full = render(data, "full", "url")
        self.assertEqual(full.count("moved 5 mm"), 14)
        self.assertNotIn("<details>", full)
        self.assertEqual(render(data, "standard", "url").count("moved 5 mm"), 12)

    def test_fallback_and_older_runs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "datum-report.json").write_text(json.dumps(report(file())))
            gh = root / "gh"
            gh.write_text("""#!/bin/bash
case "$2" in
  */pulls/*) echo "$CURRENT" ;;
  */comments) echo "$*" >> "$RUNNER_TEMP/queries"; echo "$EXISTING" ;;
  -X) echo "$3" >> "$RUNNER_TEMP/posted" ;;
esac
""")
            gh.chmod(0o700)
            env = dict(PATH=f"{tmp}:{os.environ['PATH']}", COMMENT_DETAIL="standard", RUNNER_TEMP=tmp,
                       REPORT_FAILED="false", REPORT_HEAD="abc123", CHANGED_FILES="1",
                       GITHUB_SERVER_URL="https://github.com", REPO="owner/repo", PR="5", GITHUB_RUN_ID="1")
            def run(**settings):
                subprocess.run(["bash", Path(__file__).with_name("comment.sh")],
                               env={**env, **settings}, check=True)
            run(CURRENT="newer")
            run(CURRENT="abc123", CHANGED_FILES="0")
            self.assertFalse((root / "posted").exists())
            run(CURRENT="abc123")
            run(CURRENT="abc123", EXISTING="123")
            self.assertEqual((root / "posted").read_text(), "POST\nPATCH\n")
            run(CURRENT="abc123", EXISTING="124", APP_SLUG="datum-cad-review")
            queries = (root / "queries").read_text().splitlines()
            self.assertIn("github-actions[bot]", queries[0])
            self.assertIn("datum-cad-review[bot]", queries[-1])
            self.assertNotIn("github-actions[bot]", queries[-1])

    def test_comment_with_an_earlier_name_is_updated(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "datum-report.json").write_text(json.dumps(report(file())))
            gh = root / "gh"
            # The filter of the script runs on real comments.
            gh.write_text("""#!/bin/bash
case "$2" in
  */pulls/*) echo abc123 ;;
  */comments) jq -r "$5" "$RUNNER_TEMP/comments" ;;
  -X) echo "$3 $4" >> "$RUNNER_TEMP/posted"; printf %s "${6#body=}" > "$RUNNER_TEMP/body" ;;
esac
""")
            gh.chmod(0o700)
            marker = "<!-- datum-revision-report -->"
            def said(number, body, login="github-actions[bot]"):
                return {"id": number, "user": {"login": login}, "body": body}
            for old in ("An earlier name", NAME):
                (root / "comments").write_text(json.dumps([said(1, f"**{old}** without the marker"), said(2, f"> {marker} quoted"),
                    said(3, marker + "\nby somebody else", "somebody"), said(4, f"{marker}\n<img src=x> **{old}** · 1 file"), said(5, "Later.")]))
                (root / "posted").unlink(missing_ok=True)
                subprocess.run(["bash", Path(__file__).with_name("comment.sh")], check=True, env=dict(
                    PATH=f"{tmp}:{os.environ['PATH']}", COMMENT_DETAIL="standard", RUNNER_TEMP=tmp, REPORT_FAILED="false", REPORT_HEAD="abc123",
                    CHANGED_FILES="1", GITHUB_SERVER_URL="https://github.com", REPO="owner/repo", PR="5", GITHUB_RUN_ID="1"))
                self.assertEqual((root / "posted").read_text(), "PATCH repos/owner/repo/issues/comments/4\n", old)
                body = (root / "body").read_text()
                self.assertTrue(body.startswith(marker + "\n") and f"**{NAME}** · 1 file" in body)


if __name__ == "__main__":
    unittest.main()
