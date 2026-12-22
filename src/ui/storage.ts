import { clearAssetStore, storageUsage } from '../assets/store';
import { formatMB } from '../util/device';

/** Settings: how much the browser keeps of the game files, and a button to delete them. Hidden when there is no Cache Storage. */
export function initStorageSettings() {
  const box = document.getElementById('storage-settings');
  const status = document.getElementById('storage-status');
  const note = document.getElementById('storage-note');
  const btn = document.getElementById('btn-clear-assets') as HTMLButtonElement | null;
  if (!box || !status || !note || !btn || typeof caches === 'undefined' || !import.meta.env.PROD) return;
  box.classList.remove('hidden');

  // Only the newest read may write the text: a read that started before a Clear must not show its old numbers.
  let seq = 0;
  const refresh = async () => {
    const mine = ++seq;
    const u = await storageUsage();
    if (mine !== seq) return;
    if (!u) return void box.classList.add('hidden');
    const persist = u.persisted === null ? '' : u.persisted ? ' · kept (persistent storage)' : ' · the browser may free it when space is low';
    status.textContent = u.files ? `${formatMB(u.bytes)} in ${u.files} files${persist}` : 'Nothing stored';
    btn.disabled = u.files === 0;
  };
  btn.onclick = async () => {
    btn.disabled = true;
    seq++; // reads that started earlier are out of date now
    await clearAssetStore();
    note.textContent = 'Cleared. The game downloads the game files again from the network the next time the page loads. The app files (about 2 MB) stay.';
    await refresh();
  };
  void refresh();
}
