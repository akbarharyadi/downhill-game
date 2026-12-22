// Trail detail from a photogrammetry scan: projects the scan's colour texture and its surface height straight down
// onto a grid (orthographic, top view), then cuts one piece (scan-tiles.json), makes it seamless and writes one
// surface set (albedo KTX2 + packed normal/roughness/height KTX2) like the other surfaces.
//
// The scan meshes (0.4 M and 3.5 M triangles) are not shipped; only the baked tiles are.
// The source is read as data only: the glTF JSON, its .bin buffer and the texture. Nothing from it is executed.
//
//   node tools/assets/scan-bake.mjs [--raw=<assets-raw>] [--only=tread,slab] [--preview=<dir>] [--size=512]
//   node tools/assets/scan-bake.mjs --overview=<dir>     (only writes a top view of each scan, to pick pieces)
//   node tools/assets/scan-bake.mjs --centre             (also prints the centre line of the scanned strip)
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { OUT, ensureDir, kb, parseArgs, rawDir } from './config.mjs';
import { encodeRgba } from './ktx.mjs';

/** Scans to bake: grid cell size `res` and the axes (two horizontal, one up) in scan units; `metres` per scan unit. */
export const SCANS = [
  // "Jurassic MTB Trail (Top Section)" by matthewhilton, CC BY 4.0: a 250 m strip of loamy singletrack. The scan's
  // x runs along the strip, z is up. Texture: 4K over the whole strip (about 1.7 cm per texel).
  { id: 'tread', dir: 'manual/scan-jurassic-trail', gltf: 'scene.gltf', res: 0.015, axes: [0, 1, 2] },
  // "Hall Ranch Bitter Brush Trail - The Rock Garden" by Michael.Lohr, CC BY 4.0: a drone scan of a hillside with a
  // band of rock slabs, y up. Its units are not metres: the singletrack in it is about 0.08 units wide, so one unit is
  // taken as 10 m. Texture: 8K over the whole hill (about 1.3 cm per texel).
  { id: 'slab', dir: 'manual/scan-hallranch-rockgarden', gltf: 'scene.gltf', res: 0.0012, axes: [0, 2, 1], metres: 10, hRange: 0.2 },
];

/**
 * Pieces per scan (scan-tiles.json), picked from the overviews; `use` is the one baked. A piece has its centre x in scan
 * units and either an explicit y and angle, or none: then the centre and the direction of the strip come from the scan's
 * centre line (`dy` shifts it). `len` and `width` are metres.
 */
const TILE_PLAN = JSON.parse(fs.readFileSync(new URL('./scan-tiles.json', import.meta.url), 'utf8'));

function readAccessor(gltf, bin, i) {
  const a = gltf.accessors[i];
  const bv = gltf.bufferViews[a.bufferView];
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
  const off = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const n = a.count * comps;
  const Ctor = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[a.componentType];
  if (!Ctor) throw new Error(`accessor ${i}: component type ${a.componentType}`);
  if (bv.byteStride && bv.byteStride !== comps * Ctor.BYTES_PER_ELEMENT) throw new Error(`accessor ${i}: interleaved data`);
  // Copy (the offset is not always aligned).
  const bytes = bin.subarray(off, off + n * Ctor.BYTES_PER_ELEMENT);
  return new Ctor(new Uint8Array(bytes).buffer);
}

