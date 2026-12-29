import { colourOf, type RGB } from '../engine/palette';

const colourName = (v: string): string => v.split(';')[0].trim().toLowerCase().replace(/[\s_-]+/g, '');

/** the CSS colour names OSM colour tags may use (the real CSS values: muting happens later) */
const CSS_COLORS: Record<string, RGB> = Object.fromEntries(
  (
    'aliceblue f0f8ff,antiquewhite faebd7,aqua 00ffff,aquamarine 7fffd4,azure f0ffff,beige f5f5dc,bisque ffe4c4,black 000000,blanchedalmond ffebcd,blue 0000ff,blueviolet 8a2be2,brown a52a2a,burlywood deb887,cadetblue 5f9ea0,chartreuse 7fff00,chocolate d2691e,coral ff7f50,cornflowerblue 6495ed,cornsilk fff8dc,crimson dc143c,cyan 00ffff,darkblue 00008b,darkcyan 008b8b,darkgoldenrod b8860b,darkgray a9a9a9,darkgreen 006400,darkgrey a9a9a9,darkkhaki bdb76b,darkmagenta 8b008b,darkolivegreen 556b2f,darkorange ff8c00,darkorchid 9932cc,darkred 8b0000,darksalmon e9967a,darkseagreen 8fbc8f,darkslateblue 483d8b,darkslategray 2f4f4f,darkslategrey 2f4f4f,darkturquoise 00ced1,darkviolet 9400d3,deeppink ff1493,deepskyblue 00bfff,dimgray 696969,dimgrey 696969,dodgerblue 1e90ff,firebrick b22222,floralwhite fffaf0,forestgreen 228b22,fuchsia ff00ff,gainsboro dcdcdc,ghostwhite f8f8ff,gold ffd700,goldenrod daa520,gray 808080,green 008000,greenyellow adff2f,grey 808080,honeydew f0fff0,hotpink ff69b4,indianred cd5c5c,indigo 4b0082,ivory fffff0,khaki f0e68c,lavender e6e6fa,lavenderblush fff0f5,lawngreen 7cfc00,lemonchiffon fffacd,lightblue add8e6,lightcoral f08080,lightcyan e0ffff,lightgoldenrodyellow fafad2,lightgray d3d3d3,lightgreen 90ee90,lightgrey d3d3d3,lightpink ffb6c1,lightsalmon ffa07a,lightseagreen 20b2aa,lightskyblue 87cefa,lightslategray 778899,lightslategrey 778899,lightsteelblue b0c4de,lightyellow ffffe0,lime 00ff00,limegreen 32cd32,linen faf0e6,magenta ff00ff,maroon 800000,mediumaquamarine 66cdaa,mediumblue 0000cd,mediumorchid ba55d3,mediumpurple 9370db,mediumseagreen 3cb371,mediumslateblue 7b68ee,mediumspringgreen 00fa9a,mediumturquoise 48d1cc,mediumvioletred c71585,midnightblue 191970,mintcream f5fffa,mistyrose ffe4e1,moccasin ffe4b5,navajowhite ffdead,navy 000080,oldlace fdf5e6,olive 808000,olivedrab 6b8e23,orange ffa500,orangered ff4500,orchid da70d6,palegoldenrod eee8aa,palegreen 98fb98,paleturquoise afeeee,palevioletred db7093,papayawhip ffefd5,peachpuff ffdab9,peru cd853f,pink ffc0cb,plum dda0dd,powderblue b0e0e6,purple 800080,rebeccapurple 663399,red ff0000,rosybrown bc8f8f,royalblue 4169e1,saddlebrown 8b4513,salmon fa8072,sandybrown f4a460,seagreen 2e8b57,seashell fff5ee,sienna a0522d,silver c0c0c0,skyblue 87ceeb,slateblue 6a5acd,slategray 708090,slategrey 708090,snow fffafa,springgreen 00ff7f,steelblue 4682b4,tan d2b48c,teal 008080,thistle d8bfd8,tomato ff6347,turquoise 40e0d0,violet ee82ee,wheat f5deb3,white ffffff,whitesmoke f5f5f5,yellow ffff00,yellowgreen 9acd32'
  ).split(',').map((e) => {
    const [name, hex] = e.split(' ');
    return [name, [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)] as RGB];
  }),
);

