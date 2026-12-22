// KTX2 (Basis Universal) encoding with the ktx2-encoder WASM build, so no native toktx is needed.
import sharp from 'sharp';
import { encodeToKTX2 } from 'ktx2-encoder';

/** Serialise encodes: the WASM module is not re-entrant. */
let chain = Promise.resolve();

/**
 * Encode raw RGBA pixels to KTX2.
 * mode 'etc1s-srgb'  colour maps (small, perceptual)
 * mode 'etc1s-linear' data maps where small size matters more than precision
 * mode 'uastc-linear' normal and packed data maps (high quality, Zstandard supercompressed)
 */
export function encodeRgba(rgba, width, height, mode) {
  const run = async () => {
    const base = {
      generateMipmap: true,
      imageDecoder: async () => ({ data: rgba, width, height }),
    };
    const opts =
      mode === 'uastc-linear'
        ? { ...base, isUASTC: true, needSupercompression: true, enableRDO: true, rdoQualityLevel: 1.0, uastcLDRQualityLevel: 2, isPerceptual: false, isInputSRGB: false, isSetKTX2SRGBTransferFunc: false }
        : { ...base, isUASTC: false, qualityLevel: 200, compressionLevel: 2, isPerceptual: mode === 'etc1s-srgb', isInputSRGB: mode === 'etc1s-srgb', isSetKTX2SRGBTransferFunc: mode === 'etc1s-srgb' };
    // The encoder prints progress through console.log; keep the pipeline output short.
    const log = console.log;
    console.log = () => {};
    try {
      // The input buffer is ignored when imageDecoder is set, but must be non-empty.
      return await encodeToKTX2(new Uint8Array(4), opts);
    } finally {
      console.log = log;
    }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

/** Decode any image to RGBA at a square size (power of two). */
export async function readRgba(input, size) {
  const { data, info } = await sharp(input).resize(size, size, { fit: 'fill', kernel: 'lanczos3' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
}

/** Read one channel (0..3) of an image as a Uint8Array at a square size. */
export async function readChannel(input, size, channel) {
  const { data } = await readRgba(input, size);
  const out = new Uint8Array(size * size);
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + channel];
  return out;
}
