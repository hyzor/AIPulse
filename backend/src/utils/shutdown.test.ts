import { createServer } from 'http';
import net from 'node:net';

import { describe, it, expect } from 'vitest';
import { WebSocketServer } from 'ws';

import { closeHttpServer, closeWebSocketServer, withTimeout } from './shutdown';

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

describe('withTimeout', () => {
  it('resolves with the value when the promise settles in time', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000, 'test')).resolves.toBe(42);
  });

  it('rejects with a labelled error when the promise hangs', async () => {
    const never = new Promise<never>(() => {});
    await expect(withTimeout(never, 50, 'Hanging step')).rejects.toThrow(
      '[Shutdown] Hanging step timed out after 50ms',
    );
  });

  it('propagates the inner rejection instead of timing out', async () => {
    await expect(
      withTimeout(Promise.reject(new Error('boom')), 1000, 'test'),
    ).rejects.toThrow('boom');
  });
});

describe('closeHttpServer', () => {
  it('resolves immediately when the server never listened', async () => {
    const server = createServer();
    await expect(closeHttpServer(server, 1000)).resolves.toBeUndefined();
  });

  it('closes an idle listening server', async () => {
    const server = createServer((_req, res) => res.end('ok'));
    const port = await freePort();
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    await expect(closeHttpServer(server, 1000)).resolves.toBeUndefined();
    expect(server.listening).toBe(false);
  });

  it('waits for an in-flight request to finish instead of cutting it off', async () => {
    let handlerStarted = false;
    const server = createServer((_req, res) => {
      // A slow handler: the request is in flight while shutdown runs.
      handlerStarted = true;
      setTimeout(() => res.end('ok'), 300);
    });
    const port = await freePort();
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

    const socket = net.connect(port, '127.0.0.1');
    await new Promise<void>((resolve) => socket.on('connect', resolve));
    socket.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    // Wait until the server is actually processing the request: closing
    // before the request is parsed would let Node destroy the idle socket.
    while (!handlerStarted) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    let closed = false;
    const closePromise = closeHttpServer(server, 5000).then(() => { closed = true; });

    // Still waiting while the handler runs.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(closed).toBe(false);

    const body = await new Promise<string>((resolve) => {
      let data = '';
      socket.on('data', (chunk: Buffer) => { data += chunk.toString(); });
      socket.on('close', () => resolve(data));
    });
    await closePromise;
    expect(closed).toBe(true);
    expect(body).toContain('ok');
    expect(server.listening).toBe(false);
  });

  it('times out instead of hanging on a request that never finishes', async () => {
    let handlerStarted = false;
    const server = createServer((_req, _res) => {
      // Never responds: the request stays in flight forever.
      handlerStarted = true;
    });
    const port = await freePort();
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

    const socket = net.connect(port, '127.0.0.1');
    await new Promise<void>((resolve) => socket.on('connect', resolve));
    socket.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    while (!handlerStarted) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    await expect(closeHttpServer(server, 50)).rejects.toThrow('HTTP server close timed out');
    socket.destroy();
    // Let the first close() finish now the socket is gone, so no handle
    // lingers after the test.
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
});

describe('closeWebSocketServer', () => {
  it('closes a WebSocket server with no clients', async () => {
    const httpServer = createServer();
    const port = await freePort();
    await new Promise<void>((resolve) => httpServer.listen(port, '127.0.0.1', resolve));
    const wss = new WebSocketServer({ server: httpServer });
    await expect(closeWebSocketServer(wss, 1000)).resolves.toBeUndefined();
    httpServer.close();
  });
});
