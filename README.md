# sim-unlimited

<picture>
  <source srcset="docs/icon-xdr.png" media="(dynamic-range: high)" />
  <img src="public/icon.svg" width="128" height="128" alt="sim-unlimited icon: a fighter climbing across a setting sun over the sea" />
</picture>

A browser flight simulator whose world is the real Earth, built on the fly from OpenStreetMap data and
an elevation model. At departure, the simulator loads the nine detailed tiles around the aircraft.
During flight, tiles stream in and out without interrupting the simulation.

The early-90s flight sim look comes from flat-shaded polygons, atmospheric haze and a vector HUD. It renders at the screen's native resolution on a custom WebGL2 engine (no Three.js).

Aircraft: Cessna 150, P-51D Mustang, Learjet 60, ATR 42-600, F-16, Su-27, F-117, An-225. Also: an autopilot with autoland, NAV/ADF
radios, time of day with sun, moon and stars, real or preset weather (clouds, rain, snow,
thunderstorms).

On an HDR screen (XDR on Apple displays) the simulator renders in extended range: the sun, aircraft
lights, exhaust flames and city lights shine brighter than white. It is on by default (Settings → XDR)
and falls back to SDR when the browser lacks HDR canvas support or the screen is not in HDR mode;
the setting then says which.

## Requirements

- A desktop browser with WebGL2 (recent Chrome, Edge, Firefox or Safari)
- Node.js 20+ and npm

## Running

```bash
npm install
```

```bash
VITE_OSM_SOURCE=overpass npm run dev
```

Then open http://localhost:5173.

### Departure screen

The runway search has its own progress step. Once the start point is fixed, the 3×3 grid
tracks the departure tile and its eight neighbours, north up. The counters record the first
OSM and terrain upload for each tile and keep that progress during rebuilds.
The simulator waits for matching terrain, collision
surfaces and a rendered cockpit frame before revealing the world. If the selected archives
lack OSM coverage, retry after updating them or choose a new departure.

### Where the map data comes from

`VITE_OSM_SOURCE` picks the OpenStreetMap source:

