import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { redisService } from './redisService';

const { mockCreateClient, fakeClient } = vi.hoisted(() => {
  const fakeClient = {
    isOpen: true,
    isReady: true,
    on: vi.fn(),
    connect: vi.fn(),
    quit: vi.fn(),
    destroy: vi.fn(),
  };
  return { mockCreateClient: vi.fn(() => fakeClient), fakeClient };
});

vi.mock('redis', () => ({ createClient: mockCreateClient }));

describe('RedisService.disconnect (B12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fakeClient.isOpen = true;
    fakeClient.isReady = true;
    fakeClient.connect.mockResolvedValue(undefined);
    fakeClient.quit.mockResolvedValue('OK');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is a no-op when never connected', async () => {
    await expect(redisService.disconnect()).resolves.toBeUndefined();
    expect(mockCreateClient).not.toHaveBeenCalled();
  });

  it('quits cleanly when the client is ready', async () => {
    expect(await redisService.connect()).toBe(true);

    await expect(redisService.disconnect()).resolves.toBeUndefined();
    expect(fakeClient.quit).toHaveBeenCalledTimes(1);
    expect(fakeClient.destroy).toHaveBeenCalledTimes(1);
    expect(redisService.getConnectionStatus()).toBe(false);
  });

  it('never calls quit — and never hangs — when the client is open but not ready', async () => {
    expect(await redisService.connect()).toBe(true);
    // Redis died after boot: the client is still open (reconnecting) but the
    // socket is dead, so quit() would wait forever for a reply.
    fakeClient.isReady = false;
    fakeClient.quit.mockImplementation(() => new Promise<never>(() => {}));

    await expect(redisService.disconnect()).resolves.toBeUndefined();
    expect(fakeClient.quit).not.toHaveBeenCalled();
    expect(fakeClient.destroy).toHaveBeenCalledTimes(1);
  });

  it('never throws when quit throws', async () => {
    expect(await redisService.connect()).toBe(true);
    fakeClient.quit.mockRejectedValue(new Error('The client is closed'));

    await expect(redisService.disconnect()).resolves.toBeUndefined();
    expect(fakeClient.destroy).toHaveBeenCalledTimes(1);
  });

  it('bounds quit with a timeout instead of hanging when the server never answers', async () => {
    expect(await redisService.connect()).toBe(true);
    fakeClient.quit.mockImplementation(() => new Promise<never>(() => {}));

    const start = Date.now();
    await expect(redisService.disconnect()).resolves.toBeUndefined();
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(5000);
    expect(fakeClient.destroy).toHaveBeenCalledTimes(1);
  }, 10000);

  it('is safe to call twice', async () => {
    expect(await redisService.connect()).toBe(true);
    await redisService.disconnect();
    await expect(redisService.disconnect()).resolves.toBeUndefined();
    expect(fakeClient.quit).toHaveBeenCalledTimes(1);
  });
});
