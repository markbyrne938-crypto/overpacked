/**
 * Peer-to-peer link between two phones, using PeerJS (WebRTC data channels).
 * Signalling (swapping connection details) goes through PeerJS's free public
 * server, and its free STUN/TURN servers; no accounts or servers of our own.
 *
 * URL options, mainly for tests:
 *   ?signal=host:port  use a self-hosted PeerServer (plain http/ws) instead
 *   ?lag=120           add artificial one-way delay (ms) to everything sent
 */
import Peer, { type DataConnection, type PeerOptions } from 'peerjs';
import { PEER_PREFIX } from '../../net/protocol';

export type Payload = string | ArrayBuffer;

export interface Link {
  send(data: Payload): void;
  close(): void;
  onData: (data: Payload) => void;
  onClose: () => void;
  readonly open: boolean;
}

function peerOptions(): PeerOptions {
  const q = new URLSearchParams(location.search);
  const sig = q.get('signal');
  const opts: PeerOptions = { debug: 0 };
  if (sig) {
    const [host, port] = sig.split(':');
    Object.assign(opts, { host, port: Number(port) || 9000, path: '/', secure: false });
  }
  return opts;
}

/** The guest sends input at least every 100 ms, so this much quiet means it has gone. */
const GUEST_SILENCE_MS = 5000;

const LAG_MS = Number(new URLSearchParams(location.search).get('lag')) || 0;

/** silenceMs: treat the link as dropped if nothing arrives for this long (0 = off). */
function wrap(conn: DataConnection, silenceMs = 0): Link {
  const link: Link = {
    onData: () => {},
    onClose: () => {},
    get open() { return conn.open; },
    send(data) {
      if (!conn.open) return;
      if (LAG_MS) setTimeout(() => conn.open && conn.send(data), LAG_MS);
      else conn.send(data);
    },
    close() { conn.close(); },
  };
  let lastRx = performance.now();
  conn.on('data', (d) => {
    lastRx = performance.now();
    const data = d instanceof ArrayBuffer ? d : ArrayBuffer.isView(d) ? (d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer) : String(d);
    link.onData(data);
  });
  let closed = false;
  let watchdog = 0;
  const fireClose = () => {
    if (closed) return;
    closed = true;
    clearInterval(watchdog);
    link.onClose();
  };
  // A phone that loses signal or is switched off never says goodbye, and WebRTC
  // can take ~30 s to notice. A quiet link is a dropped link.
  if (silenceMs > 0) {
    watchdog = window.setInterval(() => {
      if (performance.now() - lastRx > silenceMs) { conn.close(); fireClose(); }
    }, 500);
  }
  conn.on('close', fireClose);
  conn.on('error', fireClose);
  // ICE can fail silently on some networks; watch the underlying connection too.
  conn.peerConnection?.addEventListener('connectionstatechange', () => {
    const s = conn.peerConnection?.connectionState;
    if (s === 'failed' || s === 'closed') fireClose();
  });
  return link;
}

export type NetError = 'code-taken' | 'no-such-room' | 'network' | 'unsupported' | 'other';

function classify(type: string): NetError {
  if (type === 'unavailable-id') return 'code-taken';
  if (type === 'peer-unavailable') return 'no-such-room';
  if (type === 'browser-incompatible') return 'unsupported';
  if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed' || type === 'disconnected') return 'network';
  return 'other';
}

/** Hosting: register the room code and accept guests. */
export class HostTransport {
  private peer: Peer;
  onReady: () => void = () => {};
  onGuest: (link: Link) => void = () => {};
  onError: (e: NetError) => void = () => {};
  private destroyed = false;

  constructor(readonly code: string) {
    this.peer = new Peer(PEER_PREFIX + code, peerOptions());
    this.peer.on('open', () => this.onReady());
    this.peer.on('connection', (conn) => {
      conn.on('open', () => this.onGuest(wrap(conn, GUEST_SILENCE_MS)));
    });
    this.peer.on('error', (err) => this.onError(classify(err.type)));
    // Lost the signalling server (e.g. phone slept): reconnect so guests can rejoin.
    this.peer.on('disconnected', () => {
      setTimeout(() => { if (!this.destroyed && this.peer.disconnected) this.peer.reconnect(); }, 1500);
    });
  }

  destroy() {
    this.destroyed = true;
    this.peer.destroy();
  }
}

/** Joining: connect to a host's room code. Can retry (for reconnects). */
export class GuestTransport {
  private peer: Peer;
  private ready: Promise<void>;
  onError: (e: NetError) => void = () => {};

  constructor() {
    this.peer = new Peer(peerOptions());
    this.ready = new Promise((resolve, reject) => {
      this.peer.on('open', () => resolve());
      this.peer.on('error', (err) => {
        const e = classify(err.type);
        reject(e);
        this.onError(e);
      });
    });
    this.ready.catch(() => {}); // reported via onError; connect() rethrows

    this.peer.on('disconnected', () => setTimeout(() => this.peer.disconnected && !this.peer.destroyed && this.peer.reconnect(), 1500));
  }

  async connect(code: string, timeoutMs = 10000): Promise<Link> {
    await this.ready;
    return new Promise((resolve, reject) => {
      const conn = this.peer.connect(PEER_PREFIX + code, { reliable: true, serialization: 'raw' });
      const timer = setTimeout(() => { conn.close(); reject('network' as NetError); }, timeoutMs);
      const onErr = (err: { type: string }) => { clearTimeout(timer); reject(classify(err.type)); };
      this.peer.once('error', onErr);
      conn.on('open', () => {
        clearTimeout(timer);
        this.peer.off('error', onErr);
        resolve(wrap(conn));
      });
    });
  }

  destroy() { this.peer.destroy(); }
}
