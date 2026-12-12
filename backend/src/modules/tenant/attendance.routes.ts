import { Router, Response, NextFunction } from 'express';
import bcrypt from 'bcrypt';
import { prisma } from '../../lib/prisma.js';
import { AuthRequest } from '../../middleware/auth.js';
import { SunatService } from '../sunat/sunat.service.js';
import { BenefitsService } from './benefits.service.js';
import {
  requireModuleAccess,
  getEffectiveTenantSettings,
  resolveLunchRules,
} from '../../lib/system-config.js';
import {
  ensureAndGetShifts,
  getEmployeeScheduleForDate,
  getLimaDateInfo,
  parseHHMMToMinutes,
  syncAttendanceRecordsForScheduleChange,
  syncAttendanceRecordsForShiftUpdate,
  saveShiftSplitMeta,
  assignEmployeeShiftInDb,
  VALID_REST_DAYS,
} from '../../lib/operations-db.js';
import { getTenantId } from './tenant-context.js';

export const attendanceRouter = Router();

// ==========================================
// 4. CONTROL DE ASISTENCIA Y BIOMETRÍA (WORKERA / PUSH ADMS)
// ==========================================
attendanceRouter.get('/attendance', requireModuleAccess('attendance', 'OWN'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const level = (req as any).modulePermissionLevel;
    const attendanceWhere: any = { tenantId };
    if (level === 'OWN') {
      if (!req.user?.employeeId) {
        res.json({ success: true, data: { records: [], metrics: { totalRecords: 0, devicesConnected: 1, deviceLabel: 'Portal Colaborador', deviceLocation: 'Autoservicio', punctualityRate: 100, totalLateCount: 0, overtimeHours: 0, workeraConnected: false, workeraCompanyId: 'piorico', workeraLastSync: null } } });
        return;
      }
      attendanceWhere.employeeId = req.user.employeeId;
    }

    const tenant = await (prisma.tenant as any).findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        ruc: true,
        businessName: true,
        tradeName: true,
        workeraToken: true,
        workeraCompanyId: true,
        workeraLastSync: true,
      }
    });

    const fromParam = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from.trim()) ? req.query.from.trim() : '';
    const toParam = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to.trim()) ? req.query.to.trim() : '';
    if (fromParam || toParam) {
      attendanceWhere.date = {
        ...(fromParam ? { gte: new Date(`${fromParam}T00:00:00.000Z`) } : {}),
        ...(toParam ? { lte: new Date(`${toParam}T23:59:59.999Z`) } : {}),
      };
    }

    const [attendances, shifts, allEmpShifts] = await Promise.all([
      prisma.attendanceRecord.findMany({
        where: attendanceWhere,
        include: {
          employee: {
            select: {
              id: true,
              fullName: true,
              documentType: true,
              documentNumber: true,
              position: true,
              department: true,
              status: true,
            }
          },
          shift: {
            select: {
              id: true,
              code: true,
              name: true,
              startTime: true,
              endTime: true,
              breakMinutes: true,
              graceMinutes: true,
            }
          }
        },
        orderBy: { date: 'desc' },
        take: fromParam || toParam ? 10000 : 2000,
      }),
      ensureAndGetShifts(tenantId),
      prisma.employeeShift.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const enrichedAttendances = attendances.map((a) => {
      const catalogShift = a.shiftId ? shifts.find((s) => s.id === a.shiftId) : null;
      let resolvedShift = catalogShift
        ? {
            id: catalogShift.id,
            code: catalogShift.code,
            name: catalogShift.name,
            startTime: catalogShift.startTime,
            endTime: catalogShift.endTime,
            isSplitShift: Boolean(catalogShift.isSplitShift),
            startTime2: catalogShift.startTime2,
            endTime2: catalogShift.endTime2,
            hours: catalogShift.hours || `${catalogShift.startTime} - ${catalogShift.endTime}`,
          }
        : a.shift
          ? {
              id: a.shift.id,
              code: a.shift.code,
              name: a.shift.name,
              startTime: a.shift.startTime,
              endTime: a.shift.endTime,
              hours: `${a.shift.startTime} - ${a.shift.endTime}`,
            }
          : null;

      if (!resolvedShift && a.date) {
        const ymd = a.date.toISOString().slice(0, 10);
        const dow = a.date.getUTCDay();
        const empAssigns = allEmpShifts.filter((s) => s.employeeId === a.employeeId);
        const exact = empAssigns.find((s) => s.specificDate && s.specificDate.toISOString().slice(0, 10) === ymd);
        const tpl = empAssigns.find((s) => !s.specificDate && s.dayOfWeek === dow) || empAssigns.find((s) => !s.specificDate);
        const picked = exact || tpl;
        const sh = picked ? shifts.find((s) => s.id === picked.shiftId) : shifts[0];
        if (sh) {
          resolvedShift = {
            id: sh.id,
            code: sh.code,
            name: sh.name,
            startTime: sh.startTime,
            endTime: sh.endTime,
            hours: sh.hours || `${sh.startTime} - ${sh.endTime}`,
          };
        }
      }

      return {
        ...a,
        shift: resolvedShift,
      };
    });

    // Calcular métricas analíticas
    const totalRecords = attendances.length;
    const lateRecords = attendances.filter(a => a.lateMinutes > 0).length;
    const absentRecords = attendances.filter(a => a.status === 'ABSENT').length;
    const earlyLeaveRecords = attendances.filter(a => (a.earlyLeaveMinutes || 0) > 0).length;
    const punctualityRate = totalRecords > 0
      ? Math.round(((totalRecords - lateRecords - absentRecords) / totalRecords) * 100)
      : 100;
    const totalOvertimeHours = attendances.reduce((acc, curr) => acc + (curr.overtimeHours || 0), 0);
    const totalHolidayOvertimeHours = attendances.reduce((acc, curr) => acc + (curr.holidayOvertimeHours || 0), 0);
    const totalEarlyLeaveMinutes = attendances.reduce((acc, curr) => acc + (curr.earlyLeaveMinutes || 0), 0);
    const totalEffectiveHours = attendances.reduce((acc, curr) => acc + (curr.effectiveHours || 0), 0);

    // Determinar terminales activas y etiquetas según registros de hoy
    const recordedDevices = Array.from(new Set(
      attendances
        .map(a => a.deviceSource)
        .filter((d): d is string => Boolean(d && d.trim()))
    )).map(d => {
      if (d === 'KIOSKO_TABLET_PIORICO' || d === 'KIOSKO_TABLET' || d === 'KIOSKO_TABLET_OFFLINE') {
        return 'Kiosko Tablet (Biométrica Facial)';
      }
      if (d === 'MANUAL_RRHH') {
        return 'Marcación Manual (RRHH)';
      }
      if (d.includes('ZKTeco') || d.includes('BioTime') || d === 'HUELLERO_ZKTECO') {
        return 'Kiosko Tablet (Biométrica Facial)';
      }
      return d;
    });

    const activeDevicesList = recordedDevices.length > 0
      ? recordedDevices
      : ['Kiosko Tablet (Biométrica Facial)'];
    const deviceLabel = activeDevicesList[0];
    const devicesConnected = activeDevicesList.length;

    res.json({
      success: true,
      data: {
        tenant: {
          id: tenant?.id || tenantId,
          ruc: tenant?.ruc || '',
          businessName: tenant?.businessName || '',
          tradeName: tenant?.tradeName || null,
        },
        retentionPolicyYears: 5,
        records: enrichedAttendances,
        metrics: {
          totalRecords,
          devicesConnected,
          deviceLabel,
          deviceLocation: 'Sede Principal - Pío Rico',
          punctualityRate,
          totalLateCount: lateRecords,
          totalAbsentCount: absentRecords,
          totalEarlyLeaveCount: earlyLeaveRecords,
          totalEarlyLeaveMinutes,
          overtimeHours: parseFloat(totalOvertimeHours.toFixed(2)),
          holidayOvertimeHours: parseFloat(totalHolidayOvertimeHours.toFixed(2)),
          effectiveHours: parseFloat(totalEffectiveHours.toFixed(2)),
          workeraConnected: Boolean(tenant?.workeraToken),
          workeraCompanyId: tenant?.workeraCompanyId || 'piorico',
          workeraLastSync: tenant?.workeraLastSync || null,
        }
      }
    });
  } catch (error: any) {
    console.error('Error al listar marcaciones:', error);
    res.status(500).json({ success: false, message: 'Error al listar marcaciones.' });
  }
});

// GET /api/v1/tenant/attendance/shifts (Turnos Oficiales y Rol de Descanso Semanal Rotativo - PostgreSQL)
attendanceRouter.get('/attendance/shifts', requireModuleAccess('attendance', 'OWN'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const employees = await prisma.employee.findMany({
      where: { tenantId, status: 'ACTIVE' },
      select: { id: true, fullName: true, documentNumber: true, position: true, department: true },
      orderBy: { fullName: 'asc' },
    });

    const shifts = await ensureAndGetShifts(tenantId);
    const dbAssignments = await prisma.employeeShift.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });

    const defaultRestDays = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const roster = [];

    for (let idx = 0; idx < employees.length; idx++) {
      const emp = employees[idx];
      let assign = dbAssignments.find((a) => a.employeeId === emp.id);
      if (!assign || !shifts.some((s) => s.id === assign!.shiftId)) {
        const defaultShift = shifts[idx % shifts.length] || shifts[0];
        const defaultRest = defaultRestDays[idx % defaultRestDays.length];
        assign = await assignEmployeeShiftInDb(tenantId, emp.id, defaultShift.id, defaultRest);
      }
      const shiftObj = shifts.find((s) => s.id === assign!.shiftId) || shifts[0];
      const restDay = defaultRestDays[assign!.dayOfWeek ?? 0] || 'Domingo';
      roster.push({
        employee: emp,
        shift: shiftObj,
        restDay,
        rotationCycle: 'SEMANAL',
      });
    }

    res.json({
      success: true,
      data: {
        shifts,
        restDays: VALID_REST_DAYS,
        roster,
      },
    });
  } catch (error: any) {
    console.error('Error al obtener rol de turnos:', error);
    res.status(500).json({ success: false, message: 'Error al consultar rol de turnos rotativos.' });
  }
});

// POST /api/v1/tenant/attendance/shifts/save (Crear o Actualizar Turno de Trabajo en PostgreSQL)
attendanceRouter.post('/attendance/shifts/save', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const {
      id,
      code,
      name,
      startTime = '08:00',
      endTime = '16:00',
      isSplitShift = false,
      startTime2 = '',
      endTime2 = '',
      toleranceMinutes = 15,
      breakMinutes = 45,
    } = req.body;

    if (!name || !code) {
      res.status(400).json({ success: false, message: 'Nombre del turno y código son obligatorios.' });
      return;
    }

    if (isSplitShift && (!startTime2 || !endTime2)) {
      res.status(400).json({ success: false, message: 'En Turno Partido debes ingresar inicio y fin del 2do bloque.' });
      return;
    }

    const cleanCode = code.trim().toUpperCase();
    const cleanName = name.trim();
    const finalBreak = isSplitShift ? Number(req.body?.breakMinutes ?? 0) : Number(breakMinutes);

    if (id) {
      const existing = await prisma.shift.findFirst({ where: { id, tenantId } });
      if (existing) {
        const updated = await prisma.shift.update({
          where: { id },
          data: {
            code: cleanCode,
            name: cleanName,
            startTime,
            endTime,
            graceMinutes: Number(toleranceMinutes),
            breakMinutes: finalBreak,
            isActive: true,
          },
        });
        await saveShiftSplitMeta(
          tenantId,
          updated.id,
          isSplitShift ? { isSplitShift: true, startTime2, endTime2 } : null
        );
        const [all, tenantSettings] = await Promise.all([
          ensureAndGetShifts(tenantId),
          getEffectiveTenantSettings(tenantId),
        ]);
        const lunchRules = resolveLunchRules(tenantSettings);
        await syncAttendanceRecordsForShiftUpdate(tenantId, updated.id, all, {
          graceMinutes: tenantSettings.graceMinutes,
          ...lunchRules,
        }).catch(() => {});
        res.json({
          success: true,
          message: 'Configuración del turno actualizada correctamente en base de datos.',
          data: all.find((s) => s.id === updated.id) || updated,
        });
        return;
      }
    }

    const created = await prisma.shift.upsert({
      where: { tenantId_code: { tenantId, code: cleanCode } },
      create: {
        tenantId,
        code: cleanCode,
        name: cleanName,
        startTime,
        endTime,
        graceMinutes: Number(toleranceMinutes),
        breakMinutes: finalBreak,
        isActive: true,
      },
      update: {
        name: cleanName,
        startTime,
        endTime,
        graceMinutes: Number(toleranceMinutes),
        breakMinutes: finalBreak,
        isActive: true,
      },
    });
    await saveShiftSplitMeta(
      tenantId,
      created.id,
      isSplitShift ? { isSplitShift: true, startTime2, endTime2 } : null
    );
    const [all, tenantSettings] = await Promise.all([
      ensureAndGetShifts(tenantId),
      getEffectiveTenantSettings(tenantId),
    ]);
    const lunchRules = resolveLunchRules(tenantSettings);
    await syncAttendanceRecordsForShiftUpdate(tenantId, created.id, all, {
      graceMinutes: tenantSettings.graceMinutes,
      ...lunchRules,
    }).catch(() => {});
    res.json({
      success: true,
      message: 'Turno registrado exitosamente en base de datos.',
      data: all.find((s) => s.id === created.id) || created,
    });
  } catch (error: any) {
    console.error('Error al guardar turno:', error);
    res.status(500).json({ success: false, message: 'Error al guardar la configuración del turno.' });
  }
});

