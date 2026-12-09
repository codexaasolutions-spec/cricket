// Port of SyncTest.kt — two "phones" in one process connected through in-memory pipes
// (the same protocol code runs over the gateway WebSocket relay in production; see server tests).
import { afterEach, describe, expect, it } from 'vitest';
import { Ball, Ev, MatchConfig, MatchEngine, ballInput, decodeMatch, matchRules, playerRef, teamSheet } from '../src/core/scoring';
import {
  MatchCommandHandler, PairingInfo, PairingSecrets, SyncController, SyncHost, pipePair,
  type Ack, type Command, type CommandHandler, type ConnectionState, type SyncControllerListener,
} from '../src/core/sync';

const team = (id: string) => teamSheet({ id, name: `Team ${id}`, shortName: id.toUpperCase(), players: Array.from({ length: 11 }, (_, i) => playerRef({ id: `${id}${i + 1}`, name: `P${id}${i + 1}` })) });
const config = new MatchConfig({ id: 'm', title: 'Sync test', teamA: team('a'), teamB: team('b'), rules: matchRules({ oversPerInnings: 20 }), tossWinnerId: 'a', tossDecision: 'BAT' });

const hosts: SyncHost[] = [];
const clients: SyncController[] = [];
afterEach(() => { clients.splice(0).forEach((c) => c.stop()); hosts.splice(0).forEach((h) => h.stop()); });

class Recorder implements SyncControllerListener {
  acks: Ack[] = [];
  states: ConnectionState[] = [];
  lastDetail: string | null = null;
  snapshot: string | null = null;
  onState(s: ConnectionState, d: string | null) { this.states.push(s); this.lastDetail = d; }
  onAck(a: Ack) { this.acks.push(a); }
  onSnapshot(_v: number, data: string) { this.snapshot = data; }
}

