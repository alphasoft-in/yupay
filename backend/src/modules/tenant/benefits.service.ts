import { prisma } from '../../lib/prisma.js';
import { TenantOperationalSettings, getPensionRatesDecimalMap } from '../../lib/system-config.js';

export type BenefitRunType = 'CTS' | 'GRATIFICATION';

export interface BenefitEmployeeRow {
  employeeId: string;
  documentNumber: string;
  fullName: string;
  position: string;
  department: string;
  regime: string;
  regimeLabel: string;
  pensionSystem: string;
  healthSystem: string;
  hireDate: string;
  bankName: string;
  bankAccountNumber: string;
  bankCci: string;
  ctsBankName?: string;
  ctsAccountNumber?: string;
  ctsCci?: string;
  missingCtsAccount?: boolean;
  basicSalary: number;
  familyAllowance: number;
  principalMonthly: number;
  sixthOfGratification: number;
  computableRemuneration: number;
  eligible: boolean;
  observation: string;
  monthsComputed: number;
  daysComputed: number;
  absentDaysDeducted: number;
  grossAmount: number;
  extraordinaryBonusRate: number;
  extraordinaryBonusAmount: number;
  netToPay: number;
}

export interface StoredBenefitRun {
  id: string;
  tenantId: string;
  type: BenefitRunType;
  periodCode: string; // CTS-2026-MAY | CTS-2026-NOV | GRAT-2026-JUL | GRAT-2026-DIC
  periodLabel: string;
  year: number;
  semester: 'MAY' | 'NOV' | 'JUL' | 'DIC';
  semesterStart: string;
  semesterEnd: string;
  legalDeadline: string;
  calculatedAt: string;
  calculatedBy: string;
  status?: 'CALCULATED' | 'CLOSED';
  closedAt?: string;
  closedBy?: string;
  totals: {
    eligibleEmployees: number;
    totalEmployees: number;
    totalBaseGross: number;
    totalExtraordinaryBonus: number;
    totalNetToPay: number;
  };
  rows: BenefitEmployeeRow[];
}

export interface VacationGrantRecord {
  id: string;
  tenantId: string;
  employeeId: string;
  documentNumber: string;
  fullName: string;
  position: string;
  regime: string;
  grantType: 'GOCE_FISICO' | 'VENTA_VACACIONES';
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  daysCount: number;
  dailyRate: number;
  grossAmount: number;
  pensionSystem: string;
  pensionRate: number;
  pensionDeduction: number;
  netToPay: number;
  essaludEmployer: number;
  notes?: string;
  createdAt: string;
  createdBy: string;
}

export interface VacationKardexRow {
  employeeId: string;
  documentNumber: string;
  fullName: string;
  position: string;
  department: string;
  regime: string;
  regimeLabel: string;
  pensionSystem: string;
  hireDate: string;
  serviceYears: number;
  serviceMonths: number;
  serviceDays: number;
  annualEntitlement: number;
  earnedFullPeriodDays: number;
  takenDays: number;
  availableDays: number;
  truncatedMonths: number;
  truncatedDaysRemainder: number;
  truncatedAccruedDays: number;
  dailyRate: number;
  pensionRate: number;
  availableGrossAmount: number;
  availableNetAmount: number;
  totalLiabilityGross: number;
  tripleRisk: boolean;
}

export class BenefitsService {
  private static writeQueues = new Map<string, Promise<unknown>>();

  private static withSettingLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
    const prev = this.writeQueues.get(lockKey) || Promise.resolve();
    const run = prev.catch(() => undefined).then(task);
    const tail = run.catch(() => undefined);
    this.writeQueues.set(lockKey, tail);
    tail.finally(() => {
      if (this.writeQueues.get(lockKey) === tail) {
        this.writeQueues.delete(lockKey);
      }
    });
    return run;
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

  private static toIsoDate(d: Date): string {
    return d.toISOString().slice(0, 10);
  }

  private static round2(val: number): number {
    return Math.round((val || 0) * 100) / 100;
  }

  private static getRegimeConfig(
    regimeRaw?: string | null,
    agrarianDailyBenefits = true
  ): {
    ctsGratiFactor: number;
    vacationsDaysPerYear: number;
    regimeLabel: string;
    isAgrarianDaily?: boolean;
  } {
    const r = String(regimeRaw || 'DL_728').toUpperCase();
    if (r === 'REMYPE_MICRO') {
      return {
        ctsGratiFactor: 0,
        vacationsDaysPerYear: 15,
        regimeLabel: 'REMYPE Microempresa',
      };
    }
    if (r === 'REMYPE_PEQUENA' || r === 'REMYPE') {
      return {
        ctsGratiFactor: 0.5,
        vacationsDaysPerYear: 15,
        regimeLabel: 'REMYPE Pequeña Empresa',
      };
    }
    if (r === 'AGRARIO_LEY_31110' || r.includes('AGRAR')) {
      return {
        ctsGratiFactor: agrarianDailyBenefits ? 0 : 1.0,
        vacationsDaysPerYear: 30,
        regimeLabel: 'Régimen Agrario (Ley N° 31110)',
        isAgrarianDaily: agrarianDailyBenefits,
      };
    }
    return {
      ctsGratiFactor: 1.0,
      vacationsDaysPerYear: 30,
      regimeLabel: 'Régimen General (D.L. 728)',
    };
  }

