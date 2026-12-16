/**
 * All sounds are synthesised with Web Audio: no audio files.
 * Milestone 1 has the basics (thuds, grabs, throws, jumps). Milestone 3 adds the rest.
 */
export class Synth {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private lastThud = 0;
  volume = 0.6;

  /** Call from a user gesture (tap/key). Safe to call repeatedly. */
  start() {
    if (this.ctx) { this.resume(); return; }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);
    const len = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  resume() {
    if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  private env(gain: GainNode, t: number, peak: number, attack: number, decay: number) {
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, peak: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    this.env(g, t, peak, 0.005, dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private burst(freq: number, q: number, dur: number, peak: number, type: BiquadFilterType = 'lowpass', sweepTo?: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    this.env(g, t, peak, 0.004, dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.05);
  }

  /** Impact thud; strength 0..1. Rate-limited so piles don't roar. */
  thud(strength: number) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (now - this.lastThud < 0.04) return;
    this.lastThud = now;
    const s = Math.min(1, strength);
    this.tone('sine', 110 + 60 * (1 - s), 40, 0.12 + s * 0.15, 0.25 + s * 0.6);
    this.burst(500 + s * 900, 0.7, 0.08 + s * 0.12, 0.15 + s * 0.4);
  }

  grab() { this.tone('triangle', 330, 520, 0.08, 0.18); }
  drop() { this.tone('triangle', 420, 260, 0.08, 0.14); }
  jump() { this.tone('square', 220, 520, 0.12, 0.06); }
  land(s: number) { this.thud(0.2 + s * 0.4); }
  throwWhoosh(power: number) { this.burst(400, 1.2, 0.25 + power * 0.15, 0.25 + power * 0.3, 'bandpass', 2400); }
  shove() { this.tone('square', 180, 90, 0.1, 0.1); this.burst(800, 1, 0.08, 0.2); }
  strain() { this.tone('sawtooth', 140, 95, 0.12, 0.05); }
  pop() { this.tone('sine', 700, 1200, 0.06, 0.15); }

  // ---------------------------------------------------------------- round cues

  /** Countdown pip; high=true for the last one ("GO!"). */
  beep(high = false) {
    this.tone('square', high ? 1320 : 660, high ? 1320 : 660, high ? 0.35 : 0.12, 0.14);
  }

  /** Last-ten-seconds tick. */
  tick(urgent: boolean) {
    this.tone('triangle', urgent ? 1500 : 1100, urgent ? 1400 : 1000, 0.05, urgent ? 0.22 : 0.12);
  }

  /** Time's up: a descending van horn. */
  horn() {
    this.tone('sawtooth', 330, 300, 0.25, 0.18);
    setTimeout(() => this.tone('sawtooth', 262, 220, 0.5, 0.18), 260);
  }

  /** Everything packed: a little rising arpeggio. */
  fanfare() {
    [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => this.tone('square', f, f, 0.16, 0.12), i * 110));
  }
}
