import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { AuthRequest, authenticate, requireRoles } from '../../middleware/auth.js';
import { SettlementService } from './settlement.service.js';
import { BenefitsService } from './benefits.service.js';
import {
  getRbacMatrix,
  saveRbacMatrixToDb,
  resetRbacMatrixInDb,
  getUserModulePermission,
  requireModuleAccess,
  getEffectiveTenantSettings,
  saveTenantOperationalSettings,
} from '../../lib/system-config.js';
import { createAuditMiddleware, queryAuditLogs } from '../../lib/audit-trail.js';
import { getLimaDateInfo } from '../../lib/operations-db.js';
import { getTenantId } from './tenant-context.js';
import { getSaasConfigJson } from '../../lib/saas-config.js';
import { kitchenWarehouseRouter } from './kitchen-warehouse.routes.js';
import { kioskPublicRouter, kioskProtectedRouter } from './kiosk.routes.js';
import { advancesValesRouter } from './advances-vales.routes.js';
import { attendanceRouter } from './attendance.routes.js';
import { employeesRouter } from './employees.routes.js';
import { payrollBenefitsRouter } from './payroll-benefits.routes.js';

const router = Router();

// ==========================================
// 0. RESOLVEDOR PÚBLICO DE DOMINIOS DE EMPRESA
// ==========================================
// GET /api/v1/tenant/resolve/:identifier (Resuelve por subdominio ej. 'alphasoft', dominio personalizado ej. 'planillas.alphasoft.pe' o RUC)
router.get('/resolve/:identifier', async (req: Request, res: Response): Promise<void> => {
  try {
    const { identifier } = req.params;
    const clean = identifier.trim().toLowerCase();

    const rows: any[] = await prisma.$queryRawUnsafe(
      `SELECT id, ruc, "businessName", "tradeName", plan, status, "subdomain", "customDomain", "domainStatus", "maxEmployees" 
       FROM "Tenant" 
       WHERE LOWER(COALESCE("subdomain", '')) = $1 
          OR LOWER(COALESCE("customDomain", '')) = $1 
          OR ruc = $1
       LIMIT 1`,
      clean
    );

    if (!rows || rows.length === 0) {
      res.status(404).json({ success: false, message: `No se encontró ninguna empresa asociada a "${identifier}".` });
      return;
    }

    const t = rows[0];
    res.json({
      success: true,
      data: {
        id: t.id,
        ruc: t.ruc,
        businessName: t.businessName,
        tradeName: t.tradeName,
        plan: t.plan,
        status: t.status,
        subdomain: t.subdomain,
        customDomain: t.customDomain,
        domainStatus: t.domainStatus || 'ACTIVE',
        saasDomain: t.subdomain ? `${t.subdomain}.payroll.pe` : null,
      },
    });
  } catch (error: any) {
    console.error('Error al resolver empresa por dominio:', error);
    res.status(500).json({ success: false, message: 'Error interno al resolver empresa por dominio.' });
  }
});

router.use(kioskPublicRouter);

router.use(authenticate);

// Aislamiento SaaS: verificar tenant activo (ACTIVE | TRIAL) para usuarios no SUPER_ADMIN
router.use(async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({
        success: false,
        message: 'Se requiere seleccionar una empresa inquilina válida (X-Tenant-Id).',
      });
      return;
    }

    if (req.user?.role !== 'SUPER_ADMIN') {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { status: true },
      });
      if (!tenant) {
        res.status(404).json({ success: false, message: 'Empresa inquilina no encontrada.' });
        return;
      }
      if (tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') {
        res.status(403).json({
          success: false,
          code: 'TENANT_SUSPENDED',
          message: 'El acceso de esta empresa se encuentra suspendido o cancelado. Contacta al administrador del SaaS.',
        });
        return;
      }
    }

    next();
  } catch (err) {
    console.error('[TenantGuard] Error verificando estado del tenant:', err);
    res.status(500).json({ success: false, message: 'Error al verificar contexto de empresa.' });
  }
});