/** OSM colour value: CSS name, #rgb, #rrggbb or rgb(r,g,b); for a list ("red;white") the first one */
export function parseColor(v: string | undefined): RGB | undefined {
  if (!v) return undefined;
  const s = colourName(v);
  if (Object.hasOwn(CSS_COLORS, s)) return CSS_COLORS[s];
  const fn = s.match(/^rgb\((\d{1,3}),(\d{1,3}),(\d{1,3})\)$/);
  if (fn) return [Math.min(255, +fn[1]), Math.min(255, +fn[2]), Math.min(255, +fn[3])];
  const hex = s.startsWith('#') ? s.slice(1) : s;
  if (/^[0-9a-f]{6}$/.test(hex)) {
    return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
  }
  if (/^[0-9a-f]{3}$/.test(hex)) {
    return [parseInt(hex[0] + hex[0], 16), parseInt(hex[1] + hex[1], 16), parseInt(hex[2] + hex[2], 16)];
  }
  return undefined;
}

/** a colour tag written as a CSS name ("red", "light grey"), not as an exact hex or rgb() value */
function isNamedColor(v: string): boolean {
  return Object.hasOwn(CSS_COLORS, colourName(v));
}

/** hue in degrees, saturation and value 0..1 */
function hsv([r, g, b]: RGB): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, max ? d / max : 0, max / 255];
}

/** a named colour's saturation is kept up to this: a building shade, not a CSS swatch */
const MUTED_MAX_SATURATION = 0.45;
/** a named colour's lightness is kept to this range: no pure white or black buildings */
const MUTED_LIGHTNESS: [number, number] = [0.15, 0.85];

/** hue in degrees, saturation and value 0..1 → RGB 0..255 */
function fromHsv(h: number, s: number, v: number): RGB {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [f(5), f(3), f(1)];
}

/**
 * A CSS-named colour → a muted colour of its hue: lightness clamped to MUTED_LIGHTNESS, saturation
 * to MUTED_MAX_SATURATION, the hue kept. "red" on a wall reads as a red-brown facade, not a swatch.
 */
export function mutedColour(c: RGB): RGB {
  const max = Math.max(...c), min = Math.min(...c);
  const l = (max + min) / 510;
  const lc = Math.min(MUTED_LIGHTNESS[1], Math.max(MUTED_LIGHTNESS[0], l));
  const t = c.map((v) => Math.max(0, Math.min(255, v + (lc - l) * 255))) as unknown as RGB; // lightness clamped, hue kept
  const [h, s, v] = hsv(t);
  // a little under the cap, so rounding to 8 bits per channel stays within it
  return s <= MUTED_MAX_SATURATION ? t : fromHsv(h, MUTED_MAX_SATURATION - 0.005, v);
}

/**
 * What a colour name in OSM means on a building: a category, not a swatch. Mappers tag "red" for red
 * brick, "yellow" for ochre plaster, "green" for a painted metal roof (OSM, Moscow and Fethiye: almost
 * every building:colour / roof:colour is a CSS name), so a name gives the real-world shade it stands
 * for. An exact hex or rgb() value is someone's measurement and stays as tagged (a red #D2242B shop).
 * Keys: the CSS name normalised as in parseColor. Names not listed: mutedColour of the CSS value.
 */
