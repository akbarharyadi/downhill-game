import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  FogExp2,
  HemisphereLight,
  PCFShadowMap,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGPURenderer,
} from 'three/webgpu';
import type { AssetLibrary } from '../assets/library';

export interface Quality {
  pixelRatio: number;
  shadows: boolean;
}

/** Owns the WebGPU (or WebGL2 fallback) renderer, scene, camera and lights. */
export class Renderer {
  readonly renderer: WebGPURenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(68, 1, 0.1, 4000);
  readonly sun = new DirectionalLight(0xfff1dc, 2.6);
  readonly sunDir = new Vector3(-0.45, 0.75, 0.35).normalize();
  backend = 'unknown';

  constructor(canvasParent: HTMLElement, public quality: Quality) {
    this.renderer = new WebGPURenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality.pixelRatio));
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = quality.shadows;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.domElement.id = 'game-canvas';
    canvasParent.appendChild(this.renderer.domElement);

    const fogColor = new Color(0x9fbcd8);
    this.scene.fog = new FogExp2(fogColor, 0.0016);
    this.scene.background = fogColor;

    const hemi = new HemisphereLight(0xcfe3ff, 0x4a5a3a, 0.7);
    this.scene.add(hemi);
    this.sun.castShadow = quality.shadows;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -40;
    sc.right = 40;
    sc.top = 40;
    sc.bottom = -40;
    sc.near = 1;
    sc.far = 260;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun, this.sun.target);

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  async init() {
    await this.renderer.init();
    const backend = this.renderer.backend as unknown as { isWebGPUBackend?: boolean };
    this.backend = backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  }

  /** Sky background and image-based lighting from the asset library (HDRI or procedural). */
  setEnvironment(assets: AssetLibrary) {
    const env = assets.environment(this.sunDir);
    this.scene.background = env;
    this.scene.environment = env;
    this.scene.environmentIntensity = 0.55;
    this.scene.backgroundIntensity = 1;
  }

  /** Keep the shadow camera centred on the focus point. */
  followSun(focus: Vector3) {
    this.sun.position.copy(focus).addScaledVector(this.sunDir, 120);
    this.sun.target.position.copy(focus);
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
    this.resize();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
