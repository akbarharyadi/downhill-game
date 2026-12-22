import './ui/style.css';
import './ui/race.css';
import './ui/mobile.css';
import './ui/daily.css';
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
  let failed = await assets.load(renderer.renderer, (p) => ui.loadProgress(p));
  while (failed.length && (await ui.loadFailed(failed))) {
    ui.setLoading('Retrying…');
    failed = await assets.retryFailed();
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
  const input = new InputManager();
  input.gyro = gyro;
  const game = new Game(renderer, assets, ui, input, audio);
  game.start();
  // Phone support: tilt settings and permission, fullscreen, dynamic resolution, debug overlay.
  new MobileSupport(ui, input, renderer, gyro);
  console.info(`[downhill] renderer backend: ${renderer.backend}`);
  console.info(`[downhill] assets: ${need ? `${need.missingFiles}/${need.files} files from the network` : 'no manifest info'}, ${Math.round(performance.now() - t0)} ms`);
  initStorageSettings();
  registerServiceWorker();
}

boot();
