import { CanvasTexture, NoColorSpace, RepeatWrapping, SRGBColorSpace, EquirectangularReflectionMapping, LinearMipmapLinearFilter, type Texture } from 'three/webgpu';
import { Rng } from '../util/rng';

/** A PBR texture set. Any map may be missing. */
export interface TextureSet {
  albedo?: Texture;
  normal?: Texture;
  roughness?: Texture;
  ao?: Texture;
  /** Packed linear map: R,G normal XY, B roughness, A ambient occlusion. */
  nra?: Texture;
  /** World metres covered by one repeat of the texture. */
  scale: number;
}

export type SurfaceKind = 'dirt' | 'grass' | 'rock' | 'wood';

// --- tileable noise ---------------------------------------------------------

function hash(x: number, y: number, seed: number) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileNoise(x: number, y: number, period: number, seed: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const m = (v: number) => ((v % period) + period) % period;
  const a = hash(m(xi), m(yi), seed);
  const b = hash(m(xi + 1), m(yi), seed);
  const c = hash(m(xi), m(yi + 1), seed);
  const d = hash(m(xi + 1), m(yi + 1), seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function tileFbm(u: number, v: number, base: number, oct: number, seed: number) {
  let s = 0;
  let amp = 0.5;
  let norm = 0;
  let p = base;
  for (let i = 0; i < oct; i++) {
    s += amp * tileNoise(u * p, v * p, p, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return s / norm;
}

// --- generators ---------------------------------------------------------------

interface Gen {
  height: Float32Array;
  color: Float32Array; // rgb 0..1, linear-ish (written as sRGB bytes)
  rough: Float32Array;
}

function gen(kind: SurfaceKind, N: number): Gen {
  const height = new Float32Array(N * N);
  const color = new Float32Array(N * N * 3);
  const rough = new Float32Array(N * N);
  const rng = new Rng(kind.length * 977 + 13);
  const set = (i: number, r: number, g: number, b: number) => {
    color[i * 3] = r;
    color[i * 3 + 1] = g;
    color[i * 3 + 2] = b;
  };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const i = y * N + x;
      if (kind === 'dirt') {
        const n = tileFbm(u, v, 6, 5, 1);
        const ruts = Math.pow(Math.abs(Math.sin((u + 0.04 * tileNoise(u * 4, v * 4, 4, 9)) * Math.PI * 4)), 6);
        const h = n * 0.8 - ruts * 0.25;
        height[i] = h;
        const t = n;
        set(i, 0.36 + 0.2 * t - ruts * 0.06, 0.25 + 0.15 * t - ruts * 0.05, 0.16 + 0.1 * t - ruts * 0.03);
        rough[i] = 0.82 + 0.15 * (1 - n);
      } else if (kind === 'grass') {
        const n = tileFbm(u, v, 5, 4, 2);
        const blades = tileFbm(u * 1.0, v * 1.0, 48, 2, 3);
        const dry = tileFbm(u, v, 3, 3, 4);
        height[i] = blades * 0.7 + n * 0.3;
        const d = Math.max(0, dry - 0.55) * 2.2;
        set(i, 0.16 + 0.12 * blades + 0.25 * d, 0.3 + 0.18 * blades + 0.12 * d, 0.08 + 0.05 * blades);
        rough[i] = 0.88;
      } else if (kind === 'rock') {
        const n = tileFbm(u, v, 4, 6, 5);
        const cr = Math.abs(tileNoise(u * 8, v * 8, 8, 6) - 0.5);
        const crack = cr < 0.03 ? 1 - cr / 0.03 : 0;
        height[i] = n - crack * 0.3;
        const g = 0.34 + 0.25 * n - crack * 0.15;
        set(i, g * 0.98, g * 0.97, g * 0.95);
        rough[i] = 0.7 + 0.25 * n;
      } else {
        // Wood planks running along v.
        const plank = Math.floor(u * 6);
        const pu = u * 6 - plank;
        const grain = tileFbm(u * 0.25 + plank * 0.37, v, 8, 3, 7 + plank);
        const seam = pu < 0.04 || pu > 0.96 ? 1 : 0;
        height[i] = grain * 0.4 - seam * 0.6;
        const tint = 0.85 + 0.3 * hash(plank, 1, 3);
        set(i, (0.45 + 0.18 * grain) * tint - seam * 0.2, (0.31 + 0.12 * grain) * tint - seam * 0.15, (0.18 + 0.06 * grain) * tint - seam * 0.1);
        rough[i] = 0.75 + 0.2 * grain;
      }
    }
  }
  // Sprinkle pebbles into dirt.
  if (kind === 'dirt') {
    for (let p = 0; p < N * 1.4; p++) {
      const cx = rng.next() * N;
      const cy = rng.next() * N;
      const r = 0.8 + rng.next() * 2.2;
      const shade = 0.45 + rng.next() * 0.3;
      for (let dy = -3; dy <= 3; dy++)
        for (let dx = -3; dx <= 3; dx++) {
          const dd = Math.hypot(dx, dy);
          if (dd > r) continue;
          const x = (Math.floor(cx + dx) + N) % N;
          const y = (Math.floor(cy + dy) + N) % N;
          const i = y * N + x;
          height[i] += 0.5 * (1 - dd / r);
          set(i, shade, shade * 0.95, shade * 0.88);
          rough[i] = 0.6;
        }
    }
  }
  return { height, color, rough };
}

function toCanvas(N: number, fill: (data: Uint8ClampedArray) => void): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(N, N);
  fill(img.data);
  ctx.putImageData(img, 0, 0);
  return c;
}

function tex(canvas: HTMLCanvasElement, srgb: boolean): CanvasTexture {
  const t = new CanvasTexture(canvas);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  t.minFilter = LinearMipmapLinearFilter;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  return t;
}

const SCALE: Record<SurfaceKind, number> = { dirt: 5, grass: 7, rock: 6, wood: 2.4 };

/** Procedural PBR set (albedo, normal, roughness, AO) for a surface kind. */
export function proceduralTextureSet(kind: SurfaceKind, N = 256): TextureSet & { nra: Texture } {
  const g = gen(kind, N);
  const at = (x: number, y: number) => g.height[((y + N) % N) * N + ((x + N) % N)];
  const albedo = toCanvas(N, (d) => {
    for (let i = 0; i < N * N; i++) {
      d[i * 4] = Math.min(255, Math.max(0, g.color[i * 3] * 255));
      d[i * 4 + 1] = Math.min(255, Math.max(0, g.color[i * 3 + 1] * 255));
      d[i * 4 + 2] = Math.min(255, Math.max(0, g.color[i * 3 + 2] * 255));
      d[i * 4 + 3] = 255;
    }
  });
  const strength = kind === 'grass' ? 2.5 : 4;
  const normal = toCanvas(N, (d) => {
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
        const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
        const l = Math.hypot(dx, dy, 1);
        const i = (y * N + x) * 4;
        d[i] = (-dx / l) * 127 + 128;
        d[i + 1] = (dy / l) * 127 + 128;
        d[i + 2] = (1 / l) * 127 + 128;
        d[i + 3] = 255;
      }
  });
  const rough = toCanvas(N, (d) => {
    for (let i = 0; i < N * N; i++) {
      const r = g.rough[i] * 255;
      // glTF convention: roughness in G, AO in R (same map works for both).
      const ao = 255 * Math.min(1, 0.55 + g.height[i] * 0.6);
      d[i * 4] = ao;
      d[i * 4 + 1] = r;
      d[i * 4 + 2] = 0;
      d[i * 4 + 3] = 255;
    }
  });
  // Same data packed the way the file-based sets are: normal XY, roughness, AO.
  const nd = normal.getContext('2d')!.getImageData(0, 0, N, N).data;
  const rd = rough.getContext('2d')!.getImageData(0, 0, N, N).data;
  const nra = toCanvas(N, (d) => {
    for (let i = 0; i < N * N; i++) {
      d[i * 4] = nd[i * 4];
      d[i * 4 + 1] = nd[i * 4 + 1];
      d[i * 4 + 2] = rd[i * 4 + 1];
      d[i * 4 + 3] = rd[i * 4];
    }
  });
  const rt = tex(rough, false);
  return { albedo: tex(albedo, true), normal: tex(normal, false), roughness: rt, ao: rt, nra: tex(nra, false), scale: SCALE[kind] };
}

