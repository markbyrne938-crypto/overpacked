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
  /** Something just broke a bit more: a splintery crack. s 0..1. */
  crack(s: number) {
    this.burst(2600, 2.5, 0.05 + s * 0.05, 0.25 + s * 0.35, 'bandpass', 5200);
    this.tone('square', 900, 220, 0.07, 0.06 + s * 0.06);
  }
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

  /** The van's own horn: two flat tones at once, as long as you hold it (one blast per press here). */
  honk() {
    this.tone('square', 392, 386, 0.32, 0.09);
    this.tone('square', 494, 488, 0.32, 0.08);
  }

  /** Someone fell out of the van: a falling "waaah". */
  waah() {
    this.tone('triangle', 620, 180, 0.6, 0.12);
  }

  private eng: { osc: OscillatorNode; sub: OscillatorNode; filter: BiquadFilterNode; gain: GainNode; squeal: GainNode; sq: AudioBufferSourceNode } | null = null;

  /**
   * Engine hum and tyre squeal, updated every frame while driving.
   * speed01: 0..1 of top speed; throttle -1..1; slip 0..1. Fake gear changes
   * make the pitch climb and drop like a real van labouring along.
   */
  engine(speed01: number, throttle: number, slip: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise) return;
    if (!this.eng) {
      const osc = ctx.createOscillator(); osc.type = 'sawtooth';
      const sub = ctx.createOscillator(); sub.type = 'square';
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.Q.value = 2;
      const gain = ctx.createGain(); gain.gain.value = 0;
      osc.connect(filter); sub.connect(filter); filter.connect(gain).connect(this.master);
      const sq = ctx.createBufferSource(); sq.buffer = this.noise; sq.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1900; bp.Q.value = 6;
      const squeal = ctx.createGain(); squeal.gain.value = 0;
      sq.connect(bp).connect(squeal).connect(this.master);
      osc.start(); sub.start(); sq.start();
      this.eng = { osc, sub, filter, gain, squeal, sq };
    }
    const e = this.eng, t = ctx.currentTime;
    const s = Math.max(0, Math.min(1, speed01));
    const gears = 3.3;
    const gear = Math.min(3, Math.floor(s * gears));
    const within = s * gears - gear;
    const push = Math.max(0, Math.abs(throttle));
    const f = 42 + within * 62 + gear * 9 + push * 10;
    e.osc.frequency.setTargetAtTime(f, t, 0.06);
    e.sub.frequency.setTargetAtTime(f / 2, t, 0.06);
    e.filter.frequency.setTargetAtTime(260 + push * 700 + s * 500, t, 0.08);
    e.gain.gain.setTargetAtTime(0.045 + push * 0.05 + s * 0.02, t, 0.1);
    e.squeal.gain.setTargetAtTime(Math.max(0, slip - 0.25) * 0.09, t, 0.05);
  }

  /** Engine off (leaving the test track). */
  engineOff() {
    if (!this.eng || !this.ctx) return;
    const e = this.eng;
    e.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
    e.squeal.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
  }

  /** Everything packed: a little rising arpeggio. */
  fanfare() {
    [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => this.tone('square', f, f, 0.16, 0.12), i * 110));
  }
}
