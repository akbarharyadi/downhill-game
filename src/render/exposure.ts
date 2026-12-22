import { HalfFloatType, NodeMaterial, QuadMesh, RenderTarget, type Texture, type WebGPURenderer } from 'three/webgpu';
import { Fn, Loop, exp, exp2, float, log2, max, select, texture, uniform, vec2, vec3, vec4 } from 'three/tsl';

/** Metering grid (samples across and down the picture). */
const GX = 32;
const GY = 18;

/**
 * Auto exposure of an action camera. Once per frame a 1 x 1 pass meters the last scene picture: the average log
 * luminance of a 32 x 18 grid, weighted to the centre and the lower half (the trail, not the sky). The target exposure
 * puts that average near mid grey, but only in part (an exponent below 1), so a shady forest stays darker than a sunny
 * clearing. The exposure moves to the target in the log domain: about 0.45 s when the picture gets darker (into the
 * trees: the camera opens up quickly) and about 1.1 s when it gets brighter (into a clearing: the sky and the sun
 * patches blow out for a moment, like on real footage). The result stays on the GPU (two 1 x 1 targets, ping-pong).
 */
export class AutoExposure {
  /** Exposure multiplier for the scene colour (a texture read of the current 1 x 1 target). */
  readonly value;
  /** 1: jump to the target on the next update (new shot or camera cut). */
  readonly snap = uniform(1);
  private dt = uniform(0.016);
  private a = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  private b = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  private prevTex = texture(this.b.texture);
  private outTex = texture(this.a.texture);
  private quad: QuadMesh;
  private material = new NodeMaterial();

  /**
   * `source`: the scene colour texture (linear HDR). `key`: the mid-grey target, `strength`: 0..1 share of the
   * full correction, `min`/`max`: limits of the exposure multiplier.
   */
  constructor(source: Texture, opts: { key: number; strength: number; min: number; max: number }) {
    const src = texture(source);
    const prev = this.prevTex;
    const dt = this.dt;
    const snap = this.snap;
    this.material.fragmentNode = Fn(() => {
      const sum = float(0).toVar();
      const wsum = float(0).toVar();
      Loop({ start: 0, end: GY, type: 'int' }, ({ i: j }) => {
        Loop({ start: 0, end: GX, type: 'int' }, ({ i }) => {
          const u = float(i).add(0.5).div(GX);
          const v = float(j).add(0.5).div(GY);
          // Texture v runs from the top of the picture: weight the lower-centre part (the trail ahead).
          const du = u.sub(0.5);
          const dv = v.sub(0.62);
          const w = exp(du.mul(du).mul(-5).sub(dv.mul(dv).mul(7)));
          const c = src.sample(vec2(u, v)).rgb;
          const l = max(c.dot(vec3(0.2126, 0.7152, 0.0722)), 1e-4);
          sum.addAssign(log2(l).mul(w));
          wsum.addAssign(w);
        });
      });
      const avgLog = sum.div(wsum);
      // Target in log2: key / avg^strength.
      const target = log2(float(opts.key)).sub(avgLog.mul(opts.strength)).clamp(Math.log2(opts.min), Math.log2(opts.max));
      const before = log2(max(prev.sample(vec2(0.5, 0.5)).r, 1e-3));
      // Opening up (target above the current value) is faster than closing down.
      const tau = select(target.greaterThan(before), float(0.45), float(1.1));
      const k = float(1).sub(exp(dt.negate().div(tau)));
      const next = select(snap.greaterThan(0.5), target, before.add(target.sub(before).mul(k)));
      return vec4(exp2(next), avgLog, 0, 1);
    })();
    this.quad = new QuadMesh(this.material);
    this.value = this.outTex.sample(vec2(0.5, 0.5)).r;
  }

  /** Meter the last frame and step the exposure. Call before the pipeline renders. */
  update(renderer: WebGPURenderer, dt: number) {
    const t = this.a;
    this.a = this.b;
    this.b = t;
    this.prevTex.value = this.b.texture;
    this.outTex.value = this.a.texture;
    this.dt.value = Math.min(0.1, Math.max(0, dt));
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(this.a);
    this.quad.render(renderer);
    renderer.setRenderTarget(prevTarget);
    this.snap.value = 0;
  }

  /** Current exposure and the metered average luminance (slow: a GPU read-back, for debugging only). */
  async read(renderer: WebGPURenderer): Promise<{ exposure: number; avgLum: number }> {
    const px = (await renderer.readRenderTargetPixelsAsync(this.a, 0, 0, 1, 1)) as ArrayLike<number>;
    const f = (v: number) => (px instanceof Uint16Array ? halfToFloat(v) : v);
    return { exposure: f(px[0]), avgLum: Math.pow(2, f(px[1])) };
  }

  dispose() {
    this.a.dispose();
    this.b.dispose();
    this.material.dispose();
  }
}

function halfToFloat(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  const v = e === 0 ? f * 2 ** -24 : e === 31 ? (f ? NaN : Infinity) : (1 + f / 1024) * 2 ** (e - 15);
  return s ? -v : v;
}
