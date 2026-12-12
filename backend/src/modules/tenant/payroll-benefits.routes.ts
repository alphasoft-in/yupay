import { Router, Response } from 'express';
import crypto from 'crypto';
import { prisma } from '../../lib/prisma.js';
import { AuthRequest } from '../../middleware/auth.js';
import { BenefitsService } from './benefits.service.js';
import { notificationService } from './notification.service.js';
import {
  getUserModulePermission,
  requireModuleAccess,
  getEffectiveTenantSettings,
  getPensionRatesDecimalMap,
  getEmployeesPrior5thMap,
  TenantOperationalSettings,
} from '../../lib/system-config.js';
import { getTenantId } from './tenant-context.js';

export const payrollBenefitsRouter = Router();

// ==========================================
// 3. MOTOR DE PLANILLAS & LIQUIDACIÓN MENSUAL
// ==========================================
payrollBenefitsRouter.get('/payroll/periods', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const [payrollLvl, payslipsLvl] = await Promise.all([
      getUserModulePermission(req.user!.role, 'payroll', tenantId),
      getUserModulePermission(req.user!.role, 'payslips', tenantId),
    ]);
    if (payrollLvl === 'NONE' && payslipsLvl === 'NONE') {
      res.status(403).json({ success: false, message: 'Sin permisos para consultar periodos de planilla.' });
      return;
    }

    const periods = await prisma.payrollPeriod.findMany({
      where: { tenantId },
      include: {
        _count: { select: { details: true } },
      },
      orderBy: { periodCode: 'desc' },
    });

    const isOwnPayslipOnly = payrollLvl === 'NONE' && payslipsLvl === 'OWN';
    const responsePeriods = isOwnPayslipOnly
      ? periods.map((p) => ({
          ...p,
          totalGrossSalary: 0,
          totalDeductions: 0,
          totalNetSalary: 0,
          totalEssaludEmployer: 0,
        }))
      : periods;

    res.json({ success: true, data: responsePeriods });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al listar periodos de planilla.' });
  }
});

// Helpers compartidos para aportes del empleador (EsSalud / EPS / Agrario / SCTR / Vida Ley) y Renta 5ta Art. 40 LIR
export function computeEmployerContributions(params: {
  emp: any;
  settings: TenantOperationalSettings;
  computableBase: number;
  minHealthBase: number;
  isAgrarian: boolean;
}) {
  const { emp, settings, computableBase, minHealthBase, isAgrarian } = params;
  const essaludGeneralRate = (Number(settings.essaludPct) || 9.0) / 100;
  const essaludAgrarioRate = (Number(settings.essaludAgrarioPct) || 6.0) / 100;
  const epsCreditRate = (Number(settings.epsCreditPct) ?? 2.25) / 100;
  const sctrRate = (Number(settings.sctrPct) ?? 1.23) / 100;
  const vidaLeyRate = (Number(settings.vidaLeyPct) ?? 0.7) / 100;

  const healthBase = Math.max(computableBase, minHealthBase);
  const baseHealthRate = isAgrarian ? essaludAgrarioRate : essaludGeneralRate;
  const isEps = String(emp.healthSystem || 'ESSALUD').toUpperCase() === 'EPS';
  const appliedEpsRate = isEps ? Math.min(baseHealthRate, epsCreditRate) : 0;

  const essaludContribution = Math.round(healthBase * Math.max(0, baseHealthRate - appliedEpsRate) * 100) / 100;
  const epsContribution = Math.round(healthBase * appliedEpsRate * 100) / 100;
  const sctrContribution = emp.hasSctr ? Math.round(computableBase * sctrRate * 100) / 100 : 0;
  const vidaLeyContribution = emp.hasLifeInsurance !== false ? Math.round(computableBase * vidaLeyRate * 100) / 100 : 0;

  return { essaludContribution, epsContribution, sctrContribution, vidaLeyContribution };
}

export function computeProgressiveTax5thAnnual(taxableBase: number, uit: number): number {
  if (taxableBase <= 0) return 0;
  const brackets = [
    { limit: 5 * uit, rate: 0.08 },
    { limit: 15 * uit, rate: 0.14 },
    { limit: 15 * uit, rate: 0.17 },
    { limit: 10 * uit, rate: 0.20 },
    { limit: Infinity, rate: 0.30 },
  ];
  let tax = 0;
  let remaining = taxableBase;
  for (const b of brackets) {
    if (remaining <= 0) break;
    const chunk = Math.min(remaining, b.limit);
    tax += chunk * b.rate;
    remaining -= chunk;
  }
  return Math.round(tax * 100) / 100;
}

export function computeTax5thCategoryMonthly(params: {
  emp: any;
  year: number;
  month: number;
  monthlyHabitual: number;
  uit: number;
  isQuincenal: boolean;
  priorMonthsData: Map<number, { computable: number; taxWithheld: number }>;
  priorExternalIncome?: number;
  priorExternalTax?: number;
}): number {
  const { emp, year, month, monthlyHabitual, uit, isQuincenal, priorMonthsData, priorExternalIncome = 0, priorExternalTax = 0 } = params;
  const empRegime = String(emp.regime || 'DL_728').toUpperCase();
  const isMicro = empRegime === 'REMYPE_MICRO';
  const isSmall = empRegime === 'REMYPE_PEQUENA' || empRegime === 'REMYPE';
  const isAgrarian = empRegime === 'AGRARIO_LEY_31110' || empRegime.includes('AGRAR');
  const hire = emp.hireDate ? new Date(emp.hireDate) : new Date(Date.UTC(year, 0, 1));

  let accumulatedIncome = Math.max(0, Number(priorExternalIncome) || 0);
  let accumulatedTax = Math.max(0, Number(priorExternalTax) || 0);
  for (let m = 1; m < month; m++) {
    const rec = priorMonthsData.get(m);
    if (rec) {
      accumulatedIncome += rec.computable;
      accumulatedTax += rec.taxWithheld;
    } else {
      const mEnd = new Date(Date.UTC(year, m, 0, 23, 59, 59));
      if (hire.getTime() <= mEnd.getTime()) {
        accumulatedIncome += monthlyHabitual;
        if (m === 7) {
          accumulatedIncome += isMicro ? 0 : (isSmall ? monthlyHabitual * 0.5 : (isAgrarian && emp.agrarianDailyBenefits !== false ? 0 : monthlyHabitual));
        }
      }
    }
  }

  const remainingMonthsIncludingCurrent = Math.max(1, 12 - month + 1);
  let remainingGratisFactor = 0;
  if (!isMicro) {
    const factorPerGrati = isSmall ? 0.5 : 1.0;
    if (isAgrarian && emp.agrarianDailyBenefits !== false) {
      // Ley 31110: gratificación (16.66%) incluida diariamente afecta a Renta 5ta
      remainingGratisFactor = (remainingMonthsIncludingCurrent / 6) * 1.0;
    } else {
      if (month <= 7) remainingGratisFactor += factorPerGrati;
      if (month <= 12) remainingGratisFactor += factorPerGrati;
    }
  }

  const annualProjected = accumulatedIncome + (monthlyHabitual * remainingMonthsIncludingCurrent) + (monthlyHabitual * remainingGratisFactor);
  const deduction7UIT = 7 * uit;
  if (annualProjected <= deduction7UIT) return 0;

  const annualTax = computeProgressiveTax5thAnnual(annualProjected - deduction7UIT, uit);
  const taxRemaining = Math.max(0, annualTax - accumulatedTax);
  // Art. 40 inc. e) Reglamento LIR: divisor oficial según mes de cálculo
  const divisor = month <= 3 ? 12 : (month === 4 ? 9 : (month <= 7 ? 8 : (month === 8 ? 5 : (month <= 11 ? 4 : 1))));
  const monthlyTax = taxRemaining / divisor;
  return isQuincenal
    ? Math.round((monthlyTax / 2) * 100) / 100
    : Math.round(monthlyTax * 100) / 100;
}

