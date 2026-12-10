import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEmployeeDocType } from '../src/modules/tenant/tenant-context.js';
import { enrichKioskDevicesForResponse } from '../src/modules/tenant/kiosk.routes.js';
import { nextSequentialCode, getLimaDateInfo } from '../src/lib/operations-db.js';
import { computePasswordSignature } from '../src/middleware/auth.js';

test('normalizeEmployeeDocType normaliza DNI, CE y Pasaporte a códigos T-Registro', () => {
  assert.equal(normalizeEmployeeDocType('01'), '01');
  assert.equal(normalizeEmployeeDocType('DNI'), '01');
  assert.equal(normalizeEmployeeDocType(null), '01');
  assert.equal(normalizeEmployeeDocType('04'), '04');
  assert.equal(normalizeEmployeeDocType('ce'), '04');
  assert.equal(normalizeEmployeeDocType('CARNE_EXTRANJERIA'), '04');
  assert.equal(normalizeEmployeeDocType('07'), '07');
  assert.equal(normalizeEmployeeDocType('pasaporte'), '07');
});

test('enrichKioskDevicesForResponse calcula correctamente estado En línea y desconexiones', () => {
  const now = new Date('2026-12-08T06:00:00.000Z').getTime();
  const result = enrichKioskDevicesForResponse(
    [
      {
        id: 'K1',
        status: 'ACTIVE',
        isConnected: true,
        lastSeenAt: new Date(now - 30_000).toISOString(),
      },
      {
        id: 'K2',
        status: 'ACTIVE',
        isConnected: true,
        lastSeenAt: new Date(now - 120_000).toISOString(),
      },
      {
        id: 'K3',
        status: 'ACTIVE',
        isConnected: true,
        lastSeenAt: new Date(now - 40_000).toISOString(),
        disconnectedAt: new Date(now - 10_000).toISOString(),
      },
      {
        id: 'K4',
        status: 'REVOKED',
        isConnected: false,
        lastSeenAt: new Date(now - 5_000).toISOString(),
      },
    ],
    now
  );

  assert.equal(result[0].isOnlineNow, true);
  assert.equal(result[0].lastSeenSeconds, 30);
  assert.equal(result[1].isOnlineNow, false);
  assert.equal(result[2].isOnlineNow, false);
  assert.equal(result[3].isOnlineNow, false);
});

test('nextSequentialCode evita colisiones tras eliminaciones y respeta prefijos', () => {
  assert.equal(nextSequentialCode([], 'INS-'), 'INS-001');
  assert.equal(
    nextSequentialCode([{ code: 'ADE-001' }, { code: 'ADE-005' }], 'ADE-'),
    'ADE-006'
  );
  assert.equal(
    nextSequentialCode([{ code: 'VAL-099' }, { code: 'OTRO-500' }], 'VAL-'),
    'VAL-100'
  );
});

test('computePasswordSignature invalida firmas anteriores cuando cambia el hash de contraseña', () => {
  const sigA = computePasswordSignature('$2b$10$hashOriginalA1234567890');
  const sigA2 = computePasswordSignature('$2b$10$hashOriginalA1234567890');
  const sigB = computePasswordSignature('$2b$10$hashNuevoB9876543210000');

  assert.equal(sigA.length, 16);
  assert.equal(sigA, sigA2);
  assert.notEqual(sigA, sigB);
});

test('getLimaDateInfo mantiene la fecha Lima correcta entre 19:00 y 23:59 hora Perú (00:00-04:59 UTC)', () => {
  // 2026-12-09T02:30:00Z equivale a 2026-12-08 21:30 en Lima (UTC-5)
  const info = getLimaDateInfo(new Date('2026-12-09T02:30:00.000Z'));
  assert.equal(info.dateStr, '2026-12-08');
  assert.equal(info.utcDate.toISOString(), '2026-12-08T00:00:00.000Z');
});
