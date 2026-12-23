import { formatTime } from '../util/math';

/** What the result card shows. */
export interface CardData {
  name: string;
  time: number;
  /** Split times (s); a negative value is a split that was not crossed. */
  splits: number[];
  /** Speed trap speed (km/h), 0 when there is none. */
  trapKmh: number;
  /** "DAILY 2026-12-23" or "SEED PINE42". */
  label: string;
  /** "RANKED", "PRACTICE" or "" (no line). */
  status: string;
  assisted: boolean;
  /** The course from above: points in metres (x to the right, z down the page), start first. */
  map: { x: number; z: number }[];
  /** Index in `map` of each split point. */
  mapSplits: number[];
  /** A challenge target to compare with, when there is one. */
  versus?: { name: string; time: number };
}

export const CARD_W = 1200;
export const CARD_H = 630;

/** Draw the result card on a canvas (1200 x 630: the size of a link preview image). */
export function renderResultCard(d: CardData, canvas: HTMLCanvasElement = document.createElement('canvas')): HTMLCanvasElement {
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const c = canvas.getContext('2d')!;
  const sans = '"Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif';
  const bg = c.createLinearGradient(0, 0, CARD_W, CARD_H);
  bg.addColorStop(0, '#0f141b');
  bg.addColorStop(1, '#1d2a22');
  c.fillStyle = bg;
  c.fillRect(0, 0, CARD_W, CARD_H);
  c.fillStyle = '#ff5a1f';
  c.fillRect(0, 0, 12, CARD_H);

  c.textBaseline = 'alphabetic';
  c.fillStyle = '#ff8a2a';
  c.font = `italic 900 40px ${sans}`;
  c.fillText('DOWNHILL', 48, 72);
  c.fillStyle = '#ffd23f';
  c.font = `800 26px ${sans}`;
  c.fillText(d.label, 48, 112);
  if (d.status) {
    c.fillStyle = d.status === 'RANKED' ? '#3be58b' : '#9fb0c2';
    c.font = `800 20px ${sans}`;
    c.fillText(d.status, 48, 142);
  }

  c.fillStyle = '#ffffff';
  c.font = `900 120px ${sans}`;
  c.fillText(formatTime(d.time), 44, 280);
  c.fillStyle = '#c9d4df';
  c.font = `700 34px ${sans}`;
  c.fillText(d.name, 48, 330);
  if (d.assisted) {
    c.fillStyle = '#7fd0ff';
    c.font = `800 20px ${sans}`;
    c.fillText('ASSISTED RUN', 48, 360);
  }

  // Splits and speed trap.
  c.font = `700 26px ${sans}`;
  let y = 410;
  const shown = d.splits.map((t, i) => ({ t, i })).filter((s) => s.t >= 0);
  const colW = 190;
  shown.forEach((s, k) => {
    const col = k % 3;
    const row = Math.floor(k / 3);
    const x = 48 + col * colW;
    const yy = y + row * 62;
    c.fillStyle = '#8fa0b3';
    c.font = `800 15px ${sans}`;
    c.fillText(`SPLIT ${s.i + 1}`, x, yy - 24);
    c.fillStyle = '#ffffff';
    c.font = `800 28px ${sans}`;
    c.fillText(formatTime(s.t), x, yy);
  });
  y += Math.ceil(shown.length / 3) * 62 + 6;
  if (d.trapKmh > 0) {
    c.fillStyle = '#8fa0b3';
    c.font = `800 15px ${sans}`;
    c.fillText('SPEED TRAP', 48, y - 24);
    c.fillStyle = '#ffd23f';
    c.font = `900 34px ${sans}`;
    c.fillText(`${Math.round(d.trapKmh)} km/h`, 48, y + 10);
  }
  if (d.versus) {
    const diff = d.time - d.versus.time;
    c.fillStyle = diff < 0 ? '#3be58b' : '#ff8a8a';
    c.font = `800 22px ${sans}`;
    c.fillText(`${diff < 0 ? 'Beat' : 'Behind'} ${d.versus.name} by ${Math.abs(diff).toFixed(2)} s`, 48, CARD_H - 30);
  }

  // Track map.
  if (d.map.length > 1) {
    const box = { x: 640, y: 60, w: 500, h: 510 };
    c.fillStyle = 'rgba(255,255,255,0.05)';
    roundRect(c, box.x, box.y, box.w, box.h, 18);
    c.fill();
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of d.map) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
    }
    const pad = 40;
    const k = Math.min((box.w - pad * 2) / Math.max(maxX - minX, 1), (box.h - pad * 2) / Math.max(maxZ - minZ, 1));
    const ox = box.x + (box.w - (maxX - minX) * k) / 2;
    const oy = box.y + (box.h - (maxZ - minZ) * k) / 2;
    const at = (p: { x: number; z: number }) => ({ x: ox + (p.x - minX) * k, y: oy + (p.z - minZ) * k });
    c.lineWidth = 7;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = '#ff8a2a';
    c.beginPath();
    d.map.forEach((p, i) => {
      const q = at(p);
      if (i === 0) c.moveTo(q.x, q.y);
      else c.lineTo(q.x, q.y);
    });
    c.stroke();
    for (const i of d.mapSplits) {
      const p = d.map[Math.max(0, Math.min(d.map.length - 1, i))];
      const q = at(p);
      c.fillStyle = '#ffffff';
      c.beginPath();
      c.arc(q.x, q.y, 7, 0, Math.PI * 2);
      c.fill();
    }
    const s = at(d.map[0]);
    const f = at(d.map[d.map.length - 1]);
    c.fillStyle = '#3be58b';
    c.beginPath();
    c.arc(s.x, s.y, 11, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#ffd23f';
    c.beginPath();
    c.arc(f.x, f.y, 11, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#c9d4df';
    c.font = `800 16px ${sans}`;
    c.fillText('START', s.x + 16, s.y + 6);
    c.fillText('FINISH', f.x + 16, f.y + 6);
  }
  return canvas;
}

