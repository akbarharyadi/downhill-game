/** Device detection for the phone support. No game logic here. */

interface UaData {
  mobile?: boolean;
}

interface NetInfo {
  type?: string;
  effectiveType?: string;
  saveData?: boolean;
}

let cached: boolean | null = null;

/**
 * A phone or a tablet: the main pointer is coarse and there is no hover, or the browser says "mobile"
 * (UA client hints), or the user agent is a known phone or tablet (iPadOS reports itself as a Mac with touch).
 * `?mobile=1` and `?mobile=0` force the answer (for checks).
 */
export function isMobileDevice(): boolean {
  if (cached !== null) return cached;
  const force = new URLSearchParams(location.search).get('mobile');
  if (force === '1' || force === '0') return (cached = force === '1');
  const uad = (navigator as unknown as { userAgentData?: UaData }).userAgentData;
  const coarse = matchMedia('(pointer: coarse)').matches && matchMedia('(hover: none)').matches;
  const ua = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  const ipadOs = /Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
  return (cached = !!uad?.mobile || coarse || ua || ipadOs);
}

/** The network the page uses (Chrome and Android only; empty elsewhere). */
export function networkInfo(): { cellular: boolean; saveData: boolean; slow: boolean } {
  const c = (navigator as unknown as { connection?: NetInfo }).connection;
  return {
    cellular: c?.type === 'cellular',
    saveData: !!c?.saveData,
    slow: c?.effectiveType === 'slow-2g' || c?.effectiveType === '2g' || c?.effectiveType === '3g',
  };
}

/** True while the screen is taller than wide. */
export function isPortrait(): boolean {
  return matchMedia('(orientation: portrait)').matches;
}

/** Size in MB with one decimal below 10, as text. */
/** Like formatMB, with KB under 1 MB (an update can be a few files). */
export function formatSize(bytes: number): string {
  return bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : formatMB(bytes);
}

export function formatMB(bytes: number): string {
  const mb = bytes / 1048576;
  return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
}
