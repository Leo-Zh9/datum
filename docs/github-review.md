# CAD review on GitHub

[See the live review](https://github.com/Leo-Zh9/compair/pull/6#issuecomment-7835386209) · [Copy the workflow](../README.md#on-pull-requests) · [Supported formats](formats.md)

The [first run](https://github.com/Leo-Zh9/compair/actions/runs/50253537196) on PR #6 found six changes in the robot arm. The [second run](https://github.com/Leo-Zh9/compair/actions/runs/50253632678) updated the same comment after a mounting hole was added. The 3.656 mm value measures the peak sampled surface difference. The hole diameter is 8 mm.

## Preview a pull request

Without the workflow, open [Compare files](https://compair-cad.vercel.app/compare/?files=1) and paste the link of a public pull request. It opens the same preview for up to three modified or renamed files, with STL, OBJ and BREP read in millimetres.

Choose **🔗 Preview in browser** to compare the revisions. It opens on one of the changes, or on the whole model when there are many. Switch files above the model. When several previews are available, select a filename in the table to open its comparison. The commit links under the filename in the viewer open the original and revised files on GitHub. Single-file, renamed and unpreviewed entries keep their source links. Below the filename, **before** opens the old revision on GitHub, at the commit that was compared. The filename opens the new one, or **after** does when the filename opens a preview. The line below the table names both commits. Use **Copy link** to share the current view or **Full GitHub report** to see exact STEP results.

Select a row or part to inspect it. Select it again, choose **Clear**, click empty space or press **Esc** to return to the visible assembly. Hidden parts and review decisions stay in place.

Large comparisons group shape and property edits, placements, and part counts. **Needs verification** separates uncertain matches from confirmed changes. **File details** contains metadata and assembly hierarchy edits. The report retains individual records for each placement and definition.

The Action includes up to three successfully compared public GitHub.com pairs that fit in the link, starting with files whose shape changed. The link fragment carries the repository, commit IDs, paths, settings, run and PR numbers. When files are left out, it also carries how many there are, and the page says so. The browser fetches only the selected pair from GitHub without credentials, also when a revision is in Git LFS. There is no model upload or preview server. The preview uses sampled geometry, so the exact STEP report can differ.

Private repositories use **Compare local files** instead. In the comment, open the filename and **before**, choose **Download raw file** on both pages, and drop the files on the compare page. This needs only your own access to the repository, and works for files in Git LFS. If GitHub cannot provide a file in Git LFS or the revisions are no longer public, download both files with your own access. File additions and deletions have one revision and appear in the report.

## Choose what appears on the pull request

On the [homepage](https://compair-cad.vercel.app/), open **GitHub setup** and choose a comment style. Add the downloaded file as `.github/workflows/cad-review.yml` in a pull request. The first comment [appears there](#the-first-comment). You can also edit the Action’s `with` section directly.

| Style | Input | Pull request |
| --- | --- | --- |
| Off | `comment: "false"` | Job summary and JSON only. Remove `pull-requests: write`. |
| Brief | `comment-detail: brief` | Counts, warnings, revision and report link |
| Standard (default) | `comment-detail: standard` | One table with up to 12 rows. Every changed file gets a row before any gets a second one, with shapes, positions and quantities before names and colours. Several renamed parts of one file are one row. When more changed, equal rows are joined and a line below counts what is left out, by kind. |
| Full | `comment-detail: full` | One table across all files, up to the comment size limit. |

Before and after values use the same units within each row. Values from a file keep every digit that changed. Values computed from a shape, such as positions, areas and volumes, have at most three decimals. Positions leave out trailing zeros. In every other row both sides have the same number of decimals. Bold numbers mark changed dimensions. Box dimensions use millimetres and `x` separators. XYZ positions use commas. Peak sampled difference measures the distance between revisions, so it appears beside the measurement name.

Each posted mode shows comparison failures, policy matches and inconclusive counts. An added or removed part is one row, with its quantity before and after. When one placement does not explain the whole difference in quantity, the placements and the quantity have their own rows. The JSON has a record for the part, for each placement and for the quantity. Open the workflow run for the job summary and JSON artifact. GitHub retains the artifact for 14 days.

### The first comment

A pull request that adds or changes the review workflow, and no file to review, gets an answer about the repository: how many files can be reviewed, by format, and how many CAD files cannot be read, such as SolidWorks parts. Below that is a real example, the review of an earlier commit that modified such files. Among the last five it is the latest one that shows a change, if the time and 100 MB from Git LFS are enough to find it. The example shows at most three files, is marked as an example and names its commit. The numbers follow the `paths` input. `fail-on` and `stl-dir` do not apply to the example, and one that cannot be compared or runs out of time is left out.

The workflow has to list its own path under `on.pull_request.paths`, as the supplied one does. When the same pull request later changes a CAD file, the review replaces this comment. In the JSON such a run has no files. Without permission to comment, the answer is in the job summary.

### What to print again

When STL, 3MF or OBJ files changed, the comment and the job summary start with a list by file name that you can paste into release notes. It needs no setting. **Brief** shows only the numbers.

- **Print again.** The shape changed, or bodies in the file came or went.
- **May have changed, check before printing.** No change was found, but the files are not proven to hold the same shape. The comparison measures samples and has a threshold, so it can miss a small hole in a thin sheet. Files that were not compared, inconclusive results and parts that moved or turned are here too.
- **Not compared, the run was stopped.** The review ended before these files.
- **New** and **Removed.** Files that this pull request adds or deletes.
- **Same shape.** Both files have the same bodies with exactly the same triangles. Every triangle is compared, none is sampled. In a 3MF everything else has to be equal as well, apart from dates and preview pictures. It includes files that were only renamed or moved to another folder.

A part that you save again from the same CAD program with the same settings normally lands in **Same shape**. After a round trip through another program, or through a slicer, it lands in **May have changed**, because the numbers are rounded differently or the settings differ.

Print settings such as colour or compensation are not compared. A 3MF in which only these changed lands in **May have changed**, without saying what is different.

All files are named, or a number says how many more there are. A long list of **Removed** or **Same shape** is only a number.

### The job summary

The summary of the workflow run starts with the Standard table and the preview link, whichever comment style you choose. The detailed report of every file follows below it. Nothing has to be posted for this, so it is also there for pull requests from forks, for workflows that may not comment and for runs without a pull request.

- **Forks.** The preview link opens for a public repository. GitHub serves the files of a fork's pull request through the repository that receives it.
- **Runs without a pull request.** The summary has no preview link, because the preview page needs a pull request number. File names link to the files on GitHub.
- **Names.** File names, part names and properties appear as plain text. They cannot add links, images or table cells.
- **Long reports.** GitHub shows at most 1 MiB. The detailed report is cut before that and says so. The JSON artifact has everything.

The Action compares the PR head with the commit where its branch left the target branch, including detected renames. This needs `fetch-depth: 0`. Set `base` to compare with another commit instead. It lists added and deleted files separately. STEP pairs use the exact pipeline. Other supported comparisons use Node. Each run installs only the tools it needs. GitHub runs the check on a runner. The browser viewer requires both original files.

## Keep builds independent

The supplied workflow skips drafts, starts when a matching PR is ready for review and cancels superseded runs per PR. It gives a job an hour, installation included, and a review 55 minutes of it, so that the comment appears before GitHub stops the job. Without `DATUM_TIME_LIMIT` a review ends after 220 seconds, because earlier versions of the workflow allowed five minutes ([more time](#give-a-review-more-time)). In a private repository, runs use your Actions minutes. Lower both numbers to cap them.

Leave the workflow out of required status checks and deployment dependencies. GitHub can leave path-filtered required checks pending. Only `fail-on` can turn the check red: when a change matches, or when something could not be compared and the policy could not be checked. A print check that was not finished never does. Without `fail-on` the check is green, and the comment says at the top how many files were not compared. A job stopped by GitHub can leave no report. None of this prevents merging when the workflow is optional.

On pull requests from the same repository, the Action updates its existing comment on each run. The Action checks the current PR head before posting. On forks and read-only workflows, read the [job summary](#the-job-summary) instead. Check the commit in the comment before relying on it. If all matching files disappear from the diff or a run is cancelled, GitHub may leave the earlier comment in place.

### Files that cannot be read

A file can be sound and still be outside the [supported formats](formats.md), such as a robot description with Xacro macros or a GLB with an animation. The comment and the job summary list it as **Not compared** with the reason and count it at the top. It is never counted as unchanged. In the JSON its `state` is `unsupported`, with the same `reason`. To leave such files out, use the `paths` input.

### When something takes too long

- **One part.** While others wait, its shape check gets a quarter of the time that is left for the file. When that is not enough, it is reported as inconclusive, and the report says that its shape check ran out of time. The other parts get their normal result. The list of parts to reprint names it as not known. An inconclusive part does not fail the check unless `fail-on` contains `geometry_inconclusive`.
- **One file.** Its comparison ends after 30 minutes for a pair of STEP files and after 10 minutes for the other formats. The report names it as not compared, with the reason. The same happens to a file that needs too much memory, and to one that brings the changes in all files together above 50,000. A file that takes more than 3 minutes is put aside while others wait, and tried again after them. With a short limit for the whole review it gets half of the time that is left instead, and no second try.
- **Many files.** They are compared from the smallest to the largest, and pairs that the Action found itself come last. Meshes, drawings and robot files run side by side, as many as the runner has processors and memory for. A pair of STEP files has the runner for itself.

A part that finishes in time gets the same result on a slow runner as on a fast one. Which parts finish can differ between runs.

### Give a review more time

When the time was not enough, the comment and the job summary say so near the top, also when the check is green. A workflow from an earlier version has five minutes and no `DATUM_TIME_LIMIT`. Change it to what the supplied workflow has now, because raising `timeout-minutes` alone changes nothing:

```yaml
    timeout-minutes: 60
    env:
      DATUM_TIME_LIMIT: 3300
```

`DATUM_TIME_LIMIT` is a number of seconds for the whole review. Leave at least 80 seconds, better five minutes, between it and the job limit for the installation and the report. 0 means no limit. When GitHub stops the job itself, there is no report at all. The limits for one part and one file stay.

## Custom author

By default GitHub posts as `github-actions[bot]`. To use a distinct name and logo, install a GitHub App you own. Existing comments keep their original author. After switching identities the new app posts its own comment and updates it on later pushes.

1. [Register a private GitHub App](https://github.com/settings/apps/new?name=Compair%20CAD%20Review&description=Review%20CAD%20changes%20on%20pull%20requests.&url=https%3A%2F%2Fcompair-cad.vercel.app%2F&public=false&webhook_active=false&pull_requests=write). Choose an available name. Leave webhooks off. Grant **Pull requests** read and write access. GitHub includes read-only metadata access.
2. Upload a square logo in the app settings. Install the app on the target repository only.
3. Under repository **Settings → Secrets and variables → Actions**, store the PEM private key as the secret `DATUM_APP_PRIVATE_KEY`. Save the app's Client ID as the variable `DATUM_APP_CLIENT_ID` after the key is in place. Never commit the key.
4. Copy the **Authenticate the review app** step and the `app-slug` and `github-token` inputs from [the workflow of this repository](../.github/workflows/cad-report.yml). The official GitHub action creates a short-lived installation token scoped to the current repository and revokes it at job completion.
5. Run a same-repository pull request review. The app slug determines the author. Remove the Client ID variable to return to the default author.

Keep the app key out of fork jobs. Use a trusted, pinned Action and avoid running PR scripts with access to secrets. The default workflow uses the built-in token when the app is unconfigured.

## Tune the comparison

- Use workflow `paths` to decide when GitHub starts a job. Use the Action’s `paths` input to restrict which files it inspects. It accepts Git pathspecs, one per line or separated by spaces. A line with spaces is read both as one path and as several, so `CAD files/` also selects a folder named `CAD`. Write `?` for a space in an exclusion, as in `:!old?parts/*`. Files in other formats are skipped, and the job summary says how many. A value that matches no file gives a warning.

  ```yaml
          with:
            paths: |
              CAD files/
              fixtures/*.step
  ```

- A file that moved to another folder and was exported again is compared with the old one when it kept its name, although Git lists it as deleted and added. When several changed files have that name, their folders have to show which one became which. For files stored with Git LFS, an equal size also counts, except for STL. The comment shows both paths. For a large move, allow [more time](#give-a-review-more-time). When there is no clear match, the files stay listed as deleted and added, and the job summary says why.
- Set `unit` for unitless files and `surface-threshold` for sampled comparisons. The defaults are millimetres and 0.15 mm. STL and OBJ files carry no unit, and robot meshes are often drawn in metres. Read as millimetres, an edit of 60 mm is then 0.06 mm and stays below the threshold. When the surfaces of two meshes differ by less than the threshold and nothing else was found, the report says so and gives the size of the model as read. Exact STEP checks ignore the sampled threshold.
- Leave `fail-on` empty for advisory use. A value such as `geometry_modified,removed` fails the check for those change categories. A difference in what was left out, such as a text in a drawing, or below the threshold is shown in the comment but matches no category. A successful run confirms the comparison completed. Engineering approval remains with the reviewer.

## Check prints against the STEP files

Many projects keep STL files for printing beside the STEP design. Set `stl-dir` to the folder that holds them:

```yaml
        with:
          stl-dir: prints
```

The summary lists candidate STL files for each changed STEP part. It separates changed prints, unchanged prints to verify, and prints whose size fits only the old revision.

- **When it runs.** Only for STEP files that the pull request modified or renamed. A pull request that changes nothing but STL files gets no print check.
- **Where it shows.** In the job summary. The comment only points to it.
- The check lists every STL within 2% of a part’s volume and 3% of its surface area. Use STL files in millimetres. A moved hole or a mirrored part can keep both measurements. Open the STL and revised STEP together in Compare files to inspect the surfaces before printing.

- **Time.** Prints are checked after every file was compared. A slow Git LFS store never stops a comparison.

When the folder holds no STL file in the new revision, when STL files cannot be read, or when the time runs out, the report says so. When the check of a file did not finish, the comment also names the file and the reason. None of this fails the check.

## The JSON report

Each changed file has an entry under `files` with its `state`:

| `state` | Meaning |
| --- | --- |
| `analyzed` | The files were compared. The result is in `report`. |
| `review_required` | The same, and a change matches `fail-on`. |
| `added`, `deleted` | There is only one revision. |
| `unsupported` | This kind of file cannot be read. `reason` says why. |
| `comparison_failed` | The comparison failed, or needed too much time or memory. `reason` says which. |
| `not_finished` | The run was stopped before this file. |

`printCheck` is there when the check of the prints was not finished, and says why. `previewable` is `false` for a file above 100 MB, which the preview page does not open. `timeLimitSeconds` is there when the limit of the review was not enough. `fileStatus` is the letter from Git. `R` without a number is a pair that the Action found itself. `baseCommit` is the commit where the branch left its target.

## Replace a script of your own

These inputs take over what such a script usually does:

- `paths` selects the files.
- `unit` sets the unit of files that carry none.
- `fail-on` fails the check for the changes you name.
- `stl-dir` lists the prints that changed and the STL files that disagree with their STEP file.

Both can run side by side. The Action writes only its own comment, job summary and JSON artifact. Remove the script once both agree on your files.

## What changes when you update

For workflows that pin `dbc9f4d` or an older commit. Inputs, their defaults, outputs and permissions are the same.

- **The repository is called `compair` now.** Write `Leo-Zh9/compair@` and the commit after `uses:`. GitHub does not forward the earlier name there, and the job fails with `repository not found`.
- **The first comment.** List the path of the workflow itself under `on.pull_request.paths`, or the pull request that updates it gets no comment.
- **Time.** A review stops after 220 seconds in total, and what was not finished is named. If your files are large or you raised `timeout-minutes`, set [both limits](#give-a-review-more-time) as the supplied workflow has them.
- **The check is green without `fail-on`,** also when a file could not be compared. The comment says so at the top. If you rely on a red check for that, set `fail-on`.
- **`fail-on`.** Some edits that were listed as `position_modified` are now `geometry_modified`, and a file with a single part now lists its move. If you name only one of the two, check whether you want both. A renamed joint of a robot is `metadata_changed` now, and no longer `removed` and `added`.
- **`paths` with several lines.** Every line counts now. Before, only the first one did. Remove the lines that you do not want.
- **Scripts that read [the JSON](#the-json-report).** `baseCommit` is the commit where the branch left its target. The states `unsupported` and `not_finished` are new, and so are `reason`, `printCheck` and `timeLimitSeconds`. `changed-files` counts a moved file once and leaves out files that cannot be read. A newer commit had the state `not_compared`, which is `comparison_failed` now.
- **Git LFS.** The address of the LFS server comes from the target branch. Merge a new address in `.lfsconfig` before the files that need it.
- **glTF.** A file with an unknown extension is listed as **Not compared**. Export it without that extension.

From `ee09b75`, the inputs, outputs, file names and categories are the same. Some results are different:

- **The table.** Every changed file has a row, and changed shapes come before names. Before, only three files had rows.
- **Drawings.** An outline with several edits is one `property_changed`. A drawing that moved as a whole is said once and matches no category, so `fail-on: property_changed` no longer stops it.
- **Robots.** A renamed joint is `metadata_changed`, and no longer `removed` and `added`.
- **3MF and older drawings.** Slicer projects and drawings in an older code page were not compared before. Now their changes count for `fail-on` too.
- **STEP files with rounded numbers.** A part that differs by no more than the rounding is `geometry_inconclusive`, and no longer `geometry_modified`.

## Remove the review

Delete `.github/workflows/cad-review.yml` from every branch that receives pull requests. GitHub runs the workflow from the merge of a pull request with its target branch.

- If you made the check required, first remove it from the branch protection rule or ruleset. Otherwise pull requests wait for a check that never starts.
- Earlier comments stay until you delete them.
- JSON reports expire 14 days after their run.
- If you set up a [custom author](#custom-author), also uninstall and delete the GitHub App, and delete the secret `DATUM_APP_PRIVATE_KEY` and the variable `DATUM_APP_CLIENT_ID`.

## Proposed extensions

The current comment describes the entire pull request. A future comparison against the previous successful run could distinguish new findings from those already reviewed. That requires stable evidence across revisions, file hashes and matching settings. An absent finding alone cannot establish approval.

| Priority | Expansion | Review task it helps | Existing foundation | Boundary |
| --- | --- | --- | --- | --- |
| 1 | Follow-up reports on a pull request | Find what changed since the previous review | One comment and structured JSON reports | No automatic carry-over of acceptance |
| 2 | Release-to-release report | Summarize the engineering changes that ship | Explicit base/head inputs and JSON/Markdown output | A reusable workflow with the same report |
| 3 | Robot descriptions with their mesh revisions | Review physical properties and shape changes together | URDF property comparison and model readers | Resolve repository-local assets without executing raw Xacro |
| Later | One vendor export connector | Reduce repeated manual export work | Existing neutral-format readers | Pick a vendor from repeated customer requests |

The second can begin as a workflow example. The third needs dependency tracking and reliable mapping between links and mesh files, so it carries more implementation work.

## Keep the interface small

Use one report, one geometry viewer and GitHub's existing review controls. GitHub already provides rerun controls. Add slash commands only if repeated use exposes a task those controls cannot handle.

A general chat bot, issue tracker, simulation platform, CAD editor, procurement system or broad PLM service would add separate workflows. Revisit them only if a recurring engineering-review task requires them.

A dedicated GitHub App may eventually simplify installation and permission management. It adds authentication, webhook processing, installation state and a service to operate. Measure Action setup friction before taking that on.

## Validation

Test the comment with hardware and robotics teams already reviewing versioned files. Measure time to locate the affected part, review completion time, false alarms, repeated findings and setup failures. Ask reviewers whether the report changed a merge or build decision.

Proceed when follow-up reports reduce repeated inspection and the links lead reviewers to useful evidence. Public repositories demonstrate workflows, but do not establish willingness to pay or private-team adoption.

## GitHub references

- [Workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax) covers path filters, skipped checks and concurrency.
- [Issue comment API](https://docs.github.com/en/rest/issues/comments) supports updating the existing report comment.
- [Check run API](https://docs.github.com/en/rest/checks/runs) describes richer checks and permissions. A composite Action can keep using its workflow status and summary first.
- [Reusing workflows](https://docs.github.com/en/actions/sharing-automations/reusing-workflows) supports release and repository-specific recipes.
- [GitHub Actions security](https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions) covers token permissions and untrusted workflow input. Preserve the current fork boundary as the integration grows.
