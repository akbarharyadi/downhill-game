import { formatMB, formatSize, networkInfo } from '../util/device';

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

/** An update below this size (bytes) starts at once; above it the phone asks first. */
export const LARGE_UPDATE = 20 * 1048576;

/** What a load of one set needs from the network (AssetLibrary.inspect). */
export type Inspect = (set: AssetSet) => Promise<{ missingBytes: number; totalBytes: number } | null>;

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
 * lets the player pick the Lite set, but only for a first download or a large update: when the saved set is stored
 * (or the update is small) the game starts at once. `?assets=lite|full` forces a set.
 * Desktop browsers just use the saved set, or the full one. `inspect` tells how many bytes a set still needs.
 */
export async function chooseAssetSet(mobile: boolean, inspect: Inspect): Promise<AssetSet> {
  const forced = new URLSearchParams(location.search).get('assets');
  if (forced === 'lite' || forced === 'full') return forced;
  const saved = savedAssetSet();
  const showGate = mobile || new URLSearchParams(location.search).get('gate') === '1';
  if (!showGate) return saved ?? 'full';

  const sizeLine = $('load-size');
  const sizes = await fetchSizes();
  const info = new Map<AssetSet, { missing: number | null; total: number | null }>();
  const needOf = async (set: AssetSet): Promise<number | null> => {
    if (!info.has(set)) {
      const i = await inspect(set);
      // No manifest and no stored copy: use the size of the whole set from sizes.json.
      const total = i?.totalBytes || sizes?.[set]?.bytes || null;
      info.set(set, { missing: i ? i.missingBytes : total, total });
    }
    return info.get(set)!.missing;
  };
  if (saved) {
    const m = await needOf(saved);
    if (m === null || m < LARGE_UPDATE) {
      if (m) {
        sizeLine.textContent = `Update: ${formatSize(m)} to download.`;
        sizeLine.classList.remove('hidden');
      }
      return saved;
    }
  }
  const fullBytes = await needOf('full');
  const liteBytes = sizes?.lite || saved === 'lite' ? await needOf('lite') : null;
  const text = (n: number | null, d: string) => (n === null ? d : formatMB(n));
  const fullText = text(fullBytes, 'about 100 MB');
  const liteText = liteBytes === null ? null : formatMB(liteBytes);
  const label = (name: string, n: number | null, t: string | null) => (n === 0 ? `Play ${name} (stored)` : `Download ${name}${t ? ` (${t})` : ''}`);
  const net = networkInfo();
  const gate = $('load-gate');
  const full = $('btn-load-full');
  const lite = $('btn-load-lite');
  const savedInfo = saved ? info.get(saved) : undefined;
  // Some of the saved set is stored already: this is an update, not a first download.
  const update = !!savedInfo && !!savedInfo.missing && !!savedInfo.total && savedInfo.missing < savedInfo.total * 0.98;
  const updateText = formatSize(savedInfo?.missing ?? 0);
  $('load-gate-text').textContent = update
    ? `An update needs ${updateText}. The files you have stay in the browser.`
    : liteText
      ? `The game downloads ${fullText} the first time. The Lite set is ${liteText}, with simpler ground textures, a simpler rider and no crowd.`
      : `The game downloads ${fullText} the first time. There is no smaller set.`;
  const note = $('load-gate-note');
  if (net.cellular || net.saveData || net.slow) {
    note.textContent = net.saveData ? 'Data saver is on. Lite is the better choice.' : 'You seem to be on mobile data. Wi-Fi is better for the full set.';
    note.classList.add('warn');
  } else {
    note.textContent = liteText ? 'Both sets are kept in the browser, so later visits start at once.' : 'Use Wi-Fi if you can. The browser keeps the files after the first visit.';
  }
  full.textContent = label('full', fullBytes, fullText);
  lite.textContent = liteText ? label('Lite', liteBytes, liteText) : 'Lite';
  lite.classList.toggle('hidden', !liteText);
  full.classList.toggle('primary', !(liteText && (net.cellular || net.saveData || net.slow)));
  lite.classList.toggle('primary', !!liteText && (net.cellular || net.saveData || net.slow));
  gate.classList.remove('hidden');
  $('loading-text').textContent = 'Ready to download';
  return new Promise<AssetSet>((resolve) => {
    const pick = (s: AssetSet) => {
      saveAssetSet(s);
      gate.classList.add('hidden');
      const n = s === 'lite' ? liteBytes : fullBytes;
      if (n) {
        sizeLine.textContent = `${s === 'lite' ? 'Lite' : 'Full'} set: ${s === 'lite' ? liteText : fullText}`;
        sizeLine.classList.remove('hidden');
      }
      resolve(s);
    };
    full.onclick = () => pick('full');
    lite.onclick = () => pick('lite');
  });
}
