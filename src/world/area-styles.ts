import { blend, colourOf, rampGlowLevel, snowy, withGlow, type BlendMode, type RGB } from '../engine/palette';

/**
 * Area styles: the OSM areas drawn as a colour filter over the terrain imagery (osm-mesher
 * classifyArea). Each piece of such an area takes the imagery colour of the terrain face under it
 * blended with the kind's colour in the kind's mode, `strength` 0..1 of the way from the imagery.
 * Area style editor (areas.html) tunes them; the game uses DEFAULT_AREA_STYLES.
 */
export type AreaKind = 'forest' | 'scrub' | 'beach' | 'rock' | 'scree' | 'cliff' | 'farmland' | 'orchard' | 'vineyard' | 'pitch' | 'park' | 'garden' | 'golf' | 'wetland' |
  'grass' | 'meadow' | 'cemetery' | 'quarry' | 'construction' | 'residential' | 'commercial' | 'industrial' | 'landfill' | 'spoil_heap' | 'refugee_site';

export interface AreaFilter {
  colour: RGB;
  mode: BlendMode;
  strength: number;
}

export type AreaStyles = Record<AreaKind, AreaFilter>;

/** the kinds in the editor's order, with the tags that select them */
export const AREA_KINDS: ReadonlyArray<{ kind: AreaKind; name: string; tags: string }> = [
  { kind: 'park', name: 'Парк', tags: 'leisure=park' },
  { kind: 'garden', name: 'Сад', tags: 'leisure=garden' },
  { kind: 'golf', name: 'Гольф-поле', tags: 'leisure=golf_course' },
  { kind: 'pitch', name: 'Спортплощадка, трава', tags: 'leisure=pitch без surface' },
  { kind: 'farmland', name: 'Пашня', tags: 'landuse=farmland' },
  { kind: 'orchard', name: 'Фруктовый сад', tags: 'landuse=orchard' },
  { kind: 'vineyard', name: 'Виноградник', tags: 'landuse=vineyard' },
  { kind: 'forest', name: 'Лес (земля под кронами)', tags: 'landuse=forest, natural=wood' },
  { kind: 'scrub', name: 'Кустарник', tags: 'natural=scrub' },
  { kind: 'wetland', name: 'Болото', tags: 'natural=wetland' },
  { kind: 'beach', name: 'Пляж и песок', tags: 'natural=beach, sand' },
  { kind: 'rock', name: 'Скалы', tags: 'natural=bare_rock, rock, stone' },
  { kind: 'scree', name: 'Осыпь', tags: 'natural=scree' },
  { kind: 'cliff', name: 'Обрыв (полоса под линией)', tags: 'natural=cliff' },
  { kind: 'grass', name: 'Газон', tags: 'landuse=grass, village_green, recreation_ground' },
  { kind: 'meadow', name: 'Луг, степь, пустошь', tags: 'landuse=meadow, natural=grassland, heath' },
  { kind: 'cemetery', name: 'Кладбище', tags: 'landuse=cemetery, amenity=grave_yard' },
  { kind: 'quarry', name: 'Карьер', tags: 'landuse=quarry' },
  { kind: 'construction', name: 'Стройка, пустырь', tags: 'landuse=construction, brownfield' },
  { kind: 'residential', name: 'Жилая зона', tags: 'landuse=residential' },
  { kind: 'commercial', name: 'Торговая зона', tags: 'landuse=commercial, retail' },
  { kind: 'industrial', name: 'Промзона', tags: 'landuse=industrial' },
  { kind: 'landfill', name: 'Свалка', tags: 'landuse=landfill' },
  { kind: 'spoil_heap', name: 'Террикон', tags: 'man_made=spoil_heap' },
  { kind: 'refugee_site', name: 'Поселение для беженцев', tags: 'amenity=refugee_site' },
];

