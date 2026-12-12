import { prisma } from './prisma.js';

export interface TenantWorkShift {
  id: string;
  code: string;
  name: string;
  startTime: string;
  endTime: string;
  isSplitShift?: boolean;
  startTime2?: string;
  endTime2?: string;
  hours: string;
  durationHours: number;
  nightHours?: number;
  crossesMidnight?: boolean;
  type: 'DIURNO' | 'MIXTO' | 'NOCTURNO';
  surchargePct: number;
  toleranceMinutes: number;
  breakMinutes: number;
  description: string;
  isDefault?: boolean;
}

export interface SplitShiftMeta {
  isSplitShift: boolean;
  startTime2: string;
  endTime2: string;
}

export async function getTenantSplitShiftsMap(tenantId: string): Promise<Record<string, SplitShiftMeta>> {
  try {
    const rec = await prisma.legalParameter.findFirst({
      where: { parameterKey: `TENANT_SHIFT_SPLITS_${tenantId}`, category: 'SYSTEM_SETTINGS' },
      orderBy: { updatedAt: 'desc' },
    });
    if (rec?.stringValue) {
      const parsed = JSON.parse(rec.stringValue);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // fallback vacío
  }
  return {};
}

export async function saveShiftSplitMeta(
  tenantId: string,
  shiftId: string,
  meta: SplitShiftMeta | null
): Promise<void> {
  const key = `TENANT_SHIFT_SPLITS_${tenantId}`;
  const current = await getTenantSplitShiftsMap(tenantId);
  if (meta && meta.isSplitShift && meta.startTime2 && meta.endTime2) {
    current[shiftId] = {
      isSplitShift: true,
      startTime2: meta.startTime2,
      endTime2: meta.endTime2,
    };
  } else {
    delete current[shiftId];
  }
  const serialized = JSON.stringify(current);
  const existing = await prisma.legalParameter.findFirst({
    where: { parameterKey: key, category: 'SYSTEM_SETTINGS' },
  });
  if (existing) {
    await prisma.legalParameter.update({
      where: { id: existing.id },
      data: { stringValue: serialized, referenceLaw: tenantId },
    });
  } else {
    await prisma.legalParameter.create({
      data: {
        parameterKey: key,
        category: 'SYSTEM_SETTINGS',
        name: `Turnos Partidos (${tenantId})`,
        numericValue: 0,
        stringValue: serialized,
        effectiveStartDate: new Date(),
        referenceLaw: tenantId,
        description: 'Configuración de segundo bloque horario para turnos partidos',
      },
    });
  }
}

export const DEFAULT_OFFICIAL_SHIFTS: Omit<TenantWorkShift, 'id'>[] = [
  {
    code: 'TM',
    name: 'Turno Mañana',
    startTime: '07:00',
    endTime: '15:00',
    hours: '07:00 - 15:00',
    durationHours: 8,
    type: 'DIURNO',
    surchargePct: 0,
    toleranceMinutes: 15,
    breakMinutes: 45,
    description: 'Jornada ordinaria sin sobretasa. Cumple 48 horas semanales.',
    isDefault: true,
  },
  {
    code: 'TT',
    name: 'Turno Tarde',
    startTime: '15:00',
    endTime: '23:00',
    hours: '15:00 - 23:00',
    durationHours: 8,
    type: 'MIXTO',
    surchargePct: 0,
    toleranceMinutes: 15,
    breakMinutes: 45,
    description: 'Jornada vespertina con empalme operativo. Cumple 48 horas semanales.',
    isDefault: true,
  },
  {
    code: 'TN',
    name: 'Turno Noche',
    startTime: '23:00',
    endTime: '07:00',
    hours: '23:00 - 07:00',
    durationHours: 8,
    type: 'NOCTURNO',
    surchargePct: 35,
    toleranceMinutes: 15,
    breakMinutes: 45,
    description: 'Horario entre 22:00 y 06:00 sujeto a piso salarial legal D.S. 007-2002-TR.',
    isDefault: true,
  },
];

export const VALID_REST_DAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

export function computeNightOverlapMinutes(startMin: number, endMin: number): number {
  const nightWindows: [number, number][] = [
    [0, 360],      // 00:00 - 06:00
    [1320, 1800],  // 22:00 - 06:00 (+1d)
    [2760, 3240],  // 22:00 (+1d) - 06:00 (+2d)
  ];
  let nightMin = 0;
  for (const [wStart, wEnd] of nightWindows) {
    const overlap = Math.min(endMin, wEnd) - Math.max(startMin, wStart);
    if (overlap > 0) nightMin += overlap;
  }
  return nightMin;
}

function mapDbShift(s: any, splitMeta?: SplitShiftMeta): TenantWorkShift {
  const [sh, sm] = (s.startTime || '07:00').split(':').map(Number);
  const [eh, em] = (s.endTime || '15:00').split(':').map(Number);
  const startTotalMin = (sh || 0) * 60 + (sm || 0);
  let endTotalMin = (eh || 0) * 60 + (em || 0);
  const crossesMidnight1 = endTotalMin <= startTotalMin;
  if (crossesMidnight1) endTotalMin += 24 * 60;

  let totalBlockMin = endTotalMin - startTotalMin;
  let nightMinutes = computeNightOverlapMinutes(startTotalMin, endTotalMin);
  let crossesMidnight = crossesMidnight1;
  let hoursLabel = `${s.startTime} - ${s.endTime}`;

  const isSplit = Boolean(splitMeta?.isSplitShift && splitMeta.startTime2 && splitMeta.endTime2);
  if (isSplit && splitMeta) {
    const [s2h, s2m] = splitMeta.startTime2.split(':').map(Number);
    const [e2h, e2m] = splitMeta.endTime2.split(':').map(Number);
    let start2Min = (s2h || 0) * 60 + (s2m || 0);
    let end2Min = (e2h || 0) * 60 + (e2m || 0);
    if (start2Min < endTotalMin - 60) start2Min += 24 * 60;
    if (end2Min <= start2Min) end2Min += 24 * 60;
    if (end2Min >= 24 * 60) crossesMidnight = true;

    totalBlockMin += Math.max(0, end2Min - start2Min);
    nightMinutes += computeNightOverlapMinutes(start2Min, end2Min);
    hoursLabel = `${s.startTime}-${s.endTime} / ${splitMeta.startTime2}-${splitMeta.endTime2}`;
  }

  const durationHours = parseFloat((totalBlockMin / 60).toFixed(2)) || 8;
  const nightHours = parseFloat((nightMinutes / 60).toFixed(2));

  const isNight = nightMinutes >= 240 || (!isSplit && (sh >= 22 || (eh <= 7 && crossesMidnight && sh >= 20)));
  const isMixed = !isNight && (isSplit || nightMinutes > 0 || (eh >= 20 || sh >= 14));
  const type: 'DIURNO' | 'MIXTO' | 'NOCTURNO' = isNight ? 'NOCTURNO' : isMixed ? 'MIXTO' : 'DIURNO';

  return {
    id: s.id,
    code: s.code,
    name: s.name,
    startTime: s.startTime,
    endTime: s.endTime,
    isSplitShift: isSplit,
    startTime2: isSplit ? splitMeta?.startTime2 : undefined,
    endTime2: isSplit ? splitMeta?.endTime2 : undefined,
    hours: hoursLabel,
    durationHours,
    nightHours,
    crossesMidnight,
    type,
    surchargePct: isNight ? 35 : 0,
    toleranceMinutes: s.graceMinutes ?? 15,
    breakMinutes: s.breakMinutes ?? (isSplit ? 0 : 45),
    description: isSplit
      ? `Turno partido en 2 bloques (${hoursLabel})${nightHours > 0 ? ` · ${nightHours}h nocturnas` : ''}.`
      : isNight
        ? 'Horario nocturno sujeto a sobretasa legal del 35% (D.S. 007-2002-TR).'
        : nightHours > 0
          ? `Jornada ${type.toLowerCase()} con ${nightHours}h en franja nocturna (${s.startTime} - ${s.endTime}).`
          : `Jornada ${type.toLowerCase()} (${s.startTime} - ${s.endTime}).`,
    isDefault: ['TM', 'TT', 'TN'].includes(s.code),
  };
}

export async function ensureAndGetShifts(tenantId: string): Promise<TenantWorkShift[]> {
  let [dbShifts, splitMap] = await Promise.all([
    prisma.shift.findMany({
      where: { tenantId, isActive: true },
      orderBy: { code: 'asc' },
    }),
    getTenantSplitShiftsMap(tenantId),
  ]);

  if (dbShifts.length === 0) {
    for (const def of DEFAULT_OFFICIAL_SHIFTS) {
      await prisma.shift.upsert({
        where: { tenantId_code: { tenantId, code: def.code } },
        create: {
          tenantId,
          code: def.code,
          name: def.name,
          startTime: def.startTime,
          endTime: def.endTime,
          breakMinutes: def.breakMinutes,
          graceMinutes: def.toleranceMinutes,
          isActive: true,
        },
        update: { isActive: true },
      });
    }
    dbShifts = await prisma.shift.findMany({
      where: { tenantId, isActive: true },
      orderBy: { code: 'asc' },
    });
  }

  return dbShifts.map((s) => mapDbShift(s, splitMap[s.id]));
}

export async function getEmployeeAssignedShift(
  tenantId: string,
  employeeId: string,
  shifts?: TenantWorkShift[]
): Promise<{ shift: TenantWorkShift; restDay: string; rotationCycle: string }> {
  const allShifts = shifts || (await ensureAndGetShifts(tenantId));
  const empShift = await prisma.employeeShift.findFirst({
    where: { tenantId, employeeId },
    orderBy: { createdAt: 'desc' },
    include: { shift: true },
  });

  const restDayIdx = empShift?.dayOfWeek ?? 0; // 0 = Domingo
  const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  const restDay = dayNames[restDayIdx] || 'Domingo';

  if (empShift?.shift && empShift.shift.isActive) {
    const mapped = allShifts.find((s) => s.id === empShift.shiftId) || mapDbShift(empShift.shift);
    return { shift: mapped, restDay, rotationCycle: 'SEMANAL' };
  }

  return { shift: allShifts[0], restDay, rotationCycle: 'SEMANAL' };
}

export function getLimaDateInfo(dateInput: Date = new Date()): {
  dateStr: string;
  utcDate: Date;
  dayOfWeek: number;
  hour: number;
  minute: number;
  totalMinutes: number;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(dateInput);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  let hour = parseInt(get('hour'), 10);
  if (hour === 24) hour = 0;
  const minute = parseInt(get('minute'), 10) || 0;
  const dateStr = `${y}-${m}-${d}`;
  const utcDate = new Date(`${dateStr}T00:00:00.000Z`);
  const dayOfWeek = utcDate.getUTCDay();

  return { dateStr, utcDate, dayOfWeek, hour, minute, totalMinutes: hour * 60 + minute };
}

export async function getEmployeeScheduleForDate(
  tenantId: string,
  employeeId: string,
  targetDate: Date,
  shifts?: TenantWorkShift[],
  options?: { isCalendarUtcDate?: boolean }
): Promise<{ shift: TenantWorkShift; isRestDay: boolean; source: 'SPECIFIC_DATE' | 'WEEKLY_TEMPLATE' | 'DEFAULT' }> {
  const allShifts = shifts || (await ensureAndGetShifts(tenantId));
  let utcDate: Date;
  let dayOfWeek: number;
  if (options?.isCalendarUtcDate) {
    const ymd = targetDate.toISOString().slice(0, 10);
    utcDate = new Date(`${ymd}T00:00:00.000Z`);
    dayOfWeek = utcDate.getUTCDay();
  } else {
    const info = getLimaDateInfo(targetDate);
    utcDate = info.utcDate;
    dayOfWeek = info.dayOfWeek;
  }

  const empShifts = await prisma.employeeShift.findMany({
    where: { tenantId, employeeId },
    orderBy: { createdAt: 'desc' },
    include: { shift: true },
  });

  // 1. Prioridad máxima: asignación puntual para la fecha calendario exacta
  const exactMatch = empShifts.find(
    (s) => s.specificDate && s.specificDate.toISOString().slice(0, 10) === utcDate.toISOString().slice(0, 10)
  );
  if (exactMatch) {
    const mapped = allShifts.find((sh) => sh.id === exactMatch.shiftId) || mapDbShift(exactMatch.shift) || allShifts[0];
    return { shift: mapped, isRestDay: Boolean(exactMatch.isRestDay), source: 'SPECIFIC_DATE' };
  }

  // 2. Segunda prioridad: plantilla recurrente por día de la semana (specificDate === null && dayOfWeek)
  const templateRows = empShifts.filter((s) => !s.specificDate);
  if (templateRows.length > 1) {
    const dayTemplate = templateRows.find((s) => s.dayOfWeek === dayOfWeek);
    if (dayTemplate) {
      const mapped = allShifts.find((sh) => sh.id === dayTemplate.shiftId) || mapDbShift(dayTemplate.shift) || allShifts[0];
      return { shift: mapped, isRestDay: Boolean(dayTemplate.isRestDay), source: 'WEEKLY_TEMPLATE' };
    }
  } else if (templateRows.length === 1) {
    const single = templateRows[0];
    const mapped = allShifts.find((sh) => sh.id === single.shiftId) || mapDbShift(single.shift) || allShifts[0];
    // Compatibilidad con formato legado donde dayOfWeek almacenaba el día de DSO
    const isLegacyRest = !single.isRestDay && single.dayOfWeek === dayOfWeek && templateRows.length === 1;
    return { shift: mapped, isRestDay: Boolean(single.isRestDay || isLegacyRest), source: 'DEFAULT' };
  }

  return { shift: allShifts[0], isRestDay: dayOfWeek === 0, source: 'DEFAULT' };
}

export async function assignEmployeeShiftInDb(
  tenantId: string,
  employeeId: string,
  shiftIdOrCode: string,
  restDayName: string
) {
  const shifts = await ensureAndGetShifts(tenantId);
  const targetShift =
    shifts.find((s) => s.id === shiftIdOrCode || s.code === shiftIdOrCode) ||
    (shiftIdOrCode === 'TURNO_TARDE'
      ? shifts.find((s) => s.code === 'TT')
      : shiftIdOrCode === 'TURNO_NOCHE'
        ? shifts.find((s) => s.code === 'TN')
        : shifts.find((s) => s.code === 'TM')) ||
    shifts[0];

  const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  const dayIdx = dayNames.findIndex((d) => d.toLowerCase() === (restDayName || 'Domingo').toLowerCase());
  const dayOfWeek = dayIdx >= 0 ? dayIdx : 0;

  return prisma.$transaction(async (tx) => {
    await tx.employeeShift.deleteMany({
      where: { tenantId, employeeId, specificDate: null },
    });

    return tx.employeeShift.create({
      data: {
        tenantId,
        employeeId,
        shiftId: targetShift.id,
        dayOfWeek,
        isRestDay: false,
      },
    });
  });
}

/**
 * Calcula el siguiente código secuencial (ej. INS-001, ADE-005, VAL-012) a partir del sufijo
 * numérico máximo existente en vez de count() + 1 para evitar colisiones tras eliminaciones.
 */
export function nextSequentialCode(
  existingRows: Array<{ code?: string | null }>,
  prefix: string,
  padWidth = 3
): string {
  const cleanPrefix = String(prefix || '');
  let maxNum = 0;
  for (const row of existingRows) {
    const raw = String(row?.code || '').trim().toUpperCase();
    if (!raw.startsWith(cleanPrefix.toUpperCase())) continue;
    const suffix = raw.slice(cleanPrefix.length).replace(/\D/g, '');
    if (!suffix) continue;
    const parsed = parseInt(suffix, 10);
    if (Number.isFinite(parsed) && parsed > maxNum) {
      maxNum = parsed;
    }
  }
  return `${cleanPrefix}${String(maxNum + 1).padStart(padWidth, '0')}`;
}

export function parseHHMMToMinutes(timeStr: string | null | undefined, fallbackMinutes: number): number {
  if (!timeStr) return fallbackMinutes;
  const parts = String(timeStr).trim().split(':');
  const h = Number(parts[0]);
  const m = Number(parts[1] ?? '0');
  if (!Number.isFinite(h) || h < 0 || h > 24) return fallbackMinutes;
  const safeMin = Number.isFinite(m) && m >= 0 && m < 60 ? m : 0;
  return h * 60 + safeMin;
}

export function stripDsoWorkTag(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const cleaned = notes
    .split('|')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== '[TRABAJO EN DSO]')
    .join(' | ');
  return cleaned || null;
}

