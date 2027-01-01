import { mat4, vec3 } from 'gl-matrix';
import { describe, expect, it } from 'vitest';
import { lightUniforms, paletteAt, skylightHue, sunlight } from '../src/engine/palette';
import { SHADOW_TREE_VS, SHADOW_VS, SHADOW_WORLD_FS, TREE_VS, WORLD_FS, WORLD_VS } from '../src/engine/shaders';
import { horizonShadowMatrix, horizonShadowSees, shadowOnSquare, shadowSunVisible } from '../src/engine/renderer';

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

  it('keeps a cool blue shadow under the clear evening sky', () => {
    const h = skylightHue(paletteAt(0, 1), 0);
    expect(h[0]).toBeLessThan(h[1]);
    expect(h[2]).toBeGreaterThan(h[1]);
  });
});

describe('sun shadows', () => {
  it('world faces and trees carry their colour in shade and their place in the shadow map', () => {
    for (const vs of [WORLD_VS, TREE_VS]) {
      expect(vs).toContain(`vec4 shade = sceneShade(${vs === WORLD_VS ? 'lightNormal' : 'n'}, vDirectSun);`);
      expect(vs).toContain('shadowCoord(wp, n);');
    }
    expect(WORLD_FS).toContain('float visibility = sunLit();');
    expect(WORLD_FS).toContain('vec3 c = sunShaded(visibility);');
    expect(WORLD_FS).toContain('gWinSun = direct * vDirectSun;');
    expect(WORLD_FS).toContain('return shadowColour(vColor, vShade, f);');
    expect(WORLD_FS).toMatch(/if \(f < [\d.]+\) return dim;/);
  });

  it('casters drop with the curvature as the world pass does, so a face never shadows itself', () => {
    for (const vs of [SHADOW_VS, SHADOW_TREE_VS]) expect(vs).toContain('wp.y -= dot(r, r) / (2.0 * 6371000.0);');
    expect(WORLD_VS).toContain('wp.y -= (d * d) / (2.0 * 6371000.0);');
  });

  it('uses the same three fence rails in the colour pass and in the shadow map', () => {
    for (const fs of [WORLD_FS, SHADOW_WORLD_FS]) expect(fs).toContain('height * vec3(0.1, 0.2, 0.9)');
    expect(WORLD_FS).toContain('!fenceBars(vWinUV, vWinEdge)) discard;');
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

describe('shadows at the horizon', () => {
  it('keeps the map while direct sunlight can reach the highest receiver', () => {
    for (const top of [0, 150, 500]) {
      for (const y of [-0.04, -0.02, -0.014, -0.003, 0, 0.005, 0.1]) {
        expect(shadowSunVisible(y, top)).toBe(sunlight(y, top).strength > 0);
      }
    }
  });

  it('projects a blocker onto the lower storey along the sun ray and separates the upper floor', () => {
    const m = mat4.create();
    const project = (p: vec3) => vec3.transformMat4(vec3.create(), p, m);
    for (const y of [-0.003, 0, 0.05]) {
      const sun = vec3.normalize(vec3.create(), [0.6, y, -0.8]);
      horizonShadowMatrix(m, [300, 160, -200], sun, 500);
      const floor = vec3.fromValues(350, 164, -180);
      const low = project(floor);
      const blocker = project(vec3.scaleAndAdd(vec3.create(), floor, sun, 100));
      expect(blocker[0]).toBeCloseTo(low[0], 5);
      expect(blocker[1]).toBeCloseTo(low[1], 5);
      expect(blocker[2]).toBeLessThan(low[2]);
      expect(project([350, 184, -180])[1]).toBeGreaterThan(low[1]);
    }
  });

  it('rejects casters outside the finite box and keeps partially overlapping tiles', () => {
    const m = mat4.create();
    horizonShadowMatrix(m, [0, 0, 0], [1, 0, 0], 100);
    expect(horizonShadowSees(m, 180, 105, 10, 0, 60)).toBe(true);
    expect(horizonShadowSees(m, 180, 115, 10, 0, 60)).toBe(false);
    expect(horizonShadowSees(m, 220, 0, 10, 0, 60)).toBe(false);
    expect(horizonShadowSees(m, 0, 0, 10, 40, 60)).toBe(false);
  });
});
