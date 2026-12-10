import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEmployerContributions,
  computeProgressiveTax5thAnnual,
  computeTax5thCategoryMonthly,
  selectPlamePeriodsForMonth,
} from '../src/modules/tenant/payroll-benefits.routes.js';
import { SettlementService } from '../src/modules/tenant/settlement.service.js';

const baseSettings: any = {
  essaludPct: 9.0,
  essaludAgrarioPct: 6.0,
  epsCreditPct: 2.25,
  sctrPct: 1.23,
  vidaLeyPct: 0.7,
};

test('computeEmployerContributions aplica RMV mínima, EPS, SCTR y Vida Ley', () => {
  // Remuneración bajo RMV: usa minHealthBase (1130) para EsSalud, computableBase (800) para Vida Ley
  const lowSalary = computeEmployerContributions({
    emp: { healthSystem: 'ESSALUD', hasSctr: false, hasLifeInsurance: true },
    settings: baseSettings,
    computableBase: 800,
    minHealthBase: 1130,
    isAgrarian: false,
  });
  assert.equal(lowSalary.essaludContribution, 101.7); // 1130 * 9%
  assert.equal(lowSalary.epsContribution, 0);
  assert.equal(lowSalary.sctrContribution, 0);
  assert.equal(lowSalary.vidaLeyContribution, 5.6); // 800 * 0.7%

  // Colaborador con EPS y SCTR en régimen general
  const epsEmp = computeEmployerContributions({
    emp: { healthSystem: 'EPS', hasSctr: true, hasLifeInsurance: true },
    settings: baseSettings,
    computableBase: 2000,
    minHealthBase: 1130,
    isAgrarian: false,
  });
  assert.equal(epsEmp.essaludContribution, 135); // 2000 * 6.75%
  assert.equal(epsEmp.epsContribution, 45); // 2000 * 2.25%
  assert.equal(epsEmp.sctrContribution, 24.6); // 2000 * 1.23%
  assert.equal(epsEmp.vidaLeyContribution, 14); // 2000 * 0.7%
});

test('computeProgressiveTax5thAnnual aplica tramos progresivos LIR correctamente', () => {
  const uit = 5350;
  assert.equal(computeProgressiveTax5thAnnual(0, uit), 0);
  assert.equal(computeProgressiveTax5thAnnual(10_000, uit), 800); // 100% en tramo 8% (<= 5 UIT = 26,750)

  // Base 30,000: primeros 26,750 al 8% (2,140) + restantes 3,250 al 14% (455) = 2,595
  assert.equal(computeProgressiveTax5thAnnual(30_000, uit), 2595);
});

test('computeTax5thCategoryMonthly exonera <= 7 UIT y divide según mes Art. 40 LIR', () => {
  const uit = 5350; // 7 UIT = 37,450

  // Sueldo 2,500 * 14 (12 meses + 2 gratis) = 35,000 <= 37,450 => exonerado
  const exempt = computeTax5thCategoryMonthly({
    emp: { regime: 'DL_728', hireDate: new Date('2025-01-01T00:00:00Z') },
    year: 2026,
    month: 1,
    monthlyHabitual: 2500,
    uit,
    isQuincenal: false,
    priorMonthsData: new Map(),
  });
  assert.equal(exempt, 0);

  // Sueldo 4,000 * 14 = 56,000; imponible = 56,000 - 37,450 = 18,550 (< 5 UIT) -> anual = 1,484 -> enero / 12 = 123.67
  const taxableMonth1 = computeTax5thCategoryMonthly({
    emp: { regime: 'DL_728', hireDate: new Date('2025-01-01T00:00:00Z') },
    year: 2026,
    month: 1,
    monthlyHabitual: 4000,
    uit,
    isQuincenal: false,
    priorMonthsData: new Map(),
  });
  assert.equal(taxableMonth1, 123.67);

  // Quincenal retiene exactamente la mitad redondeada a 2 decimales
  const taxableQuincena = computeTax5thCategoryMonthly({
    emp: { regime: 'DL_728', hireDate: new Date('2025-01-01T00:00:00Z') },
    year: 2026,
    month: 1,
    monthlyHabitual: 4000,
    uit,
    isQuincenal: true,
    priorMonthsData: new Map(),
  });
  assert.equal(taxableQuincena, 61.83);
});

test('selectPlamePeriodsForMonth nunca suma Mes Completo + Quincenas Q1/Q2 al 200%', () => {
  const fullOld = { periodCode: '2026-12', updatedAt: '2026-12-01T10:00:00Z' };
  const q1New = { periodCode: '2026-12-Q1', updatedAt: '2026-12-15T18:00:00Z' };
  const q2New = { periodCode: '2026-12-Q2', updatedAt: '2026-12-30T18:00:00Z' };

  const selectedQuincenas = selectPlamePeriodsForMonth([fullOld, q1New, q2New], '2026-12');
  assert.deepEqual(
    selectedQuincenas.map((p) => p.periodCode),
    ['2026-12-Q1', '2026-12-Q2']
  );

  const fullNewer = { periodCode: '2026-12', updatedAt: '2026-12-31T22:00:00Z' };
  const selectedFull = selectPlamePeriodsForMonth([fullNewer, q1New, q2New], '2026-12');
  assert.deepEqual(
    selectedFull.map((p) => p.periodCode),
    ['2026-12']
  );
});