export function addDsoWorkTag(notes: string | null | undefined): string {
  if (!notes || !notes.trim()) return '[TRABAJO EN DSO]';
  if (notes.includes('[TRABAJO EN DSO]')) return notes;
  return `[TRABAJO EN DSO] | ${notes.trim()}`;
}

export interface WorkedAttendanceMetricsInput {
  checkIn: Date | null;
  lunchOut: Date | null;
  lunchReturn: Date | null;
  checkOut: Date | null;
  status: string;
  notes: string | null;
  lunchDurationMinutes: number | null;
  lunchExcessMinutes: number | null;
  lateMinutes: number | null;
  effectiveHours: number | null;
  overtimeHours: number | null;
}

export interface WorkedAttendanceMetricsResult {
  shiftId: string;
  lunchDurationMinutes: number;
  lunchExcessMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  effectiveHours: number;
  overtimeHours: number;
  holidayOvertimeHours: number;
  status: string;
  notes: string | null;
}

/**
 * Calcula tardanza, exceso de refrigerio, salida anticipada, horas efectivas/extras
 * y estado final de una asistencia con base en su turno y reglas del tenant.
 */
export function computeWorkedAttendanceMetrics(
  rec: WorkedAttendanceMetricsInput,
  shift: TenantWorkShift,
  isRestDay: boolean,
  settings: { graceMinutes?: number | null; lunchAllowedMin: number; lunchGraceMin: number; lunchExcessAsLate: boolean }
): WorkedAttendanceMetricsResult {
  const rawGrace = Number(settings.graceMinutes);
  const tolMin =
    Number.isFinite(rawGrace) && rawGrace >= 0
      ? rawGrace
      : Math.max(0, Number(shift.toleranceMinutes ?? 15));

  let lunchDurationMinutes = rec.lunchDurationMinutes || 0;
  let lunchExcessMinutes = rec.lunchExcessMinutes || 0;
  if (rec.lunchOut && rec.lunchReturn) {
    lunchDurationMinutes = Math.max(
      0,
      Math.round((rec.lunchReturn.getTime() - rec.lunchOut.getTime()) / (60 * 1000))
    );
    lunchExcessMinutes =
      !shift.isSplitShift && lunchDurationMinutes > settings.lunchAllowedMin + settings.lunchGraceMin
        ? Math.max(0, lunchDurationMinutes - settings.lunchAllowedMin)
        : 0;
  }

  let lateMinutes = rec.lateMinutes || 0;
  if (rec.checkIn) {
    const ciLima = getLimaDateInfo(rec.checkIn);
    const schedStartMin = parseHHMMToMinutes(shift.startTime, 8 * 60);
    const entryLate = ciLima.totalMinutes > schedStartMin + tolMin ? ciLima.totalMinutes - schedStartMin : 0;
    let block2Late = 0;
    if (shift.isSplitShift && shift.startTime2 && rec.lunchReturn) {
      const lrLima = getLimaDateInfo(rec.lunchReturn);
      const start2Min = parseHHMMToMinutes(shift.startTime2, 20 * 60);
      let effLrMin = lrLima.totalMinutes;
      if (effLrMin < start2Min - 360) effLrMin += 24 * 60;
      block2Late = effLrMin > start2Min + tolMin ? effLrMin - start2Min : 0;
    }
    lateMinutes = entryLate + block2Late + (settings.lunchExcessAsLate ? lunchExcessMinutes : 0);
  }

  let earlyLeaveMinutes = 0;
  let effectiveHours = rec.effectiveHours || 0;
  let overtimeHours = rec.overtimeHours || 0;

  if (rec.checkIn && rec.checkOut) {
    const totalMin = Math.max(0, Math.round((rec.checkOut.getTime() - rec.checkIn.getTime()) / (60 * 1000)));
    let effMin = 0;
    let normalMin = 480;
    let earlyBlock1 = 0;

    if (shift.isSplitShift) {
      const unpaidGapMinutes =
        rec.lunchOut && rec.lunchReturn
          ? Math.max(0, Math.round((rec.lunchReturn.getTime() - rec.lunchOut.getTime()) / (60 * 1000)))
          : 0;
      effMin = Math.max(0, totalMin - unpaidGapMinutes - (shift.breakMinutes || 0));
      normalMin = Math.max(60, Math.round((shift.durationHours || 8) * 60 - (shift.breakMinutes || 0)));
      if (rec.lunchOut) {
        const loLima = getLimaDateInfo(rec.lunchOut);
        const b1EndMin = parseHHMMToMinutes(shift.endTime, 17 * 60);
        earlyBlock1 = loLima.totalMinutes < b1EndMin ? b1EndMin - loLima.totalMinutes : 0;
      }
    } else {
      const breakDeduction =
        (shift.durationHours || 8) >= 6 ? lunchDurationMinutes || shift.breakMinutes || settings.lunchAllowedMin : 0;
      effMin = Math.max(0, totalMin - breakDeduction);
      normalMin = Math.max(
        60,
        (shift.durationHours || 8) * 60 - ((shift.durationHours || 8) >= 6 ? shift.breakMinutes || 0 : 0)
      );
    }

    effectiveHours = parseFloat((effMin / 60).toFixed(2));
    overtimeHours = parseFloat((Math.max(0, effMin - normalMin) / 60).toFixed(2));

    const coLima = getLimaDateInfo(rec.checkOut);
    const effEndStr = shift.isSplitShift && shift.endTime2 ? shift.endTime2 : shift.endTime || '17:00';
    let schedEnd = parseHHMMToMinutes(effEndStr, 17 * 60);
    const schedStart = parseHHMMToMinutes(shift.startTime, 8 * 60);
    let actualEnd = coLima.totalMinutes;
    if (schedEnd <= schedStart) {
      schedEnd += 24 * 60;
      if (actualEnd < schedStart - 120) actualEnd += 24 * 60;
    }
    const earlyBlockFinal = actualEnd < schedEnd ? schedEnd - actualEnd : 0;
    earlyLeaveMinutes = earlyBlock1 + earlyBlockFinal;
  }

  const nextNotes = isRestDay ? addDsoWorkTag(rec.notes) : stripDsoWorkTag(rec.notes);
  const holidayOvertimeHours = isRestDay ? effectiveHours : 0;
  const preserveSpecialStatus =
    rec.status === 'EXCUSED' || rec.status === 'HOLIDAY' || rec.status === 'VACATION';
  const nextStatus = preserveSpecialStatus
    ? rec.status
    : lateMinutes > 0
      ? 'LATE'
      : rec.checkIn || rec.checkOut
        ? 'PRESENT'
        : rec.status;

  return {
    shiftId: shift.id,
    lunchDurationMinutes,
    lunchExcessMinutes,
    lateMinutes,
    earlyLeaveMinutes,
    effectiveHours,
    overtimeHours,
    holidayOvertimeHours,
    status: nextStatus,
    notes: nextNotes,
  };
}

