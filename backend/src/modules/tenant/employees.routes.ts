import { Router, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { AuthRequest } from '../../middleware/auth.js';
import { SettlementService } from './settlement.service.js';
import { BenefitsService } from './benefits.service.js';
import { getLimaDateInfo } from '../../lib/operations-db.js';
import {
  getUserModulePermission,
  requireModuleAccess,
  getEffectiveTenantSettings,
  getEmployeesPrior5thMap,
  saveEmployeePrior5th,
} from '../../lib/system-config.js';
import { getTenantId, normalizeEmployeeDocType } from './tenant-context.js';
import { uploadDataUrlToS3, resolveStoredPhotoUrl } from '../../lib/s3-storage.js';

export const employeesRouter = Router();

// ==========================================
// 2. GESTIÓN DE COLABORADORES (T-REGISTRO)
async function mapEmployeeWithBiometric(emp: any, priorMap?: Map<string, { priorIncome5th: number; priorTaxWithheld5th: number }>) {
  if (!emp) return emp;
  const { biometric, ...rest } = emp;
  const hasBio = Boolean(biometric?.isActive && biometric?.faceDescriptor);
  const resolvedPhotoUrl = hasBio ? await resolveStoredPhotoUrl(biometric.faceDescriptor) : undefined;
  const prior = priorMap?.get(emp.id);
  return {
    ...rest,
    photoUrl: resolvedPhotoUrl,
    biometricEnrolled: hasBio,
    biometricEnrolledAt: hasBio && biometric?.deviceSyncDate ? biometric.deviceSyncDate.toISOString() : undefined,
    priorIncome5th: prior?.priorIncome5th ?? 0,
    priorTaxWithheld5th: prior?.priorTaxWithheld5th ?? 0,
  };
}

// ==========================================
employeesRouter.get('/employees', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const level = await getUserModulePermission(req.user!.role, 'directory', tenantId);
    // Un colaborador con rol EMPLOYEE o sin acceso completo solo ve su propio legajo si existe
    if (level === 'NONE' && req.user!.role === 'EMPLOYEE') {
      if (!req.user!.employeeId) {
        res.json({ success: true, data: [] });
        return;
      }
      const own = await prisma.employee.findMany({
        where: { tenantId, id: req.user!.employeeId },
        include: {
          biometric: {
            select: { faceDescriptor: true, isActive: true, deviceSyncDate: true },
          },
        },
      });
      const priorMap = await getEmployeesPrior5thMap(own.map((e) => e.id));
      res.json({ success: true, data: await Promise.all(own.map((e) => mapEmployeeWithBiometric(e, priorMap))) });
      return;
    }
    if (level === 'NONE') {
      res.status(403).json({ success: false, message: 'Sin permisos para visualizar el directorio de colaboradores.' });
      return;
    }

    const { search, status } = req.query;
    const where: any = { tenantId };
    if (level === 'OWN') {
      if (!req.user!.employeeId) {
        res.json({ success: true, data: [] });
        return;
      }
      where.id = req.user!.employeeId;
    }

    if (status && typeof status === 'string' && status !== 'ALL') {
      where.status = status;
    }

    if (search && typeof search === 'string') {
      where.OR = [
        { fullName: { contains: search, mode: 'insensitive' } },
        { documentNumber: { contains: search } },
        { position: { contains: search, mode: 'insensitive' } },
      ];
    }

    const employees = await prisma.employee.findMany({
      where,
      include: {
        biometric: {
          select: {
            faceDescriptor: true,
            isActive: true,
            deviceSyncDate: true,
          },
        },
      },
      orderBy: { fullName: 'asc' },
    });

    const priorMap = await getEmployeesPrior5thMap(employees.map((e) => e.id));
    res.json({
      success: true,
      data: await Promise.all(employees.map((e) => mapEmployeeWithBiometric(e, priorMap))),
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al listar colaboradores.' });
  }
});

const createEmployeeSchema = z.object({
  documentType: z.string().default('01').transform((v) => normalizeEmployeeDocType(v)),
  documentNumber: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => v.length >= 6 && v.length <= 20, 'El documento debe tener entre 6 y 20 caracteres'),
  firstName: z.string().trim().min(2, 'Nombres requeridos (mínimo 2 letras)'),
  paternalSurname: z.string().trim().min(2, 'Apellido paterno requerido'),
  maternalSurname: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() : ''),
    z.string().refine((v) => v.length === 0 || v.length >= 2, 'El apellido materno debe tener al menos 2 letras si se especifica').default('')
  ),
  birthDate: z.string().optional().nullable(),
  gender: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  ubigeo: z.string().optional().nullable(),
  email: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().email('Email inválido').optional().nullable()),
  phone: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  hasFamilyAllowance: z.boolean().default(false),
  regime: z.string().default('DL_728'),
  position: z.string().min(2, 'El cargo o puesto es requerido'),
  department: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  contractType: z.string().default('01'),
  contractEndDate: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  hireDate: z.string().optional(),
  basicSalary: z.coerce.number().min(1230, 'El sueldo básico debe ser al menos la RMV (S/ 1,230)'),
  fixedBonus: z.coerce.number().min(0).default(0),
  fixedCommission: z.coerce.number().min(0).default(0),
  mobilityAllowance: z.coerce.number().min(0).default(0),
  agrarianDailyBenefits: z.boolean().default(true),
  pensionSystem: z.string().default('ONP'),
  cuspp: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  afpCommissionType: z.string().default('MIXTA'),
  healthSystem: z.string().default('ESSALUD'),
  hasLifeInsurance: z.boolean().default(true),
  hasSctr: z.boolean().default(false),
  bankName: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  bankAccountNumber: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  bankCci: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  ctsBankName: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  ctsAccountNumber: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  ctsCci: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  priorIncome5th: z.coerce.number().min(0).default(0),
  priorTaxWithheld5th: z.coerce.number().min(0).default(0),
}).superRefine((data, ctx) => {
  if (data.documentType === '01' && !/^\d{8}$/.test(data.documentNumber)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['documentNumber'],
      message: `DNI inválido (${data.documentNumber.length} caracteres): el DNI peruano debe tener exactamente 8 dígitos numéricos.`,
    });
  } else if (data.documentType !== '01' && !/^[A-Z0-9-]{6,20}$/.test(data.documentNumber)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['documentNumber'],
      message: 'El Carné de Extranjería / Pasaporte debe tener entre 6 y 20 caracteres alfanuméricos.',
    });
  }
});

