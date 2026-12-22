import { clamp } from '../util/math';

type OneShot = 'land' | 'crash' | 'boost' | 'beep';

/**
 * WebAudio sound: synthesised wind, tyres and one-shots. A sound file from the
 * asset manifest (downloaded during loading) replaces the synth for that sound.
 */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private tyreGain!: GainNode;
  private tyreFilter!: BiquadFilterNode;
  private noise!: AudioBuffer;
  private samples = new Map<string, AudioBuffer>();
  private muted = false;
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
    this.master.gain.value = this.muted ? 0 : 0.7;
    this.master.connect(ctx.destination);

    // Two seconds of white noise, shared by all noise voices.
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    this.loop('wind', this.windFilter);
    this.windFilter.connect(this.windGain).connect(this.master);

    this.tyreFilter = ctx.createBiquadFilter();
    this.tyreFilter.type = 'lowpass';
    this.tyreGain = ctx.createGain();
    this.tyreGain.gain.value = 0;
    this.loop('tyres', this.tyreFilter);
    this.tyreFilter.connect(this.tyreGain).connect(this.master);

    for (const name of ['land', 'crash', 'boost', 'beep', 'music']) this.loadSample(name);
  }

  private loop(name: string, dest: AudioNode) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.connect(dest);
    src.start();
    // Swap to the sample if one is configured.
    this.loadSample(name).then((buf) => {
      if (!buf) return;
      src.stop();
      const s2 = ctx.createBufferSource();
      s2.buffer = buf;
      s2.loop = true;
      s2.connect(dest);
      s2.start();
    });
  }

  private async loadSample(name: string): Promise<AudioBuffer | null> {
    const data = this.soundData(name);
    if (!data || !this.ctx) return null;
    try {
      const buf = await this.ctx.decodeAudioData(data);
      this.samples.set(name, buf);
      if (name === 'music') {
        const s = this.ctx.createBufferSource();
        s.buffer = buf;
        s.loop = true;
        const g = this.ctx.createGain();
        g.gain.value = 0.35;
        s.connect(g).connect(this.master);
        s.start();
      }
      return buf;
    } catch {
      return null;
    }
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.7, this.ctx.currentTime, 0.05);
  }

  /** Continuous sounds, call every frame. */
  update(speed: number, grounded: boolean, onTrack: boolean, boosting: boolean, active: boolean) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const v = active ? speed : 0;
    this.windGain.gain.setTargetAtTime(clamp(v / 30, 0, 1) ** 2 * 0.5 + (active ? 0.02 : 0.015), t, 0.1);
    this.windFilter.frequency.setTargetAtTime(300 + v * 45, t, 0.1);
    const tyre = grounded && active ? clamp(v / 25, 0, 1) * (onTrack ? 0.35 : 0.6) : 0;
    this.tyreGain.gain.setTargetAtTime(tyre, t, 0.05);
    this.tyreFilter.frequency.setTargetAtTime(onTrack ? 250 + v * 18 : 500 + v * 30, t, 0.05);
    if (boosting && !this.boostWas) this.play('boost');
    this.boostWas = boosting;
  }

  private sample(name: string, gain = 1): boolean {
    const buf = this.samples.get(name);
    if (!buf || !this.ctx) return false;
    const s = this.ctx.createBufferSource();
    s.buffer = buf;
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
      case 'land':
        if (this.sample('land', clamp(amount, 0.2, 1))) return;
        this.tone(130, 0.18, 0.5 * clamp(amount, 0.2, 1), 'sine', 40);
        this.noiseBurst(0.16, 900, 0.35 * clamp(amount, 0.2, 1));
        break;
      case 'crash':
        if (this.sample('crash')) return;
        this.noiseBurst(0.7, 2500, 0.6, 'lowpass', 200);
        this.tone(90, 0.35, 0.6, 'sine', 30);
        this.tone(420, 0.12, 0.15, 'square', 300, 0.05);
        this.tone(610, 0.1, 0.1, 'square', 500, 0.16);
        break;
      case 'boost':
        if (this.sample('boost')) return;
        this.noiseBurst(0.6, 400, 0.35, 'bandpass', 3000);
        break;
      case 'beep':
        if (this.sample('beep', amount > 1 ? 1 : 0.7)) return;
        this.tone(amount > 1 ? 988 : 659, amount > 1 ? 0.6 : 0.18, 0.25, 'square');
        break;
    }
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
