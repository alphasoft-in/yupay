import { prisma } from './prisma.js';

export interface SaasPlanItem {
  code: string;
  name: string;
  badge?: string;
  monthlyPrice: number;
  annualPrice: number;
  maxEmployees: number;
  features?: string[];
  isActive?: boolean;
}

export const DEFAULT_SAAS_PLANS: SaasPlanItem[] = [
  {
    code: 'STARTER',
    name: 'Starter MYPE',
    badge: 'MYPE (D.L. 1086)',
    monthlyPrice: 99,
    annualPrice: 990,
    maxEmployees: 25,
    features: ['Hasta 25 colaboradores', 'Planilla PLAME y Boletas', 'Asistencia básica'],
    isActive: true,
  },
  {
    code: 'PRO',
    name: 'Plan Pro',
    badge: 'Régimen General D.L. 728',
    monthlyPrice: 249,
    annualPrice: 2490,
    maxEmployees: 200,
    features: ['Hasta 200 colaboradores', 'Kiosko Biométrico Facial', 'AFPnet, CTS, Gratificaciones'],
    isActive: true,
  },
  {
    code: 'ENTERPRISE',
    name: 'Enterprise Corporativo',
    badge: 'Corporativo Multi-Sede',
    monthlyPrice: 599,
    annualPrice: 5990,
    maxEmployees: 1000,
    features: ['Hasta 1000 colaboradores', 'Dominio personalizado', 'Soporte prioritario y Auditoría'],
    isActive: true,
  },
];

export async function getSaasConfigJson<T>(parameterKey: string, fallback: T): Promise<T> {
  try {
    const row = await prisma.legalParameter.findFirst({
      where: { parameterKey, category: 'SYSTEM_SETTINGS' },
    });
    if (!row?.stringValue) return fallback;
    return JSON.parse(row.stringValue) as T;
  } catch {
    return fallback;
  }
}

export async function saveSaasConfigJson<T>(parameterKey: string, name: string, value: T): Promise<T> {
  const serialized = JSON.stringify(value);
  const existing = await prisma.legalParameter.findFirst({
    where: { parameterKey, category: 'SYSTEM_SETTINGS' },
  });
  if (existing) {
    await prisma.legalParameter.update({
      where: { id: existing.id },
      data: { stringValue: serialized },
    });
  } else {
    await prisma.legalParameter.create({
      data: {
        parameterKey,
        category: 'SYSTEM_SETTINGS',
        name,
        numericValue: 0,
        stringValue: serialized,
        effectiveStartDate: new Date('2026-01-01'),
        referenceLaw: 'SAAS_GLOBAL',
        description: name,
      },
    });
  }
  return value;
}

export async function resolvePlanFromCatalog(planCode: string): Promise<SaasPlanItem | null> {
  const cleanCode = String(planCode || '').trim().toUpperCase();
  if (!cleanCode) return null;
  const plans = await getSaasConfigJson<SaasPlanItem[]>('SAAS_PLANS_CATALOG', DEFAULT_SAAS_PLANS);
  return plans.find((p) => String(p.code || '').trim().toUpperCase() === cleanCode) || null;
}

export async function resolvePlanMaxEmployees(planCode: string, customMaxEmployees?: number): Promise<number> {
  if (customMaxEmployees && customMaxEmployees > 0) {
    return customMaxEmployees;
  }
  const catalogPlan = await resolvePlanFromCatalog(planCode);
  if (catalogPlan && Number(catalogPlan.maxEmployees) > 0) {
    return Number(catalogPlan.maxEmployees);
  }
  const upper = String(planCode || '').trim().toUpperCase();
  if (upper === 'STARTER') return 25;
  if (upper === 'PRO') return 200;
  if (upper === 'ENTERPRISE') return 1000;
  return 100;
}
