import './style.css';
import { TUNING } from '../config/tuning';
import { Sim, initPhysics, DT, type SimEvent } from '../sim/sim';
import { Helper } from '../sim/helper';
import { DriverAI } from '../sim/driver-ai';
import { packSummary, makeInvoice, type PackedItem, type Invoice } from '../sim/invoice';
import { emptyInput, type PlayerInput } from '../sim/input';
import type { WorldView } from '../sim/view-state';
import { GameView } from './render/scene';
import { Devices, toWorld } from './input/devices';
import { Synth } from './audio/synth';
import { Hud } from './ui/hud';
import { DebugPanel } from './ui/debug-panel';
import * as bots from '../sim/bot';
import { TouchControls } from './input/touch';
import { PLAYER_STYLE } from './render/characters';
import { IS_MOBILE } from './platform';
import { Lobby, shareInvite } from './ui/lobby';
import { HostTransport, GuestTransport, type Link, type NetError, type Payload } from './net/transport';
import { MirrorWorld } from '../net/mirror';
import {
  PROTOCOL_VERSION, SNAPSHOT_EVERY_TICKS, RECONNECT_WINDOW_S, InputQueue,
  encodeControl, decodeControl, encodeSnapshot, decodeSnapshot, packInput, unpackInput,
  makeRoomCode, parseRoomCode, type ControlMsg,
} from '../net/protocol';

const MAX_STEPS_PER_FRAME = 5; // avoid the spiral of death after a stall
const INPUT_RESEND_MS = 100; // guest re-sends unchanged input this often (keep-alive)
const PING_EVERY_MS = 2000;
const STALL_S = 2; // guest: no snapshots for this long = host paused/backgrounded

type Mode = 'menu' | 'local' | 'solo' | 'host' | 'guest' | 'drive';
type Role = 'driver' | 'rider';

interface HostState {
  transport: HostTransport;
  code: string;
  link: Link | null;
  queue: InputQueue;
  events: SimEvent[];
  joined: boolean; // a guest has been in this room
  waitUntil: number; // >0: paused, waiting for the guest to reconnect (ms timestamp)
  rtt: number;
}

interface GuestState {
  transport: GuestTransport;
  code: string;
  link: Link | null;
  mirror: MirrorWorld | null;
  state: 'connecting' | 'playing' | 'reconnecting' | 'done';
  reconnectUntil: number;
  lastInput: string;
  lastInputAt: number;
  rtt: number;
  stalled: boolean;
}

