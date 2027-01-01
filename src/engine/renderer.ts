import type { DetailDraw, DetailDraws } from './tree-batch';
import { texturedRange, TREE_ATLAS_LAYERS, TREE_DETAIL, TREE_LOD } from './tree-detail';
import { treeTexturePixels } from './tree-texture';
import { type mat3, mat4, vec3, vec4 } from 'gl-matrix';
import { CloudMirrorView, WaterTarget, WaterView } from './water-view';
import { installUniformCache } from './uniform-cache';
import { isIndexed } from './indexed';
import { createProgram, must, uniformMap, type Uniforms } from './gl';
import { BLEND_MODES, FAR_WINDOWS, LUT_ENTRIES, WINDOWS, type LightUniforms } from './palette';
import { NO_RIM, type RimFrame } from './rim';
import { XdrTrigger } from './xdr-trigger';
import { hdrBlocker, hdrDisplayQuery, outputMode, type HdrBlocker, type HdrConditions, type OutputMode } from './output-mode';
import { CAR_LIGHT_POINTS, CAR_MESH } from '../world/traffic';
import { AIRCRAFT_VS, AIR_HAZE, BUILDING_SILHOUETTE_FS, BUILDING_SILHOUETTE_VS, CAR_VS, CITY_LIGHTS_EMIT, FULLSCREEN_VS, LIGHTHOUSE_BEAM_FS, LIGHTHOUSE_BEAM_VS, POINTS_FS, POINTS_VS, PRECIP_FS, PRECIP_VS, RAIL_GROUND_FS, RAIL_GROUND_VS, RESOLVE_FS, RESOLVE_VS, SHADOW_AIRCRAFT_VS, SHADOW_FS, SHADOW_TREE_FS, SHADOW_TREE_VS, SHADOW_VS, SHADOW_WORLD_FS, SKY_FS, STARS_FS, STARS_VS, SUN_RADIUS_RAD, TREE_VS, VEIL_FS, WIRES_FS, WIRES_VS, WORLD_FS, WORLD_POST_FS, WORLD_VS } from './shaders';
import { CloudTarget } from './cloud-target';
import { CLOUD_NOISE_SIZE, cloudNoisePixels } from './cloud-noise';
import { CLOUD_PROXY_INDEX, directSunAt, type CloudLayer } from '../world/clouds';
import { CloudGlow } from '../world/cloud-glow';
import { AIRFIELD_LIGHT_GEOMETRY } from '../world/aeroway-lights';
import { STREET_LIGHT, streetGain } from '../world/street-light';
import { PuddleFrame, STORM_DAY_LIT } from '../world/precipitation';
import { LIGHTHOUSE_BEAM_STRIDE } from '../world/lighthouse-mesher';
import { AREA_KINDS, type AreaStyles } from '../world/area-styles';
import { CROP_EDGE_TEXTURE_WIDTH, uploadCropEdges } from '../world/crop-edges';
import { CLOUD_FS, CLOUD_VS, CLOUD_COMPOSE_FS, CLOUD_MASK_MAX, CITY_SURFACE_FS, GRASS_FS, GRASS_SURFACE_FS, GRASS_SURFACE_VS, GRASS_VS } from './shaders';
import { GRASS_CAPTURE, GRASS_DRAWS, GRASS_MAP_SIZE, GRASS_PATCH_CAPACITY, GRASS_PATCH_INSTANCES, GRASS_RANGE_M, grassPatchIndices, writeGrassPatches } from './grass';
import { BUILDING_LOD, BUILDING_BOX_INDEX } from '../world/building-silhouettes';
import { CellBatch } from './cell-batch';
import type { DrawCells } from '../world/draw-cells';
import { frustumPlanes, WATER_REFLECTION_M } from '../world/geometry-bounds';
import { VEGETATION_TEXTURE_SIZE, vegetationTexturePixels } from './vegetation-texture';
import { FOLIAGE_TEXTURE_LAYERS, FOLIAGE_TEXTURE_SIZE, foliageTexturePixels } from './foliage-texture';
import { ASPHALT_SIZE, asphaltPixels } from './asphalt';
import { EDGE_NOISE_SIZE, edgeNoisePixels } from './ground-edge-texture';
import { waterPatternPhases } from './water-pattern';
import { CHRISTMAS_TREE, INSTANCE, TREE } from '../world/props-mesher';

// Beyond this range the terrain itself carries the ground covers.
const CITY_DRAPE_M = 440;

export interface Mesh {
  vao: WebGLVertexArrayObject;
  cells?: DrawCells;
  citySurface?: boolean;
  /** A batch known to have no cutouts. Enables early visibility testing on tile GPUs. */
  opaque?: 'ground' | 'solid' | 'roads';
  /** Index of the first cell in a shared element buffer. */
  cellBase?: number;
  lampLens?: true;
  cloud?: { count: number; x: number; z: number; thickness: number };
  cropEdges?: WebGLTexture;
  groundDrape?: true;
  /** Slant range for the small parts of buildings, evaluated per cell. */
  detailRange?: number;
  /** vertices drawn: a triangle list's, or an indexed VAO's indices (markIndexed) */
  vertexCount: number;
  /** the first vertex drawn (0 when absent): a run of a shared VAO; of an indexed VAO, the first index */
  first?: number;
}

export interface GrassSurface {
  mesh: Mesh;
  offset: vec4;
  coarse?: number;
}


/** wireframe of the world's faces (renderer.wire): edges over faces filled in one colour */
export interface Wireframe {
  /** edges in each face's own colour, or all in `color` */
  mode: 'object' | 'mono';
  /** the edges in 'mono', RGB 0..1 as the face colours (what WORLD_FS writes) */
  color: [number, number, number];
  /** the faces' fill, RGB 0..1 */
  fill: [number, number, number];
}

