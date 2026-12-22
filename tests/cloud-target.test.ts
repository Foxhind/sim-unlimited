import { expect, it } from 'vitest';
import { CloudTarget } from '../src/engine/cloud-target';

it.each([true, false])('fills cloud edges from behind without replacing the nearest depth (reversed=%s)', reversed => {
  const near = reversed ? 'greater' : 'less';
  const far = reversed ? 'less' : 'greater';
  let depth = near, write = true, blend = false;
  let factors: string[] = [];
  const gl = {
    ONE_MINUS_DST_ALPHA: 'remaining', ONE: 'one', BLEND: 'blend', LESS: 'less', GREATER: 'greater',
    createFramebuffer: () => ({}), createTexture: () => ({}),
    enable(cap: string) { if (cap === 'blend') blend = true; },
    disable(cap: string) { if (cap === 'blend') blend = false; },
    blendFunc(src: string, dst: string) { factors = [src, dst]; },
    depthFunc(test: string) { depth = test; },
    depthMask(value: boolean) { write = value; },
  } as unknown as WebGL2RenderingContext;
  const target = new CloudTarget(gl);
  let passes = 0;
  target.fillBehind(gl, reversed, () => {
    passes++;
    expect({ depth, write, blend, factors }).toEqual({
      depth: far, write: false, blend: true, factors: ['remaining', 'one'],
    });
  });
  expect(passes).toBe(1);
  expect({ depth, write, blend }).toEqual({ depth: near, write: true, blend: false });
});
