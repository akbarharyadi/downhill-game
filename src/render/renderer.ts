import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  Color,
  DirectionalLight,
  FogExp2,
  HemisphereLight,
  PCFShadowMap,
  PerspectiveCamera,
  RenderPipeline,
  Scene,
  Vector3,
  WebGPURenderer,
  type Node,
} from 'three/webgpu';
import { convertToTexture, dot, float, int, mix, mrt, output, pass, screenUV, step, uniform, vec2, vec3, vec4, velocity } from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import type { AssetLibrary } from '../assets/library';
import type { WorldQuality } from './world';
import type { AtmosphereQuality } from './atmosphere';
import { HELMET_LAYER } from './character';

export type QualityLevel = 'low' | 'medium' | 'high';

export interface Quality {
  level: QualityLevel;
  pixelRatio: number;
  shadows: boolean;
  shadowMapSize: number;
  /** Half size in metres of the camera-following shadow box. */
  shadowBox: number;
  post: { ao: boolean; bloom: boolean; motionBlur: boolean; grade: boolean };
  world: WorldQuality;
  atmosphere: AtmosphereQuality;
}

/** The three menu presets. */
export function qualityPreset(level: QualityLevel): Quality {
  if (level === 'low')
    return {
      level,
      pixelRatio: 1,
      shadows: false,
      shadowMapSize: 1024,
      shadowBox: 35,
      post: { ao: false, bloom: false, motionBlur: false, grade: false },
      world: { antiTile: false, grassDensity: 0, grassDistance: 0, treeLod: [35, 80, 170], treeShadowLods: 0, forestDensity: 0.5, propDistance: 90, undergrowth: 0.5 },
      atmosphere: { shafts: 0, leaves: 0, dust: 64 },
    };
  if (level === 'medium')
    return {
      level,
      pixelRatio: 1.25,
      shadows: true,
      shadowMapSize: 2048,
      shadowBox: 45,
      post: { ao: false, bloom: true, motionBlur: false, grade: true },
      world: { antiTile: true, grassDensity: 0.45, grassDistance: 55, treeLod: [50, 120, 230], treeShadowLods: 1, forestDensity: 0.8, propDistance: 140, undergrowth: 0.8 },
      atmosphere: { shafts: 0.7, leaves: 260, dust: 192 },
    };
  return {
    level,
    pixelRatio: 1.75,
    shadows: true,
    shadowMapSize: 4096,
    shadowBox: 60,
    post: { ao: true, bloom: true, motionBlur: true, grade: true },
    world: { antiTile: true, grassDensity: 0.8, grassDistance: 75, treeLod: [70, 160, 320], treeShadowLods: 2, forestDensity: 1, propDistance: 200, undergrowth: 1 },
    atmosphere: { shafts: 1, leaves: 520, dust: 320 },
  };
}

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
  private pipeline: RenderPipeline | null = null;
  /** 0..1 motion blur strength, set from the rider's speed each frame. */
  readonly blurAmount = uniform(0);
  /** 0..1 helmet-camera lens: barrel distortion and a stronger vignette (Medium and High). */
  readonly lens = uniform(0);
  private snap = new Vector3();

  constructor(canvasParent: HTMLElement, public quality: Quality) {
    // ?renderer=webgl forces the WebGL2 backend (for checks of the fallback path).
    const forceWebGL = new URLSearchParams(location.search).get('renderer') === 'webgl';
    this.renderer = new WebGPURenderer({ antialias: true, powerPreference: 'high-performance', forceWebGL });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality.pixelRatio));
    // ACES Filmic by default (the contrast and colour of camera footage); ?tonemap=agx switches to AgX for comparison.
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
      // on a clear day. The sky is a little brighter than the exposure of the forest (slightly blown out).
      this.scene.environmentIntensity = 0.5;
      this.scene.backgroundIntensity = 1.45;
      this.sun.intensity = 6.2;
      this.hemi.intensity = 0.05;
      // Light haze between the trees: the colour of the sky at the horizon, a little greyer.
      const fog = sky.horizon.clone().lerp(new Color(0.62, 0.66, 0.66), 0.4);
      const l = Math.max(fog.r, fog.g, fog.b);
      if (l > 0.75) fog.multiplyScalar(0.75 / l);
      (this.scene.fog as FogExp2).color.copy(fog);
      (this.scene.fog as FogExp2).density = 0.0032;
      this.haze.copy(fog);
    } else {
      this.scene.environmentIntensity = 0.55;
      this.sun.intensity = 2.6;
      this.hemi.intensity = 0.7;
    }
  }

  /** Helmet camera lens on or off. */
  setHelmetLens(on: boolean) {
    this.lens.value = on ? 1 : 0;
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

  setQuality(q: Quality) {
    this.quality = q;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, q.pixelRatio));
    this.renderer.shadowMap.enabled = q.shadows;
    this.sun.castShadow = q.shadows;
    this.applyShadowBox();
    this.resize();
    if (this.backend !== 'unknown') this.buildPipeline();
  }

  /** Post-processing chain for the current quality: GTAO, motion blur, bloom and a colour grade. Tone mapping (AgX) runs last. */
  private buildPipeline() {
    this.pipeline?.dispose();
    this.pipeline = null;
    const p = this.quality.post;
    if (!p.ao && !p.bloom && !p.motionBlur && !p.grade) return;
    const pipeline = new RenderPipeline(this.renderer);
    const scenePass = pass(this.scene, this.camera);
    if (p.motionBlur) scenePass.setMRT(mrt({ output, velocity }));
    const color = scenePass.getTextureNode('output');
    let rgb = color.rgb;
    if (p.motionBlur) {
      // Motion blur samples a texture, so it runs on the scene pass output directly.
      // No blur on the sky (depth at the far plane): its velocity is not meaningful.
      const notSky = float(1).sub(step(0.99995, scenePass.getTextureNode('depth').r));
      // The blur length is limited (2 % of the screen): fast parts such as the wheel spokes would otherwise show
      // as separate copies.
      const v0 = scenePass.getTextureNode('velocity').xy.mul(this.blurAmount).mul(notSky);
      const vel = v0.mul(float(0.02).div(v0.length().max(0.02)));
      rgb = motionBlur(color, vel, int(16)).rgb;
    }
    if (p.ao) {
      const aoPass = ao(scenePass.getTextureNode('depth'), null as unknown as Node, this.camera);
      aoPass.resolutionScale = 0.5;
      aoPass.radius.value = 1.4;
      aoPass.distanceExponent.value = 1.5;
      aoPass.samples.value = 12;
      const aoValue = aoPass.getTextureNode().sample(screenUV).r;
      rgb = rgb.mul(mix(float(1), aoValue, 0.85));
    }
    if (p.bloom) {
      const b = bloom(vec4(rgb, 1), 0.12, 0.35, 0.85);
      rgb = rgb.add(b.rgb);
    }
    if (p.grade) {
      // Film-like grade in linear light: more contrast around mid grey (applied to the luminance, so hues stay),
      // a little more saturation, slightly warm highlights and cool shadows, and a soft vignette.
      const lum = rgb.dot(vec3(0.2126, 0.7152, 0.0722)).max(1e-4);
      const lum2 = lum.div(0.18).pow(1.08).mul(0.18);
      rgb = rgb.mul(lum2.div(lum));
      const warm = mix(vec3(0.97, 0.995, 1.03), vec3(1.03, 1.0, 0.96), lum2.div(lum2.add(0.5)));
      rgb = rgb.mul(warm);
      rgb = mix(vec3(lum2, lum2, lum2), rgb, 1.1);
      const vig = screenUV.distance(vec2(0.5, 0.5)).remapClamp(0.45, 0.95, 1, 0.82);
      rgb = rgb.mul(vig);
      // Helmet camera: a darker vignette.
      const vigLens = screenUV.distance(vec2(0.5, 0.5)).remapClamp(0.35, 0.9, 1, 0.62);
      rgb = rgb.mul(mix(float(1), vigLens, this.lens));
    }
    if (p.grade) {
      // Barrel distortion of a wide action-camera lens: render the picture to a texture and sample it with bent coordinates.
      const tex = convertToTexture(vec4(rgb, 1));
      const c = screenUV.sub(0.5);
      const k = this.lens.mul(0.16);
      const bent = c.mul(float(1).add(dot(c, c).mul(k))).mul(float(1).sub(k.mul(0.46))).add(0.5);
      pipeline.outputNode = tex.sample(bent);
      this.pipeline = pipeline;
      return;
    }
    pipeline.outputNode = vec4(rgb, 1);
    this.pipeline = pipeline;
  }

  render() {
    if (this.pipeline) this.pipeline.render();
    else this.renderer.render(this.scene, this.camera);
  }
}
