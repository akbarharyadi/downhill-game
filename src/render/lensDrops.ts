import { CanvasTexture, LinearFilter } from 'three/webgpu';
import { Rng } from '../util/rng';

/**
 * Rain drops and mud spots on the lens of the helmet or chest camera. A small simulation on the CPU: drops land at a
 * rate that follows the rain and the speed, grow, run down the glass when they are big, and dry off; mud spots come
 * from the spray of the wheels and stay longer.
 *
 * Two ways to show them:
 * - With the post-processing chain (Medium and up): `texture` holds the drop height in red and the mud in green
 *   (256 x 144). The camera read bends the picture by the slope of the drops (refraction) and darkens it under mud.
 * - Without it (Low and Mobile): a canvas over the game draws the drops and the mud as simple shapes.
 */
const W = 256;
const H = 144;
const MAX = 90;

interface Drop {
  x: number;
  y: number;
  r: number;
  /** Seconds left. */
  life: number;
  full: number;
  /** Down speed (px/s) once the drop runs. */
  vy: number;
  mud: boolean;
}

export class LensDrops {
  readonly canvas: HTMLCanvasElement;
  readonly texture: CanvasTexture;
  private ctx: CanvasRenderingContext2D;
  private drops: Drop[] = [];
  private rng = new Rng(0x1e5d);
  private acc = 0;
  private overlay: HTMLCanvasElement | null = null;
  private octx: CanvasRenderingContext2D | null = null;
  private drawn = false;
  private overlayOn = false;
  /** 0..1: how strong the drops show (the camera is on the rider and it rains); the renderer reads it. */
  strength = 0;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: false })!;
    this.ctx.fillStyle = '#000';
    this.ctx.fillRect(0, 0, W, H);
    this.texture = new CanvasTexture(this.canvas);
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;
    this.texture.generateMipmaps = false;
  }

  /** Number of drops and mud spots on the lens (debug and checks). */
  get count() {
    return this.drops.length;
  }

  get mudCount() {
    let n = 0;
    for (const d of this.drops) if (d.mud) n++;
    return n;
  }

  /** Mud from the spray of the wheels: `n` spots (a landing or hard braking in the mud). */
  addMud(n: number) {
    for (let k = 0; k < n && this.drops.length < MAX; k++) {
      const life = this.rng.range(8, 16);
      // Mud hits the lower half of the lens more (it comes up from the front wheel).
      this.drops.push({ x: this.rng.range(10, W - 10), y: H * (0.35 + 0.65 * Math.sqrt(this.rng.next())), r: this.rng.range(2.5, 7), life, full: life, vy: 0, mud: true });
    }
  }

  /** Clear the lens (a new run). */
  clear() {
    this.drops.length = 0;
    this.acc = 0;
  }

  /**
   * Per frame. `rain` 0..1, `speed` m/s, `onRider`: the helmet or chest camera is in use (the chase camera has no
   * drops). `postFx`: the post-processing chain shows the texture; else the overlay canvas draws them.
   */
  update(dt: number, rain: number, speed: number, onRider: boolean, postFx: boolean) {
    // Nothing to do (a dry or damp track, the chase camera, no drops left): no simulation, no canvas, no texture upload.
    if (this.drops.length === 0 && !(rain > 0 && onRider)) {
      if (this.strength > 0.002) this.strength = Math.max(0, this.strength - dt * 4);
      else this.strength = 0;
      if (this.drawn) this.drawTexture();
      if (this.overlayOn) this.drawOverlay(false);
      return;
    }
    const want = onRider && (rain > 0 || this.drops.length > 0) ? 1 : 0;
    this.strength += (want - this.strength) * Math.min(1, dt * 4);
    if (rain > 0 && onRider) {
      // More drops at speed (the camera runs into them), fewer when the rider stands still.
      this.acc += dt * rain * (3 + Math.min(20, speed) * 0.45);
      while (this.acc >= 1 && this.drops.length < MAX) {
        this.acc -= 1;
        const life = this.rng.range(2.5, 6);
        this.drops.push({ x: this.rng.range(0, W), y: this.rng.range(0, H), r: this.rng.range(1.4, 4.2), life, full: life, vy: 0, mud: false });
      }
      if (this.drops.length >= MAX) this.acc = 0;
    }
    // Airflow at speed pushes the drops out toward the edges; big drops run down.
    const push = Math.max(0, speed - 6) * 0.35;
    for (const d of this.drops) {
      d.life -= dt * (onRider ? 1 : 3);
      if (!d.mud) {
        d.r = Math.min(6.5, d.r + dt * 0.25);
        if (d.r > 4.6) d.vy = Math.min(40, d.vy + dt * 30);
        d.y += d.vy * dt;
        const dx = d.x - W / 2;
        const dy = d.y - H / 2;
        const l = Math.hypot(dx, dy) || 1;
        d.x += (dx / l) * push * dt;
        d.y += (dy / l) * push * dt * 0.5;
      }
    }
    this.drops = this.drops.filter((d) => d.life > 0 && d.y < H + 10 && d.x > -10 && d.x < W + 10);
    if (postFx) this.drawTexture();
    this.drawOverlay(!postFx && this.strength > 0.02);
  }

  /** The texture for the camera read: drop height (a dome) in red, mud in green. */
  private drawTexture() {
    const c = this.ctx;
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = '#000';
    c.fillRect(0, 0, W, H);
    if (!this.drops.length) {
      if (this.drawn) this.texture.needsUpdate = true;
      this.drawn = false;
      return;
    }
    c.globalCompositeOperation = 'lighter';
    for (const d of this.drops) {
      const fade = Math.min(1, d.life / Math.min(1.2, d.full * 0.3));
      const g = c.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r);
      if (d.mud) {
        g.addColorStop(0, `rgba(0,${Math.round(255 * fade)},0,1)`);
        g.addColorStop(0.7, `rgba(0,${Math.round(200 * fade)},0,1)`);
        g.addColorStop(1, 'rgba(0,0,0,1)');
      } else {
        // A dome: the height falls off like a lens; the tail of a running drop is a thin streak.
        g.addColorStop(0, `rgba(${Math.round(255 * fade)},0,0,1)`);
        g.addColorStop(0.6, `rgba(${Math.round(170 * fade)},0,0,1)`);
        g.addColorStop(1, 'rgba(0,0,0,1)');
      }
      c.fillStyle = g;
      c.beginPath();
      c.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      c.fill();
      if (!d.mud && d.vy > 2) {
        c.fillStyle = `rgba(${Math.round(60 * fade)},0,0,1)`;
        c.fillRect(d.x - d.r * 0.3, d.y - d.vy * 0.25, d.r * 0.6, d.vy * 0.25);
      }
    }
    c.globalCompositeOperation = 'source-over';
    this.texture.needsUpdate = true;
    this.drawn = true;
  }

  /** The overlay without post-processing: drops as bright rims with a dark core, mud as brown blots. */
  private drawOverlay(on: boolean) {
    this.overlayOn = on;
    if (!on) {
      if (this.overlay) this.overlay.style.display = 'none';
      return;
    }
    if (!this.overlay) {
      const o = document.createElement('canvas');
      o.id = 'lens-overlay';
      o.width = 480;
      o.height = 270;
      Object.assign(o.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '2' });
      (document.getElementById('app') ?? document.body).appendChild(o);
      this.overlay = o;
      this.octx = o.getContext('2d');
    }
    const o = this.overlay;
    const c = this.octx!;
    o.style.display = 'block';
    c.clearRect(0, 0, o.width, o.height);
    const sx = o.width / W;
    const sy = o.height / H;
    c.globalAlpha = Math.min(1, this.strength);
    for (const d of this.drops) {
      const fade = Math.min(1, d.life / Math.min(1.2, d.full * 0.3));
      const x = d.x * sx;
      const y = d.y * sy;
      const r = d.r * sx;
      if (d.mud) {
        c.fillStyle = `rgba(52,38,24,${0.85 * fade})`;
        c.beginPath();
        c.ellipse(x, y, r, r * 0.8, d.x, 0, Math.PI * 2);
        c.fill();
        continue;
      }
      const g = c.createRadialGradient(x - r * 0.3, y - r * 0.35, r * 0.1, x, y, r);
      g.addColorStop(0, `rgba(255,255,255,${0.32 * fade})`);
      g.addColorStop(0.5, `rgba(120,130,140,${0.12 * fade})`);
      g.addColorStop(0.85, `rgba(20,24,28,${0.22 * fade})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();
    }
    c.globalAlpha = 1;
  }

  dispose() {
    this.texture.dispose();
    this.overlay?.remove();
    this.overlay = null;
  }
}
