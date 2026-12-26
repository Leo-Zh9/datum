---
name: compair
description: Compare two STEP CAD revisions or STEP files at two Git commits and interpret the Compair geometry report. Use for checking actual exported design changes, not for creating geometry or inferring changes from screenshots.
---

# Review STEP changes with Compair

Use the local `datum` CLI. Check that the executable and `datum-geom` worker are installed before starting, following [the local CLI guide](../../docs/integrations/step-cli.md) from the Compair checkout. If your host loads a copy of this skill, find that guide at `https://github.com/Leo-Zh9/compair/blob/main/docs/integrations/step-cli.md`.

1. Identify the two STEP files or the two Git commits and path(s) the user wants compared. Confirm which is older; use explicit paths or immutable commit IDs. Work in the intended Git repository for revision comparisons.
2. Use a private, writable output and cache directory. Do not send geometry or derived reports to a remote service by default. A local CLI report may contain part names and dimensions.
3. Run a bounded comparison:

   ```sh
   datum diff -time-limit 90s -format json /path/old.step /path/new.step
   datum git -time-limit 90s -format json BASE HEAD CAD/frame.step
   ```

   For a rename, pass the old and new paths after the two revisions. Replace all example arguments. Save stdout to a fresh file if a durable report is needed; check the exit status and parse the JSON before using it.

4. Report confirmed edit categories and affected parts using `counts` and `changes`; cite before/after values, fields and evidence when available. Inspect `matches` and warnings for uncertainty. Separate `geometry_inconclusive`, uncertain matches and incomplete checks from verified results. An empty report or exit 0 does not by itself prove unchanged geometry. Never fill in unavailable measurements.
5. A gate is opt-in: only supply `-fail-on` when the caller has specified a policy. Exit 1 indicates a selected category was found (with a report); 2 is usage or another comparison failure, 66 is a damaged file, and 124 indicates a read timeout. If a command fails, explain the failure instead of inventing a result; never reuse stale JSON.

The CLI here is for STEP files. For other supported formats use the browser or GitHub Action with their documented capabilities and limitations. Sampled shape comparisons may miss small edits. Do not claim exact results for a sampled comparison or say an unreviewed file passed. This skill does not upload, modify, publish or approve CAD revisions.