/** Rasterise every triangle into a top-view grid: the highest surface wins (z buffer); colour from the texture. */
async function topView(raw, scan) {
  const dir = path.join(raw, scan.dir);
  const gltf = JSON.parse(fs.readFileSync(path.join(dir, scan.gltf), 'utf8'));
  if (gltf.buffers.length !== 1 || /^data:|:\/\//.test(gltf.buffers[0].uri)) throw new Error('expected one local .bin buffer');
  const bin = fs.readFileSync(path.join(dir, path.basename(gltf.buffers[0].uri)));
  const img = gltf.images[0].uri;
  if (/^data:|:\/\//.test(img)) throw new Error('expected a local texture');
  const texPath = path.join(dir, img.split('/').map((p) => path.basename(p)).join('/'));
  const tex = await sharp(texPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const TW = tex.info.width;
  const TH = tex.info.height;
  const T = tex.data;
  const prims = [];
  // Grid axes: u and v are the two horizontal axes of the scan, up its vertical axis.
  const [AU, AV, AUP] = scan.axes;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const m of gltf.meshes)
    for (const p of m.primitives) {
      const pa = gltf.accessors[p.attributes.POSITION];
      minX = Math.min(minX, pa.min[AU]);
      minY = Math.min(minY, pa.min[AV]);
      maxX = Math.max(maxX, pa.max[AU]);
      maxY = Math.max(maxY, pa.max[AV]);
      prims.push(p);
    }
  const R = scan.res;
  const W = Math.ceil((maxX - minX) / R) + 1;
  const H = Math.ceil((maxY - minY) / R) + 1;
  const height = new Float32Array(W * H).fill(-Infinity);
  const col = new Uint8Array(W * H * 3);
  let tris = 0;
  for (const p of prims) {
    // Source space: x along the scan, y across, z up (the root node turns z up into y up for viewers).
    const P = readAccessor(gltf, bin, p.attributes.POSITION);
    const UV = readAccessor(gltf, bin, p.attributes.TEXCOORD_0);
    const I = readAccessor(gltf, bin, p.indices);
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t];
      const b = I[t + 1];
      const c = I[t + 2];
      const ax = (P[a * 3 + AU] - minX) / R;
      const ay = (P[a * 3 + AV] - minY) / R;
      const bx = (P[b * 3 + AU] - minX) / R;
      const by = (P[b * 3 + AV] - minY) / R;
      const cx = (P[c * 3 + AU] - minX) / R;
      const cy = (P[c * 3 + AV] - minY) / R;
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(area) < 1e-9) continue;
      tris++;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
      const x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      const y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
      const inv = 1 / area;
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          const py = y + 0.5;
          const w0 = ((bx - px) * (cy - py) - (cx - px) * (by - py)) * inv;
          const w1 = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) * inv;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
          const z = w0 * P[a * 3 + AUP] + w1 * P[b * 3 + AUP] + w2 * P[c * 3 + AUP];
          const k = y * W + x;
          if (z <= height[k]) continue;
          height[k] = z;
          const u = w0 * UV[a * 2] + w1 * UV[b * 2] + w2 * UV[c * 2];
          const v = w0 * UV[a * 2 + 1] + w1 * UV[b * 2 + 1] + w2 * UV[c * 2 + 1];
          // Bilinear texture lookup (texel centres at +0.5).
          const fx = Math.min(TW - 1.001, Math.max(0, u * TW - 0.5));
          const fy = Math.min(TH - 1.001, Math.max(0, v * TH - 0.5));
          const tx = Math.floor(fx);
          const ty = Math.floor(fy);
          const ux = fx - tx;
          const uy = fy - ty;
          const s00 = (ty * TW + tx) * 3;
          const s10 = s00 + 3;
          const s01 = s00 + TW * 3;
          const s11 = s01 + 3;
          for (let ch = 0; ch < 3; ch++)
            col[k * 3 + ch] = (T[s00 + ch] * (1 - ux) + T[s10 + ch] * ux) * (1 - uy) + (T[s01 + ch] * (1 - ux) + T[s11 + ch] * ux) * uy;
        }
    }
  }
  return { W, H, R, minX, minY, height, col, tris };
}

/** Separable box blur (repeated: about Gaussian) of a float grid; -Infinity cells are treated as holes. */
function blur(src, W, H, radius, passes = 3) {
  let a = Float32Array.from(src, (v) => (Number.isFinite(v) ? v : NaN));
  const b = new Float32Array(W * H);
  const line = (get, set, n) => {
    let sum = 0;
    let cnt = 0;
    const r = radius;
    for (let i = -r; i <= r; i++) {
      const v = get(Math.min(n - 1, Math.max(0, i)));
      if (!Number.isNaN(v)) {
        sum += v;
        cnt++;
      }
    }
    for (let i = 0; i < n; i++) {
      set(i, cnt ? sum / cnt : NaN);
      const out = get(Math.max(0, i - r));
      const inn = get(Math.min(n - 1, i + r + 1));
      if (!Number.isNaN(out)) {
        sum -= out;
        cnt--;
      }
      if (!Number.isNaN(inn)) {
        sum += inn;
        cnt++;
      }
    }
  };
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < H; y++) line((i) => a[y * W + i], (i, v) => (b[y * W + i] = v), W);
    for (let x = 0; x < W; x++) line((i) => b[i * W + x], (i, v) => (a[i * W + x] = v), H);
  }
  return a;
}

/** Bilinear sample of a grid (channels c) at fractional cell coordinates. */
function sample(arr, W, H, c, ch, x, y) {
  x = Math.min(W - 1.001, Math.max(0, x));
  y = Math.min(H - 1.001, Math.max(0, y));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const at = (xx, yy) => arr[(yy * W + xx) * c + ch];
  return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
}

