import './ui/style.css';
import { AssetLibrary } from './assets/library';
import { Renderer } from './render/renderer';
import { UI } from './ui/ui';
import { InputManager, isTouchDevice } from './input/input';
import { GameAudio } from './audio/audio';
import { Game } from './game';

async function boot() {
  const ui = new UI();
  ui.show('loading');
  ui.setLoading('Starting renderer…');
  const app = document.getElementById('app')!;
  const touch = isTouchDevice();
  const renderer = new Renderer(app, { pixelRatio: touch ? 1 : 1.75, shadows: !touch });
  const assets = new AssetLibrary();
  try {
    await renderer.init(assets);
  } catch (err) {
    console.warn('Renderer init failed', err);
    ui.setLoading('Could not start WebGPU or WebGL2 in this browser.');
    return;
  }
  ui.setLoading('Building the mountain…');
  await new Promise((r) => setTimeout(r, 30));
  const audio = new GameAudio((n) => assets.soundUrl(n));
  const game = new Game(renderer, assets, ui, new InputManager(), audio);
  game.start();
  console.info(`[downhill] renderer backend: ${renderer.backend}`);
}

boot();
