import { Color, MeshBasicNodeMaterial, MeshStandardNodeMaterial, type Material, type MeshStandardMaterial, type Texture } from 'three/webgpu';
import { attribute, float, mix, modelPosition, normalLocal, positionLocal, sin, texture, time, uniform } from 'three/tsl';
import { registerCutout } from './materials';

/**
 * Materials of the race venue files (start, finish, course dressing, crowd). The files use standard glTF PBR materials;
 * the game turns each into a node material so that the team colour (ORM blue channel = mask, USAGE.md of the venue
 * assets) and the flag wind can be added. All venue pieces share one team colour.
 */

/** The grey of the team-colour areas in the textures. */
const MASK_GREY = 0.62;

/** Team colour of the venue banners, flags, scarves and caps (the orange of the game's start banner). */
export const venueTeam = uniform(new Color(0xff5a1f));

export interface VenueMaterialOptions {
  /** Cloth: matte (high roughness, low reflection). Used for the spectators. */
  matte?: boolean;
}

/** Roughness range for matte cloth: the file's roughness map is squeezed into this band so that jackets do not shine. */
const MATTE_MIN = 0.72;

/**
 * Node material for one glTF material of a venue file. Team materials (`userData.teamMask`) get the team colour from the ORM
 * blue channel; alpha-tested ones (mesh fence, hair) become registered cut-outs.
 */
export function venueMaterial(src: Material, opts: VenueMaterialOptions = {}): MeshStandardNodeMaterial {
  const s = src as MeshStandardMaterial;
  const m = new MeshStandardNodeMaterial();
  m.name = s.name;
  m.side = s.side;
  m.color.copy(s.color);
  m.roughness = s.roughness;
  m.metalness = s.metalness;
  m.emissive.copy(s.emissive);
  m.emissiveIntensity = s.emissiveIntensity;
  m.normalMap = s.normalMap;
  m.normalScale.copy(s.normalScale);
  m.aoMap = s.aoMap;
  m.aoMapIntensity = s.aoMapIntensity;
  m.metalnessMap = s.metalnessMap;
  m.transparent = s.transparent;
  m.alphaTest = s.alphaTest;
  const base = s.map as Texture | null;
  const orm = (s.metalnessMap ?? s.aoMap) as Texture | null;
  if (opts.matte && orm) {
    // Cloth and skin: the roughness from the map, raised to 0.72..1; no map-based shine.
    m.roughnessNode = texture(orm).g.mul(1 - MATTE_MIN).add(MATTE_MIN);
    m.roughness = 1;
    m.envMapIntensity = 0.55;
  } else m.roughnessMap = s.roughnessMap;
  if (s.userData?.teamMask && base && orm) {
    const c = texture(base).rgb;
    m.colorNode = mix(c, c.mul(venueTeam.div(MASK_GREY)), texture(orm).b);
  } else m.map = base;
  if (s.alphaTest > 0) registerCutout(m, false);
  return m;
}

/**
 * Flag cloth that moves in the wind. The files give the flags a float vertex attribute `_wind` (0 at the pole, 1 at the free
 * edge). The vertices bend along the cloth normal by `_wind * sin(time * f + phase + y * k) * amplitude`. The phase comes from
 * the position of the object, so each flag has its own phase. Use it on plain meshes (not instanced ones).
 */
export function flagMaterial(src: Material): MeshStandardNodeMaterial {
  const m = venueMaterial(src);
  const wind = attribute('_wind', 'float');
  const phase = modelPosition.x.mul(0.37).add(modelPosition.z.mul(0.29));
  const t = time.mul(3.4).add(phase).add(positionLocal.y.mul(2.3));
  // A slow swell with a faster flutter on top; the edge moves most.
  const bend = sin(t).add(sin(t.mul(2.1).add(1.3)).mul(0.35)).mul(0.5).add(0.25);
  m.positionNode = positionLocal.add(normalLocal.mul(wind.mul(wind).mul(bend).mul(float(0.32))));
  return m;
}

/** Dark lens material of a clock light; the game sets `emissive` on it. */
export function lampOff(m: MeshStandardNodeMaterial) {
  m.emissive.set(0x000000);
  m.emissiveIntensity = 1;
}

export function lampOn(m: MeshStandardNodeMaterial, color: number, intensity = 5) {
  m.emissive.set(color);
  m.emissiveIntensity = intensity;
}

/** A lit screen that shows a canvas texture (clock display, board). */
export function screenMaterial(map: Texture): MeshBasicNodeMaterial {
  return new MeshBasicNodeMaterial({ map });
}