// DELETE /api/v1/tenant/attendance/shifts/:id (Eliminar Turno de Trabajo en PostgreSQL)
attendanceRouter.delete('/attendance/shifts/:id', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { id } = req.params;
    const shifts = await ensureAndGetShifts(tenantId);

    if (shifts.length <= 1) {
      res.status(400).json({ success: false, message: 'No se puede eliminar el único turno existente de la empresa.' });
      return;
    }

    const target = shifts.find((s) => s.id === id);
    if (!target) {
      res.status(404).json({ success: false, message: 'Turno no encontrado.' });
      return;
    }

    const fallbackShift = shifts.find((s) => s.id !== id) || shifts[0];
    await prisma.employeeShift.updateMany({
      where: { tenantId, shiftId: id },
      data: { shiftId: fallbackShift.id },
    });

    await prisma.shift.delete({ where: { id } });
    await saveShiftSplitMeta(tenantId, id, null).catch(() => {});

    res.json({ success: true, message: 'Turno eliminado correctamente.' });
  } catch (error: any) {
    console.error('Error al eliminar turno:', error);
    res.status(500).json({ success: false, message: 'Error al eliminar el turno.' });
  }
});

// POST /api/v1/tenant/attendance/shifts/reset (Restablecer Turnos Legales Estándar en PostgreSQL)
attendanceRouter.post('/attendance/shifts/reset', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    await prisma.shift.deleteMany({
      where: { tenantId, code: { notIn: ['TM', 'TT', 'TN'] } },
    });
    await prisma.shift.deleteMany({
      where: { tenantId },
    });
    const restored = await ensureAndGetShifts(tenantId);

    res.json({
      success: true,
      message: 'Turnos restablecidos a los estándares oficiales de ley (D.S. 007-2002-TR).',
      data: restored,
    });
  } catch (error: any) {
    console.error('Error al restablecer turnos:', error);
    res.status(500).json({ success: false, message: 'Error al restablecer los turnos.' });
  }
});

// POST /api/v1/tenant/attendance/shifts/assign (Asignar Turno y Día de Descanso Rotativo en PostgreSQL)
attendanceRouter.post('/attendance/shifts/assign', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { employeeId, shiftId, restDay, rotationCycle = 'SEMANAL' } = req.body;
    if (!employeeId || !shiftId || !restDay) {
      res.status(400).json({ success: false, message: 'employeeId, shiftId y restDay son obligatorios.' });
      return;
    }

    const emp = await prisma.employee.findFirst({ where: { id: employeeId, tenantId } });
    if (!emp) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado.' });
      return;
    }

    const assigned = await assignEmployeeShiftInDb(tenantId, employeeId, shiftId, restDay);
    const [allShifts, tenantSettings] = await Promise.all([
      ensureAndGetShifts(tenantId),
      getEffectiveTenantSettings(tenantId),
    ]);
    const todayLima = getLimaDateInfo(new Date());
    const todaySched = await getEmployeeScheduleForDate(tenantId, employeeId, todayLima.utcDate, allShifts, {
      isCalendarUtcDate: true,
    });
    const lunchRules = resolveLunchRules(tenantSettings);
    await syncAttendanceRecordsForScheduleChange(
      tenantId,
      [{ employeeId, dateStr: todayLima.dateStr, shiftId: assigned.shiftId, isRestDay: todaySched.isRestDay }],
      allShifts,
      { graceMinutes: tenantSettings.graceMinutes, ...lunchRules }
    ).catch(() => {});

    res.json({
      success: true,
      message: 'Turno y día de descanso rotativo asignados correctamente en base de datos.',
      data: {
        employeeId,
        shiftId: assigned.shiftId,
        restDay,
        rotationCycle,
      },
    });
  } catch (error: any) {
    console.error('Error al asignar turno rotativo:', error);
    res.status(500).json({ success: false, message: 'Error al asignar turno rotativo.' });
  }
});

// Helper: obtener lunes de la semana calendario (Lunes a Domingo) en formato YYYY-MM-DD
function getWeekStartMondayStr(dateInput?: string): string {
  const baseStr = dateInput && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())
    ? dateInput.trim()
    : getLimaDateInfo(new Date()).dateStr;
  const d = new Date(`${baseStr}T00:00:00.000Z`);
  const dow = d.getUTCDay(); // 0=Dom, 1=Lun, ..., 6=Sab
  const offsetToMonday = dow === 0 ? 6 : dow - 1;
  d.setUTCDate(d.getUTCDate() - offsetToMonday);
  return d.toISOString().slice(0, 10);
}

function buildWeekDays(weekStartStr: string): Array<{
  date: string;
  dayOfWeek: number;
  label: string;
  shortLabel: string;
  shortDate: string;
}> {
  const dayLabels = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const fullLabels = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
  const base = new Date(`${weekStartStr}T00:00:00.000Z`);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(base.getTime());
    d.setUTCDate(base.getUTCDate() + i);
    const date = d.toISOString().slice(0, 10);
    const dow = d.getUTCDay();
    const [, mm, dd] = date.split('-');
    days.push({
      date,
      dayOfWeek: dow,
      label: fullLabels[dow],
      shortLabel: dayLabels[dow],
      shortDate: `${dd}/${mm}`,
    });
  }
  return days;
}

// GET /api/v1/tenant/attendance/weekly-schedule?weekStart=YYYY-MM-DD
attendanceRouter.get('/attendance/weekly-schedule', requireModuleAccess('attendance', 'OWN'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const weekStart = getWeekStartMondayStr(req.query.weekStart as string | undefined);
    const days = buildWeekDays(weekStart);
    const weekEnd = days[days.length - 1]?.date || weekStart;
    const weekUtcDates = days.map((d) => new Date(`${d.date}T00:00:00.000Z`));

    const [employees, shifts, settings, allAssignments] = await Promise.all([
      prisma.employee.findMany({
        where: { tenantId, status: 'ACTIVE' },
        select: { id: true, fullName: true, documentNumber: true, position: true, department: true },
        orderBy: { fullName: 'asc' },
      }),
      ensureAndGetShifts(tenantId),
      getEffectiveTenantSettings(tenantId),
      prisma.employeeShift.findMany({
        where: {
          tenantId,
          OR: [{ specificDate: null }, { specificDate: { in: weekUtcDates } }],
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const { lunchAllowedMin: breakMinutesDefault } = resolveLunchRules(settings);
    const employeesSchedule = employees.map((emp) => {
      const empRows = allAssignments.filter((a) => a.employeeId === emp.id);
      const templateRows = empRows.filter((a) => !a.specificDate);
      const exactRows = empRows.filter((a) => a.specificDate);

      let totalWorkDays = 0;
      let totalGrossHours = 0;
      let totalNetHours = 0;
      let totalNightHours = 0;

      const dayCells = days.map((d) => {
        const exact = exactRows.find((r) => r.specificDate!.toISOString().slice(0, 10) === d.date);
        let shiftObj = shifts[0];
        let isRestDay = d.dayOfWeek === 0;
        let source: 'SPECIFIC_DATE' | 'WEEKLY_TEMPLATE' | 'DEFAULT' = 'DEFAULT';

        if (exact) {
          shiftObj = shifts.find((s) => s.id === exact.shiftId) || shifts[0];
          isRestDay = Boolean(exact.isRestDay);
          source = 'SPECIFIC_DATE';
        } else if (templateRows.length > 1) {
          const tpl = templateRows.find((r) => r.dayOfWeek === d.dayOfWeek);
          if (tpl) {
            shiftObj = shifts.find((s) => s.id === tpl.shiftId) || shifts[0];
            isRestDay = Boolean(tpl.isRestDay);
            source = 'WEEKLY_TEMPLATE';
          }
        } else if (templateRows.length === 1) {
          const single = templateRows[0];
          shiftObj = shifts.find((s) => s.id === single.shiftId) || shifts[0];
          isRestDay = Boolean(single.isRestDay || single.dayOfWeek === d.dayOfWeek);
          source = 'DEFAULT';
        }

        let netDayHours = 0;
        let grossDayHours = 0;
        let nightDayHours = 0;
        if (!isRestDay && shiftObj) {
          grossDayHours = shiftObj.durationHours || 8;
          const breakHrs = shiftObj.isSplitShift
            ? ((shiftObj.breakMinutes ?? 0) / 60)
            : (grossDayHours >= 6 ? ((shiftObj.breakMinutes ?? breakMinutesDefault) / 60) : 0);
          netDayHours = parseFloat(Math.max(0, grossDayHours - breakHrs).toFixed(2));
          nightDayHours = shiftObj.nightHours || 0;
          totalWorkDays++;
          totalGrossHours += grossDayHours;
          totalNetHours += netDayHours;
          totalNightHours += nightDayHours;
        }

        return {
          date: d.date,
          dayOfWeek: d.dayOfWeek,
          shiftId: isRestDay ? 'DSO' : (shiftObj?.id || shifts[0]?.id || ''),
          shiftCode: isRestDay ? 'DSO' : (shiftObj?.code || ''),
          shiftName: isRestDay ? 'Descanso (DSO)' : (shiftObj?.name || ''),
          hours: isRestDay ? 'Descanso' : (shiftObj?.hours || ''),
          type: isRestDay ? 'DSO' : (shiftObj?.type || 'DIURNO'),
          isRestDay,
          source,
          grossHours: grossDayHours,
          netHours: netDayHours,
          nightHours: nightDayHours,
        };
      });

      const roundedNet = parseFloat(totalNetHours.toFixed(2));
      const roundedGross = parseFloat(totalGrossHours.toFixed(2));
      const roundedNight = parseFloat(totalNightHours.toFixed(2));

      return {
        employee: emp,
        days: dayCells,
        totalWorkDays,
        totalGrossHours: roundedGross,
        totalNetHours: roundedNet,
        totalNightHours: roundedNight,
        overLimit48h: roundedNet > 48,
      };
    });

    res.json({
      success: true,
      data: {
        weekStart,
        weekEnd,
        days,
        shifts,
        employeesSchedule,
      },
    });
  } catch (error: any) {
    console.error('Error al consultar rol semanal:', error);
    res.status(500).json({ success: false, message: 'Error al cargar programación semanal de horarios.' });
  }
});

// POST /api/v1/tenant/attendance/weekly-schedule/save
attendanceRouter.post('/attendance/weekly-schedule/save', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { weekStart: rawWeekStart, mode = 'WEEK_ONLY', entries } = req.body || {};
    if (!Array.isArray(entries) || entries.length === 0) {
      res.status(400).json({ success: false, message: 'Debe enviar la programación de al menos un colaborador.' });
      return;
    }

    const weekStart = getWeekStartMondayStr(rawWeekStart);
    const weekDays = buildWeekDays(weekStart);
    const shifts = await ensureAndGetShifts(tenantId);
    const fallbackShiftId = shifts[0]?.id;
    if (!fallbackShiftId) {
      res.status(400).json({ success: false, message: 'No existen turnos configurados para la empresa.' });
      return;
    }
    const validShiftIds = new Set(shifts.map((s) => s.id));

    const employeeIds = Array.from(new Set(entries.map((e: any) => String(e.employeeId)).filter(Boolean)));
    const weekUtcDates = weekDays.map((d) => new Date(`${d.date}T00:00:00.000Z`));

    const specificRowsToCreate: any[] = [];
    const templateRowsToCreate: any[] = [];

    for (const entry of entries) {
      const empId = String(entry.employeeId || '').trim();
      if (!empId || !Array.isArray(entry.days)) continue;

      for (const dayItem of entry.days) {
        const dateStr = String(dayItem.date || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
        const utcDate = new Date(`${dateStr}T00:00:00.000Z`);
        const dow = typeof dayItem.dayOfWeek === 'number' ? dayItem.dayOfWeek : utcDate.getUTCDay();
        const isRestDay = Boolean(dayItem.isRestDay || dayItem.shiftId === 'DSO' || !dayItem.shiftId);
        const shiftId = !isRestDay && validShiftIds.has(dayItem.shiftId) ? dayItem.shiftId : fallbackShiftId;

        specificRowsToCreate.push({
          tenantId,
          employeeId: empId,
          shiftId,
          dayOfWeek: dow,
          specificDate: utcDate,
          isRestDay,
        });

        if (mode === 'WEEK_AND_TEMPLATE') {
          templateRowsToCreate.push({
            tenantId,
            employeeId: empId,
            shiftId,
            dayOfWeek: dow,
            specificDate: null,
            isRestDay,
          });
        }
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.employeeShift.deleteMany({
        where: {
          tenantId,
          employeeId: { in: employeeIds },
          specificDate: { in: weekUtcDates },
        },
      });
      if (specificRowsToCreate.length > 0) {
        await tx.employeeShift.createMany({ data: specificRowsToCreate });
      }
      if (mode === 'WEEK_AND_TEMPLATE' && templateRowsToCreate.length > 0) {
        const savedDows = Array.from(new Set(templateRowsToCreate.map((r) => r.dayOfWeek)));
        await tx.employeeShift.deleteMany({
          where: {
            tenantId,
            employeeId: { in: employeeIds },
            specificDate: null,
            dayOfWeek: { in: savedDows },
          },
        });
        await tx.employeeShift.createMany({ data: templateRowsToCreate });
      }
    });

    if (specificRowsToCreate.length > 0) {
      const settings = await getEffectiveTenantSettings(tenantId);
      const lunchRules = resolveLunchRules(settings);
      await syncAttendanceRecordsForScheduleChange(
        tenantId,
        specificRowsToCreate.map((r) => ({
          employeeId: r.employeeId,
          dateStr: r.specificDate.toISOString().slice(0, 10),
          shiftId: r.shiftId,
          isRestDay: r.isRestDay,
        })),
        shifts,
        { graceMinutes: settings.graceMinutes, ...lunchRules }
      );
    }

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: 'WEEKLY_SCHEDULE_SAVE',
        resource: 'ATTENDANCE_SHIFTS',
        details: JSON.stringify({ weekStart, mode, employeesCount: employeeIds.length, cellsCount: specificRowsToCreate.length }),
      },
    }).catch(() => {});

    res.json({
      success: true,
      message: mode === 'WEEK_AND_TEMPLATE'
        ? `Horario semanal (${weekStart}) y plantilla base guardados para ${employeeIds.length} colaborador(es).`
        : `Programación de la semana del ${weekStart} guardada para ${employeeIds.length} colaborador(es).`,
      data: { weekStart, employeesCount: employeeIds.length, cellsCount: specificRowsToCreate.length },
    });
  } catch (error: any) {
    console.error('Error al guardar horario semanal:', error);
    res.status(500).json({ success: false, message: 'Error al guardar programación semanal.' });
  }
});