// Cortafuegos estricto: un token KIOSK_TERMINAL solo puede validar la terminal, cargar datos operativos del kiosko, desbloquear PIN y marcar asistencia
router.use((req: AuthRequest, res: Response, next: NextFunction): void => {
  if (req.user?.role === 'KIOSK_TERMINAL') {
    const allowedKioskPaths = ['/kiosk/verify', '/kiosk/live-data', '/kiosk/unlock', '/kiosk/employees/enroll', '/attendance/punch'];
    if (!allowedKioskPaths.includes(req.path)) {
      res.status(403).json({
        success: false,
        message: 'Acceso restringido: esta terminal solo está autorizada para marcaciones en modo Kiosko.',
      });
      return;
    }
  }
  next();
});

// Auditoría automática universal para todas las modificaciones (POST / PUT / PATCH / DELETE)
router.use(createAuditMiddleware((req) => getTenantId(req)));

// Sub-routers modulares de dominio (Almacén/Control Operativo y Kiosko)
router.use(kitchenWarehouseRouter);
router.use(kioskProtectedRouter);
router.use(advancesValesRouter);
router.use(attendanceRouter);
router.use(employeesRouter);
router.use(payrollBenefitsRouter);

// ==========================================
// 0.1 MATRIZ DE ROLES Y PERMISOS (RBAC DINÁMICO)
// ==========================================
router.get('/rbac', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const matrix = await getRbacMatrix(tenantId);
    res.json({ success: true, data: matrix });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al consultar matriz RBAC.' });
  }
});

router.put('/rbac', requireModuleAccess('settings', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { matrix } = req.body;
    if (!Array.isArray(matrix) || matrix.length === 0) {
      res.status(400).json({ success: false, message: 'Matriz de permisos inválida.' });
      return;
    }
    const saved = await saveRbacMatrixToDb(matrix, tenantId);
    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: 'RBAC_MATRIX_UPDATE',
        resource: 'RBAC',
        details: JSON.stringify(saved.map((r) => ({ id: r.id, permissions: r.permissions }))),
      },
    }).catch(() => {});
    res.json({ success: true, message: 'Matriz de roles y permisos guardada en base de datos.', data: saved });
  } catch (error: any) {
    console.error('Error guardando matriz RBAC:', error);
    res.status(500).json({ success: false, message: 'Error al guardar matriz RBAC.' });
  }
});

router.post('/rbac/reset', requireModuleAccess('settings', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const restored = await resetRbacMatrixInDb(tenantId);
    res.json({ success: true, message: 'Matriz RBAC restablecida a los valores oficiales.', data: restored });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al restablecer matriz RBAC.' });
  }
});

