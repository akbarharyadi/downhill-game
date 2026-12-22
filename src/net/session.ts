import { Peer, type DataConnection, type PeerOptions } from 'peerjs';
import {
  MAX_PLAYERS,
  PROTOCOL_VERSION,
  ROOM_PREFIX,
  makeRoomCode,
  normaliseCode,
  type HitData,
  type HotSeatInfo,
  type Msg,
  type NetState,
  type PlayerInfo,
  type ResultRow,
} from './protocol';
import { RateLimiter, cleanName, parseClientMsg, parseHostMsg } from './validate';
import type { GameMode } from '../physics/tuning';
import type { Condition } from '../track/conditions';

export const DEFAULT_BROKER = (import.meta.env.VITE_PEER_BROKER as string | undefined) || 'https://0.peerjs.com/';

/** Turn a broker URL like https://0.peerjs.com/ or http://127.0.0.1:9000/myapp into PeerJS options. */
export function brokerOptions(url: string): PeerOptions {
  try {
    const u = new URL(url.includes('://') ? url : `https://${url}`);
    const secure = u.protocol === 'https:' || u.protocol === 'wss:';
    const port = u.port ? Number(u.port) : secure ? 443 : 80;
    return { host: u.hostname, port, path: u.pathname || '/', secure, debug: 0 };
  } catch {
    return { debug: 0 };
  }
}

export interface SessionEvents {
  lobby(players: PlayerInfo[], seed: number, fillAi: boolean, mode: GameMode, cond: Condition): void;
  start(seed: number, players: PlayerInfo[], countdown: number, mode: GameMode, cond: Condition): void;
  state(id: string, st: NetState): void;
  /** `time` is the result: the race clock plus the penalty. */
  finish(id: string, time: number, score: number, assisted: boolean): void;
  /** Host: may this peer finish now? Returns the time to record (with the penalty), or null to reject. Called before `finish`. */
  canFinish(id: string, time: number, pen: number): number | null;
  /** Race: a split time (with the penalty in it) of another rider. */
  split(id: string, i: number, time: number, assisted: boolean): void;
  /** Host: is this split from a peer believable? Returns the split time to record (with the penalty), or null. */
  canSplit(id: string, i: number, time: number, pen: number): number | null;
  /** Race: the best finisher of the room. */
  hotseat(hot: HotSeatInfo | null): void;
  results(rows: ResultRow[], final: boolean): void;
  /** A hit message for a rider this client owns (`to`: our rider, or on the host an AI rider). */
  hit(from: string, to: string, h: HitData): void;
  left(id: string): void;
  hostLost(): void;
  error(message: string): void;
}

type Handlers = Partial<SessionEvents>;

/**
 * Star topology over WebRTC data channels. The host is a peer like the others;
 * it owns the seed, countdown and results, and relays rider states.
 * The broker is only used to find peers.
 */
export class NetSession {
  readonly role: 'host' | 'client';
  readonly code: string;
  selfId = '';
  players: PlayerInfo[] = [];
  seed: number;
  fillAi = true;
  /** Game mode of the room (the host sets it). */
  mode: GameMode = 'race';
  /** Track condition of the room (the host sets it). */
  cond: Condition = 'dry';
  inRace = false;
  private peer: Peer;
  private conns = new Map<string, DataConnection>();
  /** Connections that have no slot yet (no valid hello). */
  private pending = new Set<DataConnection>();
  /** Host: the finish time accepted for each peer. */
  private finished = new Map<string, number>();
  private hostConn: DataConnection | null = null;
  private on: Handlers = {};
  stats = { sent: 0, received: 0 };

  private constructor(role: 'host' | 'client', code: string, peer: Peer, seed: number) {
    this.role = role;
    this.code = code;
    this.peer = peer;
    this.seed = seed;
  }

  setHandlers(h: Handlers) {
    this.on = h;
  }

  get isHost() {
    return this.role === 'host';
  }

  // ----------------------------------------------------------- create / join