// POST /api/v1/tenant/payroll/calculate (Cálculo Legal de Planilla del Periodo - Cruzado con Configuración, Asistencia, Adelantos y Vales)
payrollBenefitsRouter.post('/payroll/calculate', requireModuleAccess('payroll', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { periodCode = '2026-11' } = req.body;
    const cleanPeriod = String(periodCode).trim();
    const isQ1 = cleanPeriod.endsWith('-Q1');
    const isQ2 = cleanPeriod.endsWith('-Q2');
    const isQuincenal = isQ1 || isQ2;
    const daysWorked = isQuincenal ? 15 : 30;

    // Extraer año y mes base (ej. "2026-11-Q1" -> 2026, 11)
    const basePeriod = cleanPeriod.replace(/-Q[12]$/, '');
    const [yearStr, monthStr] = basePeriod.split('-');
    const year = parseInt(yearStr, 10) || 2026;
    const month = parseInt(monthStr, 10) || 11;

    // Cargar Parámetros Legales y Reglas Operativas desde Configuración + BD LegalParameter
    const settings = await getEffectiveTenantSettings(tenantId);
    const RMV = Number(settings.rmv) || 1230.0;
    const ASIGNACION_FAMILIAR_VALOR = Number(settings.asigFam) || Math.round(RMV * 0.10 * 100) / 100;
    const UIT_2026 = Number(settings.uit) || 5500.0;
    const AGRARIAN_BETA_RATE = (Number(settings.agrarianBetaPct) ?? 30.0) / 100;
    const WORKING_DAYS_MONTH = Number(settings.workingDays) || 30;
    const DAILY_HOURS = Math.max(1, (Number(settings.weeklyHours) || 48) / 6);
    const DEDUCT_LATE = settings.deductLateFromPayroll !== false;
    const AUTO_OVERTIME = settings.autoOvertime !== false;

    // Tasas previsionales parametrizadas desde Configuración (ONP + 4 AFPs)
    const PENSION_RATES = getPensionRatesDecimalMap(settings);

    // Consultar histórico previo del mismo año para cálculo real Art. 40 Regl. LIR (Renta 5ta Categoría)
    const priorYearPeriods = await prisma.payrollPeriod.findMany({
      where: { tenantId, year, month: { lt: month } },
      include: {
        details: {
          select: {
            employeeId: true,
            grossSalary: true,
            nonRemunerativeTotal: true,
            incomeTax5thCategory: true,
          },
        },
      },
    });
    const priorByEmployee = new Map<string, Map<number, { computable: number; taxWithheld: number }>>();
    for (const pp of priorYearPeriods) {
      for (const pd of pp.details) {
        if (!priorByEmployee.has(pd.employeeId)) {
          priorByEmployee.set(pd.employeeId, new Map());
        }
        const mMap = priorByEmployee.get(pd.employeeId)!;
        const prev = mMap.get(pp.month) || { computable: 0, taxWithheld: 0 };
        const computable = Math.max(0, (pd.grossSalary || 0) - ((pd as any).nonRemunerativeTotal || 0));
        mMap.set(pp.month, {
          computable: Math.round((prev.computable + computable) * 100) / 100,
          taxWithheld: Math.round((prev.taxWithheld + (pd.incomeTax5thCategory || 0)) * 100) / 100,
        });
      }
    }

    // Obtener colaboradores activos
    const employees = await prisma.employee.findMany({
      where: { tenantId, status: 'ACTIVE' },
    });

    if (employees.length === 0) {
      res.status(400).json({ success: false, message: 'No hay colaboradores activos para procesar la planilla.' });
      return;
    }

    // Crear o recuperar periodo
    const period = await prisma.payrollPeriod.upsert({
      where: {
        tenantId_periodCode: { tenantId, periodCode: cleanPeriod },
      },
      create: {
        tenantId,
        periodCode: cleanPeriod,
        year,
        month,
        status: 'CALCULATED',
      },
      update: {
        status: 'CALCULATED',
      },
    });

    // Consultar marcaciones diarias del periodo para cálculo legal preciso (Soporte quincenal Q1: 01-15, Q2: 16-fin de mes, o Mes Completo)
    const periodStart = isQ2
      ? new Date(Date.UTC(year, month - 1, 16, 0, 0, 0, 0))
      : new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
    const periodEnd = isQ1
      ? new Date(Date.UTC(year, month - 1, 15, 23, 59, 59, 999))
      : new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
    const periodStartIso = periodStart.toISOString().slice(0, 10);
    const periodEndIso = periodEnd.toISOString().slice(0, 10);

    const [allAttendance, allVacRecords, priorExternal5thMap] = await Promise.all([
      prisma.attendanceRecord.findMany({
        where: {
          tenantId,
          date: { gte: periodStart, lte: periodEnd },
        },
      }),
      BenefitsService.getVacationRecords(tenantId).catch(() => []),
      getEmployeesPrior5thMap(employees.map((e) => e.id)),
    ]);

    // Consultar adelantos pendientes o previamente amortizados en ESTE periodo (sin borrar datos antes de concluir cálculo)
    const pendingAdvances = await prisma.salaryAdvance.findMany({
      where: {
        tenantId,
        date: { lte: periodEnd },
        OR: [
          { status: 'PENDING' },
          { status: 'DEDUCTED', deductedInPeriodId: period.id },
        ],
      },
    });

    // Consultar vales descontables pendientes o previamente amortizados en ESTE periodo
    const pendingVales = await prisma.vale.findMany({
      where: {
        tenantId,
        hasEmployee: true,
        isDeductibleFromLiquidation: true,
        date: { lte: periodEnd },
        OR: [
          { status: 'PENDING' },
          { status: 'DEDUCTED', deductedInPeriodId: period.id },
        ],
      },
    });

    // Helper: Cálculo de Horas Nocturnas efectivas en hora Lima UTC-5 (ventana legal 22:00 a 06:00 - Art. 8 D.L. 728)
    const computeNightHours = (checkIn: Date | null, checkOut: Date | null): number => {
      if (!checkIn || !checkOut) return 0;
      let nightMs = 0;
      let curr = new Date(checkIn.getTime());
      while (curr < checkOut) {
        const limaHour = (curr.getUTCHours() - 5 + 24) % 24;
        if (limaHour >= 22 || limaHour < 6) {
          nightMs += 5 * 60 * 1000;
        }
        curr = new Date(curr.getTime() + 5 * 60 * 1000);
      }
      return parseFloat((nightMs / (3600 * 1000)).toFixed(2));
    };

    let totalGross = 0;
    let totalDeductions = 0;
    let totalNet = 0;
    let totalEssalud = 0;
    const preparedPayrollRows: Array<{
      detailData: any;
      advanceIds: string[];
      valeIds: string[];
    }> = [];

    for (const emp of employees) {
      const empAtt = allAttendance.filter(a => a.employeeId === emp.id);
      const empVacRanges = allVacRecords.filter(
        (v) => v.employeeId === emp.id && v.grantType === 'GOCE_FISICO' && v.endDate >= periodStartIso && v.startDate <= periodEndIso
      );

      // Días de vacaciones en el periodo (cruce Vacaciones -> Planilla sin doble conteo)
      const vacDateSet = new Set<string>();
      for (const a of empAtt) {
        if (a.status === 'VACATION') vacDateSet.add(a.date.toISOString().slice(0, 10));
      }
      for (const vr of empVacRanges) {
        const sIso = vr.startDate > periodStartIso ? vr.startDate : periodStartIso;
        const eIso = vr.endDate < periodEndIso ? vr.endDate : periodEndIso;
        let cur = new Date(`${sIso}T00:00:00.000Z`);
        const end = new Date(`${eIso}T00:00:00.000Z`);
        while (cur.getTime() <= end.getTime()) {
          vacDateSet.add(cur.toISOString().slice(0, 10));
          cur.setUTCDate(cur.getUTCDate() + 1);
        }
      }
      const vacationDaysInPeriod = vacDateSet.size;

      // 1. Días laborados, faltas (excluyendo días cubiertos por vacaciones) y asistencia real directamente del registro de marcaciones
      const absencesCount = empAtt.filter(a => a.status === 'ABSENT' && !vacDateSet.has(a.date.toISOString().slice(0, 10))).length;
      const attendedDaysCount = empAtt.filter(a => a.status === 'PRESENT' || a.status === 'LATE').length;
      const lateMinutes = empAtt.reduce((acc, a) => acc + (a.lateMinutes || 0), 0);
      const earlyLeaveMinutes = empAtt.reduce((acc, a) => acc + (a.earlyLeaveMinutes || 0), 0);
      const totalEffectiveHours = parseFloat(empAtt.reduce((acc, a) => acc + (a.effectiveHours || 0), 0).toFixed(2));

      // Horas nocturnas reales laboradas entre las 22:00 y las 06:00 Lima
      const nightHours = parseFloat(empAtt.reduce((acc, a) => acc + computeNightHours(a.checkIn, a.checkOut), 0).toFixed(2));

      // Jornada legal de ley (con prorrateo por fecha de ingreso si ingresó dentro del periodo)
      let baseDays = isQuincenal ? 15 : 30;
      const empHire = emp.hireDate ? new Date(emp.hireDate) : periodStart;
      const empHireDateOnly = new Date(Date.UTC(empHire.getUTCFullYear(), empHire.getUTCMonth(), empHire.getUTCDate()));
      if (empHireDateOnly.getTime() > periodEnd.getTime()) {
        baseDays = 0;
      } else if (empHireDateOnly.getTime() > periodStart.getTime()) {
        const elapsedDays = Math.floor((periodEnd.getTime() - empHireDateOnly.getTime()) / (24 * 60 * 60 * 1000)) + 1;
        baseDays = Math.min(baseDays, Math.max(1, elapsedDays));
      }

      const dsoDays = isQuincenal ? 2 : 4;
      const dsoHours = dsoDays * 8.0;
      const daysWorked = Math.max(0, baseDays - absencesCount);

      // Sobretiempo / Horas Extras: exceso que supere la jornada ordinaria de ley
      const totalPeriodHours = totalEffectiveHours + dsoHours;
      const maxNormalHours = isQuincenal ? 120.0 : 240.0;
      const overtimeHours = Math.max(0, parseFloat((totalPeriodHours - maxNormalHours).toFixed(2)));

      const realHoursStr = `${Math.floor(totalEffectiveHours)}:${String(Math.round((totalEffectiveHours % 1) * 60)).padStart(2, '0')}`;
      const normalHoursStr = isQuincenal ? '120:00' : '240:00';
      const holidayOvertimeStr = `${Math.floor(overtimeHours)}:${String(Math.round((overtimeHours % 1) * 60)).padStart(2, '0')}`;

      // 2. Valores legales según jornada (D.L. 728 / PDT PLAME) usando parámetros de Configuración
      const valorDia = Math.round((emp.basicSalary / WORKING_DAYS_MONTH) * 100) / 100;
      const valorHora = Math.round((valorDia / DAILY_HOURS) * 10000) / 10000;

      // Descuento por Faltas Injustificadas (Cód. PLAME 0705)
      const absenceDeduction = Math.round(absencesCount * valorDia * 100) / 100;

      // Descuento por Tardanzas y Salidas Anticipadas (Cód. PLAME 0704) - Respeta switch de Configuración
      const totalTardinessMinutes = lateMinutes + earlyLeaveMinutes;
      const tardinessDeduction = (DEDUCT_LATE && totalTardinessMinutes > 0)
        ? Math.round((totalTardinessMinutes / 60) * valorHora * 100) / 100
        : 0;

      // Sobretasa nocturna legal mínima del 35% sobre la RMV / hora ordinaria (Art. 8 D.L. 728 / D.S. 007-2002-TR)
      const rmvHourly = Math.round(((RMV / WORKING_DAYS_MONTH) / DAILY_HOURS) * 10000) / 10000;
      const nightSurchargeHourly = Math.max(valorHora * 0.35, rmvHourly * 0.35);
      const nightPay = (AUTO_OVERTIME && nightHours > 0)
        ? Math.round(nightHours * nightSurchargeHourly * 100) / 100
        : 0;

      // Horas extras ordinarias diarias (Primeras 2 horas/día al 25%, 3ra hora en adelante al 35% - D.L. 728 / D.S. 007-2002-TR)
      let overtimeHours25 = 0;
      let overtimeHours35 = 0;
      if (AUTO_OVERTIME) {
        let recordedOtSum = 0;
        for (const a of empAtt) {
          const dayOt = Number(a.overtimeHours) || 0;
          if (dayOt > 0) {
            recordedOtSum += dayOt;
            overtimeHours25 += Math.min(2, dayOt);
            overtimeHours35 += Math.max(0, dayOt - 2);
          }
        }
        const residualOt = Math.max(0, overtimeHours - recordedOtSum);
        if (residualOt > 0) {
          const maxDailyFirst2h = Math.max(2, attendedDaysCount * 2);
          const extra25 = Math.min(residualOt, Math.max(0, maxDailyFirst2h - overtimeHours25));
          overtimeHours25 += extra25;
          overtimeHours35 += Math.max(0, residualOt - extra25);
        }
        overtimeHours25 = parseFloat(overtimeHours25.toFixed(2));
        overtimeHours35 = parseFloat(overtimeHours35.toFixed(2));
      }
      const overtimeAmount25 = Math.round(overtimeHours25 * valorHora * 1.25 * 100) / 100;
      const overtimeAmount35 = Math.round(overtimeHours35 * valorHora * 1.35 * 100) / 100;
      const totalOvertimePay = Math.round((nightPay + overtimeAmount25 + overtimeAmount35) * 100) / 100;

      // Remuneración Básica, Asignación Familiar, Bonos, Comisiones y Movilidad supeditada a asistencia
      const periodBaseDays = isQuincenal ? 15 : 30;
      const hireRatio = baseDays < periodBaseDays ? (baseDays / periodBaseDays) : 1;
      const attendanceRatio = periodBaseDays > 0 ? Math.min(1, Math.max(0, daysWorked / periodBaseDays)) : 0;
      const empRegime = String(emp.regime || settings.regime || 'DL_728').toUpperCase();
      const isAgrarian = empRegime === 'AGRARIO_LEY_31110' || empRegime.includes('AGRAR');

      const basic = Math.round(((isQuincenal ? emp.basicSalary / 2 : emp.basicSalary) * hireRatio) * 100) / 100;
      const fam = emp.hasFamilyAllowance
        ? Math.round((((isQuincenal ? ASIGNACION_FAMILIAR_VALOR / 2 : ASIGNACION_FAMILIAR_VALOR) * hireRatio)) * 100) / 100
        : 0;
      const bonuses = Math.round(((Number((emp as any).fixedBonus) || 0) / (isQuincenal ? 2 : 1)) * hireRatio * 100) / 100;
      const commissions = Math.round(((Number((emp as any).fixedCommission) || 0) / (isQuincenal ? 2 : 1)) * hireRatio * 100) / 100;

      // Movilidad supeditada a asistencia (PLAME 0909): NO remunerativa, prorrateada según asistencia efectiva
      const mobilityAllowance = Math.round(((Number((emp as any).mobilityAllowance) || 0) / (isQuincenal ? 2 : 1)) * attendanceRatio * 100) / 100;

      // Régimen Agrario (Ley N° 31110): BETA 30% RMV (no remunerativo) + CTS 9.72% / Grati 16.66% prorrateados
      const agrarianBeta = isAgrarian
        ? Math.round(((RMV * AGRARIAN_BETA_RATE) / (isQuincenal ? 2 : 1)) * attendanceRatio * 100) / 100
        : 0;
      const agrarianBenefits = (isAgrarian && (emp as any).agrarianDailyBenefits !== false)
        ? Math.round((basic + fam) * (0.0972 + 0.1666) * 100) / 100
        : 0;

      const nonRemunerativeTotal = Math.round((mobilityAllowance + agrarianBeta + agrarianBenefits) * 100) / 100;
      const remunerativeGross = Math.round((basic + fam + totalOvertimePay + bonuses + commissions) * 100) / 100;

      // Total Ingresos Brutos Devengados (Remunerativos + No Remunerativos / Beneficios prorrateados)
      const gross = Math.round((remunerativeGross + nonRemunerativeTotal) * 100) / 100;

      // Base computable afecta para pensiones, EsSalud, SCTR y Vida Ley (excluye conceptos no remunerativos)
      const pensionBase = Math.max(0, Math.round((remunerativeGross - absenceDeduction - tardinessDeduction) * 100) / 100);

      // Cálculo de pensiones (SBS parametrizado)
      const pRates = PENSION_RATES[emp.pensionSystem] || PENSION_RATES.ONP;
      let onpDed = 0;
      let afpFund = 0;
      let afpSec = 0;
      let afpCom = 0;

      if (emp.pensionSystem === 'ONP') {
        onpDed = Math.round(pensionBase * pRates.fondo * 100) / 100;
      } else {
        const insuranceCap = (Number(settings.afpInsuranceCap) || 12732.70) / (isQuincenal ? 2 : 1);
        const insuranceBase = Math.min(pensionBase, insuranceCap);
        afpFund = Math.round(pensionBase * pRates.fondo * 100) / 100;
        afpSec = Math.round(insuranceBase * pRates.seguro * 100) / 100;
        afpCom = emp.afpCommissionType === 'FLUJO' ? Math.round(pensionBase * pRates.comision * 100) / 100 : 0;
      }

      const totalPension = Math.round((onpDed + afpFund + afpSec + afpCom) * 100) / 100;

      // Proyección Renta 5ta Categoría (Art. 40 Regl. LIR + acumulado anual real + régimen laboral)
      const monthlyHabitual = emp.basicSalary
        + (emp.hasFamilyAllowance ? ASIGNACION_FAMILIAR_VALOR : 0)
        + (Number((emp as any).fixedBonus) || 0)
        + (Number((emp as any).fixedCommission) || 0);
      const ext5th = priorExternal5thMap.get(emp.id);
      const tax5th = computeTax5thCategoryMonthly({
        emp,
        year,
        month,
        monthlyHabitual,
        uit: UIT_2026,
        isQuincenal,
        priorMonthsData: priorByEmployee.get(emp.id) || new Map(),
        priorExternalIncome: ext5th?.priorIncome5th || 0,
        priorExternalTax: ext5th?.priorTaxWithheld5th || 0,
      });

      // Cruce con Adelantos de Sueldo y Vales pendientes de amortizar
      const empAdvances = pendingAdvances.filter((a: any) => a.employeeId === emp.id);
      const advancesDeduction = Math.round(empAdvances.reduce((sum: number, a: any) => sum + (a.amount || 0), 0) * 100) / 100;

      const empVales = pendingVales.filter((v: any) => v.employeeId === emp.id);
      const valesDeduction = Math.round(empVales.reduce((sum: number, v: any) => sum + (v.amount || 0), 0) * 100) / 100;

      // Descuentos no tipificados (si hubiera otros conceptos manuales directos, por defecto 0.0)
      const otherDeductions = 0.0;

      // Total Descuentos Legal:
      // Faltas (0705) + Tardanzas (0704) + Pensiones (ONP/AFP) + Renta 5ta (0605) + Adelantos (0701) + Vales (0703) + Otros Descuentos (0706)
      const empTotalDeductions = Math.round(
        (absenceDeduction + tardinessDeduction + totalPension + tax5th + advancesDeduction + valesDeduction + otherDeductions) * 100
      ) / 100;
      const net = Math.round((gross - empTotalDeductions) * 100) / 100;

      // Aportes Empleador (EsSalud / EPS 6.75% + 2.25% / EsSalud Agrario + SCTR + Seguro Vida Ley obligatorio 1er día)
      const minHealthBase = isQuincenal ? (RMV / 2) : RMV;
      const {
        essaludContribution: essalud,
        epsContribution,
        sctrContribution,
        vidaLeyContribution,
      } = computeEmployerContributions({
        emp,
        settings,
        computableBase: pensionBase,
        minHealthBase,
        isAgrarian,
      });

      totalGross = Math.round((totalGross + gross) * 100) / 100;
      totalDeductions = Math.round((totalDeductions + empTotalDeductions) * 100) / 100;
      totalNet = Math.round((totalNet + net) * 100) / 100;
      totalEssalud = Math.round((totalEssalud + essalud) * 100) / 100;

      preparedPayrollRows.push({
        detailData: {
          payrollPeriodId: period.id,
          employeeId: emp.id,
          daysWorked: daysWorked,
          daysUnworked: absencesCount,
          daysSubsidized: vacationDaysInPeriod,
          basicSalary: basic,
          familyAllowance: fam,
          overtimeHours25: overtimeHours25,
          overtimeAmount25: overtimeAmount25,
          overtimeHours35: overtimeHours35,
          overtimeAmount35: overtimeAmount35,
          bonuses,
          commissions,
          mobilityAllowance,
          agrarianBeta,
          agrarianBenefits,
          nonRemunerativeTotal,
          grossSalary: gross,
          onpDeduction: onpDed,
          afpFundDeduction: afpFund,
          afpInsuranceDeduction: afpSec,
          afpCommissionDeduction: afpCom,
          totalPensionDeduction: totalPension,
          incomeTax5thCategory: tax5th,
          absenceDeduction: absenceDeduction,
          tardinessDeduction: tardinessDeduction,
          tardinessMinutes: totalTardinessMinutes,
          earlyLeaveMinutes: earlyLeaveMinutes,
          normalHours: normalHoursStr,
          realHours: realHoursStr,
          holidayOvertimeStr: holidayOvertimeStr,
          advancesDeduction: advancesDeduction,
          valesDeduction: valesDeduction,
          otherDeductions: otherDeductions,
          totalDeductions: empTotalDeductions,
          netSalary: net,
          essaludContribution: essalud,
          epsContribution,
          sctrContribution,
          vidaLeyContribution,
        },
        advanceIds: empAdvances.map((a: any) => a.id),
        valeIds: empVales.map((v: any) => v.id),
      });
    }

    // Persistir limpieza previa, nuevas boletas, amortización de adelantos/vales y totales en una sola transacción atómica
    const updatedPeriod = await prisma.$transaction(
      async (tx) => {
        await tx.salaryAdvance.updateMany({
          where: { tenantId, deductedInPeriodId: period.id, status: 'DEDUCTED' },
          data: { status: 'PENDING', deductedInPeriodId: null, payrollDetailId: null },
        });
        await tx.vale.updateMany({
          where: { tenantId, deductedInPeriodId: period.id, status: 'DEDUCTED' },
          data: { status: 'PENDING', deductedInPeriodId: null, payrollDetailId: null },
        });
        await tx.payrollDetail.deleteMany({
          where: { payrollPeriodId: period.id },
        });

        for (const row of preparedPayrollRows) {
          const createdDetail = await tx.payrollDetail.create({
            data: row.detailData,
          });
          if (row.advanceIds.length > 0) {
            await tx.salaryAdvance.updateMany({
              where: { tenantId, id: { in: row.advanceIds } },
              data: {
                status: 'DEDUCTED',
                deductedInPeriodId: period.id,
                payrollDetailId: createdDetail.id,
              },
            });
          }
          if (row.valeIds.length > 0) {
            await tx.vale.updateMany({
              where: { tenantId, id: { in: row.valeIds } },
              data: {
                status: 'DEDUCTED',
                deductedInPeriodId: period.id,
                payrollDetailId: createdDetail.id,
              },
            });
          }
        }

        return tx.payrollPeriod.update({
          where: { id: period.id },
          data: {
            totalGrossSalary: totalGross,
            totalDeductions,
            totalNetSalary: totalNet,
            totalEssaludEmployer: totalEssalud,
            totalEmployeesProcessed: employees.length,
          },
        });
      },
      { maxWait: 10000, timeout: 25000 }
    );

    const mm = String(month).padStart(2, '0');
    const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const periodLabel = isQ1
      ? `1ª Quincena (01/${mm} al 15/${mm}) del periodo ${cleanPeriod}`
      : (isQ2 ? `2ª Quincena (16/${mm} al ${lastDayOfMonth}/${mm}) del periodo ${cleanPeriod}` : `Mes Completo ${cleanPeriod}`);

    res.json({
      success: true,
      message: `Planilla ${periodLabel} calculada con éxito para ${employees.length} colaboradores (${daysWorked} días base).`,
      data: updatedPeriod,
    });
  } catch (error: any) {
    console.error('Error al calcular planilla:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al procesar cálculo de nómina.' });
  }
});

