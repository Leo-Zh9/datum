#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "$0")/../.." && pwd)"
datum="${DATUM:-$root/services/api/bin/datum}"
if [[ ! -x "$datum" ]]; then
  printf 'Build datum first (see docs/integrations/step-cli.md).\n' >&2
  exit 2
fi
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
export DATUM_CACHE="$work/cache"
base="$root/fixtures/controlled/c04_resize_rail/base.step"
head="$root/fixtures/controlled/c04_resize_rail/head.step"

"$datum" diff -time-limit 90s -format json "$base" "$head" > "$work/changed.json"
status=0
"$datum" diff -time-limit 90s -format json -fail-on geometry_modified "$base" "$head" > "$work/gated.json" || status=$?
if [[ "$status" != 1 ]]; then
  printf 'Expected geometry gate to exit 1, got %s\n' "$status" >&2
  exit 1
fi
"$datum" diff -time-limit 90s -format json -fail-on geometry_modified "$base" "$base" > "$work/identical.json"

python3 - "$work" <<'PY'
import json
import sys
from pathlib import Path

work = Path(sys.argv[1])
def read(name):
    return json.loads((work / name).read_text())

for name in ("changed.json", "gated.json"):
    report = read(name)
    assert report["counts"].get("geometry_modified", 0) > 0, name
    assert report["counts"].get("geometry_inconclusive", 0) == 0, name
    assert any(change["category"] == "geometry_modified"
               for change in (report["changes"] or [])), name

identical = read("identical.json")
assert identical["counts"].get("geometry_modified", 0) == 0
assert identical["counts"].get("geometry_inconclusive", 0) == 0
print("STEP smoke check passed: changed, policy gate, identical.")
PY
