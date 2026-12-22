import './ui/style.css';
import './ui/race.css';
import './ui/mobile.css';
import { bindingText, loadBindings, type Action } from './input/bindings';
import { AssetLibrary } from './assets/library';
import { Renderer, qualityPreset } from './render/renderer';
import { UI } from './ui/ui';
import { InputManager, isTouchDevice } from './input/input';
import { GameAudio } from './audio/audio';
import { Game } from './game';
import { setHashedCutouts } from './render/materials';
import { Gyro } from './input/gyro';
import { isMobileDevice } from './util/device';
import { MobileSupport } from './ui/mobile';
import { MANIFEST_OF, chooseAssetSet } from './ui/loadGate';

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

  // On a phone the loading screen shows the download size first, and the player can pick the Lite set.
  const set = await chooseAssetSet(mobile);
  // Download every file in the asset manifest. The menu opens only when this ends.
  ui.setLoading('Loading assets…');
  const assets = new AssetLibrary();
  assets.manifestUrl = MANIFEST_OF[set];
  assets.mipSkip = renderer.quality.textureMipSkip ?? 0;
  let failed = await assets.load(renderer.renderer, (p) => ui.loadProgress(p));
  while (failed.length && (await ui.loadFailed(failed))) {
    ui.setLoading('Retrying…');
    failed = await assets.retryFailed();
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
}

boot();