export async function syncAttendanceRecordsForScheduleChange(
  tenantId: string,
  items: Array<{ employeeId: string; dateStr: string; shiftId: string; isRestDay: boolean }>,
  shifts: TenantWorkShift[],
  settings: { graceMinutes?: number | null; lunchAllowedMin: number; lunchGraceMin: number; lunchExcessAsLate: boolean }
): Promise<number> {
  if (!items.length || !shifts.length) return 0;

  const uniqueDates = Array.from(
    new Set(items.map((i) => i.dateStr).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))
  ).map((d) => new Date(`${d}T00:00:00.000Z`));
  const uniqueEmpIds = Array.from(new Set(items.map((i) => i.employeeId).filter(Boolean)));
  if (!uniqueDates.length || !uniqueEmpIds.length) return 0;

  const existingRecords = await prisma.attendanceRecord.findMany({
    where: {
      tenantId,
      employeeId: { in: uniqueEmpIds },
      date: { in: uniqueDates },
    },
  });
  if (!existingRecords.length) return 0;

  const itemMap = new Map<string, { employeeId: string; dateStr: string; shiftId: string; isRestDay: boolean }>();
  for (const item of items) {
    itemMap.set(`${item.employeeId}_${item.dateStr}`, item);
  }

  let updatedCount = 0;

  for (const rec of existingRecords) {
    const dateStr = rec.date.toISOString().slice(0, 10);
    const target = itemMap.get(`${rec.employeeId}_${dateStr}`);
    if (!target) continue;

    // Solo sincronizamos jornadas que tienen al menos una marcación real (ingreso o salida)
    if (!rec.checkIn && !rec.checkOut) continue;

    const shift = shifts.find((s) => s.id === target.shiftId) || shifts[0];
    if (!shift) continue;

    const metrics = computeWorkedAttendanceMetrics(rec, shift, target.isRestDay, settings);

    await prisma.attendanceRecord.update({
      where: { id: rec.id },
      data: metrics,
    });
    updatedCount++;
  }

  return updatedCount;
}