// POST /api/v1/tenant/attendance/weekly-schedule/clone-previous
attendanceRouter.post('/attendance/weekly-schedule/clone-previous', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const targetWeekStart = getWeekStartMondayStr(req.body?.targetWeekStart);
    const targetDays = buildWeekDays(targetWeekStart);
    const prevUtcDates = targetDays.map((d) => new Date(new Date(`${d.date}T00:00:00.000Z`).getTime() - 7 * 86400000));
    const targetUtcDates = targetDays.map((d) => new Date(`${d.date}T00:00:00.000Z`));

    const requestedIds = Array.isArray(req.body?.employeeIds) ? req.body.employeeIds.map(String) : null;
    const [employees, shifts] = await Promise.all([
      prisma.employee.findMany({
        where: {
          tenantId,
          status: 'ACTIVE',
          ...(requestedIds && requestedIds.length > 0 ? { id: { in: requestedIds } } : {}),
        },
        select: { id: true },
      }),
      ensureAndGetShifts(tenantId),
    ]);

    if (employees.length === 0 || shifts.length === 0) {
      res.status(400).json({ success: false, message: 'No hay colaboradores activos o turnos disponibles para clonar.' });
      return;
    }

    const empIds = employees.map((e) => e.id);
    const sourceRows = await prisma.employeeShift.findMany({
      where: {
        tenantId,
        employeeId: { in: empIds },
        OR: [{ specificDate: null }, { specificDate: { in: prevUtcDates } }],
      },
      orderBy: { createdAt: 'desc' },
    });

    const fallbackShiftId = shifts[0].id;
    const rowsToCreate: any[] = [];

    for (const empId of empIds) {
      const empRows = sourceRows.filter((r) => r.employeeId === empId);
      const templates = empRows.filter((r) => !r.specificDate);

      for (let i = 0; i < targetDays.length; i++) {
        const targetDay = targetDays[i];
        const prevDateStr = prevUtcDates[i].toISOString().slice(0, 10);
        const prevExact = empRows.find(
          (r) => r.specificDate && r.specificDate.toISOString().slice(0, 10) === prevDateStr
        );
        const tplDay = templates.length > 1
          ? templates.find((r) => r.dayOfWeek === targetDay.dayOfWeek)
          : templates[0];

        const chosen = prevExact || tplDay;
        const isRestDay = chosen
          ? Boolean(chosen.isRestDay || (!prevExact && templates.length === 1 && chosen.dayOfWeek === targetDay.dayOfWeek))
          : targetDay.dayOfWeek === 0;
        const shiftId = chosen && shifts.some((s) => s.id === chosen.shiftId) ? chosen.shiftId : fallbackShiftId;

        rowsToCreate.push({
          tenantId,
          employeeId: empId,
          shiftId,
          dayOfWeek: targetDay.dayOfWeek,
          specificDate: targetUtcDates[i],
          isRestDay,
        });
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.employeeShift.deleteMany({
        where: { tenantId, employeeId: { in: empIds }, specificDate: { in: targetUtcDates } },
      });
      if (rowsToCreate.length > 0) {
        await tx.employeeShift.createMany({ data: rowsToCreate });
      }
    });

    if (rowsToCreate.length > 0) {
      const settings = await getEffectiveTenantSettings(tenantId);
      const lunchRules = resolveLunchRules(settings);
      await syncAttendanceRecordsForScheduleChange(
        tenantId,
        rowsToCreate.map((r) => ({
          employeeId: r.employeeId,
          dateStr: r.specificDate.toISOString().slice(0, 10),
          shiftId: r.shiftId,
          isRestDay: r.isRestDay,
        })),
        shifts,
        { graceMinutes: settings.graceMinutes, ...lunchRules }
      );
    }

    res.json({
      success: true,
      message: `Semana anterior (${prevUtcDates[0]?.toISOString().slice(0, 10) || targetWeekStart}) clonada al bloque del ${targetWeekStart} para ${empIds.length} colaborador(es).`,
      data: { targetWeekStart, clonedEmployees: empIds.length },
    });
  } catch (error: any) {
    console.error('Error al clonar semana anterior:', error);
    res.status(500).json({ success: false, message: 'Error al clonar la programación de la semana anterior.' });
  }
});


// Probar conectividad real con el dispositivo biométrico en red local (TCP/IP)
attendanceRouter.post('/attendance/biometric/test-connection', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { type, ip, port } = req.body;
    if (type === 'usb_dat') {
      res.json({
        success: true,
        connected: false,
        isUsb: true,
        message: 'Modo USB seleccionado. Las marcaciones se importan mediante archivo (.dat / .xls).'
      });
      return;
    }

    if (!ip || !port) {
      res.status(400).json({ success: false, connected: false, message: 'Dirección IP y puerto requeridos.' });
      return;
    }

    const net = await import('net');
    const socket = new net.Socket();
    let isDone = false;

    const cleanup = () => {
      if (!isDone) {
        isDone = true;
        socket.destroy();
      }
    };

    socket.setTimeout(2500);

    socket.on('connect', () => {
      cleanup();
      res.json({
        success: true,
        connected: true,
        message: `Conexión establecida con éxito con el huellero biométrico en ${ip}:${port}.`
      });
    });

    socket.on('timeout', () => {
      cleanup();
      res.json({
        success: true,
        connected: false,
        message: `Tiempo de espera agotado. El huellero en ${ip}:${port} no responde o está apagado.`
      });
    });

    socket.on('error', (err) => {
      cleanup();
      res.json({
        success: true,
        connected: false,
        message: `No se pudo conectar con el dispositivo (${err.message}). Verifique la red local y la IP.`
      });
    });

    socket.connect(Number(port), String(ip).trim());
  } catch (err: any) {
    res.status(500).json({
      success: false,
      connected: false,
      message: err.message || 'Error al verificar conexión con el biométrico.'
    });
  }
});


// Guardar configuración del Marcador Workera
attendanceRouter.post('/attendance/workera/config', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { workeraToken, workeraCompanyId } = req.body;

    const updated = await (prisma.tenant as any).update({
      where: { id: tenantId },
      data: {
        workeraToken: workeraToken?.trim() || null,
        workeraCompanyId: workeraCompanyId?.trim() || null,
      }
    });

    res.json({
      success: true,
      message: 'Configuración de Workera guardada exitosamente.',
      data: {
        workeraConnected: Boolean(updated.workeraToken),
        workeraCompanyId: updated.workeraCompanyId,
        workeraLastSync: updated.workeraLastSync
      }
    });
  } catch (error: any) {
    console.error('Error al configurar Workera:', error);
    res.status(500).json({ success: false, message: 'Error al guardar configuración de Workera.' });
  }
});

// Sincronización / Actualización en vivo de marcaciones reales (NUNCA sobreescribe ni inventa marcaciones simuladas)
attendanceRouter.post('/attendance/workera/sync', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const tenant = await (prisma.tenant as any).findUnique({
      where: { id: tenantId },
      select: { id: true, workeraToken: true, workeraCompanyId: true }
    });

    if (!tenant) {
      res.status(404).json({ success: false, message: 'Empresa no encontrada.' });
      return;
    }

    const { utcDate } = getLimaDateInfo(new Date());
    const realTodayCount = await prisma.attendanceRecord.count({
      where: { tenantId, date: utcDate },
    });

    const now = new Date();
    await (prisma.tenant as any).update({
      where: { id: tenantId },
      data: { workeraLastSync: now }
    });

    res.json({
      success: true,
      message: realTodayCount > 0
        ? `Marcaciones reales actualizadas (${realTodayCount} registros sincronizados en vivo para hoy).`
        : 'Conectado en tiempo real. Aún no hay marcaciones registradas hoy en el Kiosko o huellero.',
      syncedCount: realTodayCount,
      lastSync: now.toISOString(),
    });
  } catch (error: any) {
    console.error('Error al actualizar marcaciones en vivo:', error);
    res.status(500).json({ success: false, message: 'Error al consultar marcaciones en vivo.' });
  }
});

