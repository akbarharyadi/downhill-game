import { clamp } from '../util/math';

type OneShot = 'land' | 'crash' | 'boost' | 'beep' | 'bump' | 'shove';

/** Extra per-frame inputs for the riding sounds. */
export interface RideSoundInput {
  /** True while the rider pedals (the freehub ticks only when coasting). */
  pedal: boolean;
  /** 0..1: closeness to the start, a checkpoint or the finish (crowd). */
  crowd: number;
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
    for (const name of ['land', 'crash', 'boost', 'beep']) this.loadSample(name);
    this.loadSample('music').then((buf) => {
      if (!buf || !this.ctx) return;
      const s = this.ctx.createBufferSource();
      s.buffer = buf;
      s.loop = true;
      s.connect(this.musicGain);
      s.start();
    });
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
    this.loadSample(name).then((buf) => {
      if (!buf) return;
      voice.src?.stop();
      const s = ctx.createBufferSource();
      s.buffer = buf;
      s.loop = true;
      // Skip encoder padding at both ends; the files are crossfaded at the loop point.
      s.loopStart = Math.min(0.03, buf.duration * 0.01);
      s.loopEnd = buf.duration - Math.min(0.03, buf.duration * 0.01);
      s.connect(filter);
      s.start(0, Math.random() * buf.duration * 0.5);
      voice.src = s;
      voice.sample = true;
    });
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

  checkpoint() {
    if (!this.ctx) return;
    this.tone(784, 0.12, 0.18, 'triangle');
    this.tone(1175, 0.2, 0.18, 'triangle', undefined, 0.1);
  }
}