interface CityPointLighting {
  fog: readonly [number, number];
  windowCellM?: number;
  roofLights?: boolean;
  /** Distance at which street-lamp points vanish. */
  lampRangeM?: number;
  /** Mean free path through buildings for lamp points drawn beyond the building meshes. */
  lampFreePathM?: number;
}

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  width = 0;
  height = 0;
  msaa = false;
  cityFlight = false;
  grassInView = false;
  vegetationBlend = 0;
  vegetationEnabled = false;
  foliageEnabled = false;
  groundTransitions = true;
  snowTransitions = true;
  texturedEdgeNoise = false;
  private vegetationTexture?: WebGLTexture;
  private foliageTexture?: WebGLTexture;
  private treeAtlas?: WebGLTexture;
  private cloudNoise?: WebGLTexture;
  private cloudIndex?: WebGLBuffer;
  private cloudTarget?: CloudTarget;
  private cloudMirror?: CloudTarget;
  private readonly mirrorView = new CloudMirrorView();
  private mirrorDrawn = false;
  private readonly cloudTiles: { mesh: Mesh; offset: vec3 | vec4; sun: number }[] = [];
  private cloudTileCount = 0;
  private hasPuffs = false;
  private readonly cloudCompose: { prog: WebGLProgram; u: Uniforms };
  private readonly cloudProgram: { prog: WebGLProgram; u: Uniforms };
  private grass?: ReturnType<Renderer['createGrass']>;

  private fbo: WebGLFramebuffer;
  /** the world in RGB (2x supersampled with msaa) */
  private worldTex: WebGLTexture;
  /** the world's depth (log depth, LOG_DEPTH_FS), a texture so the silhouette rim can read it */
  private depthTex: WebGLTexture;
  private readonly skyline = new WaterView();
  private skylineTarget?: WaterTarget;
  private skylineDrawn = false;
  private overlayFbo: WebGLFramebuffer;
  private overlayTex: WebGLTexture;
  private lutTex: WebGLTexture;
  private readonly emptyCropEdges: WebGLTexture;
  private boundCropEdges?: WebGLTexture;
  private uploadedLut?: Uint8Array;
  private readonly batch: CellBatch;
  private readonly cellVP = mat4.create();
  private mainPlanes?: Float32Array[];
  private skylinePlanes?: Float32Array[];
  private shadowPlanes: Float32Array[] = [];
  private shadowEye = vec3.create();
  private triVao: WebGLVertexArrayObject;

  /** the world shader's variants (WorldVariant), each a program and its uniforms */
  private world: Record<WorldVariant, { prog: WebGLProgram; u: Uniforms }>;
  private railGround: { prog: WebGLProgram; u: Uniforms };
  private treeProg: WebGLProgram;
  private treeU: Uniforms;
  private carProg: WebGLProgram;
  private carU: Uniforms;
  private aircraftProg: WebGLProgram;
  private aircraftU: Uniforms;
  private pointsProg: WebGLProgram;
  private pointsU: Uniforms;
  private readonly boxIndex: WebGLBuffer;
  private buildingSilhouette: { prog: WebGLProgram; u: Uniforms };
  private wiresProg: WebGLProgram;
  private wiresU: Uniforms;
  private lighthouseBeam: { prog: WebGLProgram; u: Uniforms; vao: WebGLVertexArrayObject; buffer: WebGLBuffer };
  private skyProg: WebGLProgram;
  private skyU: Uniforms;
  private dsProg: WebGLProgram;
  private dsU: Uniforms;
  private waterReflection?: { fbo: WebGLFramebuffer; tex: WebGLTexture; width: number; height: number; hdr: boolean };
  private resolveProg: WebGLProgram;
  private resolveU: Uniforms;
  private veilProg: WebGLProgram;
  private precipProg: WebGLProgram;
  private precipU: Uniforms;
  private readonly precipColor = vec3.create();
  private precipVao: WebGLVertexArrayObject;
  private veilU: Uniforms;
  private starsProg: WebGLProgram;
  private starsU: Uniforms;
  private starsVao: WebGLVertexArrayObject;
  private starsBuf: WebGLBuffer;
  private starsCount = 0;
  /** triangles of the world passes (drawWorld, drawTrees) since beginFrame: what the frame shows, shadows not counted */
  trianglesDrawn = 0;
  /** what drawSky drew this frame, for drawStars: moon, ground height, overcast decks above / below */
  private skyMoon = vec3.create();
  private skyCover = new Float32Array(3);

  /** sun shadows (beginShadows): the depth map seen from the sun, its framebuffer and casters' programs */
  private shadowTex: WebGLTexture;
  private shadowFbo: WebGLFramebuffer;
  private shadowProg: WebGLProgram;
  private shadowU: Uniforms;
  private shadowTreeProg: WebGLProgram;
  private shadowTreeU: Uniforms;
  private shadowBuildingProg: WebGLProgram;
  private shadowBuildingU: Uniforms;
  private shadowAircraftProg: WebGLProgram;
  private shadowAircraftU: Uniforms;
  /** world → the shadow map's clip space this frame (SHADOW_CLIP_GLSL) */
  private shadowMat = mat4.create();
  /** the sun's slant this frame: metres along the ground a ray runs per metre it climbs, east and south (sun.xz / sun.y) */
  private shadowSlant: [number, number] = [0, 0];
  /** the shadow square's centre on the ground plane this frame (snapped to whole texels), world x and z */
  private shadowCentre: [number, number] = [0, 0];
  /** the shadow square's half-width this frame, m */
  private shadowR = 0;
  private shadowFadeScale = 1;
  /** At grazing incidence depth is measured along the sun, not by world height. */
  private horizonShadows = false;
  private shadowDepthScale = 0;
  private shadowDrawnAt = -Infinity;
  private shadowSun = vec3.create();
  private lastShadowGround = vec3.create();
  /** the shadow box's centre on the ground this frame (world, m): casters tested against it take its height */
  readonly shadowGround = vec3.create();
  /** the shadow map holds this frame's casters: the world passes take shadows */
  private shadowsOn = false;
  /** shadows wanted at all (settings) */
  shadows = true;
  complexClouds = true;

  private invViewProj = mat4.create();
  private viewProj = mat4.create();
  /** this frame's sun direction and fog (drawSky), for the silhouette rim */
  private sunDir = vec3.create();
  private solarFocal = 0;
  private fog = new Float32Array(2);
  /** lighting of RGB face colours this frame (beginFrame) */
  private light: LightUniforms | undefined;
  sunDeck?: CloudLayer;
  /** night: faces whose ramp carries a glow level are drawn street-lit (palette.ts GLOW_*) */
  nightGlow = false;
  /** latitude of the world origin, degrees: the shaders take each face's climate from it (snow, ice) */
  originLat = 0;
  /** season factor of the sim date (palette.ts seasonOf; 0: the annual mean) */
  season = 0;
  /** Change in the season factor over the previous month (palette.ts seasonCoolingOf). */
  seasonCooling = 0;
  vegetationDryness = 0;
  /**
   * the season on the ground's own colours (palette.ts seasonShift; shaders.ts seasonal): the shift
   * of what is green and of the rest, on the terrain, the OSM areas and the trees only
   */
  greenShift: ArrayLike<number> = [0, 0, 0];
  earthShift: ArrayLike<number> = [0, 0, 0];
  /** the season on the roads' ramps (palette.ts WINTER_ROAD × winterOf), and whether drawWorld draws roads next */
  roadShift: ArrayLike<number> = [0, 0, 0];
  roads = false;
  /** Strength of the rain film on paved roads, car parks and roofs, 0..1. */
  wetness = 0;
  readonly puddles = new PuddleFrame();
  private readonly waterWind = vec3.fromValues(0.8, 0.6, 0);
  private readonly waterPatternPhase = new Float32Array(8);

  setWaterWind(fromDeg = 0, speedMs = 0): void {
    const angle = fromDeg * Math.PI / 180;
    if (speedMs < 0.05) vec3.set(this.waterWind, 0.8, 0.6, speedMs);
    else vec3.set(this.waterWind, -Math.sin(angle), Math.cos(angle), speedMs);
    waterPatternPhases(this.waterPatternPhase, this.puddles.offset, this.waterWind[0], this.waterWind[1]);
  }
  waterLevel?: number;
  get waterInView(): boolean {
    return this.waterLevel !== undefined;
  }
  private readonly wetReflection = vec3.create();
  private get reflecting(): boolean {
    return this.wetReflection[0] > 0 && (this.waterInView || this.wetReflection[2] > 0);
  }
  /** Per-channel gain under a lamp. Zero during daylight. */
  private streetGain = NO_STREET_GAIN;
  private streetWhiteGain = NO_STREET_GAIN;
  /** The close building LOD has the eaves that the facade detail follows. */
  eaveShading = false;
  private streetTex!: WebGLTexture;
  private streetAt = [0, 0, 0];
  /** how strongly the sun shows through an overcast deck from below (palette.ts cloudSun; 0: none) */
  deckSun = 0;
  readonly cloudGlow = new CloudGlow();
  private cloudGlowUploaded = false;
  /** what drawWorld draws next is a cloud deck over the camera: the sun shows through its underside */
  underDeck = false;
  /** seconds, for the glitter path's flicker (GLITTER_GLSL) */
  time = 0;
  turbineAngle = 0;
  turbineYaw = 0;
  /** far plane of an orthographic projection (near 0); 0 = perspective (see ORTHO_VS) */
  orthoFar = 0;
  /** rim light this frame (rim.ts rimFrame) */
  rim: RimFrame = NO_RIM;
  /** weight of the rim light for what drawWorld draws next (rim.ts: terrain, buildings (objects), aircraft; 0: none) */
  rimWeight = 1;
  /** weight of the rim light for trees (drawTrees) */
  rimTreeWeight = 1;
  /**
   * what drawWorld draws next takes the silhouette rim (WORLD_POST_FS): buildings and aircraft only;
   * everything else (terrain, roads, water, areas, trees, clouds) is marked off with alpha 0
   */
  outlined = false;
  /**
   * what drawWorld draws next lights itself (the exhaust flame, aircraft lights): no rim light of
   * either kind (its pixels are marked with alpha 0 for the silhouette pass) and no two-sided flip
   * (the flame's normals are set toward the sun to keep it bright)
   */
  selfLit = false;
  /**
   * brightness of what drawWorld draws next while selfLit, × SDR white (HDR only: see emission).
   * Set from emission('flame') / emission('aircraftLights').
   */
  selfLitGain = 1;
  /**
   * what drawWorld draws next is see-through (a turning propeller's disc): blended over what is behind
   * at this opacity, leaving no depth. The target's alpha (the silhouette pass's marks) is kept.
   */
  opacity = 1;
  /** what drawWorld draws next adds its light to what is behind (glints), leaving no depth */
  additive = false;
  /**
   * what drawWorld draws next is glass (greenhouses): 0..1 of the sun's glint where a face mirrors
   * it to the eye, and of the sky's sheen toward grazing angles (WORLD_FS uGloss); 0 for any other mesh
   */
  gloss = 0;
  /**
   * windows on what drawWorld draws next (a building mesh with facade attributes, WORLD_FS):
   * 'glass' dark panes, 'lit' at night with some of them lit, 'off' for every other mesh
   */
  windows: 'off' | 'glass' | 'lit' = 'off';
  /** ground detail on what drawWorld draws next (WORLD_FS uSpeckle): the terrain and OSM areas */
  speckle = false;
  /** what drawWorld draws next has no water, ground detail, road marks or windows (clouds): a lighter shader */
  bare = false;
  /** the world's faces and trees as an opaque wireframe (relief inspector); undefined: shaded as usual */
  wire?: Wireframe;
  /** the device pixel ratio the canvas was last sized for (resize) */
  private dpr = 1;
  /** the share of ordinary windows lit now */
  litShare: number = WINDOWS.LIT_SHARE;
  /** how far the windows are on, 0..1: the all-night ones follow this fade */
  litFade = 1;
  /** the air's haze density at sea level, per metre (shaders.ts AIR_HAZE; 0: none) */
  hazeDensity: number = AIR_HAZE.DEFAULT_DENSITY;
  /** the haze this frame: none in an orthographic view, which has no single distance to the ground */
  private hazeK(): number {
    return this.orthoFar > 0 ? 0 : this.hazeDensity;
  }
  /**
   * Experimental XDR output: the canvas drawing buffer is RGBA16F (WebGL drawingBufferStorage;
   * extended drawingBufferToneMapping where the browser has it), the world and post targets are
   * half-float, and light sources (aircraft lights, the exhaust flame, the sun, city lights) are
   * written above 1.0 so an HDR display shows them brighter than paper white. Everything else stays
   * in 0..1 and looks as before.
   */
  readonly hdrSupported: boolean;
  /** depth is reversed-Z, written by the vertex shaders (EXT_clip_control; shaders.ts LOG_DEPTH_FS) */
  readonly reversedZ: boolean;
  /** XDR is on (output 'hdr'): buffers are half-float and light sources are written above 1.0 */
  hdr = false;
  private hdrWanted = false;
  /** the screen shows HDR now (output-mode.ts); followed as it changes */
  private hdrDisplay = false;
  /** puts the page in HDR mode where WebGL has no extended tone mapping (xdr-trigger.ts) */
  private trigger: XdrTrigger | null = null;
  private triggerPending = false;
  private triggerFailed = false;

  constructor(readonly canvas: HTMLCanvasElement, liveAreaColours = false) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      // drawingBufferStorage (XDR) needs an RGBA drawing buffer; the resolve pass writes alpha 1
      alpha: true,
      depth: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available');
    // a uniform set again to the value it holds is skipped: most of a frame's WebGL calls were such
    installUniformCache(gl);
    this.gl = gl;
    this.batch = new CellBatch(gl);
    const hdrGl = gl as HdrGl;
    // drawingBufferToneMapping is optional: Chrome (156) has none on WebGL, yet shows an RGBA16F
    // drawing buffer above SDR white on an XDR display
    this.hdrSupported = typeof hdrGl.drawingBufferStorage === 'function'
      && gl.getExtension('EXT_color_buffer_float') !== null;
    // reversed-Z (shaders.ts LOG_DEPTH_FS): clip depth 0..1, a float depth buffer cleared to 0, GREATER
    const clip = gl.getExtension('EXT_clip_control') as ClipControl | null;
    this.reversedZ = clip !== null;
    if (clip) {
      clip.clipControlEXT(clip.LOWER_LEFT_EXT, clip.ZERO_TO_ONE_EXT);
      gl.depthFunc(gl.GREATER);
    }
    const q = hdrDisplayQuery();
    this.hdrDisplay = q?.matches ?? false;
    q?.addEventListener('change', (e) => { this.hdrDisplay = e.matches; this.updateHdr(); });
    const depthed = (src: string, defines: readonly string[] = []) => {
      const defs = [...(this.reversedZ ? ['REVERSED_Z'] : []), ...defines].map((d) => `#define ${d} 1\n`).join('');
      return src.replace('#version 300 es\n', `#version 300 es\n${defs}`);
    };

    this.worldTex = must(gl.createTexture(), 'world texture');
    this.depthTex = must(gl.createTexture(), 'depth texture');
    this.fbo = must(gl.createFramebuffer(), 'world framebuffer');
    this.overlayTex = must(gl.createTexture(), 'overlay texture');
    this.overlayFbo = must(gl.createFramebuffer(), 'overlay framebuffer');
    this.lutTex = must(gl.createTexture(), 'LUT texture');
    for (const [tex, internal, format, type] of [
      [this.worldTex, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE],
      [this.overlayTex, gl.R8UI, gl.RED_INTEGER, gl.UNSIGNED_BYTE],
      [this.lutTex, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE],
      [this.depthTex, gl.DEPTH24_STENCIL8, gl.DEPTH_STENCIL, gl.UNSIGNED_INT_24_8],
    ] as [WebGLTexture, number, number, number][]) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      const filter = tex === this.lutTex ? gl.LINEAR : gl.NEAREST;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (tex === this.lutTex) gl.texImage2D(gl.TEXTURE_2D, 0, internal, 256, LUT_ENTRIES / 256, 0, format, type, null);
    }

    this.triVao = must(gl.createVertexArray(), 'fullscreen VAO');
    gl.bindVertexArray(this.triVao);
    const triBuf = must(gl.createBuffer(), 'fullscreen buffer');
    gl.bindBuffer(gl.ARRAY_BUFFER, triBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const worldNames = [
      'uView', 'uProj', 'uOffset', 'uCamPos', 'uSunDir', 'uFogStart', 'uFogEnd', 'uHazeK', 'uGlow', 'uOriginLat', 'uSeason', 'uCoarse', 'uOrthoFar', ...STREET_UNIFORMS,
      'uLandscapeShift', 'uVegetationDryness', 'uSeasonCooling',
      'uLut', 'uLight', 'uHaze', 'uSat', 'uRim', 'uRimSteps', 'uRimColor', 'uTwoSided', 'uSelfLit', 'uLampLens', 'uOutlined', 'uEmit', 'uClear', 'uGloss', 'uSunEmit', 'uWindows', 'uWinEmit', 'uLitShare', 'uLitFade', 'uSpeckle', 'uWetness', 'uPuddleFrame', 'uEaveShading', 'uCropEdges', 'uGroundBlend', 'uGroundPatterns', 'uSnowEdge', 'uAsphalt', 'uParkingShift', 'uEdgeNoise', 'uEdgeNoiseTextured', 'uVegetationTexture', 'uVegetationBlend', 'uVegetationEnabled', ...WIRE_UNIFORMS, ...GLITTER_UNIFORMS, ...SUNLIGHT_UNIFORMS, ...SHADOW_UNIFORMS, ...CLOUD_GLOW_UNIFORMS,
    ];
    const worldVariant = (v: WorldVariant) => {
      const defs = v === 'citySurface' ? ['CITY_SURFACE'] : v === 'bare' ? ['CLOUD_GLOW'] : v === 'houses' || v === 'solid' ? ['BUILDING_SPILL'] : ['CROP_ROWS'];
      if (!liveAreaColours && (v === 'full' || v === 'ground' || v === 'roads')) defs.push('GROUND_TRANSITIONS');
      if (v === 'ground') defs.push('VEGETATION_TEXTURE');
      if (!liveAreaColours && (v === 'ground' || v === 'citySurface')) defs.push('TERRAIN_LIGHT');
      const vertexDefs = liveAreaColours ? [...defs, 'LIVE_AREA_COLOURS'] : defs;
      const prog = createProgram(gl, depthed(WORLD_VS, vertexDefs), depthed(v === 'citySurface' ? CITY_SURFACE_FS : WORLD_FS, [...WORLD_VARIANTS[v], ...defs]));
      return { prog, u: uniformMap(gl, prog, worldNames) };
    };
    if (liveAreaColours) worldNames.push('uAreaFilters[0]', 'uAreaModes[0]');
    this.world = {
      citySurface: worldVariant('citySurface'), full: worldVariant('full'), ground: worldVariant('ground'),
      houses: worldVariant('houses'), solid: worldVariant('solid'), roads: worldVariant('roads'), bare: worldVariant('bare'),
    };
    const compose = createProgram(gl, FULLSCREEN_VS, depthed(CLOUD_COMPOSE_FS));
    this.cloudCompose = { prog: compose, u: uniformMap(gl, compose, ['uCloudColour', 'uCloudDepth']) };
    const cloudProg = createProgram(gl, depthed(CLOUD_VS), depthed(CLOUD_FS));
    this.cloudProgram = { prog: cloudProg, u: uniformMap(gl, cloudProg, [...worldNames, 'uCloudTile', 'uCloudNoise']) };
    this.emptyCropEdges = uploadCropEdges(gl, new Float32Array(CROP_EDGE_TEXTURE_WIDTH * 4));
    for (const { prog, u } of Object.values(this.world)) {
      gl.useProgram(prog);
      gl.uniform1i(u.uCropEdges, CROP_EDGES_UNIT);
      gl.uniform1i(u.uEdgeNoise, EDGE_NOISE_UNIT);
      gl.uniform1i(u.uAsphalt, ASPHALT_UNIT);
      gl.uniform1i(u.uVegetationTexture, VEGETATION_UNIT);
    }
    gl.activeTexture(gl.TEXTURE0 + VEGETATION_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.emptyCropEdges);
    gl.activeTexture(gl.TEXTURE0);
    const railGroundProg = createProgram(gl, depthed(RAIL_GROUND_VS), depthed(RAIL_GROUND_FS));
    this.railGround = {
      prog: railGroundProg,
      u: uniformMap(gl, railGroundProg, ['uView', 'uProj', 'uOffset', 'uCamPos', 'uOrthoFar', 'uFogStart', 'uFogEnd', 'uHazeK']),
    };
    this.treeProg = createProgram(gl, depthed(TREE_VS), depthed(WORLD_FS, [...WORLD_VARIANTS.bare, 'CROWN_FOLIAGE']));
    this.treeU = uniformMap(gl, this.treeProg, [
      'uView', 'uProj', 'uOffset', 'uCamPos', 'uSunDir', 'uFogStart', 'uFogEnd', 'uHazeK', 'uGlow', 'uOriginLat', 'uSeason', 'uOrthoFar', ...STREET_UNIFORMS,
      'uVegetationDryness', 'uSeasonCooling', 'uAutumnCrown', 'uEmit', 'uOutputHeight',
      'uLut', 'uLight', 'uHaze', 'uSat', 'uRim', 'uRimSteps', 'uRimColor', 'uTwoSided', 'uOutlined', 'uThinCount', 'uTurbine', 'uTreeLod', 'uTreeRanges', 'uTreeLayer', 'uTreeAtlas', 'uFoliage', 'uFoliageLayer', ...WIRE_UNIFORMS, ...GLITTER_UNIFORMS, ...SUNLIGHT_UNIFORMS, ...SHADOW_UNIFORMS,
    ]);
    gl.useProgram(this.treeProg);
    gl.uniform1i(this.treeU.uFoliage, FOLIAGE_UNIT);
    // cars on the roads: placed by their own vertex shader, shaded like the trees
    this.carProg = createProgram(gl, depthed(CAR_VS), depthed(WORLD_FS, WORLD_VARIANTS.bare));
    this.carU = uniformMap(gl, this.carProg, [
      'uView', 'uProj', 'uCamPos', 'uSunDir', 'uFogStart', 'uFogEnd', 'uHazeK', 'uGlow', 'uOriginLat', 'uSeason', 'uOrthoFar',
      'uCarTime', 'uEmit', 'uCarPoint', ...STREET_UNIFORMS,
      'uLut', 'uLight', 'uHaze', 'uSat', 'uRim', 'uRimSteps', 'uRimColor', 'uTwoSided', 'uOutlined', ...WIRE_UNIFORMS, ...GLITTER_UNIFORMS, ...SUNLIGHT_UNIFORMS, ...SHADOW_UNIFORMS,
    ]);
    gl.useProgram(this.carProg);
    gl.uniform1i(this.carU.uStreetMap, STREET_UNIT);
    this.aircraftProg = createProgram(gl, depthed(AIRCRAFT_VS), depthed(WORLD_FS, WORLD_VARIANTS.bare));
    this.aircraftU = uniformMap(gl, this.aircraftProg, [
      'uView', 'uProj', 'uPos', 'uRot', 'uWetness', 'uCamPos', 'uSunDir', 'uFogStart', 'uFogEnd', 'uHazeK', 'uGlow', 'uOriginLat', 'uSeason', 'uOrthoFar',
      ...STREET_UNIFORMS,
      'uLut', 'uLight', 'uHaze', 'uSat', 'uRim', 'uRimSteps', 'uRimColor', 'uTwoSided', 'uOutlined', ...WIRE_UNIFORMS, ...GLITTER_UNIFORMS, ...SUNLIGHT_UNIFORMS, ...SHADOW_UNIFORMS,
    ]);
    gl.useProgram(this.aircraftProg);
    gl.uniform1i(this.aircraftU.uStreetMap, STREET_UNIT);
    this.pointsProg = createProgram(gl, depthed(POINTS_VS), depthed(POINTS_FS));
    this.pointsU = uniformMap(gl, this.pointsProg, [
      'uView', 'uProj', 'uOffset', 'uCamPos', 'uPointSize', 'uOn', 'uRound', 'uAirfieldLod', 'uOrthoFar', 'uPull', 'uLitShare', 'uLitFade', 'uFbH', 'uCell', 'uRoofLights', 'uLampFree', 'uLampRange', 'uFogStart', 'uFogEnd', 'uHazeK',
      'uLut', 'uLight', 'uHaze', 'uSat', 'uEmit', 'uOriginLat', 'uSeason', 'uAircraftPoint', ...SUNLIGHT_UNIFORMS,
    ]);
    this.boxIndex = must(gl.createBuffer(), 'building box index');
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxIndex);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, BUILDING_BOX_INDEX, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    const silhouetteProg = createProgram(gl, depthed(BUILDING_SILHOUETTE_VS), depthed(BUILDING_SILHOUETTE_FS));
    this.buildingSilhouette = {
      prog: silhouetteProg,
      u: uniformMap(gl, silhouetteProg, [
        'uBuildingLod', 'uWetness', 'uOriginLat', 'uSeason', 'uView', 'uProj', 'uOffset', 'uCamPos', 'uOrthoFar', 'uPull', 'uFogStart', 'uFogEnd', 'uHazeK',
        'uLut', 'uLight', 'uHaze', 'uSat', ...SUNLIGHT_UNIFORMS, ...SHADOW_UNIFORMS,
      ]),
    };
    this.wiresProg = createProgram(gl, depthed(WIRES_VS), depthed(WIRES_FS));
    this.wiresU = uniformMap(gl, this.wiresProg, [
      'uView', 'uProj', 'uOffset', 'uCamPos', 'uOrthoFar', 'uViewport', 'uPixelScale', 'uRange', 'uFogStart', 'uFogEnd', 'uHazeK',
      'uLut', 'uLight', 'uHaze', 'uSat', ...SUNLIGHT_UNIFORMS,
    ]);
    {
      const prog = createProgram(gl, depthed(LIGHTHOUSE_BEAM_VS), depthed(LIGHTHOUSE_BEAM_FS));
      const u = uniformMap(gl, prog, ['uView', 'uProj', 'uOffset', 'uCamPos', 'uOrthoFar', 'uLut', 'uEmit']);
      const vao = must(gl.createVertexArray(), 'lighthouse beam VAO');
      const buffer = must(gl.createBuffer(), 'lighthouse beam instances');
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (const [index, size, offset] of [[0, 3, 0], [1, 2, 3], [2, 2, 5]]) {
        gl.enableVertexAttribArray(index);
        gl.vertexAttribPointer(index, size, gl.FLOAT, false, LIGHTHOUSE_BEAM_STRIDE * 4, offset * 4);
        gl.vertexAttribDivisor(index, 1);
      }
      gl.bindVertexArray(null);
      this.lighthouseBeam = { prog, u, vao, buffer };
    }
    this.skyProg = createProgram(gl, FULLSCREEN_VS, SKY_FS);
    this.skyU = uniformMap(gl, this.skyProg, [
      'uInvViewProj', 'uCamPos', 'uSunDir', 'uMoonDir', 'uLut', 'uLight', 'uHaze', 'uSat', 'uGlow', 'uOriginLat', 'uSeason',
      'uGroundH', 'uGroundRamp', 'uFogStart', 'uFogEnd', 'uHazeK', 'uSunEmit', 'uMoonEmit', 'uDeckUp', 'uDeckDown', 'uDeckColour', 'uDeckUnder', ...GLITTER_UNIFORMS, ...SUNLIGHT_UNIFORMS, ...CLOUD_GLOW_UNIFORMS,
    ]);
    const resolveVS = depthed(RESOLVE_VS);
    const resolveUniforms = ['uWorldTex', 'uOverlayTex', 'uLut', 'uDepthTex', 'uLens', 'uLensEmit', 'uSunGlow'];
    this.dsProg = createProgram(gl, resolveVS, depthed(WORLD_POST_FS));
    this.dsU = uniformMap(gl, this.dsProg, [
      'uMirrorColour', 'uMirrorDepth', 'uMirrorView', 'uWaterPass', 'uWaterReflection',
      'uSkylineColor', 'uSkylineDepth', 'uSkylineProj', 'uHasSkyline', ...STREET_UNIFORMS,
      ...resolveUniforms, 'uScale', 'uWaterWind', 'uWetReflection', 'uPrecipColor', 'uPuddleFrame', 'uTime', 'uHaze', 'uClearDusk', 'uOutline', 'uRimSteps', 'uRimColor', 'uSunDir', 'uViewProj', 'uInvViewProj', 'uFogStart', 'uFogEnd', 'uHazeK',
    ]);
    // The same mip chain stays bound for ground cover, weathering and waves.
    this.initSurfaceNoise(EDGE_NOISE_UNIT, EDGE_NOISE_SIZE, edgeNoisePixels());
    if (!liveAreaColours) this.initSurfaceNoise(ASPHALT_UNIT, ASPHALT_SIZE, asphaltPixels());
    for (const prog of [this.skyProg, this.dsProg]) {
      gl.useProgram(prog);
      gl.uniform1i(gl.getUniformLocation(prog, 'uEdgeNoise'), EDGE_NOISE_UNIT);
    }
    this.veilProg = createProgram(gl, FULLSCREEN_VS, VEIL_FS);
    this.veilU = uniformMap(gl, this.veilProg, ['uDensity', 'uColor', 'uScale']);
    this.precipProg = createProgram(gl, depthed(PRECIP_VS), depthed(PRECIP_FS));
    this.precipU = uniformMap(gl, this.precipProg, ['uView', 'uProj', 'uCamPos', 'uOffset', 'uStreak', 'uBox', 'uScreen', 'uColor', 'uMaskOnly', 'uOrthoFar']);
    // a quad a particle (strip), and every particle's fixed random place in its cube
    this.precipVao = must(gl.createVertexArray(), 'precipitation VAO');
    gl.bindVertexArray(this.precipVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, must(gl.createBuffer(), 'precipitation quad'));
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, 0, 0.5, 0, -0.5, 1, 0.5, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const seeds = new Float32Array(PRECIP_MAX * 3);
    let rnd = 0x9e3779b9 | 0;
    for (let i = 0; i < seeds.length; i++) {
      rnd = (Math.imul(rnd, 1664525) + 1013904223) | 0;
      seeds[i] = (rnd >>> 8) / 16777216;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, must(gl.createBuffer(), 'precipitation seeds'));
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
    this.starsProg = createProgram(gl, STARS_VS, STARS_FS);
    this.starsU = uniformMap(gl, this.starsProg, [
      'uSky', 'uViewProj', 'uSunDir', 'uMoonDir', 'uLimit', 'uPx', 'uGroundH', 'uDeckUp', 'uDeckDown',
    ]);
    this.starsVao = must(gl.createVertexArray(), 'stars VAO');
    this.starsBuf = must(gl.createBuffer(), 'stars buffer');
    gl.bindVertexArray(this.starsVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.starsBuf);
    for (const [loc, size, at] of [[0, 3, 0], [1, 1, 3], [2, 3, 4]]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 7 * 4, at * 4);
    }
    gl.bindVertexArray(null);
    this.resolveProg = createProgram(gl, resolveVS, RESOLVE_FS);
    this.resolveU = uniformMap(gl, this.resolveProg, resolveUniforms);
    // the LUT lives on its own texture unit for the whole frame
    for (const [prog, u] of [
      ...Object.values(this.world).map((w): [WebGLProgram, Uniforms] => [w.prog, w.u]), [this.treeProg, this.treeU], [this.carProg, this.carU], [this.aircraftProg, this.aircraftU], [this.pointsProg, this.pointsU],
      [this.buildingSilhouette.prog, this.buildingSilhouette.u],
      [this.lighthouseBeam.prog, this.lighthouseBeam.u], [this.wiresProg, this.wiresU],
      [this.skyProg, this.skyU], [this.resolveProg, this.resolveU], [this.dsProg, this.dsU],
    ] as [WebGLProgram, Uniforms][]) {
      gl.useProgram(prog);
      gl.uniform1i(u.uLut, LUT_UNIT);
    }

    // the street lamps' light map on its own unit too (street-light.ts; setStreetLight fills it)
    this.streetTex = must(gl.createTexture(), 'street light map');
    gl.activeTexture(gl.TEXTURE0 + STREET_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.streetTex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16UI, STREET_LIGHT.SIZE, STREET_LIGHT.SIZE, STREET_LIGHT.SLOTS);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.activeTexture(gl.TEXTURE0);
    for (const { prog, u } of [...Object.values(this.world), { prog: this.treeProg, u: this.treeU }]) {
      gl.useProgram(prog);
      gl.uniform1i(u.uStreetMap, STREET_UNIT);
    }

    // sun shadows: a float depth map, compared in hardware (sampler2DShadow), on its own unit
    this.shadowTex = must(gl.createTexture(), 'shadow map');
    gl.activeTexture(gl.TEXTURE0 + SHADOW_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, SHADOW_SIZE, SHADOW_SIZE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, this.reversedZ ? gl.GEQUAL : gl.LEQUAL);
    gl.activeTexture(gl.TEXTURE0);
    this.shadowFbo = must(gl.createFramebuffer(), 'shadow framebuffer');
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Shadow framebuffer incomplete');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.shadowProg = createProgram(gl, depthed(SHADOW_VS), depthed(SHADOW_WORLD_FS));
    this.shadowU = uniformMap(gl, this.shadowProg, ['uShadowMat', 'uOffset', 'uCamPos', 'uCoarse']);
    this.shadowTreeProg = createProgram(gl, depthed(SHADOW_TREE_VS), depthed(SHADOW_TREE_FS));
    this.shadowTreeU = uniformMap(gl, this.shadowTreeProg, ['uShadowMat', 'uOffset', 'uCamPos', 'uThinCount', 'uTurbine', 'uTreeLod', 'uTreeRanges', 'uTreeLayer', 'uTreeAtlas']);
    this.shadowAircraftProg = createProgram(gl, depthed(SHADOW_AIRCRAFT_VS), depthed(SHADOW_FS));
    this.shadowAircraftU = uniformMap(gl, this.shadowAircraftProg, ['uShadowMat', 'uPos', 'uRot', 'uCamPos']);
    this.shadowBuildingProg = createProgram(gl, depthed(BUILDING_SILHOUETTE_VS, ['BUILDING_CASTER']), depthed(SHADOW_FS));
    this.shadowBuildingU = uniformMap(gl, this.shadowBuildingProg, ['uShadowMat', 'uCamPos', 'uOffset', 'uSun']);
    for (const { prog, u } of [...Object.values(this.world), this.buildingSilhouette, { prog: this.treeProg, u: this.treeU }, { prog: this.carProg, u: this.carU }, { prog: this.aircraftProg, u: this.aircraftU }]) {
      gl.useProgram(prog);
      gl.uniform1i(u.uShadowMap, SHADOW_UNIT);
    }
  }

  /**
   * Sun shadows, step 1 of 3, before beginFrame: fit the shadow map round `ground` (a point on the
   * ground near the camera) for the sun in `sunDir`, and start drawing casters into it (shadowMesh,
   * shadowTrees). Near the horizon use a sun-facing box (horizonShadowMatrix). Higher up
   * the map is the ground's plane seen along the sun's rays: a point lies where its
   * ray meets the plane at the ground's height, and its depth is its height. So the map covers a
   * square of the ground whatever the sun's height (a box seen from a low sun covered a strip of it
   * 1 / sin(elevation) longer than wide, its texels as long, and took every caster along the strip),
   * with square texels on level ground. The square's half-width grows with the camera's height over
   * that ground, in steps, and its centre snaps to whole texels in light space.
   * Returns true when casters must be drawn. Without moving aircraft the inspector
   * can briefly reuse a nearby map, including its original receiver transform.
   */
  beginShadows(camPos: vec3, groundY: number, view: mat4, sunDir: vec3, staticScene = false): boolean {
    const horizon = sunDir[1] < HORIZON_SUN_Y;
    const reuse = this.shadowsOn && horizon === this.horizonShadows;
    this.shadowsOn = false;
    if (!this.shadows || this.orthoFar > 0) return false;
    const gl = this.gl;
    const agl = Math.max(0, camPos[1] - groundY);
    const want = Math.min(SHADOW_MAX_R, Math.max(SHADOW_MIN_R, SHADOW_R_PER_AGL * agl + SHADOW_MIN_R));
    // half-width in steps of √2 from the smallest
    const r = SHADOW_MIN_R * Math.SQRT2 ** Math.ceil(Math.log(want / SHADOW_MIN_R) / Math.log(Math.SQRT2) - 1e-6);
    // Match sunlightAt: even after sunset the highest nearby receivers can see the sun.
    if (!shadowSunVisible(sunDir[1], groundY + r * HORIZON_HEIGHT)) return false;
    // Only the texel grid steps in scale. Keep the fade boundary and its centre
    // moving continuously with altitude, even across a change of resolution.
    this.shadowFadeScale = r / want;
    const fx = -view[2], fz = -view[10];
    const fl = Math.hypot(fx, fz);
    const ahead = fl > 1e-3 ? (SHADOW_AHEAD * want) / fl : 0;
    const ground = vec3.set(this.shadowGround, camPos[0] + fx * ahead, groundY, camPos[2] + fz * ahead);
    const now = performance.now();
    // At altitude the aircraft shadow is small. Refresh at least every 32 ms
    // and immediately on a rebase, turn, scale change or change in lighting.
    const age = now - this.shadowDrawnAt;
    const reuseCity = this.cityFlight && age < 32 && vec3.squaredDistance(this.shadowSun, sunDir) < 1e-8;
    const reuseInspector = staticScene && age < (horizon ? 100 : 50) && vec3.exactEquals(this.shadowSun, sunDir);
    if (reuse && r === this.shadowR && (reuseCity || reuseInspector)
      && vec3.distance(ground, this.lastShadowGround) < r * (reuseInspector && horizon ? 0.04 : 0.01)) {
      this.shadowsOn = true;
      return false;
    }
    this.horizonShadows = horizon;
    this.shadowDrawnAt = now;
    vec3.copy(this.shadowSun, sunDir);
    vec3.copy(this.lastShadowGround, ground);
    if (horizon) {
      horizonShadowMatrix(this.shadowMat, ground, sunDir, r);
      this.shadowDepthScale = 1 / (2 * r * HORIZON_DEPTH);
    } else {
      // Snap in light space (x − y·kx, z − y·kz), so changes in ground height cannot slide the texel grid.
      const kx = sunDir[0] / sunDir[1], kz = sunDir[2] / sunDir[1], g = groundY, H = SHADOW_DEPTH_M;
      const texel = (2 * r) / SHADOW_SIZE;
      const cx = Math.round((ground[0] - kx * g) / texel) * texel;
      const cz = Math.round((ground[2] - kz * g) / texel) * texel;
      this.shadowSlant = [kx, kz];
      this.shadowCentre = [cx + kx * g, cz + kz * g];
      this.shadowDepthScale = sunDir[1] / (2 * H);
      // clip x, y: the plane's x and z within the square; z: −(y − g) / H, the higher the nearer the sun
      mat4.set(this.shadowMat,
        1 / r, 0, 0, 0,
        -kx / r, -kz / r, -1 / H, 0,
        0, 1 / r, 0, 0,
        -cx / r, -cz / r, g / H, 1);
    }

    this.shadowR = r;
    this.shadowPlanes = frustumPlanes(this.shadowMat);
    vec3.copy(this.shadowEye, camPos);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
    gl.depthMask(true);
    gl.clearBufferfv(gl.DEPTH, 0, this.reversedZ ? CLEAR_DEPTH_ZERO : CLEAR_DEPTH_ONE);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    // casters' faces from both sides (thin plates, open meshes), pushed back by their slope
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(this.reversedZ ? -SHADOW_SLOPE : SHADOW_SLOPE, 0);
    for (const [prog, u] of [[this.shadowProg, this.shadowU], [this.shadowTreeProg, this.shadowTreeU], [this.shadowAircraftProg, this.shadowAircraftU], [this.shadowBuildingProg, this.shadowBuildingU]] as [WebGLProgram, Uniforms][]) {
      gl.useProgram(prog);
      gl.uniformMatrix4fv(u.uShadowMat, false, this.shadowMat);
      gl.uniform3fv(u.uCamPos, camPos);
      if (prog === this.shadowBuildingProg) gl.uniform3fv(u.uSun, sunDir);
    }
    return true;
  }

  /** the shadow map's texel this frame, m (0: no shadows) */
  get shadowTexel(): number { return this.shadowR > 0 ? (2 * this.shadowR) / SHADOW_SIZE : 0; }

  /** Keep off-camera trees whose shadows reach the visible ground. */
  get shadowFrustum(): readonly Float32Array[] { return this.shadowPlanes; }

  /** Height error in metres that projects to at most one shadow texel at the current sun angle. */
  get shadowHeightTolerance(): number {
    if (this.horizonShadows) return this.shadowTexel * HORIZON_HEIGHT;
    const slant = Math.hypot(this.shadowSlant[0], this.shadowSlant[1]);
    return this.shadowTexel / Math.max(slant, 1);
  }

  /**
   * A caster may shade the shadow map's square this frame: an upright cylinder `radius` round
   * world (x, z) from height `lo` to `hi` (m, world). Its shadow on the ground's plane is the
   * stretch from where its foot's falls to where its top's does, `radius` round it.
   */
  shadowSees(x: number, z: number, radius: number, lo: number, hi: number): boolean {
    if (this.horizonShadows) return horizonShadowSees(this.shadowMat, x, z, radius, lo, hi);
    const g = this.shadowGround[1];
    return shadowOnSquare(x - this.shadowCentre[0], z - this.shadowCentre[1], lo - g, hi - g, this.shadowSlant, this.shadowR + radius);
  }

  /** Sun shadows, step 2: a mesh drawn as drawWorld places it (`coarse`: terrain edges stitched). */
  shadowMesh(mesh: Mesh, offset: vec3 | vec4, coarse = 0): void {
    const gl = this.gl;
    gl.useProgram(this.shadowProg);
    setPlacement(gl, this.shadowU.uOffset, offset);
    gl.uniform1i(this.shadowU.uCoarse, coarse);
    this.drawMesh(mesh, false, offset, this.shadowEye, this.shadowPlanes);
  }

  /** Sun shadows for a static-baked AI aircraft rotated and translated on the GPU. */
  shadowAircraft(mesh: Mesh, pos: vec3, rot: mat3): void {
    const gl = this.gl;
    gl.useProgram(this.shadowAircraftProg);
    gl.uniform3fv(this.shadowAircraftU.uPos, pos);
    gl.uniformMatrix3fv(this.shadowAircraftU.uRot, false, rot);
    gl.bindVertexArray(mesh.vao);
    gl.drawArrays(gl.TRIANGLES, mesh.first ?? 0, mesh.vertexCount);
  }

  /** a mesh's triangles: by its index on an indexed VAO, as a list otherwise (`wire`: a list always, unwelded) */
  private drawMesh(mesh: Mesh, wire: boolean, offset?: vec3 | vec4, eye?: vec3, planes?: Float32Array[],
    range?: number, exclude?: Float32Array[]): number {
    const gl = this.gl;
    if (!isIndexed(mesh.vao)) {
      gl.bindVertexArray(mesh.vao);
      gl.drawArrays(gl.TRIANGLES, mesh.first ?? 0, mesh.vertexCount);
    } else if (wire) {
      // the wireframe finds a vertex's corner by its number in a list (WORLD_VS vBary)
      gl.bindVertexArray(this.unwelded(mesh.vao));
      gl.drawArrays(gl.TRIANGLES, mesh.first ?? 0, mesh.vertexCount);
    } else {
      gl.bindVertexArray(mesh.vao);
      if (mesh.cells && offset?.length === 4 && eye && planes) {
        return this.batch.draw(mesh.cells, mesh.cellBase ?? 0, mesh.first ?? 0, mesh.vertexCount, offset as vec4, eye, planes, range, exclude);
      }
      gl.drawElements(gl.TRIANGLES, mesh.vertexCount, gl.UNSIGNED_INT, (mesh.first ?? 0) * 4);
    }
    return mesh.vertexCount;
  }

  /** indexed VAOs unwelded for the wireframe (relief inspector), dropped when it is off */
  private unweldedVaos = new Map<WebGLVertexArrayObject, { vao: WebGLVertexArrayObject; buffers: WebGLBuffer[] }>();

  /**
   * An indexed VAO as a triangle list: its element buffer and attribute buffers read back, each
   * buffer's vertices laid out by the index, under a VAO with the same attribute pointers.
   */
  private unwelded(vao: WebGLVertexArrayObject): WebGLVertexArrayObject {
    const hit = this.unweldedVaos.get(vao);
    if (hit) return hit.vao;
    const gl = this.gl;
    gl.bindVertexArray(vao);
    const index = new Uint32Array((gl.getBufferParameter(gl.ELEMENT_ARRAY_BUFFER, gl.BUFFER_SIZE) as number) / 4);
    gl.getBufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, index);
    interface Pointer { loc: number; buffer: WebGLBuffer; size: number; type: number; normalized: boolean; stride: number; offset: number; integer: boolean }
    const pointers: Pointer[] = [];
    const max = gl.getParameter(gl.MAX_VERTEX_ATTRIBS) as number;
    for (let loc = 0; loc < max; loc++) {
      if (!gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_ENABLED)) continue;
      const size = gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_SIZE) as number, type = gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_TYPE) as number;
      const bytes = type === gl.FLOAT || type === gl.UNSIGNED_INT || type === gl.INT ? 4 : type === gl.UNSIGNED_SHORT || type === gl.SHORT || type === gl.HALF_FLOAT ? 2 : 1;
      pointers.push({
        loc, size, type,
        buffer: gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING) as WebGLBuffer,
        normalized: gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_NORMALIZED) as boolean,
        stride: (gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_STRIDE) as number) || size * bytes,
        offset: gl.getVertexAttribOffset(loc, gl.VERTEX_ATTRIB_ARRAY_POINTER),
        integer: gl.getVertexAttrib(loc, gl.VERTEX_ATTRIB_ARRAY_INTEGER) as boolean,
      });
    }
    gl.bindVertexArray(null);
    // each buffer once, by the stride of the attributes in it
    const lists = new Map<WebGLBuffer, WebGLBuffer>();
    for (const p of pointers) {
      if (lists.has(p.buffer)) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, p.buffer);
      const src = new Uint8Array(gl.getBufferParameter(gl.ARRAY_BUFFER, gl.BUFFER_SIZE) as number);
      gl.getBufferSubData(gl.ARRAY_BUFFER, 0, src);
      const dst = new Uint8Array(index.length * p.stride);
      for (let v = 0; v < index.length; v++) dst.set(src.subarray(index[v] * p.stride, index[v] * p.stride + p.stride), v * p.stride);
      const b = must(gl.createBuffer(), 'unwelded vertices');
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, dst, gl.STATIC_DRAW);
      lists.set(p.buffer, b);
    }
    const flat = must(gl.createVertexArray(), 'unwelded VAO');
    gl.bindVertexArray(flat);
    for (const p of pointers) {
      gl.bindBuffer(gl.ARRAY_BUFFER, lists.get(p.buffer)!);
      gl.enableVertexAttribArray(p.loc);
      if (p.integer) gl.vertexAttribIPointer(p.loc, p.size, p.type, p.stride, p.offset);
      else gl.vertexAttribPointer(p.loc, p.size, p.type, p.normalized, p.stride, p.offset);
    }
    gl.bindVertexArray(null);
    this.unweldedVaos.set(vao, { vao: flat, buffers: [...lists.values()] });
    return flat;
  }

  /** the wireframe's unwelded VAOs freed once it is off */
  private dropUnwelded(): void {
    const gl = this.gl;
    for (const { vao, buffers } of this.unweldedVaos.values()) {
      gl.deleteVertexArray(vao);
      for (const b of buffers) gl.deleteBuffer(b);
    }
    this.unweldedVaos.clear();
  }

  private drawTreeRun(u: Uniforms, vao: WebGLVertexArrayObject, first: number, vertices: number, count: number,
    type: number, detail: DetailDraws | undefined, detailScale: number, proxy?: { first: number; count: number }, treeRange?: number): void {
    const gl = this.gl;
    if (detail && !this.treeAtlas) {
      this.treeAtlas = must(gl.createTexture(), 'tree sprays and bark');
      gl.activeTexture(gl.TEXTURE0 + TREE_ATLAS_UNIT);
      const target = gl.TEXTURE_2D_ARRAY, size = TREE_DETAIL.size;
      gl.bindTexture(target, this.treeAtlas);
      gl.texImage3D(target, 0, gl.RG8, size, size, TREE_ATLAS_LAYERS, 0, gl.RG, gl.UNSIGNED_BYTE, treeTexturePixels());
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.generateMipmap(target);
      gl.activeTexture(gl.TEXTURE0);
    }
    gl.uniform1i(u.uTreeAtlas, TREE_ATLAS_UNIT);
    gl.uniform4f(u.uTreeRanges, detail ? texturedRange(type, detailScale) : 0, proxy && vertices ? detailScale : 0,
      treeRange === undefined ? -1 : treeRange * treeRange, type === INSTANCE.VINE ? 1 : 0);
    if (vertices) {
      gl.uniform1i(u.uTreeLod, detail || proxy ? TREE_LOD.low : TREE_LOD.original);
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLES, first, vertices, count);
    }
    if (proxy) {
      gl.uniform1i(u.uTreeLod, TREE_LOD.proxy);
      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLES, proxy.first, proxy.count, count);
    }
    if (detail?.middle) this.drawTexturedTrees(u, detail.middle, TREE_LOD.middle);
    if (detail?.near) this.drawTexturedTrees(u, detail.near, TREE_LOD.near);
  }

  private drawTexturedTrees(u: Uniforms, detail: DetailDraw, level: number): void {
    const gl = this.gl;
    gl.uniform1i(u.uTreeLod, level);
    gl.uniform1i(u.uTreeLayer, detail.layer);
    gl.bindVertexArray(detail.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, detail.vertices, gl.UNSIGNED_INT, detail.first * 4, detail.count);
  }

  /** Sun shadows, step 2: instanced trees, as drawTrees draws them. */
  shadowTrees(vao: WebGLVertexArrayObject, count: number, first: number, vertexCount: number, offset: vec3 | vec4,
    type: number, thinCount = 0, detail?: DetailDraws, detailScale = 1, proxy?: { first: number; count: number }, treeRange?: number): void {
    const gl = this.gl;
    gl.useProgram(this.shadowTreeProg);
    setPlacement(gl, this.shadowTreeU.uOffset, offset);
    gl.uniform1f(this.shadowTreeU.uThinCount, thinCount);
    gl.uniform2f(this.shadowTreeU.uTurbine, this.turbineAngle, this.turbineYaw);
    this.drawTreeRun(this.shadowTreeU, vao, first, vertexCount, count, type, detail, detailScale, proxy, treeRange);
  }

  /** Sun shadows, step 3: the map is done; the world passes after beginFrame take shadows from it. */
  endShadows(): void {
    const gl = this.gl;
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.shadowsOn = true;
  }

  /** the wireframe uniforms of a world or tree draw (WORLD_FS uWire) */
  private setWire(u: Uniforms): void {
    const gl = this.gl;
    const w = this.wire;
    gl.uniform1i(u.uWire, w ? (w.mode === 'object' ? 1 : 2) : 0);
    if (!w) return;
    gl.uniform3fv(u.uWireColor, w.color);
    gl.uniform3fv(u.uWireFill, w.fill);
    // one CSS pixel, in the target's pixels (twice as many with the supersampled world)
    gl.uniform1f(u.uWireWidth, this.dpr * (this.msaa ? 2 : 1));
  }

  /** the shadow uniforms of a world or tree draw (SHADOW_RECEIVE_VS / _FS) */
  private setShadow(u: Uniforms, on: boolean): void {
    const gl = this.gl;
    const live = on && this.shadowsOn;
    gl.uniform1f(u.uShadowOn, live ? 1 : 0);
    if (!live) return;
    gl.uniformMatrix4fv(u.uShadowMat, false, this.shadowMat);
    const texel = (2 * this.shadowR) / SHADOW_SIZE;
    gl.uniform1f(u.uShadowFadeScale, this.shadowFadeScale);
    gl.uniform1f(u.uShadowNormal, texel * SHADOW_NORMAL_TEXELS);
    // Convert the bias along the ray to texture depth in either projection.
    gl.uniform1f(u.uShadowBias, SHADOW_BIAS_TEXELS * texel * this.shadowDepthScale);
    gl.uniform1f(u.uShadowSoft, this.horizonShadows ? 0 : Math.max(SHADOW_PENUMBRA.RADIUS_M, SHADOW_PENUMBRA.MIN_TEXELS * texel) / (2 * this.shadowR));
    const [tr, tg, tb] = SHADOW_PENUMBRA.TINT;
    // Keep the transition between warm snow and cool shade free of a painted fringe in winter light.
    const tint = 1 - (this.light?.winterSun ?? 0);
    gl.uniform4f(u.uPenumbra, 1 + (tr - 1) * tint, 1 + (tg - 1) * tint, 1 + (tb - 1) * tint, SHADOW_PENUMBRA.MIX);
    gl.uniform1f(u.uPenumbraSat, 1 + (SHADOW_PENUMBRA.SAT - 1) * tint);
  }

  /** Q12: "MSAA" = 2x supersampled world pass, averaged 2×2 down to the screen. */
  setMsaa(enabled: boolean): void {
    if (enabled === this.msaa) return;
    this.msaa = enabled;
    if (this.width > 0) this.alloc();
  }

  /**
   * Experimental XDR output (see hdr): on only where output-mode.ts allows it, SDR everywhere else.
   * With WebGL drawingBufferToneMapping the canvas itself is put in extended mode; without it (Chrome)
   * a tiny WebGPU canvas puts the page in HDR mode (xdr-trigger.ts), which takes a moment to set up:
   * hdr turns on when it is ready, and stays off where WebGPU can't.
   */
  setHdr(enabled: boolean): void {
    this.hdrWanted = enabled;
    this.updateHdr();
  }

  /** what decides the output now (output-mode.ts) */
  private hdrConditions(): HdrConditions {
    return {
      wanted: this.hdrWanted,
      browser: this.hdrSupported && !this.triggerFailed,
      display: this.hdrDisplay,
      page: this.nativeToneMapping() || this.trigger !== null,
    };
  }

  private nativeToneMapping(): boolean {
    return typeof (this.gl as HdrGl).drawingBufferToneMapping === 'function';
  }

  /** the output this frame: 'hdr' or 'sdr' */
  get output(): OutputMode {
    return this.hdr ? 'hdr' : 'sdr';
  }

  /** why the output is SDR, null when it is HDR (the settings screen says it) */
  get hdrBlocker(): HdrBlocker | null {
    return hdrBlocker(this.hdrConditions());
  }

  private updateHdr(): void {
    const c = this.hdrConditions();
    // the page is put in extended range only while HDR could otherwise be shown
    const needTrigger = c.wanted && c.browser && c.display && !this.nativeToneMapping();
    if (!needTrigger && this.trigger) {
      this.trigger.destroy();
      this.trigger = null;
    }
    if (needTrigger && !this.trigger && !this.triggerPending) {
      this.triggerPending = true;
      void XdrTrigger.create().then((t) => {
        this.triggerPending = false;
        if (!t) this.triggerFailed = true;
        else this.trigger = t;
        this.updateHdr();
      });
    }
    this.applyHdr(outputMode(this.hdrConditions()) === 'hdr');
  }

  private applyHdr(on: boolean): void {
    if (on === this.hdr) return;
    this.hdr = on;
    (this.gl as HdrGl).drawingBufferToneMapping?.({ mode: on ? 'extended' : 'standard' });
    if (this.width > 0) this.alloc();
  }

  /** brightness of a light source × SDR white: 1 without HDR */
  /**
   * The sun as a glint off a shiny surface sees it this frame: its direction, its strength through the
   * weather 0..1 (none below the horizon) and the glint's colour 0..255 (the water glitter's core, paler).
   */
  sunGlint(height: number): { dir: vec3; strength: number; rgb: [number, number, number] } {
    const l = this.light;
    const up = Math.min(1, Math.max(0, (this.sunDir[1] + 0.01) / 0.06));
    const g = l?.glitter;
    const rgb: [number, number, number] = g ? [255 * (0.5 + 0.5 * g[1]), 255 * (0.5 + 0.5 * g[2]), 255 * (0.5 + 0.5 * g[3])] : [255, 250, 235];
    return { dir: this.sunDir, strength: l ? directSunAt(height, l.direct[0], this.sunDeck) * up : 0, rgb };
  }

  emission(kind: keyof typeof HDR_EMISSION): number {
    return this.hdr ? HDR_EMISSION[kind] : 1;
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    this.dpr = dpr;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;
    this.alloc();
  }

  private alloc(): void {
    const gl = this.gl;
    const s = this.msaa ? 2 : 1;
    const w = this.width * s, h = this.height * s;
    // the canvas's own buffer: half-float for XDR, 8-bit otherwise (re-set on every resize)
    const hgl = gl as HdrGl;
    if (this.hdrSupported) hgl.drawingBufferStorage!(this.hdr ? gl.RGBA16F : gl.RGBA8, this.width, this.height);
    const [cInternal, cType] = this.hdr ? [gl.RGBA16F, gl.HALF_FLOAT] : [gl.RGBA8, gl.UNSIGNED_BYTE];
    gl.bindTexture(gl.TEXTURE_2D, this.worldTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, cInternal, w, h, 0, gl.RGBA, cType, null);
    gl.bindTexture(gl.TEXTURE_2D, this.depthTex);
    if (this.reversedZ) gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH32F_STENCIL8, w, h, 0, gl.DEPTH_STENCIL, gl.FLOAT_32_UNSIGNED_INT_24_8_REV, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH24_STENCIL8, w, h, 0, gl.DEPTH_STENCIL, gl.UNSIGNED_INT_24_8, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.worldTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, this.depthTex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('World framebuffer incomplete');
    }

    gl.bindTexture(gl.TEXTURE_2D, this.overlayTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, this.width, this.height, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.overlayFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.overlayTex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('Overlay framebuffer incomplete');
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** the street lamps' light map (street-light.ts streetLightMap) round a centre at x, z in the world */
  setStreetLight(map: Uint16Array, cx: number, cz: number): void {
    const gl = this.gl;
    const { SIZE, CELL_M, SLOTS } = STREET_LIGHT;
    const side = SIZE * CELL_M;
    this.streetAt = [cx - side / 2, cz - side / 2, 1 / side];
    gl.activeTexture(gl.TEXTURE0 + STREET_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.streetTex);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, SIZE, SIZE, SLOTS, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, map);
    gl.activeTexture(gl.TEXTURE0);
  }

  setStreetLighting(enabled: boolean, lightMul: number, tint: ArrayLike<number>): void {
    this.streetGain = enabled ? streetGain(lightMul, tint) : NO_STREET_GAIN;
    this.streetWhiteGain = enabled ? streetGain(lightMul, tint, true) : NO_STREET_GAIN;
  }

  private setStreet(u: Uniforms, enabled: boolean): void {
    this.gl.uniform3fv(u.uStreetGain, enabled ? this.streetGain : NO_STREET_GAIN);
    this.gl.uniform3fv(u.uStreetWhiteGain, enabled ? this.streetWhiteGain : NO_STREET_GAIN);
    this.gl.uniform3f(u.uStreet, this.streetAt[0], this.streetAt[1], this.streetAt[2]);
  }

  /** Update the area editor's filter uniforms. Already-loaded meshes use them on the next draw. */
  setAreaStyles(styles: AreaStyles): void {
    const gl = this.gl;
    const filters = new Float32Array(AREA_KINDS.length * 4);
    const modes = new Int32Array(AREA_KINDS.length);
    AREA_KINDS.forEach(({ kind }, i) => {
      const { colour: [r, g, b], strength, mode } = styles[kind];
      filters.set([r / 255, g / 255, b / 255, strength], i * 4);
      modes[i] = BLEND_MODES.indexOf(mode);
    });
    for (const { prog, u } of Object.values(this.world)) {
      gl.useProgram(prog);
      gl.uniform4fv(u['uAreaFilters[0]'], filters);
      gl.uniform1iv(u['uAreaModes[0]'], modes);
    }
  }

  /** The exhaust animates entries in place, while a change of lighting supplies a new LUT. */
  private updateLut(lut: Uint8Array): void {
    const width = 256;
    let first = 0, last = lut.length - 1;
    const previous = this.uploadedLut;
    if (previous) {
      while (first <= last && previous[first] === lut[first]) first++;
      if (first > last) return;
      while (previous[last] === lut[last]) last--;
    }
    const firstPixel = Math.floor(first / 4), lastPixel = Math.floor(last / 4);
    const y = Math.floor(firstPixel / width), rows = Math.floor(lastPixel / width) - y + 1;
    // A change within one row (such as the flame) needs only the span of affected texels.
    const x = rows === 1 ? firstPixel % width : 0;
    const columns = rows === 1 ? lastPixel - firstPixel + 1 : width;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + LUT_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, columns, rows, gl.RGBA, gl.UNSIGNED_BYTE, lut, (y * width + x) * 4);
    gl.activeTexture(gl.TEXTURE0);
    if (previous) previous.set(lut);
    else this.uploadedLut = lut.slice();
  }

  beginFrame(lut: Uint8Array, light: LightUniforms): void {
    const gl = this.gl;
    this.light = light;
    this.solarFocal = 0;
    this.cloudGlowUploaded = false;
    this.waterLevel = undefined;
    this.grassInView = false;
    this.skylineDrawn = false;
    this.mirrorDrawn = false;
    this.mainPlanes = this.skylinePlanes = undefined;
    vec3.zero(this.wetReflection);
    this.trianglesDrawn = 0;
    this.updateLut(lut);
    const s = this.msaa ? 2 : 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.width * s, this.height * s);
    // overlay passes leave depthMask false; depth clears are masked by it
    gl.depthMask(true);
    gl.clearBufferfv(gl.COLOR, 0, new Float32Array([0, 0, 0, 1]));
    gl.clearBufferfi(gl.DEPTH_STENCIL, 0, this.reversedZ ? 0 : 1, 0);
  }

  /** A daytime storm can light a share of the windows before the dusk ramp. */
  setWindowLighting(hourShare: number, solarFade: number, stormDay: boolean): void {
    this.litShare = Math.max(stormDay ? STORM_DAY_LIT : 0, hourShare * solarFade);
    this.litFade = stormDay ? 1 : solarFade;
  }

  /**
   * Sky, sun and moon, and below the horizon the base ground (SKY_FS): a plain surface of one face
   * colour at height `ground.y`, shaded and fogged like terrain, so there is a horizon and a ground
   * whether or not the tiles have loaded. Terrain drawn afterwards covers it.
   */
  /**
   * The true sun and moon directions the world passes light faces by (SUNLIGHT_GLSL) this frame;
   * drawSky sets them, a view without a sky sets them itself before drawing.
   */
  setSunMoon(sunDir: vec3, moonDir: vec3): void {
    vec3.copy(this.sunDir, sunDir);
    vec3.copy(this.skyMoon, moonDir);
  }

  drawSky(view: mat4, proj: mat4, camPos: vec3, sunDir: vec3, moonDir: vec3, ground: BaseGround): void {
    const gl = this.gl;
    mat4.multiply(this.viewProj, proj, view);
    mat4.invert(this.invViewProj, this.viewProj);
    vec3.copy(this.sunDir, sunDir);
    this.solarFocal = this.wire || this.orthoFar !== 0 ? 0 : proj[5] * 0.5;
    if (!this.wire) vec3.set(this.wetReflection, proj[0], proj[5], this.wetness);
    this.fog[0] = ground.fogStart;
    this.fog[1] = ground.fogEnd;

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(this.skyProg);
    gl.uniformMatrix4fv(this.skyU.uInvViewProj, false, this.invViewProj);
    gl.uniform3fv(this.skyU.uCamPos, camPos);
    gl.uniform3fv(this.skyU.uSunDir, sunDir);
    gl.uniform3fv(this.skyU.uMoonDir, moonDir);
    vec3.copy(this.skyMoon, moonDir);
    this.skyCover[0] = Math.max(1, camPos[1] - ground.y);
    this.skyCover[1] = ground.deck?.up ?? 0;
    this.skyCover[2] = ground.deck?.down ?? 0;
    gl.uniform1f(this.skyU.uGroundH, Math.max(1, camPos[1] - ground.y));
    gl.uniform1ui(this.skyU.uGroundRamp, ground.ramp >>> 0);
    gl.uniform1f(this.skyU.uFogStart, ground.fogStart);
    gl.uniform1f(this.skyU.uFogEnd, ground.fogEnd);
    gl.uniform1f(this.skyU.uHazeK, this.hazeK());
    gl.uniform1f(this.skyU.uDeckUp, ground.deck?.up ?? 0);
    gl.uniform1f(this.skyU.uDeckDown, ground.deck?.down ?? 0);
    gl.uniform1ui(this.skyU.uDeckColour, (ground.deck?.colour ?? 0) >>> 0);
    gl.uniform1ui(this.skyU.uDeckUnder, (ground.deck?.under ?? ground.deck?.colour ?? 0) >>> 0);
    this.setCloudGlow(this.skyU);
    gl.uniform1i(this.skyU.uGlow, 0);
    gl.uniform1f(this.skyU.uOriginLat, this.originLat);
    gl.uniform1f(this.skyU.uSeason, this.season);
    this.setLight(this.skyU, false, this.deckSun);
    gl.uniform1f(this.skyU.uSunGlow, this.light?.sunGlow ?? 0);
    gl.uniform1f(this.skyU.uAureole, this.light?.aureole ?? 0);
    gl.uniform1f(this.skyU.uSunEmit, this.emission('sun'));
    // the moon as bright as the lit windows, far below the sun
    gl.uniform1f(this.skyU.uMoonEmit, this.emission('cityLights'));
    gl.bindVertexArray(this.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** the sky points (sky.ts buildSkyPoints: 7 floats each); `at` > 0 replaces the floats from there on */
  setSkyPoints(data: Float32Array, at = 0): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.starsBuf);
    if (at === 0) {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      this.starsCount = data.length / 7;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, at * 4, data);
    }
  }

  /**
   * Stars and planets over the sky drawSky just drew (STARS_VS), added to its colour so they fade
   * with the twilight. `sky`: J2000 → world directions (sky.ts skyMatrix, column-major); `limit`:
   * the faintest magnitude shown; `px`: pixels of the smallest point (device pixel ratio).
   */
  drawStars(sky: Float32Array, limit: number, px: number): void {
    if (this.starsCount === 0 || this.orthoFar > 0) return;
    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    // add the colour, keep the sky's alpha (the silhouette pass reads it)
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    gl.useProgram(this.starsProg);
    gl.uniformMatrix3fv(this.starsU.uSky, false, sky);
    gl.uniformMatrix4fv(this.starsU.uViewProj, false, this.viewProj);
    gl.uniform3fv(this.starsU.uSunDir, this.sunDir);
    gl.uniform3fv(this.starsU.uMoonDir, this.skyMoon);
    gl.uniform1f(this.starsU.uLimit, limit);
    gl.uniform1f(this.starsU.uPx, px * (this.msaa ? 2 : 1));
    gl.uniform1f(this.starsU.uGroundH, this.skyCover[0]);
    gl.uniform1f(this.starsU.uDeckUp, this.skyCover[1]);
    gl.uniform1f(this.starsU.uDeckDown, this.skyCover[2]);
    gl.bindVertexArray(this.starsVao);
    gl.drawArrays(gl.POINTS, 0, this.starsCount);
    gl.disable(gl.BLEND);
  }

  drawRailGround(
    view: mat4, proj: mat4, camPos: vec3, fogStart: number, fogEnd: number,
    draw: (tile: (mesh: Mesh, offset: vec3 | vec4) => void) => void,
  ): void {
    if (this.wire) return;
    const gl = this.gl, { prog, u } = this.railGround;
    gl.useProgram(prog);
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    gl.uniform3fv(u.uCamPos, camPos);
    gl.uniform1f(u.uOrthoFar, this.orthoFar);
    gl.uniform1f(u.uFogStart, fogStart);
    gl.uniform1f(u.uFogEnd, fogEnd);
    gl.uniform1f(u.uHazeK, this.hazeK());
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.STENCIL_TEST);
    // A covered sample can pass only once, including where strips from different tiles overlap.
    gl.stencilFunc(gl.EQUAL, 0, 1);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
    gl.enable(gl.BLEND);
    // Multiply the ground colour while preserving the destination alpha used for silhouettes.
    gl.blendFuncSeparate(gl.ZERO, gl.SRC_COLOR, gl.ZERO, gl.ONE);
    draw((mesh, offset) => {
      setPlacement(gl, u.uOffset, offset);
      this.drawMesh(mesh, false);
      this.trianglesDrawn += mesh.vertexCount / 3;
    });
    gl.disable(gl.BLEND);
    gl.disable(gl.STENCIL_TEST);
    gl.depthMask(true);
  }

  drawWorld(
    mesh: Mesh,
    /** xyz: position in the world; w: yaw of the mesh frame (0 when absent) */
    offset: vec3 | vec4,
    view: mat4,
    proj: mat4,
    camPos: vec3,
    sunDir: vec3,
    fogStart: number,
    fogEnd: number,
    /** terrain tiles: edges (bits 1 n, 2 s, 4 w, 8 e) stitched to a coarser neighbour */
    coarse = 0,
    /** false: depth-tested but leaves no depth */
    depthWrite = true,
    /** Blend coverage supplied by the fragment shader, for rails and sleepers. */
    blendCoverage = false,
  ): void {
    const gl = this.gl;
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(depthWrite);
    if (mesh.cloud && this.complexClouds && !this.wire) {
      const { prog, u } = this.cloudProgram, cloud = mesh.cloud;
      if (!this.cloudTileCount) {
        const mirror = view === this.mirrorView.view;
        const target = mirror ? this.cloudMirror ??= new CloudTarget(gl) : this.cloudTarget ??= new CloudTarget(gl);
        target.begin(gl, this.width, this.height, this.reversedZ, mirror);
        this.hasPuffs = false;
        gl.useProgram(prog);
        if (!this.cloudNoise) {
          const n = CLOUD_NOISE_SIZE;
          this.cloudNoise = must(gl.createTexture(), 'cloud noise');
          gl.activeTexture(gl.TEXTURE0 + CLOUD_NOISE_UNIT);
          gl.bindTexture(gl.TEXTURE_3D, this.cloudNoise);
          gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, n, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, cloudNoisePixels());
          gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.generateMipmap(gl.TEXTURE_3D);
          gl.activeTexture(gl.TEXTURE0);
          gl.uniform1i(u.uCloudNoise, CLOUD_NOISE_UNIT);
          gl.uniform1i(u.uLut, LUT_UNIT);
        }
        gl.uniformMatrix4fv(u.uView, false, view);
        gl.uniformMatrix4fv(u.uProj, false, proj);
        gl.uniform3fv(u.uCamPos, camPos);
        gl.uniform1f(u.uFogStart, fogStart);
        gl.uniform1f(u.uFogEnd, fogEnd);
        gl.uniform1f(u.uHazeK, this.hazeK());
        this.setLight(u);
        this.setCloudGlow(u);
      }
      // Keep the tile placements for the back layer, reusing slots across frames.
      const sun = this.underDeck ? this.deckSun : 0;
      const tile = this.cloudTiles[this.cloudTileCount++] ??= { mesh, offset, sun };
      tile.mesh = mesh;
      tile.offset = offset;
      tile.sun = sun;
      this.hasPuffs ||= cloud.count > 0;
      this.drawCloudTile(mesh, offset, sun);
      return;
    }
    // the lightest variant that has what these faces need
    const citySurface = this.cityFlight && mesh.citySurface && !this.wire && !this.wetness && !this.streetGain[0] && this.windows !== 'lit';
    const variant = citySurface ? 'citySurface' : this.bare ? 'bare' : this.speckle ? 'ground'
      : mesh.opaque ?? (this.windows !== 'off' ? 'houses' : 'full');
    const { prog, u } = this.world[variant];
    gl.useProgram(prog);
    if (u.uVegetationBlend) {
      const enabled = this.vegetationEnabled && !this.wire;
      if (enabled && !this.vegetationTexture) this.vegetationTexture = this.createVegetationTexture();
      gl.uniform1f(u.uVegetationBlend, this.vegetationBlend);
      gl.uniform1i(u.uVegetationEnabled, enabled ? 1 : 0);
    }
    if (u.uCropEdges) {
      this.bindCropEdges(mesh.cropEdges);
      gl.uniform1i(u.uGroundPatterns, this.groundTransitions ? 1 : 0);
    }
    if (u.uEdgeNoiseTextured) gl.uniform1i(u.uEdgeNoiseTextured, this.texturedEdgeNoise ? 1 : 0);
    if (u.uGroundBlend) {
      gl.uniform1i(u.uGroundBlend, this.groundTransitions && !this.wire ? 1 : 0);
      gl.uniform1i(u.uSnowEdge, this.snowTransitions && !this.wire && (this.speckle || this.roads) ? 1 : 0);
    }
    if (this.bare && !this.cloudGlowUploaded) {
      this.setCloudGlow(u);
      this.cloudGlowUploaded = true;
    }
    gl.uniform1i(u.uCoarse, coarse);
    gl.uniform1f(u.uOrthoFar, this.orthoFar);
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    setPlacement(gl, u.uOffset, offset);
    gl.uniform3fv(u.uCamPos, camPos);
    gl.uniform3fv(u.uSunDir, sunDir);
    gl.uniform1f(u.uFogStart, fogStart);
    gl.uniform1f(u.uFogEnd, fogEnd);
    gl.uniform1f(u.uHazeK, this.hazeK());
    gl.uniform1i(u.uGlow, this.nightGlow ? 1 : 0);
    gl.uniform1f(u.uOriginLat, this.originLat);
    gl.uniform1f(u.uSeason, this.season);
    if (u.uVegetationDryness) gl.uniform1f(u.uVegetationDryness, this.vegetationDryness);
    if (u.uSeasonCooling) gl.uniform1f(u.uSeasonCooling, this.seasonCooling);
    this.setStreet(u, this.speckle || this.roads || this.windows !== 'off' || this.gloss > 0);
    // the terrain and the OSM areas (speckle) take the season; a deck overhead, the sun behind it
    this.setLight(u, this.speckle, this.underDeck ? this.deckSun : 0);
    this.setRim(u, this.selfLit ? 0 : this.rimWeight);
    gl.uniform1i(u.uTwoSided, this.selfLit ? 0 : 1);
    gl.uniform1f(u.uSelfLit, this.selfLit ? 1 : 0);
    gl.uniform1i(u.uLampLens, mesh.lampLens ? 1 : 0);
    gl.uniform1f(u.uOutlined, this.outlined ? 1 : 0);
    // Mixed world meshes carry their signal lenses as self-lit faces.
    gl.uniform1f(u.uEmit, this.selfLit ? this.selfLitGain : this.emission('trafficLights'));
    const blend = this.additive || this.opacity < 1 || blendCoverage;
    gl.uniform1f(u.uClear, this.additive ? 0 : 1 - this.opacity);
    gl.uniform1f(u.uGloss, this.gloss);
    gl.uniform1f(u.uSunEmit, this.emission('sun'));
    if (blend) {
      gl.enable(gl.BLEND);
      // colour blended or added; the destination's alpha (silhouette marks) left as it is
      if (this.additive) gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
      else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
      gl.depthMask(false);
    }
    gl.uniform1i(u.uWindows, this.windows === 'lit' ? 2 : this.windows === 'glass' ? 1 : 0);
    gl.uniform1f(u.uWinEmit, this.emission('cityLights'));
    gl.uniform1f(u.uLitShare, this.litShare);
    gl.uniform1f(u.uLitFade, this.litFade);
    gl.uniform1i(u.uSpeckle, this.speckle ? 1 : 0);
    if (this.speckle && u.uParkingShift) gl.uniform3fv(u.uParkingShift, this.roadShift as number[]);
    const wet = this.roads || this.windows !== 'off' || this.speckle ? this.wetness : 0;
    gl.uniform2f(u.uWetness, wet, this.reflecting ? 1 : 0);
    if (u.uPuddleFrame) gl.uniform4fv(u.uPuddleFrame, this.puddles.transform);
    if (u.uLandscapeShift) gl.uniform2fv(u.uLandscapeShift, this.puddles.landscapeShift);
    gl.uniform1i(u.uEaveShading, this.eaveShading ? 1 : 0);
    // light sources and glints are not shaded
    this.setShadow(u, !this.selfLit && !this.additive);
    this.setWire(u);
    if (!this.wire && this.unweldedVaos.size) this.dropUnwelded();
    const skyline = view === this.skyline.view;
    if (mesh.cells && !skyline) this.mainPlanes ??= frustumPlanes(mat4.multiply(this.cellVP, proj, view));
    const range = skyline ? 2 * WATER_REFLECTION_M
      : this.cityFlight && mesh.groundDrape && this.speckle ? CITY_DRAPE_M
      : this.orthoFar === 0 ? mesh.detailRange : undefined;
    this.trianglesDrawn += this.drawMesh(mesh, this.wire !== undefined, offset, camPos,
      skyline ? this.skylinePlanes : this.mainPlanes, range, skyline ? this.mainPlanes : undefined) / 3;
    if (blend) gl.disable(gl.BLEND);
    if (!depthWrite || blend) gl.depthMask(true);
  }

  /** Each batch covers all shown tiles. Far vehicles are one paint point by day, two lamps at night. */
  drawCars(
    vao: WebGLVertexArrayObject,
    count: number,
    fraction: number,
    near: boolean,
    pointSize: number,
    view: mat4,
    proj: mat4,
    camPos: vec3,
    sunDir: vec3,
    fogStart: number,
    fogEnd: number,
  ): void {
    const gl = this.gl;
    const u = this.carU;
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(near);
    gl.useProgram(this.carProg);
    gl.uniform1f(u.uOrthoFar, this.orthoFar);
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    gl.uniform3fv(u.uCamPos, camPos);
    gl.uniform3fv(u.uSunDir, sunDir);
    gl.uniform1f(u.uFogStart, fogStart);
    gl.uniform1f(u.uFogEnd, fogEnd);
    gl.uniform1f(u.uHazeK, this.hazeK());
    gl.uniform1i(u.uGlow, this.nightGlow ? 1 : 0);
    gl.uniform1f(u.uOriginLat, this.originLat);
    gl.uniform1f(u.uSeason, this.season);
    gl.uniform1f(u.uCarTime, fraction);
    gl.uniform1f(u.uEmit, this.emission('cityLights'));
    this.setStreet(u, near);
    this.setLight(u);
    this.setRim(u, this.rimTreeWeight);
    gl.uniform1i(u.uTwoSided, 0);
    gl.uniform1f(u.uOutlined, 0);
    this.setShadow(u, near);
    this.setWire(u);
    gl.bindVertexArray(vao);
    if (near) {
      gl.uniform1f(u.uCarPoint, 0);
      gl.drawArraysInstanced(gl.TRIANGLES, CAR_MESH.first, CAR_MESH.count, count);
      this.trianglesDrawn += (CAR_MESH.count / 3) * count;
    }
    if (pointSize > 0 || !near) {
      gl.depthMask(false);
      gl.uniform1f(u.uCarPoint, pointSize);
      gl.drawArraysInstanced(gl.POINTS, CAR_LIGHT_POINTS.first, pointSize > 0 ? CAR_LIGHT_POINTS.count : 1, count);
      gl.depthMask(true);
    }
  }

  /** Draws a static-baked AI aircraft rotated and placed on the GPU. */
  drawAircraft(
    mesh: Mesh,
    pos: vec3,
    rot: mat3,
    view: mat4,
    proj: mat4,
    camPos: vec3,
    sunDir: vec3,
    fogStart: number,
    fogEnd: number,
  ): void {
    const gl = this.gl;
    const u = this.aircraftU;
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.useProgram(this.aircraftProg);
    gl.uniform1f(u.uOrthoFar, this.orthoFar);
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    gl.uniform3fv(u.uPos, pos);
    gl.uniformMatrix3fv(u.uRot, false, rot);
    gl.uniform3fv(u.uCamPos, camPos);
    gl.uniform3fv(u.uSunDir, sunDir);
    gl.uniform1f(u.uFogStart, fogStart);
    gl.uniform1f(u.uFogEnd, fogEnd);
    gl.uniform1f(u.uHazeK, this.hazeK());
    gl.uniform1i(u.uGlow, this.nightGlow ? 1 : 0);
    gl.uniform1f(u.uOriginLat, this.originLat);
    gl.uniform1f(u.uSeason, this.season);
    this.setStreet(u, false);
    this.setLight(u);
    this.setRim(u, this.rimWeight);
    gl.uniform1i(u.uTwoSided, 1);
    gl.uniform1f(u.uOutlined, this.outlined ? 1 : 0);
    gl.uniform2f(u.uWetness, 0, this.reflecting ? 1 : 0);
    this.setShadow(u, true);
    this.setWire(u);
    gl.bindVertexArray(mesh.vao);
    gl.drawArrays(gl.TRIANGLES, mesh.first ?? 0, mesh.vertexCount);
    this.trianglesDrawn += mesh.vertexCount / 3;
  }

  private createVegetationTexture(): WebGLTexture {
    const gl = this.gl;
    const texture = must(gl.createTexture(), 'ground vegetation texture');
    gl.activeTexture(gl.TEXTURE0 + VEGETATION_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    const size = VEGETATION_TEXTURE_SIZE;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, size, size, 0, gl.RG, gl.UNSIGNED_BYTE, vegetationTexturePixels());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
    return texture;
  }

  private createFoliageTexture(): WebGLTexture {
    const gl = this.gl;
    const texture = must(gl.createTexture(), 'crown foliage texture');
    const target = gl.TEXTURE_2D_ARRAY;
    gl.activeTexture(gl.TEXTURE0 + FOLIAGE_UNIT);
    gl.bindTexture(target, texture);
    const size = FOLIAGE_TEXTURE_SIZE;
    gl.texImage3D(target, 0, gl.RG8, size, size, FOLIAGE_TEXTURE_LAYERS, 0, gl.RG, gl.UNSIGNED_BYTE, foliageTexturePixels());
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.generateMipmap(target);
    gl.activeTexture(gl.TEXTURE0);
    return texture;
  }

  private bindCropEdges(edges = this.emptyCropEdges): void {
    if (edges === this.boundCropEdges) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + CROP_EDGES_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, edges);
    gl.activeTexture(gl.TEXTURE0);
    this.boundCropEdges = edges;
  }

  private initSurfaceNoise(unit: number, size: number, pixels: Uint8Array<ArrayBuffer>): void {
    const gl = this.gl;
    const tex = must(gl.createTexture(), 'surface noise');
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
  }

  private createGrass() {
    const gl = this.gl;
    const depth = (src: string) => this.reversedZ ? src.replace('#version 300 es\n', '#version 300 es\n#define REVERSED_Z 1\n') : src;
    const blades = createProgram(gl, depth(GRASS_VS), depth(GRASS_FS));
    const surface = createProgram(gl, depth(GRASS_SURFACE_VS), GRASS_SURFACE_FS);
    const u = uniformMap(gl, blades, [
      'uSurface', 'uView', 'uProj', 'uCamPos', 'uNear', 'uTime', 'uWind', 'uOrthoFar', 'uOriginLat', 'uSeason', 'uVegetationDryness', 'uSeasonCooling', 'uVegetationBlend',
      'uFogStart', 'uFogEnd', 'uHazeK', 'uLut', 'uLight', 'uHaze', 'uSat', ...SUNLIGHT_UNIFORMS, ...SHADOW_UNIFORMS,
    ]);
    gl.useProgram(blades);
    gl.uniform1i(u.uSurface, GRASS_UNIT);
    gl.uniform1i(u.uLut, LUT_UNIT);
    gl.uniform1i(u.uShadowMap, SHADOW_UNIT);
    const surfaceU = uniformMap(gl, surface, ['uOffset', 'uCoarse', 'uCamPos', 'uCapture', 'uCropEdges', 'uGroundBlend', 'uGroundPatterns', 'uSnowEdge', 'uEdgeNoise', 'uEdgeNoiseTextured', 'uOriginLat', 'uSeason', 'uPuddleFrame']);
    gl.useProgram(surface);
    gl.uniform1i(surfaceU.uCropEdges, CROP_EDGES_UNIT);
    gl.uniform1i(surfaceU.uEdgeNoise, EDGE_NOISE_UNIT);

    const tex = must(gl.createTexture(), 'grass surface texture');
    gl.activeTexture(gl.TEXTURE0 + GRASS_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32UI, GRASS_MAP_SIZE, GRASS_MAP_SIZE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.activeTexture(gl.TEXTURE0);
    const fbo = must(gl.createFramebuffer(), 'grass surface framebuffer');
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    // Clipped covers overlap. Resolve their existing ground levels independently of draw order.
    const levels = must(gl.createRenderbuffer(), 'grass cover levels');
    gl.bindRenderbuffer(gl.RENDERBUFFER, levels);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, GRASS_MAP_SIZE, GRASS_MAP_SIZE);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, levels);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Grass surface framebuffer is incomplete');
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);

    const cells = new Int32Array(GRASS_PATCH_CAPACITY * 2);
    const buffer = must(gl.createBuffer(), 'grass patch origins');
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, cells.byteLength, gl.STREAM_DRAW);
    const vao = must(gl.createVertexArray(), 'grass VAO');
    gl.bindVertexArray(vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribDivisor(0, 1);
    const indices = grassPatchIndices();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, must(gl.createBuffer(), 'grass patch indices'));
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return {
      fbo, blades, surface, u, vao, buffer, cells, counts: new Uint16Array(GRASS_DRAWS.length), viewProj: mat4.create(),
      surfaceU, indexCount: indices.length, capture: new Int32Array(4),
    };
  }

  drawGrass(
    surfaces: IterableIterator<GrassSurface>, masks: Iterable<GrassSurface> | undefined,
    view: mat4, proj: mat4, camPos: vec3, fogStart: number, fogEnd: number, windFromDeg = 60, windMs = 1,
  ): void {
    if (this.wire || this.orthoFar > 0 || this.vegetationBlend >= 1) return;
    const first = surfaces.next();
    if (first.done) return;
    const gl = this.gl, grass = this.grass ??= this.createGrass();
    const { surfaceU } = grass;

    // Cull in eye-relative coordinates so the small patches retain precision after a rebase.
    const vp = mat4.copy(grass.viewProj, view);
    vp[12] = vp[13] = vp[14] = 0;
    const planes = frustumPlanes(mat4.multiply(vp, proj, vp));
    const { capture } = grass;
    capture[0] = capture[1] = GRASS_MAP_SIZE;
    capture[2] = capture[3] = 0;
    let patches = 0;
    for (let i = 0; i < GRASS_DRAWS.length; i++) {
      const { range, spacing } = GRASS_DRAWS[i];
      const count = writeGrassPatches(grass.cells, patches, planes, camPos[0], camPos[2], range, spacing, capture);
      grass.counts[i] = count;
      patches += count;
    }
    if (!patches) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, grass.fbo);
    gl.viewport(0, 0, GRASS_MAP_SIZE, GRASS_MAP_SIZE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.clearBufferfv(gl.DEPTH, 0, this.reversedZ ? CLEAR_DEPTH_ZERO : CLEAR_DEPTH_ONE);
    gl.clearBufferuiv(gl.COLOR, 0, CLEAR_GRASS_SURFACE);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(capture[0], capture[1], capture[2] - capture[0], capture[3] - capture[1]);
    gl.useProgram(grass.surface);
    gl.uniform3fv(surfaceU.uCamPos, camPos);
    gl.uniform1f(surfaceU.uOriginLat, this.originLat);
    gl.uniform1f(surfaceU.uSeason, this.season);
    gl.uniform1i(surfaceU.uGroundBlend, this.groundTransitions && !this.wire ? 1 : 0);
    gl.uniform1i(surfaceU.uSnowEdge, this.snowTransitions ? 1 : 0);
    gl.uniform1i(surfaceU.uGroundPatterns, this.groundTransitions ? 1 : 0);
    gl.uniform4fv(surfaceU.uPuddleFrame, this.puddles.transform);
    gl.uniform1i(surfaceU.uEdgeNoiseTextured, this.texturedEdgeNoise ? 1 : 0);
    for (let next: IteratorResult<GrassSurface> = first; !next.done; next = surfaces.next()) {
      const { mesh, offset, coarse } = next.value;
      gl.uniform1i(surfaceU.uCapture, mesh.groundDrape ? GRASS_CAPTURE.drape : GRASS_CAPTURE.terrain);
      setPlacement(gl, surfaceU.uOffset, offset);
      gl.uniform1i(surfaceU.uCoarse, coarse ?? 0);
      this.bindCropEdges(mesh.cropEdges);
      this.drawMesh(mesh, false, offset, camPos, [], Math.sqrt(3) * GRASS_RANGE_M);
    }
    if (masks) {
      gl.disable(gl.DEPTH_TEST);
      gl.uniform1i(surfaceU.uCapture, GRASS_CAPTURE.mask);
      gl.uniform1i(surfaceU.uCoarse, 0);
      for (const { mesh, offset } of masks) {
        setPlacement(gl, surfaceU.uOffset, offset);
        this.drawMesh(mesh, false);
      }
    }

    gl.disable(gl.SCISSOR_TEST);
    const scale = this.msaa ? 2 : 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.width * scale, this.height * scale);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.useProgram(grass.blades);
    const { u } = grass;
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    gl.uniform3fv(u.uCamPos, camPos);
    gl.uniform1f(u.uTime, this.time);
    gl.uniform1f(u.uVegetationBlend, this.vegetationBlend);
    const wind = windFromDeg * Math.PI / 180;
    gl.uniform3f(u.uWind, -Math.sin(wind), Math.cos(wind), windMs);
    gl.uniform1f(u.uOriginLat, this.originLat);
    gl.uniform1f(u.uSeason, this.season);
    gl.uniform1f(u.uVegetationDryness, this.vegetationDryness);
    gl.uniform1f(u.uSeasonCooling, this.seasonCooling);
    gl.uniform1f(u.uFogStart, fogStart);
    gl.uniform1f(u.uFogEnd, fogEnd);
    gl.uniform1f(u.uHazeK, this.hazeK());
    this.setLight(u, true);
    this.setShadow(u, true);
    gl.bindVertexArray(grass.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, grass.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, grass.cells, 0, patches * 2);
    let firstPatch = 0;
    for (let i = 0; i < GRASS_DRAWS.length; i++) {
      const count = grass.counts[i];
      if (!count) continue;
      const { near, vertices } = GRASS_DRAWS[i];
      const instances = count * GRASS_PATCH_INSTANCES;
      gl.uniform1i(u.uNear, near ? 1 : 0);
      gl.vertexAttribIPointer(0, 2, gl.INT, 0, firstPatch * 2 * Int32Array.BYTES_PER_ELEMENT);
      if (near) gl.drawElementsInstanced(gl.TRIANGLES, grass.indexCount, gl.UNSIGNED_SHORT, 0, count);
      else gl.drawArraysInstanced(gl.TRIANGLES, 0, vertices * GRASS_PATCH_INSTANCES, count);
      this.trianglesDrawn += (vertices - 2) * instances;
      firstPatch += count;
    }
    this.grassInView = true;
  }

  /** Q36: instanced trees of one type: its `vertexCount` geometry vertices from `first`, `count` instances. */
  drawTrees(
    vao: WebGLVertexArrayObject,
    count: number,
    first: number,
    vertexCount: number,
    /** xyz: position in the world; w: yaw of the mesh frame (0 when absent) */
    offset: vec3 | vec4,
    view: mat4,
    proj: mat4,
    camPos: vec3,
    sunDir: vec3,
    fogStart: number,
    fogEnd: number,
    type: number,
    /** the instances of the whole run, of which `count` are the first: far trees thinned (TREE_THIN); 0: all drawn as they are */
    thinCount = 0,
    detail?: DetailDraws,
    detailScale = 1,
    proxy?: { first: number; count: number },
    treeRange?: number,
  ): void {
    const gl = this.gl;
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.useProgram(this.treeProg);
    const foliageLayer = this.foliageEnabled && !this.wire ? (FOLIAGE_LAYER[type] ?? -1) : -1;
    if (foliageLayer >= 0 && !this.foliageTexture) this.foliageTexture = this.createFoliageTexture();
    gl.uniform1i(this.treeU.uFoliageLayer, foliageLayer);
    gl.uniform1f(this.treeU.uThinCount, thinCount);
    gl.uniform2f(this.treeU.uTurbine, this.turbineAngle, this.turbineYaw);
    gl.uniform1f(this.treeU.uOrthoFar, this.orthoFar);
    gl.uniformMatrix4fv(this.treeU.uView, false, view);
    gl.uniformMatrix4fv(this.treeU.uProj, false, proj);
    setPlacement(gl, this.treeU.uOffset, offset);
    gl.uniform3fv(this.treeU.uCamPos, camPos);
    gl.uniform3fv(this.treeU.uSunDir, sunDir);
    gl.uniform1f(this.treeU.uFogStart, fogStart);
    gl.uniform1f(this.treeU.uFogEnd, fogEnd);
    gl.uniform1f(this.treeU.uHazeK, this.hazeK());
    gl.uniform1i(this.treeU.uGlow, this.nightGlow ? 1 : 0);
    gl.uniform1f(this.treeU.uOriginLat, this.originLat);
    gl.uniform1f(this.treeU.uSeason, this.season);
    gl.uniform1f(this.treeU.uVegetationDryness, this.vegetationDryness);
    gl.uniform1f(this.treeU.uSeasonCooling, this.seasonCooling);
    gl.uniform1f(this.treeU.uAutumnCrown, type === TREE.BROADLEAF || type === TREE.SHRUB ? 1 : type === TREE.PALM ? 0.5 : 0);
    if (type === INSTANCE.CHRISTMAS_TREE) {
      gl.uniform1f(this.treeU.uEmit, this.hdr ? CHRISTMAS_TREE.HDR_EMISSION : 1);
      // Size against the resolved output, including when rendering at twice its resolution.
      gl.uniform1f(this.treeU.uOutputHeight, this.height);
    }
    this.setStreet(this.treeU, true);
    this.setLight(this.treeU, true);
    this.setRim(this.treeU, this.rimTreeWeight);
    gl.uniform1i(this.treeU.uTwoSided, 1);
    gl.uniform1f(this.treeU.uOutlined, 0);
    this.setShadow(this.treeU, true);
    this.setWire(this.treeU);
    this.drawTreeRun(this.treeU, vao, first, vertexCount, count, type, detail, detailScale, proxy, treeRange);
    this.trianglesDrawn += (vertexCount + (proxy?.count ?? 0)) * count / 3;
    if (detail?.middle) this.trianglesDrawn += detail.middle.vertices * detail.middle.count / 3;
    if (detail?.near) this.trianglesDrawn += detail.near.vertices * detail.near.count / 3;
  }

  /** Depth-tested light points, lines, and the solid fixtures that replace nearby aerodrome points. */
  drawLights(
    vao: WebGLVertexArrayObject,
    count: number,
    /** xyz: position in the world; w: yaw of the mesh frame (0 when absent) */
    offset: vec3 | vec4,
    view: mat4,
    proj: mat4,
    camPos: vec3,
    pointSize: number,
    on: boolean,
    mode: 'points' | 'lines' | 'airfieldPoints' | 'airfieldFixtures' | 'aircraftPoints' | 'aircraftLights' = 'points',
    /** pull toward the eye, metres: [constant, per metre of distance] (POINTS_VS uPull) */
    pull: readonly [number, number] = [0, 0],
    lighting?: CityPointLighting,
  ): void {
    const gl = this.gl;
    const fixtures = mode === 'airfieldFixtures', dots = !fixtures && mode !== 'lines';
    const attachedLights = mode === 'aircraftLights';
    const aircraft = attachedLights || mode === 'aircraftPoints';
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(fixtures || mode === 'aircraftPoints');
    gl.useProgram(this.pointsProg);
    gl.uniform1i(this.pointsU.uAircraftPoint, attachedLights ? 2 : aircraft ? 1 : 0);
    gl.uniform1i(this.pointsU.uRound, dots ? 1 : 0);
    gl.uniform1i(this.pointsU.uAirfieldLod, fixtures ? 1 : mode === 'airfieldPoints' ? -1 : 0);
    const fbHeight = this.height * (this.msaa ? 2 : 1);
    gl.uniform1f(this.pointsU.uFbH, fbHeight);
    gl.uniform1f(this.pointsU.uCell, lighting?.windowCellM ?? FAR_WINDOWS.CELL_M);
    gl.uniform1i(this.pointsU.uRoofLights, lighting?.roofLights ? 1 : 0);
    gl.uniform1f(this.pointsU.uLampFree, lighting?.lampFreePathM ?? 0);
    gl.uniform1f(this.pointsU.uLampRange, lighting?.lampRangeM ?? 0);
    gl.uniform1f(this.pointsU.uFogStart, lighting?.fog[0] ?? 1e9);
    gl.uniform1f(this.pointsU.uFogEnd, lighting?.fog[1] ?? 2e9);
    gl.uniform1f(this.pointsU.uHazeK, this.hazeK());
    gl.uniform2f(this.pointsU.uPull, pull[0], pull[1]);
    gl.uniform1f(this.pointsU.uOrthoFar, this.orthoFar);
    gl.uniform1f(this.pointsU.uOriginLat, this.originLat);
    gl.uniform1f(this.pointsU.uSeason, this.season);
    gl.uniformMatrix4fv(this.pointsU.uView, false, view);
    gl.uniformMatrix4fv(this.pointsU.uProj, false, proj);
    setPlacement(gl, this.pointsU.uOffset, offset);
    gl.uniform3fv(this.pointsU.uCamPos, camPos);
    gl.uniform1f(this.pointsU.uPointSize, aircraft ? pointSize * this.dpr * (this.msaa ? 2 : 1) : pointSize);
    gl.uniform1i(this.pointsU.uOn, on ? 1 : 0);
    gl.uniform1f(this.pointsU.uEmit, this.emission(aircraft ? 'aircraftLights' : 'cityLights'));
    gl.uniform1f(this.pointsU.uLitShare, this.litShare);
    gl.uniform1f(this.pointsU.uLitFade, this.litFade);
    this.setLight(this.pointsU);
    gl.bindVertexArray(vao);
    if (fixtures) {
      const vertices = AIRFIELD_LIGHT_GEOMETRY.length / 4;
      gl.drawArraysInstanced(gl.TRIANGLES, 0, vertices, count);
      this.trianglesDrawn += (vertices / 3) * count;
    } else {
      if (aircraft) {
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, attachedLights ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
      }
      gl.drawArrays(dots ? gl.POINTS : gl.LINES, 0, count);
      if (aircraft) gl.disable(gl.BLEND);
    }
    gl.depthMask(true);
  }

  shadowBuildingSilhouettes(instances: { vao: WebGLVertexArrayObject; count: number }, offset: vec4): void {
    const gl = this.gl;
    gl.useProgram(this.shadowBuildingProg);
    setPlacement(gl, this.shadowBuildingU.uOffset, offset);
    gl.bindVertexArray(instances.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxIndex);
    gl.drawElementsInstanced(gl.TRIANGLES, BUILDING_BOX_INDEX.length, gl.UNSIGNED_SHORT, 0, instances.count);
  }

  drawBuildingSilhouettes(
    instances: { vao: WebGLVertexArrayObject; count: number }, offset: vec4, view: mat4, proj: mat4, camPos: vec3,
    fogStart: number, fogEnd: number, pull: readonly [number, number] = [0, 0],
    lod: number = BUILDING_LOD.BOX,
  ): void {
    const gl = this.gl, { prog, u } = this.buildingSilhouette;
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.useProgram(prog);
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    setPlacement(gl, u.uOffset, offset);
    gl.uniform3fv(u.uCamPos, camPos);
    gl.uniform1f(u.uOrthoFar, this.orthoFar);
    gl.uniform2f(u.uPull, pull[0], pull[1]);
    gl.uniform1f(u.uFogStart, fogStart);
    gl.uniform1f(u.uFogEnd, fogEnd);
    gl.uniform1f(u.uHazeK, this.hazeK());
    this.setLight(u);
    this.setShadow(u, true);
    gl.uniform1i(u.uBuildingLod, lod);
    gl.uniform2f(u.uWetness, 0, this.reflecting ? 1 : 0);
    gl.uniform1f(u.uOriginLat, this.originLat);
    gl.uniform1f(u.uSeason, this.season);
    gl.bindVertexArray(instances.vao);
    if (lod === BUILDING_LOD.BOX) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxIndex);
      gl.drawElementsInstanced(gl.TRIANGLES, BUILDING_BOX_INDEX.length, gl.UNSIGNED_SHORT, 0, instances.count);
      this.trianglesDrawn += instances.count * (BUILDING_BOX_INDEX.length / 3);
    } else {
      const count = lod === BUILDING_LOD.ROOF ? 6 : 4;
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, count, instances.count);
      this.trianglesDrawn += instances.count * (count - 2);
    }
  }

  /** Conductors as thin antialiased strokes with interpolated world fog. */
  drawWires(
    vao: WebGLVertexArrayObject, count: number, offset: vec4, view: mat4, proj: mat4, camPos: vec3,
    range: number, fogStart: number, fogEnd: number,
  ): void {
    const gl = this.gl, u = this.wiresU;
    const scale = this.msaa ? 2 : 1;
    gl.useProgram(this.wiresProg);
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    setPlacement(gl, u.uOffset, offset);
    gl.uniform3fv(u.uCamPos, camPos);
    gl.uniform1f(u.uOrthoFar, this.orthoFar);
    gl.uniform2f(u.uViewport, this.width * scale, this.height * scale);
    gl.uniform1f(u.uPixelScale, this.dpr * scale);
    gl.uniform1f(u.uRange, range);
    gl.uniform1f(u.uFogStart, fogStart);
    gl.uniform1f(u.uFogEnd, fogEnd);
    gl.uniform1f(u.uHazeK, this.hazeK());
    this.setLight(u);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.bindVertexArray(vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    this.trianglesDrawn += count * 2;
  }

  drawLighthouseBeams(
    instances: Float32Array, count: number, offset: vec4, view: mat4, proj: mat4, camPos: vec3,
  ): void {
    const gl = this.gl;
    const { prog, u, vao, buffer } = this.lighthouseBeam;
    gl.useProgram(prog);
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    setPlacement(gl, u.uOffset, offset);
    gl.uniform3fv(u.uCamPos, camPos);
    gl.uniform1f(u.uOrthoFar, this.orthoFar);
    gl.uniform1f(u.uEmit, this.emission('cityLights'));
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, instances, gl.STREAM_DRAW, 0, count * LIGHTHOUSE_BEAM_STRIDE);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    gl.depthMask(false);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 12, count);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  /**
   * Inside a cloud (Q46): the world drawn so far whited out in `rgb` (0..1) by a dither of
   * `density` 0..1, stepped in eighths (VEIL_FS). Call after the world passes, before beginOverlay.
   */
  drawVeil(density: number, rgb: ArrayLike<number>): void {
    const d = Math.ceil(Math.max(0, Math.min(1, density)) * 8) / 8;
    if (d <= 0) return;
    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.useProgram(this.veilProg);
    gl.uniform1f(this.veilU.uDensity, d);
    gl.uniform3f(this.veilU.uColor, rgb[0], rgb[1], rgb[2]);
    gl.uniform1f(this.veilU.uScale, this.msaa ? 2 : 1);
    gl.bindVertexArray(this.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
  }

  /**
   * Rain or snow round the camera (Q48, PRECIP_VS): `count` particles wrapped in a cube of side
   * `box` m, moved by `offset` (m, accumulated motion of the particles against the camera), each
   * drawn back along `streak` (m), `widthPx` device pixels wide, in `rgb` (0..1). Call after the
   * world passes, before drawVeil.
   */
  drawPrecip(
    view: mat4, proj: mat4, camPos: vec3,
    p: { count: number; box: number; offset: ArrayLike<number>; streak: ArrayLike<number>; widthPx: number; rgb: ArrayLike<number> },
  ): void {
    const count = Math.min(PRECIP_MAX, Math.floor(p.count));
    if (count <= 0) return;
    const gl = this.gl;
    const s = this.msaa ? 2 : 1;
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(this.precipProg);
    gl.uniformMatrix4fv(this.precipU.uView, false, view);
    gl.uniformMatrix4fv(this.precipU.uProj, false, proj);
    gl.uniform3fv(this.precipU.uCamPos, camPos);
    gl.uniform3f(this.precipU.uOffset, p.offset[0], p.offset[1], p.offset[2]);
    gl.uniform3f(this.precipU.uStreak, p.streak[0], p.streak[1], p.streak[2]);
    gl.uniform1f(this.precipU.uBox, p.box);
    gl.uniform3f(this.precipU.uScreen, this.width * s, this.height * s, p.widthPx * s);
    // Keep the reflection source intact. Tag depth-tested samples and colour them at resolve.
    const maskOnly = this.reflecting;
    gl.uniform1i(this.precipU.uMaskOnly, maskOnly ? 1 : 0);
    if (maskOnly) {
      vec3.set(this.precipColor, p.rgb[0], p.rgb[1], p.rgb[2]);
      gl.colorMask(false, false, false, true);
    } else gl.uniform3f(this.precipU.uColor, p.rgb[0], p.rgb[1], p.rgb[2]);
    gl.uniform1f(this.precipU.uOrthoFar, this.orthoFar);
    gl.bindVertexArray(this.precipVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    if (maskOnly) gl.colorMask(true, true, true, true);
    gl.depthMask(true);
  }

  private drawCloudTile(mesh: Mesh, offset: vec3 | vec4, sun: number): void {
    const gl = this.gl, { u } = this.cloudProgram, cloud = mesh.cloud!;
    gl.uniform1f(u.uCloudSun, sun);
    gl.uniform4f(u.uCloudTile, cloud.x, cloud.z, cloud.thickness, cloud.count);
    setPlacement(gl, u.uOffset, offset);
    gl.bindVertexArray(mesh.vao);
    if (cloud.count) {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.FRONT);
      // Reuse the 12 lit vertices across all 20 faces, in both depth passes and both views.
      if (!this.cloudIndex) {
        this.cloudIndex = must(gl.createBuffer(), 'cloud proxy index');
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.cloudIndex);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, CLOUD_PROXY_INDEX, gl.STATIC_DRAW);
      } else gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.cloudIndex);
      gl.drawElementsInstanced(gl.TRIANGLES, CLOUD_PROXY_INDEX.length, gl.UNSIGNED_SHORT, 0, cloud.count);
      gl.cullFace(gl.BACK);
      gl.disable(gl.CULL_FACE);
      this.trianglesDrawn += cloud.count * CLOUD_PROXY_INDEX.length / 3;
    } else {
      gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);
      this.trianglesDrawn += mesh.vertexCount / 3;
    }
  }

  private readonly replayCloudTiles = () => {
    for (let i = 0; i < this.cloudTileCount; i++) {
      const { mesh, offset, sun } = this.cloudTiles[i];
      this.drawCloudTile(mesh, offset, sun);
    }
  };

  finishClouds(mirror = false): void {
    if (!this.cloudTileCount) return;
    const gl = this.gl, { prog, u } = this.cloudCompose;
    const target = mirror ? this.cloudMirror! : this.cloudTarget!;
    // A continuous deck is opaque, so it never needs a second pass on its own.
    if (this.hasPuffs) target.fillBehind(gl, this.reversedZ, this.replayCloudTiles);
    this.cloudTileCount = 0;
    const s = this.msaa ? 2 : 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.width * s, this.height * s);
    if (mirror) {
      // The water pass samples the premultiplied layer directly.
      this.mirrorDrawn = true;
      return;
    }
    gl.enable(gl.BLEND);
    gl.blendColor(0, 0, 0, this.reflecting ? CLOUD_MASK_MAX / 255 : 0);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.CONSTANT_ALPHA, gl.ZERO);
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, target.colour);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, target.depth);
    gl.uniform1i(u.uCloudColour, 0);
    gl.uniform1i(u.uCloudDepth, 1);
    gl.bindVertexArray(this.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.disable(gl.BLEND);
  }

  drawCloudMirror(
    view: mat4, proj: mat4, eye: vec3, sunDir: vec3, fogStart: number, fogEnd: number,
    draw: (planes: Float32Array[], mirrorEye: vec3, tile: (mesh: Mesh, offset: vec4) => void) => void,
  ): void {
    if (!this.complexClouds || this.waterLevel === undefined || !this.reflecting || this.orthoFar > 0 || this.wire) return;
    const m = this.mirrorView, triangles = this.trianglesDrawn;
    m.update(view, proj, eye, this.waterLevel);
    draw(frustumPlanes(m.viewProj), m.eye, (mesh, offset) => {
      this.drawWorld(mesh, offset, m.view, m.proj, m.eye, sunDir, fogStart, fogEnd);
    });
    this.finishClouds(true);
    this.trianglesDrawn = triangles;
  }

  /** Extend water rays past the screen. Only allocate and clear if geometry is submitted. */
  drawSkyline(
    view: mat4, eye: vec3, sunDir: vec3, fogStart: number, fogEnd: number,
    draw: (planes: Float32Array[], tile: (mesh: Mesh, offset: vec4) => void) => void,
  ): void {
    if (!this.waterInView || !this.reflecting || this.orthoFar > 0) return;
    const gl = this.gl, camera = this.skyline;
    if (!this.skylinePlanes) {
      camera.update(view, eye);
      this.skylinePlanes = frustumPlanes(camera.viewProj);
    }
    const triangles = this.trianglesDrawn;
    let bound = false;
    draw(this.skylinePlanes, (mesh, offset) => {
      if (!bound) {
        this.skylineTarget ??= new WaterTarget(gl);
        this.skylineTarget.begin(gl, camera, this.hdr, this.reversedZ, !this.skylineDrawn);
        bound = true;
        this.skylineDrawn = true;
      }
      this.drawWorld(mesh, offset, camera.view, camera.proj, eye, sunDir, fogStart, fogEnd);
    });
    if (!bound) return;
    this.trianglesDrawn = triangles;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    const s = this.msaa ? 2 : 1;
    gl.viewport(0, 0, this.width * s, this.height * s);
  }

  /** Overlay passes (font, vectors: 8-bit palette indices) run between drawWorld and resolve with depth disabled. */
  beginOverlay(): void {
    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.viewport(0, 0, this.width, this.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.overlayFbo);
    gl.clearBufferuiv(gl.COLOR, 0, CLEAR_OVERLAY);
  }

  /** Allocate only on the first frame with nearby water. Keep the target across frames. */
  private traceWater(): void {
    const gl = this.gl;
    const width = Math.ceil(this.width / 2), height = Math.ceil(this.height / 2);
    gl.activeTexture(gl.TEXTURE0 + WATER_REFLECTION_UNIT);
    if (!this.waterReflection) {
      const fbo = must(gl.createFramebuffer(), 'water reflection framebuffer');
      const tex = must(gl.createTexture(), 'water reflection texture');
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.waterReflection = { fbo, tex, width: 0, height: 0, hdr: false };
    }
    const target = this.waterReflection;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    if (target.width !== width || target.height !== height || target.hdr !== this.hdr) {
      gl.bindTexture(gl.TEXTURE_2D, target.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, this.hdr ? gl.RGBA16F : gl.RGBA8, width, height, 0, gl.RGBA,
        this.hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Water reflection framebuffer incomplete');
      target.width = width;
      target.height = height;
      target.hdr = this.hdr;
    }
    // Never sample the active attachment. Unit zero holds the world colour.
    gl.uniform1i(this.dsU.uWaterReflection, 0);
    gl.uniform1i(this.dsU.uWaterPass, 1);
    gl.viewport(0, 0, width, height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.bindTexture(gl.TEXTURE_2D, target.tex);
    gl.uniform1i(this.dsU.uWaterReflection, WATER_REFLECTION_UNIT);
    gl.uniform1i(this.dsU.uWaterPass, 2);
  }

  /** Composite water, wet surfaces, the silhouette rim and the HUD at output resolution. */
  resolve(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    const m = this.viewProj, sun = this.sunDir;
    const sunW = m[3] * sun[0] + m[7] * sun[1] + m[11] * sun[2];
    const outline = this.orthoFar === 0 && this.rim.outline[0] > 0 && sunW > 1e-4;
    const post = this.msaa || outline || this.reflecting;
    const u = post ? this.dsU : this.resolveU;
    gl.useProgram(post ? this.dsProg : this.resolveProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.worldTex);
    gl.uniform1i(u.uWorldTex, 0);
    gl.activeTexture(gl.TEXTURE0 + OVERLAY_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.overlayTex);
    gl.uniform1i(u.uOverlayTex, OVERLAY_UNIT);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.depthTex);
    gl.uniform1i(u.uDepthTex, 1);
    gl.uniform1f(u.uLensEmit, this.emission('solarLens'));
    gl.uniform1f(u.uSunGlow, this.light?.sunGlow ?? 0);
    if (this.solarFocal > 0 && sunW > 1e-4) {
      const x = m[0] * sun[0] + m[4] * sun[1] + m[8] * sun[2];
      const y = m[1] * sun[0] + m[5] * sun[1] + m[9] * sun[2];
      gl.uniform4f(u.uLens, 0.5 + 0.5 * x / sunW, 0.5 + 0.5 * y / sunW,
        SUN_RADIUS_RAD * this.solarFocal / sunW, Math.asin(Math.min(1, Math.max(-1, sun[1]))) * 180 / Math.PI);
    } else gl.uniform4f(u.uLens, 0, 0, 0, 0);
    gl.bindVertexArray(this.triVao);
    if (post) {
      gl.activeTexture(gl.TEXTURE0);
      if (this.mirrorDrawn && this.cloudMirror) {
        const m = this.mirrorView;
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, this.cloudMirror.colour);
        gl.activeTexture(gl.TEXTURE15);
        gl.bindTexture(gl.TEXTURE_2D, this.cloudMirror.depth);
        gl.uniform1i(this.dsU.uMirrorColour, 4);
        gl.uniform1i(this.dsU.uMirrorDepth, 15);
        gl.uniform3f(this.dsU.uMirrorView, m.proj[0], -m.proj[5], m.height);
      } else gl.uniform3f(this.dsU.uMirrorView, 0, 0, 0);
      const skyline = this.skylineDrawn && this.skylineTarget;
      gl.uniform1i(this.dsU.uHasSkyline, skyline ? 1 : 0);
      if (skyline) {
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, skyline.color);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, skyline.depth);
        gl.uniformMatrix4fv(this.dsU.uSkylineProj, false, this.skyline.fromEye);
      }
      gl.uniform1i(this.dsU.uSkylineColor, skyline ? 2 : 0);
      gl.uniform1i(this.dsU.uSkylineDepth, skyline ? 3 : 1);
      gl.uniform1i(this.dsU.uStreetMap, STREET_UNIT);
      this.setStreet(this.dsU, this.waterInView);
      gl.uniform1i(this.dsU.uScale, this.msaa ? 2 : 1);
      gl.uniform3fv(this.dsU.uWetReflection, this.reflecting ? this.wetReflection : NO_SHIFT);
      if (this.reflecting) {
        gl.uniform3fv(this.dsU.uPrecipColor, this.precipColor);
        gl.uniform4fv(this.dsU.uPuddleFrame, this.puddles.transform);
        gl.uniform1f(this.dsU.uTime, this.time);
        gl.uniform3fv(this.dsU.uWaterWind, this.waterWind);
      }
      gl.uniform1f(this.dsU.uClearDusk, this.light?.clearDusk ?? 0);
      gl.uniform3fv(this.dsU.uHaze, this.light?.haze ?? NO_SHIFT);
      // the band's width: CSS pixels (rim.ts outlineCss) → device pixels of this screen (the shader adds the supersampling)
      this.outlineFrame.set(outline ? this.rim.outline : NO_RIM.outline);
      this.outlineFrame[1] = Math.max(1, Math.min(32, Math.round(this.outlineFrame[1] * this.dpr)));
      gl.uniform4fv(this.dsU.uOutline, this.outlineFrame);
      gl.uniform1f(this.dsU.uRimSteps, this.rim.steps);
      gl.uniform3fv(this.dsU.uRimColor, this.rim.colour);
      gl.uniform3fv(this.dsU.uSunDir, this.sunDir);
      gl.uniformMatrix4fv(this.dsU.uViewProj, false, this.viewProj);
      gl.uniformMatrix4fv(this.dsU.uInvViewProj, false, this.invViewProj);
      gl.uniform1f(this.dsU.uFogStart, this.fog[0]);
      gl.uniform1f(this.dsU.uFogEnd, this.fog[1]);
      gl.uniform1f(this.dsU.uHazeK, this.hazeK());
      if (this.reflecting && this.waterInView) this.traceWater();
      else gl.uniform1i(this.dsU.uWaterPass, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (this.mirrorDrawn) {
        gl.activeTexture(gl.TEXTURE15);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
      if (skyline) {
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
    } else {
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    // The depth texture becomes the world's attachment again next frame.
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0 + OVERLAY_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
  }

  private rimShape = new Float32Array(4);
  private outlineFrame = new Float32Array(4);

  private setRim(u: Uniforms, weight: number): void {
    const r = this.rim;
    this.rimShape.set(r.shape);
    this.rimShape[0] *= weight;
    this.gl.uniform4fv(u.uRim, this.rimShape);
    this.gl.uniform1f(u.uRimSteps, r.steps);
    this.gl.uniform3fv(u.uRimColor, r.colour);
  }

  private setCloudGlow(u: Uniforms): void {
    const { count, ground, sources } = this.cloudGlow;
    this.gl.uniform1i(u.uCloudGlowCount, count);
    if (count === 0) return;
    this.gl.uniform1f(u.uCloudGlowGround, ground);
    this.gl.uniform4fv(u['uCloudGlowSources[0]'], sources);
  }

  /** `ground`: the faces are the ground's or what grows on it (the season's shift); `cloudSun`: the sun through a deck */
  private setLight(u: Uniforms, ground = false, cloudSun = 0): void {
    if (!this.light) return;
    const zero = NO_SHIFT;
    this.gl.uniform3fv(u.uGreenShift, ground ? (this.greenShift as number[]) : zero);
    this.gl.uniform3fv(u.uEarthShift, ground ? (this.earthShift as number[]) : zero);
    this.gl.uniform3fv(u.uRampShift, this.roads && !ground ? (this.roadShift as number[]) : zero);
    this.gl.uniform1f(u.uCloudSun, cloudSun);
    this.gl.uniform3fv(u.uLight, this.light.levels);
    this.gl.uniform3fv(u.uHaze, this.light.haze);
    this.gl.uniform1f(u.uSat, this.light.saturation);
    if (u.uSky !== undefined) {
      this.gl.uniform3fv(u.uSun, this.sunDir);
      this.gl.uniform3fv(u.uMoon, this.skyMoon);
      this.gl.uniform4fv(u.uSky, this.light.sky);
      this.gl.uniform2f(u.uSunDeck, this.sunDeck?.base ?? 0, this.sunDeck?.top ?? 0);
      this.gl.uniform4fv(u.uDirect, this.light.direct);
      this.gl.uniform1f(u.uWinterSun, this.light.winterSun);
      this.gl.uniform1f(u.uClearDusk, this.light.clearDusk);
      // the sunset glow turns the fog's haze toward the sky's colour (shaders.ts hazeAt)
      this.gl.uniform1f(u.uSunGlow, this.light.sunGlow);
      this.gl.uniform1f(u.uAureole, this.light.aureole);
    }
    if (u.uGlitter === undefined) return;
    const g = this.light.glitter;
    this.gl.uniform2f(u.uGlitter, g[0], g[7]);
    this.gl.uniform3fv(u.uGlitterSun, this.sunDir);
    this.gl.uniform3f(u.uGlitterCore, g[1], g[2], g[3]);
    this.gl.uniform3f(u.uGlitterEdge, g[4], g[5], g[6]);
    this.gl.uniform1f(u.uTime, this.time);
    this.gl.uniform3fv(u.uWaterWind, this.waterWind);
    if (u.uWaterPatternAxes) {
      this.gl.uniform2f(u.uWaterPatternAxes, this.puddles.transform[2], this.puddles.transform[3]);
      this.gl.uniform2fv(u['uWaterPatternPhase[0]'], this.waterPatternPhase);
    }
  }
}

/** the base ground under the tiles (drawSky) */
/** the most rain or snow particles drawn (precipitation.ts precipParticles) */
export const PRECIP_MAX = 4000;

export interface BaseGround {
  /** its height in world y (m above sea level) */
  y: number;
  /** face colour (palette.ts): sea, or land (with the snow flag) */
  ramp: number;
  fogStart: number;
  fogEnd: number;
  /**
   * overcast decks (Q46) on to the horizon: `up` how far the base of the nearest one above is over
   * the camera, `down` how far the camera is over the top of the nearest one below (0: none), m;
   * `colour` their face colour
   */
  deck?: { up: number; down: number; colour: number; under?: number };
}

/**
 * XDR brightness of the light sources in linear light, × SDR white (shaders.ts emitLight: the hue
 * holds), each capped where its strongest channel reaches shaders.ts HDR_PEAK. A saturated colour
 * (a green navigation light) needs a high gain to get there; white reaches it at HDR_PEAK.
 */
export const HDR_EMISSION = {
  /** navigation lights, beacons, landing light (aircraft-renderer drawLights) */
  aircraftLights: 64,
  /** the exhaust flame */
  flame: 32,
  /** the sun disc */
  sun: 128,
  /** Soft lens scatter and the spectral arc, below the solar core. */
  solarLens: 4,
  /** window, street, beacon and runway lights (drawLights points and lines in the fixed LIGHT colours; lit windows on the walls) */
  cityLights: CITY_LIGHTS_EMIT,
  /** Lit lenses of road and railway signals. */
  trafficLights: 64,
  /** the sun's glints off a turning propeller */
  glint: 64,
} as const;

/** WebGL drawing buffer storage and tone mapping (not yet in TypeScript's DOM lib) */
type HdrGl = WebGL2RenderingContext & {
  drawingBufferStorage?: (internalFormat: number, width: number, height: number) => void;
  drawingBufferToneMapping?: (mapping: { mode: 'standard' | 'extended' }) => void;
};

// Only full and houses need the cutout paths for ice roads, rail overlays and fences.
type WorldVariant = keyof typeof WORLD_VARIANTS;
const WORLD_VARIANTS = {
  roads: ['NO_WINDOWS', 'NO_WATER', 'OPAQUE'],
  solid: ['NO_ROADS', 'NO_WATER', 'OPAQUE'],
  citySurface: [],
  full: [],
  ground: ['NO_ROADS', 'NO_WINDOWS', 'OPAQUE'],
  houses: ['NO_WATER', 'NO_ROADS'],
  bare: ['NO_WATER', 'NO_ROADS', 'NO_WINDOWS', 'NO_WET'],
};

/** EXT_clip_control (not in TypeScript's DOM lib) */
interface ClipControl {
  LOWER_LEFT_EXT: number;
  ZERO_TO_ONE_EXT: number;
  clipControlEXT(origin: number, depth: number): void;
}

/** the glitter path's uniforms (shaders.ts GLITTER_GLSL), set with the light */
const WIRE_UNIFORMS = ['uWire', 'uWireColor', 'uWireFill', 'uWireWidth'];
const STREET_UNIFORMS = ['uStreetMap', 'uStreet', 'uStreetGain', 'uStreetWhiteGain'];
const NO_STREET_GAIN: [number, number, number] = [0, 0, 0];
const GLITTER_UNIFORMS = ['uGlitter', 'uGlitterSun', 'uGlitterCore', 'uGlitterEdge', 'uTime', 'uWaterWind',
  'uWaterPatternAxes', 'uWaterPatternPhase[0]'];
/** the light on faces (shaders.ts SUNLIGHT_GLSL) */
const SUNLIGHT_UNIFORMS = ['uSun', 'uMoon', 'uSky', 'uDirect', 'uSunDeck', 'uWinterSun', 'uClearDusk', 'uSunGlow', 'uAureole', 'uGreenShift', 'uEarthShift', 'uRampShift', 'uCloudSun'];
const CLOUD_GLOW_UNIFORMS = ['uCloudGlowCount', 'uCloudGlowGround', 'uCloudGlowSources[0]'];
const CLEAR_OVERLAY = new Uint32Array(4);
const NO_SHIFT = [0, 0, 0];

const WATER_REFLECTION_UNIT = 16;
const TREE_ATLAS_UNIT = 4; // Water uses only the 2D binding on this unit.
/** texture unit the LUT stays bound to */
const LUT_UNIT = 5;
/** texture unit the shadow map stays bound to */
const SHADOW_UNIT = 6;
/** texture unit the street lamps' light map stays bound to */
const STREET_UNIT = 7;
const CROP_EDGES_UNIT = 8;
const GRASS_UNIT = 9;
const VEGETATION_UNIT = 10;
const FOLIAGE_UNIT = 11;
const ASPHALT_UNIT = 12;
const EDGE_NOISE_UNIT = 13;
const CLOUD_NOISE_UNIT = 14;
const OVERLAY_UNIT = 14; // The persistent cloud binding is 3D, independent of the 2D HUD.
const FOLIAGE_LAYER: Partial<Record<number, number>> = {
  [TREE.BROADLEAF]: 0,
  [TREE.SHRUB]: 0,
  [TREE.SPRUCE]: 1,
  [TREE.PINE]: 1,
  [TREE.CYPRESS]: 1,
  [TREE.PALM]: 2,
  [INSTANCE.CHRISTMAS_TREE]: 1,
};
const CLEAR_DEPTH_ZERO = new Float32Array([0]);
const CLEAR_DEPTH_ONE = new Float32Array([1]);
const CLEAR_GRASS_SURFACE = new Uint32Array(4);
/** the shadow receivers' uniforms (shaders.ts SHADOW_RECEIVE_VS / _FS) */
const SHADOW_UNIFORMS = ['uShadowMat', 'uShadowOn', 'uShadowNormal', 'uShadowBias', 'uShadowMap', 'uShadowFadeScale', 'uShadowSoft', 'uPenumbra', 'uPenumbraSat'];
/** shadow map texels a side */
const SHADOW_SIZE = 2048;
/**
 * the shadow box's half-width, m: SHADOW_MIN_R on the ground (under a metre a texel), growing by
 * SHADOW_R_PER_AGL per metre of the camera's height over it, up to SHADOW_MAX_R
 */
const SHADOW_MIN_R = 600;
const SHADOW_MAX_R = 6000;
const SHADOW_R_PER_AGL = 1.2;
/** the map holds casters this far above its ground and below it, m (clouds included) */
const SHADOW_DEPTH_M = 15000;
/** Switch before a normal city block projects outside the ground map. */
const HORIZON_SUN_Y = 0.1;
const HORIZON_HEIGHT = 0.32;
const HORIZON_DEPTH = 2;

/** Lower end of sunlightAt's visibility ramp, including the dip of the horizon. */
export function shadowSunVisible(sunY: number, top: number): boolean {
  return sunY > Math.sin(-0.01 - Math.sqrt(2 * Math.max(0, top) / 6371000));
}

/**
 * At sunrise and sunset the ground projection divides by nearly zero. Look straight
 * along the rays instead, with a shorter vertical extent to resolve individual floors.
 * Snap the two image axes in light space. Depth increases away from the sun even
 * when the centre of the disc is slightly below the horizon.
 */
export function horizonShadowMatrix(out: mat4, centre: vec3, sun: vec3, r: number): void {
  const [x, y, z] = sun, horizontal = Math.hypot(x, z);
  const w = 1 / (r * horizontal), h = w / HORIZON_HEIGHT, d = -1 / (r * HORIZON_DEPTH);
  mat4.set(out,
    z * w, -x * y * h, x * d, 0,
    0, horizontal * horizontal * h, y * d, 0,
    -x * w, -z * y * h, z * d, 0,
    0, 0, 0, 1);
  const texel = 2 / SHADOW_SIZE;
  for (let i = 0; i < 3; i++) {
    const t = -(out[i] * centre[0] + out[4 + i] * centre[1] + out[8 + i] * centre[2]);
    out[12 + i] = i === 2 ? t : Math.round(t / texel) * texel;
  }
}

/** Project a tile's bounding cylinder onto the same three axes, including finite depth. */
export function horizonShadowSees(m: mat4, x: number, z: number, radius: number, lo: number, hi: number): boolean {
  const y = (lo + hi) * 0.5, half = (hi - lo) * 0.5;
  for (let i = 0; i < 3; i++) {
    const centre = m[i] * x + m[4 + i] * y + m[8 + i] * z + m[12 + i];
    const reach = Math.hypot(m[i], m[8 + i]) * radius + Math.abs(m[4 + i]) * half;
    if (Math.abs(centre) > 1 + reach) return false;
  }
  return true;
}

/** against shadow acne: receivers nudged along their normal and their depth, in shadow texels; casters' slope offset */
const SHADOW_NORMAL_TEXELS = 2;
const SHADOW_BIAS_TEXELS = 2;
const SHADOW_SLOPE = 4;
/**
 * The shadow's edge (SHADOW_RECEIVE_FS sunLit / sunShaded): its taps lie RADIUS_M round the
 * fragment, at least MIN_TEXELS shadow texels (the outline off the texel grid at any height); the
 * penumbra band between shade and sun takes MIX of the way from the shade to the sun, its
 * saturation raised SAT times and its hue pushed toward an orange-leaning red-violet by TINT: a painted edge, the
 * saturated fringe of anime backgrounds, not a measured one.
 */
const SHADOW_PENUMBRA = { RADIUS_M: 0.5, MIN_TEXELS: 1, MIX: 0.45, SAT: 1.6, TINT: [1.16, 0.85, 0.97] };
/** the box's centre lies this share of its half-width ahead of the camera, where it looks */
const SHADOW_AHEAD = 0.4;

/**
 * A caster's shadow reaches a square of the ground's plane, `half` each way round the origin: the
 * caster at (x, z) from height `lo` to `hi` over the plane, the sun's rays running `slant` (east,
 * south) along the ground per metre they climb. The shadow is the stretch from where the foot's
 * falls to where the top's does: clipped against the square, a slab an axis.
 */
export function shadowOnSquare(x: number, z: number, lo: number, hi: number, slant: readonly [number, number], half: number): boolean {
  let t0 = 0, t1 = 1;
  for (const [a, b] of [[x - lo * slant[0], x - hi * slant[0]], [z - lo * slant[1], z - hi * slant[1]]]) {
    const d = b - a;
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(a) > half) return false;
      continue;
    }
    const u = (-half - a) / d, v = (half - a) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
    if (t0 > t1) return false;
  }
  return true;
}

/** uOffset (see PLACE_VS): a vec3 offset places a mesh without turning it */
function setPlacement(gl: WebGL2RenderingContext, loc: WebGLUniformLocation | null, offset: vec3 | vec4): void {
  gl.uniform4f(loc, offset[0], offset[1], offset[2], offset.length > 3 ? (offset as vec4)[3] : 0);
}
