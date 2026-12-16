import type { RawInput } from './devices';
import type { WorldView as Sim } from '../../sim/view-state';
import type { GameView } from '../render/scene';

type Btn = 'throw' | 'drop' | 'rotate' | 'tilt' | 'jump' | 'shove';

type Mode =
  | { kind: 'idle' }
  | { kind: 'follow'; x: number; z: number } // finger held on the ground
  | { kind: 'goto'; x: number; z: number } // tapped a spot
  | { kind: 'fetch'; item: number; ticks: number }; // tapped an item

const TAP_MS = 300;
const TAP_PX = 14;
const FETCH_TIMEOUT_FRAMES = 60 * 6;

/**
 * Direct touch controls for one player per phone:
 *  - hold / drag a finger on the scene: walk towards it,
 *  - tap the ground: walk there,
 *  - tap an item: walk to it and pick it up,
 *  - buttons on the right edge appear only when they're useful
 *    (THROW / DROP / TURN / TIP while holding; JUMP, and SHOVE near your partner).
 * Output is the same RawInput a keyboard or gamepad produces, so the
 * simulation (and later the network) sees ordinary player input.
 */
export class TouchControls {
  readonly el: HTMLDivElement;
  private side: HTMLDivElement;
  private buttons = new Map<Btn, HTMLDivElement>();
  private held = new Map<number, Btn>(); // pointerId -> button
  private chargeRing: HTMLDivElement;
  private mode: Mode = { kind: 'idle' };
  private world: { id: number; x0: number; y0: number; t0: number; moved: boolean; item: number } | null = null;
  private grabPulse = false;
  active = false;
  onFirstTouch: () => void = () => {};

