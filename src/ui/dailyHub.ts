import type { Track } from '../track/track';
import { PRESETS, presetOf, type Assists, type Preset } from '../race/assist';
import { dailyStatus, seedLabel, formatCountdown, msToNextDaily, type DailyOutcome } from '../race/daily';
import {
  ChallengeError,
  challengeFromHash,
  challengeUrl,
  decodeChallenge,
  decodeChallengeFile,
  encodeChallenge,
  encodeChallengeFile,
  type Challenge,
} from '../race/link';
import type { RaceRun } from '../race/run';
import { setSignGlyphs } from '../race/commentator';
import { formatTime } from '../util/math';
import { conditionLabel, resolveCondition } from '../track/conditions';
import { canvasBlob, downloadBlob, renderResultCard, shareCard, type CardData } from './card';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** What the hub needs from the game. */
export interface HubHost {
  assists: Assists;
  colorBlind: boolean;
  save(): void;
  /** Start a Race on today's daily seed. */
  startDaily(): void;
  /** Start a Race on the seed of a challenge, with the friend's ghost as the target. */
  startChallenge(ch: Challenge): void;
  /** The seed text in the menu seed field. */
  seedText(): string;
  track(): Track;
  riderName(): string;
}

/** The menu and results parts of the daily challenge, challenge links, the result card and the assist settings. */
export class DailyHub {
  /** The challenge the player opened (a link or a file), until it is raced or dismissed. */
  challenge: Challenge | null = null;
  private lastTick = 0;
  private busy = false;
  private runInfo: { race: RaceRun; seed: number; dailyKey: string | null; seedText: string } | null = null;

  constructor(private h: HubHost) {}

  bind() {
    $('btn-daily').addEventListener('click', () => this.h.startDaily());
    // Assists.
    const boxes: [string, keyof Assists][] = [
      ['in-assist-brake', 'brake'],
      ['in-assist-warn', 'warn'],
      ['in-assist-pump', 'pump'],
      ['in-assist-steer', 'steer'],
    ];
    const preset = $<HTMLSelectElement>('in-assist-preset');
    preset.addEventListener('change', () => {
      if (preset.value in PRESETS) Object.assign(this.h.assists, PRESETS[preset.value as Preset]);
      this.syncAssists();
      this.h.save();
    });
    for (const [id, key] of boxes) {
      $<HTMLInputElement>(id).addEventListener('change', () => {
        this.h.assists[key] = $<HTMLInputElement>(id).checked;
        this.syncAssists();
        this.h.save();
      });
    }
    $<HTMLInputElement>('in-colorblind').addEventListener('change', () => {
      this.h.colorBlind = $<HTMLInputElement>('in-colorblind').checked;
      this.applyColorBlind();
      this.h.save();
    });
    this.syncAssists();
    this.applyColorBlind();
    // Challenge banner, file, results buttons.
    $('btn-challenge-go').addEventListener('click', () => {
      const ch = this.challenge;
      if (ch) this.h.startChallenge(ch);
    });
    $('btn-challenge-dismiss').addEventListener('click', () => this.dismissChallenge());
    const file = $<HTMLInputElement>('in-challenge-file');
    $('btn-open-challenge').addEventListener('click', () => file.click());
    file.addEventListener('change', () => void this.openFile(file));
    $('btn-challenge').addEventListener('click', () => void this.shareChallenge());
    $('btn-card').addEventListener('click', () => void this.shareResultCard());
    $('btn-challenge-copy').addEventListener('click', () => {
      const url = $<HTMLInputElement>('challenge-url');
      url.select();
      void navigator.clipboard?.writeText(url.value).then(
        () => ($('btn-challenge-copy').textContent = 'Copied'),
        () => document.execCommand?.('copy'),
      );
    });
    $('btn-challenge-share').addEventListener('click', () => {
      void navigator.share?.({ title: 'Downhill challenge', text: $('challenge-title').dataset.text ?? 'Beat my Downhill run.', url: $<HTMLInputElement>('challenge-url').value }).catch(() => {});
    });
    $('btn-challenge-file').addEventListener('click', () => void this.saveFile());
    addEventListener('hashchange', () => void this.handleHash());
    void this.handleHash();
  }

  // ---------------------------------------------------------------- daily panel