// ==========================================
// 1. DASHBOARD DE EMPRESA INQUILINA (CRUCE INTEGRAL)
// ==========================================
router.get('/dashboard', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere especificar la empresa (X-Tenant-Id).' });
      return;
    }

    const [tenant, settings] = await Promise.all([
      prisma.tenant.findUnique({
        where: { id: tenantId },
        include: {
          _count: { select: { employees: true } },
        },
      }),
      getEffectiveTenantSettings(tenantId),
    ]);

    if (!tenant) {
      res.status(404).json({ success: false, message: 'Empresa no encontrada.' });
      return;
    }

    const todayStart = getLimaDateInfo().utcDate;
    const callerRole = req.user?.role || 'EMPLOYEE';
    const [payrollPerm, advancesPerm, warehousePerm] = await Promise.all([
      getUserModulePermission(callerRole, 'payroll', tenantId),
      getUserModulePermission(callerRole, 'advances_vales', tenantId),
      getUserModulePermission(callerRole, 'warehouse', tenantId),
    ]);
    const canViewPayrollMetrics = payrollPerm === 'TOTAL' || payrollPerm === 'READ';
    const canViewAllAdvances = advancesPerm === 'TOTAL' || advancesPerm === 'READ';
    const canViewOwnAdvances = advancesPerm === 'OWN' && Boolean(req.user?.employeeId);
    const canViewWarehouse = warehousePerm === 'TOTAL' || warehousePerm === 'READ';

    const advancesWhere: any = canViewAllAdvances
      ? { tenantId, status: 'PENDING' }
      : canViewOwnAdvances
        ? { tenantId, status: 'PENDING', employeeId: req.user!.employeeId }
        : null;

    const [
      allEmployees,
      latestPeriod,
      attendancesToday,
      pendingAdvancesAgg,
      pendingValesAgg,
      warehouseItems,
      benefitRuns,
      vacSummary,
    ] = await Promise.all([
      prisma.employee.findMany({
        where: { tenantId },
        select: { status: true, basicSalary: true, hasFamilyAllowance: true },
      }),
      canViewPayrollMetrics
        ? prisma.payrollPeriod.findFirst({
            where: { tenantId },
            orderBy: { periodCode: 'desc' },
          })
        : Promise.resolve(null),
      prisma.attendanceRecord.count({
        where: {
          tenantId,
          date: { gte: todayStart },
          status: { in: ['PRESENT', 'LATE'] },
        },
      }),
      advancesWhere
        ? prisma.salaryAdvance.aggregate({
            where: advancesWhere,
            _count: { id: true },
            _sum: { amount: true },
          })
        : Promise.resolve({ _count: { id: 0 }, _sum: { amount: 0 } }),
      advancesWhere
        ? prisma.vale.aggregate({
            where: advancesWhere,
            _count: { id: true },
            _sum: { amount: true },
          })
        : Promise.resolve({ _count: { id: 0 }, _sum: { amount: 0 } }),
      canViewWarehouse
        ? prisma.warehouseItem.findMany({
            where: { tenantId, isActive: true },
            select: { currentStock: true, minimumStock: true },
          })
        : Promise.resolve([]),
      canViewPayrollMetrics
        ? BenefitsService.getStoredBenefitRuns(tenantId).catch(() => [])
        : Promise.resolve([]),
      canViewPayrollMetrics
        ? BenefitsService.computeVacationsSummary(tenantId, settings).catch(() => ({ kardex: [], records: [] }))
        : Promise.resolve({ kardex: [], records: [] }),
    ]);

    const criticalWarehouseCount = warehouseItems.filter((w) => w.currentStock <= w.minimumStock).length;
    const activeEmployeesList = allEmployees.filter((e) => e.status === 'ACTIVE');
    const activeEmployees = activeEmployeesList.length;
    const onLeaveEmployees = allEmployees.filter((e) => e.status === 'ON_LEAVE' || e.status === 'SUSPENDED').length;
    const employees = canViewPayrollMetrics ? activeEmployeesList : [];

    const totalBasicSalary = employees.reduce((sum, e) => sum + e.basicSalary, 0);
    const totalFamilyAllowance = employees.reduce((sum, e) => sum + (e.hasFamilyAllowance ? settings.asigFam : 0), 0);
    const estimatedGrossPayroll = Math.round((totalBasicSalary + totalFamilyAllowance) * 100) / 100;
    const estimatedEssaludEmployer = Math.round(estimatedGrossPayroll * (settings.essaludPct / 100) * 100) / 100;
    const latestCtsRun = benefitRuns.find((r) => r.type === 'CTS') || null;
    const latestGratiRun = benefitRuns.find((r) => r.type === 'GRATIFICATION') || null;
    const vacationAvailableDays = Math.round(vacSummary.kardex.reduce((s, r) => s + r.availableDays, 0) * 100) / 100;
    const vacationTripleRiskCount = vacSummary.kardex.filter((r) => r.tripleRisk).length;

    res.json({
      success: true,
      data: {
        tenant: {
          id: tenant.id,
          ruc: tenant.ruc,
          businessName: tenant.businessName,
          tradeName: tenant.tradeName,
          address: tenant.address,
          ubigeo: tenant.ubigeo,
          contactEmail: tenant.contactEmail,
          contactPhone: tenant.contactPhone,
          plan: tenant.plan,
          maxEmployees: tenant.maxEmployees,
        },
        metrics: {
          totalEmployees: tenant._count.employees,
          activeEmployees,
          onLeaveEmployees,
          quotaUsedPercentage: Math.min(100, Math.round((activeEmployees / tenant.maxEmployees) * 100)),
          quotaRemaining: Math.max(0, tenant.maxEmployees - activeEmployees),
          estimatedMonthlyPayroll: estimatedGrossPayroll,
          estimatedEssalud: estimatedEssaludEmployer,
          estimatedTotalLaborCost: Math.round((estimatedGrossPayroll + estimatedEssaludEmployer) * 100) / 100,
          attendancesToday,
          pendingAdvancesCount: pendingAdvancesAgg._count.id || 0,
          pendingAdvancesAmount: Math.round((pendingAdvancesAgg._sum.amount || 0) * 100) / 100,
          pendingValesCount: pendingValesAgg._count.id || 0,
          pendingValesAmount: Math.round((pendingValesAgg._sum.amount || 0) * 100) / 100,
          criticalWarehouseCount,
          vacationAvailableDays,
          vacationTripleRiskCount,
          latestCtsRun: latestCtsRun ? {
            periodCode: latestCtsRun.periodCode,
            totalNetToPay: latestCtsRun.totals.totalNetToPay,
            eligibleEmployees: latestCtsRun.totals.eligibleEmployees,
          } : null,
          latestGratificationRun: latestGratiRun ? {
            periodCode: latestGratiRun.periodCode,
            totalNetToPay: latestGratiRun.totals.totalNetToPay,
            eligibleEmployees: latestGratiRun.totals.eligibleEmployees,
          } : null,
          latestPeriod: latestPeriod ? {
            code: latestPeriod.periodCode,
            status: latestPeriod.status,
            totalNet: latestPeriod.totalNetSalary,
          } : null,
        },
      },
    });
  } catch (error: any) {
    console.error('Error al consultar dashboard del tenant:', error);
    res.status(500).json({ success: false, message: 'Error al consultar métricas de la empresa.' });
  }
});