// Importación de archivo de reporte de Asistencia / Huellero (ZKTeco, BioTime, Workera, Excel/CSV)
attendanceRouter.post('/attendance/workera/import', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { records, autoCreateEmployees = true } = req.body;
    if (!records || !Array.isArray(records) || records.length === 0) {
      res.status(400).json({ success: false, message: 'No se recibieron registros de marcación válidos para importar.' });
      return;
    }

    const [employees, settings, shifts, empShiftRows] = await Promise.all([
      prisma.employee.findMany({ where: { tenantId } }),
      getEffectiveTenantSettings(tenantId),
      ensureAndGetShifts(tenantId),
      prisma.employeeShift.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } }),
    ]);

    const { lunchAllowedMin, lunchGraceMin, lunchExcessAsLate, entryGraceMin } = resolveLunchRules(settings);

    const empShiftMap = new Map<string, (typeof shifts)[0]>();
    for (const row of empShiftRows) {
      const sh = shifts.find(s => s.id === row.shiftId);
      if (sh && !empShiftMap.has(row.employeeId)) {
        empShiftMap.set(row.employeeId, sh);
      }
    }

    const employeeMap = new Map<string, typeof employees[0]>();
    employees.forEach(e => {
      const doc = e.documentNumber.trim();
      employeeMap.set(doc, e);
      employeeMap.set(doc.padStart(8, '0'), e);
      employeeMap.set(doc.replace(/^0+/, ''), e);
    });

    // 1. Identificar y registrar automáticamente nuevos colaboradores en nómina
    let defaultYear = 2026;
    let defaultMonth = 11;
    for (const r of records) {
      if (r.date && typeof r.date === 'string') {
        if (r.date.includes('/')) {
          const parts = r.date.split('/');
          if (parts.length === 3) {
            defaultMonth = parseInt(parts[1], 10) || 11;
            defaultYear = parseInt(parts[2], 10) || 2026;
            break;
          }
        } else if (r.date.includes('-')) {
          const parts = r.date.split('-');
          if (parts.length >= 3) {
            defaultYear = parseInt(parts[0], 10) || 2026;
            defaultMonth = parseInt(parts[1], 10) || 11;
            break;
          }
        }
      }
    }

    let createdEmployeesCount = 0;
    if (autoCreateEmployees) {
      const pendingEmployees = new Map<string, { rawName: string; department: string }>();
      for (const item of records) {
        const rawDoc = String(item.documentNumber || item.dni || item.rut || item.id || '').trim();
        if (!rawDoc) continue;
        const doc = /^\d+$/.test(rawDoc) ? rawDoc.padStart(8, '0') : rawDoc;
        if (!employeeMap.has(doc) && !employeeMap.has(rawDoc) && !pendingEmployees.has(doc) && doc.length >= 7) {
          const rawName = (item.fullName || item.name || `Colaborador ${doc}`).trim();
          pendingEmployees.set(doc, { rawName, department: item.department || 'Planta / Operaciones' });
        }
      }

      for (const [doc, info] of pendingEmployees.entries()) {
        const cleanDni = doc.replace(/\D/g, '');
        let firstName = '';
        let paternalSurname = '';
        let maternalSurname = '';
        let fullName = info.rawName;

        const paddedClean = cleanDni.padStart(8, '0');
        // Intentar enriquecer automáticamente con RENIEC oficial si tiene 7 u 8 dígitos
        if (paddedClean.length === 8) {
          try {
            const reniec = await SunatService.lookupDni(paddedClean, true);
            if (reniec && reniec.nombres) {
              firstName = reniec.nombres;
              paternalSurname = reniec.apellidoPaterno;
              maternalSurname = reniec.apellidoMaterno;
              fullName = reniec.nombreCompleto;
            }
          } catch {
            // Fallback a desglose de texto
          }
        }

        if (!firstName) {
          const nameParts = info.rawName.split(/\s+/).filter(Boolean);
          if (nameParts.length >= 3) {
            firstName = nameParts[0] || 'Colaborador';
            paternalSurname = nameParts[1] || '';
            maternalSurname = nameParts.slice(2).join(' ') || '';
          } else if (nameParts.length === 2) {
            firstName = nameParts[0];
            paternalSurname = nameParts[1];
            maternalSurname = '';
          } else {
            firstName = nameParts[0] || 'Colaborador';
            paternalSurname = '';
            maternalSurname = '';
          }

          const calculatedFullName = [paternalSurname, maternalSurname].filter(Boolean).length > 0
            ? `${[paternalSurname, maternalSurname].filter(Boolean).join(' ')}, ${firstName}`.toUpperCase()
            : (info.rawName || firstName).toUpperCase();
          fullName = calculatedFullName;
        }

        try {
          const emp = await prisma.employee.create({
            data: {
              tenantId,
              documentType: '01',
              documentNumber: doc,
              firstName,
              paternalSurname,
              maternalSurname,
              fullName,
              position: (!info.department || info.department === 'Empresa') ? 'Colaborador Operativo' : info.department,
              department: (!info.department || info.department === 'Empresa') ? 'Planta / Operaciones' : info.department,
              hireDate: new Date(Date.UTC(defaultYear, defaultMonth - 1, 1, 0, 0, 0, 0)),
              basicSalary: 1230.0,
              status: 'ACTIVE',
              regime: 'DL_728',
              contractType: '01',
              pensionSystem: 'ONP',
              healthSystem: 'ESSALUD',
              hasLifeInsurance: true,
            }
          });
          employeeMap.set(doc, emp);
          employeeMap.set(doc.replace(/^0+/, ''), emp);
          createdEmployeesCount++;
        } catch {
          const existing = await prisma.employee.findFirst({
            where: { tenantId, documentNumber: doc }
          });
          if (existing) {
            employeeMap.set(doc, existing);
            employeeMap.set(doc.replace(/^0+/, ''), existing);
          }
        }
      }
    }

    // 2. Procesar y estructurar todas las marcaciones en memoria
    const attendanceMap = new Map<string, any>();
    let ignoredCount = 0;

    for (const item of records) {
      try {
        const rawDoc = String(item.documentNumber || item.dni || item.rut || item.id || '').trim();
        if (!rawDoc) {
          ignoredCount++;
          continue;
        }

        const doc = /^\d+$/.test(rawDoc) ? rawDoc.padStart(8, '0') : rawDoc;
        const emp = employeeMap.get(doc) || employeeMap.get(rawDoc) || employeeMap.get(rawDoc.replace(/^0+/, ''));
        if (!emp) {
          ignoredCount++;
          continue;
        }

        let year = 2026;
        let month = 11;
        let day = 1;

        if (item.date) {
          if (typeof item.date === 'string') {
            if (item.date.includes('/')) {
              const parts = item.date.split('/');
              if (parts.length === 3) {
                day = parseInt(parts[0], 10) || 1;
                month = parseInt(parts[1], 10) || 11;
                year = parseInt(parts[2], 10) || 2026;
              }
            } else if (item.date.includes('-')) {
              const parts = item.date.split('-');
              if (parts.length >= 3) {
                year = parseInt(parts[0], 10) || 2026;
                month = parseInt(parts[1], 10) || 11;
                day = parseInt(parts[2].slice(0, 2), 10) || 1;
              }
            }
          } else if (item.date instanceof Date && !isNaN(item.date.getTime())) {
            year = item.date.getUTCFullYear();
            month = item.date.getUTCMonth() + 1;
            day = item.date.getUTCDate();
          }
        }

        const recordDate = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
        const toLimaInstant = (hh: number, mm: number) => new Date(Date.UTC(year, month - 1, day, hh + 5, mm, 0, 0));

        let checkIn: Date | null = null;
        let lunchOut: Date | null = null;
        let expectedLunchReturn: Date | null = null;
        let lunchReturn: Date | null = null;
        let checkOut: Date | null = null;

        // 1ra marcación: Ingreso (hora local America/Lima UTC-5)
        if (item.checkIn && item.checkIn !== '--:--' && item.checkIn !== '-') {
          const parts = item.checkIn.split(':');
          const h = parseInt(parts[0], 10) || 0;
          const m = parseInt(parts[1], 10) || 0;
          checkIn = toLimaInstant(h, m);
        }

        // 2da marcación: Salida de refrigerio (hora local America/Lima UTC-5)
        if (item.lunchOut && item.lunchOut !== '--:--' && item.lunchOut !== '-') {
          const parts = item.lunchOut.split(':');
          const h = parseInt(parts[0], 10) || 0;
          const m = parseInt(parts[1], 10) || 0;
          lunchOut = toLimaInstant(h, m);
          if (checkIn && lunchOut.getTime() < checkIn.getTime()) {
            lunchOut = new Date(lunchOut.getTime() + 24 * 3600 * 1000);
          }
          expectedLunchReturn = new Date(lunchOut.getTime() + lunchAllowedMin * 60 * 1000);
        }

        // 3ra marcación: Vuelta de refrigerio (hora local America/Lima UTC-5)
        if (item.lunchReturn && item.lunchReturn !== '--:--' && item.lunchReturn !== '-') {
          const parts = item.lunchReturn.split(':');
          const h = parseInt(parts[0], 10) || 0;
          const m = parseInt(parts[1], 10) || 0;
          lunchReturn = toLimaInstant(h, m);
          const refBase = lunchOut || checkIn;
          if (refBase && lunchReturn.getTime() < refBase.getTime()) {
            lunchReturn = new Date(lunchReturn.getTime() + 24 * 3600 * 1000);
          }
        }

        // 4ta marcación: Salida de la jornada (hora local America/Lima UTC-5)
        if (item.checkOut && item.checkOut !== '--:--' && item.checkOut !== '-') {
          const parts = item.checkOut.split(':');
          const h = parseInt(parts[0], 10) || 0;
          const m = parseInt(parts[1], 10) || 0;
          checkOut = toLimaInstant(h, m);
          // Soporte para cruce de medianoche (Cross-midnight: ej. entra 16:15 y sale 00:30)
          if (checkIn && checkOut.getTime() <= checkIn.getTime()) {
            checkOut = new Date(checkOut.getTime() + 24 * 3600 * 1000);
          }
        }

        // Cálculo de minutos y exceso de refrigerio según Configuración del tenant
        let lunchDurationMinutes = 0;
        let lunchExcessMinutes = 0;
        if (lunchOut && lunchReturn) {
          const diffMs = lunchReturn.getTime() - lunchOut.getTime();
          lunchDurationMinutes = Math.max(0, Math.round(diffMs / (60 * 1000)));
          lunchExcessMinutes = lunchDurationMinutes > (lunchAllowedMin + lunchGraceMin)
            ? Math.max(0, lunchDurationMinutes - lunchAllowedMin)
            : 0;
        } else if (item.lunchDurationMinutes) {
          lunchDurationMinutes = parseInt(item.lunchDurationMinutes, 10) || 0;
          lunchExcessMinutes = lunchDurationMinutes > (lunchAllowedMin + lunchGraceMin)
            ? Math.max(0, lunchDurationMinutes - lunchAllowedMin)
            : 0;
        }

        let lateMinutes = item.lateMinutes !== undefined ? parseInt(item.lateMinutes, 10) : 0;
        if (isNaN(lateMinutes)) lateMinutes = 0;
        let overtimeHours = item.overtimeHours !== undefined ? parseFloat(item.overtimeHours) : 0.0;
        if (isNaN(overtimeHours)) overtimeHours = 0.0;

        // Turno asignado en PostgreSQL para esa fecha o coincidencia más cercana contra turnos oficiales del tenant
        const recDateYmd = recordDate.toISOString().slice(0, 10);
        const recDow = recordDate.getUTCDay();
        const empAssigns = empShiftRows.filter(s => s.employeeId === emp.id);
        const exactAssign = empAssigns.find(s => s.specificDate && s.specificDate.toISOString().slice(0, 10) === recDateYmd);
        const templateAssign = empAssigns.find(s => !s.specificDate && s.dayOfWeek === recDow) || empAssigns.find(s => !s.specificDate);
        const matchedAssign = exactAssign || templateAssign;
        const assignedShift = (matchedAssign ? shifts.find(s => s.id === matchedAssign.shiftId) : null) || empShiftMap.get(emp.id) || null;
        if (checkIn && item.lateMinutes === undefined) {
          const totalMinutes = getLimaDateInfo(checkIn).totalMinutes;

          let scheduledStartMin = 8 * 60;
          let shiftTol = entryGraceMin;

          if (assignedShift && assignedShift.startTime) {
            const [sh, sm] = assignedShift.startTime.split(':').map(n => parseInt(n, 10) || 0);
            scheduledStartMin = sh * 60 + sm;
            shiftTol = Number(settings.graceMinutes ?? assignedShift.toleranceMinutes ?? 15);
          } else {
            let minDiff = Infinity;
            for (const shObj of shifts) {
              const [sh, sm] = (shObj.startTime || '08:00').split(':').map(n => parseInt(n, 10) || 0);
              const candidateMin = sh * 60 + sm;
              const diff = Math.abs(totalMinutes - candidateMin);
              if (diff < minDiff) {
                minDiff = diff;
                scheduledStartMin = candidateMin;
                shiftTol = Number(settings.graceMinutes ?? shObj.toleranceMinutes ?? 15);
              }
            }
          }

          if (totalMinutes > scheduledStartMin + shiftTol) {
            lateMinutes = totalMinutes - scheduledStartMin;
          }
        }

        if (lunchExcessMinutes > 0 && lunchExcessAsLate) {
          lateMinutes += lunchExcessMinutes;
        }

        let status = 'PRESENT';
        if (item.status === 'EXCUSED' || item.status === 'DSO' || item.status === 'HOLIDAY' || item.status === 'VACATION' ||
            (item.notes && (item.notes.toLowerCase().includes('descanso') || item.notes.toLowerCase().includes('dso')))) {
          status = 'EXCUSED';
        } else if (checkIn || checkOut) {
          status = lateMinutes > 0 ? 'LATE' : 'PRESENT';
        } else if (item.isAbsence || item.status === 'ABSENT' || (item.absenceMinutes && parseFloat(item.absenceMinutes) >= 480)) {
          status = 'ABSENT';
        } else {
          status = 'EXCUSED';
        }

        const deviceSource = item.source || item.device || 'HUELLERO_ZKTECO';
        let earlyLeaveMinutes = item.earlyLeaveMinutes !== undefined ? parseInt(item.earlyLeaveMinutes, 10) : 0;
        if (isNaN(earlyLeaveMinutes)) earlyLeaveMinutes = 0;
        let effectiveHours = item.effectiveHours !== undefined ? parseFloat(item.effectiveHours) : 0.0;
        if (isNaN(effectiveHours)) effectiveHours = 0.0;
        if (effectiveHours === 0 && checkIn && checkOut) {
          const diffMs = checkOut.getTime() - checkIn.getTime();
          const effMin = Math.max(0, (diffMs / (60 * 1000)) - lunchDurationMinutes);
          effectiveHours = parseFloat((effMin / 60).toFixed(2));
        }
        let holidayOvertimeHours = item.holidayOvertimeHours !== undefined ? parseFloat(item.holidayOvertimeHours) : 0.0;
        if (isNaN(holidayOvertimeHours)) holidayOvertimeHours = 0.0;
        const notes = item.notes || item.rawException || null;

        const dateIso = recordDate.toISOString().slice(0, 10);
        const mapKey = `${emp.id}_${dateIso}`;

        attendanceMap.set(mapKey, {
          tenantId,
          employeeId: emp.id,
          shiftId: assignedShift?.id || shifts[0]?.id || null,
          date: recordDate,
          checkIn,
          lunchOut,
          expectedLunchReturn,
          lunchReturn,
          checkOut,
          lunchDurationMinutes,
          lunchExcessMinutes,
          lateMinutes,
          earlyLeaveMinutes,
          effectiveHours,
          overtimeHours,
          holidayOvertimeHours,
          notes,
          status,
          deviceSource,
        });
      } catch (itemError) {
        console.warn('Error al procesar registro individual de marcación:', itemError);
        ignoredCount++;
      }
    }

    const attendanceRecordsToInsert = Array.from(attendanceMap.values());
    const processedCount = attendanceRecordsToInsert.length;

    // 3. Inserción BULK ultrarrápida (en 1 sola operación a base de datos en menos de 1 segundo)
    if (attendanceRecordsToInsert.length > 0) {
      const empIds = Array.from(new Set(attendanceRecordsToInsert.map(a => a.employeeId)));
      let minDate = attendanceRecordsToInsert[0].date;
      let maxDate = attendanceRecordsToInsert[0].date;
      for (const a of attendanceRecordsToInsert) {
        if (a.date < minDate) minDate = a.date;
        if (a.date > maxDate) maxDate = a.date;
      }

      await prisma.attendanceRecord.deleteMany({
        where: {
          tenantId,
          employeeId: { in: empIds },
          date: { gte: minDate, lte: maxDate }
        }
      });

      await prisma.attendanceRecord.createMany({
        data: attendanceRecordsToInsert,
        skipDuplicates: true
      });
    }

    res.json({
      success: true,
      message: `Se importaron ${processedCount} marcaciones del huellero exitosamente.${createdEmployeesCount > 0 ? ` Se registraron automáticamente ${createdEmployeesCount} colaboradores en la nómina.` : ''}${ignoredCount > 0 ? ` (${ignoredCount} registros ignorados)` : ''}`,
      processedCount,
      createdEmployeesCount,
      ignoredCount
    });
  } catch (error: any) {
    console.error('Error al importar marcaciones del huellero:', error);
    res.status(500).json({ success: false, message: 'Error al procesar el archivo de reporte del huellero.' });
  }
});