// ==========================================
// 3b. BENEFICIOS SOCIALES PERIÓDICOS (CTS, GRATIFICACIONES Y VACACIONES)
// ==========================================

// GET /api/v1/tenant/benefits/summary - Historial de CTS/Gratificaciones calculadas + Kárdex vacacional en tiempo real
payrollBenefitsRouter.get('/benefits/summary', requireModuleAccess('payroll', 'READ'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const [settings, rawBenefitRuns, vacations] = await Promise.all([
      getEffectiveTenantSettings(tenantId),
      BenefitsService.getStoredBenefitRuns(tenantId),
      BenefitsService.computeVacationsSummary(tenantId, await getEffectiveTenantSettings(tenantId)),
    ]);
    const benefitRuns = await BenefitsService.syncLiveBankAccountsOnCtsRuns(tenantId, rawBenefitRuns);

    res.json({
      success: true,
      data: {
        ctsRuns: benefitRuns.filter((r) => r.type === 'CTS'),
        gratificationRuns: benefitRuns.filter((r) => r.type === 'GRATIFICATION'),
        vacationKardex: vacations.kardex,
        vacationRecords: vacations.records,
        rules: {
          rmv: settings.rmv ?? 1230,
          asigFam: settings.asigFam ?? 123,
          essaludPct: settings.essaludPct ?? 9,
          onpPct: settings.onpPct ?? 13,
        },
      },
    });
  } catch (error: any) {
    console.error('Error al obtener resumen de beneficios sociales:', error);
    res.status(500).json({ success: false, message: 'Error al consultar CTS, Gratificaciones y Vacaciones.' });
  }
});