async function waitFor(cond: () => boolean, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function startHost(engine: MatchEngine, secrets = PairingSecrets.generate(), hook?: (c: Command) => void) {
  const base = new MatchCommandHandler(() => engine);
  const handler: CommandHandler = {
    handle: (d, c) => { const a = base.handle(d, c); hook?.(c); return a; },
    snapshot: () => base.snapshot(),
  };
  const host = new SyncHost(secrets, handler);
  hosts.push(host);
  return { host, info: PairingInfo.forQr('ROOMTEST', secrets, 'Test ground') };
}

function client(host: SyncHost, info: PairingInfo, rec: Recorder, deviceId = 'scorer-1') {
  const connect = async () => { const [a, b] = pipePair(); host.accept(a); return b; };
  const c = new SyncController(info, deviceId, 'Scorer phone', connect, rec);
  clients.push(c);
  c.start();
  return c;
}

const started = () => { const e = new MatchEngine(config); e.apply(Ev.startInnings('s', 0, 'a', 'a1', 'a2', 'b1')); return e; };

describe('Two-phone sync protocol', () => {
  it('QR link round trip and rejects foreign links', () => {
    const secrets = PairingSecrets.generate();
    const info = PairingInfo.forQr('ABCD2345', secrets, 'Lahore Ground');
    const url = PairingInfo.toUrl(info, 'https://studio.example/');
    expect(url).toContain('#');
    expect(url.split('#')[0]).not.toContain(PairingInfo.parse(url).secret.length.toString() + 'x'); // secret only in fragment
    const back = PairingInfo.parse(url);
    expect(back.room).toBe('ABCD2345');
    expect([...back.secret]).toEqual([...info.secret]);
    expect(back.sessionName).toBe('Lahore Ground');
    expect(back.expiresAtMillis).toBe(info.expiresAtMillis);
    expect(() => PairingInfo.parse('https://evil.example/?h=x')).toThrow();
    expect(new URL(url).search).not.toContain('s=');
  });

  it('pairs, applies events in order and pushes snapshots', async () => {
    const engine = started();
    const { host, info } = startHost(engine);
    const rec = new Recorder();
    const c = client(host, info, rec);
    await waitFor(() => rec.states.includes('CONNECTED'));
    const runs = [1, 4, 0, 6, 2, 3];
    runs.forEach((r, i) => c.send(MatchCommandHandler.eventCommand(`cmd-${i}`, Ev.ball(`ball-${i}`, 0, Ball.runs(r)))));
    await waitFor(() => rec.acks.length === runs.length);
    expect(rec.acks.every((a) => a.status === 'APPLIED')).toBe(true);
    expect(engine.state.current!.runs).toBe(16);
    expect(engine.getEvents().slice(1).map((e) => e.id)).toEqual(runs.map((_, i) => `ball-${i}`));
    await waitFor(() => rec.snapshot != null && decodeMatch(rec.snapshot).events.length === 7);
    const { config: cfg, events } = decodeMatch(rec.snapshot!);
    expect(new MatchEngine(cfg, events).state.current!.runs).toBe(engine.state.current!.runs);
    c.send(MatchCommandHandler.eventCommand('cmd-7', Ev.ball('ball-7', 0, Ball.dot())));
    await waitFor(() => rec.acks.length === runs.length + 1);
    expect(rec.acks[rec.acks.length - 1].status).toBe('REJECTED');
  });

  it('command resent after disconnect is applied exactly once', async () => {
    const engine = started();
    let calls = 0;
    let hostRef: SyncHost | null = null;
    const { host, info } = startHost(engine, undefined, (cmd) => { if (cmd.id === 'six' && ++calls === 1) hostRef!.disconnectAll('network blip'); });
    hostRef = host;
    const rec = new Recorder();
    const c = client(host, info, rec);
    await waitFor(() => rec.states.includes('CONNECTED'));
    c.send(MatchCommandHandler.eventCommand('six', Ev.ball('ball-six', 0, Ball.runs(6))));
    await waitFor(() => rec.acks.some((a) => a.commandId === 'six'));
    expect(rec.acks.find((a) => a.commandId === 'six')!.status).toBe('DUPLICATE');
    expect(engine.state.current!.runs).toBe(6);
    expect(engine.getEvents().length).toBe(2);
    expect(rec.states.filter((s) => s === 'CONNECTED').length).toBeGreaterThanOrEqual(2);
    c.send(MatchCommandHandler.eventCommand('four', Ev.ball('ball-four', 0, Ball.runs(4))));
    await waitFor(() => rec.acks.some((a) => a.commandId === 'four'));
    expect(engine.state.current!.runs).toBe(10);
  });

  it('duplicate undo does not undo twice', async () => {
    const engine = started();
    const { host, info } = startHost(engine);
    const rec = new Recorder();
    const c = client(host, info, rec);
    await waitFor(() => rec.states.includes('CONNECTED'));
    c.send(MatchCommandHandler.eventCommand('c1', Ev.ball('b1', 0, Ball.runs(1))));
    c.send(MatchCommandHandler.eventCommand('c2', Ev.ball('b2', 0, Ball.runs(2))));
    const undo = MatchCommandHandler.undoCommand('u1', 'b2');
    c.send(undo); c.send(undo);
    await waitFor(() => rec.acks.length === 4);
    expect(rec.acks.map((a) => a.status)).toEqual(['APPLIED', 'APPLIED', 'APPLIED', 'DUPLICATE']);
    expect(engine.state.current!.runs).toBe(1);
  });

  it('stale undo and illegal events are rejected', async () => {
    const engine = started();
    const { host, info } = startHost(engine);
    const rec = new Recorder();
    const c = client(host, info, rec);
    await waitFor(() => rec.states.includes('CONNECTED'));
    engine.apply(Ev.ball('local', 0, Ball.runs(4)));
    c.send(MatchCommandHandler.undoCommand('u', 's'));
    c.send(MatchCommandHandler.eventCommand('bad', Ev.ball('x', 0, ballInput({ extra: 'WIDE', wicket: { kind: 'BOWLED', playerOutId: null, fielderId: null } }))));
    await waitFor(() => rec.acks.length === 2);
    expect(rec.acks.every((a) => a.status === 'REJECTED')).toBe(true);
    expect(engine.state.current!.runs).toBe(4);
  });

  it('wrong secret is rejected', async () => {
    const engine = started();
    const { host, info } = startHost(engine);
    const rec = new Recorder();
    client(host, { ...info, secret: new Uint8Array(32).fill(7) }, rec);
    await waitFor(() => rec.states.includes('AUTH_FAILED'));
    expect(rec.lastDetail).toBe('Wrong pairing code');
    expect(engine.getEvents().length).toBe(1);
  });

  it('manual code works and is rate limited', async () => {
    const engine = started();
    const secrets = PairingSecrets.generate();
    const { host } = startHost(engine, secrets);
    const good = new Recorder();
    client(host, PairingInfo.forManualCode('roomtest', secrets.manualCode.toLowerCase()), good, 'manual-dev');
    await waitFor(() => good.states.includes('CONNECTED'));
    for (let i = 0; i < 5; i++) {
      const bad = new Recorder();
      client(host, PairingInfo.forManualCode('roomtest', `WRONGCODE${i}`), bad, 'attacker');
      await waitFor(() => bad.states.includes('AUTH_FAILED'));
    }
    const late = new Recorder();
    client(host, PairingInfo.forManualCode('roomtest', secrets.manualCode), late, 'late-dev');
    await waitFor(() => late.states.includes('AUTH_FAILED'));
    expect(late.lastDetail).toContain('Too many');
  });

  it('expired code rejects new devices but trusted device reconnects', async () => {
    const engine = started();
    const now = Date.now();
    const secrets = PairingSecrets.generate(1500, now);
    const { host, info } = startHost(engine, secrets);
    const rec = new Recorder();
    client(host, info, rec, 'trusted');
    await waitFor(() => rec.states.includes('CONNECTED'));
    await waitFor(() => Date.now() > now + 1600);
    const newcomer = new Recorder();
    client(host, info, newcomer, 'newcomer');
    await waitFor(() => newcomer.states.includes('AUTH_FAILED'));
    expect(newcomer.lastDetail).toContain('expired');
    host.disconnectAll();
    await waitFor(() => rec.states.filter((s) => s === 'CONNECTED').length >= 2);
  });

  it('camera phone keeps scoring when controller disappears', async () => {
    const engine = started();
    const { host, info } = startHost(engine);
    const rec = new Recorder();
    const c = client(host, info, rec);
    await waitFor(() => rec.states.includes('CONNECTED'));
    c.stop();
    await waitFor(() => host.connectedDevices.length === 0);
    expect(engine.apply(Ev.ball('manual', 0, Ball.runs(2))).kind).toBe('Applied');
    host.publishSnapshot();
    expect(engine.state.current!.runs).toBe(2);
  });

  it('tampered frames are refused', async () => {
    const engine = started();
    const { host, info } = startHost(engine);
    const rec = new Recorder();
    let tamper = false;
    const connect = async () => {
      const [a, b] = pipePair();
      const realSend = b.send;
      b.send = (t) => {
        if (tamper && t.includes('"seq"')) { const o = JSON.parse(t); o.body = o.body.replace('"runs":1', '"runs":6'); t = JSON.stringify(o); }
        realSend(t);
      };
      host.accept(a);
      return b;
    };
    const c = new SyncController(info, 'dev', 'Phone', connect, rec);
    clients.push(c);
    c.start();
    await waitFor(() => rec.states.includes('CONNECTED'));
    tamper = true;
    c.send(MatchCommandHandler.eventCommand('t1', Ev.ball('tb', 0, Ball.runs(1))));
    await waitFor(() => rec.states.filter((s) => s === 'DISCONNECTED').length >= 1);
    expect(engine.state.current!.runs).toBe(0);
  });
});