  private static getPensionRate(
    pensionSystemRaw: string | null | undefined,
    afpCommissionTypeRaw: string | null | undefined,
    settings: Pick<TenantOperationalSettings, 'onpPct' | 'afpRates'>
  ): number {
    const rates = getPensionRatesDecimalMap(settings);
    const system = String(pensionSystemRaw || 'ONP').toUpperCase();
    if (system === 'ONP') {
      return rates.ONP.fondo;
    }
    const afp = rates[system] || rates.INTEGRA;
    const commType = String(afpCommissionTypeRaw || 'MIXTA').toUpperCase();
    const comm = commType === 'FLUJO' ? afp.comision : 0;
    return Math.round((afp.fondo + afp.seguro + comm) * 10000) / 10000;
  }

  private static computeCalendarMonthsAndDays(start: Date, end: Date): { months: number; days: number } {
    if (end.getTime() < start.getTime()) return { months: 0, days: 0 };
    const endYear = end.getUTCFullYear();
    const endMonth = end.getUTCMonth();
    const endDay = end.getUTCDate();

    let months = (endYear - start.getUTCFullYear()) * 12 + (endMonth - start.getUTCMonth());
    let days = endDay - start.getUTCDate() + 1;

    if (days < 0) {
      months = Math.max(0, months - 1);
      const prevLastDay = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
      days += prevLastDay;
    }
    if (days >= 30) {
      months += Math.floor(days / 30);
      days = days % 30;
    }
    return { months, days };
  }

