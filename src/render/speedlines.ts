import { clamp } from '../util/math';

/** Cheap 2D speed lines drawn over the 3D view. */
export class SpeedLines {
  private ctx: CanvasRenderingContext2D;
  private canvas: HTMLCanvasElement;

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'speedlines';
    parent.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    const resize = () => {
      this.canvas.width = Math.floor(window.innerWidth / 2);
      this.canvas.height = Math.floor(window.innerHeight / 2);
    };
    window.addEventListener('resize', resize);
    resize();
  }

  draw(speed: number, boosting: boolean) {
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const k = clamp((speed - 17) / 16, 0, 1) + (boosting ? 0.5 : 0);
    if (k <= 0.01) return;
    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h * 0.46;
    const n = Math.floor(10 + 40 * k);
    ctx.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r0 = (0.42 + Math.random() * 0.35) * Math.max(w, h) * 0.5;
      const len = (0.08 + Math.random() * 0.18) * Math.max(w, h) * k;
      const x0 = cx + Math.cos(a) * r0;
      const y0 = cy + Math.sin(a) * r0 * 0.7;
      const x1 = cx + Math.cos(a) * (r0 + len);
      const y1 = cy + Math.sin(a) * (r0 + len) * 0.7;
      ctx.strokeStyle = boosting ? `rgba(255,190,90,${0.25 * k})` : `rgba(255,255,255,${0.18 * k})`;
      ctx.lineWidth = 1 + Math.random() * 1.5;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }
}