  static host(name: string, broker: string, seed: number, attempt = 0): Promise<NetSession> {
    const code = makeRoomCode();
    return new Promise((resolve, reject) => {
      const peer = new Peer(ROOM_PREFIX + code, brokerOptions(broker));
      const s = new NetSession('host', code, peer, seed);
      const timer = setTimeout(() => {
        peer.destroy();
        reject(new Error('The broker did not answer. Check the network or the broker URL.'));
      }, 12000);
      peer.on('open', (id) => {
        clearTimeout(timer);
        s.selfId = id;
        s.players = [{ id, name, slot: 0 }];
        peer.on('connection', (c) => s.acceptClient(c));
        resolve(s);
      });
      peer.on('error', (err) => {
        if (err.type === 'unavailable-id' && attempt < 3) {
          clearTimeout(timer);
          peer.destroy();
          NetSession.host(name, broker, seed, attempt + 1).then(resolve, reject);
          return;
        }
        if (!s.selfId) {
          clearTimeout(timer);
          reject(new Error(describe(err.type)));
        } else s.on.error?.(describe(err.type));
      });
    });
  }

  static join(rawCode: string, name: string, broker: string): Promise<NetSession> {
    const code = normaliseCode(rawCode);
    return new Promise((resolve, reject) => {
      const peer = new Peer(brokerOptions(broker));
      const s = new NetSession('client', code, peer, 0);
      let done = false;
      const fail = (msg: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        peer.destroy();
        reject(new Error(msg));
      };
      const timer = setTimeout(() => fail('Could not reach the room. Check the code.'), 15000);
      peer.on('open', (id) => {
        s.selfId = id;
        const conn = peer.connect(ROOM_PREFIX + code, { reliable: true, serialization: 'json' });
        guardConnection(conn);
        s.hostConn = conn;
        conn.on('open', () => conn.send({ t: 'hello', name, v: PROTOCOL_VERSION } satisfies Msg));
        conn.on('data', (raw) => {
          const m = parseHostMsg(raw);
          if (!m) return;
          if (!done) {
            if (m.t === 'welcome') {
              done = true;
              clearTimeout(timer);
              s.players = m.players;
              s.seed = m.seed;
              s.fillAi = m.fillAi;
              s.mode = m.mode;
              s.cond = m.cond;
              resolve(s);
            } else if (m.t === 'reject') fail(m.reason);
            return;
          }
          s.handleFromHost(m);
        });
        conn.on('close', () => {
          if (!done) fail('The host closed the connection.');
          else s.on.hostLost?.();
        });
        conn.on('error', () => {
          if (!done) fail('Connection to the host failed.');
        });
      });
      peer.on('error', (err) => {
        if (!done) fail(err.type === 'peer-unavailable' ? 'Room not found. Check the code.' : describe(err.type));
        else s.on.error?.(describe(err.type));
      });
    });
  }

  // ----------------------------------------------------------- host side