  constructor(private view: GameView, private getSim: () => Sim, private pid: number, private color: string) {
    const el = document.createElement('div');
    el.id = 'touch';
    el.style.setProperty('--c', color);
    el.innerHTML = `
      <div class="side">
        <div class="tbtn small" data-b="tilt"><span>⤵</span><small>tip</small></div>
        <div class="tbtn small" data-b="rotate"><span>↻</span><small>turn</small></div>
        <div class="tbtn" data-b="drop"><span>DROP</span></div>
        <div class="tbtn" data-b="shove"><span>SHOVE</span></div>
        <div class="tbtn" data-b="jump"><span>JUMP</span></div>
        <div class="tbtn big" data-b="throw"><div class="ring"></div><span>THROW</span><small>hold</small></div>
      </div>
      <div class="touch-hint">Tap or hold to walk · tap things to pick them up</div>`;
    document.body.appendChild(el);
    this.el = el;
    this.side = el.querySelector('.side')!;
    this.chargeRing = el.querySelector('.ring')!;
    el.querySelectorAll<HTMLDivElement>('.tbtn').forEach((b) => this.buttons.set(b.dataset.b as Btn, b));

    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => this.up(e, false));
    el.addEventListener('pointercancel', (e) => this.up(e, true));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') this.activate(); }, { capture: true });
  }

  /** Show the touch UI. fromGesture=false (phones at load) skips the audio unlock, which needs a real touch. */
  activate(fromGesture = true) {
    if (!this.active) {
      this.active = true;
      document.body.classList.add('touch-on');
    }
    if (fromGesture && !this.touched) {
      this.touched = true;
      this.onFirstTouch();
    }
  }
  private touched = false;

  // ---------------------------------------------------------------- gestures

  private down(e: PointerEvent) {
    e.preventDefault();
    this.activate();
    const btn = (e.target as HTMLElement).closest<HTMLDivElement>('.tbtn');
    if (btn) {
      this.held.set(e.pointerId, btn.dataset.b as Btn);
      btn.classList.add('down');
      this.el.setPointerCapture(e.pointerId);
      navigator.vibrate?.(8);
      return;
    }
    if (this.world) return; // one walking finger at a time
    const hit = this.view.pick(e.clientX, e.clientY);
    if (!hit) return;
    this.el.setPointerCapture(e.pointerId);
    this.world = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), moved: false, item: hit.item };
    // Start walking at once so holding a finger down feels immediate.
    this.mode = { kind: 'follow', x: hit.x, z: hit.z };
    this.view.showMarker(hit.x, hit.y, hit.z, this.color, true);
    this.el.classList.add('used');
  }

  private move(e: PointerEvent) {
    const w = this.world;
    if (!w || e.pointerId !== w.id) return;
    e.preventDefault();
    if (Math.hypot(e.clientX - w.x0, e.clientY - w.y0) > TAP_PX) w.moved = true;
    const hit = this.view.pick(e.clientX, e.clientY);
    if (hit && this.mode.kind === 'follow') {
      this.mode = { kind: 'follow', x: hit.x, z: hit.z };
      this.view.showMarker(hit.x, hit.y, hit.z, this.color, true);
    }
  }

  private up(e: PointerEvent, cancelled: boolean) {
    const b = this.held.get(e.pointerId);
    if (b) {
      this.held.delete(e.pointerId);
      if (![...this.held.values()].includes(b)) this.buttons.get(b)?.classList.remove('down');
      if (b === 'drop' && !cancelled) this.grabPulse = true; // grab toggles: a press while holding drops
      return;
    }
    const w = this.world;
    if (!w || e.pointerId !== w.id) return;
    this.world = null;
    const isTap = !cancelled && !w.moved && performance.now() - w.t0 < TAP_MS;
    if (!isTap) {
      this.mode = { kind: 'idle' };
      this.view.hideMarker();
      return;
    }
    const sim = this.getSim();
    const me = sim.players[this.pid];
    if (w.item >= 0 && !me.hold && sim.items[w.item]) {
      this.mode = { kind: 'fetch', item: w.item, ticks: 0 };
      this.view.hideMarker();
    } else if (this.mode.kind === 'follow') {
      this.mode = { kind: 'goto', x: this.mode.x, z: this.mode.z };
      const hit = this.view.pick(e.clientX, e.clientY);
      if (hit) this.view.showMarker(hit.x, hit.y, hit.z, this.color);
    }
  }

  /** Which player this device controls (online guests control player 2). */
  setPlayer(pid: number, color: string) {
    this.pid = pid;
    this.color = color;
    this.el.style.setProperty('--c', color);
    this.reset();
  }

  /** Forget any walk target (e.g. after a restart). */
  reset() {
    this.mode = { kind: 'idle' };
    this.world = null;
    this.view.hideMarker();
  }

  // ---------------------------------------------------------------- output

  /** Current input in camera space (camera looks along -Z), or null before the first touch. */
  read(): RawInput | null {
    if (!this.active) return null;
    const sim = this.getSim();
    const me = sim.players[this.pid];
    const pressed = (b: Btn) => [...this.held.values()].includes(b);
    let tx: number | null = null, tz: number | null = null, stopAt = 0.3;
    let grab = false;

    switch (this.mode.kind) {
      case 'follow':
      case 'goto':
        tx = this.mode.x; tz = this.mode.z;
        break;
      case 'fetch': {
        const it = sim.items[this.mode.item];
        this.mode.ticks++;
        if (!it || me.hold || this.mode.ticks > FETCH_TIMEOUT_FRAMES) { this.mode = { kind: 'idle' }; break; }
        if (me.candidate === it.id) {
          grab = true; // in reach: pick it up
          this.mode = { kind: 'idle' };
          break;
        }
        tx = it.xf.px; tz = it.xf.pz; stopAt = 0;
        break;
      }
    }

    let x = 0, y = 0;
    if (tx !== null && tz !== null) {
      const dx = tx - me.xf.px, dz = tz - me.xf.pz;
      const d = Math.hypot(dx, dz);
      if (d < stopAt) {
        if (this.mode.kind === 'goto') { this.mode = { kind: 'idle' }; this.view.hideMarker(); }
      } else if (d > 0.05) {
        const s = Math.min(1, Math.max(0.35, d / 0.7));
        x = (dx / d) * s;
        y = (-dz / d) * s; // camera space: screen-up is world -Z
      }
    }

    if (this.grabPulse) { grab = true; this.grabPulse = false; }
    return {
      x, y,
      grab,
      jump: pressed('jump'),
      throw: pressed('throw') || pressed('shove'),
      rotate: pressed('rotate'), tilt: pressed('tilt'),
    };
  }

  /** Show only the buttons that make sense right now. */
  update(holding: boolean, charge: number, partnerNear: boolean) {
    if (!this.active) return;
    const show: Record<Btn, boolean> = {
      throw: holding, drop: holding, rotate: holding, tilt: holding,
      jump: !holding, shove: !holding && partnerNear,
    };
    for (const [b, el] of this.buttons) {
      const want = show[b] || [...this.held.values()].includes(b); // never hide a button under a finger
      el.classList.toggle('hidden', !want);
    }
    this.chargeRing.style.setProperty('--p', `${Math.round(charge * 100)}%`);
    this.side.classList.toggle('holding', holding);
  }
}
