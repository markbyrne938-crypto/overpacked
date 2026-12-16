import type { RawInput } from './devices';
import type { WorldView as Sim } from '../../sim/view-state';
import type { GameView } from '../render/scene';

type Btn = 'grab' | 'throw' | 'drop' | 'rotate' | 'tilt' | 'jump' | 'shove';

const TAP_MS = 300;
const TAP_PX = 12;
const STICK_R = 52; // px the knob can travel from the centre
const DEAD = 0.12; // ignore tiny thumb wobble
const FETCH_TIMEOUT_FRAMES = 60 * 6;

/**
 * Touch controls for one player per phone:
 *  - a floating joystick: put a thumb down anywhere on the scene and drag
 *    (it rests, faded, in the bottom-left corner as a reminder),
 *  - a big PICK UP button that appears, named, when something is in reach,
 *  - tap an item to walk over and pick it up automatically,
 *  - while carrying: THROW (hold to charge), DROP, TURN and TIP,
 *  - JUMP, and SHOVE when your partner is close.
 * Output is the same RawInput a keyboard or gamepad produces, so the
 * simulation (and the network) sees ordinary player input.
 */
export class TouchControls {
  readonly el: HTMLDivElement;
  private side: HTMLDivElement;
  private buttons = new Map<Btn, HTMLDivElement>();
  private held = new Map<number, Btn>(); // pointerId -> button
  private chargeRing: HTMLDivElement;
  private grabLabel: HTMLElement;
  private grabSub: HTMLElement;
  private base: HTMLDivElement;
  private knob: HTMLDivElement;
  private stick: { id: number; bx: number; by: number; x0: number; y0: number; t0: number; moved: boolean; item: number; vx: number; vy: number } | null = null;
  private fetch: { item: number; frames: number } | null = null;
  private grabPulse = false;
  private lastGrabKey = '';
  active = false;
  onFirstTouch: () => void = () => {};