export async function syncAttendanceRecordsForShiftUpdate(
  tenantId: string,
  shiftId: string,
  shifts: TenantWorkShift[],
  settings: { graceMinutes?: number | null; lunchAllowedMin: number; lunchGraceMin: number; lunchExcessAsLate: boolean }
): Promise<number> {
  const shift = shifts.find((s) => s.id === shiftId);
  if (!shift) return 0;

  const limaTodayStr = getLimaDateInfo(new Date()).dateStr;
  const monthStartUtc = new Date(`${limaTodayStr.slice(0, 7)}-01T00:00:00.000Z`);

  const records = await prisma.attendanceRecord.findMany({
    where: {
      tenantId,
      shiftId,
      date: { gte: monthStartUtc },
      OR: [{ checkIn: { not: null } }, { checkOut: { not: null } }],
    },
  });
  if (!records.length) return 0;

  let updatedCount = 0;
  for (const rec of records) {
    const sched = await getEmployeeScheduleForDate(tenantId, rec.employeeId, rec.date, shifts, {
      isCalendarUtcDate: true,
    });
    const metrics = computeWorkedAttendanceMetrics(rec, shift, sched.isRestDay, settings);
    await prisma.attendanceRecord.update({
      where: { id: rec.id },
      data: metrics,
    });
    updatedCount++;
  }

  return updatedCount;
}