/** What a weekend or series card shows: a title, a line under it, and a table (the player's row is marked). */
export interface StandingsCardData {
  /** "RACE WEEKEND" or "SERIES". */
  kind: string;
  /** "Val Ferrand" or "Series ALPS · 4 rounds". */
  title: string;
  /** A line under the title: the weather of the final, or the venues. */
  sub: string;
  /** The player's place and points ("2nd · 180 pts"). */
  headline: string;
  rows: { place: number; name: string; value: string; points: number; me: boolean }[];
}

/** Draw a weekend or series result card (1200 x 630): the player's place, and the top of the table. */
export function renderStandingsCard(d: StandingsCardData, canvas: HTMLCanvasElement = document.createElement('canvas')): HTMLCanvasElement {
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const c = canvas.getContext('2d')!;
  const sans = '"Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif';
  const bg = c.createLinearGradient(0, 0, CARD_W, CARD_H);
  bg.addColorStop(0, '#0f141b');
  bg.addColorStop(1, '#22201a');
  c.fillStyle = bg;
  c.fillRect(0, 0, CARD_W, CARD_H);
  c.fillStyle = '#ffd23f';
  c.fillRect(0, 0, 12, CARD_H);
  c.fillStyle = '#ff8a2a';
  c.font = `italic 900 40px ${sans}`;
  c.fillText('DOWNHILL', 48, 72);
  c.fillStyle = '#ffd23f';
  c.font = `800 24px ${sans}`;
  c.fillText(d.kind, 48, 110);
  c.fillStyle = '#ffffff';
  c.font = `900 56px ${sans}`;
  c.fillText(d.title.slice(0, 22), 48, 178);
  c.fillStyle = '#9fb0c2';
  c.font = `700 22px ${sans}`;
  c.fillText(d.sub.slice(0, 48), 48, 214);
  c.fillStyle = '#3be58b';
  c.font = `900 64px ${sans}`;
  c.fillText(d.headline, 48, 320);
  // The table: the top 10, and the player's row when it is lower.
  const top = d.rows.slice(0, 10);
  const mine = d.rows.find((r) => r.me);
  if (mine && !top.includes(mine)) top.push(mine);
  const x0 = 640;
  let y = 76;
  c.fillStyle = 'rgba(255,255,255,0.05)';
  roundRect(c, x0 - 20, 40, 560, 550, 18);
  c.fill();
  for (const r of top) {
    if (r.me) {
      c.fillStyle = 'rgba(255,138,42,0.22)';
      c.fillRect(x0 - 12, y - 30, 544, 42);
    }
    c.fillStyle = r.me ? '#ffd23f' : '#c9d4df';
    c.font = `800 24px ${sans}`;
    c.fillText(String(r.place), x0, y);
    c.fillText(r.name.slice(0, 18), x0 + 52, y);
    c.font = `700 22px ${sans}`;
    c.fillStyle = '#9fb0c2';
    c.fillText(r.value, x0 + 300, y);
    c.fillStyle = r.me ? '#ffd23f' : '#ffffff';
    c.font = `900 24px ${sans}`;
    const pts = `${r.points}`;
    c.fillText(pts, x0 + 520 - c.measureText(pts).width, y);
    y += 48;
  }
  return canvas;
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

export function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The card could not be made.'))), 'image/png'));
}

/** Save a file with a download link. */
export function downloadBlob(blob: Blob, filename: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/**
 * Share the card with the Web Share API (as a file) when the browser can; else download it.
 * Returns "shared", "downloaded" or "cancelled".
 */
export async function shareCard(blob: Blob, filename: string, text: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([blob], filename, { type: blob.type });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (typeof nav.share === 'function' && typeof nav.canShare === 'function' && nav.canShare({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: 'Downhill', text });
      return 'shared';
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') return 'cancelled';
      // Another error (not allowed, no app): fall back to the download.
    }
  }
  downloadBlob(blob, filename);
  return 'downloaded';
}