test('SettlementService.calculateSettlement cumple D.S. 005-2002-TR (mes calendario completo) y Art. 18 D. Leg. 650 (1/6 Grati percibida)', () => {
  const tenant = { id: 't1', businessName: 'PÍO RICO', ruc: '20600000001' };

  // 1) Ingreso 01-Ene-2026 y cese 30-Mar-2026 (marzo tiene 31 días): solo Ene y Feb son meses completos (2 meses), y sin grati previa percibida (1/6 = 0)
  const march30 = SettlementService.calculateSettlement({
    tenant,
    employee: {
      id: 'e1',
      fullName: 'COLABORADOR NUEVO',
      documentNumber: '12345678',
      hireDate: '2026-01-01',
      basicSalary: 1800,
      hasFamilyAllowance: false,
      regime: 'DL_728',
      pensionSystem: 'ONP',
      healthSystem: 'ESSALUD',
    },
    terminationDate: '2026-03-30',
    terminationReason: '01 - Renuncia Voluntaria',
    rmv: 1230,
  });
  assert.equal(march30.gratification.monthsComputed, 2);
  assert.equal(march30.cts.computableRemuneration, 1800); // 1/6 grati = 0 porque no percibió grati en Dic-2025

  // 2) Mismo colaborador cesando el 31-Mar-2026: completa marzo (3 meses de gratificación trunca)
  const march31 = SettlementService.calculateSettlement({
    tenant,
    employee: {
      id: 'e1',
      fullName: 'COLABORADOR NUEVO',
      documentNumber: '12345678',
      hireDate: '2026-01-01',
      basicSalary: 1800,
      hasFamilyAllowance: false,
      regime: 'DL_728',
      pensionSystem: 'ONP',
      healthSystem: 'ESSALUD',
    },
    terminationDate: '2026-03-31',
    terminationReason: '01 - Renuncia Voluntaria',
    rmv: 1230,
  });
  assert.equal(march31.gratification.monthsComputed, 3);

  // 3) Colaborador antiguo (ingreso 2025-01-01) que cesa 2026-08-31 (percibió Grati Julio 2026 íntegra) + bono fijo + AFP configurable
  const veteran = SettlementService.calculateSettlement({
    tenant,
    employee: {
      id: 'e2',
      fullName: 'COLABORADOR ANTIGUO',
      documentNumber: '87654321',
      hireDate: '2025-01-01',
      basicSalary: 1600,
      fixedBonus: 200,
      hasFamilyAllowance: false,
      regime: 'DL_728',
      pensionSystem: 'INTEGRA',
      afpCommissionType: 'FLUJO',
      healthSystem: 'ESSALUD',
    },
    terminationDate: '2026-08-31',
    terminationReason: '01 - Renuncia Voluntaria',
    rmv: 1230,
    afpRates: {
      INTEGRA: { fondo: 10, seguro: 1.5, comision: 1.5 }, // 13% exacto
    },
  });
  // principal = 1600 + 200 = 1800; 1/6 grati Julio = 300; computable CTS = 2100
  assert.equal(veteran.cts.computableRemuneration, 2100);
  assert.equal(veteran.gratification.monthsComputed, 2); // Julio y Agosto completos
  assert.equal(veteran.vacations.pensionRate, 0.13);

  // 4) Colaborador con menos de 1 mes de servicios (07/12/2026 -> 08/12/2026 = 2 días): CTS, Vacaciones y Grati truncas = 0; días pendientes = 2 (S/ 41 * 2 = S/ 82)
  const twoDays = SettlementService.calculateSettlement({
    tenant,
    employee: {
      id: 'e3',
      fullName: 'COLABORADOR DOS DIAS',
      documentNumber: '71415150',
      hireDate: '2026-12-07',
      basicSalary: 1230,
      hasFamilyAllowance: false,
      regime: 'DL_728',
      pensionSystem: 'ONP',
      healthSystem: 'ESSALUD',
    },
    terminationDate: '2026-12-08',
    terminationReason: '01 - Renuncia Voluntaria',
    rmv: 1230,
  });
  assert.equal(twoDays.cts.netAmount, 0);
  assert.equal(twoDays.vacations.netAmount, 0);
  assert.equal(twoDays.gratification.totalGratificationWithBonus, 0);
  assert.equal(twoDays.pendingSalary.daysWorked, 2);
  assert.equal(twoDays.pendingSalary.grossAmount, 82);
});