// POST /api/v1/tenant/benefits/cts/calculate - Calcular CTS Semestral (Mayo / Noviembre) según D. Leg. 650
payrollBenefitsRouter.post('/benefits/cts/calculate', requireModuleAccess('payroll', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const year = Math.min(2099, Math.max(2020, parseInt(String(req.body?.year || new Date().getFullYear()), 10) || new Date().getFullYear()));
    const semester: 'MAY' | 'NOV' = req.body?.semester === 'MAY' ? 'MAY' : 'NOV';
    const settings = await getEffectiveTenantSettings(tenantId);

    const { run, allRuns } = await BenefitsService.calculateAndStoreCts({
      tenantId,
      year,
      semester,
      settings,
      calculatedBy: req.user?.email || 'system',
    });

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: 'CTS_CALCULATED',
        resource: 'BENEFITS',
        details: JSON.stringify({ periodCode: run.periodCode, totalNetToPay: run.totals.totalNetToPay, eligible: run.totals.eligibleEmployees }),
      },
    }).catch(() => {});

    res.json({
      success: true,
      message: `${run.periodLabel} calculada para ${run.totals.eligibleEmployees} colaborador(es) afectos (Total S/ ${run.totals.totalNetToPay.toFixed(2)}).`,
      data: {
        run,
        ctsRuns: allRuns.filter((r) => r.type === 'CTS'),
      },
    });
  } catch (error: any) {
    console.error('Error al calcular CTS:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al calcular la CTS semestral.' });
  }
});

// POST /api/v1/tenant/benefits/cts/close - Cierre oficial de lote CTS con validación preventiva obligatoria de cuentas CTS / CCI
payrollBenefitsRouter.post('/benefits/cts/close', requireModuleAccess('payroll', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const year = Math.min(2099, Math.max(2020, parseInt(String(req.body?.year || new Date().getFullYear()), 10) || new Date().getFullYear()));
    const semester: 'MAY' | 'NOV' = req.body?.semester === 'MAY' ? 'MAY' : 'NOV';

    const result = await BenefitsService.closeCtsRun({
      tenantId,
      year,
      semester,
      closedBy: req.user?.email || 'system',
    });

    if (!result.ok) {
      res.status(400).json({
        success: false,
        code: result.missingAccounts.length > 0 ? 'MISSING_CTS_ACCOUNTS' : 'CTS_NOT_CALCULATED',
        message: result.message,
        missingAccounts: result.missingAccounts,
      });
      return;
    }

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: 'CTS_LOT_CLOSED',
        resource: 'BENEFITS',
        details: JSON.stringify({ periodCode: result.run.periodCode, totalNetToPay: result.run.totals.totalNetToPay, eligible: result.run.totals.eligibleEmployees }),
      },
    }).catch(() => {});

    res.json({
      success: true,
      message: `Lote ${result.run.periodCode} cerrado y validado para envío bancario.`,
      data: {
        run: result.run,
        ctsRuns: result.allRuns.filter((r) => r.type === 'CTS'),
      },
    });
  } catch (error: any) {
    console.error('Error al cerrar lote CTS:', error);
    res.status(500).json({ success: false, message: 'Error al validar y cerrar el lote CTS.' });
  }
});

