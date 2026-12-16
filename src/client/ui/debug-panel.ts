import { TUNING, TUNING_DEFAULTS } from '../../config/tuning';

/**
 * Live tuning panel (backtick to toggle). Lists every number in TUNING;
 * edits apply immediately. "Copy JSON" puts the current values on the clipboard
 * so good settings can be pasted back into src/config/tuning.ts.
 */
export class DebugPanel {
  readonly el: HTMLDivElement;
  private stats: HTMLDivElement;
  private inputs: { group: string; key: string; input: HTMLInputElement }[] = [];

  constructor(onRestart: () => void) {
    const el = document.createElement('div');
    el.id = 'debug';
    el.innerHTML = `<div class="dbg-head"><b>Tuning</b> <span class="dbg-hint">(\` to close)</span></div>`;
    this.stats = document.createElement('div');
    this.stats.className = 'dbg-stats';
    el.appendChild(this.stats);
    const buttons = document.createElement('div');
    buttons.className = 'dbg-buttons';
    const mk = (label: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = fn;
      buttons.appendChild(b);
    };
    mk('Restart', onRestart);
    mk('Reset values', () => this.reset());
    mk('Copy JSON', () => navigator.clipboard?.writeText(JSON.stringify(TUNING, null, 2)));
    el.appendChild(buttons);

    const tun = TUNING as unknown as Record<string, Record<string, number>>;
    for (const group of Object.keys(tun)) {
      const det = document.createElement('details');
      if (group === 'player' || group === 'grab') det.open = true;
      det.innerHTML = `<summary>${group}</summary>`;
      for (const key of Object.keys(tun[group])) {
        const v = tun[group][key];
        if (typeof v !== 'number') continue;
        const row = document.createElement('label');
        row.className = 'dbg-row';
        const input = document.createElement('input');
        input.type = 'number';
        input.value = String(v);
        input.step = String(stepFor(v));
        input.oninput = () => {
          const n = parseFloat(input.value);
          if (isFinite(n)) tun[group][key] = n;
        };
        row.append(key, input);
        det.appendChild(row);
        this.inputs.push({ group, key, input });
      }
      el.appendChild(det);
    }
    el.style.display = 'none';
    document.body.appendChild(el);
    this.el = el;
  }

  get open() { return this.el.style.display !== 'none'; }
  toggle() { this.el.style.display = this.open ? 'none' : 'block'; }

  private reset() {
    const tun = TUNING as unknown as Record<string, Record<string, number>>;
    const def = TUNING_DEFAULTS as unknown as Record<string, Record<string, number>>;
    for (const { group, key, input } of this.inputs) {
      tun[group][key] = def[group][key];
      input.value = String(def[group][key]);
    }
  }

  setStats(text: string) {
    if (this.open) this.stats.textContent = text;
  }
}

function stepFor(v: number) {
  const a = Math.abs(v);
  if (a >= 1000) return 50;
  if (a >= 50) return 1;
  if (a >= 5) return 0.1;
  if (a >= 0.5) return 0.05;
  return 0.01;
}