employeesRouter.post('/employees', requireModuleAccess('directory', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    // En Pío Rico standalone no hay límite de colaboradores
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { _count: { select: { employees: true } } },
    });

    if (!tenant) {
      res.status(404).json({ success: false, message: 'Empresa no encontrada.' });
      return;
    }

    const parse = createEmployeeSchema.safeParse(req.body);
    if (!parse.success) {
      const errorMap: Record<string, string> = {};
      parse.error.errors.forEach(err => {
        const field = err.path.join('.') || 'general';
        errorMap[field] = err.message;
      });
      const firstErrorMessage = parse.error.errors[0]?.message || 'Datos incompletos';
      res.status(400).json({
        success: false,
        errors: errorMap,
        message: firstErrorMessage
      });
      return;
    }

    const d = parse.data;

    // Validar límite máximo de colaboradores permitidos (100)
    const existingEmployee = await prisma.employee.findUnique({
      where: {
        tenantId_documentNumber: {
          tenantId,
          documentNumber: d.documentNumber,
        },
      },
    });

    if (!existingEmployee && tenant.maxEmployees && tenant._count.employees >= tenant.maxEmployees) {
      res.status(400).json({
        success: false,
        message: `Límite de colaboradores alcanzado (máximo permitido: ${tenant.maxEmployees} colaboradores).`,
      });
      return;
    }

    const surnameParts = [d.paternalSurname, d.maternalSurname].filter(
      (s) => s && s.trim() !== '' && s !== '-' && s !== 'General'
    );
    const fullName =
      surnameParts.length > 0
        ? `${surnameParts.join(' ')}, ${d.firstName}`.toUpperCase()
        : d.firstName.toUpperCase();

    const employee = await prisma.employee.upsert({
      where: {
        tenantId_documentNumber: {
          tenantId,
          documentNumber: d.documentNumber,
        },
      },
      create: {
        tenantId,
        documentType: d.documentType,
        documentNumber: d.documentNumber,
        firstName: d.firstName,
        paternalSurname: d.paternalSurname,
        maternalSurname: d.maternalSurname,
        fullName,
        birthDate: d.birthDate ? new Date(d.birthDate) : null,
        gender: d.gender || 'M',
        address: d.address || null,
        ubigeo: d.ubigeo || null,
        email: d.email || null,
        phone: d.phone || null,
        hasFamilyAllowance: d.hasFamilyAllowance,
        regime: d.regime,
        position: d.position,
        department: d.department || 'Operaciones',
        contractType: d.contractType,
        contractEndDate: d.contractType === '01' ? null : (d.contractEndDate ? new Date(d.contractEndDate) : null),
        hireDate: d.hireDate ? new Date(d.hireDate) : new Date(),
        basicSalary: d.basicSalary,
        fixedBonus: d.fixedBonus,
        fixedCommission: d.fixedCommission,
        mobilityAllowance: d.mobilityAllowance,
        agrarianDailyBenefits: d.agrarianDailyBenefits,
        status: 'ACTIVE',
        pensionSystem: d.pensionSystem,
        cuspp: d.cuspp || null,
        afpCommissionType: d.afpCommissionType,
        healthSystem: d.healthSystem,
        hasLifeInsurance: d.hasLifeInsurance,
        hasSctr: d.hasSctr,
        bankName: d.bankName || 'BCP',
        bankAccountNumber: d.bankAccountNumber || null,
        bankCci: d.bankCci || null,
        ctsBankName: d.ctsBankName || d.bankName || 'BCP',
        ctsAccountNumber: d.ctsAccountNumber || null,
        ctsCci: d.ctsCci || null,
      },
      update: {
        firstName: d.firstName,
        paternalSurname: d.paternalSurname,
        maternalSurname: d.maternalSurname,
        fullName,
        hasFamilyAllowance: d.hasFamilyAllowance,
        regime: d.regime,
        position: d.position,
        department: d.department || 'Operaciones',
        basicSalary: d.basicSalary,
        fixedBonus: d.fixedBonus,
        fixedCommission: d.fixedCommission,
        mobilityAllowance: d.mobilityAllowance,
        agrarianDailyBenefits: d.agrarianDailyBenefits,
        pensionSystem: d.pensionSystem,
        cuspp: d.cuspp || null,
        afpCommissionType: d.afpCommissionType,
        healthSystem: d.healthSystem,
        hasLifeInsurance: d.hasLifeInsurance,
        hasSctr: d.hasSctr,
        bankName: d.bankName || 'BCP',
        bankAccountNumber: d.bankAccountNumber || null,
        bankCci: d.bankCci || null,
        ctsBankName: d.ctsBankName || d.bankName || 'BCP',
        ctsAccountNumber: d.ctsAccountNumber || null,
        ctsCci: d.ctsCci || null,
      },
    });

    const savedPrior = await saveEmployeePrior5th(tenantId, employee.id, d.priorIncome5th, d.priorTaxWithheld5th);

    res.status(201).json({
      success: true,
      message: `Colaborador ${employee.fullName} registrado correctamente.`,
      data: { ...employee, ...savedPrior },
    });
  } catch (error: any) {
    console.error('Error al registrar colaborador:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al guardar colaborador.' });
  }
});