  constructor(private view: GameView, private getSim: () => Sim, private pid: number, private color: string) {
    const el = document.createElement('div');
    el.id = 'touch';
    el.style.setProperty('--c', color);
    el.innerHTML = `
      <div class="stick ghost"><div class="knob"></div></div>
      <div class="side">
        <div class="tbtn small" data-b="tilt"><span>⤵</span><small>tip</small></div>
        <div class="tbtn small" data-b="rotate"><span>↻</span><small>turn</small></div>
        <div class="tbtn" data-b="shove"><span>SHOVE</span></div>
        <div class="tbtn" data-b="drop"><span>DROP</span></div>
        <div class="tbtn" data-b="jump"><span>JUMP</span></div>
        <div class="tbtn big grab" data-b="grab"><span>PICK UP</span><small></small></div>
        <div class="tbtn big" data-b="throw"><div class="ring"></div><span>THROW</span><small>hold</small></div>
      </div>
      <div class="touch-hint">Drag to move · tap a thing to fetch it</div>`;
    document.body.appendChild(el);
    this.el = el;
    this.side = el.querySelector('.side')!;
    this.chargeRing = el.querySelector('.ring')!;
    this.base = el.querySelector('.stick')!;
    this.knob = el.querySelector('.knob')!;
    const grabBtn = el.querySelector<HTMLDivElement>('.tbtn.grab')!;
    this.grabLabel = grabBtn.querySelector('span')!;
    this.grabSub = grabBtn.querySelector('small')!;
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
      const b = btn.dataset.b as Btn;
      this.held.set(e.pointerId, b);
      btn.classList.add('down');
      this.el.setPointerCapture(e.pointerId);
      if (b === 'grab') { this.grabPulse = true; this.fetch = null; }
      navigator.vibrate?.(8);
      return;
    }
    if (this.stick) return; // one joystick thumb at a time
    this.el.setPointerCapture(e.pointerId);
    const hit = this.view.pick(e.clientX, e.clientY);
    this.stick = {
      id: e.pointerId, bx: e.clientX, by: e.clientY, x0: e.clientX, y0: e.clientY,
      t0: performance.now(), moved: false, item: hit ? hit.item : -1, vx: 0, vy: 0,
    };
    this.placeStick(e.clientX, e.clientY, 0, 0);
    this.base.classList.remove('ghost');
    this.el.classList.add('used');
  }

  private move(e: PointerEvent) {
    const s = this.stick;
    if (!s || e.pointerId !== s.id) return;
    e.preventDefault();
    if (Math.hypot(e.clientX - s.x0, e.clientY - s.y0) > TAP_PX) { s.moved = true; this.fetch = null; }
    let dx = e.clientX - s.bx, dy = e.clientY - s.by;
    const d = Math.hypot(dx, dy);
    if (d > STICK_R) {
      // Drag the base along behind the thumb so it never runs out of travel.
      s.bx += (dx / d) * (d - STICK_R);
      s.by += (dy / d) * (d - STICK_R);
      dx = e.clientX - s.bx; dy = e.clientY - s.by;
    }
    s.vx = dx / STICK_R;
    s.vy = dy / STICK_R;
    this.placeStick(s.bx, s.by, dx, dy);
  }

  private up(e: PointerEvent, cancelled: boolean) {
    const b = this.held.get(e.pointerId);
    if (b) {
      this.held.delete(e.pointerId);
      if (![...this.held.values()].includes(b)) this.buttons.get(b)?.classList.remove('down');
      if (b === 'drop' && !cancelled) this.grabPulse = true; // grab toggles: a press while holding drops
      return;
    }
    const s = this.stick;
    if (!s || e.pointerId !== s.id) return;
    this.stick = null;
    this.restStick();
    const isTap = !cancelled && !s.moved && performance.now() - s.t0 < TAP_MS;
    const sim = this.getSim();
    if (isTap && s.item >= 0 && !sim.players[this.pid].hold && sim.items[s.item]) {
      this.fetch = { item: s.item, frames: 0 };
      const it = sim.items[s.item];
      this.view.showMarker(it.xf.px, 0, it.xf.pz, this.color);
    }
  }

  private placeStick(x: number, y: number, kx: number, ky: number) {
    this.base.style.left = `${x}px`;
    this.base.style.top = `${y}px`;
    this.base.style.bottom = 'auto';
    this.knob.style.transform = `translate(${kx}px, ${ky}px)`;
  }

  /** Back to the faded resting spot in the bottom-left corner. */
  private restStick() {
    this.base.classList.add('ghost');
    this.base.style.left = '';
    this.base.style.top = '';
    this.base.style.bottom = '';
    this.knob.style.transform = '';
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
    this.fetch = null;
    this.view.hideMarker();
  }

  // ---------------------------------------------------------------- output

  /** Current input in camera space (camera looks along -Z), or null before the first touch. */
  read(): RawInput | null {
    if (!this.active) return null;
    const sim = this.getSim();
    const me = sim.players[this.pid];
    const pressed = (b: Btn) => [...this.held.values()].includes(b);
    let x = 0, y = 0;
    let grab = false;

    const s = this.stick;
    if (s) {
      const m = Math.hypot(s.vx, s.vy);
      if (m > DEAD) {
        const k = Math.min(1, (m - DEAD) / (1 - DEAD)) / m;
        x = s.vx * k;
        y = -s.vy * k; // screen-up is forward
      }
    } else if (this.fetch) {
      // Tapped an item: walk to it and pick it up.
      const f = this.fetch;
      const it = sim.items[f.item];
      f.frames++;
      if (!it || me.hold || f.frames > FETCH_TIMEOUT_FRAMES) {
        this.fetch = null;
        this.view.hideMarker();
      } else if (me.candidate === it.id) {
        grab = true;
        this.fetch = null;
        this.view.hideMarker();
      } else {
        const dx = it.xf.px - me.xf.px, dz = it.xf.pz - me.xf.pz;
        const d = Math.hypot(dx, dz) || 1;
        const sp = Math.min(1, Math.max(0.4, d / 0.7));
        x = (dx / d) * sp;
        y = (-dz / d) * sp;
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
    const sim = this.getSim();
    const me = sim.players[this.pid];
    const cand = !holding && me.candidate >= 0 ? sim.items[me.candidate] : null;
    const show: Record<Btn, boolean> = {
      grab: !!cand,
      throw: holding, drop: holding, rotate: holding, tilt: holding,
      jump: !holding, shove: !holding && partnerNear,
    };
    for (const [b, el] of this.buttons) {
      const want = show[b] || [...this.held.values()].includes(b); // never hide a button under a finger
      el.classList.toggle('hidden', !want);
    }

    // Name what the PICK UP button will grab; heavy things say they need two.
    const two = cand?.def.carry === 'two';
    const partnerOn = two && cand!.holders.length > 0;
    const key = cand ? `${cand.id}|${partnerOn}` : '';
    if (key !== this.lastGrabKey) {
      this.lastGrabKey = key;
      if (cand) {
        this.grabLabel.textContent = two ? 'LIFT' : 'PICK UP';
        this.grabSub.textContent = two ? (partnerOn ? `${cand.def.name} · now!` : `${cand.def.name} · needs 2`) : cand.def.name;
        const btn = this.buttons.get('grab')!;
        btn.classList.toggle('team', partnerOn);
        btn.classList.remove('pop');
        void btn.offsetWidth; // restart the pop animation
        btn.classList.add('pop');
      }
    }

    this.chargeRing.style.setProperty('--p', `${Math.round(charge * 100)}%`);
    this.side.classList.toggle('holding', holding);
  }
}
