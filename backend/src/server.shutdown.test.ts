import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, it, expect, afterEach } from 'vitest';

// Integration tests for the B12 shutdown path: boot the real server (tsx)
// against a minimal in-test fake Redis and a dead Postgres, then SIGTERM it
// and assert it actually exits — with the right code — inside the shutdown
// budget. No real Redis or Postgres is needed.
//
// The fake Redis answers only what node-redis issues at connect/boot:
// HELLO, PING, CLIENT, SELECT, INFO, KEYS, GET/SET, QUIT. Everything else
// gets a benign +OK, exactly like the scratch fake used for manual boot
// verification.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tsxBin = path.join(repoRoot, 'node_modules', '.bin', 'tsx');
const serverEntry = path.join(repoRoot, 'backend', 'src', 'server.ts');
const nodeBin = process.execPath;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function respSimple(s: string): string { return `+${s}\r\n`; }
function respInt(n: number): string { return `:${n}\r\n`; }
function respBulk(s: string | null): string {
  if (s === null || s === undefined) { return '$-1\r\n'; }
  const b = Buffer.from(String(s));
  return `$${b.length}\r\n${b.toString()}\r\n`;
}
function respMap(pairs: [string, string][]): string {
  let out = `%${pairs.length}\r\n`;
  for (const [k, v] of pairs) { out += respBulk(k) + respBulk(v); }
  return out;
}

function parseCommands(buf: Buffer): { cmds: string[][]; rest: Buffer } {
  const cmds: string[][] = [];
  let s = buf.toString('utf8');
  while (s.length > 0) {
    if (s.startsWith('*')) {
      const endHeader = s.indexOf('\r\n');
      if (endHeader === -1) { break; }
      const count = parseInt(s.slice(1, endHeader), 10);
      let rest = s.slice(endHeader + 2);
      const args: string[] = [];
      let ok = true;
      for (let i = 0; i < count; i++) {
        if (!rest.startsWith('$')) { ok = false; break; }
        const e = rest.indexOf('\r\n');
        if (e === -1) { ok = false; break; }
        const len = parseInt(rest.slice(1, e), 10);
        const val = rest.slice(e + 2, e + 2 + len);
        if (val.length < len || rest.slice(e + 2 + len, e + 4 + len) !== '\r\n') { ok = false; break; }
        args.push(val);
        rest = rest.slice(e + 4 + len);
      }
      if (!ok) { break; }
      cmds.push(args);
      s = rest;
    } else {
      const e = s.indexOf('\r\n');
      if (e === -1) { break; }
      const line = s.slice(0, e).trim();
      if (line) { cmds.push(line.split(/\s+/)); }
      s = s.slice(e + 2);
    }
  }
  return { cmds, rest: Buffer.from(s, 'utf8') };
}

function fakeRedisReply(cmd: string[]): string {
  const c = (cmd[0] || '').toUpperCase();
  switch (c) {
    case 'HELLO':
      return respMap([['server', 'redis'], ['version', '7.0.0'], ['proto', '3'], ['mode', 'standalone']]);
    case 'PING':
      return cmd.length > 1 ? respBulk(cmd[1] ?? null) : respSimple('PONG');
    case 'KEYS':
      return '*0\r\n';
    case 'GET':
      return respBulk(null);
    case 'SET':
      return respSimple('OK');
    case 'DEL':
      return respInt(0);
    case 'QUIT':
      return respSimple('OK');
    case 'HGETALL':
      return '*0\r\n';
    case 'INFO':
      return respBulk('# Server\r\nredis_version:7.0.0\r\n');
    default:
      return respSimple('OK');
  }
}

interface FakeRedis {
  port: number;
  kill: () => void;
}

