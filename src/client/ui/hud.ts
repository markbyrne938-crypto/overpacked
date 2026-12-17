import type { WorldView as Sim } from '../../sim/view-state';
import type { GameView } from '../render/scene';
import { PLAYER_STYLE } from '../render/characters';
import { TUNING } from '../../config/tuning';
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
  private count: HTMLDivElement;
  private clock: HTMLDivElement;
  private big: HTMLDivElement;
  private result: HTMLDivElement;
  private lastPhase = '';
  private lastSecond = -1;
  private bigTimer = 0;
  private bubble: HTMLDivElement;
  private bubblePid = 1;
  private bubbleTimer = 0;
  /** "Play again" on the end-of-round card. */
  onPlayAgain: () => void = () => {};
  /** Sound cues for the round clock. */
  onCue: (cue: 'count' | 'go' | 'tick' | 'urgent' | 'horn' | 'fanfare') => void = () => {};

  constructor() {
    const root = document.getElementById('hud')!;
    this.counter = div(root, 'counter');
    this.count = div(this.counter, 'cnt');
    this.clock = div(this.counter, 'clock');
    this.big = div(root, 'bigmsg');
    this.bubble = div(root, 'bubble');
    // The result card takes taps, so it sits above the touch layer, outside #hud.
    this.result = div(document.body, 'result hidden');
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

  /** A speech bubble over a player (the solo helper's running commentary). */
  speak(pid: number, text: string, seconds = 2.6) {
    if (!text) return;
    this.bubblePid = pid;
    this.bubble.textContent = text;
    this.bubble.style.setProperty('--c', PLAYER_STYLE[pid].color);
    this.bubbleTimer = seconds;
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
      this.count.innerHTML = counter;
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

    this.updateRound(dt, sim);

    this.bubbleTimer -= dt;
    const bp = sim.players[this.bubblePid];
    if (this.bubbleTimer > 0 && bp && sim.round.phase !== 'over') {
      const s = view.toScreen(bp.xf.px, bp.xf.py + 1.25, bp.xf.pz);
      this.bubble.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
      this.bubble.style.opacity = s.visible ? '1' : '0';
    } else {
      this.bubble.style.opacity = '0';
    }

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

  private updateRound(dt: number, sim: Sim) {
    const r = sim.round;
    const secs = Math.ceil(r.ticksLeft / 60);
    const phaseChanged = r.phase !== this.lastPhase;
    const secondChanged = secs !== this.lastSecond;
    this.lastPhase = r.phase;
    this.lastSecond = secs;

    // Clock under the van counter.
    this.clock.style.display = r.phase === 'free' ? 'none' : '';
    if (phaseChanged || secondChanged) {
      const shown = r.phase === 'countdown' ? Math.round((TUNING.round.packTime)) : secs;
      this.clock.textContent = `⏱ ${Math.floor(shown / 60)}:${String(shown % 60).padStart(2, '0')}`;
      const hurry = r.phase === 'pack' && secs <= 10;
      this.clock.classList.toggle('hurry', hurry);
      if (hurry && secondChanged) {
        this.clock.classList.remove('tick');
        void this.clock.offsetWidth;
        this.clock.classList.add('tick');
      }
    }

    // Big centre message: 3, 2, 1, GO!
    if (r.phase === 'countdown' && (phaseChanged || secondChanged)) {
      this.flashBig(String(secs), 1.2);
      this.onCue('count');
    } else if (r.phase === 'pack' && phaseChanged) {
      this.flashBig('GO!', 0.9);
      this.onCue('go');
    } else if (r.phase === 'pack' && secondChanged && secs <= 10 && secs > 0) {
      this.onCue(secs <= 5 ? 'urgent' : 'tick');
    }
    this.bigTimer -= dt;
    if (this.bigTimer <= 0) this.big.classList.remove('show');

    // End-of-round card.
    if (phaseChanged) {
      if (r.phase === 'over') {
        const total = sim.items.length;
        const left = Math.ceil(r.ticksLeft / 60);
        const quip = r.score === total ? 'Perfect load!'
          : r.score === 0 ? 'Did anyone… move?'
          : r.score >= total / 2 ? 'Not bad. The rest can walk.' : 'The van looks a bit empty.';
        this.result.innerHTML = `
          <div class="result-card">
            <h2>${r.allPacked ? 'All packed!' : 'Time’s up!'}</h2>
            <div class="score"><b>${r.score}</b> / ${total}</div>
            <p>in the van${r.allPacked ? ` with ${left}s to spare` : ''}</p>
            <p class="quip">${quip}</p>
            <button>Play again</button>
          </div>`;
        this.result.querySelector('button')!.addEventListener('click', () => this.onPlayAgain());
        this.result.classList.remove('hidden');
        this.onCue(r.allPacked ? 'fanfare' : 'horn');
        this.big.classList.remove('show');
      } else {
        this.result.classList.add('hidden');
      }
    }
  }

  private flashBig(text: string, seconds: number) {
    this.big.textContent = text;
    this.big.classList.remove('show');
    void this.big.offsetWidth; // restart the pop animation
    this.big.classList.add('show');
    this.bigTimer = seconds;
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