// GET /api/v1/tenant/settings (Obtener configuración integral de la empresa y parámetros operativos)
router.get('/settings', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }
    const [tenant, settings] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: tenantId } }),
      getEffectiveTenantSettings(tenantId),
    ]);
    const callerRole = req.user?.role || '';
    const isAdminOrHr = ['SUPER_ADMIN', 'TENANT_ADMIN', 'HR_MANAGER'].includes(callerRole);
    const {
      kioskDeviceSecret: _secret,
      kioskPendingEnrollments: _pending,
      kioskAuthorizedDevices: rawDevices,
      kioskExitPin,
      biometricPassword: _bioPass,
      ...publicSettings
    } = settings as any;
    const sanitizedDevices = Array.isArray(rawDevices)
      ? rawDevices.map(({ nonce: _n, fingerprintHash: _fp, ...rest }: any) => rest)
      : [];
    const safeSettings = isAdminOrHr
      ? { ...publicSettings, kioskExitPin, kioskAuthorizedDevices: sanitizedDevices, kioskProvisioned: !!_secret }
      : { ...publicSettings, kioskProvisioned: !!_secret };
    const safeTenant = tenant
      ? (({ workeraToken: _wt, ...restTenant }: any) => ({
          ...restTenant,
          workeraConnected: Boolean(_wt),
        }))(tenant)
      : null;
    res.json({ success: true, data: { tenant: safeTenant, settings: safeSettings } });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al cargar configuración del sistema.' });
  }
});

// POST /api/v1/tenant/settings/all (Guardar parámetros de Planilla, Asistencia, Boletas y Sesión en PostgreSQL)
router.post('/settings/all', requireModuleAccess('settings', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const sanitizedBody = { ...(req.body || {}) };
    delete sanitizedBody.kioskDeviceSecret;
    delete sanitizedBody.kioskAuthorizedDevices;
    delete sanitizedBody.kioskPendingEnrollments;
    const saved = await saveTenantOperationalSettings(tenantId, sanitizedBody);
    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: 'SYSTEM_SETTINGS_UPDATE',
        resource: 'SETTINGS',
        details: JSON.stringify({ keys: Object.keys(req.body || {}) }),
      },
    }).catch(() => {});

    res.json({
      success: true,
      message: 'Configuración y parámetros del sistema guardados en servidor.',
      data: saved,
    });
  } catch (error: any) {
    console.error('Error guardando configuración:', error);
    res.status(500).json({ success: false, message: 'Error al guardar configuración del sistema.' });
  }
});