// POST /api/v1/tenant/attendance/punch
// Helper compartido: validar contraseña de supervisor / administrador por bcrypt (SUNAFIL D.S. 004-2006-TR)
async function verifySupervisorPassword(
  tenantId: string,
  reqUser: AuthRequest['user'],
  rawPassword: string
): Promise<{ ok: boolean; authorizerName: string }> {
  const inputPassword = rawPassword.trim();
  if (!inputPassword) return { ok: false, authorizerName: '' };

  if (reqUser?.id) {
    const sessionUser = await prisma.user.findUnique({ where: { id: reqUser.id } });
    if (sessionUser && sessionUser.isActive && await bcrypt.compare(inputPassword, sessionUser.passwordHash)) {
      return { ok: true, authorizerName: sessionUser.fullName };
    }
  }

  const tenantManagers = await prisma.user.findMany({
    where: {
      tenantId,
      isActive: true,
      role: { in: ['TENANT_ADMIN', 'HR_MANAGER', 'ATTENDANCE_SUPERVISOR'] },
    },
  });
  for (const mgr of tenantManagers) {
    if (reqUser?.id && mgr.id === reqUser.id) continue;
    if (await bcrypt.compare(inputPassword, mgr.passwordHash)) {
      return { ok: true, authorizerName: mgr.fullName };
    }
  }

  return { ok: false, authorizerName: '' };
}

// Bloqueo en memoria para evitar doble marcación concurrente del mismo colaborador en Kiosko
const inFlightAttendancePunches = new Set<string>();
const KIOSK_PUNCH_COOLDOWN_MS = 5 * 60 * 1000;