// POST /api/v1/tenant/benefits/gratification/calculate - Calcular Gratificación + Bono Ext. 9% / 6.75% (Julio / Diciembre)
payrollBenefitsRouter.post('/benefits/gratification/calculate', requireModuleAccess('payroll', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const year = Math.min(2099, Math.max(2020, parseInt(String(req.body?.year || new Date().getFullYear()), 10) || new Date().getFullYear()));
    const semester: 'JUL' | 'DIC' = req.body?.semester === 'JUL' ? 'JUL' : 'DIC';
    const settings = await getEffectiveTenantSettings(tenantId);

    const { run, allRuns } = await BenefitsService.calculateAndStoreGratification({
      tenantId,
      year,
      semester,
      settings,
      calculatedBy: req.user?.email || 'system',
    });

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: 'GRATIFICATION_CALCULATED',
        resource: 'BENEFITS',
        details: JSON.stringify({ periodCode: run.periodCode, totalNetToPay: run.totals.totalNetToPay, eligible: run.totals.eligibleEmployees }),
      },
    }).catch(() => {});

    res.json({
      success: true,
      message: `${run.periodLabel} calculada para ${run.totals.eligibleEmployees} colaborador(es) (Total con Bono Ext.: S/ ${run.totals.totalNetToPay.toFixed(2)}).`,
      data: {
        run,
        gratificationRuns: allRuns.filter((r) => r.type === 'GRATIFICATION'),
      },
    });
  } catch (error: any) {
    console.error('Error al calcular Gratificación:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al calcular la gratificación.' });
  }
});

// POST /api/v1/tenant/benefits/vacations/register - Registrar y calcular goce físico o compra de vacaciones (D. Leg. 713)
payrollBenefitsRouter.post('/benefits/vacations/register', requireModuleAccess('payroll', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { employeeId, grantType, startDate, endDate, daysCount, notes } = req.body || {};
    if (!employeeId || !startDate) {
      res.status(400).json({ success: false, message: 'Seleccione el colaborador y la fecha de inicio.' });
      return;
    }

    const settings = await getEffectiveTenantSettings(tenantId);
    const { record, summary } = await BenefitsService.registerVacationGrant({
      tenantId,
      employeeId: String(employeeId),
      grantType: grantType === 'VENTA_VACACIONES' ? 'VENTA_VACACIONES' : 'GOCE_FISICO',
      startDate: String(startDate),
      endDate: String(endDate || startDate),
      daysCount: daysCount ? Number(daysCount) : undefined,
      notes: typeof notes === 'string' ? notes : '',
      settings,
      createdBy: req.user?.email || 'system',
    });

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: 'VACATION_REGISTERED',
        resource: 'BENEFITS',
        details: JSON.stringify({ recordId: record.id, employeeId: record.employeeId, daysCount: record.daysCount, grantType: record.grantType, netToPay: record.netToPay }),
      },
    }).catch(() => {});

    res.status(201).json({
      success: true,
      message: `Vacaciones registradas para ${record.fullName} (${record.daysCount} días • Neto S/ ${record.netToPay.toFixed(2)}).`,
      data: {
        record,
        vacationKardex: summary.kardex,
        vacationRecords: summary.records,
      },
    });
  } catch (error: any) {
    res.status(400).json({ success: false, message: error.message || 'No se pudo registrar el periodo vacacional.' });
  }
});

// DELETE /api/v1/tenant/benefits/vacations/:recordId - Anular un registro de vacaciones
payrollBenefitsRouter.delete('/benefits/vacations/:recordId', requireModuleAccess('payroll', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { recordId } = req.params;
    const settings = await getEffectiveTenantSettings(tenantId);
    const summary = await BenefitsService.deleteVacationGrant(tenantId, recordId, settings);

    res.json({
      success: true,
      message: 'Registro vacacional eliminado y saldo recalculado.',
      data: {
        vacationKardex: summary.kardex,
        vacationRecords: summary.records,
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al eliminar el registro vacacional.' });
  }
});

// GET /api/v1/tenant/payroll/periods/:id/details (Boletas de pago del periodo)
payrollBenefitsRouter.get('/payroll/periods/:id/details', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;

    const [payrollLvl, payslipsLvl] = await Promise.all([
      getUserModulePermission(req.user!.role, 'payroll', tenantId),
      getUserModulePermission(req.user!.role, 'payslips', tenantId),
    ]);
    if (payrollLvl === 'NONE' && payslipsLvl === 'NONE') {
      res.status(403).json({ success: false, message: 'Sin permisos para consultar boletas de pago.' });
      return;
    }

    const period = await prisma.payrollPeriod.findFirst({ where: { id, tenantId } });
    if (!period) {
      res.status(404).json({ success: false, message: 'Periodo de planilla no encontrado.' });
      return;
    }

    const where: any = { payrollPeriodId: id };
    if (payrollLvl === 'NONE' && payslipsLvl === 'OWN') {
      if (!req.user?.employeeId) {
        res.json({ success: true, data: [] });
        return;
      }
      where.employeeId = req.user.employeeId;
    }

    const details = await prisma.payrollDetail.findMany({
      where,
      include: {
        employee: true,
      },
      orderBy: { employee: { fullName: 'asc' } },
    });

    const conceptKeys = details.map((d) => `PAYROLL_CUSTOM_CONCEPTS_${d.id}`);
    const conceptRows = conceptKeys.length > 0
      ? await prisma.legalParameter.findMany({
          where: { category: 'SYSTEM_SETTINGS', parameterKey: { in: conceptKeys } },
        })
      : [];
    const conceptsByDetailId = new Map<string, any[]>();
    for (const row of conceptRows) {
      if (!row.stringValue) continue;
      try {
        const parsed = JSON.parse(row.stringValue);
        if (Array.isArray(parsed)) {
          conceptsByDetailId.set(row.parameterKey.replace('PAYROLL_CUSTOM_CONCEPTS_', ''), parsed);
        }
      } catch { }
    }

    const enrichedDetails = details.map((d) => ({
      ...d,
      customConcepts: conceptsByDetailId.get(d.id) || [],
    }));

    res.json({ success: true, data: enrichedDetails });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al consultar boletas de pago.' });
  }
});