/**
 * Cut one oriented piece (u along the trail, v across) of `L` x `Wd` metres into an N x M image of colour and
 * detail height (height minus its 1.2 m average: the slope of the hill goes away, the ruts and bumps stay).
 */
function cut(view, detail, piece, N, M) {
  const { W, H, R, minX, minY, col } = view;
  const ca = Math.cos(piece.a);
  const sa = Math.sin(piece.a);
  const rgb = new Float32Array(N * M * 3);
  const h = new Float32Array(N * M);
  for (let j = 0; j < M; j++)
    for (let i = 0; i < N; i++) {
      const u = (i / N - 0.5) * piece.len;
      const v = (j / M - 0.5) * piece.width;
      const x = (piece.x + u * ca - v * sa - minX) / R;
      const y = (piece.y + u * sa + v * ca - minY) / R;
      const k = j * N + i;
      for (let c = 0; c < 3; c++) rgb[k * 3 + c] = sample(col, W, H, 3, c, x, y);
      h[k] = sample(detail, W, H, 1, 0, x, y);
    }
  return { rgb, h };
}

/**
 * Seamless tile by overlap: the piece was cut `1 + OV` times longer and wider than the tile. The extra band at the
 * end of each axis is cross-faded onto the start, so the tile wraps with one soft blend band per axis.
 */
const OV = 0.3;
function makeSeamless(arr, N, M, c) {
  const n = Math.round(N / (1 + OV));
  const m = Math.round(M / (1 + OV));
  const ox = N - n;
  const oy = M - m;
  // Along x.
  const a = new Float32Array(n * M * c);
  for (let j = 0; j < M; j++)
    for (let i = 0; i < n; i++) {
      const t = i < ox ? 0.5 - 0.5 * Math.cos((Math.PI * i) / ox) : 1;
      for (let ch = 0; ch < c; ch++) {
        const v0 = arr[(j * N + i) * c + ch];
        const v1 = i < ox ? arr[(j * N + i + n) * c + ch] : v0;
        a[(j * n + i) * c + ch] = v1 + (v0 - v1) * t;
      }
    }
  // Along y.
  const out = new Float32Array(n * m * c);
  for (let j = 0; j < m; j++) {
    const t = j < oy ? 0.5 - 0.5 * Math.cos((Math.PI * j) / oy) : 1;
    for (let i = 0; i < n; i++)
      for (let ch = 0; ch < c; ch++) {
        const v0 = a[(j * n + i) * c + ch];
        const v1 = j < oy ? a[((j + m) * n + i) * c + ch] : v0;
        out[(j * n + i) * c + ch] = v1 + (v0 - v1) * t;
      }
  }
  return { data: out, n, m };
}

