import {
  BoxGeometry,
  CanvasTexture,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  type Material,
} from 'three/webgpu';
import type { Track } from '../track/track';
import { formatTime } from '../util/math';

/**
 * Race props: the start hut over the start line and the hot-seat board in the finish arena.
 * They are only visual (the physics does not see them).
 */
export class RaceProps {
  readonly group = new Group();
  private board: { canvas: HTMLCanvasElement; tex: CanvasTexture } | null = null;
  private materials: Material[] = [];
  private lastText = '';

  /** `parts`: build the code-made hut and board only where the venue files do not replace them. */
  constructor(
    private track: Track,
    parts = { hut: true, board: true },
  ) {
    if (parts.hut) this.buildHut();
    if (parts.board) this.buildBoard();
  }

  private mat(color: number, roughness = 0.85): MeshStandardNodeMaterial {
    const m = new MeshStandardNodeMaterial({ color, roughness, metalness: 0 });
    this.materials.push(m);
    return m;
  }

  /** Place a box in track coordinates: s along, d across, h above the trail centre, sizes in metres. */
  private box(g: Group, mat: Material, s: number, d: number, h: number, w: number, hh: number, len: number) {
    const tr = this.track;
    const p = tr.pointXZ(s, d);
    const y = tr.centreY(s);
    const m = new Mesh(new BoxGeometry(w, hh, len), mat);
    m.position.set(p.x, y + h + hh / 2, p.z);
    m.rotation.y = -tr.yawAt(s);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    return m;
  }

  /** A timber start hut: posts, side walls, a sloped roof, a banner and the start beam. */
  private buildHut() {
    const tr = this.track;
    const s0 = tr.startS;
    const wood = this.mat(0x6b4a2e);
    const dark = this.mat(0x3a2a1c);
    const roof = this.mat(0x2b3138, 0.6);
    const orange = this.mat(0xff5a1f, 0.5);
    const g = new Group();
    const half = 1.7;
    // The hut stands over the start, from 3 m behind the line to the line.
    for (const d of [-half, half]) {
      for (const s of [s0 - 3.2, s0 + 0.2]) this.box(g, wood, s, d, 0, 0.18, 2.6, 0.18);
      // Side wall (lower half) and a rail.
      this.box(g, dark, s0 - 1.5, d, 0, 0.08, 1.3, 3.4);
      this.box(g, wood, s0 - 1.5, d, 1.3, 0.12, 0.1, 3.4);
    }
    // Back wall.
    this.box(g, dark, s0 - 3.3, 0, 0, 3.4, 2.6, 0.1);
    // Roof: two slabs.
    this.box(g, roof, s0 - 1.5, -0.9, 2.62, 2.0, 0.1, 4.2).rotation.z += 0.18;
    this.box(g, roof, s0 - 1.5, 0.9, 2.62, 2.0, 0.1, 4.2).rotation.z -= 0.18;
    // Banner over the front and the start beam across the line (it drops at the start in a real hut).
    this.box(g, orange, s0 + 0.2, 0, 2.2, 3.6, 0.42, 0.08);
    this.box(g, wood, s0 + 0.25, 0, 0.75, 3.3, 0.08, 0.08);
    this.group.add(g);
  }

  /** The hot-seat board beside the finish arena: a lit sign with the best finisher on this track. */
  private buildBoard() {
    const tr = this.track;
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    this.board = { canvas, tex };
    const face = new MeshBasicNodeMaterial({ map: tex });
    this.materials.push(face);
    const s = tr.finishS + 18;
    const hw = tr.halfWidthAt(s);
    const d = hw + 1.2;
    const p = tr.pointXZ(s, d);
    const y = tr.centreY(s);
    const g = new Group();
    const frame = this.mat(0x1d232b, 0.5);
    const post = this.mat(0x6b4a2e);
    for (const off of [-1.6, 1.6]) {
      const m = new Mesh(new BoxGeometry(0.15, 3.4, 0.15), post);
      m.position.set(off, 1.7, -0.08);
      g.add(m);
    }
    const back = new Mesh(new BoxGeometry(3.6, 1.9, 0.1), frame);
    back.position.set(0, 2.6, -0.08);
    g.add(back);
    const sign = new Mesh(new PlaneGeometry(3.4, 1.7), face);
    sign.position.set(0, 2.6, -0.02);
    g.add(sign);
    g.position.set(p.x, y - 0.1, p.z);
    // Face the riders coming down the course, angled toward the trail.
    g.rotation.y = -tr.yawAt(s) - 0.5;
    this.group.add(g);
    this.setHotSeat(null);
  }

  /** Show the hot-seat holder on the finish board. */
  setHotSeat(hot: { name: string; time: number } | null) {
    if (!this.board) return;
    const text = hot ? `${hot.name}|${hot.time}` : '';
    if (text === this.lastText) return;
    this.lastText = text;
    const { canvas, tex } = this.board;
    const c = canvas.getContext('2d');
    if (!c) return;
    c.fillStyle = '#10151c';
    c.fillRect(0, 0, 512, 256);
    c.fillStyle = '#ff5a1f';
    c.fillRect(0, 0, 512, 58);
    c.fillStyle = '#fff';
    c.font = 'italic 900 40px system-ui, sans-serif';
    c.textAlign = 'center';
    c.fillText('HOT SEAT', 256, 44);
    c.fillStyle = '#ffd23f';
    c.font = 'italic 800 46px system-ui, sans-serif';
    c.fillText(hot ? hot.name : 'Empty', 256, 130);
    c.fillStyle = '#fff';
    c.font = '700 54px ui-monospace, monospace';
    c.fillText(hot ? formatTime(hot.time) : '--:--.--', 256, 205);
    tex.needsUpdate = true;
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    for (const m of this.materials) m.dispose();
    this.board?.tex.dispose();
    this.group.removeFromParent();
  }
}