// POST /api/v1/tenant/settings/branding (Actualizar Identidad Corporativa y Configuración de Empresa)
router.post('/settings/branding', requireModuleAccess('settings', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { ruc, tradeName, businessName, address, contactPhone, contactEmail, ubigeo, logoUrl, legalRepName, legalRepDni, regime } = req.body;

    const updated = await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        ...(ruc !== undefined && String(ruc).trim().length === 11 ? { ruc: String(ruc).trim() } : {}),
        ...(tradeName !== undefined ? { tradeName: tradeName?.trim() || null } : {}),
        ...(businessName !== undefined ? { businessName: businessName?.trim() } : {}),
        ...(address !== undefined ? { address: address?.trim() || null } : {}),
        ...(contactPhone !== undefined ? { contactPhone: contactPhone?.trim() || null } : {}),
        ...(contactEmail !== undefined ? { contactEmail: contactEmail?.trim() || null } : {}),
        ...(ubigeo !== undefined ? { ubigeo: ubigeo?.trim() || null } : {}),
      }
    });

    await saveTenantOperationalSettings(tenantId, {
      ...(logoUrl !== undefined ? { logoUrl } : {}),
      ...(legalRepName !== undefined ? { legalRepName } : {}),
      ...(legalRepDni !== undefined ? { legalRepDni } : {}),
      ...(regime !== undefined ? { regime } : {}),
    });

    res.json({
      success: true,
      message: 'Configuración de la empresa actualizada exitosamente.',
      data: updated
    });
  } catch (error: any) {
    console.error('Error al actualizar identidad corporativa:', error);
    res.status(500).json({ success: false, message: 'Error al actualizar identidad corporativa.' });
  }
});

// GET /api/v1/tenant/backup/export (Exportar copia de seguridad INTEGRAL de todos los módulos en JSON)
router.get('/backup/export', requireModuleAccess('settings', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const [
      tenant,
      settings,
      rbacMatrix,
      employees,
      shifts,
      employeeShifts,
      attendance,
      payrollPeriods,
      salaryAdvances,
      vales,
      warehouseItems,
      warehouseMovements,
      dailyShiftControls,
      users,
    ] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: tenantId } }),
      getEffectiveTenantSettings(tenantId),
      getRbacMatrix(tenantId),
      prisma.employee.findMany({ where: { tenantId } }),
      prisma.shift.findMany({ where: { tenantId } }),
      prisma.employeeShift.findMany({ where: { tenantId } }),
      prisma.attendanceRecord.findMany({ where: { tenantId }, take: 5000 }),
      prisma.payrollPeriod.findMany({ where: { tenantId }, include: { details: true } }),
      prisma.salaryAdvance.findMany({ where: { tenantId } }),
      prisma.vale.findMany({ where: { tenantId } }),
      prisma.warehouseItem.findMany({ where: { tenantId } }),
      prisma.warehouseMovement.findMany({ where: { tenantId }, take: 2000 }),
      prisma.dailyShiftControl.findMany({ where: { tenantId }, include: { items: true } }),
      prisma.user.findMany({
        where: { tenantId },
        select: { id: true, email: true, fullName: true, role: true, isActive: true, employeeId: true, lastLoginAt: true, createdAt: true },
      }),
    ]);

    const settlements = await SettlementService.listSettlements(tenantId);
    const {
      kioskDeviceSecret: _backupSecret,
      kioskPendingEnrollments: _backupPending,
      ...safeBackupSettings
    } = (settings || {}) as any;
    if (Array.isArray(safeBackupSettings.kioskAuthorizedDevices)) {
      safeBackupSettings.kioskAuthorizedDevices = safeBackupSettings.kioskAuthorizedDevices.map(
        ({ nonce: _n, fingerprintHash: _fp, ...rest }: any) => rest
      );
    }
    const safeBackupTenant = tenant
      ? (({ workeraToken: _wt, ...restTenant }: any) => ({
          ...restTenant,
          workeraConnected: Boolean(_wt),
        }))(tenant)
      : null;

    res.json({
      success: true,
      data: {
        exportDate: new Date().toISOString(),
        system: 'YupayCloud RRHH - Respaldo Integral Cross-Module',
        tenant: safeBackupTenant,
        settings: safeBackupSettings,
        rbacMatrix,
        totalEmployees: employees.length,
        employees,
        users,
        shifts,
        employeeShifts,
        attendance,
        payrollPeriods,
        salaryAdvances,
        vales,
        warehouseItems,
        warehouseMovements,
        dailyShiftControls,
        settlements,
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al exportar datos.' });
  }
});

