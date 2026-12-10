import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDsoWorkTag,
  computeStockStatus,
  computeWorkedAttendanceMetrics,
  parseHHMMToMinutes,
  stripDsoWorkTag,
  type TenantWorkShift,
} from '../src/lib/operations-db.js';

function limaIso(dateStr: string, hhmm: string): Date {
  return new Date(`${dateStr}T${hhmm}:00-05:00`);
}

function makeShift(overrides: Partial<TenantWorkShift>): TenantWorkShift {
  return {
    id: 'shift-1',
    code: 'TD1',
    name: 'Turno Día',
    startTime: '08:00',
    endTime: '17:00',
    hours: '08:00 - 17:00',
    durationHours: 9,
    type: 'DIURNO',
    surchargePct: 0,
    toleranceMinutes: 10,
    breakMinutes: 30,
    description: 'Turno estándar',
    ...overrides,
  };
}

test('parseHHMMToMinutes maneja correctamente 00:00 sin caer en fallback falsy', () => {
  assert.equal(parseHHMMToMinutes('00:00', 17 * 60), 0);
  assert.equal(parseHHMMToMinutes('00:15', 15 * 60), 15);
  assert.equal(parseHHMMToMinutes('16:00', 8 * 60), 960);
  assert.equal(parseHHMMToMinutes('23:59', 0), 1439);
  assert.equal(parseHHMMToMinutes(null, 480), 480);
  assert.equal(parseHHMMToMinutes('', 900), 900);
  assert.equal(parseHHMMToMinutes('invalid', 420), 420);
});

test('stripDsoWorkTag y addDsoWorkTag conservan otras notas SUNAFIL limpiamente', () => {
  assert.equal(stripDsoWorkTag('[TRABAJO EN DSO]'), null);
  assert.equal(
    stripDsoWorkTag('[TRABAJO EN DSO] | [CORRECCIÓN SUNAFIL] Por: Admin'),
    '[CORRECCIÓN SUNAFIL] Por: Admin'
  );
  assert.equal(stripDsoWorkTag(null), null);

  assert.equal(addDsoWorkTag(null), '[TRABAJO EN DSO]');
  assert.equal(
    addDsoWorkTag('[CORRECCIÓN SUNAFIL] Por: Admin'),
    '[TRABAJO EN DSO] | [CORRECCIÓN SUNAFIL] Por: Admin'
  );
  // Idempotente si ya existe la etiqueta
  assert.equal(
    addDsoWorkTag('[TRABAJO EN DSO] | [CORRECCIÓN SUNAFIL] Por: Admin'),
    '[TRABAJO EN DSO] | [CORRECCIÓN SUNAFIL] Por: Admin'
  );
});

test('Turno 16:00-00:00 con salida post-medianoche (00:07) no marca salida anticipada negativa', () => {
  const tn1 = makeShift({
    id: 'shift-tn1',
    code: 'TN1',
    startTime: '16:00',
    endTime: '00:00',
    durationHours: 8,
    crossesMidnight: true,
    type: 'MIXTO',
  });

  const metrics = computeWorkedAttendanceMetrics(
    {
      checkIn: limaIso('2026-12-07', '16:06'),
      lunchOut: limaIso('2026-12-07', '19:02'),
      lunchReturn: limaIso('2026-12-07', '21:39'),
      checkOut: limaIso('2026-12-08', '00:07'),
      status: 'PRESENT',
      notes: null,
      lunchDurationMinutes: 0,
      lunchExcessMinutes: 0,
      lateMinutes: 0,
      effectiveHours: 0,
      overtimeHours: 0,
    },
    tn1,
    false,
    { graceMinutes: 10, lunchAllowedMin: 30, lunchGraceMin: 10, lunchExcessAsLate: true }
  );

  assert.equal(metrics.earlyLeaveMinutes, 0);
  assert.equal(metrics.lunchDurationMinutes, 157);
  assert.equal(metrics.lunchExcessMinutes, 127);
  assert.equal(metrics.lateMinutes, 127);
  assert.equal(metrics.status, 'LATE');
});

test('Turno 12:00-00:00 con salida exacta a las 00:00 limpia [TRABAJO EN DSO] pero conserva SUNAFIL', () => {
  const tl2 = makeShift({
    id: 'shift-tl2',
    code: 'TL2',
    startTime: '12:00',
    endTime: '00:00',
    durationHours: 12,
    crossesMidnight: true,
  });

  const metrics = computeWorkedAttendanceMetrics(
    {
      checkIn: limaIso('2026-12-07', '10:00'),
      lunchOut: limaIso('2026-12-07', '19:20'),
      lunchReturn: limaIso('2026-12-07', '19:50'),
      checkOut: limaIso('2026-12-08', '00:00'),
      status: 'PRESENT',
      notes: '[TRABAJO EN DSO] | [CORRECCIÓN SUNAFIL] Por: Admin',
      lunchDurationMinutes: 30,
      lunchExcessMinutes: 0,
      lateMinutes: 0,
      effectiveHours: 0,
      overtimeHours: 0,
    },
    tl2,
    false,
    { graceMinutes: 10, lunchAllowedMin: 30, lunchGraceMin: 10, lunchExcessAsLate: true }
  );

  assert.equal(metrics.earlyLeaveMinutes, 0);
  assert.equal(metrics.lateMinutes, 0);
  assert.equal(metrics.effectiveHours, 13.5);
  assert.equal(metrics.overtimeHours, 2);
  assert.equal(metrics.holidayOvertimeHours, 0);
  assert.equal(metrics.notes, '[CORRECCIÓN SUNAFIL] Por: Admin');
  assert.equal(metrics.status, 'PRESENT');
});

