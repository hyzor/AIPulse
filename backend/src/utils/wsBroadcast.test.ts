import { once } from 'node:events';

import { describe, it, expect, vi } from 'vitest';
import { WebSocketServer, WebSocket } from 'ws';

import { broadcastToSubscribers, sendToClient } from './wsBroadcast';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Minimal stand-in for a `ws` socket: the helpers only touch readyState + send. */
function fakeSocket(readyState: number, sendImpl?: () => void): { ws: WebSocket; send: ReturnType<typeof vi.fn> } {
  const send = vi.fn(sendImpl ?? (() => {}));
  const ws = { readyState, send } as unknown as WebSocket;
  return { ws, send };
}

describe('sendToClient (B9)', () => {
  it('sends to an OPEN socket and returns true', () => {
    const { ws, send } = fakeSocket(WebSocket.OPEN);
    expect(sendToClient(ws, 'hello')).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('hello');
  });

  it('skips a CLOSED socket without calling send and without throwing', () => {
    const { ws, send } = fakeSocket(WebSocket.CLOSED);
    expect(() => sendToClient(ws, 'hello')).not.toThrow();
    expect(sendToClient(ws, 'hello')).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('skips a CLOSING socket without calling send', () => {
    const { ws, send } = fakeSocket(WebSocket.CLOSING);
    expect(sendToClient(ws, 'hello')).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('skips a CONNECTING socket without calling send (ws.send would throw for it)', () => {
    const { ws, send } = fakeSocket(WebSocket.CONNECTING);
    expect(sendToClient(ws, 'hello')).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('returns false instead of throwing when the send itself fails', () => {
    const { ws, send } = fakeSocket(WebSocket.OPEN, () => {
      throw new Error('socket died mid-send');
    });
    expect(() => sendToClient(ws, 'hello')).not.toThrow();
    expect(sendToClient(ws, 'hello')).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('broadcastToSubscribers (B9)', () => {
  it('delivers to every OPEN subscribed client and skips the unsubscribed', () => {
    const a = fakeSocket(WebSocket.OPEN);
    const b = fakeSocket(WebSocket.OPEN);
    const c = fakeSocket(WebSocket.OPEN);
    const clients = new Map<WebSocket, Set<string>>([
      [a.ws, new Set(['NVDA'])],
      [b.ws, new Set(['NVDA', 'AAPL'])],
      [c.ws, new Set(['AAPL'])],
    ]);

    broadcastToSubscribers(clients, 'NVDA', 'msg');

    expect(a.send).toHaveBeenCalledTimes(1);
    expect(b.send).toHaveBeenCalledTimes(1);
    expect(c.send).not.toHaveBeenCalled();
    expect(clients.size).toBe(3);
  });

  it('skips a CLOSED subscribed client without throwing and prunes it from the map', () => {
    const dead = fakeSocket(WebSocket.CLOSED);
    const alive = fakeSocket(WebSocket.OPEN);
    const clients = new Map<WebSocket, Set<string>>([
      [dead.ws, new Set(['NVDA'])],
      [alive.ws, new Set(['NVDA'])],
    ]);

    expect(() => broadcastToSubscribers(clients, 'NVDA', 'msg')).not.toThrow();

    expect(dead.send).not.toHaveBeenCalled();
    expect(alive.send).toHaveBeenCalledTimes(1);
    expect(clients.has(dead.ws)).toBe(false);
    expect(clients.has(alive.ws)).toBe(true);
  });

  it('one throwing send does not abort delivery to later clients, and the thrower is pruned', () => {
    const thrower = fakeSocket(WebSocket.OPEN, () => {
      throw new Error('boom');
    });
    const after = fakeSocket(WebSocket.OPEN);
    const clients = new Map<WebSocket, Set<string>>([
      [thrower.ws, new Set(['NVDA'])],
      [after.ws, new Set(['NVDA'])],
    ]);

    expect(() => broadcastToSubscribers(clients, 'NVDA', 'msg')).not.toThrow();

    expect(thrower.send).toHaveBeenCalledTimes(1);
    expect(after.send).toHaveBeenCalledTimes(1);
    expect(clients.has(thrower.ws)).toBe(false);
    expect(clients.has(after.ws)).toBe(true);
  });

  it('does not touch unsubscribed clients, even if their socket is dead', () => {
    const deadUnsubscribed = fakeSocket(WebSocket.CLOSED);
    const clients = new Map<WebSocket, Set<string>>([
      [deadUnsubscribed.ws, new Set(['AAPL'])],
    ]);

    broadcastToSubscribers(clients, 'NVDA', 'msg');

    expect(deadUnsubscribed.send).not.toHaveBeenCalled();
    // Pruning is scoped to clients a message was attempted for; the
    // 'close' handler owns the rest.
    expect(clients.has(deadUnsubscribed.ws)).toBe(true);
  });

  it('delivers to the surviving client when another disconnects mid-broadcast (real sockets)', async () => {
    const wss = new WebSocketServer({ port: 0 });
    const serverSockets: WebSocket[] = [];
    const bothConnected = new Promise<void>((resolve) => {
      wss.on('connection', (ws) => {
        serverSockets.push(ws);
        if (serverSockets.length === 2) {
          resolve();
        }
      });
    });
    await once(wss, 'listening');
    const { port } = wss.address() as { port: number };

    const c1 = new WebSocket(`ws://127.0.0.1:${port}`);
    const c2 = new WebSocket(`ws://127.0.0.1:${port}`);
    await Promise.all([once(c1, 'open'), once(c2, 'open')]);
    await bothConnected;

    const received: string[] = [];
    c2.on('message', (data) => {
      received.push(data.toString());
    });

    // Client 1 dies abruptly (tab closed / network drop). Its server-side
    // socket is CLOSED by the time the broadcast runs.
    c1.terminate();
    await once(serverSockets[0], 'close');
    expect(serverSockets[0].readyState).toBe(WebSocket.CLOSED);

    // The guard sees the real CLOSED socket, not a fake.
    expect(sendToClient(serverSockets[0], 'x')).toBe(false);

    const clients = new Map<WebSocket, Set<string>>([
      [serverSockets[0], new Set(['NVDA'])],
      [serverSockets[1], new Set(['NVDA'])],
    ]);

    expect(() => broadcastToSubscribers(clients, 'NVDA', '{"type":"quote"}')).not.toThrow();
    await sleep(100);

    expect(received).toEqual(['{"type":"quote"}']);
    expect(clients.has(serverSockets[0])).toBe(false);
    expect(clients.has(serverSockets[1])).toBe(true);

    c2.close();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });
});
