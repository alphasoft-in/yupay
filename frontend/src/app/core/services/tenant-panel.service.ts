import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { AuthService, getApiBaseUrl } from './auth.service';

export interface TenantUser {
  id: string;
  email: string;
  fullName: string;
  role: 'TENANT_ADMIN' | 'HR_MANAGER' | 'PAYROLL_ANALYST' | 'ATTENDANCE_SUPERVISOR' | 'EMPLOYEE' | 'SUPER_ADMIN';
  isActive: boolean;
  userType?: 'SYSTEM' | 'COLLABORATOR';
  documentNumber?: string | null;
  position?: string | null;
  lastLoginAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface Employee {
  id: string;
  tenantId: string;
  documentType: string;
  documentNumber: string;
  firstName: string;
  paternalSurname: string;
  maternalSurname: string;
  fullName: string;
  birthDate?: string;
  gender?: string;
  address?: string;
  ubigeo?: string;
  email?: string;
  phone?: string;
  hasFamilyAllowance: boolean;
  regime: string;
  position: string;
  department?: string;
  contractType: string;
  contractEndDate?: string | null;
  hireDate: string;
  terminationDate?: string;
  terminationReason?: string;
  basicSalary: number;
  fixedBonus?: number;
  fixedCommission?: number;
  mobilityAllowance?: number;
  agrarianDailyBenefits?: boolean;
  status: string;
  pensionSystem: string;
  cuspp?: string;
  afpCommissionType?: string;
  healthSystem: string;
  hasLifeInsurance: boolean;
  hasSctr?: boolean;
  bankName?: string;
  bankAccountNumber?: string;
  bankCci?: string;
  ctsBankName?: string;
  ctsAccountNumber?: string;
  ctsCci?: string;
  priorIncome5th?: number;
  priorTaxWithheld5th?: number;
  photoUrl?: string;
  biometricEnrolled?: boolean;
  biometricEnrolledAt?: string;
  createdAt: string;
}

export interface PayrollPeriod {
  id: string;
  tenantId: string;
  periodCode: string;
  year: number;
  month: number;
  status: string;
  totalGrossSalary: number;
  totalDeductions: number;
  totalNetSalary: number;
  totalEssaludEmployer: number;
  totalEmployeesProcessed: number;
  createdAt: string;
}

export interface SendPayslipResult {
  detailId: string;
  employeeId: string;
  fullName: string;
  documentNumber: string;
  email: string | null;
  phone: string | null;
  emailStatus: 'SENT' | 'SIMULATED' | 'FAILED' | 'SKIPPED_NO_EMAIL';
  emailError?: string;
  whatsappStatus: 'READY' | 'SKIPPED_NO_PHONE';
  whatsappUrl?: string;
}

export interface BulkDispatchResponse {
  periodCode: string;
  totalEmployees: number;
  sentEmailCount: number;
  failedEmailCount: number;
  readyWhatsAppCount: number;
  results: SendPayslipResult[];
}

export interface PayrollDetail {
  id: string;
  payrollPeriodId: string;
  payrollPeriod?: { id: string; periodCode: string; [key: string]: any };
  employeeId: string;
  daysWorked: number;
  daysUnworked?: number;
  daysSubsidized?: number;
  normalHours?: string;
  realHours?: string;
  holidayOvertimeStr?: string;
  basicSalary: number;
  familyAllowance: number;
  overtimeHours25?: number;
  overtimeAmount25?: number;
  overtimeHours35?: number;
  overtimeAmount35?: number;
  bonuses?: number;
  commissions?: number;
  mobilityAllowance?: number;
  agrarianBeta?: number;
  agrarianBenefits?: number;
  nonRemunerativeTotal?: number;
  grossSalary: number;
  onpDeduction: number;
  afpFundDeduction: number;
  afpInsuranceDeduction: number;
  afpCommissionDeduction: number;
  totalPensionDeduction: number;
  incomeTax5thCategory: number;
  absenceDeduction?: number;
  tardinessDeduction?: number;
  tardinessMinutes?: number;
  earlyLeaveMinutes?: number;
  advancesDeduction?: number;
  valesDeduction?: number;
  otherDeductions?: number;
  totalDeductions: number;
  netSalary: number;
  essaludContribution: number;
  epsContribution?: number;
  sctrContribution?: number;
  vidaLeyContribution?: number;
  insurableRemuneration?: number;
  signatureStatus?: 'PENDING' | 'SIGNED' | 'OBSERVED';
  signedAt?: string;
  signatureIp?: string;
  signatureHash?: string;
  signatureComment?: string;
  employee?: Employee;
}

export interface TenantDashboardData {
  tenant: {
    id: string;
    ruc: string;
    businessName: string;
    tradeName?: string;
    plan: string;
    maxEmployees: number;
  };
  metrics: {
    totalEmployees: number;
    activeEmployees: number;
    onLeaveEmployees: number;
    quotaUsedPercentage: number;
    quotaRemaining: number;
    estimatedMonthlyPayroll: number;
    estimatedEssalud: number;
    estimatedTotalLaborCost: number;
    attendancesToday: number;
    pendingAdvancesCount?: number;
    pendingAdvancesAmount?: number;
    pendingValesCount?: number;
    pendingValesAmount?: number;
    criticalWarehouseCount?: number;
    latestPeriod?: {
      code: string;
      status: string;
      totalNet: number;
    };
  };
}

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
    grossAmount: number;
    regimeMultiplier: number;
    netAmount: number;
  };
  gratification: {
    periodStart: string;
    periodEnd: string;
    months: number;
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
  type: 'CTS' | 'GRATIFICATION';
  periodCode: string;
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
  startDate: string;
  endDate: string;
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

export interface ChickenChicharronBreakdown {
  wholeStore: number;
  wholeDelivery: number;
  offerStore: number;
  offerDelivery: number;
  halfStore: number;
  halfDelivery: number;
  quarterStore: number;
  quarterDelivery: number;
}

export interface ControlRecord {
  id: string;
  category: 'parrillas' | 'cocina' | 'bar';
  date: string;
  productName: string;
  shift: 'DAY' | 'NIGHT';
  initialStock: number;
  production: number;
  totalStock: number;
  finalStock: number;
  realConsumption: number;
  salesStore: number;
  salesDelivery: number;
  totalSales: number;
  salesAmount: number;
  physicalLoss?: number;
  difference: number;
  salesBreakdown?: ChickenChicharronBreakdown;
  notes?: string;
  supervisor?: string;
  createdAt: string;
}

export interface ControlItemRow {
  id: string;
  name: string;
  unit: string;

  // Turno Día
  dayInitial: number;
  dayProduction: number;
  dayFinal: number;
  daySalesStore: number;
  daySalesDelivery: number;
  dayStoreAmount: number;

  // Turno Noche
  nightInitial: number;
  nightProduction: number;
  nightFinal: number;
  nightSalesStore: number;
  nightSalesDelivery: number;
  nightStoreAmount: number;
}

// Modelos del Módulo de Almacén e Inventario
export interface WarehouseItem {
  id: string;
  code: string;
  name: string;
  category: 'carnes' | 'verduras' | 'abarrotes' | 'bebidas' | 'descartables' | 'limpieza';
  unit: string;
  currentStock: number;
  minStock: number;
  idealStock: number;
  unitCost: number;
  lastSupplier: string;
  status: 'OPTIMO' | 'POR_AGOTAR' | 'CRITICO';
  updatedAt: string;
}

export interface WarehouseMovement {
  id: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  category: string;
  type: 'ENTRADA' | 'SALIDA_PARRILLAS' | 'SALIDA_COCINA' | 'SALIDA_BAR' | 'MERMA' | 'AJUSTE';
  date: string;
  quantity: number;
  unit: string;
  unitCost: number;
  totalCost: number;
  documentNumber: string;
  destinationOrSupplier: string;
  responsible: string;
  notes?: string;
}

export interface WarehouseSupplier {
  id: string;
  ruc: string;
  name: string;
  category: string;
  phone: string;
  contactName: string;
  email: string;
  address: string;
  leadTimeDays: number;
  status: 'ACTIVO' | 'INACTIVO';
}

export interface AttendanceRecord {
  id: string;
  tenantId: string;
  employeeId: string;
  date: string;
  checkIn?: string;              // 1ra marcación: Ingreso
  lunchOut?: string;             // 2da marcación: Salida a Refrigerio
  expectedLunchReturn?: string;  // Hora límite esperada de retorno (+30 min)
  lunchReturn?: string;          // 3ra marcación: Vuelta de Refrigerio
  checkOut?: string;             // 4ta marcación: Salida de la jornada
  lunchDurationMinutes?: number; // Minutos tomados de refrigerio
  lunchExcessMinutes?: number;   // Minutos de exceso sobre los 30 min reglamentarios
  lateMinutes: number;
  earlyLeaveMinutes?: number;    // Minutos de salida temprana antes del fin de jornada
  effectiveHours?: number;       // Horas laboradas efectivas
  overtimeHours: number;         // Horas extras en jornada ordinaria
  holidayOvertimeHours?: number; // Horas extras en descansos / días festivos (DSO)
  notes?: string;                // Justificación u observaciones del biométrico
  status: 'PRESENT' | 'LATE' | 'ABSENT' | 'EXCUSED' | 'HOLIDAY' | 'VACATION';
  deviceSource: string;
  createdAt: string;
  employee?: {
    id: string;
    fullName: string;
    documentNumber: string;
    position: string;
    department?: string;
    status: string;
  };
}

export interface WorkShift {
  id: string;
  code: string;
  name: string;
  startTime?: string;
  endTime?: string;
  isSplitShift?: boolean;
  startTime2?: string;
  endTime2?: string;
  hours: string;
  durationHours: number;
  nightHours?: number;
  crossesMidnight?: boolean;
  type: string;
  surchargePct: number;
  toleranceMinutes?: number;
  breakMinutes?: number;
  description: string;
  isDefault?: boolean;
}

export interface WeeklyScheduleDayHeader {
  date: string;
  dayOfWeek: number;
  label: string;
  shortLabel: string;
  shortDate: string;
}

export interface WeeklyScheduleCell {
  date: string;
  dayOfWeek: number;
  shiftId: string;
  shiftCode: string;
  shiftName: string;
  hours: string;
  type: string;
  isRestDay: boolean;
  source: 'SPECIFIC_DATE' | 'WEEKLY_TEMPLATE' | 'DEFAULT';
  grossHours: number;
  netHours: number;
  nightHours: number;
}

export interface EmployeeWeeklyScheduleRow {
  employee: {
    id: string;
    fullName: string;
    documentNumber: string;
    position: string;
    department?: string;
  };
  days: WeeklyScheduleCell[];
  totalWorkDays: number;
  totalGrossHours: number;
  totalNetHours: number;
  totalNightHours: number;
  overLimit48h: boolean;
}

export interface WeeklyScheduleResponse {
  success: boolean;
  data: {
    weekStart: string;
    weekEnd: string;
    days: WeeklyScheduleDayHeader[];
    shifts: WorkShift[];
    employeesSchedule: EmployeeWeeklyScheduleRow[];
  };
}

export interface ShiftRosterItem {
  employee: Employee;
  shift: WorkShift;
  restDay: string;
  rotationCycle: string;
}

export interface ShiftsResponse {
  success: boolean;
  data: {
    shifts: WorkShift[];
    restDays: string[];
    roster: ShiftRosterItem[];
  };
}

export interface AttendanceResponse {
  success: boolean;
  data: {
    tenant?: {
      id: string;
      ruc: string;
      businessName: string;
      tradeName?: string | null;
    };
    retentionPolicyYears?: number;
    records: AttendanceRecord[];
    metrics: {
      totalRecords: number;
      devicesConnected: number;
      deviceLabel: string;
      deviceLocation: string;
      punctualityRate: number;
      totalLateCount: number;
      totalEarlyLeaveCount?: number;
      totalEarlyLeaveMinutes?: number;
      totalAbsentCount?: number;
      overtimeHours: number;
      holidayOvertimeHours?: number;
      effectiveHours?: number;
      workeraConnected: boolean;
      workeraCompanyId: string;
      workeraLastSync: string | null;
    };
    statistics?: any[] | null;
    shiftsMatrix?: any[] | null;
    exceptions?: any[] | null;
    daysHeader?: number[] | null;
    daysNameHeader?: string[] | null;
  };
}

export interface KioskAuthorizedDevice {
  id: string;
  name: string;
  deviceModel?: string;
  detectedModel?: string;
  hardwareSerial?: string;
  deviceId: string;
  fingerprintHash: string;
  platformLabel: string;
  status: 'ACTIVE' | 'REVOKED';
  isConnected?: boolean;
  isOnlineNow?: boolean;
  lastSeenSeconds?: number | null;
  nonce: string;
  boundAt: string;
  lastSeenAt: string;
  disconnectedAt?: string;
  lastIp?: string;
}

export interface KioskPendingEnrollment {
  nonce: string;
  shortCode?: string;
  name: string;
  deviceModel?: string;
  hardwareSerial?: string;
  createdAt: string;
  expiresAt: string;
}

@Injectable({
  providedIn: 'root',
})
export class TenantPanelService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private apiUrl = `${getApiBaseUrl()}/tenant`;

  private hashStringHex(input: string, seed = 0x811c9dc5): string {
    let h1 = seed >>> 0;
    let h2 = (seed ^ 0x9e3779b9) >>> 0;
    for (let i = 0; i < input.length; i++) {
      const c = input.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= c + (i & 255);
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  private readPersistentValue(key: string): string {
    if (typeof window === 'undefined') return '';
    try {
      const ls = localStorage.getItem(key);
      if (ls && ls.trim()) return ls.trim();
    } catch {}
    try {
      if (typeof document !== 'undefined' && document.cookie) {
        const prefix = `${key}=`;
        const part = document.cookie.split('; ').find((c) => c.startsWith(prefix));
        if (part) {
          const decoded = decodeURIComponent(part.slice(prefix.length)).trim();
          if (decoded) {
            try { localStorage.setItem(key, decoded); } catch {}
            return decoded;
          }
        }
      }
    } catch {}
    return '';
  }

  private openKioskVaultDb(): Promise<IDBDatabase | null> {
    if (typeof window === 'undefined' || !('indexedDB' in window)) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const req = window.indexedDB.open('piorico_kiosk_vault', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.createObjectStore('kv');
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async writeKioskVaultKey(key: string, value: string | null): Promise<void> {
    const db = await this.openKioskVaultDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction('kv', 'readwrite');
        const store = tx.objectStore('kv');
        if (value === null) store.delete(key);
        else store.put(value, key);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); resolve(); };
      } catch {
        resolve();
      }
    });
  }

  private async readKioskVaultKey(key: string): Promise<string> {
    const db = await this.openKioskVaultDb();
    if (!db) return '';
    return new Promise<string>((resolve) => {
      try {
        const tx = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').get(key);
        req.onsuccess = () => {
          const val = typeof req.result === 'string' ? req.result.trim() : '';
          db.close();
          resolve(val);
        };
        req.onerror = () => { db.close(); resolve(''); };
      } catch {
        resolve('');
      }
    });
  }

  async restoreKioskPersistenceFromIndexedDb(): Promise<void> {
    const keys = [
      'piorico_kiosk_terminal_token',
      'piorico_kiosk_device_id',
      'piorico_kiosk_hw_model',
      'piorico_kiosk_tenant_cache',
      'piorico_kiosk_live_cache',
    ];
    for (const key of keys) {
      const current = this.readPersistentValue(key);
      if (current) {
        void this.writeKioskVaultKey(key, current);
      } else {
        const stored = await this.readKioskVaultKey(key);
        if (stored) {
          this.savePersistentKioskValue(key, stored);
        }
      }
    }
    await this.detectAndCacheKioskHardwareModel();
  }

  private extractModelFromUserAgent(): string {
    if (typeof navigator === 'undefined') return '';
    const ua = navigator.userAgent || '';
    const androidMatch = ua.match(/Android\s+[^;]+;\s*([^;)]+?)\s*(?:Build\/|\))/i);
    if (androidMatch?.[1]) {
      const candidate = androidMatch[1].trim();
      if (candidate && candidate !== 'K' && candidate.length >= 2) {
        return candidate.slice(0, 80);
      }
    }
    if (/iPad/i.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)) return 'Apple iPad';
    if (/iPhone/i.test(ua)) return 'Apple iPhone';
    if (/Windows/i.test(ua)) return 'PC Windows';
    if (/Macintosh/i.test(ua)) return 'Mac';
    return '';
  }

  async detectAndCacheKioskHardwareModel(): Promise<string> {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return '';
    const cached = this.readPersistentValue('piorico_kiosk_hw_model');
    if (cached && cached !== 'K') return cached;

    try {
      const uaData = (navigator as any).userAgentData;
      if (uaData && typeof uaData.getHighEntropyValues === 'function') {
        const vals = await uaData.getHighEntropyValues(['model']);
        const rawModel = String(vals?.model || '').trim().slice(0, 80);
        if (rawModel && rawModel !== 'K') {
          this.savePersistentKioskValue('piorico_kiosk_hw_model', rawModel);
          return rawModel;
        }
      }
    } catch {}

    const uaFallback = this.extractModelFromUserAgent();
    if (uaFallback) {
      this.savePersistentKioskValue('piorico_kiosk_hw_model', uaFallback);
      return uaFallback;
    }
    return '';
  }

  getCachedKioskHardwareModel(): string {
    const cached = this.readPersistentValue('piorico_kiosk_hw_model');
    if (cached && cached !== 'K') return cached;
    return this.extractModelFromUserAgent();
  }

  savePersistentKioskValue(key: string, value: string): void {
    if (typeof window === 'undefined') return;
    try { localStorage.setItem(key, value); } catch {}
    try {
      if (typeof document !== 'undefined') {
        const secure = window.location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `${key}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
      }
    } catch {}
    void this.writeKioskVaultKey(key, value);
  }

  removePersistentKioskValue(key: string): void {
    if (typeof window === 'undefined') return;
    try { localStorage.removeItem(key); } catch {}
    try {
      if (typeof document !== 'undefined') {
        document.cookie = `${key}=; Path=/; Max-Age=0; SameSite=Lax`;
      }
    } catch {}
    void this.writeKioskVaultKey(key, null);
  }

  getStoredKioskTerminalToken(): string {
    return this.readPersistentValue('piorico_kiosk_terminal_token');
  }

  getLocalKioskDeviceIdentity(): {
    deviceId: string;
    fingerprintHash: string;
    legacyFingerprintHash: string;
    platformLabel: string;
    deviceModel: string;
  } {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      return { deviceId: '', fingerprintHash: '', legacyFingerprintHash: '', platformLabel: 'Desconocido', deviceModel: '' };
    }
    let deviceId = this.readPersistentValue('piorico_kiosk_device_id');
    if (!deviceId || deviceId.length < 12) {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        deviceId = crypto.randomUUID();
      } else {
        deviceId = `ksk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
      }
    }
    this.savePersistentKioskValue('piorico_kiosk_device_id', deviceId);

    const ua = navigator.userAgent || '';
    const isIpadTouch = navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
    const osFamily = /Android/i.test(ua)
      ? 'Android'
      : (/iPhone|iPad|iPod/i.test(ua) || isIpadTouch)
        ? 'iOS'
        : /Windows/i.test(ua)
          ? 'Windows'
          : /Mac/i.test(ua)
            ? 'macOS'
            : /Linux/i.test(ua)
              ? 'Linux'
              : 'Otro';

    const sw = typeof screen !== 'undefined' ? screen.width : 0;
    const sh = typeof screen !== 'undefined' ? screen.height : 0;
    const minDim = Math.min(sw, sh);
    const maxDim = Math.max(sw, sh);
    const dpr = Math.round((window.devicePixelRatio || 1) * 100);
    const cores = navigator.hardwareConcurrency || 0;
    const touch = navigator.maxTouchPoints || 0;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';

    // Huella V2 estable (inmune a rotación, zoom del navegador o modo PWA/ventana en Android)
    const stableSignature = `${osFamily}|${navigator.platform || ''}|cpu:${cores}|touch:${touch}|tz:${tz}`;
    const fingerprintHash =
      this.hashStringHex(stableSignature, 0x811c9dc5) +
      this.hashStringHex(stableSignature.split('').reverse().join(''), 0xdeadbeef);

    // Huella legada para migración transparente de equipos vinculados previamente
    const legacySignature = `${osFamily}|${navigator.platform || ''}|${minDim}x${maxDim}|dpr:${dpr}|cpu:${cores}|touch:${touch}|tz:${tz}`;
    const legacyFingerprintHash =
      this.hashStringHex(legacySignature, 0x811c9dc5) +
      this.hashStringHex(legacySignature.split('').reverse().join(''), 0xdeadbeef);

    const platformLabel = `${osFamily} - ${minDim}x${maxDim}`.replace(/[^\x20-\x7E]/g, '');
    const deviceModel = this.getCachedKioskHardwareModel().replace(/[^\x20-\x7E]/g, '').slice(0, 80);

    return { deviceId, fingerprintHash, legacyFingerprintHash, platformLabel, deviceModel };
  }

  private buildKioskIdentityHeaderMap(): Record<string, string> {
    const identity = this.getLocalKioskDeviceIdentity();
    const map: Record<string, string> = {};
    if (identity.deviceId) map['X-Kiosk-Device-Id'] = identity.deviceId;
    if (identity.fingerprintHash) map['X-Kiosk-Device-Fingerprint'] = identity.fingerprintHash;
    if (identity.legacyFingerprintHash) map['X-Kiosk-Device-Fingerprint-Legacy'] = identity.legacyFingerprintHash;
    if (identity.platformLabel) map['X-Kiosk-Device-Platform'] = identity.platformLabel;
    if (identity.deviceModel) map['X-Kiosk-Device-Model'] = identity.deviceModel;
    return map;
  }

  private getHeaders(tenantId: string): HttpHeaders {
    let token = this.auth.token();
    let usingKioskToken = false;
    const storedKioskToken = this.getStoredKioskTerminalToken();
    if (!token && storedKioskToken) {
      token = storedKioskToken;
      usingKioskToken = true;
    } else if (
      typeof window !== 'undefined' &&
      (window.location.pathname.startsWith('/kiosko') ||
        new URLSearchParams(window.location.search).has('enroll') ||
        new URLSearchParams(window.location.search).has('k')) &&
      storedKioskToken
    ) {
      token = storedKioskToken;
      usingKioskToken = true;
    }

    const headers: Record<string, string> = {};
    if (tenantId) headers['X-Tenant-Id'] = tenantId;
    if (token) headers['Authorization'] = `Bearer ${token}`;

    if (usingKioskToken) {
      Object.assign(headers, this.buildKioskIdentityHeaderMap());
    }
    return new HttpHeaders(headers);
  }

  getKioskDevices(tenantId: string): Observable<{
    success: boolean;
    data: {
      devices: KioskAuthorizedDevice[];
      pendingCount: number;
      pendingEnrollments?: KioskPendingEnrollment[];
      exitPin: string;
    };
  }> {
    return this.http.get<any>(`${this.apiUrl}/kiosk/devices`, {
      headers: this.getHeaders(tenantId),
    });
  }

  getKioskProvisioningLink(
    tenantId: string,
    payload: { deviceName?: string; deviceModel?: string; hardwareSerial?: string; requireHardwareSpecs?: boolean } = {}
  ): Observable<{
    success: boolean;
    data: {
      tenantId: string;
      kioskToken: string;
      nonce?: string;
      shortCode?: string;
      activationPath: string;
      exitPin: string;
      deviceName: string;
      deviceModel?: string | null;
      hardwareSerial: string | null;
      devices: KioskAuthorizedDevice[];
      pendingCount: number;
      pendingEnrollments?: KioskPendingEnrollment[];
    };
  }> {
    return this.http.post<any>(`${this.apiUrl}/kiosk/provisioning-link`, payload, {
      headers: this.getHeaders(tenantId),
    });
  }

  activateKioskShortCode(code: string): Observable<{
    success: boolean;
    data: { tenantId: string; kioskToken: string; mode: string; resolvedDeviceId?: string };
  }> {
    const headers = new HttpHeaders(this.buildKioskIdentityHeaderMap());
    return this.http.post<any>(`${this.apiUrl}/kiosk/activate-code`, { code }, { headers });
  }

  autoReconnectKioskDevice(tenantId = ''): Observable<{
    success: boolean;
    data: { tenantId: string; kioskToken: string; resolvedDeviceId: string };
  }> {
    const headers = new HttpHeaders(this.buildKioskIdentityHeaderMap());
    return this.http.post<any>(`${this.apiUrl}/kiosk/auto-reconnect`, { tenantId }, { headers });
  }

  reconnectKioskDevice(
    tenantId: string,
    deviceId: string,
    adoptCurrentDevice = false
  ): Observable<{
    success: boolean;
    message: string;
    data: {
      tenantId: string;
      device: KioskAuthorizedDevice;
      kioskToken: string;
      activationPath: string;
      exitPin: string;
      devices: KioskAuthorizedDevice[];
    };
  }> {
    let headers = this.getHeaders(tenantId);
    for (const [k, v] of Object.entries(this.buildKioskIdentityHeaderMap())) {
      headers = headers.set(k, v);
    }
    return this.http.post<any>(
      `${this.apiUrl}/kiosk/devices/${encodeURIComponent(deviceId)}/reconnect-link`,
      { adoptCurrentDevice },
      { headers }
    );
  }

  disconnectKioskDevice(
    tenantId: string,
    deviceId: string
  ): Observable<{ success: boolean; message: string; data: { devices: KioskAuthorizedDevice[] } }> {
    return this.http.post<any>(`${this.apiUrl}/kiosk/devices/${encodeURIComponent(deviceId)}/disconnect`, {}, {
      headers: this.getHeaders(tenantId),
    });
  }

  deletePendingKioskEnrollment(
    tenantId: string,
    nonce: string
  ): Observable<{
    success: boolean;
    message: string;
    data: { pendingCount: number; pendingEnrollments: KioskPendingEnrollment[] };
  }> {
    return this.http.delete<any>(`${this.apiUrl}/kiosk/pending/${encodeURIComponent(nonce)}`, {
      headers: this.getHeaders(tenantId),
    });
  }

  updateKioskDevice(
    tenantId: string,
    deviceId: string,
    payload: { status?: 'ACTIVE' | 'REVOKED'; name?: string; deviceModel?: string; hardwareSerial?: string }
  ): Observable<{ success: boolean; message: string; data: { devices: KioskAuthorizedDevice[] } }> {
    return this.http.patch<any>(`${this.apiUrl}/kiosk/devices/${encodeURIComponent(deviceId)}`, payload, {
      headers: this.getHeaders(tenantId),
    });
  }

  deleteKioskDevice(
    tenantId: string,
    deviceId: string
  ): Observable<{ success: boolean; message: string; data: { devices: KioskAuthorizedDevice[] } }> {
    return this.http.delete<any>(`${this.apiUrl}/kiosk/devices/${encodeURIComponent(deviceId)}`, {
      headers: this.getHeaders(tenantId),
    });
  }

  verifyKioskTerminal(tenantId = ''): Observable<{
    success: boolean;
    data: {
      valid: boolean;
      mode: string;
      tenantId: string;
      businessName: string;
      tradeName: string | null;
      deviceSerialCode?: string | null;
      deviceName?: string | null;
      hardwareSerial?: string | null;
      resolvedDeviceId?: string | null;
      liveData?: {
        employees: Array<{ id: string; fullName: string; documentNumber: string; position: string; department?: string; birthDate?: string | null; photoUrl?: string; biometricEnrolled?: boolean; enrolledAt?: string | null }>;
        recentPunches: Array<{ employeeName: string; documentNumber: string; step: string; time: string; status: 'on_time' | 'late' | 'break' | 'checkout'; statusLabel: string }>;
        shifts: Array<{ id: string; code: string; name: string; hours: string; isSplitShift: boolean; toleranceMinutes: number; breakMinutes: number; type: string }>;
        kioskRules: { toleranceMinutes: number; lunchMinutes: number; lunchGraceMinutes: number };
        summary: { totalActiveEmployees: number; markedTodayCount: number; totalEventsToday: number };
      };
    };
  }> {
    return this.http.get<any>(`${this.apiUrl}/kiosk/verify`, {
      headers: this.getHeaders(tenantId),
    });
  }

  getKioskLiveData(tenantId = '', includePhotos = true): Observable<{
    success: boolean;
    data: {
      photosIncluded?: boolean;
      employees: Array<{ id: string; fullName: string; documentNumber: string; position: string; department?: string; birthDate?: string | null; photoUrl?: string; biometricEnrolled?: boolean; enrolledAt?: string | null }>;
      recentPunches: Array<{ employeeName: string; documentNumber: string; step: string; time: string; status: 'on_time' | 'late' | 'break' | 'checkout'; statusLabel: string }>;
      shifts: Array<{ id: string; code: string; name: string; hours: string; isSplitShift: boolean; toleranceMinutes: number; breakMinutes: number; type: string }>;
      kioskRules: { toleranceMinutes: number; lunchMinutes: number; lunchGraceMinutes: number };
      summary: { totalActiveEmployees: number; markedTodayCount: number; totalEventsToday: number };
    };
  }> {
    const query = includePhotos ? '' : '?lite=1';
    return this.http.get<any>(`${this.apiUrl}/kiosk/live-data${query}`, {
      headers: this.getHeaders(tenantId),
    });
  }

  unlockKioskPin(tenantId: string, pin: string): Observable<{ success: boolean; valid: boolean; message: string }> {
    return this.http.post<any>(`${this.apiUrl}/kiosk/unlock`, { pin }, {
      headers: this.getHeaders(tenantId),
    });
  }

  getDashboard(tenantId: string): Observable<{ success: boolean; data: TenantDashboardData }> {
    return this.http.get<{ success: boolean; data: TenantDashboardData }>(`${this.apiUrl}/dashboard`, {
      headers: this.getHeaders(tenantId),
    });
  }

  getEmployees(tenantId: string, search?: string, status?: string): Observable<{ success: boolean; data: Employee[] }> {
    let url = `${this.apiUrl}/employees`;
    const params: string[] = [];
    if (search) params.push(`search=${encodeURIComponent(search)}`);
    if (status && status !== 'ALL') params.push(`status=${encodeURIComponent(status)}`);
    if (params.length > 0) url += `?${params.join('&')}`;

    return this.http.get<{ success: boolean; data: Employee[] }>(url, {
      headers: this.getHeaders(tenantId),
    });
  }

  createEmployee(tenantId: string, data: Partial<Employee>): Observable<{ success: boolean; message: string; data: Employee }> {
    return this.http.post<{ success: boolean; message: string; data: Employee }>(`${this.apiUrl}/employees`, data, {
      headers: this.getHeaders(tenantId),
    });
  }

  updateEmployee(tenantId: string, id: string, data: Partial<Employee>): Observable<{ success: boolean; message: string; data: Employee }> {
    return this.http.put<{ success: boolean; message: string; data: Employee }>(`${this.apiUrl}/employees/${id}`, data, {
      headers: this.getHeaders(tenantId),
    });
  }

  saveEmployeeBiometric(
    tenantId: string,
    id: string,
    photoDataUrl: string
  ): Observable<{ success: boolean; message: string; data: { employeeId: string; photoUrl: string; biometricEnrolled: boolean; biometricEnrolledAt: string } }> {
    return this.http.put<any>(`${this.apiUrl}/employees/${id}/biometric`, { photoDataUrl }, {
      headers: this.getHeaders(tenantId),
    });
  }

  deleteEmployeeBiometric(
    tenantId: string,
    id: string
  ): Observable<{ success: boolean; message: string; data: { employeeId: string; biometricEnrolled: boolean } }> {
    return this.http.delete<any>(`${this.apiUrl}/employees/${id}/biometric`, {
      headers: this.getHeaders(tenantId),
    });
  }

  terminateEmployee(tenantId: string, id: string, data: { terminationDate: string; terminationReason: string; notes?: string; pendingDaysWorked?: number; applyPendingDeductions?: boolean }): Observable<{ success: boolean; message: string; data: Employee; settlement?: EmployeeSettlement }> {
    return this.http.post<{ success: boolean; message: string; data: Employee; settlement?: EmployeeSettlement }>(`${this.apiUrl}/employees/${id}/terminate`, data, {
      headers: this.getHeaders(tenantId),
    });
  }

  getEmployeeSettlement(
    tenantId: string,
    id: string,
    params?: {
      terminationDate?: string;
      terminationReason?: string;
      pendingDaysWorked?: number;
      otherDeductionsAmount?: number;
      recalculate?: boolean;
    }
  ): Observable<{ success: boolean; data: EmployeeSettlement }> {
    let query = '';
    if (params) {
      const qp = new URLSearchParams();
      if (params.terminationDate) qp.append('terminationDate', params.terminationDate);
      if (params.terminationReason) qp.append('terminationReason', params.terminationReason);
      if (params.pendingDaysWorked !== undefined) qp.append('pendingDaysWorked', String(params.pendingDaysWorked));
      if (params.otherDeductionsAmount !== undefined) qp.append('otherDeductionsAmount', String(params.otherDeductionsAmount));
      if (params.recalculate) qp.append('recalculate', 'true');
      const str = qp.toString();
      if (str) query = `?${str}`;
    }
    return this.http.get<{ success: boolean; data: EmployeeSettlement }>(
      `${this.apiUrl}/employees/${id}/settlement${query}`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  saveEmployeeSettlement(
    tenantId: string,
    id: string,
    data: any
  ): Observable<{ success: boolean; message: string; data: EmployeeSettlement }> {
    return this.http.post<{ success: boolean; message: string; data: EmployeeSettlement }>(
      `${this.apiUrl}/employees/${id}/settlement`,
      data,
      { headers: this.getHeaders(tenantId) }
    );
  }

  reactivateEmployee(tenantId: string, id: string): Observable<{ success: boolean; message: string; data: Employee }> {
    return this.http.post<{ success: boolean; message: string; data: Employee }>(`${this.apiUrl}/employees/${id}/reactivate`, {}, {
      headers: this.getHeaders(tenantId),
    });
  }

  deleteEmployee(tenantId: string, id: string): Observable<{ success: boolean; message: string }> {
    return this.http.delete<{ success: boolean; message: string }>(`${this.apiUrl}/employees/${id}`, {
      headers: this.getHeaders(tenantId),
    });
  }

  getPayrollPeriods(tenantId: string): Observable<{ success: boolean; data: PayrollPeriod[] }> {
    return this.http.get<{ success: boolean; data: PayrollPeriod[] }>(`${this.apiUrl}/payroll/periods`, {
      headers: this.getHeaders(tenantId),
    });
  }

  calculatePayroll(tenantId: string, periodCode: string): Observable<{ success: boolean; message: string; data: PayrollPeriod }> {
    return this.http.post<{ success: boolean; message: string; data: PayrollPeriod }>(
      `${this.apiUrl}/payroll/calculate`,
      { periodCode },
      { headers: this.getHeaders(tenantId) }
    );
  }

  getBenefitsSummary(tenantId: string): Observable<{
    success: boolean;
    data: {
      ctsRuns: StoredBenefitRun[];
      gratificationRuns: StoredBenefitRun[];
      vacationKardex: VacationKardexRow[];
      vacationRecords: VacationGrantRecord[];
    };
  }> {
    return this.http.get<any>(`${this.apiUrl}/benefits/summary`, {
      headers: this.getHeaders(tenantId),
    });
  }

  calculateCtsBenefit(
    tenantId: string,
    payload: { year: number; semester: 'MAY' | 'NOV' }
  ): Observable<{ success: boolean; message: string; data: { run: StoredBenefitRun; ctsRuns: StoredBenefitRun[] } }> {
    return this.http.post<any>(`${this.apiUrl}/benefits/cts/calculate`, payload, {
      headers: this.getHeaders(tenantId),
    });
  }

  closeCtsBenefit(
    tenantId: string,
    payload: { year: number; semester: 'MAY' | 'NOV' }
  ): Observable<{ success: boolean; message: string; data: { run: StoredBenefitRun; ctsRuns: StoredBenefitRun[] } }> {
    return this.http.post<any>(`${this.apiUrl}/benefits/cts/close`, payload, {
      headers: this.getHeaders(tenantId),
    });
  }

  calculateGratificationBenefit(
    tenantId: string,
    payload: { year: number; semester: 'JUL' | 'DIC' }
  ): Observable<{ success: boolean; message: string; data: { run: StoredBenefitRun; gratificationRuns: StoredBenefitRun[] } }> {
    return this.http.post<any>(`${this.apiUrl}/benefits/gratification/calculate`, payload, {
      headers: this.getHeaders(tenantId),
    });
  }

  registerVacationGrant(
    tenantId: string,
    payload: {
      employeeId: string;
      grantType: 'GOCE_FISICO' | 'VENTA_VACACIONES';
      startDate: string;
      endDate: string;
      daysCount?: number;
      notes?: string;
    }
  ): Observable<{
    success: boolean;
    message: string;
    data: { record: VacationGrantRecord; vacationKardex: VacationKardexRow[]; vacationRecords: VacationGrantRecord[] };
  }> {
    return this.http.post<any>(`${this.apiUrl}/benefits/vacations/register`, payload, {
      headers: this.getHeaders(tenantId),
    });
  }

  deleteVacationGrant(
    tenantId: string,
    recordId: string
  ): Observable<{
    success: boolean;
    message: string;
    data: { vacationKardex: VacationKardexRow[]; vacationRecords: VacationGrantRecord[] };
  }> {
    return this.http.delete<any>(`${this.apiUrl}/benefits/vacations/${encodeURIComponent(recordId)}`, {
      headers: this.getHeaders(tenantId),
    });
  }

  getPayrollDetails(tenantId: string, periodId: string): Observable<{ success: boolean; data: PayrollDetail[] }> {
    return this.http.get<{ success: boolean; data: PayrollDetail[] }>(
      `${this.apiUrl}/payroll/periods/${periodId}/details`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  getMonthlyPlameConsolidated(tenantId: string, year: number, month: number): Observable<{ success: boolean; data: any[]; periodsCount: number; periods: string[] }> {
    return this.http.get<{ success: boolean; data: any[]; periodsCount: number; periods: string[] }>(
      `${this.apiUrl}/payroll/monthly-plame-consolidated?year=${year}&month=${month}`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  sendBulkPayslips(
    tenantId: string,
    periodId: string,
    channel: 'EMAIL' | 'WHATSAPP' | 'BOTH',
    employeeIds?: string[]
  ): Observable<{ success: boolean; message: string; data: BulkDispatchResponse }> {
    return this.http.post<{ success: boolean; message: string; data: BulkDispatchResponse }>(
      `${this.apiUrl}/payroll/periods/${periodId}/send-bulk`,
      { channel, employeeIds },
      { headers: this.getHeaders(tenantId) }
    );
  }

  sendSinglePayslipEmail(
    tenantId: string,
    detailId: string
  ): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/payroll/details/${detailId}/send-email`,
      {},
      { headers: this.getHeaders(tenantId) }
    );
  }

  getSinglePayslipWhatsAppLink(
    tenantId: string,
    detailId: string
  ): Observable<{ success: boolean; data: { phone: string; whatsappUrl: string; employeeName: string; periodCode: string } }> {
    return this.http.get<{ success: boolean; data: { phone: string; whatsappUrl: string; employeeName: string; periodCode: string } }>(
      `${this.apiUrl}/payroll/details/${detailId}/whatsapp-link`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  acknowledgePayslip(
    tenantId: string,
    detailId: string,
    status: 'SIGNED' | 'OBSERVED',
    comment?: string
  ): Observable<{ success: boolean; message: string; data: PayrollDetail }> {
    const cleanComment = typeof comment === 'string' ? comment : undefined;
    return this.http.post<{ success: boolean; message: string; data: PayrollDetail }>(
      `${this.apiUrl}/payroll/details/${detailId}/acknowledge`,
      { status, comment: cleanComment },
      { headers: this.getHeaders(tenantId) }
    );
  }

  updatePayrollDetail(
    tenantId: string,
    detailId: string,
    data: Partial<PayrollDetail>
  ): Observable<{ success: boolean; message: string; data: PayrollDetail }> {
    return this.http.put<{ success: boolean; message: string; data: PayrollDetail }>(
      `${this.apiUrl}/payroll/details/${detailId}`,
      data,
      { headers: this.getHeaders(tenantId) }
    );
  }

  getAttendance(tenantId: string, range?: { from?: string; to?: string }): Observable<AttendanceResponse> {
    const params = new URLSearchParams();
    if (range?.from) params.set('from', range.from);
    if (range?.to) params.set('to', range.to);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<AttendanceResponse>(`${this.apiUrl}/attendance${qs}`, {
      headers: this.getHeaders(tenantId),
    });
  }

  correctAttendanceRecord(
    tenantId: string,
    recordId: string,
    payload: {
      checkInTime?: string | null;
      lunchOutTime?: string | null;
      lunchReturnTime?: string | null;
      checkOutTime?: string | null;
      status?: string;
      reason: string;
      managerPassword: string;
    }
  ): Observable<{ success: boolean; message: string; data: AttendanceRecord }> {
    return this.http.patch<any>(`${this.apiUrl}/attendance/${encodeURIComponent(recordId)}/correct`, payload, {
      headers: this.getHeaders(tenantId),
    });
  }

  getAttendanceAuditLogs(tenantId: string): Observable<{ success: boolean; data: any[] }> {
    return this.http.get<{ success: boolean; data: any[] }>(`${this.apiUrl}/attendance/audit-logs`, {
      headers: this.getHeaders(tenantId),
    });
  }

  getAuditLogs(
    tenantId: string,
    filters?: {
      resource?: string;
      userEmail?: string;
      from?: string;
      to?: string;
      q?: string;
      limit?: number;
    }
  ): Observable<{ success: boolean; data: { logs: any[]; totalCount: number; distinctUsers: string[]; distinctResources: string[] } }> {
    const params = new URLSearchParams();
    if (filters?.resource && filters.resource !== 'ALL') params.set('resource', filters.resource);
    if (filters?.userEmail && filters.userEmail !== 'ALL') params.set('userEmail', filters.userEmail);
    if (filters?.from) params.set('from', filters.from);
    if (filters?.to) params.set('to', filters.to);
    if (filters?.q) params.set('q', filters.q);
    if (filters?.limit) params.set('limit', String(filters.limit));
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any>(`${this.apiUrl}/audit-logs${qs}`, {
      headers: this.getHeaders(tenantId),
    });
  }

  autoDetectAbsences(tenantId: string, date: string): Observable<{ success: boolean; message: string; data: { date: string; createdCount: number } }> {
    return this.http.post<any>(`${this.apiUrl}/attendance/auto-detect-absences`, { date }, {
      headers: this.getHeaders(tenantId),
    });
  }

  exportBackup(tenantId: string): Observable<{ success: boolean; data: any }> {
    return this.http.get<{ success: boolean; data: any }>(
      `${this.apiUrl}/backup/export`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  getAllControlRecords(tenantId: string): Observable<{ success: boolean; data: ControlRecord[] }> {
    return this.http.get<{ success: boolean; data: ControlRecord[] }>(
      `${this.apiUrl}/control-records`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  getControlData(tenantId: string, category: string, date: string): Observable<{ success: boolean; date: string; category: string; data: any; warehouseDispatches?: any[]; warehouseUpdatedAt?: string }> {
    return this.http.get<{ success: boolean; date: string; category: string; data: any; warehouseDispatches?: any[]; warehouseUpdatedAt?: string }>(
      `${this.apiUrl}/control/${category}?date=${date}`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  saveControlData(tenantId: string, category: string, payload: { date: string; items: any[]; notes?: string; supervisor?: string }): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/control/${category}/save`,
      payload,
      { headers: this.getHeaders(tenantId) }
    );
  }

  testBiometricConnection(tenantId: string, data: { type: string; ip?: string; port?: number; password?: string }): Observable<{ success: boolean; connected: boolean; message: string; isUsb?: boolean }> {
    return this.http.post<{ success: boolean; connected: boolean; message: string; isUsb?: boolean }>(
      `${this.apiUrl}/attendance/biometric/test-connection`,
      data,
      { headers: this.getHeaders(tenantId) }
    );
  }

  saveWorkeraConfig(tenantId: string, data: { workeraToken: string; workeraCompanyId?: string }): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/attendance/workera/config`,
      data,
      { headers: this.getHeaders(tenantId) }
    );
  }

  syncWorkera(tenantId: string): Observable<{ success: boolean; message: string; syncedCount: number; lastSync: string }> {
    return this.http.post<{ success: boolean; message: string; syncedCount: number; lastSync: string }>(
      `${this.apiUrl}/attendance/workera/sync`,
      {},
      { headers: this.getHeaders(tenantId) }
    );
  }

  importWorkeraRecords(tenantId: string, records: any[], autoCreateEmployees: boolean = true, extraData?: { statistics?: any[]; shiftsMatrix?: any[]; exceptions?: any[]; daysHeader?: number[]; daysNameHeader?: string[] }): Observable<{ success: boolean; message: string; processedCount: number; createdEmployeesCount?: number; ignoredCount: number }> {
    return this.http.post<{ success: boolean; message: string; processedCount: number; createdEmployeesCount?: number; ignoredCount: number }>(
      `${this.apiUrl}/attendance/workera/import`,
      { records, autoCreateEmployees, ...(extraData || {}) },
      { headers: this.getHeaders(tenantId) }
    );
  }

  punchAttendance(tenantId: string, data: { employeeId?: string; documentNumber?: string; punchTime?: string; device?: string; managerPassword?: string; justification?: string }): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/attendance/punch`,
      data,
      { headers: this.getHeaders(tenantId) }
    );
  }

  getShifts(tenantId: string): Observable<ShiftsResponse> {
    return this.http.get<ShiftsResponse>(`${this.apiUrl}/attendance/shifts`, {
      headers: this.getHeaders(tenantId),
    });
  }

  assignShift(tenantId: string, data: { employeeId: string; shiftId: string; restDay: string; rotationCycle?: string }): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/attendance/shifts/assign`,
      data,
      { headers: this.getHeaders(tenantId) }
    );
  }

  saveShift(tenantId: string, shift: Partial<WorkShift>): Observable<{ success: boolean; message: string; data: WorkShift }> {
    return this.http.post<{ success: boolean; message: string; data: WorkShift }>(
      `${this.apiUrl}/attendance/shifts/save`,
      shift,
      { headers: this.getHeaders(tenantId) }
    );
  }

  deleteShift(tenantId: string, shiftId: string): Observable<{ success: boolean; message: string }> {
    return this.http.delete<{ success: boolean; message: string }>(
      `${this.apiUrl}/attendance/shifts/${shiftId}`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  resetShifts(tenantId: string): Observable<{ success: boolean; message: string; data: WorkShift[] }> {
    return this.http.post<{ success: boolean; message: string; data: WorkShift[] }>(
      `${this.apiUrl}/attendance/shifts/reset`,
      {},
      { headers: this.getHeaders(tenantId) }
    );
  }

  getWeeklySchedule(tenantId: string, weekStart?: string): Observable<WeeklyScheduleResponse> {
    const query = weekStart ? `?weekStart=${encodeURIComponent(weekStart)}` : '';
    return this.http.get<WeeklyScheduleResponse>(`${this.apiUrl}/attendance/weekly-schedule${query}`, {
      headers: this.getHeaders(tenantId),
    });
  }

  saveWeeklySchedule(
    tenantId: string,
    payload: {
      weekStart: string;
      mode: 'WEEK_ONLY' | 'WEEK_AND_TEMPLATE';
      entries: Array<{
        employeeId: string;
        days: Array<{ date: string; dayOfWeek: number; shiftId: string; isRestDay: boolean }>;
      }>;
    }
  ): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<any>(`${this.apiUrl}/attendance/weekly-schedule/save`, payload, {
      headers: this.getHeaders(tenantId),
    });
  }

  clonePreviousWeekSchedule(
    tenantId: string,
    payload: { targetWeekStart: string; employeeIds?: string[] }
  ): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<any>(`${this.apiUrl}/attendance/weekly-schedule/clone-previous`, payload, {
      headers: this.getHeaders(tenantId),
    });
  }

  getUsers(tenantId: string): Observable<{ success: boolean; data: TenantUser[] }> {
    return this.http.get<{ success: boolean; data: TenantUser[] }>(
      `${this.apiUrl}/users`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  createUser(tenantId: string, data: { email: string; fullName: string; password: string; role: string; documentNumber?: string }): Observable<{ success: boolean; message: string; data: TenantUser }> {
    return this.http.post<{ success: boolean; message: string; data: TenantUser }>(
      `${this.apiUrl}/users`,
      data,
      { headers: this.getHeaders(tenantId) }
    );
  }

  updateUser(tenantId: string, userId: string, data: { fullName?: string; role?: string; isActive?: boolean; password?: string }): Observable<{ success: boolean; message: string; data: TenantUser }> {
    return this.http.put<{ success: boolean; message: string; data: TenantUser }>(
      `${this.apiUrl}/users/${userId}`,
      data,
      { headers: this.getHeaders(tenantId) }
    );
  }

  toggleUserStatus(tenantId: string, userId: string): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.patch<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/users/${userId}/toggle-status`,
      {},
      { headers: this.getHeaders(tenantId) }
    );
  }

  deleteUser(tenantId: string, userId: string): Observable<{ success: boolean; message: string }> {
    return this.http.delete<{ success: boolean; message: string }>(
      `${this.apiUrl}/users/${userId}`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  // --- RBAC MATRIX (POSTGRESQL RolePermission) ---
  getRbacMatrix(tenantId: string): Observable<{ success: boolean; data: any[] }> {
    return this.http.get<{ success: boolean; data: any[] }>(
      `${this.apiUrl}/rbac`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  saveRbacMatrix(tenantId: string, matrix: any[]): Observable<{ success: boolean; message: string; data: any[] }> {
    return this.http.put<{ success: boolean; message: string; data: any[] }>(
      `${this.apiUrl}/rbac`,
      { matrix },
      { headers: this.getHeaders(tenantId) }
    );
  }

  resetRbacMatrix(tenantId: string): Observable<{ success: boolean; message: string; data: any[] }> {
    return this.http.post<{ success: boolean; message: string; data: any[] }>(
      `${this.apiUrl}/rbac/reset`,
      {},
      { headers: this.getHeaders(tenantId) }
    );
  }

  // --- CONFIGURACIÓN OPERATIVA & LEGAL PARAMETERS ---
  getSettings(tenantId: string): Observable<{ success: boolean; data: any }> {
    return this.http.get<{ success: boolean; data: any }>(
      `${this.apiUrl}/settings`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  saveAllSettings(tenantId: string, settings: any): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/settings/all`,
      settings,
      { headers: this.getHeaders(tenantId) }
    );
  }

  // --- ADELANTOS DE SUELDO (POSTGRESQL SalaryAdvance) ---
  getAdvances(tenantId: string): Observable<{ success: boolean; data: any[] }> {
    return this.http.get<{ success: boolean; data: any[] }>(
      `${this.apiUrl}/advances`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  saveAdvance(tenantId: string, data: any): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/advances`,
      data,
      { headers: this.getHeaders(tenantId) }
    );
  }

  updateAdvanceStatus(tenantId: string, id: string, status: string): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.patch<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/advances/${id}/status`,
      { status },
      { headers: this.getHeaders(tenantId) }
    );
  }

  deleteAdvance(tenantId: string, id: string): Observable<{ success: boolean; message: string }> {
    return this.http.delete<{ success: boolean; message: string }>(
      `${this.apiUrl}/advances/${id}`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  // --- VALES DE CONSUMO (POSTGRESQL Vale) ---
  getVales(tenantId: string): Observable<{ success: boolean; data: any[] }> {
    return this.http.get<{ success: boolean; data: any[] }>(
      `${this.apiUrl}/vales`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  saveVale(tenantId: string, data: any): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/vales`,
      data,
      { headers: this.getHeaders(tenantId) }
    );
  }

  updateValeStatus(tenantId: string, id: string, status: string): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.patch<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/vales/${id}/status`,
      { status },
      { headers: this.getHeaders(tenantId) }
    );
  }

  deleteVale(tenantId: string, id: string): Observable<{ success: boolean; message: string }> {
    return this.http.delete<{ success: boolean; message: string }>(
      `${this.apiUrl}/vales/${id}`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  // --- ALMACÉN E INVENTARIO (POSTGRESQL WarehouseItem / WarehouseMovement) ---
  getWarehouse(tenantId: string): Observable<{ success: boolean; data: { items: WarehouseItem[]; movements: WarehouseMovement[]; suppliers: WarehouseSupplier[] } }> {
    return this.http.get<{ success: boolean; data: { items: WarehouseItem[]; movements: WarehouseMovement[]; suppliers: WarehouseSupplier[] } }>(
      `${this.apiUrl}/warehouse`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  saveWarehouseItem(tenantId: string, item: any): Observable<{ success: boolean; message: string; data: WarehouseItem }> {
    return this.http.post<{ success: boolean; message: string; data: WarehouseItem }>(
      `${this.apiUrl}/warehouse/items`,
      item,
      { headers: this.getHeaders(tenantId) }
    );
  }

  deleteWarehouseItem(tenantId: string, id: string): Observable<{ success: boolean; message: string }> {
    return this.http.delete<{ success: boolean; message: string }>(
      `${this.apiUrl}/warehouse/items/${id}`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  saveWarehouseMovement(tenantId: string, mov: any): Observable<{ success: boolean; message: string; data: any }> {
    return this.http.post<{ success: boolean; message: string; data: any }>(
      `${this.apiUrl}/warehouse/movements`,
      mov,
      { headers: this.getHeaders(tenantId) }
    );
  }

  getSaasNotifications(tenantId: string): Observable<{ success: boolean; data: any[] }> {
    return this.http.get<{ success: boolean; data: any[] }>(
      `${this.apiUrl}/saas-notifications`,
      { headers: this.getHeaders(tenantId) }
    );
  }

  getSaasInvoices(tenantId: string): Observable<{ success: boolean; data: any[] }> {
    return this.http.get<{ success: boolean; data: any[] }>(
      `${this.apiUrl}/saas-invoices`,
      { headers: this.getHeaders(tenantId) }
    );
  }
}
