import './ui/style.css';
import './ui/race.css';
import './ui/mobile.css';
import './ui/daily.css';
import './ui/compete.css';
import { bindingText, loadBindings, type Action } from './input/bindings';
import { AssetLibrary } from './assets/library';
import { crowdBudget } from './render/crowd';
import { Renderer, qualityPreset, type QualityLevel } from './render/renderer';
import { UI } from './ui/ui';
import { InputManager, isTouchDevice } from './input/input';
import { GameAudio } from './audio/audio';
import { Game } from './game';
import { setHashedCutouts } from './render/materials';
import { Gyro } from './input/gyro';
import { formatSize, isMobileDevice } from './util/device';
import { MobileSupport } from './ui/mobile';
import { MANIFEST_OF, chooseAssetSet, type AssetSet } from './ui/loadGate';
import { requestPersistence } from './assets/store';
import { initStorageSettings } from './ui/storage';
import { registerServiceWorker } from './sw-register';

/** More than this many bytes still to download: the game starts first and the files arrive while the player rides. */
const BACKGROUND_BYTES = 10e6;

/** The quality the player saved (the game reads it later; the textures need it before). */
function savedQuality(): QualityLevel | null {
  try {
    const q = JSON.parse(localStorage.getItem('downhill.settings') || '{}').quality;
    return ['low', 'medium', 'high', 'ultra', 'mobile'].includes(q) ? q : null;
  } catch {
    return null;
  }
}