function resolveRequestPortalUrl(req: AuthRequest): string | undefined {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (origin && /^https?:\/\//i.test(origin)) {
    return origin.replace(/\/+$/, '');
  }
  const host = typeof req.headers['x-forwarded-host'] === 'string'
    ? req.headers['x-forwarded-host'].split(',')[0].trim()
    : (typeof req.headers.host === 'string' ? req.headers.host.trim() : '');
  if (!host) return undefined;
  const proto = typeof req.headers['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0].trim()
    : (req.protocol || 'https');
  return `${proto}://${host}`;
}

/**
 * Selecciona los periodos de un mes para consolidación PDT PLAME sin duplicar
 * Mes Completo (YYYY-MM) junto con Quincenas (YYYY-MM-Q1 / YYYY-MM-Q2).
 */
export function selectPlamePeriodsForMonth<
  T extends { periodCode: string; updatedAt?: Date | string; createdAt?: Date | string }
>(periods: T[], monthPrefix: string): T[] {
  const getTimeMs = (p: T): number => {
    const raw = p.updatedAt ?? p.createdAt;
    if (!raw) return 0;
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : 0;
  };

  const fullPeriods = periods.filter((p) => p.periodCode === monthPrefix);
  const quincenalByCode = new Map<string, T>();
  for (const p of periods) {
    if (p.periodCode.startsWith(`${monthPrefix}-Q`)) {
      const prev = quincenalByCode.get(p.periodCode);
      if (!prev || getTimeMs(p) >= getTimeMs(prev)) {
        quincenalByCode.set(p.periodCode, p);
      }
    }
  }
  const quincenalPeriods = Array.from(quincenalByCode.values()).sort((a, b) =>
    a.periodCode.localeCompare(b.periodCode)
  );

  if (fullPeriods.length > 0 && quincenalPeriods.length > 0) {
    const latestFullMs = Math.max(...fullPeriods.map(getTimeMs));
    const latestQuincenalMs = Math.max(...quincenalPeriods.map(getTimeMs));
    if (latestFullMs > latestQuincenalMs) {
      const latestFull = [...fullPeriods].sort((a, b) => getTimeMs(b) - getTimeMs(a))[0];
      return latestFull ? [latestFull] : [];
    }
    return quincenalPeriods;
  }

  if (quincenalPeriods.length > 0) return quincenalPeriods;
  if (fullPeriods.length > 0) {
    const latestFull = [...fullPeriods].sort((a, b) => getTimeMs(b) - getTimeMs(a))[0];
    return latestFull ? [latestFull] : [];
  }
  return periods;
}

// GET /api/v1/tenant/payroll/monthly-plame-consolidated (Consolidación mensual de períodos quincenales para PDT PLAME .rem y .jor)
payrollBenefitsRouter.get('/payroll/monthly-plame-consolidated', requireModuleAccess('plame_afp', 'READ'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const year = parseInt(req.query.year as string, 10);
    const month = parseInt(req.query.month as string, 10);

    if (!year || !month) {
      res.status(400).json({ success: false, message: 'Año y mes son requeridos (ej. ?year=2026&month=11).' });
      return;
    }

    const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;
    const rawPeriods = await prisma.payrollPeriod.findMany({
      where: {
        tenantId,
        OR: [
          { year, month },
          { periodCode: { startsWith: monthPrefix } }
        ]
      },
      include: {
        details: {
          include: {
            employee: true
          }
        }
      },
      orderBy: { periodCode: 'asc' }
    });

    const periods = selectPlamePeriodsForMonth(rawPeriods, monthPrefix);

    if (!periods || periods.length === 0) {
      res.json({ success: true, data: [], periodsCount: 0, periods: [] });
      return;
    }

    const consolidatedMap = new Map<string, any>();

    for (const period of periods) {
      for (const det of period.details) {
        const empId = det.employeeId;
        if (!consolidatedMap.has(empId)) {
          consolidatedMap.set(empId, {
            id: det.id,
            employeeId: empId,
            employee: det.employee,
            basicSalary: 0,
            familyAllowance: 0,
            overtimeHours25: 0,
            overtimeAmount25: 0,
            overtimeHours35: 0,
            overtimeAmount35: 0,
            bonuses: 0,
            commissions: 0,
            mobilityAllowance: 0,
            agrarianBeta: 0,
            agrarianBenefits: 0,
            nonRemunerativeTotal: 0,
            grossSalary: 0,
            onpDeduction: 0,
            afpFundDeduction: 0,
            afpInsuranceDeduction: 0,
            afpCommissionDeduction: 0,
            totalPensionDeduction: 0,
            incomeTax5thCategory: 0,
            tardinessDeduction: 0,
            absenceDeduction: 0,
            advancesDeduction: 0,
            valesDeduction: 0,
            otherDeductions: 0,
            totalDeductions: 0,
            netSalary: 0,
            essaludContribution: 0,
            epsContribution: 0,
            sctrContribution: 0,
            vidaLeyContribution: 0,
            daysWorked: 0,
            daysUnworked: 0,
            daysSubsidized: 0,
            normalHoursInt: 0,
            normalMinutesInt: 0,
            periodsIncluded: []
          });
        }

        const item = consolidatedMap.get(empId);
        item.periodsIncluded.push(period.periodCode);
        item.basicSalary = Math.round((item.basicSalary + (det.basicSalary || 0)) * 100) / 100;
        item.familyAllowance = Math.round((item.familyAllowance + (det.familyAllowance || 0)) * 100) / 100;
        item.overtimeHours25 = Math.round((item.overtimeHours25 + (det.overtimeHours25 || 0)) * 100) / 100;
        item.overtimeAmount25 = Math.round((item.overtimeAmount25 + (det.overtimeAmount25 || 0)) * 100) / 100;
        item.overtimeHours35 = Math.round((item.overtimeHours35 + (det.overtimeHours35 || 0)) * 100) / 100;
        item.overtimeAmount35 = Math.round((item.overtimeAmount35 + (det.overtimeAmount35 || 0)) * 100) / 100;
        item.bonuses = Math.round((item.bonuses + (Number(det.bonuses) || 0)) * 100) / 100;
        item.commissions = Math.round((item.commissions + (Number((det as any).commissions) || 0)) * 100) / 100;
        item.mobilityAllowance = Math.round((item.mobilityAllowance + (Number((det as any).mobilityAllowance) || 0)) * 100) / 100;
        item.agrarianBeta = Math.round((item.agrarianBeta + (Number((det as any).agrarianBeta) || 0)) * 100) / 100;
        item.agrarianBenefits = Math.round((item.agrarianBenefits + (Number((det as any).agrarianBenefits) || 0)) * 100) / 100;
        item.nonRemunerativeTotal = Math.round((item.nonRemunerativeTotal + (Number((det as any).nonRemunerativeTotal) || 0)) * 100) / 100;
        item.grossSalary = Math.round((item.grossSalary + (det.grossSalary || 0)) * 100) / 100;

        item.onpDeduction = Math.round((item.onpDeduction + (det.onpDeduction || 0)) * 100) / 100;
        item.afpFundDeduction = Math.round((item.afpFundDeduction + (det.afpFundDeduction || 0)) * 100) / 100;
        item.afpInsuranceDeduction = Math.round((item.afpInsuranceDeduction + (det.afpInsuranceDeduction || 0)) * 100) / 100;
        item.afpCommissionDeduction = Math.round((item.afpCommissionDeduction + (det.afpCommissionDeduction || 0)) * 100) / 100;
        item.totalPensionDeduction = Math.round((item.totalPensionDeduction + (det.totalPensionDeduction || 0)) * 100) / 100;
        item.incomeTax5thCategory = Math.round((item.incomeTax5thCategory + (det.incomeTax5thCategory || 0)) * 100) / 100;
        item.tardinessDeduction = Math.round((item.tardinessDeduction + (det.tardinessDeduction || 0)) * 100) / 100;
        item.absenceDeduction = Math.round((item.absenceDeduction + (det.absenceDeduction || 0)) * 100) / 100;
        item.advancesDeduction = Math.round((item.advancesDeduction + (Number((det as any).advancesDeduction) || 0)) * 100) / 100;
        item.valesDeduction = Math.round((item.valesDeduction + (Number((det as any).valesDeduction) || 0)) * 100) / 100;
        item.otherDeductions = Math.round((item.otherDeductions + (Number((det as any).otherDeductions) || 0)) * 100) / 100;
        item.totalDeductions = Math.round((item.totalDeductions + (det.totalDeductions || 0)) * 100) / 100;
        item.netSalary = Math.round((item.netSalary + (det.netSalary || 0)) * 100) / 100;
        item.essaludContribution = Math.round((item.essaludContribution + (det.essaludContribution || 0)) * 100) / 100;
        item.epsContribution = Math.round((item.epsContribution + (Number((det as any).epsContribution) || 0)) * 100) / 100;
        item.sctrContribution = Math.round((item.sctrContribution + (Number((det as any).sctrContribution) || 0)) * 100) / 100;
        item.vidaLeyContribution = Math.round((item.vidaLeyContribution + (Number((det as any).vidaLeyContribution) || 0)) * 100) / 100;

        item.daysWorked += (det.daysWorked ?? 15);
        item.daysUnworked += (det.daysUnworked || 0);
        item.daysSubsidized += ((det as any).daysSubsidized || 0);

        let h = (det.daysWorked ?? 15) * 8;
        let m = 0;
        if (det.normalHours && typeof det.normalHours === 'string' && det.normalHours.includes(':')) {
          const parts = det.normalHours.split(':');
          const parsedH = parseInt(parts[0], 10);
          const parsedM = parseInt(parts[1], 10);
          if (!Number.isNaN(parsedH)) h = parsedH;
          if (!Number.isNaN(parsedM)) m = parsedM;
        }
        item.normalHoursInt += h;
        item.normalMinutesInt += m;
      }
    }

    const data = Array.from(consolidatedMap.values()).map(item => {
      const extraH = Math.floor(item.normalMinutesInt / 60);
      item.normalHoursInt += extraH;
      item.normalMinutesInt = item.normalMinutesInt % 60;
      item.normalHours = `${item.normalHoursInt}:${String(item.normalMinutesInt).padStart(2, '0')}`;
      item.insurableRemuneration = Math.max(0, Math.round((item.grossSalary - item.nonRemunerativeTotal - item.tardinessDeduction - item.absenceDeduction) * 100) / 100);
      return item;
    });

    res.json({
      success: true,
      data,
      periodsCount: periods.length,
      periods: periods.map(p => p.periodCode)
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al consolidar planilla mensual para PLAME: ' + error.message });
  }
});

// PUT /api/v1/tenant/payroll/details/:id (Actualizar / Agregar conceptos remunerativos y de descuento)
payrollBenefitsRouter.put('/payroll/details/:id', requireModuleAccess('payroll', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const body = req.body || {};

    const [existing, settings] = await Promise.all([
      prisma.payrollDetail.findUnique({
        where: { id },
        include: { employee: true, payrollPeriod: true },
      }),
      getEffectiveTenantSettings(tenantId),
    ]);

    if (!existing || existing.employee.tenantId !== tenantId) {
      res.status(404).json({ success: false, message: 'Boleta de pago no encontrada.' });
      return;
    }

    const emp = existing.employee;
    const isQuincenal = existing.payrollPeriod.periodCode.includes('-Q');
    const RMV = Number(settings.rmv) || 1230.0;
    const PENSION_RATES = getPensionRatesDecimalMap(settings);

    // 1. Ingresos (Remunerativos vs No Remunerativos)
    const basicSalary = typeof body.basicSalary === 'number' ? Math.max(0, Math.round(body.basicSalary * 100) / 100) : existing.basicSalary;
    const familyAllowance = typeof body.familyAllowance === 'number' ? Math.max(0, Math.round(body.familyAllowance * 100) / 100) : existing.familyAllowance;
    const overtimeHours25 = typeof body.overtimeHours25 === 'number' ? Math.max(0, body.overtimeHours25) : (existing.overtimeHours25 || 0);
    const overtimeAmount25 = typeof body.overtimeAmount25 === 'number' ? Math.max(0, Math.round(body.overtimeAmount25 * 100) / 100) : (existing.overtimeAmount25 || 0);
    const overtimeHours35 = typeof body.overtimeHours35 === 'number' ? Math.max(0, body.overtimeHours35) : (existing.overtimeHours35 || 0);
    const overtimeAmount35 = typeof body.overtimeAmount35 === 'number' ? Math.max(0, Math.round(body.overtimeAmount35 * 100) / 100) : (existing.overtimeAmount35 || 0);
    const bonuses = typeof body.bonuses === 'number' ? Math.max(0, Math.round(body.bonuses * 100) / 100) : (existing.bonuses || 0);
    const commissions = typeof body.commissions === 'number' ? Math.max(0, Math.round(body.commissions * 100) / 100) : ((existing as any).commissions || 0);
    const mobilityAllowance = typeof body.mobilityAllowance === 'number' ? Math.max(0, Math.round(body.mobilityAllowance * 100) / 100) : ((existing as any).mobilityAllowance || 0);
    const agrarianBeta = typeof body.agrarianBeta === 'number' ? Math.max(0, Math.round(body.agrarianBeta * 100) / 100) : ((existing as any).agrarianBeta || 0);
    const agrarianBenefits = typeof body.agrarianBenefits === 'number' ? Math.max(0, Math.round(body.agrarianBenefits * 100) / 100) : ((existing as any).agrarianBenefits || 0);

    const existingKnownIncome =
      (existing.basicSalary || 0) +
      (existing.familyAllowance || 0) +
      (existing.overtimeAmount25 || 0) +
      (existing.overtimeAmount35 || 0) +
      (existing.bonuses || 0) +
      ((existing as any).commissions || 0) +
      ((existing as any).nonRemunerativeTotal || 0);
    const existingNightPay = Math.max(0, Math.round(((existing.grossSalary || 0) - existingKnownIncome) * 100) / 100);
    const nightPay = typeof body.nightPay === 'number' ? Math.max(0, Math.round(body.nightPay * 100) / 100) : existingNightPay;

    const nonRemunerativeTotal = Math.round((mobilityAllowance + agrarianBeta + agrarianBenefits) * 100) / 100;
    const remunerativeGross = Math.round((basicSalary + familyAllowance + overtimeAmount25 + overtimeAmount35 + nightPay + bonuses + commissions) * 100) / 100;
    const grossSalary = Math.round((remunerativeGross + nonRemunerativeTotal) * 100) / 100;

    // 2. Descuentos laborales
    const daysUnworked = typeof body.daysUnworked === 'number' ? Math.max(0, body.daysUnworked) : (existing.daysUnworked || 0);
    const absenceDeduction = typeof body.absenceDeduction === 'number' ? Math.max(0, Math.round(body.absenceDeduction * 100) / 100) : (existing.absenceDeduction || 0);
    const tardinessMinutes = typeof body.tardinessMinutes === 'number' ? Math.max(0, body.tardinessMinutes) : (existing.tardinessMinutes || 0);
    const tardinessDeduction = typeof body.tardinessDeduction === 'number' ? Math.max(0, Math.round(body.tardinessDeduction * 100) / 100) : (existing.tardinessDeduction || 0);
    const advancesDeduction = typeof body.advancesDeduction === 'number' ? Math.max(0, Math.round(body.advancesDeduction * 100) / 100) : (existing.advancesDeduction || 0);
    const valesDeduction = typeof body.valesDeduction === 'number' ? Math.max(0, Math.round(body.valesDeduction * 100) / 100) : (existing.valesDeduction || 0);
    const otherDeductions = typeof body.otherDeductions === 'number' ? Math.max(0, Math.round(body.otherDeductions * 100) / 100) : (existing.otherDeductions || 0);
    const incomeTax5thCategory = typeof body.incomeTax5thCategory === 'number' ? Math.max(0, Math.round(body.incomeTax5thCategory * 100) / 100) : (existing.incomeTax5thCategory || 0);

    // 3. Aportes Previsionales del Trabajador (ONP / AFP) solo sobre base remunerativa afecta
    const pensionBase = Math.max(0, Math.round((remunerativeGross - absenceDeduction - tardinessDeduction) * 100) / 100);
    const pRates = PENSION_RATES[emp.pensionSystem] || PENSION_RATES.ONP;
    let onpDed = 0;
    let afpFund = 0;
    let afpSec = 0;
    let afpCom = 0;

    if (emp.pensionSystem === 'ONP') {
      onpDed = Math.round(pensionBase * pRates.fondo * 100) / 100;
    } else {
      const insuranceCap = (Number(settings.afpInsuranceCap) || 12732.70) / (isQuincenal ? 2 : 1);
      const insuranceBase = Math.min(pensionBase, insuranceCap);
      afpFund = Math.round(pensionBase * pRates.fondo * 100) / 100;
      afpSec = Math.round(insuranceBase * pRates.seguro * 100) / 100;
      afpCom = emp.afpCommissionType === 'FLUJO' ? Math.round(pensionBase * pRates.comision * 100) / 100 : 0;
    }
    const totalPensionDeduction = Math.round((onpDed + afpFund + afpSec + afpCom) * 100) / 100;

    // Total Descuentos al Trabajador
    const totalDeductions = Math.round((totalPensionDeduction + incomeTax5thCategory + absenceDeduction + tardinessDeduction + advancesDeduction + valesDeduction + otherDeductions) * 100) / 100;
    const netSalary = Math.max(0, Math.round((grossSalary - totalDeductions) * 100) / 100);

    // 4. Aportaciones del Empleador (EsSalud / EPS / Agrario / SCTR / Vida Ley)
    const empRegime = String(emp.regime || settings.regime || 'DL_728').toUpperCase();
    const isAgrarian = empRegime === 'AGRARIO_LEY_31110' || empRegime.includes('AGRAR');
    const minHealthBase = isQuincenal ? (RMV / 2) : RMV;
    const {
      essaludContribution,
      epsContribution,
      sctrContribution,
      vidaLeyContribution,
    } = computeEmployerContributions({
      emp,
      settings,
      computableBase: pensionBase,
      minHealthBase,
      isAgrarian,
    });

    const updated = await prisma.$transaction(async (tx) => {
      const updatedDetail = await tx.payrollDetail.update({
        where: { id },
        data: {
          basicSalary,
          familyAllowance,
          overtimeHours25,
          overtimeAmount25,
          overtimeHours35,
          overtimeAmount35,
          bonuses,
          commissions,
          mobilityAllowance,
          agrarianBeta,
          agrarianBenefits,
          nonRemunerativeTotal,
          grossSalary,
          daysUnworked,
          absenceDeduction,
          tardinessMinutes,
          tardinessDeduction,
          advancesDeduction,
          valesDeduction,
          otherDeductions,
          incomeTax5thCategory,
          onpDeduction: onpDed,
          afpFundDeduction: afpFund,
          afpInsuranceDeduction: afpSec,
          afpCommissionDeduction: afpCom,
          totalPensionDeduction,
          totalDeductions,
          netSalary,
          essaludContribution,
          epsContribution,
          sctrContribution,
          vidaLeyContribution,
        },
        include: {
          employee: true,
          payrollPeriod: true,
        },
      });

      if (advancesDeduction > 0) {
        await tx.salaryAdvance.updateMany({
          where: { tenantId, employeeId: emp.id, status: 'PENDING' },
          data: { status: 'DEDUCTED', deductedInPeriodId: existing.payrollPeriodId, payrollDetailId: updatedDetail.id },
        });
      } else {
        await tx.salaryAdvance.updateMany({
          where: { tenantId, employeeId: emp.id, status: 'DEDUCTED', payrollDetailId: updatedDetail.id },
          data: { status: 'PENDING', deductedInPeriodId: null, payrollDetailId: null },
        });
      }
      if (valesDeduction > 0) {
        await tx.vale.updateMany({
          where: { tenantId, employeeId: emp.id, status: 'PENDING', hasEmployee: true, isDeductibleFromLiquidation: true },
          data: { status: 'DEDUCTED', deductedInPeriodId: existing.payrollPeriodId, payrollDetailId: updatedDetail.id },
        });
      } else {
        await tx.vale.updateMany({
          where: { tenantId, employeeId: emp.id, status: 'DEDUCTED', payrollDetailId: updatedDetail.id },
          data: { status: 'PENDING', deductedInPeriodId: null, payrollDetailId: null },
        });
      }

      const allDetails = await tx.payrollDetail.findMany({
        where: { payrollPeriodId: existing.payrollPeriodId },
      });
      const periodGross = allDetails.reduce((s, d) => s + (d.grossSalary || 0), 0);
      const periodDeductions = allDetails.reduce((s, d) => s + (d.totalDeductions || 0), 0);
      const periodNet = allDetails.reduce((s, d) => s + (d.netSalary || 0), 0);
      const periodEssalud = allDetails.reduce((s, d) => s + (d.essaludContribution || 0), 0);

      await tx.payrollPeriod.update({
        where: { id: existing.payrollPeriodId },
        data: {
          totalGrossSalary: Math.round(periodGross * 100) / 100,
          totalDeductions: Math.round(periodDeductions * 100) / 100,
          totalNetSalary: Math.round(periodNet * 100) / 100,
          totalEssaludEmployer: Math.round(periodEssalud * 100) / 100,
        },
      });

      return updatedDetail;
    });

    let persistedCustomConcepts: any[] | undefined;
    if (Array.isArray(body.customConcepts)) {
      persistedCustomConcepts = body.customConcepts;
      const conceptKey = `PAYROLL_CUSTOM_CONCEPTS_${id}`;
      const serialized = JSON.stringify(body.customConcepts);
      const existingConcept = await prisma.legalParameter.findFirst({
        where: { parameterKey: conceptKey, category: 'SYSTEM_SETTINGS' },
      });
      if (existingConcept) {
        await prisma.legalParameter.update({
          where: { id: existingConcept.id },
          data: { stringValue: serialized },
        });
      } else {
        await prisma.legalParameter.create({
          data: {
            parameterKey: conceptKey,
            category: 'SYSTEM_SETTINGS',
            name: `Conceptos Boleta ${id}`,
            numericValue: 0,
            stringValue: serialized,
            effectiveStartDate: new Date('2026-01-01'),
            referenceLaw: tenantId,
            description: 'Desglose SUNAT Tabla 22 por boleta',
          },
        });
      }
    }

    res.json({
      success: true,
      message: 'Conceptos de planilla actualizados y recalculados exitosamente.',
      data: persistedCustomConcepts ? { ...updated, customConcepts: persistedCustomConcepts } : updated,
    });
  } catch (error: any) {
    console.error('Error al actualizar conceptos de boleta:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al actualizar conceptos.' });
  }
});