// Lógica Secuencial de Marcaciones (1=Ingreso, 2=Salida Refrigerio, 3=Vuelta Refrigerio, 4=Salida Jornada)
attendanceRouter.post('/attendance/punch', async (req: AuthRequest, res: Response, next: NextFunction) => {
  if (req.user?.role === 'KIOSK_TERMINAL') {
    (req as any).modulePermission = 'KIOSK';
    next();
    return;
  }
  return requireModuleAccess('attendance', 'OWN')(req, res, next);
}, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const permLevel = (req as any).modulePermissionLevel || (req as any).modulePermission || 'NONE';
    const { employeeId, documentNumber, punchTime, device = 'PORTAL_HUELLERO_EN_VIVO', managerPassword, justification } = req.body;

    if ((permLevel === 'OWN' || req.user?.role === 'KIOSK_TERMINAL') && device === 'MANUAL_RRHH') {
      res.status(403).json({ success: false, message: 'No autorizado para registrar marcaciones manuales de RRHH.' });
      return;
    }

    // Validación de seguridad para Marcación Manual (RRHH)
    let auditNote: string | undefined = undefined;
    let manualAuthorizerName = '';
    if (device === 'MANUAL_RRHH') {
      if (!justification || String(justification).trim().length < 4) {
        res.status(400).json({
          success: false,
          message: 'Debe ingresar una justificación obligatoria para la marcación manual (mínimo 4 caracteres).'
        });
        return;
      }

      if (!managerPassword || !String(managerPassword).trim()) {
        res.status(400).json({
          success: false,
          message: 'Debe ingresar la contraseña del encargado/supervisor para autorizar la marcación manual.'
        });
        return;
      }

      const authCheck = await verifySupervisorPassword(tenantId, req.user, String(managerPassword));
      if (!authCheck.ok) {
        res.status(403).json({
          success: false,
          message: 'Contraseña de encargado incorrecta. Ingrese la clave de su usuario administrador o supervisor.'
        });
        return;
      }

      manualAuthorizerName = authCheck.authorizerName;
      auditNote = `[MANUAL RRHH] Autorizado por: ${manualAuthorizerName}. Motivo: ${String(justification).trim()}`;
    }

    let employee = null;
    if (employeeId) {
      employee = await prisma.employee.findFirst({ where: { id: employeeId, tenantId } });
    } else if (documentNumber) {
      const cleanDoc = String(documentNumber).trim().toUpperCase().replace(/\s+/g, '');
      if (!/^[A-Z0-9-]{6,20}$/.test(cleanDoc)) {
        res.status(400).json({
          success: false,
          message: `Documento incompleto o inválido (${cleanDoc.length} caracteres). El DNI tiene 8 dígitos y el Carné de Extranjería / Pasaporte entre 6 y 20 caracteres.`,
        });
        return;
      }
      employee = await prisma.employee.findFirst({
        where: {
          tenantId,
          documentNumber: cleanDoc,
        }
      });
      if (!employee) {
        if (/^\d{1,7}$/.test(cleanDoc)) {
          res.status(400).json({
            success: false,
            message: `Documento incompleto (${cleanDoc.length} ${cleanDoc.length === 1 ? 'dígito' : 'dígitos'}). El DNI peruano debe tener exactamente 8 dígitos numéricos.`,
          });
          return;
        }
        res.status(404).json({ success: false, message: 'Colaborador no encontrado con el documento proporcionado.' });
        return;
      }
      if (employee.status !== 'ACTIVE') {
        res.status(403).json({ success: false, message: 'El colaborador no se encuentra activo para registrar asistencia.' });
        return;
      }
      if (employee.documentType === '01' && !/^\d{8}$/.test(cleanDoc)) {
        res.status(400).json({
          success: false,
          message: `DNI inválido (${cleanDoc.length} caracteres). El DNI peruano debe tener exactamente 8 dígitos numéricos.`,
        });
        return;
      }
    }

    if (!employee) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado con el DNI o ID proporcionado.' });
      return;
    }

    if (req.user?.role !== 'KIOSK_TERMINAL' && permLevel === 'OWN' && (!req.user?.employeeId || employee.id !== req.user.employeeId)) {
      res.status(403).json({ success: false, message: 'Como colaborador solo puedes registrar tu propia asistencia.' });
      return;
    }

    // En marcaciones en vivo del Kiosko/Portal siempre prevalece la hora oficial exacta del servidor (NTP);
    // solo las marcaciones manuales de RRHH o en cola offline conservan su punchTime específico.
    const isManualOrOffline = device === 'MANUAL_RRHH' || device === 'KIOSKO_TABLET_OFFLINE';
    const parsedPunch = punchTime ? new Date(punchTime) : null;
    const now = isManualOrOffline && parsedPunch && !isNaN(parsedPunch.getTime()) ? parsedPunch : new Date();
    const limaNow = getLimaDateInfo(now);
    const today = limaNow.utcDate;
    const yesterday = new Date(today.getTime() - 86400000);

    const lockKey = `${tenantId}:${employee.id}`;
    if (device !== 'MANUAL_RRHH' && inFlightAttendancePunches.has(lockKey)) {
      res.status(409).json({
        success: false,
        code: 'ATTENDANCE_DUPLICATE_IN_FLIGHT',
        message: `Ya se está procesando una marcación para ${employee.fullName}. Espere un momento.`,
      });
      return;
    }

    inFlightAttendancePunches.add(lockKey);
    try {
      let record = await prisma.attendanceRecord.findUnique({
        where: {
          employeeId_date: {
            employeeId: employee.id,
            date: today,
          }
        }
      });

      let orphanYesterdayCloseShift: Awaited<ReturnType<typeof ensureAndGetShifts>>[number] | null = null;

      // Soporte para turnos que cruzan medianoche (ej. 16:00 -> 01:00 AM):
      // Ventana de cierre de madrugada (00:00 a 04:59 AM) para no interferir con ingresos tempranos (05:00 AM+) del turno diurno siguiente
      if ((!record || !record.checkIn) && limaNow.hour < 5) {
        const yesterdayRecord = await prisma.attendanceRecord.findUnique({
          where: {
            employeeId_date: {
              employeeId: employee.id,
              date: yesterday,
            }
          }
        });
        const allShifts = await ensureAndGetShifts(tenantId);
        if (yesterdayRecord && yesterdayRecord.checkIn && !yesterdayRecord.checkOut) {
          const yShift =
            allShifts.find((s) => s.id === yesterdayRecord.shiftId) ||
            (await getEmployeeScheduleForDate(tenantId, employee.id, yesterday, allShifts, { isCalendarUtcDate: true })).shift;
          const yCheckInLima = getLimaDateInfo(yesterdayRecord.checkIn);
          if (yShift?.crossesMidnight || yCheckInLima.hour >= 13) {
            record = yesterdayRecord;
          }
        } else if (!record && (!yesterdayRecord || (!yesterdayRecord.checkIn && !yesterdayRecord.checkOut && yesterdayRecord.status !== 'ABSENT'))) {
          const [ySchedule, todaySchedule] = await Promise.all([
            getEmployeeScheduleForDate(tenantId, employee.id, yesterday, allShifts, { isCalendarUtcDate: true }),
            getEmployeeScheduleForDate(tenantId, employee.id, now, allShifts),
          ]);
          const todayStartHour = parseInt((todaySchedule.shift?.startTime || '08:00').split(':')[0], 10);
          const safeTodayStartHour = Number.isFinite(todayStartHour) ? todayStartHour : 8;
          if (!ySchedule.isRestDay && ySchedule.shift?.crossesMidnight && safeTodayStartHour >= 7) {
            orphanYesterdayCloseShift = ySchedule.shift;
          }
        }
      }

      // Protección Anti-Doble Marcación (5 minutos entre marcaciones en Kiosko/Portal)
      // Evita que un colaborador agote sus 4 marcaciones por tocar dos veces o no ver la confirmación
      if (device !== 'MANUAL_RRHH' && record && record.checkIn && !record.checkOut) {
        const lastPunchAt = record.lunchReturn || record.lunchOut || record.checkIn;
        const elapsedMs = now.getTime() - lastPunchAt.getTime();
        if (elapsedMs >= 0 && elapsedMs < KIOSK_PUNCH_COOLDOWN_MS) {
          const remainingSec = Math.ceil((KIOSK_PUNCH_COOLDOWN_MS - elapsedMs) / 1000);
          const remMin = Math.floor(remainingSec / 60);
          const remSec = remainingSec % 60;
          const lastTimeLima = lastPunchAt.toLocaleTimeString('es-PE', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
            timeZone: 'America/Lima',
          });
          const lastStepName = record.lunchReturn
            ? '3ra Marcación (Retorno de Refrigerio)'
            : record.lunchOut
              ? '2da Marcación (Salida a Refrigerio)'
              : '1ra Marcación (Ingreso)';

          res.status(400).json({
            success: false,
            code: 'ATTENDANCE_DUPLICATE_COOLDOWN',
            message: `${employee.fullName} ya registró su ${lastStepName} a las ${lastTimeLima}. Para evitar doble marcación, espera ${remMin}m ${remSec}s antes de registrar el siguiente paso.`,
            data: {
              cooldownRemainingSeconds: remainingSec,
              lastPunchAt: lastPunchAt.toISOString(),
              lastStepName,
              record,
              employee: {
                id: employee.id,
                fullName: employee.fullName,
                documentNumber: employee.documentNumber,
                position: employee.position,
                department: employee.department,
              },
            },
          });
          return;
        }
      }

    const beforePunchSnapshot = record
      ? {
          checkIn: record.checkIn,
          lunchOut: record.lunchOut,
          lunchReturn: record.lunchReturn,
          checkOut: record.checkOut,
          status: record.status,
          lateMinutes: record.lateMinutes,
        }
      : null;

    let punchStep = 1;
    let punchLabel = '1ra Marcación: Ingreso';
    let detailMessage = '';

    if (!record || !record.checkIn) {
      if (orphanYesterdayCloseShift && !record) {
        // Cierre en madrugada (00:00-06:59) correspondiente al turno nocturno del día anterior sin 1° ingreso previo
        punchStep = 4;
        punchLabel = '4ta Marcación: Salida (Cierre día anterior)';
        const prevYmd = yesterday.toISOString().slice(0, 10);
        const closeTag = `[Cierre nocturno (${prevYmd}) sin 1° ingreso previo — Regularizar en RRHH]`;
        const combinedCloseNote = [closeTag, auditNote].filter(Boolean).join(' | ');

        record = await prisma.attendanceRecord.upsert({
          where: { employeeId_date: { employeeId: employee.id, date: yesterday } },
          update: {
            shiftId: orphanYesterdayCloseShift.id,
            checkOut: now,
            status: 'PRESENT',
            lateMinutes: 0,
            deviceSource: device,
            notes: combinedCloseNote,
          },
          create: {
            tenantId,
            employeeId: employee.id,
            shiftId: orphanYesterdayCloseShift.id,
            date: yesterday,
            checkOut: now,
            status: 'PRESENT',
            lateMinutes: 0,
            deviceSource: device,
            notes: combinedCloseNote,
          },
        });

        const outTimeStr = now.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Lima' });
        detailMessage = `Salida de cierre del día anterior (${prevYmd}) registrada a las ${outTimeStr} [Turno: ${orphanYesterdayCloseShift.name} ${orphanYesterdayCloseShift.hours}]. ⚠️ No se encontró 1° ingreso previo; regularizar en RRHH.`;
      } else {
        // 1ra Marcación: Ingreso
        punchStep = 1;
        punchLabel = '1ra Marcación: Ingreso';

        // Resolver el turno programado para ESTA fecha/día específico (soporta rol semanal L-D)
        const [settings, shifts] = await Promise.all([
          getEffectiveTenantSettings(tenantId),
          ensureAndGetShifts(tenantId),
        ]);
        const schedule = await getEmployeeScheduleForDate(tenantId, employee.id, now, shifts);
        const shift = schedule.shift || shifts[0];

        const totalMin = limaNow.totalMinutes;

        // Horario programado de inicio y tolerancia desde Configuración/Turno
        const scheduledStartMinutes = parseHHMMToMinutes(shift.startTime, 7 * 60);

        // Evita marcar como "Ingreso Puntual" un toque de madrugada (00:00–04:59) cuando el turno de hoy inicia > 4h después
        if (device !== 'MANUAL_RRHH' && limaNow.hour < 5 && (scheduledStartMinutes - totalMin) > 240) {
          const nowStr = now.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Lima' });
          res.status(400).json({
            success: false,
            code: 'ATTENDANCE_OUT_OF_WINDOW',
            message: `Tu turno de hoy (${shift.name} ${shift.hours}) inicia a las ${shift.startTime}. No corresponde registrar 1° Ingreso a las ${nowStr}; si es cierre de una jornada previa, regulariza en RRHH.`,
          });
          return;
        }

        const rawGrace = Number(settings.graceMinutes);
        const toleranceMinutes = Number.isFinite(rawGrace) && rawGrace >= 0
          ? rawGrace
          : Math.max(0, Number(shift.toleranceMinutes ?? 15));
        const limitMin = scheduledStartMinutes + toleranceMinutes;

        // Si excede la tolerancia, la tardanza se computa desde la hora de inicio programada
        const lateMinutes = totalMin > limitMin ? (totalMin - scheduledStartMinutes) : 0;
        const status = lateMinutes > 0 ? 'LATE' : 'PRESENT';
        const dsoNote = schedule.isRestDay ? '[TRABAJO EN DSO]' : '';
        const combinedNote = [dsoNote, auditNote].filter(Boolean).join(' | ');

        record = await prisma.attendanceRecord.upsert({
          where: { employeeId_date: { employeeId: employee.id, date: today } },
          update: {
            shiftId: shift.id,
            checkIn: now,
            status,
            lateMinutes,
            deviceSource: device,
            ...(combinedNote ? { notes: record?.notes ? `${record.notes} | ${combinedNote}` : combinedNote } : {})
          },
          create: {
            tenantId,
            employeeId: employee.id,
            shiftId: shift.id,
            date: today,
            checkIn: now,
            status,
            lateMinutes,
            deviceSource: device,
            notes: combinedNote || null,
          }
        });

        detailMessage = `Ingreso laboral registrado a las ${now.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Lima' })} [Turno: ${shift.name} ${shift.hours}${schedule.isRestDay ? ' - DSO' : ''}]. ${lateMinutes > 0 ? `(Tardanza detectada: +${lateMinutes} min sobre tolerancia)` : '(✓ Marcación puntual)'}`;
      }
    } else if (!record.lunchOut) {
      // 2da Marcación: Salida a Refrigerio o Fin de Bloque 1 (si es Turno Partido)
      const activeRecord = record!;
      const [settings, shifts] = await Promise.all([
        getEffectiveTenantSettings(tenantId),
        ensureAndGetShifts(tenantId),
      ]);
      const shift =
        shifts.find((s) => s.id === activeRecord.shiftId) ||
        (await getEmployeeScheduleForDate(tenantId, employee.id, activeRecord.date, shifts, { isCalendarUtcDate: true })).shift ||
        shifts[0];

      punchStep = 2;
      if (shift?.isSplitShift && shift.startTime2) {
        punchLabel = '2da Marcación: Salida Bloque 1';
        const ymd = activeRecord.date.toISOString().slice(0, 10);
        const expectedReturn = new Date(`${ymd}T${shift.startTime2}:00-05:00`);
        const block1EndMin = parseHHMMToMinutes(shift.endTime, 17 * 60);
        const earlyBlock1 = limaNow.totalMinutes < block1EndMin ? (block1EndMin - limaNow.totalMinutes) : 0;

        record = await prisma.attendanceRecord.update({
          where: { id: activeRecord.id },
          data: {
            lunchOut: now,
            expectedLunchReturn: expectedReturn,
            earlyLeaveMinutes: (activeRecord.earlyLeaveMinutes || 0) + earlyBlock1,
            deviceSource: device,
            ...(auditNote ? { notes: activeRecord.notes ? `${activeRecord.notes} | ${auditNote}` : auditNote } : {})
          }
        });

        detailMessage = `Salida de Bloque 1 registrada a las ${now.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Lima' })}. Reingreso de Bloque 2 programado a las ${shift.startTime2}.${earlyBlock1 > 0 ? ` (Salida anticipada Bloque 1: -${earlyBlock1} min)` : ''}`;
      } else {
        punchLabel = '2da Marcación: Salida a Refrigerio';
        const { lunchAllowedMin } = resolveLunchRules(settings);
        const expectedReturn = new Date(now.getTime() + lunchAllowedMin * 60 * 1000);

        record = await prisma.attendanceRecord.update({
          where: { id: activeRecord.id },
          data: {
            lunchOut: now,
            expectedLunchReturn: expectedReturn,
            deviceSource: device,
            ...(auditNote ? { notes: activeRecord.notes ? `${activeRecord.notes} | ${auditNote}` : auditNote } : {})
          }
        });

        const expStr = expectedReturn.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Lima' });
        detailMessage = `Salida a refrigerio registrada a las ${now.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Lima' })}. Se computan ${lunchAllowedMin} minutos reglamentarios. Hora límite de retorno: ${expStr}.`;
      }
    } else if (!record.lunchReturn) {
      // 3ra Marcación: Vuelta de Refrigerio o Reingreso Bloque 2 (Turno Partido)
      const activeRecord = record!;
      const [settings, shifts] = await Promise.all([
        getEffectiveTenantSettings(tenantId),
        ensureAndGetShifts(tenantId),
      ]);
      const shift =
        shifts.find((s) => s.id === activeRecord.shiftId) ||
        (await getEmployeeScheduleForDate(tenantId, employee.id, activeRecord.date, shifts, { isCalendarUtcDate: true })).shift ||
        shifts[0];

      punchStep = 3;
      const diffMs = now.getTime() - activeRecord.lunchOut!.getTime();
      const lunchDurationMinutes = Math.max(0, Math.round(diffMs / (60 * 1000)));

      if (shift?.isSplitShift && shift.startTime2) {
        punchLabel = '3ra Marcación: Ingreso Bloque 2';
        const start2Min = parseHHMMToMinutes(shift.startTime2, 20 * 60);
        const rawGrace = Number(settings.graceMinutes);
        const toleranceMin = Number.isFinite(rawGrace) && rawGrace >= 0
          ? rawGrace
          : Math.max(0, Number(shift.toleranceMinutes ?? 15));
        const limit2Min = start2Min + toleranceMin;
        let effectiveNowMin = limaNow.totalMinutes;
        if (effectiveNowMin < start2Min - 360) effectiveNowMin += 24 * 60;
        const block2Late = effectiveNowMin > limit2Min ? (effectiveNowMin - start2Min) : 0;

        const newLate = (activeRecord.lateMinutes || 0) + block2Late;
        const status = newLate > 0 ? 'LATE' : activeRecord.status;

        record = await prisma.attendanceRecord.update({
          where: { id: activeRecord.id },
          data: {
            lunchReturn: now,
            lunchDurationMinutes,
            lunchExcessMinutes: 0,
            lateMinutes: newLate,
            status,
            deviceSource: device,
            ...(auditNote ? { notes: activeRecord.notes ? `${activeRecord.notes} | ${auditNote}` : auditNote } : {})
          }
        });

        detailMessage = `Reingreso de Bloque 2 registrado a las ${now.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Lima' })} [Inicio programado: ${shift.startTime2}]. ${block2Late > 0 ? `(Tardanza Bloque 2: +${block2Late} min)` : '(✓ Puntual)'}`;
      } else {
        punchLabel = '3ra Marcación: Vuelta de Refrigerio';
        const { lunchAllowedMin, lunchGraceMin, lunchExcessAsLate } = resolveLunchRules(settings);
        const lunchExcessMinutes = lunchDurationMinutes > (lunchAllowedMin + lunchGraceMin)
          ? Math.max(0, lunchDurationMinutes - lunchAllowedMin)
          : 0;

        const currentLate = activeRecord.lateMinutes || 0;
        const newLate = lunchExcessAsLate ? (currentLate + lunchExcessMinutes) : currentLate;
        const status = newLate > 0 ? 'LATE' : activeRecord.status;

        record = await prisma.attendanceRecord.update({
          where: { id: activeRecord.id },
          data: {
            lunchReturn: now,
            lunchDurationMinutes,
            lunchExcessMinutes,
            lateMinutes: newLate,
            status,
            deviceSource: device,
            ...(auditNote ? { notes: activeRecord.notes ? `${activeRecord.notes} | ${auditNote}` : auditNote } : {})
          }
        });

        detailMessage = `Vuelta de refrigerio registrada a las ${now.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Lima' })}. Duración: ${lunchDurationMinutes} min ${lunchExcessMinutes > 0 ? `(⚠️ Exceso de refrigerio: +${lunchExcessMinutes} min)` : `(✓ Cumplió los ${lunchAllowedMin} min reglamentarios)`}.`;
      }
    } else if (!record.checkOut) {
      // 4ta Marcación: Salida de la Jornada (o Salida Final Bloque 2)
      punchStep = 4;
      punchLabel = '4ta Marcación: Salida de la Jornada';

      // Usar el turno exacto asignado al iniciar la jornada (soporta cruce de medianoche y turno partido)
      const activeRecord = record!;
      const [settings, shifts] = await Promise.all([
        getEffectiveTenantSettings(tenantId),
        ensureAndGetShifts(tenantId),
      ]);
      const { lunchAllowedMin } = resolveLunchRules(settings);
      const shift =
        shifts.find((s) => s.id === activeRecord.shiftId) ||
        (await getEmployeeScheduleForDate(tenantId, employee.id, activeRecord.date, shifts, { isCalendarUtcDate: true })).shift ||
        shifts[0];

      const effectiveEndTime = shift.isSplitShift && shift.endTime2 ? shift.endTime2 : (shift.endTime || '15:00');
      const scheduledStartMin = parseHHMMToMinutes(shift.startTime, 7 * 60);
      let scheduledEndMin = parseHHMMToMinutes(effectiveEndTime, 15 * 60);
      let effectiveCurrentMin = limaNow.totalMinutes;

      if (scheduledEndMin <= scheduledStartMin) {
        scheduledEndMin += 24 * 60;
        if (effectiveCurrentMin < scheduledStartMin - 120) {
          effectiveCurrentMin += 24 * 60;
        }
      }

      // Salida antes de hora (earlyLeaveMinutes)
      const earlyBlockFinal = effectiveCurrentMin < scheduledEndMin ? (scheduledEndMin - effectiveCurrentMin) : 0;
      const earlyLeaveMinutes = (activeRecord.earlyLeaveMinutes || 0) + earlyBlockFinal;

      const totalMinutes = Math.round((now.getTime() - activeRecord.checkIn!.getTime()) / (60 * 1000));
      let effectiveWorkMinutes = 0;
      let normalDurationMinutes = 480;

      if (shift.isSplitShift) {
        const unpaidGapMinutes = activeRecord.lunchOut && activeRecord.lunchReturn
          ? Math.max(0, Math.round((activeRecord.lunchReturn.getTime() - activeRecord.lunchOut.getTime()) / (60 * 1000)))
          : 0;
        effectiveWorkMinutes = Math.max(0, totalMinutes - unpaidGapMinutes - (shift.breakMinutes || 0));
        normalDurationMinutes = Math.max(60, Math.round(((shift.durationHours || 8) * 60) - (shift.breakMinutes || 0)));
      } else {
        const defaultBreak = (shift.durationHours || 8) >= 6 ? (activeRecord.lunchDurationMinutes || shift.breakMinutes || lunchAllowedMin) : (activeRecord.lunchDurationMinutes || 0);
        effectiveWorkMinutes = Math.max(0, totalMinutes - defaultBreak);
        normalDurationMinutes = Math.max(60, ((shift.durationHours || 8) * 60) - ((shift.durationHours || 8) >= 6 ? (shift.breakMinutes || 0) : 0));
      }

      const overtimeMinutes = Math.max(0, effectiveWorkMinutes - normalDurationMinutes);
      const overtimeHours = parseFloat((overtimeMinutes / 60).toFixed(2));
      const isDsoWork = Boolean(activeRecord.notes?.includes('[TRABAJO EN DSO]'));
      const holidayOvertimeHours = isDsoWork ? parseFloat((effectiveWorkMinutes / 60).toFixed(2)) : (activeRecord.holidayOvertimeHours || 0);

      record = await prisma.attendanceRecord.update({
        where: { id: activeRecord.id },
        data: {
          checkOut: now,
          effectiveHours: parseFloat((effectiveWorkMinutes / 60).toFixed(2)),
          overtimeHours,
          holidayOvertimeHours,
          earlyLeaveMinutes,
          deviceSource: device,
          ...(auditNote ? { notes: activeRecord.notes ? `${activeRecord.notes} | ${auditNote}` : auditNote } : {})
        }
      });

      detailMessage = `Salida definitiva de la jornada registrada a las ${now.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Lima' })} [Turno: ${shift.name}]. ${overtimeHours > 0 ? `(+${overtimeHours} hrs extras computables)` : earlyLeaveMinutes > 0 ? `(⚠️ Salida anticipada: -${earlyLeaveMinutes} min)` : '(Jornada completada puntual)'}.`;
    } else {
      // 5ta Marcación: BLOQUEO POR LÍMITE DE 4 MARCACIONES
      res.status(400).json({
        success: false,
        code: 'ATTENDANCE_LIMIT_REACHED',
        message: `El colaborador ${employee.fullName} ya completó sus 4 marcaciones reglamentarias de hoy (1° Ingreso, 2° Salida Refrigerio, 3° Retorno Refrigerio y 4° Salida de Jornada). Jornada completada.`,
        data: {
          punchStep: 4,
          punchLabel: 'Jornada Completa (4/4)',
          isCompleted: true,
          record,
          employee: {
            id: employee.id,
            fullName: employee.fullName,
            documentNumber: employee.documentNumber,
            position: employee.position,
            department: employee.department
          }
        }
      });
      return;
    }

    // Log de auditoría inalterable en PostgreSQL para toda marcación real (Kiosko, Portal o Manual RRHH - D.S. N° 004-2006-TR)
    if (record) {
      await prisma.auditLog.create({
        data: {
          tenantId,
          userId: req.user?.id,
          userEmail: req.user?.email || manualAuthorizerName || req.user?.kioskDeviceName || 'kiosk-terminal',
          userRole: req.user?.role || 'HR_MANAGER',
          action: device === 'MANUAL_RRHH' ? 'ATTENDANCE_MANUAL_PUNCH' : 'ATTENDANCE_KIOSK_PUNCH',
          resource: 'ATTENDANCE',
          details: JSON.stringify({
            recordId: record.id,
            employeeId: employee.id,
            fullName: employee.fullName,
            documentNumber: employee.documentNumber,
            date: record.date.toISOString().slice(0, 10),
            punchStep,
            punchLabel,
            device,
            authorizerName: manualAuthorizerName || req.user?.kioskDeviceName || null,
            reason: device === 'MANUAL_RRHH' ? String(justification || '').trim() : `Marcación biométrica/kiosko (${device})`,
            before: beforePunchSnapshot,
            after: {
              checkIn: record.checkIn,
              lunchOut: record.lunchOut,
              lunchReturn: record.lunchReturn,
              checkOut: record.checkOut,
              status: record.status,
              lateMinutes: record.lateMinutes,
            },
          }),
        },
      }).catch(() => {});
    }

    res.json({
      success: true,
      message: `${punchLabel} para ${employee.fullName}: ${detailMessage}`,
      data: {
        punchStep,
        punchLabel,
        serverTime: now.toISOString(),
        record,
        employee: {
          id: employee.id,
          fullName: employee.fullName,
          documentNumber: employee.documentNumber,
          position: employee.position,
          department: employee.department,
        }
      }
    });
    } finally {
      inFlightAttendancePunches.delete(lockKey);
    }
  } catch (error: any) {
    console.error('Error al registrar marcación:', error);
    res.status(500).json({ success: false, message: 'Error interno al registrar marcación.' });
  }
});