const updateEmployeeSchema = z.object({
  documentType: z.string().transform((v) => normalizeEmployeeDocType(v)).optional(),
  documentNumber: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => v.length >= 4 && v.length <= 20, 'El documento debe tener entre 4 y 20 caracteres')
    .optional(),
  firstName: z.string().trim().min(2, 'Nombres requeridos (mínimo 2 letras)').optional(),
  paternalSurname: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? '' : v), z.string().optional()),
  maternalSurname: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() : ''),
    z.string().refine((v) => v.length === 0 || v.length >= 2, 'El apellido materno debe tener al menos 2 letras si se especifica').optional()
  ),
  birthDate: z.string().optional().nullable(),
  gender: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  ubigeo: z.string().optional().nullable(),
  email: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().email('Email inválido').optional().nullable()),
  phone: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  hasFamilyAllowance: z.boolean().optional(),
  regime: z.string().optional(),
  position: z.string().min(2, 'El cargo o puesto es requerido').optional(),
  department: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  contractType: z.string().optional(),
  contractEndDate: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  hireDate: z.string().optional().nullable(),
  basicSalary: z.coerce.number().min(1230, 'El sueldo básico debe ser al menos la RMV (S/ 1,230)').optional(),
  fixedBonus: z.coerce.number().min(0).optional(),
  fixedCommission: z.coerce.number().min(0).optional(),
  mobilityAllowance: z.coerce.number().min(0).optional(),
  agrarianDailyBenefits: z.boolean().optional(),
  status: z.string().optional(),
  pensionSystem: z.string().optional(),
  cuspp: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  afpCommissionType: z.string().optional(),
  healthSystem: z.string().optional(),
  hasLifeInsurance: z.boolean().optional(),
  hasSctr: z.boolean().optional(),
  bankName: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  bankAccountNumber: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  bankCci: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  ctsBankName: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  ctsAccountNumber: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  ctsCci: z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().optional().nullable()),
  priorIncome5th: z.coerce.number().min(0).optional(),
  priorTaxWithheld5th: z.coerce.number().min(0).optional(),
});