// ==========================================
// 3.1. NOTIFICACIÓN Y DESPACHO DE BOLETAS (CORREO Y WHATSAPP)
// ==========================================

// POST /api/v1/tenant/payroll/periods/:id/send-bulk (Envío masivo por periodo)
payrollBenefitsRouter.post('/payroll/periods/:id/send-bulk', requireModuleAccess('payslips', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const { channel, employeeIds } = req.body;

    if (!channel || !['EMAIL', 'WHATSAPP', 'BOTH'].includes(channel)) {
      res.status(400).json({ success: false, message: 'Canal inválido. Debe ser EMAIL, WHATSAPP o BOTH.' });
      return;
    }

    const result = await notificationService.processBulkDispatch(
      tenantId,
      id,
      channel,
      employeeIds,
      resolveRequestPortalUrl(req)
    );

    res.json({
      success: true,
      message: `Despacho procesado para el periodo ${result.periodCode}.`,
      data: result,
    });
  } catch (error: any) {
    console.error('Error en despacho masivo de boletas:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al procesar despacho masivo.' });
  }
});

// POST /api/v1/tenant/payroll/details/:id/send-email (Envío individual por correo)
payrollBenefitsRouter.post('/payroll/details/:id/send-email', requireModuleAccess('payslips', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;

    const detail = await prisma.payrollDetail.findUnique({
      where: { id },
      include: {
        employee: true,
        payrollPeriod: true,
      },
    });

    if (!detail || detail.employee.tenantId !== tenantId) {
      res.status(404).json({ success: false, message: 'Boleta de pago no encontrada.' });
      return;
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { businessName: true, ruc: true },
    });

    const email = detail.employee.email?.trim();
    if (!email || !email.includes('@')) {
      res.status(400).json({ success: false, message: 'El colaborador no cuenta con un correo electrónico válido registrado.' });
      return;
    }

    const sendRes = await notificationService.sendSingleEmail(
      email,
      detail.employee.fullName,
      detail.payrollPeriod.periodCode,
      detail.grossSalary,
      detail.totalDeductions,
      detail.netSalary,
      tenant?.businessName || 'YupayCloud',
      tenant?.ruc || '20100000001',
      resolveRequestPortalUrl(req)
    );

    if (sendRes.status === 'FAILED') {
      res.status(500).json({ success: false, message: sendRes.error || 'Error al conectar con el servidor SMTP.' });
      return;
    }

    res.json({
      success: true,
      message: sendRes.status === 'SENT' ? 'Boleta enviada correctamente al correo.' : 'Boleta simulada (servidor SMTP no configurado).',
      data: sendRes,
    });
  } catch (error: any) {
    console.error('Error enviando boleta individual por correo:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al enviar correo.' });
  }
});