const NAMED_WALL_RGB: Record<string, RGB> = {
  white: [232, 230, 224], snow: [232, 230, 224], ivory: [232, 230, 220], whitesmoke: [226, 226, 222],
  lightgrey: [196, 196, 192], lightgray: [196, 196, 192], gainsboro: [200, 200, 196], silver: [186, 188, 188],
  grey: [150, 150, 148], gray: [150, 150, 148], darkgrey: [122, 122, 120], darkgray: [122, 122, 120],
  dimgrey: [104, 104, 104], dimgray: [104, 104, 104], black: [62, 62, 64],
  beige: [218, 204, 174], tan: [196, 172, 136], wheat: [222, 204, 164],
  // ochre plaster, the "yellow" of Moscow's and Istanbul's old houses
  yellow: [222, 194, 122], lightyellow: [234, 222, 176], gold: [214, 180, 102], khaki: [196, 184, 136],
  // orange brick and terracotta plaster
  orange: [206, 136, 88], darkorange: [192, 118, 72], coral: [212, 140, 112], salmon: [214, 156, 132],
  // red brick
  red: [152, 76, 58], darkred: [120, 58, 48], firebrick: [140, 66, 52], crimson: [150, 64, 60],
  indianred: [168, 92, 78], maroon: [112, 58, 50], brown: [122, 88, 66], saddlebrown: [112, 76, 52],
  sienna: [140, 90, 64], chocolate: [150, 96, 64], peru: [176, 124, 82],
  pink: [222, 178, 166], lightpink: [228, 190, 180], hotpink: [212, 150, 150],
  green: [124, 150, 114], lightgreen: [180, 202, 162], darkgreen: [70, 98, 72], olive: [128, 128, 92],
  blue: [98, 126, 162], lightblue: [172, 196, 214], darkblue: [70, 86, 120], navy: [64, 78, 110],
  skyblue: [160, 192, 216], turquoise: [118, 176, 170], teal: [80, 128, 126], cyan: [150, 196, 200],
  violet: [168, 140, 168], purple: [122, 92, 122], lavender: [200, 196, 214], magenta: [168, 108, 148],
};
/** a roof's own reading of the names that differ from a wall's: painted sheet metal, tiles, felt */
const NAMED_ROOF_RGB: Record<string, RGB> = {
  red: [146, 70, 54], green: [74, 110, 82], lightgreen: [118, 150, 112], blue: [78, 102, 132],
  lightblue: [128, 152, 172], brown: [104, 74, 58], yellow: [196, 170, 110], orange: [176, 108, 74],
};

/**
 * The 16 CGA RGBI colours (#AA0000, #FFFF55, ...) plus unadjusted dark yellow (#AAAA00) and the 14
 * remaining basic 16-colour VGA/CSS1 swatches (#FF0000, #008000, #C0C0C0, ...) as the names they
 * stand for: a mapper picking one of a stock palette's swatches meant a category ("red", "yellow"),
 * not a measured shade, so these exact values read like CSS names (namedBuildingColour). Keys: `r,g,b`.
 */
const CGA_NAMES: Record<string, string> = {
  // 16 IBM CGA RGBI colours (plus unadjusted 170,170,0 dark yellow)
  '0,0,0': 'black', '0,0,170': 'blue', '0,170,0': 'green', '0,170,170': 'teal',
  '170,0,0': 'red', '170,0,170': 'magenta', '170,85,0': 'brown', '170,170,0': 'olive',
  '170,170,170': 'lightgrey', '85,85,85': 'darkgrey', '85,85,255': 'lightblue',
  '85,255,85': 'lightgreen', '85,255,255': 'cyan', '255,85,85': 'indianred',
  '255,85,255': 'violet', '255,255,85': 'yellow', '255,255,255': 'white',
  // 14 remaining basic 16-colour VGA/CSS1 swatches (black and white shared above)
  '128,0,0': 'maroon', '0,128,0': 'green', '128,128,0': 'olive', '0,0,128': 'navy',
  '128,0,128': 'purple', '0,128,128': 'teal', '192,192,192': 'silver', '128,128,128': 'grey',
  '255,0,0': 'red', '0,255,0': 'lime', '255,255,0': 'yellow', '0,0,255': 'blue',
  '255,0,255': 'magenta', '0,255,255': 'cyan',
};

/** the colour name a tag value stands for: a CSS name as written, a CGA/VGA swatch's name, else undefined */
function categoryName(v: string, c: RGB): string | undefined {
  return isNamedColor(v) ? v : CGA_NAMES[c.join(',')];
}

/** the shade a CSS colour name stands for on a wall or a roof (NAMED_WALL_RGB), else mutedColour */
export function namedBuildingColour(name: string, roof: boolean, css: RGB): RGB {
  const n = colourName(name);
  if (roof && Object.hasOwn(NAMED_ROOF_RGB, n)) return NAMED_ROOF_RGB[n];
  return Object.hasOwn(NAMED_WALL_RGB, n) ? NAMED_WALL_RGB[n] : mutedColour(css);
}

/** The first usable OSM colour, using the same shades for names and standard swatches as building walls. */
export function taggedColourRamp(tags: Record<string, string>, keys: readonly string[], roof = false): number | undefined {
  for (const key of keys) {
    const value = tags[key];
    const rgb = parseColor(value);
    if (!rgb) continue;
    const name = categoryName(value, rgb);
    return colourOf(name === undefined ? rgb : namedBuildingColour(name, roof, rgb));
  }
  return undefined;
}