/** the game's filters (tuned in areas.html) */
export const DEFAULT_AREA_STYLES: AreaStyles = {
  park: { colour: [104, 192, 80], mode: 'color-burn', strength: 0.18 },
  garden: { colour: [104, 192, 80], mode: 'soft-light', strength: 1 },
  golf: { colour: [104, 192, 80], mode: 'soft-light', strength: 1 },
  pitch: { colour: [50, 80, 42], mode: 'screen', strength: 0.44 },
  // fields in summer, as from the air over Fethiye in July: pale dry earth and stubble among the green (142, 138, 121)
  farmland: { colour: [172, 158, 128], mode: 'normal', strength: 0.65 },
  // first guesses, not yet tuned in areas.html: the trees carry an orchard, the filter only tints the soil
  orchard: { colour: [150, 130, 90], mode: 'soft-light', strength: 0.6 },
  vineyard: { colour: [170, 150, 100], mode: 'soft-light', strength: 0.8 },
  // the floor of a wood, seen between its crowns: their shaded side (palette CANOPY, darker), so the
  // trees read as one canopy and not as dots on a meadow (first guess, not yet tuned in areas.html)
  forest: { colour: [34, 48, 40], mode: 'normal', strength: 0.75 },
  scrub: { colour: [104, 192, 80], mode: 'color-burn', strength: 0.2 },
  wetland: { colour: [88, 144, 112], mode: 'soft-light', strength: 1 },
  beach: { colour: [179, 164, 122], mode: 'normal', strength: 0.74 },
  rock: { colour: [150, 138, 122], mode: 'soft-light', strength: 1 },
  scree: { colour: [182, 169, 150], mode: 'soft-light', strength: 1 },
  // a cliff's face must stand out of the wooded slope round it: pale limestone over the imagery (first guess)
  cliff: { colour: [176, 170, 158], mode: 'normal', strength: 0.75 },
  // land zones (first guesses, not yet tuned in areas.html). Without imagery the climate colours the
  // ground alike in town and out of it: a town zone pulls it to its own pale tone, a scar to bare earth
  grass: { colour: [178, 214, 168], mode: 'soft-light', strength: 0.45 },
  meadow: { colour: [194, 196, 156], mode: 'soft-light', strength: 0.48 },
  cemetery: { colour: [72, 96, 64], mode: 'normal', strength: 0.45 },
  quarry: { colour: [214, 206, 190], mode: 'normal', strength: 0.85 },
  construction: { colour: [176, 148, 112], mode: 'normal', strength: 0.7 },
  // a town from the air: grey roofs and streets, white walls, terracotta and trees, which average to
  // a rosy grey (aerial panoramas of Fethiye: 125, 125, 124 in the afternoon, 139, 126, 129 in the
  // morning), whatever the climate colour under it. It stands for the houses where OSM has none
  // and beyond the distance houses are drawn to, so it is the roofs' mean, not bare ground
  residential: { colour: [144, 137, 136], mode: 'normal', strength: 0.85 },
  commercial: { colour: [152, 142, 140], mode: 'normal', strength: 0.85 },
  industrial: { colour: [156, 156, 154], mode: 'normal', strength: 0.8 },
  landfill: { colour: [138, 122, 100], mode: 'normal', strength: 0.58 },
  spoil_heap: { colour: [152, 143, 131], mode: 'normal', strength: 0.73 },
  refugee_site: { colour: [173, 155, 135], mode: 'normal', strength: 0.47 },
};

const sameFilter = (a: AreaFilter, b: AreaFilter): boolean =>
  a.mode === b.mode && a.strength === b.strength && a.colour[0] === b.colour[0] && a.colour[1] === b.colour[1] && a.colour[2] === b.colour[2];

/** the styles the game meshes and caches with */
export function isDefaultAreaStyles(s: AreaStyles): boolean {
  return AREA_KINDS.every(({ kind }) => sameFilter(s[kind], DEFAULT_AREA_STYLES[kind]));
}

/**
 * The filter of an area's transition belt (ground-cover 'belt'): half its strength, so the belt's
 * colour lies halfway between the ground's own and the area's — blend is linear in strength in
 * every mode
 */
export function halfFilter(f: AreaFilter): AreaFilter {
  return { ...f, strength: f.strength / 2 };
}

/** an area piece's colour: the imagery colour under it through the kind's filter */
export function filterColour(base: RGB, f: AreaFilter): RGB {
  return blend(base, f.colour, f.mode, f.strength);
}

// Editor meshes keep the original RGB in bits 0–23, the area kind in 24–28 and the
// transition belt in 29. The editor's shader restores the snow flag and does not use night glow.
export const LIVE_AREA_COLOUR_FLAG = 0x80000000;
export const LIVE_AREA_KIND_SHIFT = 24;
export const LIVE_AREA_KIND_MASK = 31;
export const LIVE_AREA_BELT_FLAG = 1 << 29;
export const LIVE_AREA_COLOUR_CACHE_SUFFIX = '/live-area-v1';

const kindIndex = Object.fromEntries(AREA_KINDS.map(({ kind }, index) => [kind, index])) as Record<AreaKind, number>;

export function isLiveAreaRamp(ramp: number): boolean {
  return (ramp & LIVE_AREA_COLOUR_FLAG) !== 0;
}

/** Use the same base colour and filter for the baked surface and the live preview. */
export function areaSurfaceRamp(base: RGB, filter: AreaFilter, ramp: number, liveKind?: AreaKind, belt = false): number {
  if (liveKind !== undefined) {
    return (LIVE_AREA_COLOUR_FLAG | (kindIndex[liveKind] << LIVE_AREA_KIND_SHIFT) | (belt ? LIVE_AREA_BELT_FLAG : 0) | colourOf(base)) >>> 0;
  }
  return withGlow(snowy(colourOf(filterColour(base, filter))), rampGlowLevel(ramp));
}
