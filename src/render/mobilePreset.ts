import type { Quality } from './renderer';
import { DYNRES_MOBILE } from './dynres';

/**
 * The Mobile quality preset (the default on phones and tablets): a lower render scale that adapts to keep about
 * 30 to 60 fps, no ambient occlusion, bloom, motion blur, TRAA, god rays or camera chain (the picture goes straight
 * to the screen with MSAA), a small shadow map that only the rider and the bike use, fewer trees and little
 * grass, and textures one mip level smaller.
 */
export function mobilePreset(): Quality {
  return {
    level: 'mobile',
    pixelRatio: 1.25,
    shadows: true,
    shadowMapSize: 1024,
    shadowBox: 28,
    post: { ao: false, bloom: false, motionBlur: false, grade: false, traa: false, godrays: false, godraySteps: 0, godrayScale: 0.5, aoScale: 0.5, aoSamples: 12, camera: false },
    world: { antiTile: false, grassDensity: 0.15, grassDistance: 28, treeLod: [28, 65, 130], treeShadowLods: 0, forestDensity: 0.4, propDistance: 70, undergrowth: 0.4, canopy: 0.4, clutter: 0.25 },
    atmosphere: { shafts: 0, leaves: 48, dust: 48, haze: 0, rain: 700 },
    dynamicRes: DYNRES_MOBILE,
    textureMipSkip: 1,
  };
}