  private acceptClient(c: DataConnection) {
    if (this.pending.size >= 8) {
      c.close();
      return;
    }
    guardConnection(c);
    this.pending.add(c);
    // A connection that sends no valid hello in 5 s is closed.
    const helloTimer = setTimeout(() => {
      if (this.conns.get(c.peer) !== c) c.close();
    }, 5000);
    const limiter = new RateLimiter(30, 45);
    // Hit messages have their own, much lower limit (a shove has a 1.6 s cooldown).
    const hitLimiter = new RateLimiter(2, 3);
    // Splits: at most 5 in a run, seconds apart.
    const splitLimiter = new RateLimiter(1, 3);
    c.on('data', (raw) => {
      try {
        if (!limiter.allow()) return;
        this.stats.received++;
        const m = parseClientMsg(raw);
        if (!m) return;
        if (m.t === 'hello') {
          // One slot per peer: a second hello (same or other connection) is ignored.
          if (this.conns.has(c.peer)) return;
          // Peer ids go into lobby and start messages; clients reject long or AI-like ids.
          if (!c.peer || c.peer.length > 64 || c.peer.startsWith('ai-')) return this.rejectAndClose(c, 'Invalid player id.');
          if (m.v !== PROTOCOL_VERSION) return this.rejectAndClose(c, 'Different game version.');
          if (this.inRace) return this.rejectAndClose(c, 'A race is running. Try again after it ends.');
          const humans = this.players.filter((p) => !p.ai);
          if (humans.length >= MAX_PLAYERS) return this.rejectAndClose(c, 'The room is full.');
          const used = new Set(this.players.map((p) => p.slot));
          let slot = 0;
          while (used.has(slot)) slot++;
          const info: PlayerInfo = { id: c.peer, name: cleanName(m.name), slot };
          this.players.push(info);
          this.conns.set(c.peer, c);
          this.pending.delete(c);
          clearTimeout(helloTimer);
          c.send({ t: 'welcome', you: c.peer, players: this.players, seed: this.seed, fillAi: this.fillAi, mode: this.mode, cond: this.cond } satisfies Msg);
          this.broadcastLobby();
          return;
        }
        if (this.conns.get(c.peer) !== c) return;
        if (m.t === 'state') {
          if (!this.inRace) return;
          // The finish time in a state is set by the host only, from the accepted finish message.
          const st = m.st.slice();
          st[17] = this.finished.get(c.peer) ?? -1;
          // Relay to everyone else, and use it ourselves.
          const fwd: Msg = { t: 'state', id: c.peer, st };
          for (const [id, other] of this.conns) if (id !== c.peer && other.open) other.send(fwd);
          this.on.state?.(c.peer, st);
        } else if (m.t === 'finish') {
          if (!this.inRace || this.finished.has(c.peer)) return;
          const time = this.on.canFinish ? this.on.canFinish(c.peer, m.time, m.pen) : m.time + m.pen;
          if (time === null) return;
          this.finished.set(c.peer, time);
          this.on.finish?.(c.peer, time, m.score, !!m.as);
        } else if (m.t === 'split') {
          if (!this.inRace || this.mode !== 'race' || !splitLimiter.allow()) return;
          const time = this.on.canSplit ? this.on.canSplit(c.peer, m.i, m.time, m.pen) : null;
          if (time === null) return;
          const fwd: Msg = { t: 'split', id: c.peer, i: m.i, time, pen: 0, ...(m.as ? { as: true } : {}) };
          for (const [id, other] of this.conns) if (id !== c.peer && other.open) other.send(fwd);
          this.on.split?.(c.peer, m.i, time, !!m.as);
        } else if (m.t === 'hit') {
          // Race riders are ghosts: no contact, no hits.
          if (!this.inRace || this.mode === 'race' || m.to === c.peer || !hitLimiter.allow()) return;
          const target = this.players.find((p) => p.id === m.to);
          if (!target) return;
          const h: HitData = { x: m.x, z: m.z, rel: m.rel, time: m.time };
          // The sender is the connection, never a name in the message.
          if (target.id === this.selfId || target.ai) this.on.hit?.(c.peer, target.id, h);
          else {
            const other = this.conns.get(target.id);
            if (other?.open) {
              other.send({ t: 'hit', to: target.id, from: c.peer, ...h } satisfies Msg);
              this.stats.sent++;
            }
          }
        }
      } catch {
        /* a bad message must never stop the host */
      }
    });
    const gone = () => {
      clearTimeout(helloTimer);
      this.pending.delete(c);
      // Only the connection that owns the slot frees it.
      if (this.conns.get(c.peer) === c) this.dropClient(c.peer);
    };
    c.on('close', gone);
    c.on('error', gone);
  }

  private rejectAndClose(c: DataConnection, reason: string) {
    if (c.open) c.send({ t: 'reject', reason } satisfies Msg);
    setTimeout(() => c.close(), 300);
  }