async function boot() {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  await initPhysics();

  const view = new GameView(canvas);
  const devices = new Devices();
  const synth = new Synth();
  const hud = new Hud();
  const lobby = new Lobby();
  let mode: Mode = 'menu';
  let localPid = 0;
  // ?seed=N pins the layout (tests); otherwise each session starts differently.
  let seed = Number(new URLSearchParams(location.search).get('seed')) || (Date.now() >>> 0) % 100000;
  let sim: Sim | null = new Sim({ seed });
  let world: WorldView = sim;
  view.attach(sim);
  let host: HostState | null = null;
  let guest: GuestState | null = null;
  /**
   * The job: pack the van in the yard, drive it to the customer, get the invoice,
   * swap seats, next job. `driver` drives this job's delivery.
   */
  const job = { n: 1, driver: 0, packed: null as PackedItem[] | null, roadAt: 0, invoice: null as Invoice | null };

  const online = () => mode === 'host' || mode === 'guest';
  const partnerName = () => PLAYER_STYLE[1 - localPid].name;

  /** timed=false: an untimed sandbox (the host waiting for a friend). */
  const freshSim = (timed = true) => {
    exitRoadView();
    job.packed = null;
    job.roadAt = 0;
    job.invoice = null;
    hud.hideResult();
    sim?.free();
    seed++;
    sim = new Sim({ seed, timed });
    world = sim;
    view.attach(sim);
    touch.reset();
    if (mode === 'solo') helper = new Helper(1, 0);
  };
  /** Solo mode: the computer plays Bruno. */
  let helper: Helper | null = null;
  let helperSaidAt = -1;

  const restart = () => {
    if (mode === 'drive') { startDrive(driveRole); return; }
    if (mode === 'guest') {
      guest?.link?.send(encodeControl({ t: 'restart' }));
      return;
    }
    // Restart = this job again, from packing. Before a friend joins, the host's
    // restart keeps the untimed sandbox.
    freshSim(!(mode === 'host' && !host?.joined));
    if (mode === 'host') sendStart();
  };

  /** From the invoice: swap seats, on to the next job. */
  const nextJob = () => {
    if (mode === 'guest') { guest?.link?.send(encodeControl({ t: 'next' })); return; }
    if (!job.invoice) return;
    job.n++;
    job.driver = 1 - job.driver;
    restart();
  };

  /** Back to the start screen (a reload is the simplest clean slate). */
  const leave = () => {
    host?.transport.destroy();
    guest?.transport.destroy();
    location.href = location.pathname + location.search;
  };

  const debug = new DebugPanel(restart);
  devices.onCommand = (cmd) => {
    if (cmd === 'restart') restart();
    if (cmd === 'debug') debug.toggle();
    if (cmd === 'help') hud.toggleHelp();
  };
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && mode !== 'menu' && !lobby.statusVisible) {
      lobby.showStatus('Leave this game?', online() ? `${partnerName()} will be left on their own.` : '', [
        { label: 'Stay', onClick: () => lobby.hideStatus() },
        { label: 'Leave', onClick: leave, primary: true },
      ]);
    }
  });
  devices.onFirstGesture = () => synth.start();
  hud.onPlayAgain = () => nextJob();
  hud.onCue = (cue) => {
    if (cue === 'count') synth.beep();
    else if (cue === 'go') synth.beep(true);
    else if (cue === 'tick' || cue === 'urgent') synth.tick(cue === 'urgent');
    else if (cue === 'horn') { synth.horn(); navigator.vibrate?.([60, 40, 60]); }
    else if (cue === 'fanfare') synth.fanfare();
  };
  const onResize = () => view.resize();
  window.addEventListener('resize', onResize);
  window.visualViewport?.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', () => setTimeout(onResize, 250));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) synth.resume(); });
  window.addEventListener('pointerup', () => synth.resume());
  document.addEventListener('gesturestart', (e) => e.preventDefault());

  const touch = new TouchControls(view, () => world, 0, PLAYER_STYLE[0].color);
  devices.touch = touch;
  touch.onFirstTouch = () => synth.start();
  // Phones show touch controls from the start, even when opened straight from an invite link.
  if (IS_MOBILE) touch.activate(false);
  buildTopBar(restart, leave, () => debug.toggle(), () => { if (mode === 'drive') startDrive(driveRole === 'driver' ? 'rider' : 'driver'); });

  const setLocalPlayer = (pid: number, single: boolean) => {
    localPid = pid;
    devices.singlePlayer = single;
    touch.setPlayer(pid, PLAYER_STYLE[pid].color);
    view.highlightFor = single ? [pid] : null;
  };

  // ------------------------------------------------------------------ local
  lobby.onLocal = () => {
    mode = 'local';
    setLocalPlayer(0, false);
    Object.assign(job, { n: 1, driver: 0 });
    lobby.hideScreen();
    freshSim();
  };

  // ------------------------------------------------------------------ solo
  lobby.onDrive = (role) => startDrive(role);
  lobby.onSolo = () => {
    mode = 'solo';
    setLocalPlayer(0, true);
    Object.assign(job, { n: 1, driver: 0 });
    lobby.hideScreen();
    freshSim();
  };

  // ------------------------------------------------------------------ driving prototype
  // You and Bruno on the test track: one drives, the other rides in the back.
  let driveRole: Role = 'driver';
  let driverAI: DriverAI | null = null; // Bruno at the wheel (or, when you drive, just tracking where you are)
  const brunoLine = { at: -99, zone: '', inVan: 0, airT: 0 };
  const speedo = document.createElement('div');
  speedo.className = 'speedo';
  speedo.innerHTML = '<b>0</b><span>km/h</span>';
  const rolebar = document.createElement('div');
  rolebar.className = 'rolebar';
  rolebar.innerHTML = '<span class="role"></span><button class="swap">⇄ Swap seats</button>';
  const drivekeys = document.createElement('div');
  drivekeys.className = 'drivekeys';
  document.body.append(speedo, rolebar, drivekeys);
  rolebar.querySelector('.swap')!.addEventListener('click', () => startDrive(driveRole === 'driver' ? 'rider' : 'driver'));

  const startDrive = (role: Role) => {
    mode = 'drive';
    driveRole = role;
    setLocalPlayer(0, true);
    lobby.hideScreen();
    sim?.free();
    seed++;
    // Player 0 is always you; Bruno is player 1.
    sim = new Sim({ seed, timed: false, stage: 'track', driver: role === 'driver' ? 0 : 1 });
    world = sim;
    view.attach(sim);
    hud.hideResult();
    helper = null;
    enterRoadView(sim);
    document.body.classList.add('drive-proto');
    rolebar.querySelector('.role')!.textContent = role === 'driver' ? 'You drive · Bruno rides' : 'Bruno drives · you ride';
    const keys = touch.active ? '' : role === 'driver'
      ? 'W gas · S brake/reverse · A/D steer · Space handbrake · R horn'
      : 'WASD move · hold C to brace · R grab · keep the stuff in!';
    hud.showToast(role === 'driver' ? `Get the load round in one piece. ${keys}` : `Keep everything in the van! ${keys}`, 5);
    if (role === 'rider') setTimeout(() => say(touch.active ? 'Hold BRACE when it gets bumpy!' : 'Hold C to brace when it gets bumpy!', true), 1200);
  };

  const DRIVER_KEYS = '<kbd>W</kbd> gas · <kbd>S</kbd> brake / reverse · <kbd>A</kbd><kbd>D</kbd> steer<br><kbd>Space</kbd> handbrake · <kbd>R</kbd> horn · <kbd>Backspace</kbd> restart';
  const RIDER_KEYS = '<kbd>WASD</kbd> move · <kbd>C</kbd> hold to brace · <kbd>Space</kbd> jump<br><kbd>R</kbd> grab / drop · <kbd>F</kbd> throw · <kbd>Backspace</kbd> restart';
  const ROLE_NAME = (pid: number) => (pid === localPid && mode !== 'local' ? 'You' : mode === 'solo' || mode === 'drive' ? 'Bruno' : PLAYER_STYLE[pid].name);

  /** Cameras, controls and dashboard for a world on the road. */
  const enterRoadView = (w: WorldView) => {
    const driver = w.driver ?? 0;
    const role: Role = driver === localPid ? 'driver' : 'rider';
    // Sharing one screen: one camera behind the van for both of you.
    view.cameraMode = mode === 'local' ? 'driver' : role;
    view.cameraPlayer = mode === 'local' ? 1 - driver : localPid;
    touch.setLayout(role === 'driver' ? 'drive' : 'ride');
    touch.reset();
    driverAI = sim && w === sim ? new DriverAI(sim) : null;
    Object.assign(brunoLine, { at: -99, zone: '', inVan: w.itemsInVan(), airT: 0 });
    document.body.classList.add('driving');
    drivekeys.innerHTML = mode === 'local'
      ? `<b>${PLAYER_STYLE[driver].name} drives:</b> gas, brake, steer, horn = grab<br><b>${PLAYER_STYLE[1 - driver].name} rides:</b> walk, hold brace (C / ')`
      : role === 'driver' ? DRIVER_KEYS : RIDER_KEYS;
  };
  const exitRoadView = () => {
    if (!document.body.classList.contains('driving')) return;
    view.cameraMode = 'pair';
    view.cameraPlayer = localPid;
    touch.setLayout('pack');
    document.body.classList.remove('driving', 'drive-proto');
    synth.engineOff();
    driverAI = null;
  };

  /** Packing's over: load what's in the van onto the road. */
  const startRoad = () => {
    const yard = sim;
    if (!yard) return;
    job.packed = packSummary(yard);
    const cargo = yard.cargo();
    job.roadAt = 0;
    yard.free();
    seed++;
    sim = new Sim({ seed, timed: true, stage: 'track', driver: job.driver, cargo });
    world = sim;
    view.attach(sim);
    helper = null;
    enterRoadView(sim);
    const me = job.driver === localPid;
    const msg = mode === 'local'
      ? `${PLAYER_STYLE[job.driver].name} drives, ${PLAYER_STYLE[1 - job.driver].name} keeps it all in the back!`
      : me ? `You drive! Get it there in one piece.${touch.active ? '' : ' W gas · S brake · A/D steer · R horn'}`
      : `${ROLE_NAME(job.driver)} drives. Keep everything in the van!${touch.active ? ' Hold BRACE on the bumps.' : ' Hold C to brace.'}`;
    hud.showToast(msg, 4);
    if (mode === 'solo' && !me) setTimeout(() => say(touch.active ? 'Hold BRACE when it gets bumpy!' : 'Hold C to brace when it gets bumpy!', true), 1500);
    if (mode === 'host') sendStart();
  };

  const nextText = (nextDriver: number) => {
    if (mode === 'local') return `Next job: <b>${PLAYER_STYLE[nextDriver].name}</b> drives, ${PLAYER_STYLE[1 - nextDriver].name} rides in the back.`;
    return nextDriver === localPid
      ? `Next job: <b>you drive</b>, ${ROLE_NAME(1 - localPid)} rides in the back.`
      : `Next job: ${ROLE_NAME(nextDriver)} drives, <b>you ride in the back</b>.`;
  };

  /** Delivered (or gave up): the invoice. */
  const finishJob = () => {
    if (!sim) return;
    const inv = makeInvoice(job.packed ?? [], sim);
    job.invoice = inv;
    synth.engineOff();
    hud.showInvoice(inv, job.n, nextText(1 - job.driver));
    host?.link?.send(encodeControl({ t: 'invoice', inv, job: job.n, nextDriver: 1 - job.driver }));
  };

  /** Per frame, for whoever runs the simulation: move the job along. */
  const jobTick = (now: number) => {
    if (!sim || sim.round.phase !== 'over') return;
    if (sim.stage === 'yard') {
      if (!job.roadAt) job.roadAt = now + TUNING.round.loadedPause * 1000;
      else if (now >= job.roadAt) startRoad();
    } else if (!job.invoice) finishJob();
  };

  /** Bruno talks (rate-limited so he isn't annoying). */
  const say = (text: string, force = false) => {
    if (!sim) return;
    const t = sim.tick / 60;
    if (!force && t - brunoLine.at < 2.6) return;
    brunoLine.at = t;
    hud.speak(1, text);
  };
  const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];

  /** Per frame while driving: sounds, speedometer, Bruno's commentary, toasts. */
  const driveFrame = (events: SimEvent[]) => {
    const w = world;
    if (!w.drive) return;
    const d = w.drive;
    const top = TUNING.drive.topSpeed;
    // The engine dies once the job's done (the invoice is up).
    if (w.round.phase === 'over') synth.engineOff();
    else synth.engine(Math.abs(d.speed) / top, d.throttle, d.slip);
    const kmh = Math.round(Math.abs(d.speed) * 3.6);
    speedo.firstElementChild!.textContent = d.speed < -0.5 ? `R ${kmh}` : `${kmh}`;
    speedo.classList.toggle('reverse', d.speed < -0.5);
    const withBruno = mode === 'solo' || mode === 'drive';
    // (when Bruno drives, his input() already tracks where he is)
    if (driverAI && !(withBruno && w.driver === 1)) driverAI.update();
    if (debug.open) sim?.vehicle?.applyTuning();
    if (!driverAI || !withBruno) {
      for (const e of events) {
        if (e.type === 'fellOut') hud.showToast(e.player === localPid && mode !== 'local' ? 'You fell out! Run after the van' : `${PLAYER_STYLE[e.player].name} fell out! Run after the van`, 3);
        else if (e.type === 'rescued' && e.player === localPid) hud.showToast('Back in the van', 2);
        else if (e.type === 'vanRecovered') hud.showToast('Van back on its wheels', 2);
      }
      return; // Bruno's commentary below is for playing with Bruno
    }

    const brunoDrives = w.driver === 1;
    for (const e of events) {
      if (e.type === 'damage' && e.amount > 0.15) {
        say(pick(['Was that the lamp?', 'Ooh, that’ll cost us.', 'Crunch.', 'I didn’t hear anything.']));
      } else if (e.type === 'fellOut') {
        if (e.player === localPid) hud.showToast('You fell out! Run after the van', 3);
        else say(pick(['WAAAH!', 'Bruno overboard!', 'Wait for meee!']), true);
      } else if (e.type === 'rescued') {
        if (e.player === localPid) hud.showToast('Back in the van', 2);
        else say('I’m OK! I’m OK!', true);
      } else if (e.type === 'vanRecovered') {
        hud.showToast('Van back on its wheels', 2);
        say(brunoDrives ? 'That never happened.' : 'Who taught you to drive?!', true);
      } else if (e.type === 'horn' && !brunoDrives && Math.random() < 0.35) {
        say(pick(['Beep beep!', 'Honk honk!', 'Make way!']));
      }
    }
    // Something fell out.
    const inVan = w.itemsInVan();
    if (inVan < brunoLine.inVan) {
      say(pick(['We lost one!', 'Something fell out!', 'Was that important?', 'Stop! No, keep going!']), true);
    }
    brunoLine.inVan = inVan;
    // Big air.
    const air = d.wheels.length > 0 && d.wheels.every((w) => !w.contact);
    brunoLine.airT = air ? brunoLine.airT + 1 / 60 : 0;
    if (brunoLine.airT > 0.25 && brunoLine.airT < 0.27) say(pick(['WHEEEE!', 'We’re flying!', 'Not again!']), true);
    // What's coming up.
    const zone = driverAI.zoneAhead(brunoDrives ? 18 : 6);
    if (zone !== brunoLine.zone) {
      brunoLine.zone = zone;
      const brace = touch.active ? 'Hold BRACE!' : 'Brace!';
      const lines: Record<string, string[]> = brunoDrives ? {
        bumps: [`Speed bumps! ${brace}`, 'Bumps! Hold on to something!'],
        potholes: ['Potholes!', `Bumpy bit! ${brace}`],
        hill: [`Big hill! ${brace}`, 'Hold the fridge!'],
        washboard: ['Rattly road!', 'Brrrrrr!'],
        corner: ['Bend coming!', 'Leaning!', 'Hold on!'],
      } : {
        bumps: ['Slow down for the bumps!', 'Careful…'],
        potholes: ['Mind the holes!', 'Potholes!'],
        hill: ['Floor it up the hill!', 'Big run-up!'],
        washboard: ['Rattle rattle!'],
        corner: Math.abs(d.speed) > 10 ? ['Too fast!!', 'Easy on the corner!'] : [],
      };
      const opts = lines[zone];
      if (opts?.length) say(pick(opts));
    }
  };

  // ------------------------------------------------------------------ host
  const sendStart = () => {
    if (!host?.link || !sim) return;
    host.link.send(encodeControl({
      t: 'start', v: PROTOCOL_VERSION, seed, items: sim.items.map((i) => i.def.id),
      stage: sim.stage, driver: sim.driver, job: job.n,
    }));
    host.link.send(encodeSnapshot(sim));
    if (job.invoice) host.link.send(encodeControl({ t: 'invoice', inv: job.invoice, job: job.n, nextDriver: 1 - job.driver }));
  };

  const inviteUrl = (code: string) => `${location.origin}${location.pathname}${location.search}#${code}`;
  const invite = async () => {
    if (!host) return;
    const r = await shareInvite(inviteUrl(host.code), host.code);
    if (r === 'copied') hud.showToast('Invite link copied: send it to a friend', 2.5);
    if (r === 'shown') hud.showToast(`Tell your friend the code: ${host.code}`, 4);
  };

  const hostOnData = (d: Payload) => {
    if (!host || typeof d !== 'string') return;
    const m = decodeControl(d);
    if (!m) return;
    switch (m.t) {
      case 'hello':
        if (m.v !== PROTOCOL_VERSION) {
          host.link?.send(encodeControl({ t: 'version', v: PROTOCOL_VERSION }));
          return;
        }
        const firstJoin = !host.joined;
        host.joined = true;
        host.waitUntil = 0;
        host.queue.clear();
        lobby.hideStatus();
        lobby.hideBanner();
        if (firstJoin) { Object.assign(job, { n: 1, driver: 0 }); freshSim(true); } // both start the timed round together
        sendStart();
        hud.showToast(`${partnerName()} joined!`, 2);
        synth.pop();
        navigator.vibrate?.(30);
        break;
      case 'in': host.queue.push(unpackInput(m.i)); break;
      case 'restart': restart(); break;
      case 'next': nextJob(); break;
      case 'ping': host.link?.send(encodeControl({ t: 'pong', ts: m.ts })); break;
      case 'pong': host.rtt = performance.now() - m.ts; break;
    }
  };

  const onGuestLink = (link: Link) => {
    if (!host) return;
    if (host.link?.open) {
      link.send(encodeControl({ t: 'full' }));
      setTimeout(() => link.close(), 500);
      return;
    }
    host.link = link;
    link.onData = hostOnData;
    link.onClose = () => {
      if (!host || host.link !== link) return;
      host.link = null;
      host.queue.clear();
      if (host.joined) {
        host.waitUntil = performance.now() + RECONNECT_WINDOW_S * 1000;
        lobby.showStatus(`${partnerName()} dropped out`, '', [
          { label: 'Keep playing alone', onClick: () => stopWaiting() },
          { label: 'Leave', onClick: leave },
        ]);
      }
    };
  };

  const stopWaiting = () => {
    if (!host) return;
    host.waitUntil = 0;
    lobby.hideStatus();
    lobby.showBanner(host.code, invite);
  };

  const netErrorText = (e: NetError) =>
    e === 'unsupported' ? 'This browser can’t do online play. Try Chrome or Safari.'
    : e === 'network' ? 'Couldn’t reach the matchmaking service. Check your connection and try again.'
    : 'Something went wrong connecting. Please try again.';

  lobby.onHost = () => {
    mode = 'host';
    setLocalPlayer(0, true);
    lobby.hideScreen();
    lobby.showStatus('Setting up your room…');
    const attempt = (n: number) => {
      const code = makeRoomCode(Math.random);
      const t = new HostTransport(code);
      let ready = false;
      t.onReady = () => {
        ready = true;
        host = { transport: t, code, link: null, queue: new InputQueue(), events: [], joined: false, waitUntil: 0, rtt: 0 };
        freshSim(false); // wander about until a friend joins; the round starts then
        lobby.hideStatus();
        lobby.showBanner(code, invite);
      };
      t.onGuest = onGuestLink;
      t.onError = (e) => {
        if (ready) {
          if (e === 'network') hud.showToast('Reconnecting to matchmaking…', 2);
          return;
        }
        t.destroy();
        if (e === 'code-taken' && n < 5) attempt(n + 1);
        else { mode = 'menu'; lobby.hideStatus(); lobby.showScreen(netErrorText(e)); }
      };
    };
    attempt(0);
  };

  // ------------------------------------------------------------------ guest
  const guestOnData = (d: Payload) => {
    const g = guest;
    if (!g) return;
    if (typeof d !== 'string') {
      const snap = decodeSnapshot(d);
      if (snap) g.mirror?.push(snap);
      return;
    }
    const m = decodeControl(d) as ControlMsg | null;
    if (!m) return;
    switch (m.t) {
      case 'start':
        if (m.v !== PROTOCOL_VERSION) return guestFail('Different game versions', 'Refresh the game on both phones and try again.');
        g.mirror = new MirrorWorld(m.items, m.stage ?? 'yard', m.driver ?? -1);
        world = g.mirror;
        exitRoadView();
        view.attach(g.mirror);
        touch.reset();
        hud.hideResult();
        if (m.job) job.n = m.job;
        if (g.mirror.stage === 'track') {
          enterRoadView(g.mirror);
          if (g.state === 'playing') hud.showToast(g.mirror.driver === localPid ? 'You drive! Get it there in one piece.' : `${partnerName()} drives. Keep everything in the van!${touch.active ? ' Hold BRACE on the bumps.' : ''}`, 4);
        }
        sim?.free();
        sim = null;
        if (g.state !== 'playing') hud.showToast(`Connected to ${partnerName()}!`, 2);
        g.state = 'playing';
        g.stalled = false;
        lobby.hideStatus();
        break;
      case 'ev': handleEvents(m.e, view, synth, localPid, hud, world); if (world.stage === 'track') driveFrame(m.e); break;
      case 'invoice': synth.engineOff(); hud.showInvoice(m.inv, m.job, nextText(m.nextDriver)); break;
      case 'full': guestFail('Room full', 'That game already has two players.'); break;
      case 'version': guestFail('Different game versions', 'Refresh the game on both phones and try again.'); break;
      case 'ping': g.link?.send(encodeControl({ t: 'pong', ts: m.ts })); break;
      case 'pong': g.rtt = performance.now() - m.ts; break;
    }
  };

  const guestFail = (title: string, body: string) => {
    if (!guest) return;
    guest.state = 'done';
    guest.link?.close();
    lobby.showStatus(title, body, [{ label: 'Back to start', onClick: leave, primary: true }]);
  };

  const guestConnect = async () => {
    const g = guest;
    if (!g || g.state === 'done') return;
    try {
      const link = await g.transport.connect(g.code);
      if (guest !== g || (g.state as GuestState['state']) === 'done') { link.close(); return; }
      g.link = link;
      link.onData = guestOnData;
      link.onClose = () => {
        if (g.link !== link || g.state === 'done') return;
        g.link = null;
        g.state = 'reconnecting';
        g.reconnectUntil = performance.now() + RECONNECT_WINDOW_S * 1000;
        lobby.showStatus('Connection lost', 'Reconnecting…', [{ label: 'Leave', onClick: leave }]);
        setTimeout(guestConnect, 1000);
      };
      link.send(encodeControl({ t: 'hello', v: PROTOCOL_VERSION }));
    } catch (err) {
      const e = err as NetError;
      if (g.state === 'connecting') {
        if (e === 'no-such-room') guestFail(`No game called ${g.code}`, 'Check the code with your friend. Their game must be open.');
        else guestFail('Couldn’t connect', netErrorText(e));
      } else if (g.state === 'reconnecting') {
        if (performance.now() < g.reconnectUntil) setTimeout(guestConnect, 2000);
        else guestFail('Lost the game', `Couldn’t reach ${partnerName()}’s phone.`);
      }
    }
  };

  const startGuest = (code: string) => {
    mode = 'guest';
    setLocalPlayer(1, true);
    lobby.hideScreen();
    lobby.showStatus(`Joining room ${code}…`, '', [{ label: 'Cancel', onClick: leave }]);
    if (location.hash !== `#${code}`) history.replaceState(null, '', `#${code}`);
    guest = {
      transport: new GuestTransport(), code, link: null, mirror: null, state: 'connecting',
      reconnectUntil: 0, lastInput: '', lastInputAt: 0, rtt: 0, stalled: false,
    };
    guestConnect();
  };
  lobby.onJoin = startGuest;

  // ------------------------------------------------------------------ test hook
  let override: ((sim: Sim) => PlayerInput[]) | null = null;
  const hook = {
    get sim() { return sim; },
    get world() { return world; },
    get mode() { return mode; },
    get localPid() { return localPid; },
    get net() {
      return {
        code: host?.code ?? guest?.code ?? null,
        connected: !!(host?.link?.open || guest?.link?.open),
        guestState: guest?.state ?? null,
        hostWaiting: !!host?.waitUntil,
        rtt: Math.round(host?.rtt || guest?.rtt || 0),
      };
    },
    setInputOverride(fn: ((sim: Sim) => PlayerInput[]) | null) { override = fn; },
    restart,
    startLocal: () => lobby.onLocal(),
    startSolo: () => lobby.onSolo(),
    startDrive: (role: Role) => startDrive(role),
    get driverAI() { return driverAI; },
    get camYaw() { return view.camYaw; },
    get helper() { return helper; },
    stats: { fps: 0, stepMs: 0, renderMs: 0, drawCalls: 0, pixelRatio: 0 },
    TUNING,
    bots,
    project: (x: number, y: number, z: number) => view.toScreen(x, y, z),
  };
  (window as unknown as { __overpacked: typeof hook }).__overpacked = hook;

  // Opened from an invite link? Join straight away; otherwise show the start screen.
  const hashCode = parseRoomCode(location.hash.slice(1));
  if (hashCode) startGuest(hashCode);
  else if (new URLSearchParams(location.search).has('local')) lobby.onLocal();
  else if (new URLSearchParams(location.search).has('solo')) lobby.onSolo();
  else if (new URLSearchParams(location.search).has('drive')) startDrive(new URLSearchParams(location.search).get('drive') === 'rider' ? 'rider' : 'driver');
  else lobby.showScreen();

  // ------------------------------------------------------------------ loop
  let acc = 0;
  let last = performance.now();
  let fpsFrames = 0, fpsTime = 0;
  let lastPing = 0;

  const frame = (now: number) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    requestAnimationFrame(frame);
    if (mode === 'menu') return;

    const raw = devices.poll();
    let stepMs = 0;

    if (mode === 'guest') {
      const g = guest!;
      // Send our input when it changes (and regularly as a keep-alive).
      if (g.link?.open && g.state === 'playing') {
        const riding = g.mirror?.stage === 'track' && g.mirror.driver !== localPid;
        const inp = debug.open ? emptyInput() : toWorld(raw[0], riding ? view.camYaw : 0);
        const packed = packInput(inp);
        const key = packed.join(',');
        if (key !== g.lastInput || now - g.lastInputAt > INPUT_RESEND_MS) {
          g.link.send(encodeControl({ t: 'in', i: packed }));
          g.lastInput = key;
          g.lastInputAt = now;
        }
        if (now - lastPing > PING_EVERY_MS) { g.link.send(encodeControl({ t: 'ping', ts: now })); lastPing = now; }
      }
      if (g.mirror) {
        g.mirror.update(dt);
        if (g.mirror.stage === 'track' && g.mirror.drive) driveFrame([]);
        // Host's game frozen (backgrounded tab, phone locked)?
        const stalled = g.state === 'playing' && g.mirror.sinceSnapshot > STALL_S;
        if (stalled && !g.stalled) lobby.showStatus(`Waiting for ${partnerName()}…`, 'Their game may be in the background.', [{ label: 'Leave', onClick: leave }]);
        if (!stalled && g.stalled && g.state === 'playing') lobby.hideStatus();
        g.stalled = stalled;
      }
      if (g.state === 'reconnecting') {
        lobby.setStatusBody(`Reconnecting… ${Math.max(0, Math.ceil((g.reconnectUntil - now) / 1000))}s`);
      }
      lobby.setPill(g.link?.open ? `${partnerName()} · ${Math.round(g.rtt)} ms` : 'Offline', !!g.link?.open);
    } else if (sim) {
      // Local or host: we run the simulation.
      const paused = mode === 'host' && !!host?.waitUntil;
      if (paused && host) {
        const left = Math.ceil((host.waitUntil - now) / 1000);
        lobby.setStatusBody(`Waiting for them to come back… ${Math.max(0, left)}s`);
        if (left <= 0) stopWaiting();
      }
      let localInputs: PlayerInput[];
      // On the road the rider walks relative to the chase camera; the driver's stick is steering + pedals.
      const road = sim.stage === 'track';
      const rel = (pid: number) => (road && pid !== sim!.driver ? view.camYaw : 0);
      if (mode === 'host') localInputs = [toWorld(raw[0], rel(0)), emptyInput()];
      // Driving: the stick is steering + pedals. Riding: walk relative to the chase camera.
      else if (mode === 'drive') localInputs = [toWorld(raw[0], driveRole === 'driver' ? 0 : view.camYaw), emptyInput()];
      else localInputs = raw.map((r, i) => toWorld(r, rel(i)));
      if (debug.open && !override) localInputs = [emptyInput(), emptyInput()];

      if (!paused) {
        acc += dt;
        const t0 = performance.now();
        let steps = 0;
        while (acc >= DT && steps < MAX_STEPS_PER_FRAME) {
          // Test bots are driven per physics step so they behave the same at any frame rate.
          const inputs = override ? override(sim)
            : mode === 'host' ? [localInputs[0], host?.link ? host.queue.next() : emptyInput()]
            : mode === 'solo' && road ? [localInputs[0], sim.driver === 1 && driverAI ? driverAI.input() : { ...emptyInput(), brace: true }]
            : mode === 'solo' && helper ? [localInputs[0], helper.input(sim, localInputs[0])]
            : mode === 'drive' ? [localInputs[0], driveRole === 'rider' && driverAI ? driverAI.input() : { ...emptyInput(), brace: true }]
            : localInputs;
          sim.step(inputs);
          acc -= DT;
          steps++;
          if (mode === 'host' && host?.link?.open && sim.tick % SNAPSHOT_EVERY_TICKS === 0) {
            if (host.events.length) host.link.send(encodeControl({ t: 'ev', e: host.events.splice(0) }));
            host.link.send(encodeSnapshot(sim));
          }
        }
        if (steps === MAX_STEPS_PER_FRAME) acc = 0;
        stepMs = performance.now() - t0;
      }
      const events = sim.drainEvents();
      handleEvents(events, view, synth, localPid, hud, world);
      if (road) driveFrame(events);
      if (mode === 'local' || mode === 'solo' || (mode === 'host' && host?.joined)) jobTick(now);
      if (mode === 'host' && host?.link?.open) {
        host.events.push(...events);
        if (host.events.length > 200) host.events.splice(0, host.events.length - 200);
        if (now - lastPing > PING_EVERY_MS) { host.link.send(encodeControl({ t: 'ping', ts: now })); lastPing = now; }
      }
      if (mode === 'host' && host) {
        if (host.joined) lobby.setPill(host.link?.open ? `${partnerName()} · ${Math.round(host.rtt)} ms` : `${partnerName()} offline`, !!host.link?.open);
      }
    }

    const tRender = performance.now();
    view.render(sim && world === sim ? acc / DT : 0, dt, world.players.map((p) => (p.charging ? p.charge : 0)));
    const me = world.players[localPid];
    const other = world.players[1 - localPid];
    const partnerNear = Math.hypot(me.xf.px - other.xf.px, me.xf.pz - other.xf.pz) < TUNING.throw.shoveRange + 0.6;
    touch.update(!!me.hold, me.charging ? me.charge : 0, partnerNear);
    hud.update(dt, world, view, devices.padOwner, touch.active, localPid, online() || mode === 'solo' || mode === 'drive');
    if (helper && mode === 'solo') {
      if (helper.saidAt !== helperSaidAt) { helperSaidAt = helper.saidAt; hud.speak(1, helper.say); }
    }
    const renderMs = performance.now() - tRender;

    fpsFrames++;
    fpsTime += dt;
    if (fpsTime >= 0.5) {
      hook.stats.fps = Math.round(fpsFrames / fpsTime);
      hook.stats.stepMs = +stepMs.toFixed(2);
      hook.stats.renderMs = +renderMs.toFixed(2);
      hook.stats.drawCalls = view.renderer.info.render.calls;
      hook.stats.pixelRatio = view.pixelRatio;
      debug.setStats(`${hook.stats.fps} fps · physics ${hook.stats.stepMs} ms · render ${hook.stats.renderMs} ms · ${hook.stats.drawCalls} draws · res ×${view.pixelRatio} · ${world.items.length} items`);
      fpsFrames = 0;
      fpsTime = 0;
    }
  };
  requestAnimationFrame(frame);
}