// ==========================================
// 10. GESTIÓN DE USUARIOS Y ROLES (RBAC)
// ==========================================

const ROLE_ALIAS_MAP: Record<string, string> = {
  HR_ADMIN: 'TENANT_ADMIN',
  HR_ASSISTANT: 'ATTENDANCE_SUPERVISOR',
  ACCOUNTANT: 'PAYROLL_ANALYST',
};

function normalizeUserRoleInput(rawRole: unknown): unknown {
  if (typeof rawRole !== 'string') return rawRole;
  const upper = rawRole.trim().toUpperCase();
  return ROLE_ALIAS_MAP[upper] || upper;
}

const createUserSchema = z.object({
  email: z.string().email('Formato de correo inválido'),
  fullName: z.string().min(2, 'El nombre debe tener al menos 2 caracteres'),
  password: z.string().min(6, 'La contraseña debe tener al menos 6 caracteres'),
  role: z.enum(['TENANT_ADMIN', 'HR_MANAGER', 'PAYROLL_ANALYST', 'ATTENDANCE_SUPERVISOR', 'EMPLOYEE']),
  documentNumber: z.string().optional(),
});

const updateUserSchema = z.object({
  fullName: z.string().min(2).optional(),
  role: z.enum(['TENANT_ADMIN', 'HR_MANAGER', 'PAYROLL_ANALYST', 'ATTENDANCE_SUPERVISOR', 'EMPLOYEE']).optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(6).optional(),
});

// GET /api/v1/tenant/users - Listar usuarios del tenant (respeta RBAC de Seguridad)
router.get('/users', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);

    if (!tenantId) {
      res.status(400).json({ success: false, message: 'No se pudo identificar la empresa asociada.' });
      return;
    }

    const permLevel = await getUserModulePermission(req.user?.role || 'EMPLOYEE', 'settings', tenantId);
    const whereClause: any = { tenantId };
    if (req.user?.role !== 'SUPER_ADMIN' && permLevel !== 'TOTAL' && permLevel !== 'READ') {
      if (req.user?.role === 'HR_MANAGER') {
        whereClause.OR = [{ role: 'EMPLOYEE' }, { id: req.user?.id }];
      } else {
        whereClause.id = req.user?.id;
      }
    }

    const rawUsers = await prisma.user.findMany({
      where: whereClause,
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
        employee: { select: { documentNumber: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const users = rawUsers.map((u) => ({
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      documentNumber: u.employee?.documentNumber || null,
      isActive: u.isActive,
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
    }));

    res.json({ success: true, data: users });
  } catch (error: any) {
    console.error('Error al obtener usuarios del tenant:', error);
    res.status(500).json({ success: false, message: 'Error interno al obtener usuarios.' });
  }
});

// POST /api/v1/tenant/users - Crear nuevo usuario
router.post('/users', requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'HR_MANAGER'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const normalizedBody = {
      ...(req.body || {}),
      role: normalizeUserRoleInput(req.body?.role),
    };
    const parse = createUserSchema.safeParse(normalizedBody);
    if (!parse.success) {
      res.status(400).json({
        success: false,
        message: parse.error.errors[0]?.message || 'Datos de usuario inválidos.',
        errors: parse.error.errors,
      });
      return;
    }

    const tenantId =
      req.user?.role === 'SUPER_ADMIN' && (req.body?.tenantId || req.query?.tenantId)
        ? String(req.body?.tenantId || req.query?.tenantId)
        : getTenantId(req);

    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Empresa no especificada.' });
      return;
    }

    const { email, fullName, password, role, documentNumber } = parse.data;
    if (req.user?.role === 'HR_MANAGER' && role !== 'EMPLOYEE') {
      res.status(403).json({ success: false, message: 'El perfil Jefe de RRHH solo puede crear cuentas de Colaborador (EMPLOYEE).' });
      return;
    }
    const cleanEmail = email.trim().toLowerCase();

    const existing = await prisma.user.findUnique({
      where: { email: cleanEmail },
    });
    if (existing) {
      res.status(409).json({ success: false, message: `Ya existe un usuario registrado con el correo ${cleanEmail}.` });
      return;
    }

    let linkedEmployeeId: string | undefined;
    let linkedDocNum: string | null = null;
    if (role === 'EMPLOYEE') {
      const candidateDoc = (documentNumber || cleanEmail.split('@')[0] || '').trim();
      const matchedEmp = candidateDoc
        ? await prisma.employee.findFirst({
            where: { tenantId, documentNumber: candidateDoc },
            select: { id: true, documentNumber: true },
          })
        : null;
      if (matchedEmp) {
        const alreadyLinked = await prisma.user.findFirst({
          where: { employeeId: matchedEmp.id },
          select: { id: true },
        });
        if (!alreadyLinked) {
          linkedEmployeeId = matchedEmp.id;
          linkedDocNum = matchedEmp.documentNumber;
        }
      }
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const newUser = await prisma.user.create({
      data: {
        email: cleanEmail,
        fullName: fullName.trim(),
        passwordHash,
        role,
        isActive: true,
        tenantId,
        employeeId: linkedEmployeeId || null,
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
    });

    // Auditoría
    try {
      await prisma.auditLog.create({
        data: {
          tenantId,
          userId: req.user?.id,
          userEmail: req.user?.email || 'system',
          userRole: req.user?.role || 'SYSTEM',
          action: 'USER_CREATE',
          resource: 'USERS',
          ipAddress: req.ip || null,
          userAgent: req.headers['user-agent'] || null,
          details: JSON.stringify({ createdUser: newUser.email, role: newUser.role }),
        },
      });
    } catch (auditErr) {
      console.warn('Audit log creation failed:', auditErr);
    }

    res.status(201).json({
      success: true,
      message: `Usuario ${newUser.fullName} creado exitosamente con el rol ${role}.`,
      data: { ...newUser, documentNumber: linkedDocNum },
    });
  } catch (error: any) {
    console.error('Error al crear usuario en tenant:', error);
    res.status(500).json({ success: false, message: 'Error interno al registrar usuario.' });
  }
});