// GET /api/v1/tenant/payroll/details/:id/whatsapp-link (Generación de enlace directo WhatsApp)
payrollBenefitsRouter.get('/payroll/details/:id/whatsapp-link', requireModuleAccess('payslips', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;

    const detail = await prisma.payrollDetail.findUnique({
      where: { id },
      include: {
        employee: true,
        payrollPeriod: true,
      },
    });

    if (!detail || detail.employee.tenantId !== tenantId) {
      res.status(404).json({ success: false, message: 'Boleta de pago no encontrada.' });
      return;
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { businessName: true },
    });

    const rawPhone = detail.employee.phone?.trim();
    const formattedPhone = notificationService.formatWhatsAppPhone(rawPhone);

    if (!formattedPhone) {
      res.status(400).json({ success: false, message: 'El colaborador no cuenta con un teléfono celular válido registrado.' });
      return;
    }

    const whatsappUrl = notificationService.generateWhatsAppLink(
      formattedPhone,
      detail.employee.fullName,
      detail.payrollPeriod.periodCode,
      detail.netSalary,
      tenant?.businessName || 'YupayCloud',
      resolveRequestPortalUrl(req)
    );

    res.json({
      success: true,
      data: {
        phone: formattedPhone,
        whatsappUrl,
        employeeName: detail.employee.fullName,
        periodCode: detail.payrollPeriod.periodCode,
      },
    });
  } catch (error: any) {
    console.error('Error generando link de WhatsApp:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al generar enlace de WhatsApp.' });
  }
});

// ==========================================
// 3.2. CONFORMIDAD DIGITAL Y ACUSE SUNAFIL (D.S. N° 009-2011-TR / LEY N° 27269)
// ==========================================

// POST /api/v1/tenant/payroll/details/:id/acknowledge
payrollBenefitsRouter.post('/payroll/details/:id/acknowledge', requireModuleAccess('payslips', 'OWN'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const { status, comment } = req.body; // status: 'SIGNED' | 'OBSERVED'

    const detail = await prisma.payrollDetail.findUnique({
      where: { id },
      include: {
        employee: true,
        payrollPeriod: true,
      },
    });

    if (!detail || detail.employee.tenantId !== tenantId) {
      res.status(404).json({ success: false, message: 'Boleta de pago no encontrada.' });
      return;
    }

    const level = (req as any).modulePermissionLevel;
    if (level === 'OWN' && (!req.user?.employeeId || detail.employeeId !== req.user.employeeId)) {
      res.status(403).json({ success: false, message: 'Solo puedes firmar tus propias boletas de pago.' });
      return;
    }

    const clientIp = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    const cleanIp = clientIp.split(',')[0].trim();
    const now = new Date();
    
    // Generar hash digital SHA-256 (validez legal e inalterabilidad según Ley 27269)
    const rawData = `${detail.id}|${detail.employee.documentNumber}|${detail.payrollPeriod.periodCode}|${detail.netSalary}|${now.toISOString()}|${cleanIp}`;
    const signatureHash = crypto.createHash('sha256').update(rawData).digest('hex');

    // Sanitizar comentario para garantizar tipo String en Prisma
    const sanitizedComment: string = (typeof comment === 'string' && comment.trim().length > 0)
      ? comment.trim()
      : (status === 'OBSERVED' ? 'Observada por el trabajador' : 'Conformidad digital registrada sin observaciones');

    const updated = await (prisma.payrollDetail as any).update({
      where: { id },
      data: {
        signatureStatus: status === 'OBSERVED' ? 'OBSERVED' : 'SIGNED',
        signedAt: now,
        signatureIp: cleanIp,
        signatureHash,
        signatureComment: sanitizedComment,
      },
      include: {
        employee: true,
        payrollPeriod: true,
      },
    });

    res.json({
      success: true,
      message: status === 'OBSERVED' ? 'Observación de boleta registrada.' : 'Conformidad digital y acuse de boleta firmado exitosamente.',
      data: updated,
    });
  } catch (error: any) {
    console.error('Error al registrar acuse de recibo de boleta:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al registrar firma digital.' });
  }
});
