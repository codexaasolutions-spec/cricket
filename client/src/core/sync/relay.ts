// Browser transports to the gateway's WebSocket relay (/ws/relay). The relay only forwards opaque
// frames between one host and its controllers inside a room; it cannot read pairing secrets or forge
// frames (all of that is end-to-end HMAC between the phones).
import { BufferedPipe, type Pipe } from './protocol';
const MAX_BACKLOG = 8 * 1024 * 1024;
function send(ws: WebSocket, text: string) {
  if (ws.readyState !== WebSocket.OPEN) throw new Error('Relay offline');
  if (ws.bufferedAmount + new TextEncoder().encode(text).length > MAX_BACKLOG) { ws.close(1009, 'Scoring link congested; resync required'); throw new Error('Scoring link congested'); }
  ws.send(text);
}

export function relayUrl(base: string, params: Record<string, string>): string {
  const u = new URL('/ws/relay', base);
  u.protocol = u.protocol === 'https:' ? 'wss:' : u.protocol === 'http:' ? 'ws:' : u.protocol;
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

/** Controller side: one WebSocket = one pipe to the host. */
export function connectControllerPipe(base: string, room: string, timeoutMs = 6000): Promise<Pipe> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(relayUrl(base, { role: 'controller', room }));
    let opened = false;
    const pipe = new BufferedPipe((t) => send(ws, t), () => { try { ws.close(1000); } catch { /* ignore */ } });
    const to = setTimeout(() => { if (!opened) { ws.close(); reject(new Error('Gateway not reachable')); } }, timeoutMs);
    ws.onmessage = (e) => {
      const text = typeof e.data === 'string' ? e.data : '';
      if (!opened) {
        // First frame from the relay is its own status line.
        try {
          const m = JSON.parse(text);
          if (m?.relay === 'ready') { opened = true; clearTimeout(to); resolve(pipe); return; }
          if (m?.relay === 'error') { clearTimeout(to); reject(new Error(m.reason || 'Relay error')); ws.close(); return; }
        } catch { /* fallthrough */ }
        return;
      }
      pipe.deliver(text);
    };
    ws.onclose = (e) => {
      clearTimeout(to);
      if (!opened) reject(new Error(e.reason || 'Camera phone is not online'));
      else pipe.deliverClose(e.reason || 'Connection lost');
    };
    ws.onerror = () => undefined;
  });
}

/** Host side: one WebSocket multiplexes every controller connection of the room. */
export class RelayHost {
  private ws: WebSocket | null = null;
  private pipes = new Map<string, BufferedPipe>();
  private stopped = false;
  private backoff = 500;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  onStatus: ((online: boolean, detail: string | null) => void) | null = null;

  constructor(private readonly base: string, private readonly room: string, private readonly token: string, private readonly onPipe: (pipe: Pipe, remote: string) => void) {}

  start() { if (this.ws || this.reconnectTimer) return; this.stopped = false; this.open(); }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.reconnectTimer = this.readyTimer = null;
    for (const p of this.pipes.values()) p.deliverClose('Host stopped');
    this.pipes.clear();
    const ws = this.ws; this.ws = null; ws?.close(1000);
  }

  private open() {
    const ws = new WebSocket(relayUrl(this.base, { role: 'host', room: this.room, token: this.token }));
    this.ws = ws;
    this.readyTimer = setTimeout(() => { if (this.ws === ws) ws.close(4000, 'Relay handshake timed out'); }, 6000);
    ws.onmessage = (e) => {
      if (this.ws !== ws || this.stopped) return;
      let m: { relay?: string; type?: string; conn?: string; data?: string; reason?: string; remote?: string };
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m.relay === 'ready') { if (this.readyTimer) clearTimeout(this.readyTimer); this.readyTimer = null; this.backoff = 500; this.onStatus?.(true, null); return; }
      if (m.relay === 'error') { this.onStatus?.(false, m.reason ?? 'Relay error'); ws.close(); return; }
      const conn = m.conn;
      if (!conn) return;
      if (m.type === 'open') {
        const pipe = new BufferedPipe(
          (t) => { if (this.ws !== ws) throw new Error('Relay session replaced'); send(ws, JSON.stringify({ type: 'data', conn, data: t })); },
          () => {
            if (!this.pipes.has(conn)) return;
            this.pipes.delete(conn);
            if (this.ws === ws && ws.readyState === WebSocket.OPEN) send(ws, JSON.stringify({ type: 'close', conn }));
            queueMicrotask(() => pipe.deliverClose('Closed'));
          },
        );
        this.pipes.set(conn, pipe);
        this.onPipe(pipe, m.remote ?? 'relay');
      } else if (m.type === 'data' && typeof m.data === 'string') {
        this.pipes.get(conn)?.deliver(m.data);
      } else if (m.type === 'close') {
        const p = this.pipes.get(conn);
        this.pipes.delete(conn);
        p?.deliverClose(m.reason ?? 'Controller disconnected');
      }
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.readyTimer) clearTimeout(this.readyTimer); this.readyTimer = null;
      for (const p of this.pipes.values()) p.deliverClose('Relay connection lost');
      this.pipes.clear();
      this.onStatus?.(false, e.reason || 'Gateway connection lost');
      if (!this.stopped) {
        this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; if (!this.stopped) this.open(); }, this.backoff);
        this.backoff = Math.min(this.backoff * 2, 8000);
      }
    };
    ws.onerror = () => undefined;
  }
}