// PUT /api/v1/tenant/users/:id - Actualizar usuario
router.put('/users/:id', requireRoles('SUPER_ADMIN', 'TENANT_ADMIN', 'HR_MANAGER'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const normalizedBody = {
      ...(req.body || {}),
      ...(req.body?.role !== undefined ? { role: normalizeUserRoleInput(req.body.role) } : {}),
    };
    const parse = updateUserSchema.safeParse(normalizedBody);
    if (!parse.success) {
      res.status(400).json({ success: false, message: 'Datos de actualización inválidos.' });
      return;
    }

    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ success: false, message: 'Usuario no encontrado.' });
      return;
    }

    if (req.user?.role !== 'SUPER_ADMIN' && existing.tenantId !== req.user?.tenantId) {
      res.status(403).json({ success: false, message: 'No tiene permisos para modificar este usuario.' });
      return;
    }
    if (req.user?.role === 'HR_MANAGER' && (existing.role !== 'EMPLOYEE' || (parse.data.role && parse.data.role !== 'EMPLOYEE'))) {
      res.status(403).json({ success: false, message: 'El perfil Jefe de RRHH solo puede gestionar cuentas de Colaboradores.' });
      return;
    }

    const dataToUpdate: any = {};
    if (parse.data.fullName) dataToUpdate.fullName = parse.data.fullName.trim();
    if (parse.data.role) dataToUpdate.role = parse.data.role;
    if (parse.data.isActive !== undefined) dataToUpdate.isActive = parse.data.isActive;
    if (parse.data.password && parse.data.password.trim().length >= 6) {
      dataToUpdate.passwordHash = await bcrypt.hash(parse.data.password.trim(), 10);
    }

    const updated = await prisma.user.update({
      where: { id },
      data: dataToUpdate,
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        isActive: true,
        updatedAt: true,
      },
    });

    res.json({
      success: true,
      message: 'Usuario actualizado correctamente.',
      data: updated,
    });
  } catch (error: any) {
    console.error('Error al actualizar usuario:', error);
    res.status(500).json({ success: false, message: 'Error interno al actualizar usuario.' });
  }
});