// PUT /api/v1/tenant/employees/:id (Editar colaborador)
employeesRouter.put('/employees/:id', requireModuleAccess('directory', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { id } = req.params;
    const existing = await prisma.employee.findFirst({
      where: { id, tenantId },
    });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado.' });
      return;
    }

    const parse = updateEmployeeSchema.safeParse(req.body);
    if (!parse.success) {
      const errorMap: Record<string, string> = {};
      parse.error.errors.forEach(err => {
        const field = err.path.join('.') || 'general';
        errorMap[field] = err.message;
      });
      res.status(400).json({
        success: false,
        errors: errorMap,
        message: parse.error.errors[0]?.message || 'Datos incompletos'
      });
      return;
    }

    const d = parse.data;

    const effectiveDocType = normalizeEmployeeDocType(d.documentType ?? existing.documentType);
    const effectiveDocNumber = String(d.documentNumber ?? existing.documentNumber).trim().toUpperCase();
    if (effectiveDocType === '01' && !/^\d{8}$/.test(effectiveDocNumber)) {
      res.status(400).json({
        success: false,
        errors: { documentNumber: `DNI inválido (${effectiveDocNumber.length} caracteres): el DNI peruano debe tener exactamente 8 dígitos numéricos.` },
        message: `DNI inválido (${effectiveDocNumber.length} caracteres): el DNI peruano debe tener exactamente 8 dígitos numéricos.`,
      });
      return;
    }
    if (effectiveDocType !== '01' && !/^[A-Z0-9-]{6,20}$/.test(effectiveDocNumber)) {
      res.status(400).json({
        success: false,
        errors: { documentNumber: 'El Carné de Extranjería / Pasaporte debe tener entre 6 y 20 caracteres alfanuméricos.' },
        message: 'El Carné de Extranjería / Pasaporte debe tener entre 6 y 20 caracteres alfanuméricos.',
      });
      return;
    }

    // Si cambió el documentNumber, verificar colisión
    if (d.documentNumber && d.documentNumber !== existing.documentNumber) {
      const conflict = await prisma.employee.findUnique({
        where: {
          tenantId_documentNumber: {
            tenantId,
            documentNumber: d.documentNumber,
          },
        },
      });
      if (conflict && conflict.id !== id) {
        res.status(400).json({
          success: false,
          message: `Ya existe otro colaborador registrado con el documento ${d.documentNumber}.`,
        });
        return;
      }
    }

    const firstName = d.firstName ?? existing.firstName;
    const paternalSurname = d.paternalSurname !== undefined ? d.paternalSurname : (existing.paternalSurname || '');
    const maternalSurname = d.maternalSurname !== undefined ? d.maternalSurname : (existing.maternalSurname || '');

    const surnameParts = [paternalSurname, maternalSurname].filter(s => s && s.trim() !== '' && s !== '-' && s !== 'General');
    const fullName = surnameParts.length > 0
      ? `${surnameParts.join(' ')}, ${firstName}`.toUpperCase()
      : firstName.toUpperCase();

    const updated = await prisma.employee.update({
      where: { id },
      data: {
        documentType: d.documentType ?? existing.documentType,
        documentNumber: d.documentNumber ?? existing.documentNumber,
        firstName,
        paternalSurname,
        maternalSurname,
        fullName,
        birthDate: d.birthDate ? new Date(d.birthDate) : (d.birthDate === null ? null : existing.birthDate),
        gender: d.gender ?? existing.gender,
        address: d.address !== undefined ? d.address : existing.address,
        ubigeo: d.ubigeo !== undefined ? d.ubigeo : existing.ubigeo,
        email: d.email !== undefined ? d.email : existing.email,
        phone: d.phone !== undefined ? d.phone : existing.phone,
        hasFamilyAllowance: d.hasFamilyAllowance ?? existing.hasFamilyAllowance,
        regime: d.regime ?? existing.regime,
        position: d.position ?? existing.position,
        department: d.department !== undefined ? d.department : existing.department,
        contractType: d.contractType ?? existing.contractType,
        contractEndDate: (d.contractType ?? existing.contractType) === '01'
          ? null
          : (d.contractEndDate !== undefined
            ? (d.contractEndDate ? new Date(d.contractEndDate) : null)
            : (existing as any).contractEndDate ?? null),
        hireDate: d.hireDate ? new Date(d.hireDate) : existing.hireDate,
        basicSalary: d.basicSalary ?? existing.basicSalary,
        fixedBonus: d.fixedBonus ?? (existing as any).fixedBonus ?? 0,
        fixedCommission: d.fixedCommission ?? (existing as any).fixedCommission ?? 0,
        mobilityAllowance: d.mobilityAllowance ?? (existing as any).mobilityAllowance ?? 0,
        agrarianDailyBenefits: d.agrarianDailyBenefits ?? (existing as any).agrarianDailyBenefits ?? true,
        status: d.status ?? existing.status,
        pensionSystem: d.pensionSystem ?? existing.pensionSystem,
        cuspp: d.cuspp !== undefined ? d.cuspp : existing.cuspp,
        afpCommissionType: d.afpCommissionType ?? existing.afpCommissionType,
        healthSystem: d.healthSystem ?? existing.healthSystem,
        hasLifeInsurance: d.hasLifeInsurance ?? existing.hasLifeInsurance,
        hasSctr: d.hasSctr ?? (existing as any).hasSctr ?? false,
        bankName: d.bankName !== undefined ? d.bankName : existing.bankName,
        bankAccountNumber: d.bankAccountNumber !== undefined ? d.bankAccountNumber : existing.bankAccountNumber,
        bankCci: d.bankCci !== undefined ? d.bankCci : existing.bankCci,
        ctsBankName: d.ctsBankName !== undefined ? d.ctsBankName : (existing as any).ctsBankName,
        ctsAccountNumber: d.ctsAccountNumber !== undefined ? d.ctsAccountNumber : (existing as any).ctsAccountNumber,
        ctsCci: d.ctsCci !== undefined ? d.ctsCci : (existing as any).ctsCci,
      },
      include: {
        biometric: {
          select: {
            faceDescriptor: true,
            isActive: true,
            deviceSyncDate: true,
          },
        },
      },
    });

    if (d.priorIncome5th !== undefined || d.priorTaxWithheld5th !== undefined) {
      const existingPrior = (await getEmployeesPrior5thMap([updated.id])).get(updated.id);
      await saveEmployeePrior5th(
        tenantId,
        updated.id,
        d.priorIncome5th ?? existingPrior?.priorIncome5th ?? 0,
        d.priorTaxWithheld5th ?? existingPrior?.priorTaxWithheld5th ?? 0
      );
    }
    const priorMap = await getEmployeesPrior5thMap([updated.id]);

    res.json({
      success: true,
      message: `Colaborador ${updated.fullName} actualizado correctamente.`,
      data: await mapEmployeeWithBiometric(updated, priorMap),
    });
  } catch (error: any) {
    console.error('Error al actualizar colaborador:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al actualizar colaborador.' });
  }
});