| Value | Source |
|---|---|
| `pmtiles` (default) | Locally built PMTiles archives served by the dev server from `tiles/data/out` (see below) |
| `overpass` | The public [Overpass API](https://overpass-api.de), through a dev-server proxy |
| `osm-api` | The OSM API 0.6, near tiles only |
| `auto` | Overpass first, the OSM API when Overpass is unreachable |

The public Overpass and OSM API servers are shared community resources with usage limits. Use them
for light development only, and point `OVERPASS_TARGET` at your own Overpass instance for anything heavier.

`VITE_PMTILES_URL` accepts a manifest URL or a comma-separated list of archive URLs. For example,
with a local `austria.pmtiles` and its aerodrome index, run
`VITE_PMTILES_URL=/tiles/austria.pmtiles npm run dev` to inspect Innsbruck.

See [hardcoded structures](docs/hardcoded-structures.md) for landmark geometry with site-specific parameters.

### Building your own tiles

`tiles/build.sh` turns `.osm.pbf` extracts (for example from [Geofabrik](https://download.geofabrik.de))
into PMTiles with [Planetiler](https://github.com/onthegomap/planetiler) and `tiles/SimProfile.java`.
It needs JDK 21, `planetiler.jar` and Node.js. Put the extracts in `tiles/data/osm/`, then run:

```bash
JAVA=/path/to/jdk21/bin/java PLANETILER=/path/to/planetiler.jar tiles/build.sh
```

Output goes to `tiles/data/out/` (git-ignored), which `npm run dev` serves at `/tiles`.
The manifest records the z14 tiles present in each archive and lists archives in priority order.
To generate this index for existing archives, pass their paths in that order to
`node_modules/.bin/vite-node tiles/build-manifest.ts` and save the output as `tiles/data/out/index.json`.

Each entry in `archives` can include an optional `roadRules` object. For example, a Turkish
archive uses the following settings alongside `url`, `bounds` and `z14`.

```json
{
  "roadRules": {
    "pedestrianPhase": "exclusive",
    "markingColor": "white",
    "zebraColor": "white-yellow",
    "minorRoadSign": "stop",
    "priorityRoadSigns": false
  }
}
```

| Field | Effect when set |
|---|---|
| `pedestrianPhase` | `exclusive` gives all crossings a shared green while vehicles wait. `parallel` pairs each walk with traffic along the walk direction. Standalone crossings and walks without a suitable vehicle phase keep a separate green. |
| `markingColor` | `white` or `yellow` for road lines, turn arrows and the default zebra colour. |
| `zebraColor` | Overrides the stripe colour with `white`, `yellow` or `white-yellow`. Russian and Turkish archives use `white-yellow` for alternating stripes while lines and arrows stay white. |
| `minorRoadSign` | `giveWay` or `stop` on secondary approaches. Mapped stop and give-way nodes take precedence. |
| `priorityRoadSigns` | `true` or `false` to show or omit inferred priority diamonds on the through road. |

The first archive supplying a tile determines its rules. Omitted fields keep the original
behaviour, including alternating zebra stripes when no colour is set. Direct archive URLs
and legacy lists use those defaults. Reload after editing the manifest to refresh cached tiles.

[`tiles/road-rules.ts`](tiles/road-rules.ts) supplies build defaults for Russian federal districts,
Turkey and US extracts (`us`, `usa`, `united-states` or those prefixes followed by a hyphen).
Only the marking colour is set for US extracts. To retain custom rules when regenerating
the index, pass `--settings path/to/previous-index.json` before the archive paths and write
to a separate file. Both `tiles/build.sh` and `tiles/publish.sh` preserve local settings
for matching archive filenames.

Rebuild older archives with the current profile to include subway and tram tracks, railway
electrification, mapped railway signals and switches, station sites, platforms, and level
crossings. With older archives the simulator can still place inferred signals at turnouts visible
in the track geometry. The Overpass and OSM API sources use the infrastructure tags directly.

Station buildings follow mapped footprints. A station or halt mapped without a building can get
a small station house or shelter. Platforms follow their mapped outlines and take their boarding
height from nearby tracks and platform tags. Level crossings show decking, warning signs, signal
heads and open barriers according to the mapped equipment.

Living hedges (`barrier=hedge`) are included in newly built archives. They follow the mapped line,
use its tagged height and width, and leave gaps at mapped gates. An entrance (`barrier=entrance`)
cuts an open gap in any supported linear barrier. Its `width` defaults to 1.25 m.
The current profile also includes pedestrian wicket gates and toll booths. Toll plazas use the
mapped lanes and reuse existing building and canopy footprints.

Wind turbines also require archives built with the current profile. To try the Aliağa wind farm
with live OpenStreetMap data, run `VITE_OSM_SOURCE=osm-api npm run dev` and open
[the low-altitude flight over Aliağa](http://localhost:5173/?wind=290,9#38.815,27.007778,175,325,c150,2026-06-21T09:00:00Z,,,clear).

Public Christmas trees (`xmas:feature=tree`) have coloured lights and use their mapped height
when available. They appear with live OSM data or with PMTiles rebuilt using the current profile.

The Dutch tulip fields use the 2025 parcel boundaries from the
[PDOK/RVO crop register](https://www.pdok.nl/-/brp-gewaspercelen-2025-definitief) (public domain).
The game generates the direction and colours of the beds for each parcel and brings them into bloom
in April. Try [a spring flight over Lisse](http://localhost:5173/#52.25470,4.53200,245,12,c150,2025-04-21T10:20:00Z,,,clear)
or [the same area in the relief inspector](http://localhost:5173/relief.html?fly=52.2547,4.532,245,12,-19&at=2025-04-21T10:20:00Z&weather=clear).
Place `netherlands.pmtiles` in `tiles/data/out` and include it in the local manifest for the
surrounding OpenStreetMap roads, buildings and waterways.
The flower layer ships with the game. To regenerate it, install Shapely in a Python environment
and run `python3 tiles/build-tulip-fields.py`.

Rebuilding also generates `<region>.water.json` with the complete shorelines of eligible lakes, ponds
and reservoirs. The simulator uses this index to flatten their surface across detail tiles and at z13.
The same build writes `<region>.footings.json` with IDs and complete outlines for eligible large
ground-level buildings. Building attributes come from PMTiles. Their terrain and parts share a
foundation height sampled outside the walls.
The build also creates `.water.pack` and `.footings.pack` so the browser can fetch nearby outlines
with byte ranges. To add these files to an existing local build, run:

```bash
node tiles/pack-pad-outlines.mjs tiles/data/out/*.water.json tiles/data/out/*.footings.json
```

### Publishing tiles

`tiles/publish.sh [region ...]` uploads archives from `tiles/data/out/` (all of them by default) to S3 as a
numbered build: `tiles/<N>/` with each `<region>.pmtiles`, `<region>.aerodromes.json` and an `index.json`.
`N` is one more than the highest build already in the bucket, so a published build never changes and is
served as immutable. `BUCKET` and `PUBLIC_URL` (where the bucket is publicly read) are required; the
`aws` CLI takes credentials, region and endpoint the usual way (`AWS_PROFILE`, `AWS_REGION`,
`AWS_ENDPOINT_URL`). Progress goes to stderr: a `[k/n]` line per file with the bytes sent so far, and on a
terminal the `aws` CLI's own counter while each file uploads. The script prints the manifest URL to build
the client with:

```bash
BUCKET=my-sim-tiles PUBLIC_URL=https://my-sim-tiles.s3.eu-central-1.amazonaws.com \
  AWS_REGION=eu-central-1 tiles/publish.sh israel-and-palestine
```

```bash
VITE_PMTILES_URL=https://my-sim-tiles.s3.eu-central-1.amazonaws.com/tiles/1/index.json npm run build
```

The bucket must allow public reads of `tiles/*`, answer single `Range` requests with 206, and have a CORS
rule that allows `GET` with the `Range` header from the site's origin.

### Collecting telemetry

On Nginx 1.11.8 or newer, include
[`report-http.conf`](docs/nginx/report-http.conf) in `http {}` before the receiving virtual host.
Include [`report-location.conf`](docs/nginx/report-location.conf) inside that HTTPS `server {}`.
The same Nginx instance answers the proxied request on `127.0.0.1:18083`. If the port is in use,
choose a free port in both files. Create the log directory if needed, run `nginx -t`, and reload Nginx.

Set `VITE_REPORT_URL=/sim-report` when building the simulator on `nanodesu.ru`. The GitHub Pages
workflow defaults to `https://nanodesu.ru/sim-report`, with `VITE_REPORT_URL` as a repository variable
override. The location allows the cross-origin response to be read from `https://foxhind.github.io`.
The current client sends a JSON array as `text/plain`.

For nonempty UTF-8 POSTs of up to 64 KiB, Nginx responds with `204` and appends one line to
`/var/log/nginx/sim-report.log`. Each line contains `received_at` and `body`, with the original payload
stored as a JSON string. Nginx checks the UTF-8 encoding. The following command parses the arrays
and extracts their event objects:

```bash
jq -c '.body | fromjson? | arrays | .[] | objects' /var/log/nginx/sim-report.log
```

With consent, performance, crash and error events during flight include a `flight` snapshot.
It records the aircraft's coordinates, MSL altitude, speed over ground, true airspeed, heading,
track, configuration, simulation time, weather preset and the rendered camera's pose. Positions
use degrees and metres, speeds use m/s, and camera angles use degrees.

Open an event's `replay` path on the local dev server to inspect the view in Relief. The inspector
restores the camera, time and weather preset and shows the stationary aircraft for exterior flight
views. Live weather, traffic and other animated scenery can differ from the captured frame.

```bash
jq -r '.body | fromjson? | arrays | .[] | .replay // empty | "http://localhost:5173/\(.)"' /var/log/nginx/sim-report.log
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with the simulator and the dev tools |
| `npm run build` | Typecheck and production build into `dist/` |
| `npm run typecheck` | TypeScript check only |
| `npm test` | Vitest suite; the time budgets (`tests/perf.test.ts`) run on their own after the rest |

### Inspecting terrain

Open [the tile inspector](inspector.html) in the dev server. A link such as
`inspector.html#14/8710/5744` opens a detail tile in Innsbruck. The default game mode uses the
terrain worker’s inputs, surface builder and face colours. On the map, Shift-drag a line to compare
the source DEM, prepared lattice and final surface along the same profile.

The source label shows whether OSM contributed to the tile. At z14 the inspector requests detail
data from the configured source on a cache miss. At z12–13 it uses locally cached OSM when available.
The 3D selector shows the far terrain mesh, the shadow mesh and, on detail tiles with OSM, the full
and medium OSM surface indices. The triangle count belongs to the selected 3D mesh. The profile
continues to sample the full terrain surface. Switch to the DEM / Landsat experiment to edit contour
settings or fit a mesh to imagery.

Use [the relief inspector](relief.html) to see neighbouring tiles with the simulator’s renderer,
lighting and distance-based LOD. Other dev tools include `areas.html` (area styles) and `rim.html`
(rim lighting).

### Environmental audio

Click or press a key to start procedural stereo audio. In Relief, **Звуки окружения** toggles it
and remembers the setting. The simulator uses its sound setting. Try a
[rainy approach to Innsbruck](http://localhost:5173/relief.html?fly=47.2616,11.357,615,260,-10&weather=rain)
and switch to live weather for local wind. Grass and trees rustle with the wind and fall silent
in calm air. Near buildings, the same wind heard aloft gets slightly louder towards the city.
Only trees rustle there.

The listener follows the camera, using the centre and reference altitude in the orthographic view.
In the simulator, individual raindrop impacts fade out at liftoff in every view and return
on landing. The cockpit reduces rain volume by 6 dB.
In daylight, birds call in woodland and near its edges. Each phrase comes from a randomly
chosen spot near trees and stays there as the camera moves. Rain and strong wind quiet the birds.
Every moving vehicle within 80 m contributes to a stereo traffic bed. The six strongest
passes also have individual engines, rolling rumble and tyre hiss with Doppler shift.
The sound is synthesised in Web Audio, with the balance of the noise bands tuned against
[a night highway recording](https://www.youtube.com/watch?v=xj7pikLz8QE&t=1940s).
Passenger cars have four engine sounds, box vans and tractor units have two each.
Tyre noise fades out at a stop and overtakes the engine as speed rises. Heavy vehicles
keep a more prominent engine sound at city speeds.
Grass, wind in the trees, the city’s contribution and passing traffic fade with height. At 500 m above ground
only wind and weather remain in the environmental mix. The player's aircraft and warnings are separate.

## Controls

| Keys | Action |
|---|---|
| Arrows | Stick |
| A / Z | Throttle |
| Q / E | Rudder |
| G, F, B, X | Gear, flaps, brakes, speed brake |
| F1–F6 | Cameras |
| P, U, L | Autopilot, NAV/HDG, autoland |
| K | Map |
| C | Next camera |
| Esc | Pause menu |

Keys can be rebound in Settings.

**Touch screens.** On a phone or tablet the sim shows its own controls while flying: a stick
under the left thumb (it centres where the finger goes down; pull it down to raise the nose), a
throttle lever under the right thumb (slide it), rudder beside the lever and the buttons for gear,
flaps, brakes, speed brake, autopilot, autoland, camera, map, HUD mode and pause. A swipe elsewhere
looks around in the outside views, a pinch zooms. Held sideways the controls stand at the sides;
held upright they take a band across the bottom and the view's centre rises above it. The HUD keeps
clear of the notch and the home bar. Settings › Touch controls: auto (on a touch screen until a key
or a gamepad is used), on, off.

**Graphics.** The game's Settings menu and the Relief inspector's graphics panel share saved
choices for detail range, shadows, complex clouds, road traffic density and forest density.
Device defaults reduce the range, turn off cast shadows, use faceted clouds, and halve road traffic
and forest density on devices with four logical cores or fewer or at most 2 GiB of reported video
memory. Where the browser hides video memory, reported system memory at or below 4 GiB can also
select those defaults. Touch controls have their own setting.

The five manual detail ranges are 1, 2.5, 4, 5.5 and 7 km. Shorter ranges also bring the transitions
between tree models closer to the camera. Distant trees use four faces from their low-poly silhouettes,
retaining their placement and face normals. Christmas trees keep their lights on the distant crown.
Trees thin out gradually toward the edge of the loaded area. Distant building silhouettes still
cast and receive shadows, which fade continuously near the edge of the shadow map.
The shortest setting draws nearby lamp posts, traffic lights, masts and power pylons as lines.
Auto also shortens ranges in dense cities, with hysteresis. Above 120 m AGL that city mode simplifies
ground shading and small props, skips the extra offscreen reflection pass and reuses nearby shadow
maps for up to 32 ms.

The daytime city view keeps actual roof outlines and courtyards through the first blocks.
It then draws oriented volumes with pitched or flat roofs. Large irregular footprints can
use up to six sections to keep courtyards and gaps between wings open. Procedural windows
use the facade's occupied floors, spacing and glass tint. The shader filters rows and columns
separately as they shrink below a pixel. Only distant tiles (at least 3.6 km) can switch to
vertical facades near the horizon or horizontal roofs viewed steeply from above. Both planes
retain lighting from the building's orientation.

**Gamepads and joysticks.** A gamepad the browser knows (Xbox, PlayStation): left stick pitch and
roll (pull back to climb), right stick rudder, RT/LT throttle, A brakes, B speed brake, X gear,
Y flaps, LB/RB rudder, Back map size, Start pause, L3 autopilot, R3 HUD mode, D-pad camera /
cockpit / autoland / NAV-HDG. A joystick or HOTAS flies on its X/Y axes at once; its twist and
throttle lever are assigned in Settings › Gamepad (tap the axis, move it); every axis can be
reversed and every button rebound there.

## Measuring rendering in flight

Run `npm run dev` and open [central Moscow](http://localhost:5173/#55.746,37.62,340,0,c150,2026-06-21T10:00:00Z,,,clear)
with Auto detail at 1440 × 813 drawing buffer pixels. To keep the aircraft at the start,
run the first command in the browser console while loading. Wait for flight and the nearby
scenery to load before running the benchmarks.

```js
const { rimLab } = await import('/src/engine/rim.ts')
rimLab.frozen = true

const { benchmark } = await import('/tools/render-benchmark.mjs')
await benchmark({ moving: false })
await benchmark()
rimLab.frozen = false
```

The benchmark levels the view north and counts frames submitted by the renderer over five
seconds after a one-second warm-up. The moving run advances 51 m/s with a slow yaw sweep.
It restores the flight state afterward. Compare mean and p95 intervals against 8.33 ms for
120 FPS. Browser refresh limits apply. These counts measure rendering throughput and do
not measure physical display presentation or tile generation time.

## Repository layout

```
src/engine   WebGL2 renderer, shaders, font, input
src/flight   Flight model, aircraft, autopilot, HUD, audio
src/world    Terrain, OSM meshing, sky, weather, tile streaming
src/workers  Web workers for terrain and OSM tiles
src/ui       Menus, settings, i18n (EN/RU/UK), minimap
src/tools    Dev inspectors
tools/       Blender build/rig scripts for the aircraft, data generators
tiles/       PMTiles build profile and script
assets/      Aircraft .blend sources, Unscii font
public/      App icon: icon.svg is the source, the PNGs are rendered from it
docs/        Design spec (TZ.md, in Russian), design notes, the README's XDR icon
tests/       Vitest tests and fixtures
```

## Data and credits

At runtime the simulator uses these third-party services and data. Their attributions are also
shown in the app.

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, available under the
  [ODbL](https://opendatacommons.org/licenses/odbl/). The test fixtures in `tests/fixtures/` are extracts
  of OSM data under the same licence.
- Elevation comes from the [Mapterhorn](https://mapterhorn.com) planet layer (z0–z12, Terrarium WebP).
  On z12 tiles with less than 100 m of relief, the simulator compares mean elevations of 32×32 pixel
  blocks. It damps 90% of deviations from the tile mean if block means span at most 25 m in every
  2×2 neighbourhood and 50 m across the tile. Damping falls to zero when either span reaches 40 m
  or 80 m respectively, and fades out at tile edges. [Source licences](https://mapterhorn.com/attribution).
- Distant map: [OpenFreeMap](https://openfreemap.org), © [OpenMapTiles](https://openmaptiles.org).
- Weather: [Open-Meteo.com](https://open-meteo.com), CC BY 4.0.
- Dry terrain colours use the [Köppen–Geiger maps by Beck et al. (2023)](https://doi.org/10.1038/s41597-023-02549-6),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). To regenerate the bundled dry-zone
  spans from classes 4–10 (desert, steppe and dry summer) of the 1991–2020 half-degree grid, run
  `python3 tools/build-aridity.py koppen_geiger_tif.zip` with Pillow and the
  [GeoTIFF archive](https://doi.org/10.6084/m9.figshare.21789074).
- Star catalog: generated from [d3-celestial](https://github.com/ofrohn/d3-celestial) (BSD-3-Clause),
  Hipparcos data.
- Font: [Unscii](http://viznut.fi/unscii/) 16 by viznut (public domain), with a patch adding Ukrainian glyphs.

The aircraft models are original low-poly models built from the scripts in `tools/`. They are not
affiliated with or endorsed by any aircraft manufacturer.

## License

Code: [MIT](LICENSE). Data from the sources above keeps its own licence.
