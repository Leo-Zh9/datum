# Contributing to Compair

The purpose of Compair is to show what changed between two revisions. Reports of changes that are missed, changes that are wrongly reported, files that cannot be opened and comparisons that fail to finish are useful contributions. You do not need to know how the geometry engine works to report one.

## Report a comparison problem

Search the [open issues](https://github.com/Leo-Zh9/compair/issues) first. Check the [format guide](formats.md) for what is compared and what is left out. A known limitation can still be worth improving. If the same problem occurs with a different exporter or type of geometry, add that evidence to the existing issue.

Copy the following into a new issue. Fill in what you know; an incomplete report is better than none.

```text
Comparison: browser / command line / GitHub Action
Version: commit, Action ref or site URL and date
Environment: OS, browser and version (or runtime)
Old file and new file: attachments or public links, with revision IDs
Format and exporter: including exporter version and settings
Units: old and new
Comparison threshold: value and unit, if applicable
Steps: from opening the files to seeing the result
Expected: which entity or part changed, and by how much
Actual: comparison result, warning or failure
Evidence: measurements from the source CAD tool, JSON report or screenshot
Data license: license and source of the files, or permission to redistribute
```

Keep both revisions in the order used for the comparison. For an apparent false positive, say what should be unchanged and whether the files were exported or tessellated differently. For an apparent false negative, name the feature and its measured change. For a timeout or crash, include approximate file sizes, elapsed time, and the last state you saw. Include relevant warnings even if the comparison says there are no changes.

Some details that help with particular formats:

- STEP and IGES: say whether the affected geometry is a solid, loose surfaces or an assembly; for STEP, distinguish the browser from the exact STEP Action or CLI.
- STL and OBJ: report mesh resolution or tessellation settings, units and whether the geometry is closed.
- 3MF: identify the plate, build item or nested component, and whether the item was enabled for printing.
- GLB, glTF and DAE: identify the node, transform or mesh, and any relevant animation or export settings.
- DXF: name the entity type, layer, relevant block and entity handle if known.
- URDF and expanded Xacro: identify the link, joint or property; state whether the macros were expanded and whether an external mesh changed.

### Make a small example

A pair of uncomplicated models is easier to diagnose than a complete assembly. For example, make a plate with a round hole and export it twice, moving the hole by a known distance in the second file. Keep the export settings, origin and units the same unless those are the variables being tested. An otherwise unchanged pair exported with different settings can also be useful.

Include the expected answer separately from Compair's output, based on the source geometry, a CAD tool measurement or another independent check. A little more detail in the file pair is useful if reducing it further makes the problem disappear.

Files opened locally in the browser are not uploaded to Compair. Posting an issue, attachment, report or screenshot to this public repository is different. Do not post confidential or employer-owned CAD, customer geometry, private repository URLs, credentials or other private information. CAD files can contain names and other metadata, and reports can contain part names and dimensions. Make a synthetic example and inspect it before sharing. If you cannot share the files, describe the problem without them.

Only submit files and code you have permission to redistribute. The code is [MIT licensed](../LICENSE). Existing sample data retains its upstream license; do not assume that a file published on the internet is free to add here. For third-party data include the original URL, revision, author, license and required attribution.

## Start with a small change

- Reproduce an existing issue and add the missing measurements, exporter details or a small file pair.
- Clarify a format limit or an installation step that caused confusion.
- Add a regression test for a confirmed failure.
- Improve a comparison result, warning or interaction that makes a change easier to understand.

For larger changes, describe the problem in an issue before starting a pull request. Keep changes focused on comparison and review.

## Run the project

Fork the repository, clone your fork and create a branch from the current `main`. The browser reviewer does not require the full server stack. Use Node 24, then from the repository root:

```sh
cd site
npm ci
npm run dev
```

Open <http://localhost:3000> and try the affected workflow with both revisions. In another terminal, from `site/`:

```sh
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

For the browser test, keep the site running. See the [development guide](development.md) for how to use another URL and for the exact STEP pipeline, full workbench and benchmark setup.

To reproduce a comparison through the same engine as the browser, from `site/`:

```sh
node scripts/review.mjs public/examples/arm-v1.urdf public/examples/arm-v2.urdf
```

Use your own two files in place of the examples. For example, with two files measured in millimeters:

```sh
DATUM_BASE_UNIT=mm DATUM_HEAD_UNIT=mm DATUM_THRESHOLD=0.15 node scripts/review.mjs old.stl new.stl
```

This command does not exercise browser rendering or UI state. For exact STEP changes, use the `datum diff` entry point and `make test` after setting up the Go and Python dependencies, as described in [development](development.md).

## Pull requests

- Open a pull request against `main`. Link the related issue; say what was wrong, what changed and which formats or paths are affected.
- Include a test that would fail without the fix where practical. Keep the expected result independent of the code being changed. A no-change pair or an unrelated changed pair can help catch regressions.
- Match the conventions of nearby code. Keep unrelated formatting, dependencies and generated output out of the change. Do not change the evaluation answers, suppress failures or weaken the checks to get a passing result.
- List the commands run, their results and checks that could not be run. For visual or interaction changes, show the workflow before and after using shareable sample data.
- Wait for review and the repository's Checks and Pull request guard. If a change needs to touch a protected file, describe the need to the maintainer first. Do not work around those checks.

Discuss observations and evidence rather than people. Be respectful when results differ between export tools, operating systems or CAD workflows.