// PUT /api/v1/tenant/employees/:id/biometric (Guardar o actualizar foto facial en PostgreSQL)
employeesRouter.put('/employees/:id/biometric', requireModuleAccess('directory', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { id } = req.params;
    const rawPhoto = typeof req.body?.photoDataUrl === 'string' ? req.body.photoDataUrl.trim() : '';
    if (!rawPhoto || (!rawPhoto.startsWith('data:image/') && !rawPhoto.startsWith('http'))) {
      res.status(400).json({ success: false, message: 'Debe proporcionar una fotografía facial válida (data:image).' });
      return;
    }
    if (rawPhoto.length > 3_500_000) {
      res.status(400).json({ success: false, message: 'La fotografía excede el tamaño máximo permitido (3.5 MB).' });
      return;
    }

    const employee = await prisma.employee.findFirst({
      where: { id, tenantId },
      select: { id: true, fullName: true, documentNumber: true },
    });
    if (!employee) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado.' });
      return;
    }

    const now = new Date();
    const s3Uri = await uploadDataUrlToS3(`employees/${tenantId}/${employee.id}`, rawPhoto);
    const storedDescriptor = s3Uri || rawPhoto;
    await prisma.employeeBiometric.upsert({
      where: { employeeId: employee.id },
      update: {
        faceDescriptor: storedDescriptor,
        deviceSyncDate: now,
        isActive: true,
      },
      create: {
        employeeId: employee.id,
        faceDescriptor: storedDescriptor,
        deviceSyncDate: now,
        isActive: true,
      },
    });

    const resolvedPhotoUrl = (await resolveStoredPhotoUrl(storedDescriptor)) || rawPhoto;
    res.json({
      success: true,
      message: `Perfil biométrico facial de ${employee.fullName} guardado correctamente.`,
      data: {
        employeeId: employee.id,
        photoUrl: resolvedPhotoUrl,
        biometricEnrolled: true,
        biometricEnrolledAt: now.toISOString(),
      },
    });
  } catch (error: any) {
    console.error('Error al guardar biometría de colaborador:', error);
    res.status(500).json({ success: false, message: 'No se pudo guardar la fotografía biométrica en el servidor.' });
  }
});

// DELETE /api/v1/tenant/employees/:id/biometric (Eliminar perfil biométrico en PostgreSQL)
employeesRouter.delete('/employees/:id/biometric', requireModuleAccess('directory', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { id } = req.params;
    const employee = await prisma.employee.findFirst({
      where: { id, tenantId },
      select: { id: true, fullName: true },
    });
    if (!employee) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado.' });
      return;
    }

    await prisma.employeeBiometric.deleteMany({
      where: { employeeId: employee.id },
    });

    res.json({
      success: true,
      message: `Perfil biométrico de ${employee.fullName} eliminado del servidor.`,
      data: { employeeId: employee.id, biometricEnrolled: false },
    });
  } catch (error: any) {
    console.error('Error al eliminar biometría de colaborador:', error);
    res.status(500).json({ success: false, message: 'No se pudo eliminar el perfil biométrico.' });
  }
});