// PATCH /api/v1/tenant/attendance/:recordId/correct - Corrección controlada con contraseña + Log de Auditoría SUNAFIL (D.S. 004-2006-TR)
attendanceRouter.patch('/attendance/:recordId/correct', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { recordId } = req.params;
    const { checkInTime, lunchOutTime, lunchReturnTime, checkOutTime, status, reason, managerPassword } = req.body || {};

    if (!reason || String(reason).trim().length < 5) {
      res.status(400).json({ success: false, message: 'Ingrese el motivo de la corrección (mínimo 5 caracteres).' });
      return;
    }
    if (!managerPassword || !String(managerPassword).trim()) {
      res.status(400).json({ success: false, message: 'Ingrese contraseña de supervisor para autorizar la corrección.' });
      return;
    }

    const authCheck = await verifySupervisorPassword(tenantId, req.user, String(managerPassword));
    if (!authCheck.ok) {
      res.status(403).json({ success: false, message: 'Contraseña de supervisor incorrecta.' });
      return;
    }

    const existing = await prisma.attendanceRecord.findFirst({
      where: { id: recordId, tenantId },
      include: { employee: { select: { id: true, fullName: true, documentNumber: true } } },
    });
    if (!existing) {
      res.status(404).json({ success: false, message: 'Registro de asistencia no encontrado.' });
      return;
    }

    const beforeSnapshot = {
      checkIn: existing.checkIn,
      lunchOut: existing.lunchOut,
      lunchReturn: existing.lunchReturn,
      checkOut: existing.checkOut,
      status: existing.status,
      lateMinutes: existing.lateMinutes,
      earlyLeaveMinutes: existing.earlyLeaveMinutes,
      effectiveHours: existing.effectiveHours,
      overtimeHours: existing.overtimeHours,
    };

    const baseUtc = new Date(existing.date);
    const y = baseUtc.getUTCFullYear();
    const m = baseUtc.getUTCMonth();
    const d = baseUtc.getUTCDate();

    const parseLimaTimeOnRecordDate = (hhmm: unknown, refStart?: Date | null): Date | null => {
      if (hhmm === null || hhmm === '') return null;
      if (typeof hhmm !== 'string') return undefined as any;
      const match = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
      if (!match) return undefined as any;
      const hh = Math.min(23, Math.max(0, parseInt(match[1], 10)));
      const mm = Math.min(59, Math.max(0, parseInt(match[2], 10)));
      let dt = new Date(Date.UTC(y, m, d, hh + 5, mm, 0, 0));
      if (refStart && dt.getTime() < refStart.getTime()) {
        dt = new Date(dt.getTime() + 24 * 60 * 60 * 1000);
      }
      return dt;
    };

    const nextCheckIn = checkInTime !== undefined ? parseLimaTimeOnRecordDate(checkInTime) : existing.checkIn;
    const nextLunchOut = lunchOutTime !== undefined ? parseLimaTimeOnRecordDate(lunchOutTime, nextCheckIn) : existing.lunchOut;
    const nextLunchReturn = lunchReturnTime !== undefined ? parseLimaTimeOnRecordDate(lunchReturnTime, nextLunchOut || nextCheckIn) : existing.lunchReturn;
    const nextCheckOut = checkOutTime !== undefined ? parseLimaTimeOnRecordDate(checkOutTime, nextCheckIn) : existing.checkOut;

    if ([nextCheckIn, nextLunchOut, nextLunchReturn, nextCheckOut].some((v) => v === undefined)) {
      res.status(400).json({ success: false, message: 'Formato de hora inválido. Use HH:MM (24 horas).' });
      return;
    }

    const [settings, shifts, scheduledForDay] = await Promise.all([
      getEffectiveTenantSettings(tenantId),
      ensureAndGetShifts(tenantId),
      getEmployeeScheduleForDate(tenantId, existing.employeeId, existing.date, undefined, { isCalendarUtcDate: true }),
    ]);
    const shift =
      (scheduledForDay.source === 'SPECIFIC_DATE' && !scheduledForDay.isRestDay && scheduledForDay.shift)
        ? scheduledForDay.shift
        : (shifts.find((s) => s.id === existing.shiftId) || scheduledForDay.shift || shifts[0]);

    const { lunchAllowedMin, lunchGraceMin, lunchExcessAsLate } = resolveLunchRules(settings);

    let lunchDurationMinutes = 0;
    let lunchExcessMinutes = 0;
    if (nextLunchOut && nextLunchReturn) {
      lunchDurationMinutes = Math.max(0, Math.round((nextLunchReturn.getTime() - nextLunchOut.getTime()) / (60 * 1000)));
      lunchExcessMinutes = !shift?.isSplitShift && lunchDurationMinutes > (lunchAllowedMin + lunchGraceMin)
        ? Math.max(0, lunchDurationMinutes - lunchAllowedMin)
        : 0;
    }

    let lateMinutes = 0;
    let earlyLeaveMinutes = 0;
    let effectiveHours = 0;
    let overtimeHours = 0;
    let holidayOvertimeHours = 0;

    const rawGrace = Number(settings.graceMinutes);
    const tolMin = Number.isFinite(rawGrace) && rawGrace >= 0
      ? rawGrace
      : Math.max(0, Number(shift?.toleranceMinutes ?? 15));

    if (nextCheckIn && shift) {
      const ciLima = getLimaDateInfo(nextCheckIn);
      const schedStartMin = parseHHMMToMinutes(shift.startTime, 8 * 60);
      const entryLate = ciLima.totalMinutes > (schedStartMin + tolMin) ? (ciLima.totalMinutes - schedStartMin) : 0;
      let block2Late = 0;
      if (shift.isSplitShift && shift.startTime2 && nextLunchReturn) {
        const lrLima = getLimaDateInfo(nextLunchReturn);
        const start2Min = parseHHMMToMinutes(shift.startTime2, 20 * 60);
        let effLrMin = lrLima.totalMinutes;
        if (effLrMin < start2Min - 360) effLrMin += 24 * 60;
        block2Late = effLrMin > (start2Min + tolMin) ? (effLrMin - start2Min) : 0;
      }
      lateMinutes = entryLate + block2Late + (lunchExcessAsLate ? lunchExcessMinutes : 0);
    }

    if (nextCheckIn && nextCheckOut && shift) {
      const totalMin = Math.max(0, Math.round((nextCheckOut.getTime() - nextCheckIn.getTime()) / (60 * 1000)));
      let effMin = 0;
      let normalMin = 480;
      let earlyBlock1 = 0;

      if (shift.isSplitShift) {
        const unpaidGapMinutes = nextLunchOut && nextLunchReturn
          ? Math.max(0, Math.round((nextLunchReturn.getTime() - nextLunchOut.getTime()) / (60 * 1000)))
          : 0;
        effMin = Math.max(0, totalMin - unpaidGapMinutes - (shift.breakMinutes || 0));
        normalMin = Math.max(60, Math.round(((shift.durationHours || 8) * 60) - (shift.breakMinutes || 0)));
        if (nextLunchOut) {
          const loLima = getLimaDateInfo(nextLunchOut);
          const b1EndMin = parseHHMMToMinutes(shift.endTime, 17 * 60);
          earlyBlock1 = loLima.totalMinutes < b1EndMin ? (b1EndMin - loLima.totalMinutes) : 0;
        }
      } else {
        const breakDeduction = (shift.durationHours || 8) >= 6 ? (lunchDurationMinutes || shift.breakMinutes || lunchAllowedMin) : 0;
        effMin = Math.max(0, totalMin - breakDeduction);
        normalMin = Math.max(60, ((shift.durationHours || 8) * 60) - ((shift.durationHours || 8) >= 6 ? (shift.breakMinutes || 0) : 0));
      }
      effectiveHours = parseFloat((effMin / 60).toFixed(2));
      overtimeHours = parseFloat((Math.max(0, effMin - normalMin) / 60).toFixed(2));
      if (existing.notes?.includes('[TRABAJO EN DSO]')) {
        holidayOvertimeHours = effectiveHours;
      }

      const coLima = getLimaDateInfo(nextCheckOut);
      const effEndStr = shift.isSplitShift && shift.endTime2 ? shift.endTime2 : (shift.endTime || '17:00');
      let schedEnd = parseHHMMToMinutes(effEndStr, 17 * 60);
      const schedStart = parseHHMMToMinutes(shift.startTime, 8 * 60);
      let actualEnd = coLima.totalMinutes;
      if (schedEnd <= schedStart) {
        schedEnd += 24 * 60;
        if (actualEnd < schedStart - 120) actualEnd += 24 * 60;
      }
      const earlyBlockFinal = actualEnd < schedEnd ? (schedEnd - actualEnd) : 0;
      earlyLeaveMinutes = earlyBlock1 + earlyBlockFinal;
    }

    const allowedStatuses = ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED', 'HOLIDAY', 'VACATION'];
    const nextStatus = typeof status === 'string' && allowedStatuses.includes(status)
      ? status
      : (lateMinutes > 0 ? 'LATE' : (nextCheckIn ? 'PRESENT' : existing.status));

    const cleanReason = String(reason).trim();
    const auditTag = `[CORRECCIÓN SUNAFIL] Por: ${authCheck.authorizerName} • Motivo: ${cleanReason}`;
    const updated = await prisma.attendanceRecord.update({
      where: { id: existing.id },
      data: {
        shiftId: shift?.id || existing.shiftId,
        checkIn: nextCheckIn,
        lunchOut: nextLunchOut,
        lunchReturn: nextLunchReturn,
        checkOut: nextCheckOut,
        lunchDurationMinutes,
        lunchExcessMinutes,
        lateMinutes,
        earlyLeaveMinutes,
        effectiveHours,
        overtimeHours,
        holidayOvertimeHours,
        status: nextStatus,
        deviceSource: 'MANUAL_RRHH',
        notes: existing.notes ? `${existing.notes} | ${auditTag}` : auditTag,
      },
      include: {
        employee: {
          select: { id: true, fullName: true, documentType: true, documentNumber: true, position: true, department: true, status: true },
        },
      },
    });

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || authCheck.authorizerName,
        userRole: req.user?.role || 'HR_MANAGER',
        action: 'ATTENDANCE_CORRECTED',
        resource: 'ATTENDANCE',
        details: JSON.stringify({
          recordId: existing.id,
          employeeId: existing.employeeId,
          fullName: existing.employee?.fullName,
          documentNumber: existing.employee?.documentNumber,
          date: existing.date.toISOString().slice(0, 10),
          authorizerName: authCheck.authorizerName,
          reason: cleanReason,
          before: beforeSnapshot,
          after: {
            checkIn: updated.checkIn,
            lunchOut: updated.lunchOut,
            lunchReturn: updated.lunchReturn,
            checkOut: updated.checkOut,
            status: updated.status,
            lateMinutes: updated.lateMinutes,
            earlyLeaveMinutes: updated.earlyLeaveMinutes,
            effectiveHours: updated.effectiveHours,
            overtimeHours: updated.overtimeHours,
          },
        }),
      },
    }).catch(() => {});

    res.json({
      success: true,
      message: `Corrección registrada con traza de auditoría SUNAFIL para ${existing.employee?.fullName}.`,
      data: updated,
    });
  } catch (error: any) {
    console.error('Error al corregir marcación:', error);
    res.status(500).json({ success: false, message: 'Error al registrar la corrección de asistencia.' });
  }
});