  private static async upsertSystemSettingJson(tenantId: string, key: string, name: string, payload: unknown): Promise<void> {
    const serialized = JSON.stringify(payload);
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
          name,
          numericValue: 0,
          stringValue: serialized,
          effectiveStartDate: new Date(),
          referenceLaw: tenantId,
          description: name,
        },
      });
    }
  }

  private static async readSystemSettingJson<T>(key: string, fallback: T): Promise<T> {
    try {
      const rec = await prisma.legalParameter.findFirst({
        where: { parameterKey: key, category: 'SYSTEM_SETTINGS' },
        orderBy: { updatedAt: 'desc' },
      });
      if (rec?.stringValue) {
        return JSON.parse(rec.stringValue) as T;
      }
    } catch {
      // ignore invalid JSON
    }
    return fallback;
  }

  public static async getStoredBenefitRuns(tenantId: string): Promise<StoredBenefitRun[]> {
    const key = `TENANT_BENEFIT_RUNS_${tenantId}`;
    const list = await this.readSystemSettingJson<StoredBenefitRun[]>(key, []);
    return Array.isArray(list) ? list : [];
  }

  private static async saveBenefitRun(tenantId: string, run: StoredBenefitRun): Promise<StoredBenefitRun[]> {
    const key = `TENANT_BENEFIT_RUNS_${tenantId}`;
    return this.withSettingLock(key, async () => {
      const current = await this.getStoredBenefitRuns(tenantId);
      const filtered = current.filter((r) => r.periodCode !== run.periodCode);
      const updated = [run, ...filtered].slice(0, 60);
      await this.upsertSystemSettingJson(tenantId, key, `Beneficios Sociales (${tenantId})`, updated);
      return updated;
    });
  }

  public static async getVacationRecords(tenantId: string): Promise<VacationGrantRecord[]> {
    const key = `TENANT_VACATION_RECORDS_${tenantId}`;
    const list = await this.readSystemSettingJson<VacationGrantRecord[]>(key, []);
    return Array.isArray(list) ? list : [];
  }

  private static async saveVacationRecords(tenantId: string, records: VacationGrantRecord[]): Promise<void> {
    await this.upsertSystemSettingJson(
      tenantId,
      `TENANT_VACATION_RECORDS_${tenantId}`,
      `Registro Vacacional (${tenantId})`,
      records
    );
  }

  public static async calculateAndStoreCts(params: {
    tenantId: string;
    year: number;
    semester: 'MAY' | 'NOV';
    settings: TenantOperationalSettings;
    calculatedBy: string;
  }): Promise<{ run: StoredBenefitRun; allRuns: StoredBenefitRun[] }> {
    const { tenantId, year, semester, settings, calculatedBy } = params;
    const isMay = semester === 'MAY';
    const semStart = isMay
      ? new Date(Date.UTC(year - 1, 10, 1)) // 01 Nov (year-1)
      : new Date(Date.UTC(year, 4, 1));     // 01 May (year)
    const semEnd = isMay
      ? new Date(Date.UTC(year, 3, 30, 23, 59, 59, 999))  // 30 Abr (year)
      : new Date(Date.UTC(year, 9, 31, 23, 59, 59, 999)); // 31 Oct (year)
    const semEndDateOnly = new Date(Date.UTC(semEnd.getUTCFullYear(), semEnd.getUTCMonth(), semEnd.getUTCDate()));

    const rmv = Number(settings.rmv) || 1230.0;
    const asigFamUnit = Number(settings.asigFam) || this.round2(rmv * 0.10);

    const [employees, absences, allStoredRuns] = await Promise.all([
      prisma.employee.findMany({
        where: { tenantId, status: 'ACTIVE' },
        orderBy: { fullName: 'asc' },
      }),
      prisma.attendanceRecord.findMany({
        where: {
          tenantId,
          status: 'ABSENT',
          date: { gte: semStart, lte: semEnd },
        },
        select: { employeeId: true },
      }),
      this.getStoredBenefitRuns(tenantId),
    ]);

    // Cruce automático con la última campaña de Gratificación pagada/calculada (Art. 18 D. Leg. 650)
    const prevGratiCode = isMay ? `GRAT-${year - 1}-DIC` : `GRAT-${year}-JUL`;
    const prevGratiRun = allStoredRuns.find((r) => r.periodCode === prevGratiCode);

    const absentMap = new Map<string, number>();
    for (const a of absences) {
      absentMap.set(a.employeeId, (absentMap.get(a.employeeId) || 0) + 1);
    }

    const rows: BenefitEmployeeRow[] = [];
    for (const emp of employees) {
      const hire = this.parseUtcDateOnly(emp.hireDate);
      const { ctsGratiFactor, regimeLabel, isAgrarianDaily } = this.getRegimeConfig(emp.regime, (emp as any).agrarianDailyBenefits !== false);
      const basicSalary = Number(emp.basicSalary) || rmv;
      const familyAllowance = emp.hasFamilyAllowance ? asigFamUnit : 0;
      const principalMonthly = this.round2(basicSalary + familyAllowance);
      const prevGratiRow = prevGratiRun?.rows.find((r) => r.employeeId === emp.id);
      const sixthOfGratification = ctsGratiFactor > 0
        ? (prevGratiRow && prevGratiRow.grossAmount > 0
            ? this.round2(prevGratiRow.grossAmount / 6)
            : this.round2((principalMonthly * ctsGratiFactor) / 6))
        : 0;
      const computableForGeneral = this.round2(principalMonthly + sixthOfGratification);

      if (hire.getTime() > semEndDateOnly.getTime()) {
        rows.push({
          employeeId: emp.id,
          documentNumber: emp.documentNumber,
          fullName: emp.fullName,
          position: emp.position,
          department: emp.department || 'Operaciones',
          regime: emp.regime,
          regimeLabel,
          pensionSystem: emp.pensionSystem,
          healthSystem: emp.healthSystem || 'ESSALUD',
          hireDate: this.toIsoDate(hire),
          bankName: emp.bankName || 'BCP',
          bankAccountNumber: emp.bankAccountNumber || '',
          bankCci: emp.bankCci || '',
          ctsBankName: (emp as any).ctsBankName || emp.bankName || 'BCP',
          ctsAccountNumber: (emp as any).ctsAccountNumber || '',
          ctsCci: (emp as any).ctsCci || '',
          missingCtsAccount: false,
          basicSalary,
          familyAllowance,
          principalMonthly,
          sixthOfGratification,
          computableRemuneration: computableForGeneral,
          eligible: false,
          observation: 'Ingreso posterior al semestre evaluado',
          monthsComputed: 0,
          daysComputed: 0,
          absentDaysDeducted: 0,
          grossAmount: 0,
          extraordinaryBonusRate: 0,
          extraordinaryBonusAmount: 0,
          netToPay: 0,
        });
        continue;
      }

      const effectiveStart = hire.getTime() > semStart.getTime() ? hire : semStart;
      const { months: rawMonths, days: rawDays } = this.computeCalendarMonthsAndDays(effectiveStart, semEndDateOnly);
      const absentDays = absentMap.get(emp.id) || 0;
      const rawTotalDays = Math.min(180, rawMonths * 30 + rawDays);
      const effectiveTotalDays = Math.max(0, rawTotalDays - absentDays);
      const monthsComputed = Math.floor(effectiveTotalDays / 30);
      const daysComputed = effectiveTotalDays % 30;

      // D.S. 004-97-TR Art. 3: menos de 1 mes al cierre del semestre no genera depósito aún
      let eligible = effectiveTotalDays >= 30 && ctsGratiFactor > 0;
      let observation = '';
      if (isAgrarianDaily) {
        eligible = false;
        observation = 'Incluido prorrateado en planilla/remuneración diaria (Ley N° 31110)';
      } else if (ctsGratiFactor === 0) {
        eligible = false;
        observation = 'Exonerado por Régimen REMYPE Microempresa';
      } else if (effectiveTotalDays < 30) {
        eligible = false;
        observation = 'Menor a 1 mes en el semestre (se suma al próximo depósito)';
      } else if (ctsGratiFactor === 0.5) {
        observation = absentDays > 0 ? `50% REMYPE Pequeña • -${absentDays} falta(s)` : '50% REMYPE Pequeña Empresa';
      } else {
        observation = absentDays > 0 ? `Depósito íntegro • -${absentDays} falta(s) descontadas` : 'Depósito íntegro (D. Leg. 650)';
      }

      const rawCts = eligible
        ? this.round2(((computableForGeneral / 12) * monthsComputed + (computableForGeneral / 360) * daysComputed) * ctsGratiFactor)
        : 0;
      const ctsAcc = String((emp as any).ctsAccountNumber || '').trim();
      const ctsCciVal = String((emp as any).ctsCci || '').trim();

      rows.push({
        employeeId: emp.id,
        documentNumber: emp.documentNumber,
        fullName: emp.fullName,
        position: emp.position,
        department: emp.department || 'Operaciones',
        regime: emp.regime,
        regimeLabel,
        pensionSystem: emp.pensionSystem,
        healthSystem: emp.healthSystem || 'ESSALUD',
        hireDate: this.toIsoDate(hire),
        bankName: emp.bankName || 'BCP',
        bankAccountNumber: emp.bankAccountNumber || '',
        bankCci: emp.bankCci || '',
        ctsBankName: (emp as any).ctsBankName || emp.bankName || 'BCP',
        ctsAccountNumber: ctsAcc,
        ctsCci: ctsCciVal,
        missingCtsAccount: rawCts > 0 && !ctsAcc && !ctsCciVal,
        basicSalary,
        familyAllowance,
        principalMonthly,
        sixthOfGratification,
        computableRemuneration: computableForGeneral,
        eligible,
        observation,
        monthsComputed: Math.min(6, monthsComputed),
        daysComputed: monthsComputed >= 6 ? 0 : daysComputed,
        absentDaysDeducted: absentDays,
        grossAmount: rawCts,
        extraordinaryBonusRate: 0,
        extraordinaryBonusAmount: 0,
        netToPay: rawCts,
      });
    }

    const periodCode = `CTS-${year}-${semester}`;
    const run: StoredBenefitRun = {
      id: `${periodCode}-${Date.now()}`,
      tenantId,
      type: 'CTS',
      periodCode,
      periodLabel: isMay
        ? `CTS Mayo ${year} (Semestre Nov ${year - 1} - Abr ${year})`
        : `CTS Noviembre ${year} (Semestre May ${year} - Oct ${year})`,
      year,
      semester,
      semesterStart: this.toIsoDate(semStart),
      semesterEnd: this.toIsoDate(semEndDateOnly),
      legalDeadline: isMay ? `${year}-05-15` : `${year}-11-15`,
      calculatedAt: new Date().toISOString(),
      calculatedBy,
      status: 'CALCULATED',
      totals: {
        eligibleEmployees: rows.filter((r) => r.eligible && r.netToPay > 0).length,
        totalEmployees: rows.length,
        totalBaseGross: this.round2(rows.reduce((s, r) => s + r.grossAmount, 0)),
        totalExtraordinaryBonus: 0,
        totalNetToPay: this.round2(rows.reduce((s, r) => s + r.netToPay, 0)),
      },
      rows,
    };

    const allRuns = await this.saveBenefitRun(tenantId, run);
    return { run, allRuns };
  }

  public static async syncLiveBankAccountsOnCtsRuns(tenantId: string, runs: StoredBenefitRun[]): Promise<StoredBenefitRun[]> {
    const ctsRuns = runs.filter((r) => r.type === 'CTS');
    if (ctsRuns.length === 0) return runs;
    const emps = await prisma.employee.findMany({
      where: { tenantId },
      select: { id: true, bankName: true, bankAccountNumber: true, bankCci: true, ctsBankName: true, ctsAccountNumber: true, ctsCci: true },
    });
    const empMap = new Map(emps.map((e) => [e.id, e]));
    return runs.map((run) => {
      if (run.type !== 'CTS') return run;
      const syncedRows = (run.status === 'CLOSED' ? run.rows : run.rows.filter((r) => empMap.has(r.employeeId))).map((r) => {
        const emp = empMap.get(r.employeeId);
        if (!emp) return r;
        const ctsAcc = String((emp as any).ctsAccountNumber || '').trim();
        const ctsCciVal = String((emp as any).ctsCci || '').trim();
        return {
          ...r,
          bankName: emp.bankName || r.bankName,
          bankAccountNumber: emp.bankAccountNumber || '',
          bankCci: emp.bankCci || '',
          ctsBankName: (emp as any).ctsBankName || emp.bankName || r.bankName || 'BCP',
          ctsAccountNumber: ctsAcc,
          ctsCci: ctsCciVal,
          missingCtsAccount: (r.netToPay || 0) > 0 && !ctsAcc && !ctsCciVal,
        };
      });
      if (run.status === 'CLOSED') {
        return { ...run, rows: syncedRows };
      }
      const eligibleEmployees = syncedRows.filter((r) => r.eligible && r.netToPay > 0).length;
      const totalNetToPay = this.round2(syncedRows.reduce((s, r) => s + (r.netToPay || 0), 0));
      return {
        ...run,
        totals: {
          ...run.totals,
          eligibleEmployees,
          totalEmployees: syncedRows.length,
          totalBaseGross: totalNetToPay,
          totalNetToPay,
        },
        rows: syncedRows,
      };
    });
  }

  public static async closeCtsRun(params: {
    tenantId: string;
    year: number;
    semester: 'MAY' | 'NOV';
    closedBy: string;
  }): Promise<{ ok: true; run: StoredBenefitRun; allRuns: StoredBenefitRun[] } | { ok: false; message: string; missingAccounts: any[] }> {
    const { tenantId, year, semester, closedBy } = params;
    const periodCode = `CTS-${year}-${semester}`;
    const stored = await this.getStoredBenefitRuns(tenantId);
    const synced = await this.syncLiveBankAccountsOnCtsRuns(tenantId, stored);
    const target = synced.find((r) => r.periodCode === periodCode);
    if (!target) {
      return { ok: false, message: `Primero calcula el lote ${periodCode} antes de cerrarlo.`, missingAccounts: [] };
    }

    const missing = target.rows
      .filter((r) => (r.netToPay || 0) > 0 && !String(r.ctsAccountNumber || '').trim() && !String(r.ctsCci || '').trim())
      .map((r) => ({
        employeeId: r.employeeId,
        documentNumber: r.documentNumber,
        fullName: r.fullName,
        netToPay: r.netToPay,
        ctsBankName: r.ctsBankName || r.bankName || 'BCP',
      }));

    if (missing.length > 0) {
      return {
        ok: false,
        message: `Bloqueo preventivo: ${missing.length} colaborador(es) con depósito CTS > S/ 0.00 no tienen Cuenta CTS ni CCI registrados.`,
        missingAccounts: missing,
      };
    }

    const closedRun: StoredBenefitRun = {
      ...target,
      status: 'CLOSED',
      closedAt: new Date().toISOString(),
      closedBy,
    };
    const allRuns = await this.saveBenefitRun(tenantId, closedRun);
    return { ok: true, run: closedRun, allRuns };
  }

  public static async calculateAndStoreGratification(params: {
    tenantId: string;
    year: number;
    semester: 'JUL' | 'DIC';
    settings: TenantOperationalSettings;
    calculatedBy: string;
  }): Promise<{ run: StoredBenefitRun; allRuns: StoredBenefitRun[] }> {
    const { tenantId, year, semester, settings, calculatedBy } = params;
    const isJul = semester === 'JUL';
    const startMonth = isJul ? 0 : 6; // Ene=0 o Jul=6
    const semStart = new Date(Date.UTC(year, startMonth, 1));
    const semEnd = isJul
      ? new Date(Date.UTC(year, 5, 30, 23, 59, 59, 999))  // 30 Jun
      : new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999)); // 31 Dic
    const semEndDateOnly = new Date(Date.UTC(semEnd.getUTCFullYear(), semEnd.getUTCMonth(), semEnd.getUTCDate()));

    const rmv = Number(settings.rmv) || 1230.0;
    const asigFamUnit = Number(settings.asigFam) || this.round2(rmv * 0.10);

    const [employees, absences] = await Promise.all([
      prisma.employee.findMany({
        where: { tenantId, status: 'ACTIVE' },
        orderBy: { fullName: 'asc' },
      }),
      prisma.attendanceRecord.findMany({
        where: {
          tenantId,
          status: 'ABSENT',
          date: { gte: semStart, lte: semEnd },
        },
        select: { employeeId: true },
      }),
    ]);

    const absentMap = new Map<string, number>();
    for (const a of absences) {
      absentMap.set(a.employeeId, (absentMap.get(a.employeeId) || 0) + 1);
    }

    const rows: BenefitEmployeeRow[] = [];
    for (const emp of employees) {
      const hire = this.parseUtcDateOnly(emp.hireDate);
      const { ctsGratiFactor, regimeLabel, isAgrarianDaily } = this.getRegimeConfig(emp.regime, (emp as any).agrarianDailyBenefits !== false);
      const basicSalary = Number(emp.basicSalary) || rmv;
      const familyAllowance = emp.hasFamilyAllowance ? asigFamUnit : 0;
      const principalMonthly = this.round2(basicSalary + familyAllowance);

      // Ley 27735 / D.S. 005-2002-TR: solo meses calendario completos del semestre
      let fullMonths = 0;
      for (let m = 0; m < 6; m++) {
        const monthFirstDay = new Date(Date.UTC(year, startMonth + m, 1));
        if (hire.getTime() <= monthFirstDay.getTime()) {
          fullMonths += 1;
        }
      }

      const absentDays = absentMap.get(emp.id) || 0;
      const eligible = fullMonths >= 1 && ctsGratiFactor > 0;
      const isEps = String(emp.healthSystem || 'ESSALUD').toUpperCase() === 'EPS';
      const bonusRate = isEps ? 0.0675 : 0.09;

      const grossBeforeAbsences = eligible ? ((principalMonthly * ctsGratiFactor) / 6) * fullMonths : 0;
      const dailyAbsenceDed = eligible ? ((principalMonthly * ctsGratiFactor) / 180) * absentDays : 0;
      const grossAmount = this.round2(Math.max(0, grossBeforeAbsences - dailyAbsenceDed));
      const bonusAmount = eligible ? this.round2(grossAmount * bonusRate) : 0;
      const netToPay = this.round2(grossAmount + bonusAmount);

      let observation = '';
      if (isAgrarianDaily) {
        observation = 'Incluido prorrateado en planilla/remuneración diaria (Ley N° 31110)';
      } else if (ctsGratiFactor === 0) {
        observation = 'Exonerado por Régimen REMYPE Microempresa';
      } else if (fullMonths < 1) {
        observation = 'Sin mes calendario completo en el semestre';
      } else if (ctsGratiFactor === 0.5) {
        observation = `50% REMYPE Pequeña + Bono ${isEps ? '6.75%' : '9%'}${absentDays > 0 ? ` • -${absentDays} falta(s)` : ''}`;
      } else {
        observation = `Ley 27735 + Bono Ext. ${isEps ? '6.75% EPS' : '9% EsSalud'}${absentDays > 0 ? ` • -${absentDays} falta(s)` : ''}`;
      }

      rows.push({
        employeeId: emp.id,
        documentNumber: emp.documentNumber,
        fullName: emp.fullName,
        position: emp.position,
        department: emp.department || 'Operaciones',
        regime: emp.regime,
        regimeLabel,
        pensionSystem: emp.pensionSystem,
        healthSystem: emp.healthSystem || 'ESSALUD',
        hireDate: this.toIsoDate(hire),
        bankName: emp.bankName || 'BCP',
        bankAccountNumber: emp.bankAccountNumber || '',
        bankCci: emp.bankCci || '',
        basicSalary,
        familyAllowance,
        principalMonthly,
        sixthOfGratification: 0,
        computableRemuneration: principalMonthly,
        eligible,
        observation,
        monthsComputed: fullMonths,
        daysComputed: 0,
        absentDaysDeducted: absentDays,
        grossAmount,
        extraordinaryBonusRate: bonusRate,
        extraordinaryBonusAmount: bonusAmount,
        netToPay,
      });
    }

    const periodCode = `GRAT-${year}-${semester}`;
    const run: StoredBenefitRun = {
      id: `${periodCode}-${Date.now()}`,
      tenantId,
      type: 'GRATIFICATION',
      periodCode,
      periodLabel: isJul
        ? `Gratificación Fiestas Patrias Julio ${year} (Ene - Jun ${year})`
        : `Gratificación Navidad Diciembre ${year} (Jul - Dic ${year})`,
      year,
      semester,
      semesterStart: this.toIsoDate(semStart),
      semesterEnd: this.toIsoDate(semEndDateOnly),
      legalDeadline: isJul ? `${year}-07-15` : `${year}-12-15`,
      calculatedAt: new Date().toISOString(),
      calculatedBy,
      status: 'CALCULATED',
      totals: {
        eligibleEmployees: rows.filter((r) => r.eligible && r.netToPay > 0).length,
        totalEmployees: rows.length,
        totalBaseGross: this.round2(rows.reduce((s, r) => s + r.grossAmount, 0)),
        totalExtraordinaryBonus: this.round2(rows.reduce((s, r) => s + r.extraordinaryBonusAmount, 0)),
        totalNetToPay: this.round2(rows.reduce((s, r) => s + r.netToPay, 0)),
      },
      rows,
    };

    const allRuns = await this.saveBenefitRun(tenantId, run);
    return { run, allRuns };
  }

  public static async computeVacationsSummary(
    tenantId: string,
    settings: TenantOperationalSettings
  ): Promise<{ kardex: VacationKardexRow[]; records: VacationGrantRecord[] }> {
    const rmv = Number(settings.rmv) || 1230.0;
    const asigFamUnit = Number(settings.asigFam) || this.round2(rmv * 0.10);

    // Fecha actual en hora Lima (UTC-5)
    const limaNow = new Date(Date.now() - 5 * 60 * 60 * 1000);
    const todayUtc = new Date(Date.UTC(limaNow.getUTCFullYear(), limaNow.getUTCMonth(), limaNow.getUTCDate()));

    const [employees, records, vacAttendances] = await Promise.all([
      prisma.employee.findMany({
        where: { tenantId, status: 'ACTIVE' },
        orderBy: { fullName: 'asc' },
      }),
      this.getVacationRecords(tenantId),
      prisma.attendanceRecord.findMany({
        where: { tenantId, status: 'VACATION' },
        select: { employeeId: true, date: true },
      }),
    ]);

    const kardex: VacationKardexRow[] = employees.map((emp) => {
      const hire = this.parseUtcDateOnly(emp.hireDate);
      const { vacationsDaysPerYear, regimeLabel } = this.getRegimeConfig(emp.regime);
      const basicSalary = Number(emp.basicSalary) || rmv;
      const familyAllowance = emp.hasFamilyAllowance ? asigFamUnit : 0;
      const principalMonthly = this.round2(basicSalary + familyAllowance);
      const dailyRate = this.round2(principalMonthly / 30);
      const pensionRate = this.getPensionRate(emp.pensionSystem, emp.afpCommissionType, settings);

      // Años completos de servicio + meses/días truncos desde último aniversario
      let years = todayUtc.getUTCFullYear() - hire.getUTCFullYear();
      let months = todayUtc.getUTCMonth() - hire.getUTCMonth();
      let days = todayUtc.getUTCDate() - hire.getUTCDate() + 1;
      if (days < 0) {
        months -= 1;
        const prevLast = new Date(Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), 0)).getUTCDate();
        days += prevLast;
      }
      if (months < 0) {
        years -= 1;
        months += 12;
      }
      if (days >= 30) {
        months += Math.floor(days / 30);
        days = days % 30;
      }
      if (months >= 12) {
        years += Math.floor(months / 12);
        months = months % 12;
      }
      if (years < 0) {
        years = 0;
        months = 0;
        days = 0;
      }

      const earnedFullPeriodDays = years * vacationsDaysPerYear;
      const empRecords = records.filter((r) => r.employeeId === emp.id);
      const recordedTakenDays = empRecords.reduce((s, r) => s + Number(r.daysCount || 0), 0);

      // Sumar días VACATION marcados en asistencia que no caigan dentro de un rango ya registrado
      const extraAttVacDays = vacAttendances.filter((a) => {
        if (a.employeeId !== emp.id) return false;
        const iso = a.date.toISOString().slice(0, 10);
        return !empRecords.some((r) => iso >= r.startDate && iso <= r.endDate);
      }).length;

      const takenDays = recordedTakenDays + extraAttVacDays;
      const availableDays = Math.max(0, earnedFullPeriodDays - takenDays);

      const truncatedAccruedDays = Math.round((((months * 30 + days) / 360) * vacationsDaysPerYear) * 100) / 100;
      const availableGrossAmount = this.round2(availableDays * dailyRate);
      const availableNetAmount = this.round2(availableGrossAmount * (1 - pensionRate));
      const totalLiabilityGross = this.round2((availableDays + truncatedAccruedDays) * dailyRate);

      return {
        employeeId: emp.id,
        documentNumber: emp.documentNumber,
        fullName: emp.fullName,
        position: emp.position,
        department: emp.department || 'Operaciones',
        regime: emp.regime,
        regimeLabel,
        pensionSystem: emp.pensionSystem,
        hireDate: this.toIsoDate(hire),
        serviceYears: years,
        serviceMonths: months,
        serviceDays: days,
        annualEntitlement: vacationsDaysPerYear,
        earnedFullPeriodDays,
        takenDays,
        availableDays,
        truncatedMonths: months,
        truncatedDaysRemainder: days,
        truncatedAccruedDays,
        dailyRate,
        pensionRate,
        availableGrossAmount,
        availableNetAmount,
        totalLiabilityGross,
        tripleRisk: availableDays > vacationsDaysPerYear,
      };
    });

    return { kardex, records };
  }

  public static async registerVacationGrant(params: {
    tenantId: string;
    employeeId: string;
    grantType: 'GOCE_FISICO' | 'VENTA_VACACIONES';
    startDate: string;
    endDate: string;
    daysCount?: number;
    notes?: string;
    settings: TenantOperationalSettings;
    createdBy: string;
  }): Promise<{ record: VacationGrantRecord; summary: { kardex: VacationKardexRow[]; records: VacationGrantRecord[] } }> {
    const { tenantId, employeeId, grantType, startDate, endDate, notes, settings, createdBy } = params;
    const emp = await prisma.employee.findFirst({
      where: { id: employeeId, tenantId, status: 'ACTIVE' },
    });
    if (!emp) {
      throw new Error('Colaborador activo no encontrado.');
    }

    const sDate = this.parseUtcDateOnly(startDate);
    const eDate = this.parseUtcDateOnly(endDate || startDate);
    if (eDate.getTime() < sDate.getTime()) {
      throw new Error('La fecha de término no puede ser menor a la fecha de inicio.');
    }

    const computedDays = Math.floor((eDate.getTime() - sDate.getTime()) / (24 * 60 * 60 * 1000)) + 1;
    const daysCount = params.daysCount && params.daysCount > 0 ? Math.round(params.daysCount) : computedDays;
    if (daysCount < 1 || daysCount > 30) {
      throw new Error('La cantidad de días debe estar entre 1 y 30.');
    }

    const { vacationsDaysPerYear } = this.getRegimeConfig(emp.regime);
    const maxSaleDays = vacationsDaysPerYear === 15 ? 7 : 15;
    if (grantType === 'VENTA_VACACIONES' && daysCount > maxSaleDays) {
      throw new Error(`Por ley solo se puede vender hasta ${maxSaleDays} días en este régimen laboral.`);
    }

    const rmv = Number(settings.rmv) || 1230.0;
    const asigFamUnit = Number(settings.asigFam) || this.round2(rmv * 0.10);
    const essaludPct = Number(settings.essaludPct) || 9.0;

    const basicSalary = Number(emp.basicSalary) || rmv;
    const principalMonthly = this.round2(basicSalary + (emp.hasFamilyAllowance ? asigFamUnit : 0));
    const dailyRate = this.round2(principalMonthly / 30);
    const grossAmount = this.round2(dailyRate * daysCount);
    const pensionRate = this.getPensionRate(emp.pensionSystem, emp.afpCommissionType, settings);
    const pensionDeduction = this.round2(grossAmount * pensionRate);
    const netToPay = this.round2(grossAmount - pensionDeduction);
    const essaludEmployer = this.round2(Math.max(grossAmount, rmv * (daysCount / 30)) * (essaludPct / 100));

    const record: VacationGrantRecord = {
      id: `vac_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      tenantId,
      employeeId: emp.id,
      documentNumber: emp.documentNumber,
      fullName: emp.fullName,
      position: emp.position,
      regime: emp.regime,
      grantType,
      startDate: this.toIsoDate(sDate),
      endDate: this.toIsoDate(eDate),
      daysCount,
      dailyRate,
      grossAmount,
      pensionSystem: emp.pensionSystem,
      pensionRate,
      pensionDeduction,
      netToPay,
      essaludEmployer,
      notes: notes?.trim() || '',
      createdAt: new Date().toISOString(),
      createdBy,
    };

    const vacKey = `TENANT_VACATION_RECORDS_${tenantId}`;
    await this.withSettingLock(vacKey, async () => {
      const existing = await this.getVacationRecords(tenantId);
      const next = [record, ...existing];
      await this.saveVacationRecords(tenantId, next);
    });

    // Cruce real Vacaciones -> Asistencia: marcar los días de goce físico como 'VACATION' si no tienen marcación reloj
    if (grantType === 'GOCE_FISICO') {
      const curr = new Date(sDate.getTime());
      while (curr.getTime() <= eDate.getTime()) {
        const utcDay = new Date(Date.UTC(curr.getUTCFullYear(), curr.getUTCMonth(), curr.getUTCDate()));
        const existingAtt = await prisma.attendanceRecord.findUnique({
          where: { employeeId_date: { employeeId: emp.id, date: utcDay } },
        }).catch(() => null);
        if (!existingAtt) {
          await prisma.attendanceRecord.create({
            data: {
              tenantId,
              employeeId: emp.id,
              date: utcDay,
              status: 'VACATION',
              deviceSource: 'MANUAL',
              notes: notes?.trim() || `Vacaciones programadas D. Leg. 713 (${createdBy})`,
            },
          }).catch(() => {});
        } else if (!existingAtt.checkIn && !existingAtt.checkOut && existingAtt.status !== 'VACATION') {
          await prisma.attendanceRecord.update({
            where: { id: existingAtt.id },
            data: {
              status: 'VACATION',
              deviceSource: 'MANUAL',
              notes: notes?.trim() || existingAtt.notes || `Vacaciones programadas D. Leg. 713 (${createdBy})`,
            },
          }).catch(() => {});
        }
        curr.setUTCDate(curr.getUTCDate() + 1);
      }
    }

    const summary = await this.computeVacationsSummary(tenantId, settings);
    return { record, summary };
  }

  public static async deleteVacationGrant(
    tenantId: string,
    recordId: string,
    settings: TenantOperationalSettings
  ): Promise<{ kardex: VacationKardexRow[]; records: VacationGrantRecord[] }> {
    const vacKey = `TENANT_VACATION_RECORDS_${tenantId}`;
    const target = await this.withSettingLock(vacKey, async () => {
      const existing = await this.getVacationRecords(tenantId);
      const found = existing.find((r) => r.id === recordId);
      const filtered = existing.filter((r) => r.id !== recordId);
      await this.saveVacationRecords(tenantId, filtered);
      return found;
    });

    // Revertir los días 'VACATION' generados automáticamente si no tienen marcación biométrica
    if (target && target.grantType === 'GOCE_FISICO') {
      const sDate = this.parseUtcDateOnly(target.startDate);
      const eDate = this.parseUtcDateOnly(target.endDate);
      await prisma.attendanceRecord.deleteMany({
        where: {
          tenantId,
          employeeId: target.employeeId,
          status: 'VACATION',
          checkIn: null,
          checkOut: null,
          date: { gte: sDate, lte: eDate },
        },
      }).catch(() => {});
    }

    return this.computeVacationsSummary(tenantId, settings);
  }

  public static async getEmployeeSettlementCrossData(
    tenantId: string,
    employeeId: string,
    terminationDateIso: string
  ): Promise<{
    absentDaysInCtsSemester: number;
    absentDaysInGratiSemester: number;
    vacationsTakenDays: number;
  }> {
    const term = this.parseUtcDateOnly(terminationDateIso);
    const termYear = term.getUTCFullYear();
    const termMonth = term.getUTCMonth();

    let ctsStartYear = termYear;
    let ctsStartMonth = 4;
    if (termMonth >= 10) {
      ctsStartMonth = 10;
    } else if (termMonth <= 3) {
      ctsStartMonth = 10;
      ctsStartYear -= 1;
    }
    const ctsSemStart = new Date(Date.UTC(ctsStartYear, ctsStartMonth, 1));
    const gratiSemStart = new Date(Date.UTC(termYear, termMonth >= 6 ? 6 : 0, 1));
    const termEnd = new Date(Date.UTC(termYear, termMonth, term.getUTCDate(), 23, 59, 59, 999));

    const [ctsAbs, gratiAbs, vacRecords, vacAttendances] = await Promise.all([
      prisma.attendanceRecord.count({
        where: { tenantId, employeeId, status: 'ABSENT', date: { gte: ctsSemStart, lte: termEnd } },
      }),
      prisma.attendanceRecord.count({
        where: { tenantId, employeeId, status: 'ABSENT', date: { gte: gratiSemStart, lte: termEnd } },
      }),
      this.getVacationRecords(tenantId),
      prisma.attendanceRecord.findMany({
        where: { tenantId, employeeId, status: 'VACATION', date: { lte: termEnd } },
        select: { date: true },
      }),
    ]);

    const empRecords = vacRecords.filter((r) => r.employeeId === employeeId);
    const recordedDays = empRecords.reduce((s, r) => s + Number(r.daysCount || 0), 0);
    const extraAttVac = vacAttendances.filter((a) => {
      const iso = a.date.toISOString().slice(0, 10);
      return !empRecords.some((r) => iso >= r.startDate && iso <= r.endDate);
    }).length;

    return {
      absentDaysInCtsSemester: ctsAbs,
      absentDaysInGratiSemester: gratiAbs,
      vacationsTakenDays: recordedDays + extraAttVac,
    };
  }
}
