import fs from 'fs';
import path from 'path';
import { prisma } from '../../lib/prisma.js';
import { getLimaDateInfo } from '../../lib/operations-db.js';

export interface SettlementEmployee {
  id: string;
  fullName: string;
  documentType: string;
  documentNumber: string;
  position: string;
  department: string;
  regime: string;
  pensionSystem: string;
  cuspp?: string | null;
  basicSalary: number;
  hasFamilyAllowance: boolean;
  hireDate: string;
  terminationDate?: string | null;
  terminationReason?: string | null;
  bankName?: string | null;
  bankAccountNumber?: string | null;
}

export interface SettlementTenant {
  id: string;
  businessName: string;
  ruc: string;
  address?: string | null;
}

export interface EmployeeSettlement {
  id: string;
  tenantId: string;
  employeeId: string;
  employee: SettlementEmployee;
  tenant: SettlementTenant;
  terminationDate: string;
  terminationReason: string;
  notes?: string;
  servicePeriod: {
    hireDate: string;
    terminationDate: string;
    totalYears: number;
    totalMonths: number;
    totalDays: number;
    formatted: string;
  };
  remuneration: {
    basicSalary: number;
    familyAllowance: number;
    principalMonthly: number;
    sixthOfGratification: number;
    computableForCts: number;
  };
  cts: {
    periodStart: string;
    periodEnd: string;
    months: number;
    days: number;
    monthlyRate: number;
    dailyRate: number;
    computableRemuneration?: number;
    grossAmount: number;
    regimeMultiplier: number;
    netAmount: number;
  };
  gratification: {
    periodStart: string;
    periodEnd: string;
    months: number;
    monthsComputed?: number;
    monthlyRate: number;
    grossAmount: number;
    regimeMultiplier: number;
    netAmount: number;
    extraordinaryBonusRate: number;
    extraordinaryBonusAmount: number;
    totalGratificationWithBonus: number;
  };
  vacations: {
    periodStart: string;
    periodEnd: string;
    months: number;
    days: number;
    monthlyRate: number;
    dailyRate: number;
    grossAmount: number;
    regimeMultiplier: number;
    pensionRate: number;
    pensionDeduction: number;
    netAmount: number;
  };
  pendingSalary: {
    daysWorked: number;
    dailyRate: number;
    grossAmount: number;
    pensionRate: number;
    pensionDeduction: number;
    netAmount: number;
  };
  otherDeductions: {
    concept: string;
    amount: number;
  }[];
  summary: {
    totalGross: number;
    totalDeductions: number;
    netToPay: number;
    netToPayWords: string;
  };
  createdAt: string;
}

