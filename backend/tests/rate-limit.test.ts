import test from 'node:test';
import assert from 'node:assert/strict';
import { createIpRateLimiter, resolveClientIp } from '../src/lib/rate-limit.js';

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

test('resolveClientIp prioriza cabecera x-forwarded-for sobre req.ip', () => {
  assert.equal(
    resolveClientIp({
      headers: { 'x-forwarded-for': '203.0.113.10, 10.0.0.1' },
      ip: '127.0.0.1',
      socket: {} as any,
    }),
    '203.0.113.10'
  );
  assert.equal(
    resolveClientIp({
      headers: {},
      ip: '198.51.100.5',
      socket: {} as any,
    }),
    '198.51.100.5'
  );
});

test('createIpRateLimiter bloquea con HTTP 429 al superar límite y aísla por IP/prefijo', () => {
  const limiterA = createIpRateLimiter({
    keyPrefix: 'test-a',
    windowMs: 60_000,
    maxRequests: 2,
    message: 'Límite excedido',
  });
  const limiterB = createIpRateLimiter({
    keyPrefix: 'test-b',
    windowMs: 60_000,
    maxRequests: 1,
    message: 'Límite B excedido',
  });

  const reqIp1: any = { headers: { 'x-forwarded-for': '192.0.2.1' }, ip: '192.0.2.1', socket: {} };
  const reqIp2: any = { headers: { 'x-forwarded-for': '192.0.2.2' }, ip: '192.0.2.2', socket: {} };

  let nextCount = 0;
  limiterA(reqIp1, createMockRes() as any, () => nextCount++);
  limiterA(reqIp1, createMockRes() as any, () => nextCount++);
  assert.equal(nextCount, 2);

  // 3ra petición de la misma IP debe devolver 429
  const blockedRes = createMockRes();
  limiterA(reqIp1, blockedRes as any, () => nextCount++);
  assert.equal(nextCount, 2);
  assert.equal(blockedRes.statusCode, 429);
  assert.equal(blockedRes.body?.code, 'RATE_LIMIT_EXCEEDED');

  // Otra IP y otro prefijo deben seguir pasando normalmente
  limiterA(reqIp2, createMockRes() as any, () => nextCount++);
  limiterB(reqIp1, createMockRes() as any, () => nextCount++);
  assert.equal(nextCount, 4);
});