test('Resincronización a TD3 (08:00-16:00) corrige salida anticipada y DSO cuando jornada es laborable', () => {
  const td3 = makeShift({
    id: 'shift-td3',
    code: 'TD3',
    startTime: '08:00',
    endTime: '16:00',
    durationHours: 8,
  });

  const metrics = computeWorkedAttendanceMetrics(
    {
      checkIn: limaIso('2026-12-07', '08:07'),
      lunchOut: limaIso('2026-12-07', '12:29'),
      lunchReturn: limaIso('2026-12-07', '12:53'),
      checkOut: limaIso('2026-12-07', '16:05'),
      status: 'PRESENT',
      notes: '[TRABAJO EN DSO]',
      lunchDurationMinutes: 24,
      lunchExcessMinutes: 0,
      lateMinutes: 0,
      effectiveHours: 0,
      overtimeHours: 0,
    },
    td3,
    false,
    { graceMinutes: 10, lunchAllowedMin: 30, lunchGraceMin: 10, lunchExcessAsLate: true }
  );

  assert.equal(metrics.shiftId, 'shift-td3');
  assert.equal(metrics.earlyLeaveMinutes, 0);
  assert.equal(metrics.lateMinutes, 0);
  assert.equal(metrics.notes, null);
  assert.equal(metrics.status, 'PRESENT');
});

test('Trabajo real en día de descanso (isRestDay=true) computa horas en DSO y agrega etiqueta', () => {
  const td1 = makeShift({ id: 'shift-td1', code: 'TD1', startTime: '08:00', endTime: '17:00', durationHours: 9 });
  const metrics = computeWorkedAttendanceMetrics(
    {
      checkIn: limaIso('2026-12-06', '08:00'),
      lunchOut: limaIso('2026-12-06', '13:00'),
      lunchReturn: limaIso('2026-12-06', '13:30'),
      checkOut: limaIso('2026-12-06', '17:00'),
      status: 'PRESENT',
      notes: null,
      lunchDurationMinutes: 30,
      lunchExcessMinutes: 0,
      lateMinutes: 0,
      effectiveHours: 0,
      overtimeHours: 0,
    },
    td1,
    true,
    { graceMinutes: 10, lunchAllowedMin: 30, lunchGraceMin: 10, lunchExcessAsLate: true }
  );

  assert.equal(metrics.effectiveHours, 8.5);
  assert.equal(metrics.holidayOvertimeHours, 8.5);
  assert.equal(metrics.notes, '[TRABAJO EN DSO]');
});

test('Turno partido evalúa bloque 1 y reingreso de bloque 2 sin penalizar brecha no remunerada', () => {
  const splitShift = makeShift({
    id: 'shift-split',
    code: 'TP1',
    startTime: '11:00',
    endTime: '15:00',
    isSplitShift: true,
    startTime2: '18:00',
    endTime2: '23:00',
    durationHours: 9,
    breakMinutes: 0,
  });

  const metrics = computeWorkedAttendanceMetrics(
    {
      checkIn: limaIso('2026-12-07', '11:05'),
      lunchOut: limaIso('2026-12-07', '14:50'),
      lunchReturn: limaIso('2026-12-07', '18:20'),
      checkOut: limaIso('2026-12-07', '23:00'),
      status: 'PRESENT',
      notes: null,
      lunchDurationMinutes: 0,
      lunchExcessMinutes: 0,
      lateMinutes: 0,
      effectiveHours: 0,
      overtimeHours: 0,
    },
    splitShift,
    false,
    { graceMinutes: 10, lunchAllowedMin: 30, lunchGraceMin: 10, lunchExcessAsLate: true }
  );

  assert.equal(metrics.earlyLeaveMinutes, 10);
  assert.equal(metrics.lateMinutes, 20);
  assert.equal(metrics.lunchExcessMinutes, 0);
  assert.equal(metrics.status, 'LATE');
});

test('computeStockStatus clasifica correctamente CRITICO, POR_AGOTAR y OPTIMO', () => {
  assert.equal(computeStockStatus(5, 5), 'CRITICO');
  assert.equal(computeStockStatus(3, 5), 'CRITICO');
  assert.equal(computeStockStatus(7, 5), 'POR_AGOTAR');
  assert.equal(computeStockStatus(10, 5), 'OPTIMO');
});