  /** Host: drop a client that went silent (an abrupt close can take long to detect). */
  dropPeer(id: string) {
    this.conns.get(id)?.close();
    this.dropClient(id);
  }

  private dropClient(id: string) {
    if (!this.conns.has(id)) return;
    this.conns.delete(id);
    this.players = this.players.filter((p) => p.id !== id);
    this.broadcast({ t: 'left', id });
    this.broadcastLobby();
    this.on.left?.(id);
  }

  setSeed(seed: number) {
    this.seed = seed;
    this.broadcastLobby();
  }

  setFillAi(v: boolean) {
    this.fillAi = v;
    this.broadcastLobby();
  }

  setMode(m: GameMode) {
    this.mode = m;
    this.broadcastLobby();
  }

  /** Host: the track condition every peer rides (the host resolves "the track's own" for the seed). */
  setCondition(c: Condition) {
    if (c === this.cond) return;
    this.cond = c;
    this.broadcastLobby();
  }

  broadcastLobby() {
    if (!this.isHost) return;
    // During a race only 'left' goes out; a lobby message would end the race on clients.
    if (!this.inRace) this.broadcast({ t: 'lobby', players: this.players.filter((p) => !p.ai), seed: this.seed, fillAi: this.fillAi, mode: this.mode, cond: this.cond });
    this.on.lobby?.(this.players, this.seed, this.fillAi, this.mode, this.cond);
  }

  /** Host: start the race for everyone. AI riders fill empty slots when enabled. */
  startRace(countdown: number): PlayerInfo[] {
    const humans = this.players.filter((p) => !p.ai);
    const all = [...humans];
    if (this.fillAi) {
      const used = new Set(humans.map((p) => p.slot));
      let n = 1;
      for (let slot = 0; all.length < MAX_PLAYERS; slot++) {
        if (used.has(slot)) continue;
        all.push({ id: `ai-${n}`, name: AI_NAMES[(n - 1) % AI_NAMES.length], slot, ai: true });
        n++;
      }
    }
    this.players = all;
    this.inRace = true;
    this.finished.clear();
    this.broadcast({ t: 'start', seed: this.seed, players: all, countdown, mode: this.mode, cond: this.cond });
    return all;
  }

  /** Host: back to the lobby after a race. */
  endRace() {
    this.inRace = false;
    this.players = this.players.filter((p) => !p.ai);
    this.broadcastLobby();
  }

  publishResults(rows: ResultRow[], final: boolean) {
    this.broadcast({ t: 'results', rows, final });
  }

  /** Host: the best finisher of the room (Race). */
  publishHotSeat(hot: HotSeatInfo | null) {
    this.broadcast({ t: 'hotseat', hot });
  }

  // ----------------------------------------------------------- client side

  private handleFromHost(m: Msg) {
    this.stats.received++;
    switch (m.t) {
      case 'lobby':
        this.players = m.players;
        this.seed = m.seed;
        this.fillAi = m.fillAi;
        this.mode = m.mode;
        this.cond = m.cond;
        this.on.lobby?.(m.players, m.seed, m.fillAi, m.mode, m.cond);
        break;
      case 'start':
        this.players = m.players;
        this.seed = m.seed;
        this.mode = m.mode;
        this.cond = m.cond;
        this.on.start?.(m.seed, m.players, m.countdown, m.mode, m.cond);
        break;
      case 'state':
        this.on.state?.(m.id, m.st);
        break;
      case 'states':
        for (const [id, st] of m.list) this.on.state?.(id, st);
        break;
      case 'results':
        this.on.results?.(m.rows, m.final);
        break;
      case 'split':
        if (m.id !== this.selfId) this.on.split?.(m.id, m.i, m.time, !!m.as);
        break;
      case 'hotseat':
        this.on.hotseat?.(m.hot);
        break;
      case 'hit':
        if (m.to === this.selfId) this.on.hit?.(m.from, m.to, { x: m.x, z: m.z, rel: m.rel, time: m.time });
        break;
      case 'left':
        this.players = this.players.filter((p) => p.id !== m.id);
        this.on.left?.(m.id);
        break;
      default:
        break;
    }
  }