// POST /api/v1/tenant/employees/:id/terminate (Dar de baja / Cese laboral T-Registro con cruce automático de adelantos y vales)
employeesRouter.post('/employees/:id/terminate', requireModuleAccess('directory', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { id } = req.params;
    const { terminationDate, terminationReason, notes, pendingDaysWorked, applyPendingDeductions = true } = req.body;

    const existing = await prisma.employee.findFirst({
      where: { id, tenantId },
    });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado.' });
      return;
    }

    const tDate = terminationDate ? new Date(`${String(terminationDate).slice(0, 10)}T00:00:00.000Z`) : new Date();
    const tDateIso = tDate.toISOString().slice(0, 10);
    const tReason = terminationReason || '01 - Renuncia Voluntaria';

    const [tenant, settings, pendingAdv, pendingVal, crossData] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: tenantId } }),
      getEffectiveTenantSettings(tenantId),
      prisma.salaryAdvance.findMany({ where: { tenantId, employeeId: id, status: 'PENDING' } }),
      prisma.vale.findMany({
        where: { tenantId, employeeId: id, status: 'PENDING', hasEmployee: true, isDeductibleFromLiquidation: true },
      }),
      BenefitsService.getEmployeeSettlementCrossData(tenantId, id, tDateIso),
    ]);

    const deductionItems: { concept: string; amount: number }[] = [];
    if (applyPendingDeductions) {
      for (const a of pendingAdv) {
        deductionItems.push({ concept: `Adelanto ${a.code}: ${a.reason}`, amount: a.amount });
      }
      for (const v of pendingVal) {
        deductionItems.push({ concept: `Vale ${v.code}: ${v.reason}`, amount: v.amount });
      }
    }

    const { updated, settlement } = await prisma.$transaction(async (tx) => {
      const terminatedEmployee = await tx.employee.update({
        where: { id },
        data: {
          status: 'TERMINATED',
          terminationDate: tDate,
          terminationReason: notes ? `${tReason} - ${notes}` : tReason,
        },
      });

      // Desactivar cuenta de usuario vinculada para revocar acceso de inmediato
      await tx.user.updateMany({
        where: {
          tenantId,
          OR: [
            { employeeId: id },
            ...(existing.email ? [{ email: existing.email.toLowerCase() }] : []),
          ],
        },
        data: { isActive: false },
      });

      const calculatedSettlement = SettlementService.calculateSettlement({
        tenant: {
          id: tenantId,
          businessName: tenant?.businessName || 'Empresa',
          ruc: tenant?.ruc || '20100000001',
          address: (tenant as any)?.address || 'Domicilio Fiscal Registrado en T-Registro SUNAT',
        },
        employee: terminatedEmployee,
        terminationDate: tDateIso,
        terminationReason: tReason,
        notes: notes ? String(notes).trim() : undefined,
        pendingDaysWorked: pendingDaysWorked !== undefined ? Number(pendingDaysWorked) : undefined,
        deductionItems,
        rmv: settings.rmv,
        familyAllowanceAmount: settings.asigFam,
        onpRate: settings.onpPct / 100,
        afpRates: settings.afpRates,
        absentDaysInCtsSemester: crossData.absentDaysInCtsSemester,
        absentDaysInGratiSemester: crossData.absentDaysInGratiSemester,
        vacationsTakenDays: crossData.vacationsTakenDays,
      });

      await SettlementService.saveSettlement(calculatedSettlement, tx);

      // Cruce real en PostgreSQL: amortizar adelantos y vales descontados en esta liquidación
      if (applyPendingDeductions && (pendingAdv.length > 0 || pendingVal.length > 0)) {
        if (pendingAdv.length > 0) {
          await tx.salaryAdvance.updateMany({
            where: { id: { in: pendingAdv.map((a) => a.id) }, tenantId },
            data: { status: 'DEDUCTED', notes: `Descontado en Liquidación de Cese (${tDateIso})` },
          });
        }
        if (pendingVal.length > 0) {
          await tx.vale.updateMany({
            where: { id: { in: pendingVal.map((v) => v.id) }, tenantId },
            data: { status: 'DEDUCTED', notes: `Descontado en Liquidación de Cese (${tDateIso})` },
          });
        }
      }

      return { updated: terminatedEmployee, settlement: calculatedSettlement };
    });

    res.json({
      success: true,
      message: `Colaborador ${updated.fullName} dado de baja exitosamente. Liquidación de Beneficios Sociales generada.`,
      data: updated,
      settlement,
    });
  } catch (error: any) {
    console.error('Error al dar de baja colaborador:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al procesar la baja del colaborador.' });
  }
});