// ==================== ALMACÉN & KARDEX (PostgreSQL) ====================

export function computeStockStatus(currentStock: number, minimumStock: number): 'OPTIMO' | 'POR_AGOTAR' | 'CRITICO' {
  if (currentStock <= minimumStock) return 'CRITICO';
  if (currentStock <= minimumStock * 1.5) return 'POR_AGOTAR';
  return 'OPTIMO';
}

export async function ensureAndGetWarehouse(tenantId: string) {
  const items = await prisma.warehouseItem.findMany({
    where: { tenantId, isActive: true },
    orderBy: { code: 'asc' },
  });

  const movements = await prisma.warehouseMovement.findMany({
    where: { tenantId },
    include: { item: true },
    orderBy: { date: 'desc' },
    take: 500,
  });

  const formattedItems = items.map((i) => ({
    id: i.id,
    code: i.code,
    name: i.name,
    category: i.category,
    unit: i.unit,
    currentStock: i.currentStock,
    minStock: i.minimumStock,
    idealStock: i.salePrice && i.salePrice > 0 ? i.salePrice : Math.max(20, i.minimumStock * 3),
    unitCost: i.costPrice,
    lastSupplier: i.category === 'carnes' ? 'San Fernando S.A.' : i.category === 'bebidas' ? 'Arca Continental Lindley S.A.' : 'Proveedor Local',
    status: computeStockStatus(i.currentStock, i.minimumStock),
    updatedAt: i.updatedAt.toISOString().replace('T', ' ').substring(0, 16),
  }));

  const formattedMovements = movements.map((m) => ({
    id: m.id,
    itemId: m.itemId,
    itemCode: m.item?.code || '',
    itemName: m.item?.name || 'Insumo',
    category: m.item?.category || 'abarrotes',
    type: m.movementType,
    date: m.date.toISOString().split('T')[0],
    quantity: m.quantity,
    unit: m.item?.unit || 'Unid',
    unitCost: m.unitCost,
    totalCost: m.totalCost,
    balanceStock: m.balanceStock,
    documentNumber: m.referenceDoc || 'DOC-INT',
    destinationOrSupplier: m.movementType.startsWith('SALIDA_')
      ? `Área ${m.movementType.replace('SALIDA_', '')}`
      : m.movementType === 'MERMA'
        ? 'Baja Operativa / Merma'
        : 'Almacén / Proveedor',
    responsible: m.responsible || 'Responsable Almacén',
    notes: m.notes || '',
  }));

  return { items: formattedItems, movements: formattedMovements };
}