  // ----------------------------------------------------------- both

  /** Send our own rider state (host also sends AI states in the same message). */
  sendStates(list: [string, NetState][]) {
    if (this.isHost) this.broadcast({ t: 'states', list });
    else if (this.hostConn?.open && list.length) {
      this.hostConn.send({ t: 'state', id: this.selfId, st: list[0][1] } satisfies Msg);
      this.stats.sent++;
    }
  }

  /**
   * Send a hit claim from one of our riders (`from`: our id, or an AI id on the host) to the client that owns `to`.
   * A client sends it to the host, which checks the rate and passes it on.
   */
  sendHit(from: string, to: string, h: HitData) {
    if (this.isHost) {
      const c = this.conns.get(to);
      if (c?.open) {
        c.send({ t: 'hit', to, from, ...h } satisfies Msg);
        this.stats.sent++;
      }
    } else if (this.hostConn?.open && from === this.selfId) {
      this.hostConn.send({ t: 'hit', to, from: '', ...h } satisfies Msg);
      this.stats.sent++;
    }
  }

  /** Our finish: the race clock and the penalty (the result is their sum). */
  sendFinish(time: number, score: number, pen = 0, assisted = false) {
    if (this.isHost) this.on.finish?.(this.selfId, time + pen, score, assisted);
    else this.hostConn?.send({ t: 'finish', id: this.selfId, time, score, pen, ...(assisted ? { as: true } : {}) } satisfies Msg);
  }

  /**
   * Race split of one of our riders (`id`: ours, or an AI rider on the host). The host sends the result (clock plus
   * penalty) to everyone; a client sends its clock and penalty to the host, which checks them.
   */
  sendSplit(id: string, i: number, time: number, pen: number, assisted = false) {
    if (this.isHost) this.broadcast({ t: 'split', id, i, time: time + pen, pen: 0, ...(assisted ? { as: true } : {}) });
    else if (this.hostConn?.open && id === this.selfId) {
      this.hostConn.send({ t: 'split', id: '', i, time, pen, ...(assisted ? { as: true } : {}) } satisfies Msg);
      this.stats.sent++;
    }
  }

  private broadcast(m: Msg) {
    for (const c of this.conns.values()) {
      if (c.open) {
        c.send(m);
        this.stats.sent++;
      }
    }
  }

  get connectedPeers(): number {
    return this.isHost ? this.conns.size : this.hostConn?.open ? 1 : 0;
  }

  close() {
    try {
      this.hostConn?.close();
      for (const c of this.conns.values()) c.close();
      this.peer.destroy();
    } catch {
      /* already closed */
    }
  }
}

/**
 * PeerJS decodes a raw message before our handler runs, and it throws on some bad input
 * (for example the JSON text "null"). An uncaught throw would only log an error, but we drop the message quietly.
 * This wraps a PeerJS internal; when the name is missing, nothing changes.
 */
function guardConnection(c: DataConnection) {
  const o = c as unknown as { _handleDataMessage?: (e: unknown) => void };
  const orig = o._handleDataMessage;
  if (typeof orig !== 'function') return;
  o._handleDataMessage = (e) => {
    try {
      orig.call(c, e);
    } catch (err) {
      console.warn('Dropped a peer message that failed to process', err);
    }
  };
}

export const AI_NAMES = ['Granite', 'Switchback', 'Loam Wolf', 'Ridge Runner', 'Scree', 'Pinecone'];

function describe(type: string): string {
  switch (type) {
    case 'browser-incompatible':
      return 'This browser does not support WebRTC.';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'Lost the connection to the broker.';
    case 'peer-unavailable':
      return 'Room not found. Check the code.';
    case 'unavailable-id':
      return 'That room code is in use. Try again.';
    case 'ssl-unavailable':
      return 'The broker does not support secure connections.';
    default:
      return `Network error (${type}).`;
  }
}
