# Road Traffic Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Instanced cars drive along OSM roads, denser on higher road classes, with no per-frame CPU work.

**Architecture:** The OSM worker cuts every traffic-carrying way into pieces lying on the terrain faces and stores them (start xyz + d0, end xyz + d1, d = metres from the way's first node) in a per-chunk float texture. One instance per car slot carries (first piece, piece count, way length, lane offset, spacing, speed, seed, slot index, direction, glow). `CAR_VS` puts slot j on the lattice `s = n·S + v·t + phase`, finds its piece by binary search in the texture, and hides it when the piece is not in this tile. Whole ways give the same d and seed in neighbouring tiles, so cars cross tile borders.

**Tech Stack:** TypeScript, WebGL2 (RGBA32F `texelFetch`, instancing), vitest.

**Spec:** `docs/superpowers/specs/2026-11-21-road-traffic-design.md` (deviation: polyline texture instead of per-segment slots — fewer instances, same lattice).

## Global Constraints
- Right-hand traffic; `oneway` (incl. `-1`, roundabouts, motorways) via `isOnewayRoad`.
- No cars in tunnels, on service / track / pedestrian / living_street / raceway.
- Only `detail === 'full'` tiles with a TIN; drawn within the lamp range (1500 m).
- Cars do not cast shadows.

## Review Focus
- A way wholly outside the tile (in the fetch margin): no instances, no pieces.
- A way with zero-length segments or a single point: no NaN.
- A cached mesh without traffic fields: loads as "no traffic" (schema bump makes this moot).
- Long sessions: time wrapped (`TRAFFIC_TIME_WRAP_S`) so float precision holds.
- More pieces than one texture row: 2-D texel addressing.

---

### Task 1: `src/world/traffic.ts` (pure) + `tests/traffic.test.ts`
- [ ] `trafficFlow(tags): { spacing: number; speed: number } | undefined` — table by class.
- [ ] `trafficLanes(tags, width): { offset: number; dir: 1 | -1; speed: number }[]` — offset to the right of travel.
- [ ] `class TrafficBuilder { addWay(pieces: WayPiece[], length, tags, width, seed, glow): void; result(): { ways: Float32Array; cars: Float32Array } }`, `CAR_STRIDE = 10`, `WAY_PIECE_FLOATS = 8`.
- [ ] `CAR_GEOMETRY`, `CAR_VERTEX_FLOATS = 7`, `CAR_MESH`, `CAR_LIGHT_POINTS` (unit boxes with part ids; the shader sizes them per vehicle type).
- [ ] Tests: flow by class, lanes by oneway, slot range covers only the pieces given, no NaN, geometry sizes.

### Task 2: mesher + worker
- [ ] `osm-mesher`: `OsmMeshData.traffic`; for each whole way with `trafficFlow`, cut segments by TIN faces (sorted), feed `TrafficBuilder`.
- [ ] `osm.worker`: `trafficWays`, `trafficCars` buffers in the payload and cache; bump `OSM_MESH_SCHEMA`.
- [ ] Test in `tests/traffic.test.ts` through `buildOsmMesh` with a flat TIN if the existing tests have such a fixture; else builder-level only.

### Task 3: shader + renderer + manager
- [ ] `shaders.ts`: `CAR_VS` (TREE_VS's lighting, the lattice placement above, `gl_PointSize`).
- [ ] `renderer.ts`: `carProg`, `drawCars(vao, count, first, vertexCount, tex, offset, view, proj, camPos, sunDir, fogStart, fogEnd, pointSize)`; `TRAFFIC_UNIT = 7`.
- [ ] `osm-manager.ts`: texture + VAOs per chunk, dispose, draw within `TRAFFIC_DETAIL_M = 1500`; at night an extra POINTS pass for head and tail lights.

### Task 4: verify
- [ ] `npm run typecheck`, `npx vitest run tests/traffic.test.ts tests/osm-mesher.test.ts tests/shaders.test.ts`.
- [ ] Browser: cars visible and moving over a city by day and night; no GL errors in the console.
