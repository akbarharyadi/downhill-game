import { emptyPose, type RiderPose } from '../physics/bike';
import { lerp, wrapAngle } from '../util/math';

interface Snap {
  t: number;
  p: RiderPose;
}

/** Buffers remote snapshots and renders them ~110 ms in the past, interpolated. */
export class SnapshotBuffer {
  private snaps: Snap[] = [];
  lastReceive = 0;
  static DELAY = 110;

  push(now: number, p: RiderPose) {
    this.snaps.push({ t: now, p: { ...p } });
    this.lastReceive = now;
    if (this.snaps.length > 30) this.snaps.shift();
  }

  get count() {
    return this.snaps.length;
  }

  /**
   * Velocity (m/s, world x/z) at the render time, from snapshots at least 80 ms apart (arrival times jitter).
   * Zero with fewer than two snapshots.
   */
  velocity(now: number, out: { x: number; z: number }) {
    out.x = out.z = 0;
    const s = this.snaps;
    if (s.length < 2) return out;
    const rt = now - SnapshotBuffer.DELAY;
    let i = s.length - 1;
    while (i > 1 && s[i - 1].t > rt) i--;
    let j = i - 1;
    while (j > 0 && s[i].t - s[j].t < 80) j--;
    const dt = (s[i].t - s[j].t) / 1000;
    if (dt <= 0.001) return out;
    out.x = (s[i].p.x - s[j].p.x) / dt;
    out.z = (s[i].p.z - s[j].p.z) / dt;
    return out;
  }

  sample(now: number, out: RiderPose = emptyPose()): RiderPose | null {
    const s = this.snaps;
    if (!s.length) return null;
    const rt = now - SnapshotBuffer.DELAY;
    if (rt <= s[0].t || s.length === 1) return Object.assign(out, s[0].p);
    for (let i = s.length - 1; i > 0; i--) {
      const a = s[i - 1];
      const b = s[i];
      if (rt >= a.t) {
        const span = b.t - a.t || 1;
        // Extrapolate at most 200 ms past the newest snapshot.
        const k = Math.min((rt - a.t) / span, i === s.length - 1 ? 1 + 200 / span : 1);
        Object.assign(out, b.p);
        out.x = lerp(a.p.x, b.p.x, k);
        out.y = lerp(a.p.y, b.p.y, k);
        out.z = lerp(a.p.z, b.p.z, k);
        out.yaw = a.p.yaw + wrapAngle(b.p.yaw - a.p.yaw) * k;
        out.pitch = lerp(a.p.pitch, b.p.pitch, k);
        out.roll = lerp(a.p.roll, b.p.roll, k);
        out.flip = lerp(a.p.flip, b.p.flip, Math.min(k, 1));
        out.spin = lerp(a.p.spin, b.p.spin, Math.min(k, 1));
        out.grab = lerp(a.p.grab, b.p.grab, Math.min(k, 1));
        out.s = lerp(a.p.s, b.p.s, k);
        return out;
      }
    }
    return Object.assign(out, s[s.length - 1].p);
  }
}