// ==================== CONTROL OPERATIVO DIARIO (PostgreSQL + Legacy JSON Fallback) ====================

export async function getDailyControlWithWarehouse(tenantId: string, category: string, dateStr: string) {
  const cleanCat = category.toUpperCase();
  const targetDate = new Date(`${dateStr.slice(0, 10)}T00:00:00.000Z`);

  const dbControl = await prisma.dailyShiftControl.findFirst({
    where: {
      tenantId,
      category: cleanCat,
      date: targetDate,
    },
    include: { items: { orderBy: { createdAt: 'asc' } } },
  });

  // Consultar despachos de almacén para esta fecha y área (Cruce Almacén -> Control Diario)
  const movementTypeMap: Record<string, string> = {
    PARRILLAS: 'SALIDA_PARRILLAS',
    COCINA: 'SALIDA_COCINA',
    BAR: 'SALIDA_BAR',
  };
  const targetMovementType = movementTypeMap[cleanCat];
  const dayStart = new Date(`${dateStr.slice(0, 10)}T00:00:00.000Z`);
  const dayEnd = new Date(`${dateStr.slice(0, 10)}T23:59:59.999Z`);

  const warehouseDispatches = targetMovementType
    ? await prisma.warehouseMovement.findMany({
        where: {
          tenantId,
          movementType: targetMovementType,
          date: { gte: dayStart, lte: dayEnd },
        },
        include: { item: true },
      })
    : [];

  if (dbControl && dbControl.items.length > 0) {
    const mappedItems = dbControl.items.map((it) => {
      let extra: any = {};
      try {
        if (it.notes && it.notes.startsWith('{')) {
          extra = JSON.parse(it.notes);
        }
      } catch {
        extra = { textNotes: it.notes };
      }
      return {
        id: it.id,
        category: category.toLowerCase(),
        date: dateStr,
        productName: it.productName,
        shift: it.shift === 'NIGHT' || it.shift === 'NOCHE' ? 'NIGHT' : 'DAY',
        initialStock: it.initialStock,
        production: it.incomingQty,
        totalStock: it.totalAvailable,
        finalStock: it.finalStock,
        realConsumption: it.calculatedStock,
        salesStore: it.salesShop,
        salesDelivery: it.salesDelivery,
        totalSales: it.salesTotal,
        salesAmount: extra.salesAmount ?? 0,
        physicalLoss: it.reportedLoss ?? 0,
        difference: it.difference,
        salesBreakdown: extra.salesBreakdown || undefined,
        notes: extra.textNotes ?? (it.notes && !it.notes.startsWith('{') ? it.notes : ''),
        supervisor: it.responsible || dbControl.supervisor || '',
        createdAt: it.createdAt.toISOString(),
      };
    });

    return {
      data: {
        tenantId,
        category: category.toLowerCase(),
        date: dateStr,
        items: mappedItems,
        notes: dbControl.notes || '',
        supervisor: dbControl.supervisor || '',
        updatedAt: dbControl.updatedAt.toISOString(),
      },
      warehouseDispatches: warehouseDispatches.map((d) => ({
        id: d.id,
        itemName: d.item?.name,
        quantity: d.quantity,
        unit: d.item?.unit,
        responsible: d.responsible,
        documentNumber: d.referenceDoc,
      })),
    };
  }

  return {
    data: null,
    warehouseDispatches: warehouseDispatches.map((d) => ({
      id: d.id,
      itemName: d.item?.name,
      quantity: d.quantity,
      unit: d.item?.unit,
      responsible: d.responsible,
      documentNumber: d.referenceDoc,
    })),
  };
}