  /** Update the daily panel of the menu (about twice a second). */
  tickMenu(now: number) {
    if (now - this.lastTick < 450) return;
    this.lastTick = now;
    // `now` is the frame clock (performance.now); the daily follows the wall clock.
    const wall = Date.now();
    const st = dailyStatus(wall);
    $('daily-date').textContent = `${st.key} UTC`;
    $('daily-count').textContent = `Next daily in ${formatCountdown(msToNextDaily(wall))}`;
    const ranked = st.day?.ranked;
    const assistedRanked = st.day?.rankedAssisted;
    $('daily-state').textContent = ranked
      ? `Ranked: ${formatTime(ranked.time)}. More runs are practice.`
      : assistedRanked
        ? `Ranked (assisted): ${formatTime(assistedRanked.time)}. An unassisted run can still be ranked.`
        : 'Not ridden yet. Your first finished run is ranked.';
    const best = st.day?.best;
    const parts = [`Streak <b>${st.streak}</b> ${st.streak === 1 ? 'day' : 'days'}`];
    if (best !== undefined) parts.unshift(`Best today <b>${formatTime(best)}</b>`);
    $('daily-stats').innerHTML = parts.join(' · ');
  }

  // ---------------------------------------------------------------- assists

  private syncAssists() {
    const a = this.h.assists;
    $<HTMLInputElement>('in-assist-brake').checked = a.brake;
    $<HTMLInputElement>('in-assist-warn').checked = a.warn;
    $<HTMLInputElement>('in-assist-pump').checked = a.pump;
    $<HTMLInputElement>('in-assist-steer').checked = a.steer;
    $<HTMLSelectElement>('in-assist-preset').value = presetOf(a) ?? 'custom';
  }

  applyColorBlind() {
    $<HTMLInputElement>('in-colorblind').checked = this.h.colorBlind;
    document.body.classList.toggle('cb', this.h.colorBlind);
    setSignGlyphs(this.h.colorBlind);
  }

  // ---------------------------------------------------------------- opening a challenge

  /** Open the challenge in the URL fragment (#c=...), when there is one. */
  async handleHash() {
    const value = challengeFromHash(location.hash);
    if (value === null) return;
    try {
      this.showChallenge(await decodeChallenge(value));
    } catch (err) {
      this.challengeError(err);
    }
  }

  private async openFile(input: HTMLInputElement) {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    try {
      if (f.size > 400000) throw new ChallengeError('This file is too large to be a Downhill challenge.');
      this.showChallenge(await decodeChallengeFile(await f.text()));
    } catch (err) {
      this.challengeError(err);
    }
  }

  private challengeError(err: unknown) {
    const msg = err instanceof ChallengeError ? err.message : 'This challenge could not be opened.';
    this.challenge = null;
    const box = $('challenge-banner');
    box.classList.remove('hidden');
    box.classList.add('bad');
    $('challenge-text').textContent = `${msg} You can still play the daily or any seed.`;
    $('btn-challenge-go').classList.add('hidden');
    document.dispatchEvent(new CustomEvent('downhill-challenge-error', { detail: msg }));
  }

  private showChallenge(ch: Challenge) {
    this.challenge = ch;
    const box = $('challenge-banner');
    box.classList.remove('hidden', 'bad');
    $('btn-challenge-go').classList.remove('hidden');
    const where = ch.day ? `the daily of ${ch.day}` : `seed #${ch.seed}`;
    const text = $('challenge-text');
    text.textContent = '';
    const b = document.createElement('b');
    b.textContent = ch.run.name;
    text.append(b, ` rode ${where}${ch.condition !== resolveCondition(ch.seed, 'auto') ? ` (${conditionLabel(ch.condition).toLowerCase()}, practice ground)` : ''} in ${formatTime(ch.run.time)}${ch.assisted ? ' (assisted)' : ''}. Their ghost and splits are your target.`);
  }

  dismissChallenge() {
    this.challenge = null;
    $('challenge-banner').classList.add('hidden');
    if (challengeFromHash(location.hash) !== null) history.replaceState(null, '', location.pathname + location.search);
  }

  // ---------------------------------------------------------------- results

  /** Fill the results extras after a Race run (daily line, assist mark, share buttons). */
  setRun(race: RaceRun | null, seed: number, seedText: string, dailyKey: string | null) {
    this.runInfo = race ? { race, seed, dailyKey, seedText } : null;
  }

  /** The text of the daily line on the results screen, or '' when the run was not on the daily seed. */
  dailyLine(o: DailyOutcome | null, dailyKey: string | null, assisted: boolean): string {
    if (!dailyKey) return '';
    if (!o) return `Daily ${dailyKey}: this run is not recorded (it is not today's daily).`;
    const d = o.day;
    const mine = assisted ? d.rankedAssisted : d.ranked;
    const ladder = assisted ? ' (assisted ladder)' : '';
    const head = o.ranked ? `<b>Daily ${dailyKey}${ladder}: ranked result saved.</b>` : `Daily ${dailyKey}${ladder}: practice run. Your ranked result is <b>${formatTime(mine!.time)}</b>.`;
    const best = assisted ? d.bestAssisted : d.best;
    const st = dailyStatus();
    return `${head} Best today <b>${best !== undefined ? formatTime(best) : '-'}</b>. Streak <b>${st.streak}</b> ${st.streak === 1 ? 'day' : 'days'}.`;
  }

