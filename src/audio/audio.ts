import { clamp } from '../util/math';

type OneShot = 'land' | 'crash' | 'boost' | 'beep' | 'bump' | 'shove';

/** Extra per-frame inputs for the riding sounds. */
export interface RideSoundInput {
  /** True while the rider pedals (the freehub ticks only when coasting). */
  pedal: boolean;
  /** 0..1: closeness to the start, a checkpoint or the finish (crowd). */
  crowd: number;
  /** 0..1: how hard the tyres slide (grip budget over 100%). */
  slide?: number;
}

interface LoopVoice {
  src: AudioBufferSourceNode | null;
  gain: GainNode;
  filter: BiquadFilterNode;
  /** True when a sound file plays; false for the noise synth. */
  sample: boolean;
}

const MASTER = 0.7;

/**
 * WebAudio sound. Sound files from the asset manifest (downloaded during loading) play for the
 * tyres on gravel, the freehub, wind, crowd, landings and music; volume and pitch follow the speed.
 * Without the files, synthesised noise stands in for wind and tyres, and tones for one-shots.
 */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private musicGain!: GainNode;
  private noise!: AudioBuffer;
  private samples = new Map<string, AudioBuffer>();
  private loops = new Map<string, LoopVoice>();
  private muted = false;
  private musicVolume = 0.5;
  private boostWas = false;

  constructor(private soundData: (name: string) => ArrayBuffer | null) {}

  /** Create the context on the first user gesture (browser autoplay rules). */
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : MASTER;
    this.master.connect(ctx.destination);
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = this.musicVolume * 0.6;
    this.musicGain.connect(this.master);

    // Two seconds of white noise, shared by the synth voices.
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    this.makeLoop('wind', 'bandpass', true);
    this.makeLoop('tyres', 'lowpass', true);
    this.makeLoop('freehub', 'highpass', false);
    this.makeLoop('crowd', 'lowpass', false);
    this.makeSkid();
    this.makeRain();
    for (const name of ['land', 'crash', 'boost', 'beep']) this.loadSample(name);
    this.loadSample('music').then((buf) => this.startMusic(buf));
  }

  /** A looping voice: the sound file when there is one, else noise (when `synth`), else silence. */
  private makeLoop(name: string, filterType: BiquadFilterType, synth: boolean) {
    const ctx = this.ctx!;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = filterType === 'highpass' ? 40 : filterType === 'lowpass' ? 18000 : 800;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    filter.connect(gain).connect(this.master);
    const voice: LoopVoice = { src: null, gain, filter, sample: false };
    this.loops.set(name, voice);
    if (synth) {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      src.connect(filter);
      src.start();
      voice.src = src;
    }
    this.loadSample(name).then((buf) => buf && this.useLoopSample(voice, buf));
  }

  /** Play a sound file in a loop voice, in place of the synth noise. */
  private useLoopSample(voice: LoopVoice, buf: AudioBuffer) {
    const ctx = this.ctx!;
    voice.src?.stop();
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    // Skip encoder padding at both ends; the files are crossfaded at the loop point.
    s.loopStart = Math.min(0.03, buf.duration * 0.01);
    s.loopEnd = buf.duration - Math.min(0.03, buf.duration * 0.01);
    s.connect(voice.filter);
    s.start(0, Math.random() * buf.duration * 0.5);
    voice.src = s;
    voice.sample = true;
  }

  /**
   * Sound files that arrived after the context was made (a first visit downloads them while the player rides):
   * decode them and use them in place of the synth sounds.
   */
  reloadSamples() {
    if (!this.ctx) return;
    for (const name of ['wind', 'tyres', 'freehub', 'crowd']) {
      const voice = this.loops.get(name);
      if (voice && !voice.sample) void this.loadSample(name).then((buf) => buf && this.useLoopSample(voice, buf));
    }
    for (const name of ['land', 'crash', 'boost', 'beep']) if (!this.samples.has(name)) void this.loadSample(name);
    if (!this.musicOn) {
      void this.loadSample('music').then((buf) => this.startMusic(buf));
    }
  }

  private musicOn = false;

  private startMusic(buf: AudioBuffer | null) {
    if (!buf || !this.ctx || this.musicOn) return;
    this.musicOn = true;
    const s = this.ctx.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.connect(this.musicGain);
    s.start();
  }

  /** A tyre skid: band-passed noise, louder with the slide. */
  private makeSkid() {
    const ctx = this.ctx!;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1600;
    filter.Q.value = 0.9;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    filter.connect(gain).connect(this.master);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.connect(filter);
    src.start();
    this.loops.set('skid', { src, gain, filter, sample: false });
  }

  /**
   * Rain (synthesised): a soft hiss of drops on the leaves (band-passed noise) and a low wash under it. The patter of
   * single drops on the helmet is a short noise tick at random times (see update).
   */
  private makeRain() {
    const ctx = this.ctx!;
    const voice = (type: BiquadFilterType, freq: number, q: number, name: string) => {
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = freq;
      filter.Q.value = q;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      filter.connect(gain).connect(this.master);
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      // Start the two voices at different points of the noise, so they do not sound like one.
      src.connect(filter);
      src.start(0, name === 'rainLow' ? 1 : 0);
      this.loops.set(name, { src, gain, filter, sample: false });
    };
    voice('bandpass', 3800, 0.45, 'rainHiss');
    voice('lowpass', 420, 0.7, 'rainLow');
  }

  private rainLevel = 0;
  private rainTickAt = 0;

  /** Rain 0..1 (the wet condition): the rain sound plays in the menu and in the race. */
  setRain(level: number) {
    this.rainLevel = clamp(level, 0, 1);
  }

  private async loadSample(name: string): Promise<AudioBuffer | null> {
    const data = this.soundData(name);
    if (!data || !this.ctx) return null;
    try {
      const buf = await this.ctx.decodeAudioData(data);
      this.samples.set(name, buf);
      return buf;
    } catch {
      return null;
    }
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : MASTER, this.ctx.currentTime, 0.05);
  }

  /** 0..1 */
  setMusicVolume(v: number) {
    this.musicVolume = clamp(v, 0, 1);
    if (this.ctx) this.musicGain.gain.setTargetAtTime(this.musicVolume * 0.6, this.ctx.currentTime, 0.1);
  }

  /** Continuous sounds, call every frame. */
  update(speed: number, grounded: boolean, onTrack: boolean, boosting: boolean, active: boolean, ride: RideSoundInput = { pedal: false, crowd: 0 }) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const v = active ? speed : 0;
    const k = clamp(v / 25, 0, 1);

    const wind = this.loops.get('wind')!;
    const windLevel = k * k * (wind.sample ? 0.75 : 0.5) + (active ? 0.03 : 0.02);
    wind.gain.gain.setTargetAtTime(windLevel, t, 0.12);
    if (wind.sample) {
      wind.src?.playbackRate.setTargetAtTime(0.85 + k * 0.45, t, 0.2);
      wind.filter.type = 'lowpass';
      wind.filter.frequency.setTargetAtTime(900 + k * 9000, t, 0.15);
    } else wind.filter.frequency.setTargetAtTime(300 + v * 45, t, 0.1);

    const tyres = this.loops.get('tyres')!;
    const roll = grounded && active ? clamp(v / 18, 0, 1) : 0;
    tyres.gain.gain.setTargetAtTime(roll * (onTrack ? 0.55 : 0.8), t, 0.05);
    if (tyres.sample) {
      tyres.src?.playbackRate.setTargetAtTime(0.65 + clamp(v / 22, 0, 1.2) * 0.6, t, 0.08);
      // Off the trail: softer ground, duller sound.
      tyres.filter.frequency.setTargetAtTime(onTrack ? 9000 : 2200, t, 0.1);
    } else tyres.filter.frequency.setTargetAtTime(onTrack ? 250 + v * 18 : 500 + v * 30, t, 0.05);

    // Freehub clicks while coasting; the click rate follows the wheel speed.
    const hub = this.loops.get('freehub')!;
    const coasting = active && !ride.pedal && v > 1.5 ? 1 : 0;
    hub.gain.gain.setTargetAtTime(coasting * clamp(v / 10, 0.25, 1) * 0.35, t, 0.06);
    hub.src?.playbackRate.setTargetAtTime(clamp(0.45 + v / 14, 0.45, 2.2), t, 0.1);

    const crowd = this.loops.get('crowd')!;
    crowd.gain.gain.setTargetAtTime(active ? ride.crowd * ride.crowd * 0.6 : 0, t, 0.3);

    const skid = this.loops.get('skid');
    if (skid) {
      const sl = active && grounded ? clamp((ride.slide ?? 0) * 6, 0, 1) : 0;
      skid.gain.gain.setTargetAtTime(sl * 0.32, t, 0.04);
      skid.filter.frequency.setTargetAtTime(1300 + v * 30, t, 0.1);
    }

    const rl = this.rainLevel;
    this.loops.get('rainHiss')?.gain.gain.setTargetAtTime(rl * 0.13, t, 0.4);
    this.loops.get('rainLow')?.gain.gain.setTargetAtTime(rl * 0.09, t, 0.4);
    // Drops on the helmet: a tick now and then, more at speed.
    if (rl > 0 && t >= this.rainTickAt) {
      this.rainTickAt = t + (0.05 + Math.random() * 0.3) / (rl * (1 + k));
      this.noiseBurst(0.018, 2500 + Math.random() * 3500, (0.04 + Math.random() * 0.06) * rl, 'bandpass');
    }

    if (boosting && !this.boostWas) this.play('boost');
    this.boostWas = boosting;
  }

  private sample(name: string, gain = 1, rate = 1): boolean {
    const buf = this.samples.get(name);
    if (!buf || !this.ctx) return false;
    const s = this.ctx.createBufferSource();
    s.buffer = buf;
    s.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    s.connect(g).connect(this.master);
    s.start();
    return true;
  }

  private noiseBurst(dur: number, freq: number, gain: number, type: BiquadFilterType = 'lowpass', sweepTo?: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = 'sine', endFreq?: number, delay = 0) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  play(kind: OneShot, amount = 1) {
    if (!this.ctx) return;
    switch (kind) {
      case 'land': {
        const a = clamp(amount, 0.15, 1);
        if (this.sample('land', 0.35 + a * 0.75, 0.9 + Math.random() * 0.2)) {
          // Suspension thump under the dirt sound.
          this.tone(110, 0.14, 0.25 * a, 'sine', 45);
          return;
        }
        this.tone(130, 0.18, 0.5 * a, 'sine', 40);
        this.noiseBurst(0.16, 900, 0.35 * a);
        break;
      }
      case 'crash':
        if (this.sample('crash')) return;
        // Body on dirt (lower and louder than a landing) plus metal hits from the bike.
        this.sample('land', 1.2, 0.75);
        this.noiseBurst(0.7, 2500, 0.45, 'lowpass', 200);
        this.tone(420, 0.12, 0.12, 'square', 300, 0.05);
        this.tone(610, 0.1, 0.08, 'square', 500, 0.16);
        if (!this.samples.has('land')) this.tone(90, 0.35, 0.6, 'sine', 30);
        break;
      case 'boost':
        if (this.sample('boost')) return;
        this.noiseBurst(0.6, 400, 0.35, 'bandpass', 3000);
        break;
      case 'beep':
        if (this.sample('beep', amount > 1 ? 1 : 0.7)) return;
        this.tone(amount > 1 ? 988 : 659, amount > 1 ? 0.6 : 0.18, 0.25, 'square');
        break;
      case 'bump': {
        // Bodies and bars knock together: a dull thud and a short rattle.
        const a = clamp(amount, 0.2, 1);
        this.tone(160, 0.12, 0.35 * a, 'sine', 70);
        this.noiseBurst(0.09, 1400, 0.22 * a, 'bandpass', 900);
        this.tone(520, 0.05, 0.05 * a, 'square', 430, 0.02);
        break;
      }
      case 'shove':
        // A short grunt of effort and air.
        this.noiseBurst(0.18, 700, 0.18, 'bandpass', 1600);
        this.tone(190, 0.1, 0.12, 'sawtooth', 120);
        break;
    }
  }

  /** A flat tyre: a sharp hiss of air and a metal ping of the rim on the rock. */
  flatTyre() {
    if (!this.ctx) return;
    this.noiseBurst(1.1, 5200, 0.32, 'highpass', 2400);
    this.tone(1320, 0.08, 0.12, 'square', 980);
    this.tone(1760, 0.06, 0.08, 'square', 1400, 0.05);
  }

  private rimAt = 0;

  /** Riding on the rim: a dull metal clank now and then, more often at speed. Call every frame while the tyre is flat. */
  rim(speed: number, dt: number) {
    if (!this.ctx || speed < 2) return;
    this.rimAt -= dt;
    if (this.rimAt > 0) return;
    this.rimAt = 0.18 + 2.4 / Math.max(3, speed) + Math.random() * 0.12;
    const a = clamp(speed / 14, 0.2, 1);
    this.tone(260 + Math.random() * 60, 0.06, 0.07 * a, 'square', 180);
    this.noiseBurst(0.05, 1800, 0.06 * a, 'bandpass', 900);
  }

  /** A big landing: a deep thump under the landing sound (`amount` 0..1). */
  thump(amount: number) {
    if (!this.ctx) return;
    const a = clamp(amount, 0.2, 1);
    this.tone(62, 0.32, 0.5 * a, 'sine', 26);
    this.noiseBurst(0.14, 260, 0.3 * a, 'lowpass', 90);
  }

  /** A takedown: a low hit and a rising sting. */
  takedown() {
    if (!this.ctx) return;
    this.tone(110, 0.2, 0.4, 'sine', 50);
    [392, 523, 784].forEach((f, i) => this.tone(f, 0.14, 0.15, 'square', undefined, 0.05 + i * 0.06));
  }

  trick(score: number) {
    if (!this.ctx) return;
    const notes = score > 1500 ? [523, 659, 784, 1047] : [523, 659, 784];
    notes.forEach((f, i) => this.tone(f, 0.16, 0.16, 'triangle', undefined, i * 0.07));
  }

  /** Race start hut beeps: five short, then one long (the clock starts on it). */
  startBeep(long: boolean) {
    if (!this.ctx) return;
    if (long) this.tone(1175, 0.9, 0.28, 'square');
    else this.tone(880, 0.16, 0.22, 'square');
  }

  /** Cowbells: a handful of quick metallic clanks (two detuned square tones through a band-pass). */
  cowbells(count = 6, gain = 0.12) {
    const ctx = this.ctx;
    if (!ctx) return;
    for (let i = 0; i < count; i++) {
      const t = ctx.currentTime + i * (0.09 + Math.random() * 0.07);
      const f = 540 + Math.random() * 60;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2600;
      bp.Q.value = 2.5;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      bp.connect(g).connect(this.master);
      for (const fr of [f, f * 1.48]) {
        const o = ctx.createOscillator();
        o.type = 'square';
        o.frequency.value = fr;
        o.connect(bp);
        o.start(t);
        o.stop(t + 0.3);
      }
    }
  }

  /** An air horn: a loud, slightly out-of-tune sawtooth chord. */
  airHorn(gain = 0.1) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + Math.random() * 0.2;
    const dur = 0.7 + Math.random() * 0.5;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.03);
    g.gain.setValueAtTime(gain, t + dur - 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    lp.connect(g).connect(this.master);
    for (const f of [349, 440, 523 * 1.01]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f * 0.97, t);
      o.frequency.linearRampToValueAtTime(f, t + 0.06);
      o.connect(lp);
      o.start(t);
      o.stop(t + dur + 0.05);
    }
  }

  /** A chainless chainsaw: an engine buzz that revs up and down (the crowd's favourite noisemaker). */
  chainsaw(gain = 0.07) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + Math.random() * 0.3;
    const dur = 1.4 + Math.random() * 0.8;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(70, t);
    // Revs: up, down, up.
    o.frequency.linearRampToValueAtTime(150, t + dur * 0.3);
    o.frequency.linearRampToValueAtTime(95, t + dur * 0.55);
    o.frequency.linearRampToValueAtTime(165, t + dur * 0.8);
    o.frequency.linearRampToValueAtTime(80, t + dur);
    // A fast wobble from the two-stroke engine.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 23;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.5;
    const amp = ctx.createGain();
    amp.gain.value = 0.5;
    lfo.connect(lfoGain).connect(amp.gain);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.08);
    g.gain.setValueAtTime(gain, t + dur - 0.15);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(amp).connect(lp).connect(g).connect(this.master);
    o.start(t);
    lfo.start(t);
    o.stop(t + dur + 0.05);
    lfo.stop(t + dur + 0.05);
  }

  /** The crowd goes off: a cheer with cowbells, and an air horn or a chainsaw. `amount` 0..1. */
  crowdCheer(amount = 1) {
    if (!this.ctx) return;
    const a = clamp(amount, 0.2, 1);
    this.noiseBurst(1.2, 1100, 0.12 * a, 'bandpass', 700);
    this.cowbells(3 + Math.round(a * 6), 0.1 * a);
    const r = Math.random();
    if (r < 0.45) this.airHorn(0.08 * a);
    else if (r < 0.8) this.chainsaw(0.06 * a);
    else {
      this.airHorn(0.06 * a);
      this.chainsaw(0.05 * a);
    }
  }

  checkpoint() {
    if (!this.ctx) return;
    this.tone(784, 0.12, 0.18, 'triangle');
    this.tone(1175, 0.2, 0.18, 'triangle', undefined, 0.1);
  }
}