export async function getAllControlRecordsFromDb(tenantId: string) {
  const controls = await prisma.dailyShiftControl.findMany({
    where: { tenantId },
    include: { items: { orderBy: { createdAt: 'asc' } } },
    orderBy: { date: 'desc' },
  });

  const flat: any[] = [];
  for (const ctrl of controls) {
    const dateStr = ctrl.date.toISOString().split('T')[0];
    const cat = ctrl.category.toLowerCase();
    for (const it of ctrl.items) {
      let extra: any = {};
      try {
        if (it.notes && it.notes.startsWith('{')) {
          extra = JSON.parse(it.notes);
        }
      } catch {
        extra = { textNotes: it.notes };
      }
      flat.push({
        id: it.id,
        category: cat,
        date: dateStr,
        productName: it.productName,
        shift: it.shift === 'NIGHT' || it.shift === 'NOCHE' ? 'NIGHT' : 'DAY',
        initialStock: it.initialStock,
        production: it.incomingQty,
        totalStock: it.totalAvailable,
        finalStock: it.finalStock,
        realConsumption: it.calculatedStock,
        salesStore: it.salesShop,
        salesDelivery: it.salesDelivery,
        totalSales: it.salesTotal,
        salesAmount: extra.salesAmount ?? 0,
        physicalLoss: it.reportedLoss ?? 0,
        difference: it.difference,
        salesBreakdown: extra.salesBreakdown || undefined,
        notes: extra.textNotes ?? (it.notes && !it.notes.startsWith('{') ? it.notes : ''),
        supervisor: it.responsible || ctrl.supervisor || '',
        createdAt: it.createdAt.toISOString(),
      });
    }
  }
  return flat;
}
