import { parseRoomCode, CODE_LENGTH } from '../../net/protocol';
import { IS_TOUCH } from '../platform';

/**
 * Start screen, room banner, connection pill and status messages.
 * Plain DOM, big buttons, as few words as possible.
 */
export class Lobby {
  private screen: HTMLDivElement;
  private status: HTMLDivElement;
  private banner: HTMLDivElement;
  private pill: HTMLDivElement;
  onHost: () => void = () => {};
  onJoin: (code: string) => void = () => {};
  onLocal: () => void = () => {};
  onSolo: () => void = () => {};
  onDrive: (role: 'driver' | 'rider') => void = () => {};

  constructor() {
    this.screen = el('div', 'lobby');
    this.screen.innerHTML = `
      <div class="lobby-card">
        <h1>OVER<span>PACKED</span></h1>
        <p class="tag">Two movers. One tiny van. No refunds.</p>
        <button class="big host">Play with a friend</button>
        <button class="big solo">Play solo <small>with Bruno the robot</small></button>
        <div class="join-row">
          <input class="code" maxlength="${CODE_LENGTH + 1}" placeholder="CODE" autocomplete="off" autocapitalize="characters" spellcheck="false" inputmode="text" />
          <button class="join">Join</button>
        </div>
        <p class="err"></p>
        <div class="drive-row">
          <span>🚚 Driving prototype</span>
          <button class="drive-as" data-role="driver">Drive</button>
          <button class="drive-as" data-role="rider">Ride in the back</button>
        </div>
        ${IS_TOUCH ? '' : '<button class="link local">Two players on this screen</button>'}
      </div>`;
    const input = this.screen.querySelector<HTMLInputElement>('.code')!;
    const err = this.screen.querySelector<HTMLParagraphElement>('.err')!;
    const tryJoin = () => {
      const code = parseRoomCode(input.value);
      if (!code) { err.textContent = `Room codes are ${CODE_LENGTH} letters/numbers.`; input.focus(); return; }
      err.textContent = '';
      this.onJoin(code);
    };
    this.screen.querySelector('.host')!.addEventListener('click', () => this.onHost());
    this.screen.querySelector('.join')!.addEventListener('click', tryJoin);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryJoin(); });
    input.addEventListener('input', () => { input.value = input.value.toUpperCase(); err.textContent = ''; });
    this.screen.querySelector('.local')?.addEventListener('click', () => this.onLocal());
    this.screen.querySelector('.solo')!.addEventListener('click', () => this.onSolo());
    this.screen.querySelectorAll<HTMLButtonElement>('.drive-as').forEach((b) =>
      b.addEventListener('click', () => this.onDrive(b.dataset.role as 'driver' | 'rider')));

    this.status = el('div', 'status-overlay');
    this.banner = el('div', 'room-banner');
    this.pill = el('div', 'net-pill');
    for (const e of [this.screen, this.status, this.banner, this.pill]) document.body.appendChild(e);
    this.hideStatus();
    this.hideBanner();
    this.pill.style.display = 'none';
  }

  showScreen(error = '') {
    this.screen.style.display = 'flex';
    this.screen.querySelector('.err')!.textContent = error;
  }
  hideScreen() { this.screen.style.display = 'none'; }

  /** A centred message with optional buttons, over the game. */
  showStatus(title: string, body = '', buttons: { label: string; onClick: () => void; primary?: boolean }[] = []) {
    this.status.innerHTML = `<div class="status-card"><h2></h2><p></p><div class="status-buttons"></div></div>`;
    this.status.querySelector('h2')!.textContent = title;
    this.status.querySelector('p')!.textContent = body;
    const row = this.status.querySelector('.status-buttons')!;
    for (const b of buttons) {
      const btn = el('button', b.primary ? 'primary' : '');
      btn.textContent = b.label;
      btn.addEventListener('click', b.onClick);
      row.appendChild(btn);
    }
    this.status.style.display = 'flex';
  }
  /** Update just the body text of the current status (e.g. a countdown). */
  setStatusBody(body: string) { const p = this.status.querySelector('p'); if (p) p.textContent = body; }
  hideStatus() { this.status.style.display = 'none'; }
  get statusVisible() { return this.status.style.display !== 'none'; }

  /** "Room K7QP · Invite" banner while the host waits for a partner. */
  showBanner(code: string, onInvite: () => void) {
    this.banner.innerHTML = `<span>Room <b>${code}</b></span><button>Invite a friend</button>`;
    this.banner.querySelector('button')!.addEventListener('click', onInvite);
    this.banner.style.display = 'flex';
  }
  hideBanner() { this.banner.style.display = 'none'; }

  /** Small connection indicator: partner name and round-trip time. */
  setPill(text: string, ok: boolean) {
    this.pill.style.display = 'block';
    this.pill.textContent = text;
    this.pill.classList.toggle('bad', !ok);
  }
  hidePill() { this.pill.style.display = 'none'; }
}

function el(tag: string, cls: string) {
  const e = document.createElement(tag) as HTMLDivElement;
  if (cls) e.className = cls;
  return e;
}

/** Share the invite link (native share sheet on phones, else copy). Returns what happened. */
export async function shareInvite(url: string, code: string): Promise<'shared' | 'copied' | 'shown'> {
  const text = `Help me pack a van in Overpacked! Room ${code}`;
  if (navigator.share) {
    try { await navigator.share({ title: 'Overpacked', text, url }); return 'shared'; } catch { /* cancelled */ }
  }
  try { await navigator.clipboard.writeText(url); return 'copied'; } catch { return 'shown'; }
}