async function startFakeRedis(): Promise<FakeRedis> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buf: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const { cmds, rest } = parseCommands(buf);
      buf = rest;
      for (const cmd of cmds) {
        socket.write(fakeRedisReply(cmd));
      }
    });
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
  });
  return {
    port,
    kill: () => {
      for (const s of sockets) { s.destroy(); }
      server.close();
    },
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

interface SpawnedServer {
  child: ReturnType<typeof spawn>;
  output: () => string;
}

function spawnServer(env: Record<string, string | undefined>): SpawnedServer {
  let output = '';
  const child = spawn(nodeBin, [tsxBin, serverEntry], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  });
  child.stdout?.on('data', (d: Buffer) => { output += d.toString(); });
  child.stderr?.on('data', (d: Buffer) => { output += d.toString(); });
  return { child, output: () => output };
}

async function waitForHealth(port: number, timeoutMs = 30000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) { return true; }
    } catch {
      // Not up yet.
    }
    await sleep(500);
  }
  return false;
}

function waitForExit(
  child: ReturnType<typeof spawn>,
  timeoutMs: number,
): Promise<{ exited: boolean; code: number | null }> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ exited: false, code: null });
      }
    }, timeoutMs);
    child.once('exit', (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve({ exited: true, code });
      }
    });
  });
}

const children: ReturnType<typeof spawn>[] = [];
const fakes: FakeRedis[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) { child.kill('SIGKILL'); }
  }
  for (const fake of fakes.splice(0)) { fake.kill(); }
});

// The whole shutdown budget is 30s (SHUTDOWN_TOTAL_TIMEOUT_MS); every
// scenario below must exit well inside it.
describe('server shutdown (B12)', () => {
  it('SIGTERM with Redis up and DB down exits 0 inside the budget', async () => {
    const fake = await startFakeRedis();
    fakes.push(fake);
    const port = await freePort();
    const { child } = spawnServer({
      PORT: String(port),
      DATABASE_URL: 'postgres://aipulse:fake@127.0.0.1:5999/aipulse',
      REDIS_URL: `redis://127.0.0.1:${fake.port}`,
      REDIS_CONNECT_TIMEOUT_MS: '5000',
    });
    children.push(child);

    expect(await waitForHealth(port)).toBe(true);

    const start = Date.now();
    child.kill('SIGTERM');
    const result = await waitForExit(child, 30000);
    expect(result.exited).toBe(true);
    expect(result.code).toBe(0);
    expect(Date.now() - start).toBeLessThan(20000);
  }, 60000);

  it('SIGTERM with Redis down and DB down exits 0 inside the budget', async () => {
    const fake = await startFakeRedis();
    fakes.push(fake);
    const port = await freePort();
    const { child, output } = spawnServer({
      PORT: String(port),
      DATABASE_URL: 'postgres://aipulse:fake@127.0.0.1:5999/aipulse',
      REDIS_URL: `redis://127.0.0.1:${fake.port}`,
      REDIS_CONNECT_TIMEOUT_MS: '5000',
    });
    children.push(child);

    expect(await waitForHealth(port)).toBe(true);

    // Redis dies after boot: the client is left open but not ready. Before
    // B12, shutdown hung here forever — flush commands queue on the dead
    // connection and redisService.disconnect() waits on a QUIT that never
    // answers.
    fake.kill();
    await sleep(2000);

    const start = Date.now();
    child.kill('SIGTERM');
    const result = await waitForExit(child, 30000);
    expect(result.exited).toBe(true);
    expect(result.code).toBe(0);
    expect(Date.now() - start).toBeLessThan(25000);
    expect(output()).not.toContain('Unhandled rejection');
  }, 60000);

  it('a fatal init error exits 1', async () => {
    const port = await freePort();
    const { child } = spawnServer({
      PORT: String(port),
      DATABASE_URL: '',
      REDIS_URL: 'redis://127.0.0.1:6399',
    });
    children.push(child);

    const result = await waitForExit(child, 30000);
    expect(result.exited).toBe(true);
    expect(result.code).toBe(1);
  }, 60000);
});