/** Touch-only buttons: restart, leave, fullscreen (where supported), tuning (with ?debug). */
function buildTopBar(restart: () => void, leave: () => void, toggleDebug: () => void, swapSeats: () => void) {
  const bar = document.createElement('div');
  bar.className = 'topbar';
  const add = (label: string, fn: () => void) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.addEventListener('click', fn);
    bar.appendChild(b);
  };
  add('⟲ Restart', restart);
  add('⇄ Swap', swapSeats);
  bar.lastElementChild!.classList.add('swapbtn');
  const root = document.documentElement;
  if (root.requestFullscreen) {
    add('⛶', () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else root.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    });
  }
  add('✕', leave);
  if (location.search.includes('debug')) add('⚙', toggleDebug);
  document.body.appendChild(bar);
}

function handleEvents(events: SimEvent[], view: GameView, synth: Synth, localPid: number, hud: Hud, world: WorldView) {
  const t = TUNING.impacts;
  for (const e of events) {
    switch (e.type) {
      case 'impact': {
        const s = Math.min(1, e.force / (t.shakeForce * 1.5));
        synth.thud(s);
        view.pulseItem(e.item, 0.02 + s * 0.06);
        if (s > 0.15) view.fx.dust(e.x, Math.max(0, e.y - 0.4), e.z, s);
        if (e.force > t.shakeForce) { view.fx.addShake(0.15 + s * 0.25); navigator.vibrate?.(25); }
        break;
      }
      case 'grab': synth.grab(); view.chars[e.player]?.kick(-1.2); if (e.player === localPid) navigator.vibrate?.(15); break;
      case 'release': if (e.reason === 'break') synth.strain(); else if (e.reason === 'drop') synth.drop(); break;
      case 'throw': synth.throwWhoosh(e.power); view.chars[e.player]?.kick(1.5 * e.power); break;
      case 'shove': synth.shove(); view.chars[e.player]?.kick(1.2); break;
      case 'jump': synth.jump(); view.chars[e.player]?.kick(2.2); break;
      case 'land': {
        const s = Math.min(1, e.speed / 12);
        synth.land(s);
        view.chars[e.player]?.kick(-2 - s * 3);
        const p = view.chars[e.player]?.root.position;
        if (p) view.fx.dust(p.x, p.y - 0.7, p.z, s * 0.6);
        break;
      }
      case 'respawn': synth.pop(); break;
      case 'horn': synth.honk(); break;
      case 'fellOut': synth.waah(); navigator.vibrate?.(80); break;
      case 'damage': {
        synth.crack(Math.min(1, e.amount * 3));
        view.pulseItem(e.item, 0.05);
        view.fx.dust(e.x, Math.max(0, e.y - 0.3), e.z, 0.5);
        const value = world.items[e.item]?.def.value ?? 0;
        const cost = Math.round(value * e.amount);
        const p = view.toScreen(e.x, e.y + 0.4, e.z);
        if (cost > 0 && p.visible) hud.popText(p.x, p.y, `−£${cost}`);
        break;
      }
    }
  }
}

boot().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML('beforeend', `<pre class="fatal">${String(err)}</pre>`);
});