// GET /api/v1/tenant/employees/:id/settlement (Obtener o calcular en tiempo real Liquidación de Beneficios Sociales)
employeesRouter.get('/employees/:id/settlement', requireModuleAccess('payroll', 'READ'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { id } = req.params;
    const {
      terminationDate,
      terminationReason,
      notes,
      pendingDaysWorked,
      otherDeductionsAmount,
      otherDeductionsReason,
      recalculate,
    } = req.query;

    const [emp, tenant, settings, pendingAdv, pendingVal] = await Promise.all([
      prisma.employee.findFirst({ where: { id, tenantId } }),
      prisma.tenant.findUnique({ where: { id: tenantId } }),
      getEffectiveTenantSettings(tenantId),
      prisma.salaryAdvance.findMany({ where: { tenantId, employeeId: id, status: 'PENDING' } }),
      prisma.vale.findMany({
        where: { tenantId, employeeId: id, status: 'PENDING', hasEmployee: true, isDeductibleFromLiquidation: true },
      }),
    ]);

    if (!emp) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado.' });
      return;
    }

    const tDate = terminationDate
      ? String(terminationDate)
      : (emp.terminationDate ? new Date(emp.terminationDate).toISOString().slice(0, 10) : getLimaDateInfo().dateStr);

    const tReason = terminationReason
      ? String(terminationReason)
      : (emp.terminationReason || '01 - Renuncia Voluntaria');

    const deductionItems: { concept: string; amount: number }[] = [];
    if (otherDeductionsAmount === undefined && (pendingAdv.length > 0 || pendingVal.length > 0)) {
      for (const a of pendingAdv) {
        deductionItems.push({ concept: `Adelanto ${a.code}: ${a.reason}`, amount: a.amount });
      }
      for (const v of pendingVal) {
        deductionItems.push({ concept: `Vale ${v.code}: ${v.reason}`, amount: v.amount });
      }
    }

    const crossData = await BenefitsService.getEmployeeSettlementCrossData(tenantId, id, tDate);
    const settlement = await SettlementService.getOrCalculate(
      tenantId,
      id,
      emp,
      {
        id: tenantId,
        businessName: tenant?.businessName || 'Empresa',
        ruc: tenant?.ruc || '20100000001',
        address: (tenant as any)?.address,
      },
      {
        terminationDate: tDate,
        terminationReason: tReason,
        notes: notes ? String(notes) : undefined,
        pendingDaysWorked: pendingDaysWorked !== undefined ? Number(pendingDaysWorked) : undefined,
        otherDeductionsAmount: otherDeductionsAmount !== undefined ? Number(otherDeductionsAmount) : undefined,
        otherDeductionsReason: otherDeductionsReason ? String(otherDeductionsReason) : undefined,
        deductionItems,
        rmv: settings.rmv,
        familyAllowanceAmount: settings.asigFam,
        onpRate: settings.onpPct / 100,
        afpRates: settings.afpRates,
        absentDaysInCtsSemester: crossData.absentDaysInCtsSemester,
        absentDaysInGratiSemester: crossData.absentDaysInGratiSemester,
        vacationsTakenDays: crossData.vacationsTakenDays,
        recalculate: recalculate === 'true',
      }
    );

    res.json({
      success: true,
      data: settlement,
    });
  } catch (error: any) {
    console.error('Error al obtener liquidación de colaborador:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al calcular liquidación.' });
  }
});

// POST /api/v1/tenant/employees/:id/settlement (Guardar y consolidar Liquidación Oficial)
employeesRouter.post('/employees/:id/settlement', requireModuleAccess('payroll', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { id } = req.params;
    const {
      terminationDate,
      terminationReason,
      notes,
      pendingDaysWorked,
      otherDeductionsAmount,
      otherDeductionsReason,
    } = req.body;

    const [emp, tenant, settings, pendingAdv, pendingVal] = await Promise.all([
      prisma.employee.findFirst({ where: { id, tenantId } }),
      prisma.tenant.findUnique({ where: { id: tenantId } }),
      getEffectiveTenantSettings(tenantId),
      prisma.salaryAdvance.findMany({ where: { tenantId, employeeId: id, status: 'PENDING' } }),
      prisma.vale.findMany({
        where: { tenantId, employeeId: id, status: 'PENDING', hasEmployee: true, isDeductibleFromLiquidation: true },
      }),
    ]);

    if (!emp) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado.' });
      return;
    }

    const tDate = terminationDate
      ? String(terminationDate)
      : (emp.terminationDate ? new Date(emp.terminationDate).toISOString().slice(0, 10) : getLimaDateInfo().dateStr);

    const tReason = terminationReason
      ? String(terminationReason)
      : (emp.terminationReason || '01 - Renuncia Voluntaria');

    const deductionItems: { concept: string; amount: number }[] = [];
    if (!otherDeductionsAmount && (pendingAdv.length > 0 || pendingVal.length > 0)) {
      for (const a of pendingAdv) {
        deductionItems.push({ concept: `Adelanto ${a.code}: ${a.reason}`, amount: a.amount });
      }
      for (const v of pendingVal) {
        deductionItems.push({ concept: `Vale ${v.code}: ${v.reason}`, amount: v.amount });
      }
    }

    const crossData = await BenefitsService.getEmployeeSettlementCrossData(tenantId, id, tDate);
    const settlement = SettlementService.calculateSettlement({
      tenant: {
        id: tenantId,
        businessName: tenant?.businessName || 'Empresa',
        ruc: tenant?.ruc || '20100000001',
        address: (tenant as any)?.address,
      },
      employee: emp,
      terminationDate: tDate,
      terminationReason: tReason,
      notes: notes ? String(notes) : undefined,
      pendingDaysWorked: pendingDaysWorked !== undefined ? Number(pendingDaysWorked) : undefined,
      otherDeductionsAmount: otherDeductionsAmount ? Number(otherDeductionsAmount) : undefined,
      otherDeductionsReason: otherDeductionsReason ? String(otherDeductionsReason) : undefined,
      deductionItems,
      rmv: settings.rmv,
      familyAllowanceAmount: settings.asigFam,
      onpRate: settings.onpPct / 100,
      afpRates: settings.afpRates,
      absentDaysInCtsSemester: crossData.absentDaysInCtsSemester,
      absentDaysInGratiSemester: crossData.absentDaysInGratiSemester,
      vacationsTakenDays: crossData.vacationsTakenDays,
    });

    await SettlementService.saveSettlement(settlement);

    if (emp.status === 'TERMINATED' && !otherDeductionsAmount && (pendingAdv.length > 0 || pendingVal.length > 0)) {
      if (pendingAdv.length > 0) {
        await prisma.salaryAdvance.updateMany({
          where: { id: { in: pendingAdv.map((a) => a.id) }, tenantId },
          data: { status: 'DEDUCTED', notes: `Descontado en Liquidación de Cese (${tDate})` },
        });
      }
      if (pendingVal.length > 0) {
        await prisma.vale.updateMany({
          where: { id: { in: pendingVal.map((v) => v.id) }, tenantId },
          data: { status: 'DEDUCTED', notes: `Descontado en Liquidación de Cese (${tDate})` },
        });
      }
    }

    res.json({
      success: true,
      message: 'Liquidación de Beneficios Sociales guardada exitosamente.',
      data: settlement,
    });
  } catch (error: any) {
    console.error('Error al guardar liquidación:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al guardar liquidación.' });
  }
});

