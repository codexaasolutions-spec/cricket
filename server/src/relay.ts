// /ws/relay — forwards opaque frames between one camera phone (host) and its scoring phones
// (controllers) inside a room. Pairing secrets never reach the relay; every frame after the handshake
// is HMAC-signed end-to-end by the phones, so the relay cannot forge or alter scoring commands.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { WebSocket, RawData } from 'ws';
import type { Config } from './config.js';
import { log } from './log.js';

interface Room {
  tokenHash: Buffer;
  host: WebSocket | null;
  controllers: Map<string, WebSocket>;
  lastActive: number;
}

const MAX_FRAME = 1024 * 1024;
const ROOM_RE = /^[A-Z0-9]{6,16}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const ROOM_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_BACKLOG = 8 * 1024 * 1024;

function send(ws: WebSocket, text: string): boolean {
  if (ws.readyState !== ws.OPEN) return false;
  if (ws.bufferedAmount + Buffer.byteLength(text) > MAX_BACKLOG) {
    log.warn('relay backpressure: reconnect required', { queuedBytes: ws.bufferedAmount });
    ws.terminate(); return false;
  }
  ws.send(text, (error) => { if (error) ws.terminate(); });
  return true;
}

const hash = (t: string) => createHash('sha256').update(t).digest();

export class Relay {
  readonly rooms = new Map<string, Room>();
  private gc: ReturnType<typeof setInterval>;

  constructor(private readonly cfg: Config) {
    this.gc = setInterval(() => this.collect(), 60_000);
    this.gc.unref();
  }

  stop() { clearInterval(this.gc); for (const r of this.rooms.values()) { r.host?.close(1001); for (const c of r.controllers.values()) c.close(1001); } this.rooms.clear(); }

  private collect() {
    const now = Date.now();
    for (const [id, r] of this.rooms) if (!r.host && r.controllers.size === 0 && now - r.lastActive > ROOM_TTL_MS) this.rooms.delete(id);
  }

  accept(ws: WebSocket, params: URLSearchParams, ip: string) {
    const role = params.get('role');
    const room = (params.get('room') ?? '').toUpperCase();
    const reject = (reason: string, code = 4400) => { try { ws.send(JSON.stringify({ relay: 'error', reason })); ws.close(code, reason.slice(0, 120)); } catch { /* ignore */ } };
    if (!ROOM_RE.test(room)) return reject('Bad room id');
    if (role === 'host') return this.acceptHost(ws, room, params.get('token') ?? '', ip, reject);
    if (role === 'controller') return this.acceptController(ws, room, reject);
    reject('Bad role');
  }

  private acceptHost(ws: WebSocket, roomId: string, token: string, ip: string, reject: (r: string, c?: number) => void) {
    if (!TOKEN_RE.test(token)) return reject('Bad host token');
    let room = this.rooms.get(roomId);
    const th = hash(token);
    if (room) {
      if (!timingSafeEqual(room.tokenHash, th)) return reject('This room belongs to another camera phone', 4403);
      if (room.host) { try { room.host.close(4409, 'Replaced by a newer connection'); } catch { /* ignore */ } }
    } else {
      if (this.rooms.size >= this.cfg.maxRooms) return reject('Relay is full', 4503);
      room = { tokenHash: th, host: null, controllers: new Map(), lastActive: Date.now() };
      this.rooms.set(roomId, room);
    }
    const r = room;
    r.host = ws;
    r.lastActive = Date.now();
    ws.send(JSON.stringify({ relay: 'ready' }));
    log.info('relay host online', { room: roomId, ip });
    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (r.host !== ws || isBinary) return;
      const text = data.toString();
      if (Buffer.byteLength(text) > MAX_FRAME * 2) { ws.close(1009, 'Relay envelope too large'); return; }
      let m: { type?: string; conn?: string; data?: unknown };
      try { m = JSON.parse(text); } catch { return; }
      const c = typeof m.conn === 'string' ? r.controllers.get(m.conn) : undefined;
      if (!c) return;
      r.lastActive = Date.now();
      if (m.type === 'data' && typeof m.data === 'string') {
        if (Buffer.byteLength(m.data) > MAX_FRAME) { c.close(1009, 'Frame too large; resync required'); return; }
        send(c, m.data);
      }
      else if (m.type === 'close') { r.controllers.delete(m.conn!); try { c.close(1000, 'Closed by camera phone'); } catch { /* ignore */ } }
    });
    ws.on('close', () => {
      if (r.host !== ws) return;
      r.host = null;
      r.lastActive = Date.now();
      for (const c of r.controllers.values()) { try { c.close(4410, 'Camera phone went offline'); } catch { /* ignore */ } }
      r.controllers.clear();
    });
  }

  private acceptController(ws: WebSocket, roomId: string, reject: (r: string, c?: number) => void) {
    const r = this.rooms.get(roomId);
    if (!r || !r.host || r.host.readyState !== r.host.OPEN) return reject('Camera phone is not online', 4404);
    if (r.controllers.size >= this.cfg.maxControllersPerRoom) return reject('Too many scoring phones connected', 4429);
    const conn = randomBytes(9).toString('base64url');
    r.controllers.set(conn, ws);
    r.lastActive = Date.now();
    ws.send(JSON.stringify({ relay: 'ready' }));
    send(r.host, JSON.stringify({ type: 'open', conn, remote: 'relay' }));
    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) return;
      const text = data.toString();
      if (Buffer.byteLength(text) > MAX_FRAME) { ws.close(1009, 'Frame too large'); return; }
      r.lastActive = Date.now();
      if (r.host && r.host.readyState === r.host.OPEN) send(r.host, JSON.stringify({ type: 'data', conn, data: text }));
    });
    ws.on('close', () => {
      if (r.controllers.get(conn) !== ws) return;
      r.controllers.delete(conn);
      if (r.host && r.host.readyState === r.host.OPEN) send(r.host, JSON.stringify({ type: 'close', conn }));
    });
  }
}