/** Equirectangular procedural sky with a soft sun, used as background and environment. */
export function proceduralSky(sunDir: { x: number; y: number; z: number }): CanvasTexture {
  const W = 1024;
  const H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  const d = img.data;
  const sunLen = Math.hypot(sunDir.x, sunDir.y, sunDir.z);
  const sx = sunDir.x / sunLen;
  const sy = sunDir.y / sunLen;
  const sz = sunDir.z / sunLen;
  for (let y = 0; y < H; y++) {
    const phi = (y / H) * Math.PI; // 0 top
    const el = Math.PI / 2 - phi;
    for (let x = 0; x < W; x++) {
      const th = (x / W) * Math.PI * 2 - Math.PI;
      const dx = Math.cos(el) * Math.cos(th);
      const dy = Math.sin(el);
      const dz = Math.cos(el) * Math.sin(th);
      const t = Math.max(0, dy);
      // Zenith blue to hazy horizon, warm ground bounce below.
      let r = 0.62 - 0.38 * Math.pow(t, 0.5);
      let g = 0.76 - 0.3 * Math.pow(t, 0.5);
      let b = 0.92 - 0.12 * Math.pow(t, 0.5);
      if (dy < 0) {
        const k = Math.min(1, -dy * 4);
        r = r * (1 - k) + 0.42 * k;
        g = g * (1 - k) + 0.45 * k;
        b = b * (1 - k) + 0.4 * k;
      }
      const cosSun = dx * sx + dy * sy + dz * sz;
      const glow = Math.pow(Math.max(0, cosSun), 64) * 0.6 + Math.pow(Math.max(0, cosSun), 2200) * 2.5;
      r += glow;
      g += glow * 0.95;
      b += glow * 0.8;
      const i = (y * W + x) * 4;
      d[i] = Math.min(255, r * 255);
      d[i + 1] = Math.min(255, g * 255);
      d[i + 2] = Math.min(255, b * 255);
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new CanvasTexture(c);
  t.mapping = EquirectangularReflectionMapping;
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** Canvas texture with text, for banners on gates. */
export function bannerTexture(text: string, bg: string, fg: string): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  for (let i = 0; i < 16; i++) ctx.fillRect(i * 64, 0, 32, 8);
  ctx.fillStyle = fg;
  ctx.font = 'italic 900 84px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c.width / 2, c.height / 2 + 4);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