  // ---------------------------------------------------------------- sharing

  private cardData(): CardData | null {
    const info = this.runInfo;
    const run = info?.race.lastRun;
    if (!info || !run) return null;
    const tr = this.h.track();
    const map: { x: number; z: number }[] = [];
    const s0 = tr.startS;
    const s1 = tr.finishS;
    const step = Math.max(8, (s1 - s0) / 160);
    for (let s = s0; s < s1; s += step) {
      const p = tr.pointXZ(s, 0);
      map.push({ x: p.x, z: p.z });
    }
    const p = tr.pointXZ(s1, 0);
    map.push({ x: p.x, z: p.z });
    const mapSplits = info.race.course.splits.map((s) => Math.round(((s - s0) / (s1 - s0)) * (map.length - 1)));
    const o = info.race.daily;
    return {
      name: run.name,
      time: run.time,
      splits: run.splits,
      trapKmh: run.trap * 3.6,
      label: info.dailyKey ? `DAILY ${info.dailyKey}` : seedLabel(info.seedText),
      status: info.dailyKey && o ? (o.ranked ? 'RANKED' : 'PRACTICE') : '',
      assisted: info.race.assisted,
      map,
      mapSplits,
    };
  }

  /** "Share result card": a canvas image, shared as a file where the browser can, else downloaded. */
  async shareResultCard() {
    const data = this.cardData();
    if (!data || this.busy) return;
    this.busy = true;
    try {
      const canvas = renderResultCard(data);
      const blob = await canvasBlob(canvas);
      const how = await shareCard(blob, `downhill-${formatTime(data.time).replace(/[:.]/g, '-')}.png`, `${data.name}: ${formatTime(data.time)} on Downhill (${data.label})`);
      if (how === 'downloaded') this.note('Result card saved to your downloads.');
    } catch {
      this.note('The result card could not be made.');
    } finally {
      this.busy = false;
    }
  }

  /** A share note on the results screen. The results refresh (once a second) leaves it for a few seconds. */
  private note(text: string) {
    const w = $('res-wait');
    w.textContent = text;
    w.dataset.until = String(Date.now() + 6000);
  }

  private challengeOf(): Challenge | null {
    const info = this.runInfo;
    const run = info?.race.lastRun;
    if (!info || !run) return null;
    return { seed: info.seed, mode: 'race', day: info.dailyKey ?? undefined, condition: info.race.condition, assisted: info.race.assisted, setup: info.race.setup, wear: info.race.wear, run };
  }

  /** "Challenge a friend": a link with the seed and your ghost; a file when the ghost is too long for a link. */
  async shareChallenge() {
    const ch = this.challengeOf();
    if (!ch || this.busy) return;
    this.busy = true;
    try {
      const dlg = $<HTMLDialogElement>('challenge-dialog');
      const url = $<HTMLInputElement>('challenge-url');
      const enc = await encodeChallenge(ch);
      $('btn-challenge-copy').textContent = 'Copy link';
      $('challenge-title').dataset.text = `Beat my ${formatTime(ch.run.time)} on Downhill.`;
      $('btn-challenge-share').classList.toggle('hidden', !enc || typeof navigator.share !== 'function');
      $('btn-challenge-file').classList.remove('hidden');
      // A wet run sets no records: the challenge is a practice challenge.
      const wetNote = ch.condition === 'wet' ? 'Practice challenge: wet runs set no records. ' : '';
      if (enc) {
        url.value = challengeUrl(location.origin + location.pathname, enc.fragment);
        url.classList.remove('hidden');
        $('btn-challenge-copy').classList.remove('hidden');
        $('challenge-msg').textContent = `${wetNote}Send this link. It holds the seed${ch.day ? ' (the daily)' : ''}, your time and your ghost${enc.thin > 1 ? ` (sampled, ${(10 / enc.thin).toFixed(1)} points a second)` : ''}. The part after # never goes to a server.`;
      } else {
        url.value = '';
        url.classList.add('hidden');
        $('btn-challenge-copy').classList.add('hidden');
        $('challenge-msg').textContent = `${wetNote}The ghost is too long for a link. Save the file and send it. Your friend opens it with "Open a challenge file" in the menu.`;
      }
      dlg.showModal();
    } catch {
      this.note('The challenge could not be made.');
    } finally {
      this.busy = false;
    }
  }

  private async saveFile() {
    const ch = this.challengeOf();
    if (!ch) return;
    const text = await encodeChallengeFile(ch);
    downloadBlob(new Blob([text], { type: 'application/json' }), `downhill-challenge-${ch.run.name.replace(/[^\w-]+/g, '_')}.json`);
  }
}