// PATCH /api/v1/tenant/users/:id/toggle-status - Alternar estado activo/inactivo
router.patch('/users/:id/toggle-status', requireRoles('SUPER_ADMIN', 'TENANT_ADMIN'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (id === req.user?.id) {
      res.status(400).json({ success: false, message: 'No puedes desactivar tu propia cuenta activa.' });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) {
      res.status(404).json({ success: false, message: 'Usuario no encontrado.' });
      return;
    }

    if (req.user?.role !== 'SUPER_ADMIN' && user.tenantId !== req.user?.tenantId) {
      res.status(403).json({ success: false, message: 'No autorizado para gestionar este usuario.' });
      return;
    }

    const updated = await prisma.user.update({
      where: { id },
      data: { isActive: !user.isActive },
      select: { id: true, email: true, fullName: true, isActive: true },
    });

    res.json({
      success: true,
      message: `El usuario ${updated.fullName} ahora está ${updated.isActive ? 'ACTIVO' : 'INACTIVO'}.`,
      data: updated,
    });
  } catch (error: any) {
    console.error('Error al cambiar estado del usuario:', error);
    res.status(500).json({ success: false, message: 'Error interno al cambiar estado.' });
  }
});

// DELETE /api/v1/tenant/users/:id - Eliminar usuario
router.delete('/users/:id', requireRoles('SUPER_ADMIN', 'TENANT_ADMIN'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (id === req.user?.id) {
      res.status(400).json({ success: false, message: 'No puedes eliminar tu propia cuenta.' });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) {
      res.status(404).json({ success: false, message: 'Usuario no encontrado.' });
      return;
    }

    if (req.user?.role !== 'SUPER_ADMIN' && user.tenantId !== req.user?.tenantId) {
      res.status(403).json({ success: false, message: 'No autorizado para eliminar este usuario.' });
      return;
    }

    await prisma.user.delete({ where: { id } });

    res.json({ success: true, message: `Usuario ${user.fullName} (${user.email}) eliminado correctamente.` });
  } catch (error: any) {
    console.error('Error al eliminar usuario:', error);
    res.status(500).json({ success: false, message: 'Error interno al eliminar usuario.' });
  }
});

// GET /api/v1/tenant/audit-logs - Historial global de auditoría de modificaciones por usuario (todos los módulos)
router.get('/audit-logs', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const role = String(req.user?.role || '').toUpperCase();
    const settingsPerm = await getUserModulePermission(role, 'settings', tenantId);
    const isPrivileged = ['SUPER_ADMIN', 'TENANT_ADMIN', 'HR_MANAGER', 'PAYROLL_ANALYST'].includes(role) || settingsPerm !== 'NONE';
    if (!isPrivileged) {
      res.status(403).json({ success: false, message: 'No tienes permisos para auditar logs del sistema.' });
      return;
    }

    const data = await queryAuditLogs({
      tenantId,
      resource: typeof req.query.resource === 'string' ? req.query.resource : undefined,
      userEmail: typeof req.query.userEmail === 'string' ? req.query.userEmail : undefined,
      action: typeof req.query.action === 'string' ? req.query.action : undefined,
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 300,
    });

    res.json({ success: true, data });
  } catch (error: any) {
    console.error('Error al consultar logs globales de auditoría:', error);
    res.status(500).json({ success: false, message: 'Error al consultar los logs de auditoría.' });
  }
});

// GET /api/v1/tenant/saas-notifications - Comunicados emitidos por el SuperAdmin hacia todas o esta empresa
router.get('/saas-notifications', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const items = await getSaasConfigJson<any[]>('SAAS_NOTIFICATIONS_LOG', []);
    const filtered = items.filter((n) => n?.targetTenantId === 'ALL' || (tenantId && n?.targetTenantId === tenantId));
    res.json({ success: true, data: filtered });
  } catch {
    res.status(500).json({ success: false, message: 'Error al consultar comunicados del sistema.' });
  }
});

// GET /api/v1/tenant/saas-invoices - Comprobantes electrónicos emitidos por la plataforma a esta empresa
router.get('/saas-invoices', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const invoices = await getSaasConfigJson<any[]>('SAAS_INVOICES_HISTORY', []);
    const filtered = tenantId ? invoices.filter((inv) => inv?.tenantId === tenantId) : [];
    res.json({ success: true, data: filtered });
  } catch {
    res.status(500).json({ success: false, message: 'Error al consultar comprobantes de suscripción.' });
  }
});

export default router;