export class SettlementService {
  private static getLegacyStoragePath(tenantId: string): string | null {
    try {
      const candidates = [
        path.join(process.cwd(), 'backend', 'data', `settlements_${tenantId}.json`),
        path.join(process.cwd(), 'data', `settlements_${tenantId}.json`),
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    } catch {
      // Sin acceso a disco
    }
    return null;
  }

  private static loadLegacySettlements(tenantId: string): EmployeeSettlement[] {
    try {
      const filePath = this.getLegacyStoragePath(tenantId);
      if (!filePath) return [];
      const content = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(content);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private static async loadSettlementsFromDb(tenantId: string): Promise<EmployeeSettlement[]> {
    try {
      const rows = await prisma.legalParameter.findMany({
        where: {
          category: 'SETTLEMENT_RECORD',
          referenceLaw: tenantId,
        },
        orderBy: { updatedAt: 'desc' },
      });

      const fromDb: EmployeeSettlement[] = [];
      for (const r of rows) {
        if (r.stringValue) {
          try {
            fromDb.push(JSON.parse(r.stringValue));
          } catch {
            // Ignorar fila inválida
          }
        }
      }

      if (fromDb.length > 0) return fromDb;

      // Auto-migrar si existía archivo JSON histórico local
      const legacy = this.loadLegacySettlements(tenantId);
      if (legacy.length > 0) {
        for (const item of legacy) {
          await this.saveSettlement(item);
        }
        return legacy;
      }
      return [];
    } catch (e) {
      console.warn('Error cargando liquidaciones desde PostgreSQL, usando fallback local:', e);
      return this.loadLegacySettlements(tenantId);
    }
  }

  /**
   * Conversión legal de número a palabras en Soles peruanos
   */
  public static numberToWords(amount: number): string {
    const total = Math.round((amount || 0) * 100) / 100;
    const integerPart = Math.floor(total);
    const decimalPart = Math.round((total - integerPart) * 100);
    const centsStr = String(decimalPart).padStart(2, '0');

    if (integerPart === 0) return `CERO CON ${centsStr}/100 SOLES`;

    const units = ['', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE'];
    const teens = ['DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISÉIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE'];
    const tens = ['', 'DIEZ', 'VEINTE', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA'];
    const hundreds = ['', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS', 'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS'];

    const convertThreeDigits = (n: number): string => {
      let output = '';
      const c = Math.floor(n / 100);
      const rem = n % 100;
      const d = Math.floor(rem / 10);
      const u = rem % 10;

      if (n === 100) return 'CIEN';
      if (c > 0) output += hundreds[c] + ' ';

      if (d === 1) {
        output += teens[u];
      } else if (d === 2 && u > 0) {
        output += 'VEINTI' + units[u];
      } else {
        if (d > 0) output += tens[d];
        if (d > 0 && u > 0) output += ' Y ';
        if (d !== 1 && u > 0) output += units[u];
      }
      return output.trim();
    };

    let words = '';
    const millions = Math.floor(integerPart / 1000000);
    const thousands = Math.floor((integerPart % 1000000) / 1000);
    const underThousand = integerPart % 1000;

    if (millions === 1) words += 'UN MILLÓN ';
    else if (millions > 1) words += convertThreeDigits(millions) + ' MILLONES ';

    if (thousands === 1) words += 'MIL ';
    else if (thousands > 1) words += convertThreeDigits(thousands) + ' MIL ';

    if (underThousand > 0) words += convertThreeDigits(underThousand);

    return `${words.trim()} CON ${centsStr}/100 SOLES`;
  }

  private static parseUtcDateOnly(d: Date | string | null | undefined, fallbackIso = '2026-01-01'): Date {
    if (!d) {
      const [y, m, day] = fallbackIso.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, day));
    }
    if (d instanceof Date) {
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    }
    const str = String(d).trim();
    const ymd = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (ymd) {
      return new Date(Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])));
    }
    const dmy = str.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);
    if (dmy) {
      return new Date(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])));
    }
    const parsed = new Date(str);
    if (isNaN(parsed.getTime())) {
      const [y, m, day] = fallbackIso.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, day));
    }
    return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
  }

  public static formatDateDMY(d: Date | string): string {
    if (!d) return '';
    if (typeof d === 'string' && /^\d{2}-\d{2}-\d{4}$/.test(d)) return d;
    if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)) {
      const parts = d.slice(0, 10).split('-');
      return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    const date = typeof d === 'string' ? new Date(d) : d;
    if (isNaN(date.getTime())) return String(d);
    const day = String(date.getUTCDate()).padStart(2, '0');
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const year = date.getUTCFullYear();
    return `${day}-${month}-${year}`;
  }

  /**
   * Cálculo legal de liquidación conforme a Ley Laboral Peruana (100% determinístico en UTC)
   */
  public static calculateSettlement(params: {
    tenant: SettlementTenant;
    employee: any;
    terminationDate: string;
    terminationReason: string;
    notes?: string;
    pendingDaysWorked?: number;
    otherDeductionsAmount?: number;
    otherDeductionsReason?: string;
    deductionItems?: { concept: string; amount: number }[];
    rmv?: number;
    familyAllowanceAmount?: number;
    onpRate?: number;
    afpRates?: Record<string, { fondo?: number; seguro?: number; comision?: number }>;
    absentDaysInCtsSemester?: number;
    absentDaysInGratiSemester?: number;
    vacationsTakenDays?: number;
  }): EmployeeSettlement {
    const { tenant, employee, terminationDate, terminationReason, notes } = params;

    const hire = this.parseUtcDateOnly(employee.hireDate, '2026-01-01');
    const todayIso = getLimaDateInfo().dateStr;
    const term = this.parseUtcDateOnly(terminationDate, todayIso);

    // Validar coherencia de fechas
    const safeTerm = term.getTime() >= hire.getTime() ? term : hire;

    // 1. Cómputo exacto de tiempo de servicios (usando exclusivamente campos UTC)
    let years = safeTerm.getUTCFullYear() - hire.getUTCFullYear();
    let months = safeTerm.getUTCMonth() - hire.getUTCMonth();
    let days = safeTerm.getUTCDate() - hire.getUTCDate() + 1; // inclusivo

    if (days < 0) {
      months -= 1;
      const prevMonthLastDay = new Date(Date.UTC(safeTerm.getUTCFullYear(), safeTerm.getUTCMonth(), 0)).getUTCDate();
      days += prevMonthLastDay;
    }
    if (months < 0) {
      years -= 1;
      months += 12;
    }

    const formattedService = `${years > 0 ? years + (years === 1 ? ' año, ' : ' años, ') : ''}${months} ${months === 1 ? 'mes' : 'meses'} y ${days} ${days === 1 ? 'día' : 'días'}`;
    // Requisito legal mínimo de 1 mes completo de servicios para devengar CTS trunca (Art. 2 D. Leg. 650) y Vacaciones truncas (Art. 22 D. Leg. 713)
    const hasMinimumOneMonthService = years > 0 || months >= 1;

    // 2. Remuneración Computable (cruzada con parámetros legales vigentes + conceptos remunerativos fijos)
    const rmv = Number(params.rmv) || 1230.0;
    const basicSalary = Number(employee.basicSalary) || rmv;
    const hasFamilyAllowance = Boolean(employee.hasFamilyAllowance);
    const familyAllowanceUnit = Number(params.familyAllowanceAmount) || Math.round(rmv * 0.10 * 100) / 100;
    const familyAllowance = hasFamilyAllowance ? familyAllowanceUnit : 0.0;
    const fixedBonus = Number(employee.fixedBonus) || 0.0;
    const fixedCommission = Number(employee.fixedCommission) || 0.0;
    const principalMonthly = Math.round((basicSalary + familyAllowance + fixedBonus + fixedCommission) * 100) / 100;

    // Un sexto de la última gratificación legal efectivamente percibida en el semestre previo (Art. 18 D. Leg. 650)
    const tYear = safeTerm.getUTCFullYear();
    const tMonth = safeTerm.getUTCMonth();
    const tDay = safeTerm.getUTCDate();
    let prevGratiYear = tYear;
    let prevGratiStartMonth = 0; // 0 = Jul (Ene-Jun), 6 = Dic (Jul-Dic)
    if (tMonth >= 6 && tMonth <= 9) {
      prevGratiYear = tYear;
      prevGratiStartMonth = 0;
    } else if (tMonth >= 10) {
      if (tMonth === 11 && tDay >= 15) {
        prevGratiYear = tYear;
        prevGratiStartMonth = 6;
      } else {
        prevGratiYear = tYear;
        prevGratiStartMonth = 0;
      }
    } else {
      prevGratiYear = tYear - 1;
      prevGratiStartMonth = 6;
    }
    let priorGratiFullMonths = 0;
    for (let mOff = 0; mOff < 6; mOff++) {
      const mStart = new Date(Date.UTC(prevGratiYear, prevGratiStartMonth + mOff, 1));
      const mEnd = new Date(Date.UTC(prevGratiYear, prevGratiStartMonth + mOff + 1, 0));
      if (hire.getTime() <= mStart.getTime() && safeTerm.getTime() >= mEnd.getTime()) {
        priorGratiFullMonths += 1;
      }
    }
    const perceivedPriorGrati = priorGratiFullMonths > 0
      ? Math.round((principalMonthly * (priorGratiFullMonths / 6)) * 100) / 100
      : 0;
    const sixthOfGratification = perceivedPriorGrati > 0
      ? Math.round((perceivedPriorGrati / 6) * 100) / 100
      : 0;
    const computableForCts = Math.round((principalMonthly + sixthOfGratification) * 100) / 100;

    // Factor según Régimen Laboral
    const empReg = String(employee.regime || 'DL_728').toUpperCase();
    const isMicro = empReg === 'REMYPE_MICRO';
    const isSmall = empReg === 'REMYPE_PEQUENA' || empReg === 'REMYPE';
    const isAgrarianDaily = (empReg === 'AGRARIO_LEY_31110' || empReg.includes('AGRAR')) && employee.agrarianDailyBenefits !== false;
    const regimeMultiplierCtsGrati = (isMicro || isAgrarianDaily) ? 0 : (isSmall ? 0.50 : 1.0);
    const regimeMultiplierVac = (isMicro || isSmall) ? 0.50 : 1.0;

    // 3. CTS Trunca (D. Leg. 650)
    // Semestre 1: Mayo a Octubre. Semestre 2: Noviembre a Abril.
    const termYear = safeTerm.getUTCFullYear();
    const termMonth = safeTerm.getUTCMonth(); // 0-11
    const termDay = safeTerm.getUTCDate();

    let ctsStartYear = termYear;
    let ctsStartMonth = 4; // Mayo por defecto
    if (termMonth >= 10) {
      ctsStartMonth = 10; // 01 de Noviembre
    } else if (termMonth <= 3) {
      ctsStartMonth = 10;
      ctsStartYear -= 1; // 01 de Noviembre del año anterior
    }

    const semesterCtsStart = new Date(Date.UTC(ctsStartYear, ctsStartMonth, 1));
    const effectiveCtsStart = hire.getTime() > semesterCtsStart.getTime() ? hire : semesterCtsStart;

    let ctsMonths = 0;
    let ctsDays = 0;

    if (hasMinimumOneMonthService && safeTerm.getTime() >= effectiveCtsStart.getTime()) {
      ctsMonths = (termYear - effectiveCtsStart.getUTCFullYear()) * 12 + (termMonth - effectiveCtsStart.getUTCMonth());
      ctsDays = termDay - effectiveCtsStart.getUTCDate() + 1;
      if (ctsDays < 0) {
        ctsMonths = Math.max(0, ctsMonths - 1);
        const lastDayPrev = new Date(Date.UTC(termYear, termMonth, 0)).getUTCDate();
        ctsDays += lastDayPrev;
      }
      if (ctsDays >= 30) {
        ctsMonths += Math.floor(ctsDays / 30);
        ctsDays = ctsDays % 30;
      }
      const ctsAbs = Math.max(0, Number(params.absentDaysInCtsSemester) || 0);
      if (ctsAbs > 0) {
        const effCtsDays = Math.max(0, ctsMonths * 30 + ctsDays - ctsAbs);
        ctsMonths = Math.floor(effCtsDays / 30);
        ctsDays = effCtsDays % 30;
      }
    }

    const ctsMonthlyRate = Math.round((computableForCts / 12) * 100) / 100;
    const ctsDailyRate = Math.round((computableForCts / 360) * 10000) / 10000;
    const rawCtsGross = Math.round(((ctsMonthlyRate * ctsMonths) + (ctsDailyRate * ctsDays)) * 100) / 100;
    const ctsNetAmount = Math.round(rawCtsGross * regimeMultiplierCtsGrati * 100) / 100;

    // 4. Gratificación Trunca (Ley 27735 y D.S. 005-2002-TR)
    // Semestre 1: Enero a Junio. Semestre 2: Julio a Diciembre.
    const gratiStartMonth = termMonth >= 6 ? 6 : 0;
    const semesterGratiStart = new Date(Date.UTC(termYear, gratiStartMonth, 1));
    const effectiveGratiStart = hire.getTime() > semesterGratiStart.getTime() ? hire : semesterGratiStart;

    let gratiMonths = 0;
    if (safeTerm.getTime() >= effectiveGratiStart.getTime()) {
      gratiMonths = (termYear - effectiveGratiStart.getUTCFullYear()) * 12 + (termMonth - effectiveGratiStart.getUTCMonth());
      const lastDayTermMonth = new Date(Date.UTC(termYear, termMonth + 1, 0)).getUTCDate();
      const isEndOfMonth = termDay >= lastDayTermMonth;
      if (isEndOfMonth) {
        gratiMonths += 1;
      }
      // En Ley 27735 solo computan meses calendario completos
      if (effectiveGratiStart.getUTCDate() > 1) {
        gratiMonths = Math.max(0, gratiMonths - 1);
      }
      if (gratiMonths > 6) gratiMonths = 6;
    }

    const gratiMonthlyRate = Math.round((principalMonthly / 6) * 100) / 100;
    const gratiAbs = Math.max(0, Number(params.absentDaysInGratiSemester) || 0);
    const gratiAbsDeduction = gratiMonths > 0 ? Math.round((principalMonthly / 180) * gratiAbs * 100) / 100 : 0;
    const rawGratiGross = Math.max(0, Math.round(((gratiMonthlyRate * gratiMonths) - gratiAbsDeduction) * 100) / 100);
    const gratiNetAmount = Math.round(rawGratiGross * regimeMultiplierCtsGrati * 100) / 100;

    // Bonificación Extraordinaria Ley 30334 (9% EsSalud o 6.75% EPS)
    const isEps = employee.healthSystem === 'EPS';
    const extraordinaryBonusRate = isEps ? 0.0675 : 0.09;
    const extraordinaryBonusAmount = Math.round(gratiNetAmount * extraordinaryBonusRate * 100) / 100;
    const totalGratificationWithBonus = Math.round((gratiNetAmount + extraordinaryBonusAmount) * 100) / 100;

    // 5. Vacaciones Truncas / Vencidas Pendientes (D. Leg. 713, cruzado con días ya gozados/vendidos)
    let vacStartYear = termYear;
    if (termMonth < hire.getUTCMonth() || (termMonth === hire.getUTCMonth() && termDay < hire.getUTCDate())) {
      vacStartYear -= 1;
    }
    const lastAnniversary = new Date(Date.UTC(vacStartYear, hire.getUTCMonth(), hire.getUTCDate()));
    const effectiveVacStart = hire.getTime() > lastAnniversary.getTime() ? hire : lastAnniversary;

    let vacMonths = 0;
    let vacDays = 0;
    if (hasMinimumOneMonthService && safeTerm.getTime() >= effectiveVacStart.getTime()) {
      vacMonths = (termYear - effectiveVacStart.getUTCFullYear()) * 12 + (termMonth - effectiveVacStart.getUTCMonth());
      vacDays = termDay - effectiveVacStart.getUTCDate() + 1;
      if (vacDays < 0) {
        vacMonths = Math.max(0, vacMonths - 1);
        const lastDayPrev = new Date(Date.UTC(termYear, termMonth, 0)).getUTCDate();
        vacDays += lastDayPrev;
      }
      if (vacDays >= 30) {
        vacMonths += Math.floor(vacDays / 30);
        vacDays = vacDays % 30;
      }
      if (vacMonths > 12) vacMonths = 12;
    }

    const vacMonthlyRate = Math.round((principalMonthly / 12) * 100) / 100;
    const vacDailyRate = Math.round((principalMonthly / 360) * 10000) / 10000;
    const truncatedVacGross = Math.round(((vacMonthlyRate * vacMonths) + (vacDailyRate * vacDays)) * regimeMultiplierVac * 100) / 100;
    const vacEntitlementPerYear = (isMicro || isSmall) ? 15 : 30;
    const takenVacDays = Math.max(0, Number(params.vacationsTakenDays) || 0);
    const priorYearsEarnedDays = Math.max(0, years) * vacEntitlementPerYear;
    let rawVacGross = truncatedVacGross;
    if (params.vacationsTakenDays !== undefined) {
      const priorUnpaidDays = Math.max(0, priorYearsEarnedDays - takenVacDays);
      const excessTakenDays = Math.max(0, takenVacDays - priorYearsEarnedDays);
      const calendarDayPay = Math.round((principalMonthly / 30) * 100) / 100;
      rawVacGross = Math.max(
        0,
        Math.round((truncatedVacGross + (priorUnpaidDays * calendarDayPay) - (excessTakenDays * calendarDayPay)) * 100) / 100
      );
    }

    // Tasas previsionales exactas según sistema de pensiones y tipo de comisión (usa configuración vigente si se proporciona)
    const DEFAULT_AFP: Record<string, { fondo: number; seguro: number; comision: number }> = {
      INTEGRA: { fondo: 10.0, seguro: 1.37, comision: 1.55 },
      PRIMA: { fondo: 10.0, seguro: 1.37, comision: 1.60 },
      PROFUTURO: { fondo: 10.0, seguro: 1.37, comision: 1.69 },
      HABITAT: { fondo: 10.0, seguro: 1.37, comision: 1.47 },
    };
    const onpRate = Number(params.onpRate) || 0.13;
    const pensionSystem = String(employee.pensionSystem || 'ONP').toUpperCase();
    let pensionRate = onpRate;
    if (pensionSystem !== 'ONP') {
      const configured = params.afpRates?.[pensionSystem];
      const fallback = DEFAULT_AFP[pensionSystem] || DEFAULT_AFP.INTEGRA;
      const fondo = Number(configured?.fondo ?? fallback.fondo) / 100;
      const seguro = Number(configured?.seguro ?? fallback.seguro) / 100;
      const comisionPct = employee.afpCommissionType === 'FLUJO'
        ? Number(configured?.comision ?? fallback.comision) / 100
        : 0;
      pensionRate = Math.round((fondo + seguro + comisionPct) * 10000) / 10000;
    }

    const vacPensionDeduction = Math.round(rawVacGross * pensionRate * 100) / 100;
    const vacNetAmount = Math.round((rawVacGross - vacPensionDeduction) * 100) / 100;

    // 6. Días Laborados Pendientes de Pago en el Mes de Cese (acotados desde la fecha de ingreso si ingresó en el mismo mes)
    const termMonthStart = new Date(Date.UTC(termYear, termMonth, 1));
    const effectivePendingStart = hire.getTime() > termMonthStart.getTime() ? hire : termMonthStart;
    const defaultPendingDays = safeTerm.getTime() >= effectivePendingStart.getTime()
      ? Math.min(30, termDay - effectivePendingStart.getUTCDate() + 1)
      : 0;
    const pendingDays = params.pendingDaysWorked !== undefined
      ? params.pendingDaysWorked
      : defaultPendingDays;
    const pendingDailyRate = Math.round((principalMonthly / 30) * 100) / 100;
    const pendingGrossAmount = Math.round(pendingDailyRate * pendingDays * 100) / 100;
    const pendingPensionDeduction = Math.round(pendingGrossAmount * pensionRate * 100) / 100;
    const pendingNetAmount = Math.round((pendingGrossAmount - pendingPensionDeduction) * 100) / 100;

    // 7. Otros Descuentos (incluye adelantos y vales pendientes si vienen detallados)
    const otherDeductionsList: { concept: string; amount: number }[] = [];
    if (Array.isArray(params.deductionItems) && params.deductionItems.length > 0) {
      for (const item of params.deductionItems) {
        if ((Number(item.amount) || 0) > 0) {
          otherDeductionsList.push({
            concept: item.concept,
            amount: Math.round(Number(item.amount) * 100) / 100,
          });
        }
      }
    }
    if (params.otherDeductionsAmount && params.otherDeductionsAmount > 0 && otherDeductionsList.length === 0) {
      otherDeductionsList.push({
        concept: params.otherDeductionsReason || 'Descuentos pendientes / Adelantos y Vales',
        amount: Math.round(params.otherDeductionsAmount * 100) / 100,
      });
    }

    const otherDeductionsTotal = Math.round(otherDeductionsList.reduce((sum, d) => sum + d.amount, 0) * 100) / 100;

    // 8. Resumen y Total Neto Liquidación
    const totalGross = Math.round((ctsNetAmount + gratiNetAmount + extraordinaryBonusAmount + rawVacGross + pendingGrossAmount) * 100) / 100;
    const totalDeductions = Math.round((vacPensionDeduction + pendingPensionDeduction + otherDeductionsTotal) * 100) / 100;
    const netToPay = Math.max(0, Math.round((totalGross - totalDeductions) * 100) / 100);
    const netToPayWords = this.numberToWords(netToPay);

    return {
      id: `liq-${employee.id}-${safeTerm.getTime()}`,
      tenantId: tenant.id,
      employeeId: employee.id,
      employee: {
        id: employee.id,
        fullName: employee.fullName,
        documentType: employee.documentType || '01',
        documentNumber: employee.documentNumber,
        position: employee.position || 'Colaborador Operativo',
        department: employee.department || 'Operaciones',
        regime: employee.regime || 'DL_728',
        pensionSystem: employee.pensionSystem || 'ONP',
        cuspp: employee.cuspp,
        basicSalary,
        hasFamilyAllowance,
        hireDate: this.formatDateDMY(hire),
        terminationDate: this.formatDateDMY(safeTerm),
        terminationReason: terminationReason || '01 - Renuncia Voluntaria',
        bankName: employee.bankName || 'BBVA',
        bankAccountNumber: employee.bankAccountNumber || 'Sin cuenta registrada',
      },
      tenant: {
        id: tenant.id,
        businessName: tenant.businessName || 'PÍO RICO S.A.C.',
        ruc: tenant.ruc || '20100000001',
        address: tenant.address || 'Domicilio Fiscal Registrado en T-Registro SUNAT',
      },
      terminationDate: this.formatDateDMY(safeTerm),
      terminationReason: terminationReason || '01 - Renuncia Voluntaria',
      notes,
      servicePeriod: {
        hireDate: this.formatDateDMY(hire),
        terminationDate: this.formatDateDMY(safeTerm),
        totalYears: years,
        totalMonths: months,
        totalDays: days,
        formatted: formattedService,
      },
      remuneration: {
        basicSalary,
        familyAllowance,
        principalMonthly,
        sixthOfGratification,
        computableForCts,
      },
      cts: {
        periodStart: this.formatDateDMY(effectiveCtsStart),
        periodEnd: this.formatDateDMY(safeTerm),
        months: ctsMonths,
        days: ctsDays,
        monthlyRate: ctsMonthlyRate,
        dailyRate: ctsDailyRate,
        computableRemuneration: computableForCts,
        grossAmount: rawCtsGross,
        regimeMultiplier: regimeMultiplierCtsGrati,
        netAmount: ctsNetAmount,
      },
      gratification: {
        periodStart: this.formatDateDMY(effectiveGratiStart),
        periodEnd: this.formatDateDMY(safeTerm),
        months: gratiMonths,
        monthsComputed: gratiMonths,
        monthlyRate: gratiMonthlyRate,
        grossAmount: rawGratiGross,
        regimeMultiplier: regimeMultiplierCtsGrati,
        netAmount: gratiNetAmount,
        extraordinaryBonusRate,
        extraordinaryBonusAmount,
        totalGratificationWithBonus,
      },
      vacations: {
        periodStart: this.formatDateDMY(effectiveVacStart),
        periodEnd: this.formatDateDMY(safeTerm),
        months: vacMonths,
        days: vacDays,
        monthlyRate: vacMonthlyRate,
        dailyRate: vacDailyRate,
        grossAmount: rawVacGross,
        regimeMultiplier: regimeMultiplierVac,
        pensionRate,
        pensionDeduction: vacPensionDeduction,
        netAmount: vacNetAmount,
      },
      pendingSalary: {
        daysWorked: pendingDays,
        dailyRate: pendingDailyRate,
        grossAmount: pendingGrossAmount,
        pensionRate,
        pensionDeduction: pendingPensionDeduction,
        netAmount: pendingNetAmount,
      },
      otherDeductions: otherDeductionsList,
      summary: {
        totalGross,
        totalDeductions,
        netToPay,
        netToPayWords,
      },
      createdAt: new Date().toISOString(),
    };
  }

  /**
   * Obtiene la liquidación guardada en PostgreSQL o calcula en vivo
   */
  public static async getOrCalculate(tenantId: string, employeeId: string, employee: any, tenant: any, customParams?: any): Promise<EmployeeSettlement> {
    if (!customParams?.recalculate) {
      const list = await this.loadSettlementsFromDb(tenantId);
      const existing = list.find(s => s.employeeId === employeeId);
      if (existing) return existing;
    }

    const tDate = customParams?.terminationDate || employee.terminationDate || getLimaDateInfo().dateStr;
    const tReason = customParams?.terminationReason || employee.terminationReason || '01 - Renuncia Voluntaria';

    return this.calculateSettlement({
      tenant,
      employee,
      terminationDate: tDate,
      terminationReason: tReason,
      notes: customParams?.notes,
      pendingDaysWorked: customParams?.pendingDaysWorked,
      otherDeductionsAmount: customParams?.otherDeductionsAmount,
      otherDeductionsReason: customParams?.otherDeductionsReason,
      deductionItems: customParams?.deductionItems,
      rmv: customParams?.rmv,
      familyAllowanceAmount: customParams?.familyAllowanceAmount,
      onpRate: customParams?.onpRate,
      afpRates: customParams?.afpRates,
      absentDaysInCtsSemester: customParams?.absentDaysInCtsSemester,
      absentDaysInGratiSemester: customParams?.absentDaysInGratiSemester,
      vacationsTakenDays: customParams?.vacationsTakenDays,
    });
  }

  /**
   * Persiste la liquidación oficial del colaborador en PostgreSQL
   */
  public static async saveSettlement(settlement: EmployeeSettlement, dbClient: any = prisma): Promise<void> {
    const key = `SETTLEMENT_${settlement.tenantId}_${settlement.employeeId}`;
    const serialized = JSON.stringify(settlement);

    try {
      const existing = await dbClient.legalParameter.findFirst({
        where: { parameterKey: key, category: 'SETTLEMENT_RECORD' },
      });

      if (existing) {
        await dbClient.legalParameter.update({
          where: { id: existing.id },
          data: {
            name: `Liquidación ${settlement.employee?.fullName || settlement.employeeId}`,
            numericValue: Number(settlement.summary?.netToPay) || 0,
            stringValue: serialized,
            referenceLaw: settlement.tenantId,
            description: settlement.employeeId,
          },
        });
      } else {
        await dbClient.legalParameter.create({
          data: {
            parameterKey: key,
            category: 'SETTLEMENT_RECORD',
            name: `Liquidación ${settlement.employee?.fullName || settlement.employeeId}`,
            numericValue: Number(settlement.summary?.netToPay) || 0,
            stringValue: serialized,
            effectiveStartDate: new Date(),
            referenceLaw: settlement.tenantId,
            description: settlement.employeeId,
          },
        });
      }
    } catch (e) {
      console.error('Error al guardar liquidación en PostgreSQL:', e);
      if (dbClient !== prisma) {
        throw e;
      }
    }

    // Respaldo opcional en archivo local (ignorado en entornos serverless de solo lectura)
    try {
      const dir = path.join(process.cwd(), 'data');
      if (fs.existsSync(dir)) {
        const list = this.loadLegacySettlements(settlement.tenantId).filter(s => s.employeeId !== settlement.employeeId);
        list.unshift(settlement);
        fs.writeFileSync(path.join(dir, `settlements_${settlement.tenantId}.json`), JSON.stringify(list, null, 2), 'utf8');
      }
    } catch {
      // Silencioso en serverless
    }
  }

  /**
   * Lista todas las liquidaciones registradas en PostgreSQL para el tenant
   */
  public static async listSettlements(tenantId: string): Promise<EmployeeSettlement[]> {
    return this.loadSettlementsFromDb(tenantId);
  }
}