// GET /api/v1/tenant/settlements (Listar todas las liquidaciones generadas del tenant)
employeesRouter.get('/settlements', requireModuleAccess('payroll', 'READ'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const list = await SettlementService.listSettlements(tenantId);
    res.json({
      success: true,
      data: list,
    });
  } catch (error: any) {
    console.error('Error al listar liquidaciones:', error);
    res.status(500).json({ success: false, message: 'Error al listar liquidaciones.' });
  }
});

// POST /api/v1/tenant/employees/:id/reactivate (Reincorporar colaborador cesado)
employeesRouter.post('/employees/:id/reactivate', requireModuleAccess('directory', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { id } = req.params;
    const existing = await prisma.employee.findFirst({
      where: { id, tenantId },
    });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado.' });
      return;
    }

    const updated = await prisma.employee.update({
      where: { id },
      data: {
        status: 'ACTIVE',
        terminationDate: null,
        terminationReason: null,
      },
    });

    // Reactivar cuenta de usuario asociada si existiese
    await prisma.user.updateMany({
      where: {
        tenantId,
        OR: [
          { employeeId: id },
          ...(existing.email ? [{ email: existing.email.toLowerCase() }] : []),
        ],
      },
      data: { isActive: true },
    }).catch(() => { });

    res.json({
      success: true,
      message: `Colaborador ${updated.fullName} reactivado exitosamente como colaborador ACTIVO.`,
      data: updated,
    });
  } catch (error: any) {
    console.error('Error al reactivar colaborador:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al reactivar colaborador.' });
  }
});

// DELETE /api/v1/tenant/employees/:id (Eliminar colaborador registrado por error — bloqueado si ya tiene boletas de planilla)
employeesRouter.delete('/employees/:id', requireModuleAccess('directory', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { id } = req.params;
    const existing = await prisma.employee.findFirst({
      where: { id, tenantId },
    });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado.' });
      return;
    }

    const payrollCount = await prisma.payrollDetail.count({
      where: { employeeId: id },
    });
    if (payrollCount > 0) {
      res.status(409).json({
        success: false,
        message: `No se puede eliminar definitivamente a ${existing.fullName} porque ya tiene ${payrollCount} boleta(s) de planilla registradas. Usa "Dar de Baja (Cese)" para conservar el historial SUNAFIL.`,
      });
      return;
    }

    await prisma.$transaction(async (tx) => {
      await tx.user.updateMany({
        where: { tenantId, employeeId: id },
        data: { employeeId: null, isActive: false },
      });
      await tx.employeeBiometric.deleteMany({ where: { employeeId: id } });
      await tx.employeeShift.deleteMany({ where: { tenantId, employeeId: id } });
      await tx.attendanceRecord.deleteMany({ where: { tenantId, employeeId: id } });
      await tx.salaryAdvance.deleteMany({ where: { tenantId, employeeId: id } });
      await tx.vale.deleteMany({ where: { tenantId, employeeId: id } });
      await tx.legalParameter.deleteMany({
        where: { category: 'SETTLEMENT_RECORD', parameterKey: `SETTLEMENT_${tenantId}_${id}` },
      });
      await tx.employee.delete({ where: { id } });
    });

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: 'EMPLOYEE_DELETE',
        resource: 'EMPLOYEES',
        details: JSON.stringify({
          employeeId: existing.id,
          documentNumber: existing.documentNumber,
          fullName: existing.fullName,
        }),
      },
    }).catch(() => {});

    res.json({
      success: true,
      message: `Colaborador ${existing.fullName} eliminado definitivamente del registro.`,
    });
  } catch (error: any) {
    console.error('Error al eliminar colaborador:', error);
    res.status(500).json({ success: false, message: error.message || 'Error al eliminar colaborador.' });
  }
});
