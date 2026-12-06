import { describe, expect, it } from 'vitest';
import { lightUniforms, paletteAt, skylightHue } from '../src/engine/palette';
import { SHADOW_TREE_VS, SHADOW_VS, SHADOW_WORLD_FS, TREE_VS, WORLD_FS, WORLD_VS } from '../src/engine/shaders';
import { shadowOnSquare } from '../src/engine/renderer';

const luma = (c: ArrayLike<number>) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

describe('skylight in the shade', () => {
  it('takes the clear sky\'s blue by day', () => {
    const h = skylightHue(paletteAt(45, 1), 0);
    expect(luma(h)).toBeCloseTo(1, 5);
    expect(h[2]).toBeGreaterThan(h[1]);
    expect(h[1]).toBeGreaterThan(h[0]);
    // the clear sky is a cyan blue (palette.ts SUNNY_DAY): the shade is clearly bluer than the light, if less than under a violet-blue sky
    expect(h[2] - h[0]).toBeGreaterThan(0.25);
  });

  it('turns to the cloud deck\'s plain grey under overcast', () => {
    const h = skylightHue(paletteAt(45, 0), 1, [242, 244, 247]);
    for (const v of h) expect(Math.abs(v - 1)).toBeLessThan(0.02);
    // and the light uniforms carry it, from the sunniness
    const sky = lightUniforms(paletteAt(45, 0), 0).sky;
    expect(Math.abs(sky[2] - sky[0])).toBeLessThan(0.03);
    expect(lightUniforms(paletteAt(45, 1), 1).sky[2] - lightUniforms(paletteAt(45, 1), 1).sky[0]).toBeGreaterThan(0.25);
  });

  it('goes violet under the dusk sky', () => {
    const h = skylightHue(paletteAt(0, 1), 0);
    expect(h[0]).toBeGreaterThan(h[1]);
    expect(h[2]).toBeGreaterThan(h[1]);
  });
});

describe('sun shadows', () => {
  it('world faces and trees carry their colour in shade and their place in the shadow map', () => {
    for (const vs of [WORLD_VS, TREE_VS]) {
      expect(vs).toContain('vec4 shade = sceneShade(n, vDirectSun);');
      expect(vs).toContain('shadowCoord(wp, n);');
    }
    expect(WORLD_FS).toContain('vec3 c = sunShaded();');
    expect(WORLD_FS).toContain('return vShade;');
  });

  it('casters drop with the curvature as the world pass does, so a face never shadows itself', () => {
    for (const vs of [SHADOW_VS, SHADOW_TREE_VS]) expect(vs).toContain('wp.y -= dot(r, r) / (2.0 * 6371000.0);');
    expect(WORLD_VS).toContain('wp.y -= (d * d) / (2.0 * 6371000.0);');
  });

  it('uses the same three fence rails in the colour pass and in the shadow map', () => {
    for (const fs of [WORLD_FS, SHADOW_WORLD_FS]) expect(fs).toContain('height * vec3(0.1, 0.2, 0.9)');
    expect(WORLD_FS).toContain('!fenceBars(vWinUV, vWinEdge.xy)) discard;');
    expect(SHADOW_WORLD_FS).toContain('!fenceBars(vFenceUV, vFenceEdge)) discard;');
  });
});

describe('what may shade the shadow map’s square', () => {
  // the sun in the east, 45° up: a ray runs a metre west along the ground per metre it falls
  const slant: [number, number] = [1, 0];
  it('takes a caster over the square, and one whose shadow reaches it from the sun’s side only', () => {
    expect(shadowOnSquare(0, 0, 0, 10, slant, 100)).toBe(true);
    // 300 m east of a 100 m square: a 50 m house's shadow stops short, a 250 m tower's reaches it
    expect(shadowOnSquare(300, 0, 0, 50, slant, 100)).toBe(false);
    expect(shadowOnSquare(300, 0, 0, 250, slant, 100)).toBe(true);
    // the same tower west of the square throws its shadow away from it
    expect(shadowOnSquare(-300, 0, 0, 250, slant, 100)).toBe(false);
    // and one beside the square, north of it, passes it by
    expect(shadowOnSquare(300, 150, 0, 250, slant, 100)).toBe(false);
  });
  it('takes a hill standing under the plane too far for its foot, near enough for its top', () => {
    // from 400 m under the plane to 100 m over it, 250 m east: the foot's shadow would fall 650 m east, the top's 150 m
    expect(shadowOnSquare(250, 0, -400, 100, slant, 100)).toBe(false);
    expect(shadowOnSquare(250, 0, -400, 160, slant, 100)).toBe(true);
  });
  it('with the sun overhead only what stands over the square', () => {
    expect(shadowOnSquare(99, -99, 0, 5000, [0, 0], 100)).toBe(true);
    expect(shadowOnSquare(101, 0, 0, 5000, [0, 0], 100)).toBe(false);
  });
});