async function bakeScan(raw, scan, args) {
  const t0 = Date.now();
  const view = await topView(raw, scan);
  console.log(`scan ${scan.id}: ${view.tris} triangles, top view ${view.W} x ${view.H} at ${scan.res * 100} cm (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  if (args.overview) {
    const dir = ensureDir(path.resolve(String(args.overview)));
    const scale = 4;
    const w = Math.floor(view.W / scale);
    const h = Math.floor(view.H / scale);
    const small = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) small[(y * w + x) * 3 + c] = view.col[((y * scale) * view.W + x * scale) * 3 + c];
    // Flip y so north (scan +y) is up in the picture.
    await sharp(small, { raw: { width: w, height: h, channels: 3 } }).flip().jpeg({ quality: 85 }).toFile(path.join(dir, `${scan.id}-overview.jpg`));
    console.log(`overview: ${w} x ${h} px, 1 px = ${scan.res * scale} m, x from ${view.minX.toFixed(1)}, y from ${view.minY.toFixed(1)} (bottom)`);
    return null;
  }
  // The centre line needs the holes (outside the scan), so it is found before they are filled.
  const centre = centreLine(view);
  // Fill holes (cells no triangle covered) with the average of the neighbours, then the detail height.
  const mu = scan.metres ?? 1;
  const avg = blur(view.height, view.W, view.H, Math.round(0.4 / mu / view.R), 3);
  for (let k = 0; k < view.height.length; k++) if (!Number.isFinite(view.height[k])) view.height[k] = Number.isFinite(avg[k]) ? avg[k] : 0;
  const low = blur(view.height, view.W, view.H, Math.round(0.6 / mu / view.R), 3);
  const detail = new Float32Array(view.height.length);
  for (let k = 0; k < detail.length; k++) detail[k] = (view.height[k] - low[k]) * mu;

  const plan = TILE_PLAN[scan.id];
  const N = Number(args.size) || 512;
  const M = N;
  // One piece of tread is baked (`use`); averaging several pieces would blur the ruts away. The piece is cut larger
  // by the overlap band of makeSeamless().
  if (args.centre) {
    for (let x = Math.ceil(view.minX); x < view.minX + view.W * view.R; x += 5) {
      const c = centre(x);
      if (c) console.log(`x ${x}: centre y ${c.y.toFixed(2)}, width ${c.width.toFixed(2)} m, direction ${c.a.toFixed(2)} rad`);
    }
  }
  // A piece is placed by its x only: the centre and the direction of the tread come from the scan's centre line.
  const spec = plan.pieces[plan.use ?? 0];
  // An explicit y (and angle) places the piece directly.
  const cl = spec.y === undefined ? centre(spec.x) : { y: spec.y, a: spec.a ?? 0, width: 0 };
  if (!cl) throw new Error(`no scan at x = ${spec.x}`);
  const piece = { x: spec.x, y: cl.y + (spec.dy ?? 0), a: cl.a, len: spec.len / mu, width: spec.width / mu };
  console.log(`piece at x ${spec.x}: centre y ${cl.y.toFixed(2)}, trail width ${cl.width.toFixed(2)} m, direction ${cl.a.toFixed(2)} rad`);
  const NC = Math.round(N * (1 + OV));
  const big = { ...piece, len: piece.len * (NC / N), width: piece.width * (NC / N) };
  const c = cut(view, detail, big, NC, NC);
  if (args.preview) {
    const raw8 = Buffer.alloc(NC * NC * 3);
    for (let k = 0; k < raw8.length; k++) raw8[k] = Math.round(c.rgb[k]);
    await sharp(raw8, { raw: { width: NC, height: NC, channels: 3 } }).jpeg({ quality: 88 }).toFile(path.join(ensureDir(path.resolve(String(args.preview))), `${scan.id}-piece.jpg`));
  }
  const rgb = makeSeamless(c.rgb, NC, NC, 3).data;
  // A light blur hides the facets of the scan triangles in the normal map.
  const hh = blurWrap(makeSeamless(c.h, NC, NC, 1).data, N, M, 1);
  // Even out the brightness: remove the slow light changes of the scan (baked sun and shade), keep the local contrast.
  const lum = new Float32Array(N * M);
  for (let k = 0; k < N * M; k++) lum[k] = 0.2126 * rgb[k * 3] + 0.7152 * rgb[k * 3 + 1] + 0.0722 * rgb[k * 3 + 2];
  const lumLow = blurWrap(lum, N, M, Math.round(N / 8));
  let mean = 0;
  for (let k = 0; k < N * M; k++) mean += lum[k];
  mean /= N * M;
  const albedo = new Uint8Array(N * M * 4);
  for (let k = 0; k < N * M; k++) {
    const g = mean / Math.max(8, lumLow[k]);
    for (let ch = 0; ch < 3; ch++) albedo[k * 4 + ch] = Math.max(0, Math.min(255, Math.round(rgb[k * 3 + ch] * g)));
    albedo[k * 4 + 3] = 255;
  }
  // Normal from the detail height (tile metres per pixel), roughness from the height (high bits drier and rougher),
  // the height itself in the alpha channel (0.5 = average, +-6 cm full range) for the height blend.
  // Metres per pixel (the detail height is in scan units too).
  const px = (piece.len * mu) / N;
  const py = (piece.width * mu) / M;
  const at = (i, j) => hh[((j + M) % M) * N + ((i + N) % N)];
  const nra = new Uint8Array(N * M * 4);
  const STRENGTH = Number(args.strength) || 1.6;
  for (let j = 0; j < M; j++)
    for (let i = 0; i < N; i++) {
      const dx = ((at(i + 1, j) - at(i - 1, j)) / (2 * px)) * STRENGTH;
      const dy = ((at(i, j + 1) - at(i, j - 1)) / (2 * py)) * STRENGTH;
      const l = Math.hypot(dx, dy, 1);
      const k = (j * N + i) * 4;
      nra[k] = Math.round((-dx / l) * 127 + 128);
      nra[k + 1] = Math.round((-dy / l) * 127 + 128);
      const hv = Math.max(0, Math.min(1, 0.5 + at(i, j) / (2 * (scan.hRange ?? 0.06))));
      nra[k + 2] = Math.round(255 * (0.78 + 0.18 * hv));
      nra[k + 3] = Math.round(255 * hv);
    }
  const outDir = ensureDir(path.join(OUT, 'textures'));
  const aK = await encodeRgba(albedo, N, M, 'etc1s-srgb');
  const nK = await encodeRgba(nra, N, M, 'uastc-linear');
  fs.writeFileSync(path.join(outDir, `${scan.id}_albedo.ktx2`), aK);
  fs.writeFileSync(path.join(outDir, `${scan.id}_nra.ktx2`), nK);
  console.log(`scan ${scan.id}: tile ${piece.len * mu} x ${piece.width * mu} m, ${N} px, albedo ${kb(aK.length)}, nra ${kb(nK.length)}`);
  if (args.preview) {
    const dir = ensureDir(path.resolve(String(args.preview)));
    await sharp(Buffer.from(albedo), { raw: { width: N, height: M, channels: 4 } }).jpeg({ quality: 88 }).toFile(path.join(dir, `${scan.id}-albedo.jpg`));
    const hv = Buffer.alloc(N * M);
    for (let k = 0; k < N * M; k++) hv[k] = nra[k * 4 + 3];
    await sharp(hv, { raw: { width: N, height: M, channels: 1 } }).jpeg({ quality: 88 }).toFile(path.join(dir, `${scan.id}-height.jpg`));
    const nn = Buffer.alloc(N * M * 3);
    for (let k = 0; k < N * M; k++) {
      nn[k * 3] = nra[k * 4];
      nn[k * 3 + 1] = nra[k * 4 + 1];
      nn[k * 3 + 2] = 255;
    }
    await sharp(nn, { raw: { width: N, height: M, channels: 3 } }).jpeg({ quality: 88 }).toFile(path.join(dir, `${scan.id}-normal.jpg`));
  }
  return { id: scan.id, scale: piece.len * mu };
}

/**
 * Centre line of the scanned strip: the mean y of the covered cells in each column (the scan follows the trail, which
 * runs mostly along x), smoothed over 3 m. Returns a lookup by x with the centre, the strip width and the direction.
 */
function centreLine(view) {
  const { W, H, R, minX, minY, height } = view;
  const cy = new Float32Array(W).fill(NaN);
  const wd = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    let sum = 0;
    let n = 0;
    for (let y = 0; y < H; y++)
      if (Number.isFinite(height[y * W + x])) {
        sum += y;
        n++;
      }
    if (n > 20) {
      cy[x] = sum / n;
      wd[x] = n * R;
    }
  }
  const sm = blur(cy, W, 1, Math.round(1.5 / R), 2);
  return (wx) => {
    const x = Math.round((wx - minX) / R);
    const d = Math.round(1 / R);
    if (x - d < 0 || x + d >= W || Number.isNaN(sm[x]) || Number.isNaN(sm[x - d]) || Number.isNaN(sm[x + d])) return null;
    return { y: minY + sm[x] * R, width: wd[x], a: Math.atan2((sm[x + d] - sm[x - d]) * R, 2 * d * R) };
  };
}

/** Box blur with wrap-around (for seamless tiles). */
function blurWrap(src, N, M, r) {
  let a = Float32Array.from(src);
  const b = new Float32Array(N * M);
  for (let p = 0; p < 3; p++) {
    for (let j = 0; j < M; j++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += a[j * N + ((i + N) % N)];
      for (let i = 0; i < N; i++) {
        b[j * N + i] = s / (2 * r + 1);
        s += a[j * N + ((i + r + 1) % N)] - a[j * N + ((i - r + N) % N)];
      }
    }
    for (let i = 0; i < N; i++) {
      let s = 0;
      for (let j = -r; j <= r; j++) s += b[((j + M) % M) * N + i];
      for (let j = 0; j < M; j++) {
        a[j * N + i] = s / (2 * r + 1);
        s += b[((j + r + 1) % M) * N + i] - b[((j - r + M) % M) * N + i];
      }
    }
  }
  return a;
}

export async function buildScans(args = parseArgs()) {
  const raw = rawDir(args);
  const out = [];
  const only = args.only ? new Set(String(args.only).split(',')) : null;
  for (const scan of SCANS) {
    if (only && !only.has(scan.id)) continue;
    if (!fs.existsSync(path.join(raw, scan.dir, scan.gltf))) {
      console.log(`scan ${scan.id}: ${scan.dir}/${scan.gltf} not found, skipped`);
      continue;
    }
    const r = await bakeScan(raw, scan, args);
    if (r) out.push(r);
  }
  return out;
}

if (process.argv[1]?.endsWith('scan-bake.mjs')) {
  buildScans().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

/** Metres covered by one repeat of a baked scan tile (for the manifest). */
export function scanScale(id) {
  const scan = SCANS.find((s) => s.id === id);
  const plan = TILE_PLAN[id];
  if (!scan || !plan) return null;
  return plan.pieces[plan.use ?? 0].len;
}
