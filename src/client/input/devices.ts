import { emptyInput, type PlayerInput } from '../../sim/input';

/**
 * Turns keyboards and gamepads into one PlayerInput per player.
 * Both keyboard layouts are always live (two people can share one keyboard).
 * Gamepads: with two pads, pad 1 -> P1 and pad 2 -> P2; with one pad, it drives
 * P2 so the other player can use WASD. Movement comes out in camera space
 * (x = screen right, y = screen up) and is converted to world space by the caller.
 */
interface KeySet {
  up: string; down: string; left: string; right: string;
  jump: string[]; grab: string[]; throw: string[]; rotate: string[]; tilt: string[]; brace: string[];
}

export const KEYSETS: KeySet[] = [
  { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', jump: ['Space'], grab: ['KeyR'], throw: ['KeyF'], rotate: ['KeyQ'], tilt: ['KeyE'], brace: ['KeyC'] },
  {
    up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    jump: ['ShiftRight', 'Numpad0'], grab: ['Period', 'Numpad1'], throw: ['Slash', 'Numpad2'],
    rotate: ['Comma', 'Numpad4'], tilt: ['Semicolon', 'Numpad5'], brace: ['Quote', 'Numpad3'],
  },
];

export const KEY_LABELS = [
  { move: 'WASD', jump: 'Space', grab: 'R', throw: 'F', rotate: 'Q', tilt: 'E' },
  { move: 'Arrows', jump: 'R-Shift', grab: '.', throw: '/', rotate: ',', tilt: ';' },
];
export const PAD_LABELS = { move: 'Stick', jump: 'A', grab: 'X', throw: 'B', rotate: 'LB', tilt: 'RB' };
export const TOUCH_LABELS = { move: 'Drag', jump: 'JUMP', grab: '✋', throw: 'THROW', rotate: '↻', tilt: '⤵' };

export interface RawInput {
  x: number; // camera-space right
  y: number; // camera-space forward (screen up)
  jump: boolean; grab: boolean; throw: boolean; rotate: boolean; tilt: boolean;
  /** Riding in the van: plant your feet and hold on. */
  brace: boolean;
}

export class Devices {
  private down = new Set<string>();
  /** On-screen touch controls; they drive player 1 on this device. */
  touch: { read(): RawInput | null; active: boolean } | null = null;
  /** Fired once per key press for menu-type keys (restart, debug panel). */
  onCommand: (cmd: 'restart' | 'debug' | 'help') => void = () => {};
  padOwner: (number | null)[] = [null, null]; // gamepad index per player
  /** Online: this device controls one player, so the first pad drives it. */
  singlePlayer = false;
  /** First user gesture (needed to start Web Audio). */
  onFirstGesture: () => void = () => {};
  private gestured = false;
  private padPrevStart: boolean[] = [];

  constructor() {
    const gameKeys = new Set(KEYSETS.flatMap((k) => [k.up, k.down, k.left, k.right, ...k.jump, ...k.grab, ...k.throw, ...k.rotate, ...k.tilt, ...k.brace]));
    window.addEventListener('keydown', (e) => {
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA')) return;
      this.gesture();
      if (gameKeys.has(e.code)) e.preventDefault();
      if (!e.repeat) {
        if (e.code === 'Backspace') { e.preventDefault(); this.onCommand('restart'); }
        if (e.code === 'Backquote') this.onCommand('debug');
        if (e.code === 'KeyH') this.onCommand('help');
      }
      this.down.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('blur', () => this.down.clear());
    window.addEventListener('pointerdown', () => this.gesture());
  }

  private gesture() {
    if (!this.gestured) { this.gestured = true; this.onFirstGesture(); }
  }

  private any(codes: string[]) {
    return codes.some((c) => this.down.has(c));
  }

  private keyboard(i: number): RawInput {
    const k = KEYSETS[i];
    return {
      x: (this.down.has(k.right) ? 1 : 0) - (this.down.has(k.left) ? 1 : 0),
      y: (this.down.has(k.up) ? 1 : 0) - (this.down.has(k.down) ? 1 : 0),
      jump: this.any(k.jump), grab: this.any(k.grab), throw: this.any(k.throw),
      rotate: this.any(k.rotate), tilt: this.any(k.tilt), brace: this.any(k.brace),
    };
  }

  /** Assign connected pads to players (see class comment). */
  private assignPads(pads: (Gamepad | null)[]) {
    const connected = pads.filter((p): p is Gamepad => !!p && p.connected).map((p) => p.index);
    if (connected.length >= 2) this.padOwner = [connected[0], connected[1]];
    else if (connected.length === 1) this.padOwner = this.singlePlayer ? [connected[0], null] : [null, connected[0]];
    else this.padOwner = [null, null];
  }

  private pad(p: Gamepad): RawInput {
    const dead = (v: number) => (Math.abs(v) < 0.18 ? 0 : (v - Math.sign(v) * 0.18) / 0.82);
    const b = (i: number) => !!p.buttons[i]?.pressed;
    let x = dead(p.axes[0] ?? 0), y = -dead(p.axes[1] ?? 0);
    // D-pad as an alternative
    if (b(14)) x = -1; if (b(15)) x = 1; if (b(12)) y = 1; if (b(13)) y = -1;
    return { x, y, jump: b(0), grab: b(2), throw: b(1) || b(7), rotate: b(4), tilt: b(5), brace: b(3) || b(6) };
  }

  /** Read devices and produce camera-space input for both players. */
  poll(): RawInput[] {
    const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()) : [];
    this.assignPads(pads);
    const out: RawInput[] = [this.keyboard(0), this.keyboard(1)];
    const t = this.touch?.read();
    if (t) out[0] = mergeRaw(out[0], t);
    for (let i = 0; i < 2; i++) {
      const idx = this.padOwner[i];
      const p = idx !== null ? pads[idx] : null;
      if (!p) continue;
      const g = this.pad(p);
      if (g.x || g.y || g.jump || g.grab || g.throw || g.rotate || g.tilt || g.brace) this.gesture();
      out[i] = mergeRaw(out[i], g);
      const start = !!p.buttons[9]?.pressed;
      if (start && !this.padPrevStart[idx!]) this.onCommand('restart');
      this.padPrevStart[idx!] = start;
    }
    return out;
  }
}

function mergeRaw(a: RawInput, b: RawInput): RawInput {
  const useB = Math.hypot(b.x, b.y) > Math.hypot(a.x, a.y);
  return {
    x: useB ? b.x : a.x, y: useB ? b.y : a.y,
    jump: a.jump || b.jump, grab: a.grab || b.grab, throw: a.throw || b.throw,
    rotate: a.rotate || b.rotate, tilt: a.tilt || b.tilt, brace: a.brace || b.brace,
  };
}

/** Camera-space stick to world-space PlayerInput, given the camera's yaw. */
export function toWorld(raw: RawInput, camYaw: number): PlayerInput {
  // Camera looks along -Z when yaw = 0: screen-up = -Z, screen-right = +X.
  const c = Math.cos(camYaw), s = Math.sin(camYaw);
  const fx = -s, fz = -c; // forward on the ground
  const rx = c, rz = -s; // right
  return {
    ...emptyInput(),
    moveX: raw.x * rx + raw.y * fx,
    moveZ: raw.x * rz + raw.y * fz,
    jump: raw.jump, grab: raw.grab, throw: raw.throw, rotate: raw.rotate, tilt: raw.tilt, brace: raw.brace,
  };
}