// GET /api/v1/tenant/attendance/audit-logs - Historial inalterable de cambios en marcaciones (D.S. N° 004-2006-TR)
attendanceRouter.get('/attendance/audit-logs', requireModuleAccess('attendance', 'READ'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const logs = await prisma.auditLog.findMany({
      where: { tenantId, resource: 'ATTENDANCE' },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });

    const formatted = logs.map((l) => {
      let parsed: any = null;
      try { parsed = l.details ? JSON.parse(l.details) : null; } catch {}
      return {
        id: l.id,
        action: l.action,
        userEmail: l.userEmail,
        userRole: l.userRole,
        createdAt: l.createdAt,
        details: parsed || l.details,
      };
    });

    res.json({ success: true, data: formatted });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al consultar historial de auditoría.' });
  }
});

// POST /api/v1/tenant/attendance/auto-detect-absences - Detectar faltas injustificadas de una fecha según programación semanal
attendanceRouter.post('/attendance/auto-detect-absences', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const limaNow = getLimaDateInfo(new Date());
    const dateIso = typeof req.body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date.trim())
      ? req.body.date.trim()
      : limaNow.dateStr;
    const targetUtc = new Date(`${dateIso}T00:00:00.000Z`);

    const [employees, shifts, existingRecords, vacRecords] = await Promise.all([
      prisma.employee.findMany({ where: { tenantId, status: 'ACTIVE' } }),
      ensureAndGetShifts(tenantId),
      prisma.attendanceRecord.findMany({ where: { tenantId, date: targetUtc } }),
      BenefitsService.getVacationRecords(tenantId).catch(() => []),
    ]);

    const existingEmpIds = new Set(existingRecords.map((r) => r.employeeId));
    let createdCount = 0;

    for (const emp of employees) {
      if (existingEmpIds.has(emp.id)) continue;
      const hireIso = new Date(emp.hireDate).toISOString().slice(0, 10);
      if (hireIso > dateIso) continue;

      const onVac = vacRecords.some((v) => v.employeeId === emp.id && v.grantType === 'GOCE_FISICO' && dateIso >= v.startDate && dateIso <= v.endDate);
      if (onVac) continue;

      const sched = await getEmployeeScheduleForDate(tenantId, emp.id, targetUtc, shifts, { isCalendarUtcDate: true });
      if (sched.isRestDay || !sched.shift) continue;

      await prisma.attendanceRecord.create({
        data: {
          tenantId,
          employeeId: emp.id,
          shiftId: sched.shift.id,
          date: targetUtc,
          status: 'ABSENT',
          deviceSource: 'MANUAL',
          notes: `Falta detectada automáticamente (${dateIso} - Sin marcación en turno ${sched.shift.name})`,
        },
      }).catch(() => {});
      createdCount++;
    }

    if (createdCount > 0) {
      await prisma.auditLog.create({
        data: {
          tenantId,
          userId: req.user?.id,
          userEmail: req.user?.email || 'system',
          userRole: req.user?.role || 'HR_MANAGER',
          action: 'ATTENDANCE_AUTO_ABSENCE_DETECTED',
          resource: 'ATTENDANCE',
          details: JSON.stringify({ date: dateIso, createdCount }),
        },
      }).catch(() => {});
    }

    res.json({
      success: true,
      message: createdCount > 0
        ? `Se detectaron ${createdCount} falta(s) injustificada(s) para el ${dateIso}.`
        : `No hay faltas pendientes por detectar para el ${dateIso}.`,
      data: { date: dateIso, createdCount },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al detectar faltas injustificadas.' });
  }
});
