import type { WorldView as Sim } from '../../sim/view-state';
import type { GameView } from '../render/scene';
import { PLAYER_STYLE } from '../render/characters';
import { KEY_LABELS, PAD_LABELS, TOUCH_LABELS } from '../input/devices';

/**
 * Minimal HUD: a load counter, a button prompt over whatever each player
 * could grab, a throw-charge bar, and a controls card that fades by itself.
 */
export class Hud {
  private counter: HTMLDivElement;
  private prompts: HTMLDivElement[] = [];
  private bars: HTMLDivElement[] = [];
  private help: HTMLDivElement;
  private helpTimer = 14;
  private toast: HTMLDivElement;
  private toastTimer = 0;
  private lastCounter = '';
  private lastHelpKey = '';

  constructor() {
    const root = document.getElementById('hud')!;
    this.counter = div(root, 'counter');
    for (let i = 0; i < 2; i++) {
      const p = div(root, 'prompt');
      p.style.setProperty('--c', PLAYER_STYLE[i].color);
      this.prompts.push(p);
      const b = div(root, 'charge');
      b.style.setProperty('--c', PLAYER_STYLE[i].color);
      b.appendChild(document.createElement('i'));
      this.bars.push(b);
    }
    this.help = div(root, 'help');
    this.toast = div(root, 'toast');
  }

  showToast(text: string, seconds = 2) {
    this.toast.textContent = text;
    this.toast.style.opacity = '1';
    this.toastTimer = seconds;
  }

  toggleHelp() {
    this.helpTimer = this.helpTimer > 0 ? 0 : 9999;
  }

  /**
   * @param touchActive touch controls drive the local player
   * @param localPid which player this device controls
   * @param online one player per device: show only the local player's prompts
   */
  update(dt: number, sim: Sim, view: GameView, padOwner: (number | null)[], touchActive = false, localPid = 0, online = false) {
    const onlyLocal = touchActive || online;
    const labelsFor = (i: number) =>
      i === localPid && touchActive ? TOUCH_LABELS
      : online ? (padOwner[0] !== null ? PAD_LABELS : KEY_LABELS[0])
      : padOwner[i] !== null ? PAD_LABELS : KEY_LABELS[i];
    const inVan = sim.itemsInVan();
    const counter = `<span>In the van</span><b>${inVan} / ${sim.items.length}</b>`;
    if (counter !== this.lastCounter) {
      this.lastCounter = counter;
      this.counter.innerHTML = counter;
      this.counter.classList.toggle('full', inVan === sim.items.length);
      this.counter.classList.remove('bump');
      void this.counter.offsetWidth; // restart the CSS bump animation
      this.counter.classList.add('bump');
    }

    sim.players.forEach((p, i) => {
      const labels = labelsFor(i);
      const prompt = this.prompts[i];
      if (p.candidate >= 0) {
        const it = sim.items[p.candidate];
        const s = view.toScreen(it.xf.px, it.xf.py + it.maxDim * 0.45 + 0.3, it.xf.pz);
        const two = it.def.carry === 'two' ? ' <em>2P</em>' : '';
        prompt.innerHTML = `<kbd>${labels.grab}</kbd> ${it.def.name}${two}`;
        // Offset the two players' prompts so they don't overlap on one item.
        prompt.style.transform = `translate(${s.x}px, ${s.y - (i === 1 && sim.players[0].candidate === p.candidate ? 26 : 0)}px) translate(-50%, -100%)`;
        prompt.style.opacity = s.visible && !(onlyLocal && i !== localPid) ? '1' : '0';
      } else {
        prompt.style.opacity = '0';
      }
      const bar = this.bars[i];
      if (p.charging && p.charge > 0.02) {
        const s = view.toScreen(p.xf.px, p.xf.py + 1.1, p.xf.pz);
        bar.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
        bar.style.opacity = '1';
        (bar.firstChild as HTMLElement).style.width = `${Math.round(p.charge * 100)}%`;
      } else {
        bar.style.opacity = '0';
      }
    });

    this.helpTimer -= dt;
    this.help.style.opacity = this.helpTimer > 0 ? '1' : '0';
    const helpKey = padOwner.join(',') + touchActive + localPid + online;
    if (helpKey === this.lastHelpKey) { this.tickToast(dt); return; }
    this.lastHelpKey = helpKey;
    this.help.innerHTML = (online ? [localPid] : [0, 1])
      .map((i) => {
        const l = labelsFor(i);
        const s = PLAYER_STYLE[i];
        return `<div class="card" style="--c:${s.color}"><b>${s.label} ${s.name}</b>
          <span><kbd>${l.move}</kbd> move</span><span><kbd>${l.jump}</kbd> jump</span>
          <span><kbd>${l.grab}</kbd> grab / drop</span><span><kbd>${l.throw}</kbd> hold: throw</span>
          <span><kbd>${l.rotate}</kbd> turn <kbd>${l.tilt}</kbd> tip</span></div>`;
      })
      .join('') + (touchActive
        ? `<div class="goal">Get everything in the van! Heavy things need two.</div>`
        : `<div class="goal">Get everything in the van! Heavy things need two. <kbd>H</kbd> help · <kbd>Backspace</kbd> restart</div>`);
    this.tickToast(dt);
  }

  private tickToast(dt: number) {
    this.toastTimer -= dt;
    if (this.toastTimer <= 0) this.toast.style.opacity = '0';
  }
}

function div(parent: HTMLElement, cls: string) {
  const d = document.createElement('div');
  d.className = cls;
  parent.appendChild(d);
  return d;
}
