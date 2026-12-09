// /ws/relay — forwards opaque frames between one camera phone (host) and its scoring phones
// (controllers) inside a room. Pairing secrets never reach the relay; every frame after the handshake
// is HMAC-signed end-to-end by the phones, so the relay cannot forge or alter scoring commands.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { log } from './log.js';
const MAX_FRAME = 1024 * 1024;
const ROOM_RE = /^[A-Z0-9]{6,16}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
const ROOM_TTL_MS = 12 * 60 * 60 * 1000;
const hash = (t) => createHash('sha256').update(t).digest();
export class Relay {
    cfg;
    rooms = new Map();
    gc;
    constructor(cfg) {
        this.cfg = cfg;
        this.gc = setInterval(() => this.collect(), 60_000);
        this.gc.unref();
    }
    stop() { clearInterval(this.gc); for (const r of this.rooms.values()) {
        r.host?.close(1001);
        for (const c of r.controllers.values())
            c.close(1001);
    } this.rooms.clear(); }
    collect() {
        const now = Date.now();
        for (const [id, r] of this.rooms)
            if (!r.host && r.controllers.size === 0 && now - r.lastActive > ROOM_TTL_MS)
                this.rooms.delete(id);
    }
    accept(ws, params, ip) {
        const role = params.get('role');
        const room = (params.get('room') ?? '').toUpperCase();
        const reject = (reason, code = 4400) => { try {
            ws.send(JSON.stringify({ relay: 'error', reason }));
            ws.close(code, reason.slice(0, 120));
        }
        catch { /* ignore */ } };
        if (!ROOM_RE.test(room))
            return reject('Bad room id');
        if (role === 'host')
            return this.acceptHost(ws, room, params.get('token') ?? '', ip, reject);
        if (role === 'controller')
            return this.acceptController(ws, room, reject);
        reject('Bad role');
    }
    acceptHost(ws, roomId, token, ip, reject) {
        if (!TOKEN_RE.test(token))
            return reject('Bad host token');
        let room = this.rooms.get(roomId);
        const th = hash(token);
        if (room) {
            if (!timingSafeEqual(room.tokenHash, th))
                return reject('This room belongs to another camera phone', 4403);
            if (room.host) {
                try {
                    room.host.close(4409, 'Replaced by a newer connection');
                }
                catch { /* ignore */ }
            }
        }
        else {
            if (this.rooms.size >= this.cfg.maxRooms)
                return reject('Relay is full', 4503);
            room = { tokenHash: th, host: null, controllers: new Map(), lastActive: Date.now() };
            this.rooms.set(roomId, room);
        }
        const r = room;
        r.host = ws;
        r.lastActive = Date.now();
        ws.send(JSON.stringify({ relay: 'ready' }));
        log.info('relay host online', { room: roomId, ip });
        ws.on('message', (data, isBinary) => {
            if (isBinary)
                return;
            const text = data.toString();
            if (text.length > MAX_FRAME * 2)
                return;
            let m;
            try {
                m = JSON.parse(text);
            }
            catch {
                return;
            }
            const c = typeof m.conn === 'string' ? r.controllers.get(m.conn) : undefined;
            if (!c)
                return;
            r.lastActive = Date.now();
            if (m.type === 'data' && typeof m.data === 'string' && m.data.length <= MAX_FRAME)
                c.send(m.data);
            else if (m.type === 'close') {
                r.controllers.delete(m.conn);
                try {
                    c.close(1000, 'Closed by camera phone');
                }
                catch { /* ignore */ }
            }
        });
        ws.on('close', () => {
            if (r.host !== ws)
                return;
            r.host = null;
            r.lastActive = Date.now();
            for (const c of r.controllers.values()) {
                try {
                    c.close(4410, 'Camera phone went offline');
                }
                catch { /* ignore */ }
            }
            r.controllers.clear();
        });
    }
    acceptController(ws, roomId, reject) {
        const r = this.rooms.get(roomId);
        if (!r || !r.host || r.host.readyState !== r.host.OPEN)
            return reject('Camera phone is not online', 4404);
        if (r.controllers.size >= this.cfg.maxControllersPerRoom)
            return reject('Too many scoring phones connected', 4429);
        const conn = randomBytes(9).toString('base64url');
        r.controllers.set(conn, ws);
        r.lastActive = Date.now();
        ws.send(JSON.stringify({ relay: 'ready' }));
        r.host.send(JSON.stringify({ type: 'open', conn, remote: 'relay' }));
        ws.on('message', (data, isBinary) => {
            if (isBinary)
                return;
            const text = data.toString();
            if (text.length > MAX_FRAME) {
                ws.close(1009, 'Frame too large');
                return;
            }
            r.lastActive = Date.now();
            if (r.host && r.host.readyState === r.host.OPEN)
                r.host.send(JSON.stringify({ type: 'data', conn, data: text }));
        });
        ws.on('close', () => {
            if (r.controllers.get(conn) !== ws)
                return;
            r.controllers.delete(conn);
            if (r.host && r.host.readyState === r.host.OPEN)
                r.host.send(JSON.stringify({ type: 'close', conn }));
        });
    }
}
//# sourceMappingURL=relay.js.map