async function boot() {
  const ui = new UI();
  ui.show('loading');
  // One-line key reminder while the files load.
  const b = loadBindings();
  const k = (a: Action) => `<b>${bindingText(b, a, 'keyboard').split(' / ')[0]}</b>`;
  ui.loadKeys(
    isTouchDevice()
      ? 'Stick: steer and weight · <b>PEDAL</b> · <b>BRAKE</b> · <b>PUMP</b> hold to pump, release to hop'
      : `${k('pedal')} pedal · ${k('brake')} brake · ${k('steerLeft')}/${k('steerRight')} steer · ${k('weightBack')} weight back · ${k('weightForward')} forward · ${k('pump')} pump/hop · ${k('help')} all controls`,
  );
  ui.setLoading('Starting renderer…');
  const app = document.getElementById('app')!;
  const touch = isTouchDevice();
  const mobile = isMobileDevice();
  const renderer = new Renderer(app, qualityPreset(mobile ? 'mobile' : touch ? 'low' : 'medium'));
  // The tilt sensor: probe it while the files load (a desktop browser has none, an iPhone asks on the first tap).
  const gyro = new Gyro(mobile ? 'tilt' : 'stick');
  void gyro.probe();
  // Under TRAA the cut-out foliage uses hashed alpha (also for materials made later).
  renderer.onTemporalAA = setHashedCutouts;
  try {
    await renderer.init();
  } catch (err) {
    console.warn('Renderer init failed', err);
    ui.setLoading('Could not start WebGPU or WebGL2 in this browser.');
    return;
  }

  // One library per asset set. A set is inspected first: how much of it is stored in the browser already.
  const libs = new Map<AssetSet, AssetLibrary>();
  const libFor = (set: AssetSet) => {
    let l = libs.get(set);
    if (!l) {
      l = new AssetLibrary();
      l.manifestUrl = MANIFEST_OF[set];
      // The textures load before the game reads its settings, so the saved quality is read here (the boot preset is only the default).
      const q = qualityPreset(savedQuality() ?? renderer.quality.level);
      l.mipSkip = q.textureMipSkip ?? 0;
      // Low and Mobile draw no crowd: its files (about 20 MB) are not downloaded.
      l.skipCrowd = crowdBudget(q) === null;
      libs.set(set, l);
    }
    return l;
  };
  // On a phone the loading screen shows the download size first (for a first download or a large update only),
  // and the player can pick the Lite set.
  const set = await chooseAssetSet(mobile, async (s) => {
    const i = await libFor(s).inspect();
    return i && { missingBytes: i.missingBytes, totalBytes: i.totalBytes };
  });
  const assets = libFor(set);
  const need = await assets.inspect();
  // Every file stored: no download, only the decode. Some stored: download the changed files. None: the first download.
  ui.setLoading(
    !need ? 'Loading assets…' : need.missingFiles === 0 ? 'Preparing…' : need.missingBytes < need.totalBytes * 0.98 ? `Downloading the update (${formatSize(need.missingBytes)})…` : 'Loading assets…',
  );
  const t0 = performance.now();
  // A first visit (nothing stored) does not wait for the download: the game starts on the procedural fallbacks and the
  // files arrive while the player rides. `?staged=0` waits as before, `?staged=1` forces the background mode.
  const stagedParam = new URLSearchParams(location.search).get('staged');
  // The choice is by the bytes still missing, not by a share of the files: a first visit that was cut short stored many
  // small files and few large ones, and the next visit must not wait for the large ones.
  const bigDownload = !!need && need.files > 0 && need.missingBytes > BACKGROUND_BYTES;
  let background = stagedParam === '1' || (bigDownload && stagedParam !== '0');
  let failed: string[] = [];
  if (background) {
    background = await assets.startBackground(renderer.renderer, (p) => downloadChip(ui, p));
    if (!background) console.warn('[downhill] the asset manifest could not be read: the game runs on the procedural assets');
  } else {
    failed = await assets.load(renderer.renderer, (p) => ui.loadProgress(p));
    while (failed.length && (await ui.loadFailed(failed))) {
      ui.setLoading('Retrying…');
      failed = await assets.retryFailed();
    }
  }
  // After a download with no failed file, ask the browser to keep the stored files.
  // The permission prompt of some browsers (Firefox) must follow a user action: ask on the next tap or key press.
  if (!failed.length && need && need.missingFiles > 0) {
    const ask = () => {
      removeEventListener('click', ask, true);
      removeEventListener('keydown', ask, true);
      void requestPersistence();
    };
    addEventListener('click', ask, true);
    addEventListener('keydown', ask, true);
  }
  ui.setLoading('Building the mountain…');
  await new Promise((r) => setTimeout(r, 30));
  assets.finalize();
  renderer.setEnvironment(assets);

  const audio = new GameAudio((n) => assets.soundData(n));
  if (background) {
    assets.events.onSounds = () => audio.reloadSamples();
    assets.events.onDone = (bad) => {
      if (bad.length) {
        ui.downloadChip(`${bad.length} file${bad.length > 1 ? 's' : ''} did not download`, 1);
        setTimeout(() => ui.downloadChip(null), 8000);
      } else if (assets.hasDeferredReady()) ui.downloadChip('Downloaded. The models load before your next run.', 1);
      else ui.downloadChip(null);
    };
  }
  const input = new InputManager();
  input.gyro = gyro;
  const boot: Record<string, number> = { staged: background ? 1 : 0 };
  (window as unknown as { __boot: Record<string, number> }).__boot = boot;
  const game = new Game(renderer, assets, ui, input, audio);
  game.start();
  // Time (ms since the navigation started) when the menu can take the first input.
  boot.menu = Math.round(performance.now());
  // Phone support: tilt settings and permission, fullscreen, dynamic resolution, debug overlay.
  new MobileSupport(ui, input, renderer, gyro);
  console.info(`[downhill] renderer backend: ${renderer.backend}`);
  console.info(`[downhill] assets: ${need ? `${need.missingFiles}/${need.files} files from the network` : 'no manifest info'}, ${Math.round(performance.now() - t0)} ms`);
  initStorageSettings();
  registerServiceWorker();
}

/** The download chip while the files arrive in the background (at most four updates a second). */
let chipAt = 0;
function downloadChip(ui: UI, p: { done: number; total: number; fraction: number; bytes: number; downloadTotal: number }) {
  const now = performance.now();
  if (now - chipAt < 250 && p.done < p.total) return;
  chipAt = now;
  if (p.done >= p.total) return;
  const size = p.downloadTotal ? ` · ${formatSize(Math.min(p.bytes, p.downloadTotal))} / ${formatSize(p.downloadTotal)}` : '';
  ui.downloadChip(`Downloading ${Math.round(p.fraction * 100)}%${size}`, p.fraction);
}

boot();
