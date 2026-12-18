import type { WorldView as Sim } from '../../sim/view-state';
import type { GameView } from '../render/scene';
import { PLAYER_STYLE } from '../render/characters';
import { TUNING } from '../../config/tuning';
import { KEY_LABELS, PAD_LABELS, TOUCH_LABELS } from '../input/devices';
import type { Invoice } from '../../sim/invoice';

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
  private route: HTMLDivElement;
  private pops: { el: HTMLDivElement; t: number; x: number; y: number }[] = [];
  private root: HTMLElement;
  private wasLate = false;
  /** "Next job" on the invoice. */
  onPlayAgain: () => void = () => {};
  /** Sound cues for the round clock. */
  onCue: (cue: 'count' | 'go' | 'tick' | 'urgent' | 'horn' | 'fanfare') => void = () => {};

  constructor() {
    const root = document.getElementById('hud')!;
    this.root = root;
    this.counter = div(root, 'counter');
    this.count = div(this.counter, 'cnt');
    this.clock = div(this.counter, 'clock');
    // Route progress on the road: the van creeping towards the customer's house.
    this.route = div(this.counter, 'route');
    this.route.innerHTML = '<i></i><b>🚚</b><s>🏠</s>';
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
    const counter = `<span>${sim.stage === 'track' ? 'Still in the van' : 'In the van'}</span><b>${inVan} / ${sim.items.length}</b>`;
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
    this.updatePops(dt);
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

    const road = sim.stage === 'track';
    const late = road && r.phase === 'drive' && r.ticksLeft <= 0 && (r.lateTicks ?? 0) > 0;
    const lateSecs = Math.floor((r.lateTicks ?? 0) / 60);
    // Clock under the van counter. On the road: time until the customer expects you, then how late you are.
    this.clock.style.display = r.phase === 'free' ? 'none' : '';
    this.route.style.display = road && r.phase !== 'free' ? '' : 'none';
    if (road) {
      const p = r.progress ?? 0;
      (this.route.firstChild as HTMLElement).style.width = `${(p * 100).toFixed(1)}%`;
      (this.route.children[1] as HTMLElement).style.left = `${(p * 100).toFixed(1)}%`;
    }
    if (late) {
      if (secondChanged || !this.wasLate || phaseChanged) this.clock.textContent = `LATE +${Math.floor(lateSecs / 60)}:${String(lateSecs % 60).padStart(2, '0')}`;
      this.clock.classList.add('hurry', 'late');
      if (!this.wasLate) { this.showToast('You’re late! Every second costs you', 3); this.onCue('horn'); }
      this.wasLate = true;
    } else if (phaseChanged || secondChanged) {
      this.wasLate = false;
      this.clock.classList.remove('late');
      const shown = r.phase === 'countdown' ? Math.round(road ? TUNING.round.driveTime : TUNING.round.packTime) : secs;
      this.clock.textContent = `${road ? '🏠' : '⏱'} ${Math.floor(shown / 60)}:${String(shown % 60).padStart(2, '0')}`;
      const hurry = (r.phase === 'pack' || r.phase === 'drive') && secs <= 10;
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
    } else if ((r.phase === 'pack' || r.phase === 'drive') && phaseChanged) {
      this.flashBig('GO!', 0.9);
      this.onCue('go');
    } else if ((r.phase === 'pack' || r.phase === 'drive') && secondChanged && secs <= 10 && secs > 0 && !late) {
      this.onCue(secs <= 5 ? 'urgent' : 'tick');
    } else if (r.phase === 'arrived' && phaseChanged) {
      this.flashBig('DELIVERED!', 2.4);
      this.onCue('fanfare');
    }
    this.bigTimer -= dt;
    if (this.bigTimer <= 0) this.big.classList.remove('show');

    // End of packing: "Van loaded!" (the drive starts by itself). The invoice
    // at the end of the drive comes from showInvoice().
    if (phaseChanged) {
      if (r.phase === 'over' && !road) {
        const total = sim.items.length;
        this.flashBig(r.allPacked ? 'ALL PACKED!' : 'TIME’S UP!', TUNING.round.loadedPause);
        this.showToast(r.score === total ? `Perfect load: ${r.score} of ${total}. Let’s go!`
          : r.score === 0 ? 'Nothing in the van… drive anyway!'
          : `${r.score} of ${total} in the van. The rest stays behind. Let’s go!`, TUNING.round.loadedPause);
        this.onCue(r.allPacked ? 'fanfare' : 'horn');
      } else if (r.phase === 'over' && road && !r.allPacked) {
        this.flashBig('GAVE UP', 2);
      }
      if (r.phase !== 'over') this.result.classList.add('hidden');
    }
  }

  /**
   * The damage invoice at the end of a delivery. `next` says who does what in
   * the next job; the button calls onPlayAgain.
   */
  showInvoice(inv: Invoice, job: number, next: string, canContinue = true) {
    const money = (n: number) => `${n < 0 ? '−' : ''}£${Math.abs(n).toLocaleString('en-GB')}`;
    const fate = (l: Invoice['lines'][number]) =>
      l.fate === 'delivered' ? '<em class="ok">✓ delivered</em>'
      : l.fate === 'damaged' ? `<em class="dmg">${l.damage >= 0.75 ? 'smashed' : l.damage >= 0.3 ? 'broken' : 'scratched'} ${Math.round(l.damage * 100)}%</em>`
      : l.fate === 'lost' ? '<em class="bad">fell out</em>'
      : l.fate === 'undelivered' ? `<em class="bad">never arrived${l.damage >= 0.02 ? ` · ${Math.round(l.damage * 100)}% broken` : ''}</em>`
      : '<em class="bad">left behind</em>';
    const rows = inv.lines.map((l) => `<tr><td>${l.name}</td><td>${fate(l)}</td><td>${l.charge ? money(l.charge) : ''}</td></tr>`).join('');
    const late = inv.lateSeconds ? `<tr><td>Late</td><td><em class="bad">${inv.lateSeconds} s</em></td><td>${money(inv.lateCharge)}</td></tr>` : '';
    const stars = '★★★'.slice(0, inv.stars) + '☆☆☆'.slice(0, 3 - inv.stars);
    const quip = inv.gaveUp ? 'The customer is still waiting. Forever.'
      : ['The customer is calling a lawyer.', 'The customer would like a word.', 'The customer is… fine.', 'The customer is delighted!'][inv.stars];
    this.result.innerHTML = `
      <div class="result-card invoice">
        <h2>Invoice</h2>
        <p class="sub">Overpacked Removals · Job ${job}</p>
        <table>${rows}${late}</table>
        <div class="sum"><span>Job fee</span><b>${money(inv.fee)}</b></div>
        <div class="sum total"><span>You get paid</span><b class="${inv.total < 0 ? 'neg' : ''}">${money(inv.total)}</b></div>
        <div class="stars">${stars}</div>
        <p class="quip">${quip}</p>
        <p class="next">${next}</p>
        ${canContinue ? '<button>Next job</button>' : ''}
      </div>`;
    this.result.querySelector('button')?.addEventListener('click', () => this.onPlayAgain());
    this.result.classList.remove('hidden');
    this.big.classList.remove('show');
  }

  hideResult() { this.result.classList.add('hidden'); }

  /** A floating "−£12" where something just got damaged (screen px). */
  popText(x: number, y: number, text: string) {
    const el = div(this.root, 'dmgpop');
    el.textContent = text;
    this.pops.push({ el, t: 0, x, y });
    if (this.pops.length > 8) this.pops.shift()!.el.remove();
  }

  private updatePops(dt: number) {
    for (const p of this.pops) {
      p.t += dt;
      p.el.style.transform = `translate(${p.x}px, ${p.y - p.t * 60}px) translate(-50%, -100%)`;
      p.el.style.opacity = String(Math.max(0, 1 - p.t / 1.3));
    }
    while (this.pops.length && this.pops[0].t > 1.3) this.pops.shift()!.el.remove();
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
