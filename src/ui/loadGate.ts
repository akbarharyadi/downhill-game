import { formatMB, networkInfo } from '../util/device';

/** Which asset files the game downloads: all of them, or the smaller Lite set. */
export type AssetSet = 'full' | 'lite';

interface SizeInfo {
  bytes: number;
  files: number;
}

export interface Sizes {
  full: SizeInfo;
  lite?: SizeInfo;
}

const KEY = 'downhill.assets';
const BASE = `${import.meta.env.BASE_URL}assets/`;

export const MANIFEST_OF: Record<AssetSet, string> = { full: 'manifest.json', lite: 'manifest-lite.json' };

export function savedAssetSet(): AssetSet | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'lite' || v === 'full' ? v : null;
  } catch {
    return null;
  }
}

export function saveAssetSet(s: AssetSet) {
  try {
    localStorage.setItem(KEY, s);
  } catch {
    /* private mode */
  }
}

/** sizes.json (written by tools/assets/lite.mjs): the download size of each set. Null when it cannot be read. */
export async function fetchSizes(timeoutMs = 3000): Promise<Sizes | null> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    const res = await fetch(`${BASE}sizes.json`, { signal: ctl.signal, cache: 'no-cache' });
    clearTimeout(t);
    if (!res.ok) return null;
    const j = (await res.json()) as Partial<Sizes>;
    if (!j.full || typeof j.full.bytes !== 'number') return null;
    return { full: j.full, lite: j.lite && typeof j.lite.bytes === 'number' ? j.lite : undefined };
  } catch {
    return null;
  }
}

const $ = (id: string) => document.getElementById(id)!;

/**
 * Choose the asset set before anything downloads. On a phone the loading screen shows the download size first and
 * lets the player pick the Lite set. A saved choice starts at once (the size is shown). `?assets=lite|full` forces a set.
 * Desktop browsers just use the saved set, or the full one.
 */
export async function chooseAssetSet(mobile: boolean): Promise<AssetSet> {
  const forced = new URLSearchParams(location.search).get('assets');
  if (forced === 'lite' || forced === 'full') return forced;
  const saved = savedAssetSet();
  const showGate = mobile || new URLSearchParams(location.search).get('gate') === '1';
  if (!showGate) return saved ?? 'full';

  const sizes = await fetchSizes();
  const fullText = sizes ? formatMB(sizes.full.bytes) : 'about 100 MB';
  const liteText = sizes?.lite ? formatMB(sizes.lite.bytes) : null;
  const sizeLine = $('load-size');
  if (saved && (saved === 'full' || liteText)) {
    sizeLine.textContent = `${saved === 'lite' ? 'Lite' : 'Full'} set: ${saved === 'lite' ? liteText : fullText}. The browser keeps the files after the first visit.`;
    sizeLine.classList.remove('hidden');
    return saved;
  }
  const net = networkInfo();
  const gate = $('load-gate');
  const full = $('btn-load-full');
  const lite = $('btn-load-lite');
  $('load-gate-text').textContent = liteText
    ? `The game downloads ${fullText} the first time. The Lite set is ${liteText}, with simpler ground textures and a simpler rider.`
    : `The game downloads ${fullText} the first time. There is no smaller set.`;
  const note = $('load-gate-note');
  if (net.cellular || net.saveData || net.slow) {
    note.textContent = net.saveData ? 'Data saver is on. Lite is the better choice.' : 'You seem to be on mobile data. Wi-Fi is better for the full set.';
    note.classList.add('warn');
  } else {
    note.textContent = liteText ? 'Both sets are kept in the browser, so later visits start at once.' : 'Use Wi-Fi if you can. The browser keeps the files after the first visit.';
  }
  full.textContent = `Download full (${fullText})`;
  lite.textContent = liteText ? `Download Lite (${liteText})` : 'Lite';
  lite.classList.toggle('hidden', !liteText);
  full.classList.toggle('primary', !(liteText && (net.cellular || net.saveData || net.slow)));
  lite.classList.toggle('primary', !!liteText && (net.cellular || net.saveData || net.slow));
  gate.classList.remove('hidden');
  $('loading-text').textContent = 'Ready to download';
  return new Promise<AssetSet>((resolve) => {
    const pick = (s: AssetSet) => {
      saveAssetSet(s);
      gate.classList.add('hidden');
      sizeLine.textContent = `${s === 'lite' ? 'Lite' : 'Full'} set: ${s === 'lite' ? liteText : fullText}`;
      sizeLine.classList.remove('hidden');
      resolve(s);
    };
    full.onclick = () => pick('full');
    lite.onclick = () => pick('lite');
  });
}
