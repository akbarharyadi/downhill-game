import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  Color,
  DirectionalLight,
  FogExp2,
  GPUTimer,
  HemisphereLight,
  NoToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  Quaternion,
  RenderPipeline,
  RGFormat,
  Scene,
  Vector3,
  WebGPURenderer,
  type Node,
} from 'three/webgpu';
import {
  clamp,
  convertToTexture,
  dot,
  float,
  int,
  mix,
  mrt,
  mx_noise_float,
  output,
  pass,
  screenUV,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
  velocity,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { godrays } from 'three/addons/tsl/display/GodraysNode.js';
import { sharpen } from 'three/addons/tsl/display/SharpenNode.js';
import { film } from 'three/addons/tsl/display/FilmNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import type { AssetLibrary } from '../assets/library';
import type { WorldQuality } from './world';
import type { AtmosphereQuality } from './atmosphere';
import { HELMET_LAYER } from './character';
import { AutoExposure } from './exposure';
import { sunUniforms } from './materials';
import { mobilePreset } from './mobilePreset';
import { LensDrops } from './lensDrops';
import type { DynResConfig } from './dynres';

export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra' | 'mobile';

export interface Quality {
  level: QualityLevel;
  pixelRatio: number;
  shadows: boolean;
  shadowMapSize: number;
  /** Half size in metres of the camera-following shadow box. */
  shadowBox: number;
  post: {
    ao: boolean;
    bloom: boolean;
    motionBlur: boolean;
    grade: boolean;
    /** Temporal anti-aliasing (TRAA) instead of MSAA; foliage uses hashed alpha with it. */
    traa: boolean;
    /** Ray-marched light shafts from the sun's shadow map. */
    godrays: boolean;
    /** Ray-march steps of the god rays, and the size of their buffer (share of the picture size). */
    godraySteps: number;
    godrayScale: number;
    /** GTAO: buffer size (share of the picture size) and samples. */
    aoScale: number;
    aoSamples: number;
    /** Action-camera look: auto exposure, tone curve, rolling shutter, lens, grain and sharpening. */
    camera: boolean;
  };
  world: WorldQuality;
  atmosphere: AtmosphereQuality;
  /** Dynamic resolution (phones): the render scale follows the frame rate. Absent: a fixed scale. */
  dynamicRes?: DynResConfig;
  /** Mip levels to drop from KTX2 textures (phones: less memory and bandwidth). */
  textureMipSkip?: number;
}

/** The four menu presets. */
export function qualityPreset(level: QualityLevel): Quality {
  if (level === 'mobile') return mobilePreset();
  if (level === 'low')
    return {
      level,
      pixelRatio: 1,
      shadows: false,
      shadowMapSize: 1024,
      shadowBox: 35,
      post: { ao: false, bloom: false, motionBlur: false, grade: false, traa: false, godrays: false, godraySteps: 0, godrayScale: 0.5, aoScale: 0.5, aoSamples: 12, camera: false },
      world: { antiTile: false, grassDensity: 0, grassDistance: 0, treeLod: [35, 80, 170], treeShadowLods: 0, forestDensity: 0.5, propDistance: 90, undergrowth: 0.5, canopy: 0.5, clutter: 0.3 },
      atmosphere: { shafts: 0, leaves: 0, dust: 48, haze: 0, rain: 900 },
    };
  if (level === 'medium')
    return {
      level,
      pixelRatio: 1.25,
      shadows: true,
      shadowMapSize: 2048,
      shadowBox: 45,
      post: { ao: false, bloom: true, motionBlur: false, grade: true, traa: false, godrays: false, godraySteps: 0, godrayScale: 0.5, aoScale: 0.5, aoSamples: 12, camera: true },
      world: { antiTile: true, grassDensity: 0.45, grassDistance: 55, treeLod: [50, 120, 230], treeShadowLods: 1, forestDensity: 0.8, propDistance: 140, undergrowth: 0.8, canopy: 0.8, clutter: 0.7 },
      atmosphere: { shafts: 0.7, leaves: 260, dust: 96, haze: 0.7, rain: 1800 },
    };
  // High: the god rays march 24 steps in a half-size buffer (they were 48: the most expensive single step of the chain).
  if (level === 'high')
    return {
      level,
      pixelRatio: 1.75,
      shadows: true,
      shadowMapSize: 4096,
      shadowBox: 60,
      post: { ao: true, bloom: true, motionBlur: true, grade: true, traa: true, godrays: true, godraySteps: 24, godrayScale: 0.5, aoScale: 0.5, aoSamples: 12, camera: true },
      world: { antiTile: true, grassDensity: 0.8, grassDistance: 75, treeLod: [70, 160, 320], treeShadowLods: 2, forestDensity: 1, propDistance: 200, undergrowth: 1, canopy: 1, clutter: 1 },
      atmosphere: { shafts: 0.6, leaves: 520, dust: 320, haze: 1, rain: 3000 },
    };
  // Ultra: High with the most expensive steps at full strength: 48 god-ray steps in a 3/4 size buffer, GTAO at 3/4 size
  // with 16 samples, a pixel ratio of 2, and longer draw distances.
  return {
    level: 'ultra',
    pixelRatio: 2,
    shadows: true,
    shadowMapSize: 4096,
    shadowBox: 60,
    post: { ao: true, bloom: true, motionBlur: true, grade: true, traa: true, godrays: true, godraySteps: 48, godrayScale: 0.75, aoScale: 0.75, aoSamples: 16, camera: true },
    world: { antiTile: true, grassDensity: 1, grassDistance: 95, treeLod: [80, 190, 380], treeShadowLods: 2, forestDensity: 1, propDistance: 240, undergrowth: 1, canopy: 1, clutter: 1 },
    atmosphere: { shafts: 0.6, leaves: 700, dust: 400, haze: 1, rain: 4000 },
  };
}

/** Which camera the picture comes from: the lens and the rolling shutter differ. */
export type LensKind = 'chase' | 'helmet' | 'chest';

const _q = new Quaternion();
const _fwd = new Vector3();

/** Owns the WebGPU (or WebGL2 fallback) renderer, scene, camera, lights and post-processing. */
export class Renderer {
  readonly renderer: WebGPURenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(68, 1, 0.1, 16000);
  readonly sun = new DirectionalLight(0xfff1dc, 3.2);
  readonly hemi = new HemisphereLight(0xcfe3ff, 0x4a5a3a, 0.35);
  readonly sunDir = new Vector3(-0.45, 0.75, 0.35).normalize();
  /** Colour of the air far away (for the aerial perspective of the distant mountains). */
  readonly haze = new Color(0x9fbcd8);
  backend = 'unknown';
  /** True while TRAA runs (foliage then uses hashed alpha). */
  temporalAA = false;
  /** Called when temporalAA changes (the asset library switches the foliage materials). */
  onTemporalAA: ((on: boolean) => void) | null = null;
  private pipeline: RenderPipeline | null = null;
  private exposure: AutoExposure | null = null;
  /** 0..1 motion blur strength, set from the rider's speed each frame. */
  readonly blurAmount = uniform(0);
  /**
   * Photo mode: an exposure factor (1 = as metered), and depth of field when it is on (focus distance and the depth of
   * the sharp zone in metres, bokeh size). The depth of field is a pipeline step, so turning it on builds the pipeline again.
   */
  readonly photoExposure = uniform(1);
  readonly dofFocus = uniform(8);
  readonly dofRange = uniform(6);
  readonly dofBokeh = uniform(1.5);
  private photoDof = false;
  /** 0..1 action-camera lens on the rider (helmet or chest): barrel distortion and a stronger vignette. */
  readonly lens = uniform(0);
  /** Rolling shutter: screen shift per picture height from the camera's turn rate (x: yaw, y: pitch). */
  private shutter = uniform(new Vector3());
  /** 0..1: the camera looks toward the sun (lens dirt and flare show). */
  private backlight = uniform(0);
  private lensKind: LensKind = 'chase';
  /** Rain drops and mud on the helmet or chest camera lens (see lensDrops.ts). */
  readonly lensDrops = new LensDrops();
  /** 0..1: how strong the drops show in the camera read (from lensDrops.strength each frame). */
  readonly lensWet = uniform(0);
  /** True when the pipeline shows the drops (the camera read); else the overlay canvas draws them. */
  lensFx = false;
  private snap = new Vector3();
  private lastQ = new Quaternion();
  private lastT = 0;
  private rate = new Vector3();

  constructor(canvasParent: HTMLElement, public quality: Quality) {
    // ?renderer=webgl forces the WebGL2 backend (for checks of the fallback path).
    const forceWebGL = new URLSearchParams(location.search).get('renderer') === 'webgl';
    // MSAA for the direct render (Low) and the scene pass on Medium; the High scene pass turns it off for TRAA.
    this.renderer = new WebGPURenderer({ antialias: true, powerPreference: 'high-performance', forceWebGL });
    this.resScale = quality.dynamicRes ? quality.dynamicRes.steps[quality.dynamicRes.start] : 1;
    this.applyPixelRatio();
    // ACES Filmic for the direct render (Low); the post-processing chain has its own action-camera curve.
    const agx = new URLSearchParams(location.search).get('tonemap') === 'agx';
    this.renderer.toneMapping = agx ? AgXToneMapping : ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = agx ? 1.4 : 1.1;
    // Dither the 8-bit output: no banding in the sky gradient and the fog.
    this.renderer.dithering = true;
    this.renderer.shadowMap.enabled = quality.shadows;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.domElement.id = 'game-canvas';
    canvasParent.appendChild(this.renderer.domElement);

    const fogColor = new Color(0x9fbcd8);
    this.scene.fog = new FogExp2(fogColor, 0.0016);
    this.scene.background = fogColor;
    this.scene.add(this.hemi);
    this.sun.castShadow = quality.shadows;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.sun.shadow.radius = 1.5;
    this.applyShadowBox();
    // The local rider's helmet is on its own layer (hidden from the helmet camera); it still casts a shadow.
    this.sun.shadow.camera.layers.enable(HELMET_LAYER);
    this.scene.add(this.sun, this.sun.target);

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  async init() {
    await this.renderer.init();
    const backend = this.renderer.backend as unknown as { isWebGPUBackend?: boolean };
    this.backend = backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
    this.buildPipeline();
  }

  private applyShadowBox() {
    const q = this.quality;
    this.sun.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
    const sc = this.sun.shadow.camera;
    sc.left = -q.shadowBox;
    sc.right = q.shadowBox;
    sc.top = q.shadowBox;
    sc.bottom = -q.shadowBox;
    sc.near = 1;
    sc.far = 400;
    sc.updateProjectionMatrix();
    // A new map size needs a new shadow map.
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
  }

  /**
   * Sky background and image-based lighting from the asset library. With an HDRI, the sun direction
   * and colour come from the sun in the image, and the fog uses the sky colour at the horizon.
   */
  setEnvironment(assets: AssetLibrary) {
    const sky = assets.skyInfo(this.sunDir);
    this.scene.background = sky.texture;
    this.scene.environment = sky.texture;
    this.sunDir.copy(sky.sunDir);
    // A lower sun (at most 40 degrees) gives longer shadows of the trunks and dappled light through the canopy.
    const maxElev = Math.sin((40 * Math.PI) / 180);
    if (this.sunDir.y > maxElev) {
      const h = Math.hypot(this.sunDir.x, this.sunDir.z) || 1;
      const k = Math.sqrt(1 - maxElev * maxElev) / h;
      this.sunDir.set(this.sunDir.x * k, maxElev, this.sunDir.z * k);
    }
    // Slightly warm afternoon sun.
    this.sun.color.copy(sky.sunColor).multiply(new Color(1.0, 0.9, 0.76));
    if (sky.real) {
      // A strong sun and little sky light: crisp sun patches and dark shade under the canopy, like camera footage
      // on a clear day. The auto exposure of the camera chain decides how bright the sky ends up.
      this.scene.environmentIntensity = 0.42;
      this.scene.backgroundIntensity = 1.6;
      this.sun.intensity = 6.6;
      this.hemi.intensity = 0.04;
      // Light haze between the trees: the colour of the sky at the horizon, a little greyer.
      const fog = sky.horizon.clone().lerp(new Color(0.62, 0.66, 0.66), 0.4);
      const l = Math.max(fog.r, fog.g, fog.b);
      // Under the auto exposure a bright fog turns the forest white: keep it near the brightness of lit foliage.
      if (l > 0.42) fog.multiplyScalar(0.42 / l);
      (this.scene.fog as FogExp2).color.copy(fog);
      (this.scene.fog as FogExp2).density = 0.0032;
      this.haze.copy(fog);
    } else {
      this.scene.environmentIntensity = 0.55;
      this.sun.intensity = 2.6;
      this.hemi.intensity = 0.7;
    }
    this.baseSun = this.sun.intensity;
    this.baseFog = (this.scene.fog as FogExp2).density;
    this.baseEnv = this.scene.environmentIntensity;
    this.baseHemi = this.hemi.intensity;
    this.baseBg = this.scene.backgroundIntensity;
    this.baseFogColor.copy((this.scene.fog as FogExp2).color);
    this.applyWeather();
  }

  private baseSun = 0;
  /** Strength of the god-ray light (follows the sun; a uniform, so the weather needs no new pipeline). */
  private sunGlow = uniform(0.01);
  private baseFog = 0.0016;
  private damp = false;
  private wet = false;
  private baseEnv = -1;
  private baseHemi = -1;
  private baseBg = -1;
  private baseFogColor = new Color(-1, -1, -1);

  /** Damp conditions: a weaker, hazier sun and a little more mist between the trees. Wet: an overcast, rainy day. */
  setDamp(on: boolean, wet = false) {
    this.damp = on;
    this.wet = on && wet;
    // Uniforms only: no material and no pipeline is compiled again when the weather changes.
    this.applyWeather();
  }

  private applyWeather() {
    if (this.baseEnv < 0) {
      this.baseEnv = this.scene.environmentIntensity;
      this.baseHemi = this.hemi.intensity;
      this.baseBg = this.scene.backgroundIntensity;
    }
    if (this.baseFogColor.r < 0) this.baseFogColor.copy((this.scene.fog as FogExp2).color);
    // Rain: a dull, blurred sky and a grey mist (the clear-day sky picture stays, but it no longer reads as blue sky).
    this.scene.backgroundIntensity = this.baseBg * (this.wet ? 0.6 : 1);
    this.scene.backgroundBlurriness = this.wet ? 0.55 : 0;
    const fc = (this.scene.fog as FogExp2).color.copy(this.baseFogColor);
    if (this.wet) fc.lerp(new Color(0.36, 0.38, 0.39), 0.65);
    if (this.baseSun > 0) this.sun.intensity = this.baseSun * (this.wet ? 0.05 : this.damp ? 0.62 : 1);
    // At 5 % sun the shadows are not visible. `castShadow` stays fixed (a change compiles every material again):
    // in the rain the shadow strength is 0 (a uniform) and the shadow map is not drawn (a whole pass less).
    this.sun.shadow.intensity = this.wet ? 0 : 1;
    this.sun.shadow.autoUpdate = !this.wet;
    this.sunGlow.value = this.sun.intensity * 0.01;
    (this.scene.fog as FogExp2).density = this.baseFog * (this.wet ? 2.3 : this.damp ? 1.45 : 1);
    // Rain: the light comes from the grey sky, not the sun: almost no direct sun (no hard shadows), more sky light.
    this.scene.environmentIntensity = this.baseEnv * (this.wet ? 1.5 : 1);
    this.hemi.intensity = this.baseHemi * (this.wet ? 3 : 1);
    // Foliage translucency uses the same sun.
    sunUniforms.dir.value.copy(this.sunDir);
    sunUniforms.color.value.copy(this.sun.color).multiplyScalar(this.sun.intensity);
  }

  /** Which camera is in use (lens, rolling shutter strength). */
  setLens(kind: LensKind) {
    this.lensKind = kind;
    this.lens.value = kind === 'chase' ? 0 : 1;
  }

  /** Helmet camera lens on or off (kept for the callers that only know the helmet camera). */
  setHelmetLens(on: boolean) {
    this.setLens(on ? 'helmet' : 'chase');
  }

  /** Jump the auto exposure to its target on the next frame (a new shot or a camera cut). */
  resetExposure() {
    if (this.exposure) this.exposure.snap.value = 1;
  }

  /** Current exposure (GPU read-back; debugging only). */
  async readExposure() {
    return this.exposure ? this.exposure.read(this.renderer) : null;
  }

  /** Keep the shadow box centred on the focus point, snapped to shadow-map texels so edges do not shimmer. */
  followSun(focus: Vector3) {
    const texel = (this.quality.shadowBox * 2) / this.quality.shadowMapSize;
    this.snap.set(Math.round(focus.x / texel) * texel, Math.round(focus.y / texel) * texel, Math.round(focus.z / texel) * texel);
    this.sun.position.copy(this.snap).addScaledVector(this.sunDir, 200);
    this.sun.target.position.copy(this.snap);
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Render scale of the dynamic resolution (1 = the pixel ratio of the preset). */
  private resScale = 1;

  private applyPixelRatio() {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.quality.pixelRatio) * this.resScale);
  }

  /** Dynamic resolution: set the render scale (0.3 .. 1) of the preset's pixel ratio. */
  setResolutionScale(scale: number) {
    const s = Math.min(1, Math.max(0.3, scale));
    if (s === this.resScale) return;
    this.resScale = s;
    this.applyPixelRatio();
    this.resize();
  }

  /** The dynamic render scale in use (for the debug overlay). */
  get renderScale() {
    return this.resScale;
  }

  /** The pixel ratio in use (for the debug overlay). */
  get pixelRatio() {
    return this.renderer.getPixelRatio();
  }

  setQuality(q: Quality) {
    this.quality = q;
    this.resScale = q.dynamicRes ? q.dynamicRes.steps[q.dynamicRes.start] : 1;
    this.applyPixelRatio();
    this.renderer.shadowMap.enabled = q.shadows;
    this.sun.castShadow = q.shadows;
    this.applyShadowBox();
    this.resize();
    if (this.backend !== 'unknown') this.buildPipeline();
  }

  /**
   * Post-processing chain for the current quality, in this order:
   * scene (MSAA, or TRAA on High) -> GTAO -> motion blur -> god rays -> bloom and lens dirt (linear light) ->
   * auto exposure -> colour grade -> action-camera tone curve -> rolling shutter, barrel distortion and chromatic
   * aberration (one bent texture read) -> sharpening -> film grain. The pipeline's output transform only converts to sRGB.
   */
  private postNodes: { dispose?: () => void }[] = [];

  private buildPipeline() {
    this.lensFx = false;
    this.pipeline?.dispose();
    this.pipeline = null;
    // The pipeline only frees its own quad: the passes and their render targets are freed here.
    for (const n of this.postNodes) {
      try {
        n.dispose?.();
      } catch {
        /* already freed */
      }
    }
    this.postNodes = [];
    this.exposure?.dispose();
    this.exposure = null;
    const p = this.quality.post;
    // Debug and timing: ?off=ao,motionblur,godrays,traa,bloom,exposure,grade,curve,ca,sharpen,grain,camera switches single
    // post steps off (tools/perf.mjs --sweep measures each), ?gr=<n> sets the god-ray steps.
    const params = new URLSearchParams(location.search);
    const off = new Set((params.get('off') ?? '').split(',').filter(Boolean));
    const grSteps = Number(params.get('gr')) || p.godraySteps;
    // ?traa=0 turns TRAA off (MSAA and alpha-tested foliage instead). It works on both backends.
    const useTraa = p.traa && params.get('traa') !== '0' && !off.has('traa');
    if (useTraa !== this.temporalAA) {
      this.temporalAA = useTraa;
      this.onTemporalAA?.(useTraa);
    }
    const agx = new URLSearchParams(location.search).get('tonemap') === 'agx';
    const cam = p.camera && !agx && !off.has('camera');
    this.renderer.toneMapping = cam ? NoToneMapping : agx ? AgXToneMapping : ACESFilmicToneMapping;
    if (!p.ao && !p.bloom && !p.motionBlur && !p.grade && !cam && !this.photoDof) return;
    const pipeline = new RenderPipeline(this.renderer);
    const scenePass = pass(this.scene, this.camera, useTraa ? { samples: 0 } : {});
    this.postNodes.push(scenePass);
    const useMb = p.motionBlur && !off.has('motionblur');
    const needVel = useMb || useTraa;
    if (needVel) {
      scenePass.setMRT(mrt({ output, velocity }));
      scenePass.getTexture('velocity').format = RGFormat;
    }
    const color = scenePass.getTextureNode('output');
    const depth = scenePass.getTextureNode('depth');
    let rgb: Node<'vec3'> = color.rgb;
    let colorTex: Node<'vec4'> = color;
    if (useTraa) {
      const t = traa(color, depth, scenePass.getTextureNode('velocity'), this.camera);
      this.postNodes.push(t as unknown as { dispose?: () => void });
      colorTex = (t as unknown as { getTextureNode(): Node<'vec4'> }).getTextureNode();
      rgb = colorTex.rgb;
    }
    if (useMb) {
      // No blur on the sky (depth at the far plane): its velocity is not meaningful. The blur length is limited
      // (2 % of the screen): fast parts such as the wheel spokes would otherwise show as separate copies.
      const notSky = float(1).sub(step(0.99995, depth.r));
      const v0 = scenePass.getTextureNode('velocity').xy.mul(this.blurAmount).mul(notSky);
      const vel = v0.mul(float(0.02).div(v0.length().max(0.02)));
      rgb = (motionBlur(colorTex, vel, int(16)) as unknown as Node<'vec4'>).rgb;
    }
    if (p.ao && !off.has('ao')) {
      const aoPass = ao(depth, null as unknown as Node, this.camera);
      this.postNodes.push(aoPass as unknown as { dispose?: () => void });
      aoPass.resolutionScale = p.aoScale;
      aoPass.radius.value = 1.4;
      aoPass.distanceExponent.value = 1.5;
      aoPass.samples.value = p.aoSamples;
      const aoValue = aoPass.getTextureNode().sample(screenUV).r;
      rgb = rgb.mul(mix(float(1), aoValue, 0.85));
    }
    if (this.photoDof) {
      // Photo mode only: depth of field (a gather blur by the circle of confusion from the depth).
      const d = dof(vec4(rgb, 1), scenePass.getViewZNode(), this.dofFocus, this.dofRange, this.dofBokeh) as unknown as Node<'vec4'>;
      this.postNodes.push(d as unknown as { dispose?: () => void });
      rgb = d.rgb;
    }
    if (p.godrays && this.quality.shadows && !off.has('godrays')) {
      // Light shafts: in-scattered sun light where the air between the camera and a surface is lit (sun shadow map).
      const g = godrays(depth, this.camera, this.sun);
      this.postNodes.push(g as unknown as { dispose?: () => void });
      g.raymarchSteps.value = grSteps;
      g.density.value = 0.5;
      g.maxDensity.value = 0.45;
      g.distanceAttenuation.value = 2;
      g.resolutionScale = p.godrayScale;
      const shaft = g.getTextureNode().sample(screenUV).r;
      const sc = this.sun.color;
      rgb = rgb.add(vec3(sc.r, sc.g, sc.b).mul(shaft).mul(this.sunGlow));
    }
    let bloomRgb: Node<'vec3'> | null = null;
    if (p.bloom && !off.has('bloom')) {
      const b = bloom(vec4(rgb, 1), 0.12, 0.35, 0.85);
      this.postNodes.push(b as unknown as { dispose?: () => void });
      bloomRgb = b.rgb;
      rgb = rgb.add(b.rgb);
    }
    if (cam && bloomRgb) {
      // Lens dirt: smudges on the front glass light up when the camera looks toward the sun (driven by the bloom).
      const d1 = mx_noise_float(vec3(screenUV.mul(vec2(6.5, 3.8)), 1.7)).mul(0.5).add(0.5);
      const d2 = mx_noise_float(vec3(screenUV.mul(vec2(23, 13)), 4.2)).mul(0.5).add(0.5);
      const spots = smoothstep(0.62, 0.8, d2).mul(0.7).add(smoothstep(0.45, 0.75, d1).mul(0.5));
      rgb = rgb.add(bloomRgb.mul(spots).mul(this.backlight).mul(1.2));
    }
    if (cam && !off.has('exposure')) {
      const ae = new AutoExposure(scenePass.getTexture('output'), { key: 0.15, strength: 0.8, min: 0.25, max: 5 });
      this.exposure = ae;
      rgb = rgb.mul(ae.value);
    }
    // Photo mode exposure (1 outside photo mode).
    rgb = rgb.mul(this.photoExposure);
    if (p.grade && !off.has('grade')) {
      // Film-like grade in linear light: more contrast around mid grey (applied to the luminance, so hues stay),
      // a vivid action-camera colour profile (saturation 1.06 plus a vibrance boost on dull colours, so the already
      // saturated orange kit does not clip), golden sunlight and neutral-cool shade.
      const lum = rgb.dot(vec3(0.2126, 0.7152, 0.0722)).max(1e-4);
      const lum2 = lum.div(0.18).pow(1.22).mul(0.18);
      rgb = rgb.mul(lum2.div(lum));
      const warm = mix(vec3(0.985, 1.0, 1.015), vec3(1.07, 1.0, 0.92), lum2.div(lum2.add(0.5)));
      rgb = rgb.mul(warm);
      const mx = rgb.x.max(rgb.y).max(rgb.z);
      const mn = rgb.x.min(rgb.y).min(rgb.z);
      const chroma = mx.sub(mn).div(mx.max(1e-4)).clamp(0, 1);
      const sat = float(1.06).add(float(0.14).mul(float(1).sub(chroma)));
      rgb = mix(vec3(lum2, lum2, lum2), rgb, sat).max(0);
    }
    if (cam && !off.has('curve')) {
      // Action-camera tone curve (a fitted filmic curve, per channel): a firm toe and a short shoulder, so the
      // sky and sun patches clip to white early, as on a small sensor.
      const c = rgb.max(0).mul(1.35);
      rgb = c.mul(c.mul(2.51).add(0.03)).div(c.mul(c.mul(2.43).add(0.59)).add(0.14)).clamp(0, 1);
      // A true black point: no milky shadows.
      rgb = rgb.sub(0.014).max(0).div(0.986);
    }
    if (p.grade) {
      const vig = screenUV.distance(vec2(0.5, 0.5)).remapClamp(0.45, 0.95, 1, 0.82);
      rgb = rgb.mul(vig);
      // Rider-mounted camera: a darker vignette.
      const vigLens = screenUV.distance(vec2(0.5, 0.5)).remapClamp(0.35, 0.9, 1, 0.62);
      rgb = rgb.mul(mix(float(1), vigLens, this.lens));
    }
    if (!cam && !p.grade) {
      pipeline.outputNode = vec4(rgb, 1);
      this.pipeline = pipeline;
      return;
    }
    // One bent texture read: rolling shutter (rows are read from top to bottom, so a turning camera skews the
    // picture), barrel distortion of the wide lens, and chromatic aberration that grows toward the edges.
    const tex = convertToTexture(vec4(rgb, 1));
    this.postNodes.push(tex as unknown as { dispose?: () => void });
    const uv0 = screenUV;
    // Row time from -0.5 (top) to 0.5 (bottom).
    const row = uv0.y.sub(0.5);
    const rs = cam ? vec2(this.shutter.x.mul(row), this.shutter.y.mul(row)) : vec2(0, 0);
    const c = uv0.add(rs).sub(0.5);
    const k = this.lens.mul(0.16);
    const r2 = dot(c, c);
    let bent = c.mul(float(1).add(r2.mul(k))).mul(float(1).sub(k.mul(0.46)));
    let out: Node<'vec4'>;
    this.lensFx = cam;
    // Rain drops on the lens (helmet and chest camera in the wet): the slope of each drop bends the read (refraction),
    // the rim of a drop is a little darker, and mud covers the picture. The drop texture is 256 x 144.
    // The read is always in the pipeline (a new pipeline compiles every material again): `lensWet` is 0 on a dry or
    // damp track, then the drop texture is empty and the read changes nothing.
    const lensOn = cam;
    let mud: Node<'float'> = float(0);
    let rim: Node<'float'> = float(0);
    if (lensOn) {
      const lt = this.lensDrops.texture;
      lt.flipY = false;
      const h0 = texture(lt, uv0).r;
      const hx = texture(lt, uv0.add(vec2(1 / 256, 0))).r;
      const hy = texture(lt, uv0.add(vec2(0, 1 / 144))).r;
      mud = texture(lt, uv0).g.mul(this.lensWet);
      bent = bent.sub(vec2(hx.sub(h0), hy.sub(h0)).mul(this.lensWet.mul(0.16)));
      rim = smoothstep(0.04, 0.25, h0).mul(float(1).sub(smoothstep(0.3, 0.8, h0))).mul(this.lensWet).mul(0.55);
    }
    if (cam) {
      if (off.has('ca')) out = tex.sample(bent.add(0.5));
      else {
        // Chromatic aberration: three reads of the picture.
        const ca = r2.mul(0.006).mul(float(0.4).add(this.lens.mul(0.6)));
        const R = tex.sample(bent.mul(float(1).add(ca)).add(0.5)).r;
        const G = tex.sample(bent.add(0.5)).g;
        const B = tex.sample(bent.mul(float(1).sub(ca)).add(0.5)).b;
        out = vec4(R, G, B, 1);
      }
      if (lensOn) out = vec4(mix(out.rgb.mul(float(1).sub(rim.mul(0.22))), vec3(0.055, 0.042, 0.03), mud.clamp(0, 1).mul(0.9)), 1);
      // Sharpening of the camera's processing, then a fine grain (zero mean: film() only adds light).
      if (!off.has('sharpen')) out = sharpen(out, 0.55) as unknown as Node<'vec4'>;
      if (!off.has('grain')) {
        const grainAmt = 0.07;
        const g = film(out, float(grainAmt)) as unknown as Node<'vec4'>;
        out = vec4(clamp(g.rgb.div(1 + grainAmt * 0.6), 0, 1), 1);
      }
    } else out = tex.sample(bent.add(0.5));
    pipeline.outputNode = out;
    this.pipeline = pipeline;
  }

  /** Per-frame camera measurements for the lens: turn rate (rolling shutter) and how much it looks into the sun. */
  private measureCamera() {
    const now = performance.now() / 1000;
    const dt = this.lastT ? Math.min(0.1, now - this.lastT) : 0;
    this.lastT = now;
    this.camera.getWorldQuaternion(_q);
    if (dt > 0) {
      // Angular velocity in camera space from the change of the orientation.
      const d = this.lastQ.clone().invert().multiply(_q);
      const s = d.w < 0 ? -1 : 1;
      const ang = 2 * Math.acos(Math.min(1, Math.abs(d.w)));
      const sn = Math.sqrt(Math.max(1e-9, 1 - d.w * d.w));
      const wx = ((d.x * s) / sn) * (ang / dt);
      const wy = ((d.y * s) / sn) * (ang / dt);
      // A cut (respawn, camera switch) is not a turn.
      const ok = ang < 0.5;
      this.rate.set(ok ? wx : 0, ok ? wy : 0, 0);
    }
    this.lastQ.copy(_q);
    // Read-out time of the sensor (about 20 ms for a whole frame), in screen fractions: a yaw of w rad/s shifts the
    // bottom row by w * T / fov relative to the top row.
    const T = this.lensKind === 'chase' ? 0.012 : 0.02;
    const vf = (this.camera.fov * Math.PI) / 180;
    const hf = 2 * Math.atan(Math.tan(vf / 2) * this.camera.aspect);
    const lim = 0.03;
    this.shutter.value.set(
      Math.max(-lim, Math.min(lim, (this.rate.y * T) / hf)),
      Math.max(-lim, Math.min(lim, (-this.rate.x * T) / vf)),
      0,
    );
    _fwd.set(0, 0, -1).applyQuaternion(_q);
    this.backlight.value = Math.max(0, Math.min(1, (_fwd.dot(this.sunDir) - 0.55) / 0.35));
    return dt;
  }

  /** Photo mode: depth of field on or off (builds the pipeline again when it changes). */
  setPhotoDof(on: boolean) {
    if (on === this.photoDof) return;
    this.photoDof = on;
    if (this.backend !== 'unknown') this.buildPipeline();
  }

  /** Render a frame and return it as a PNG (photo mode). */
  capturePNG(): Promise<Blob | null> {
    this.render();
    const c = this.renderer.domElement;
    return new Promise((resolve) => c.toBlob((b) => resolve(b), 'image/png'));
  }

  /** Timing (ms, smoothed): CPU time of the render call, and the GPU time of the frame when `?gputime=1` (WebGPU timestamps). */
  readonly timing = { cpuMs: 0, gpuMs: 0, gpuFrames: 0 };
  private gpuTimer: GPUTimer | null = null;
  private gpuOn = new URLSearchParams(location.search).get('gputime') === '1';

  render() {
    const dt = this.measureCamera();
    const t0 = performance.now();
    let timer: GPUTimer | null = null;
    if (this.gpuOn && this.backend === 'WebGPU') {
      timer ??= this.gpuTimer ??= new GPUTimer(this.renderer);
      timer.begin();
    }
    if (this.pipeline) {
      this.exposure?.update(this.renderer, dt);
      this.pipeline.render();
    } else this.renderer.render(this.scene, this.camera);
    const T = this.timing;
    T.cpuMs += (performance.now() - t0 - T.cpuMs) * 0.05;
    if (timer) {
      const r = timer.end() as unknown as Promise<{ delta: number } | null> | { delta: number } | null;
      Promise.resolve(r).then((v) => {
        if (v && v.delta > 0) {
          T.gpuMs += (v.delta - T.gpuMs) * (T.gpuFrames++ < 20 ? 0.5 : 0.03);
        }
      });
    }
  }
}
