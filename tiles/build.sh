#!/usr/bin/env bash
# M6 prototype: one archive per .osm.pbf extract in tiles/data/osm, built with tiles/SimProfile.java:
#   tiles/data/out/<region>.pmtiles plus its aerodrome, place, water profile and foundation indexes,
#   and tiles/data/out/index.json with the archives and their z14 coverage.
#   JAVA=<jdk21>/bin/java PLANETILER=<planetiler.jar> HEAP=8g tiles/build.sh [extra planetiler args]
# Defaults: the first JDK 21 under tiles/data/jdk, tiles/data/bin/planetiler.jar.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -z "${JAVA:-}" ]; then
  for j in tiles/data/jdk/jdk-21*/Contents/Home/bin/java tiles/data/jdk/jdk-21*/bin/java; do
    if [ -x "$j" ]; then JAVA=$j; break; fi
  done
fi
: "${JAVA:?no JDK 21 under tiles/data/jdk: set JAVA}"
PLANETILER=${PLANETILER:-tiles/data/bin/planetiler.jar}
OUT=tiles/data/out
mkdir -p "$OUT" tiles/data/tmp

archives=()
for pbf in tiles/data/osm/*.osm.pbf; do
  name=$(basename "$pbf" .osm.pbf)
  name=${name%-latest}
  "$JAVA" -Xmx${HEAP:-8g} -cp "$PLANETILER" tiles/SimProfile.java \
    --osm="$pbf" --output="$OUT/$name.pmtiles" --tmpdir=tiles/data/tmp \
    --minzoom=14 --maxzoom=14 "$@"
  node_modules/.bin/vite-node tiles/build-water-references.ts "$OUT/$name.pmtiles"
  node tiles/pack-pad-outlines.mjs "$OUT/$name.water.json" "$OUT/$name.footings.json"
  archives+=("$OUT/$name.pmtiles")
done
manifest=$(mktemp "$OUT/index.json.XXXXXX")
trap 'rm -f "$manifest"' EXIT
manifest_args=("${archives[@]}")
if [ -f "$OUT/index.json" ]; then manifest_args=(--settings "$OUT/index.json" "${archives[@]}"); fi
node_modules/.bin/vite-node tiles/build-manifest.ts "${manifest_args[@]}" > "$manifest"
mv "$manifest" "$OUT/index.json"
echo "Wrote $OUT/index.json"
