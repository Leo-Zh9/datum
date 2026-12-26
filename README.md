# Compair

Compair shows what changed between two versions of a CAD file, in the browser or on a GitHub pull request.

[Compare files](https://compair-cad.vercel.app/compare/?files=1) · [See a review on a pull request](https://github.com/Leo-Zh9/compair/pull/6#issuecomment-7835386209) · [Documentation](docs/README.md)

![A changed Jubilee extruder in Compair](docs/screenshots/review.png)

## In the browser

Open [Compare files](https://compair-cad.vercel.app/compare/?files=1) and drop in the old and new file, or paste the link of a public pull request. Check the units for STL, OBJ and BREP. Your files stay on your device.

## On pull requests

Add this workflow as `.github/workflows/cad-review.yml` in a pull request (no draft, those are skipped). The first comment says how many of your files can be reviewed. After that, a pull request that changes a CAD file gets one comment that lists what changed. Do not make it a required check.

<details>
<summary>Show workflow</summary>

```yaml
name: CAD review
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
    paths:
      - ".github/workflows/cad-review.yml"
      - "**/*.[sS][tT][eE][pP]"
      - "**/*.[sS][tT][pP]"
      - "**/*.[sS][tT][lL]"
      - "**/*.[oO][bB][jJ]"
      - "**/*.3[mM][fF]"
      - "**/*.[iI][gG][sS]"
      - "**/*.[iI][gG][eE][sS]"
      - "**/*.[bB][rR][eE][pP]"
      - "**/*.[gG][lL][bB]"
      - "**/*.[gG][lL][tT][fF]"
      - "**/*.[dD][aA][eE]"
      - "**/*.[uU][rR][dD][fF]"
      - "**/*.[xX][aA][cC][rR][oO]"
      - "**/*.[dD][xX][fF]"
concurrency:
  group: cad-review-${{ github.event.pull_request.number }}
  cancel-in-progress: true
permissions:
  contents: read
  pull-requests: write
jobs:
  cad-review:
    if: github.event.pull_request.draft == false
    timeout-minutes: 60
    env:
      DATUM_TIME_LIMIT: 3300
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
          lfs: true
      - uses: Leo-Zh9/compair@4b6ad50d81c44a55578da7f9ff1c473b8c7dd954
```

</details>

Settings go below the last line:

```yaml
        with:
          unit: mm
          stl-dir: prints
```

STL and OBJ files are read as millimetres, unless you set `unit` to `cm`, `m` or `in`. With `stl-dir`, the job summary lists candidate prints by volume and surface area. Compare their surfaces to verify changes such as a moved hole. Pull requests from forks get only the job summary. In a private repository, runs use your Actions minutes. Lower `timeout-minutes` and `DATUM_TIME_LIMIT` to cap them. The [review guide](docs/github-review.md) has every setting.

## Formats

| Files | What is compared |
| --- | --- |
| STEP | Shape, placement, assembly and quantities |
| IGES, BREP, STL, OBJ, 3MF, GLB, glTF, DAE | Shape and placement of parts or meshes |
| URDF, expanded Xacro | Link and joint properties, not the meshes they refer to |
| Basic ASCII DXF | Lines, circles, arcs, ellipses, splines, polylines and blocks |

Export SolidWorks, Fusion and Onshape designs as STEP. The [format guide](docs/formats.md) lists the limits.

The Action compares STEP pairs with exact geometry checks. Other shapes, and all shapes in the browser, are sampled, which can miss small edits. A result can be inconclusive.

## Run locally

The [development guide](docs/development.md) covers the site, the command line and the STEP tools. See also [reports on real revisions](results/real/README.md) and [benchmarks](docs/benchmarks.md).

## License

The code is [MIT licensed](LICENSE). Sample CAD data keeps its GPL-3.0 or CC-BY-4.0 license, with source and attribution beside each sample. The browser loads occt-import-js and Open CASCADE (LGPL-2.1) as separate, unmodified files.
