import { NextFunction, Request, Response } from 'express';
import { prisma } from './prisma.js';
import { AuthRequest } from '../middleware/auth.js';

interface AuditRouteRule {
  method: string;
  pattern: RegExp;
  action: string;
  resource: string;
  description: string;
  skipMiddleware?: boolean;
}

const SENSITIVE_KEYS = new Set([
  'password',
  'newpassword',
  'currentpassword',
  'confirmpassword',
  'managerpassword',
  'pin',
  'kioskexitpin',
  'kioskdevicesecret',
  'facedescriptor',
  'photodataurl',
  'photourl',
  'token',
  'kiosktoken',
]);

const AUDIT_ROUTE_RULES: AuditRouteRule[] = [
  // Rutas que ya escriben su propio AuditLog detallado (evitar duplicados)
  { method: 'PUT', pattern: /^\/rbac$/, action: 'RBAC_MATRIX_UPDATE', resource: 'RBAC', description: 'Actualización de matriz RBAC', skipMiddleware: true },
  { method: 'POST', pattern: /^\/benefits\/cts\/calculate$/, action: 'CTS_CALCULATED', resource: 'BENEFITS', description: 'Cálculo CTS semestral', skipMiddleware: true },
  { method: 'POST', pattern: /^\/benefits\/cts\/close$/, action: 'CTS_LOT_CLOSED', resource: 'BENEFITS', description: 'Cierre oficial de lote CTS', skipMiddleware: true },
  { method: 'POST', pattern: /^\/benefits\/gratification\/calculate$/, action: 'GRATIFICATION_CALCULATED', resource: 'BENEFITS', description: 'Cálculo Gratificación semestral', skipMiddleware: true },
  { method: 'POST', pattern: /^\/benefits\/vacations\/register$/, action: 'VACATION_REGISTERED', resource: 'BENEFITS', description: 'Registro de vacaciones', skipMiddleware: true },
  { method: 'POST', pattern: /^\/attendance\/weekly-schedule\/save$/, action: 'WEEKLY_SCHEDULE_SAVE', resource: 'ATTENDANCE', description: 'Guardado de horario semanal', skipMiddleware: true },
  { method: 'POST', pattern: /^\/settings\/all$/, action: 'SYSTEM_SETTINGS_UPDATE', resource: 'SETTINGS', description: 'Actualización de parámetros del sistema', skipMiddleware: true },
  { method: 'POST', pattern: /^\/attendance\/punch$/, action: 'ATTENDANCE_PUNCH', resource: 'ATTENDANCE', description: 'Marcación de asistencia', skipMiddleware: true },
  { method: 'PATCH', pattern: /^\/attendance\/[^/]+\/correct$/, action: 'ATTENDANCE_CORRECTED', resource: 'ATTENDANCE', description: 'Corrección auditada de marcación', skipMiddleware: true },
  { method: 'POST', pattern: /^\/attendance\/auto-detect-absences$/, action: 'ATTENDANCE_AUTO_ABSENCE_DETECTED', resource: 'ATTENDANCE', description: 'Detección automática de faltas', skipMiddleware: true },
  { method: 'POST', pattern: /^\/users$/, action: 'USER_CREATE', resource: 'USERS', description: 'Creación de usuario del sistema', skipMiddleware: true },
  { method: 'POST', pattern: /^\/kiosk\/devices\/[^/]+\/reconnect-link$/, action: 'KIOSK_DEVICE_RECONNECT_ISSUED', resource: 'KIOSK', description: 'Generación enlace de reconexión tablet', skipMiddleware: true },
  { method: 'POST', pattern: /^\/kiosk\/employees\/enroll$/, action: 'KIOSK_EMPLOYEE_ENROLLED', resource: 'KIOSK', description: 'Enrolamiento biométrico desde kiosko', skipMiddleware: true },
  { method: 'POST', pattern: /^\/attendance\/biometric\/test-connection$/, action: 'BIOMETRIC_TEST', resource: 'ATTENDANCE', description: 'Prueba de conexión biométrica', skipMiddleware: true },

  // Colaboradores
  { method: 'POST', pattern: /^\/employees$/, action: 'EMPLOYEE_CREATE', resource: 'EMPLOYEES', description: 'Registro de colaborador' },
  { method: 'PUT', pattern: /^\/employees\/[^/]+$/, action: 'EMPLOYEE_UPDATE', resource: 'EMPLOYEES', description: 'Modificación de ficha de colaborador' },
  { method: 'PUT', pattern: /^\/employees\/[^/]+\/biometric$/, action: 'EMPLOYEE_BIOMETRIC_ENROLLED', resource: 'EMPLOYEES', description: 'Enrolamiento biométrico facial de colaborador' },
  { method: 'DELETE', pattern: /^\/employees\/[^/]+\/biometric$/, action: 'EMPLOYEE_BIOMETRIC_REMOVED', resource: 'EMPLOYEES', description: 'Eliminación de perfil biométrico facial' },
  { method: 'POST', pattern: /^\/employees\/[^/]+\/terminate$/, action: 'EMPLOYEE_TERMINATE', resource: 'EMPLOYEES', description: 'Cese / Baja laboral de colaborador' },
  { method: 'POST', pattern: /^\/employees\/[^/]+\/settlement$/, action: 'SETTLEMENT_SAVE', resource: 'PAYROLL', description: 'Emisión / Consolidación de liquidación' },
  { method: 'POST', pattern: /^\/employees\/[^/]+\/reactivate$/, action: 'EMPLOYEE_REACTIVATE', resource: 'EMPLOYEES', description: 'Reincorporación de colaborador cesado' },

  // Planilla y Beneficios
  { method: 'POST', pattern: /^\/payroll\/calculate$/, action: 'PAYROLL_CALCULATE', resource: 'PAYROLL', description: 'Cálculo oficial de planilla del periodo' },
  { method: 'PUT', pattern: /^\/payroll\/details\/[^/]+$/, action: 'PAYROLL_DETAIL_UPDATE', resource: 'PAYROLL', description: 'Edición manual de boleta / conceptos' },
  { method: 'POST', pattern: /^\/payroll\/periods\/[^/]+\/send-bulk$/, action: 'PAYSLIP_SEND_BULK', resource: 'PAYROLL', description: 'Envío masivo de boletas' },
  { method: 'POST', pattern: /^\/payroll\/details\/[^/]+\/send-email$/, action: 'PAYSLIP_SEND_EMAIL', resource: 'PAYROLL', description: 'Envío individual de boleta por correo' },
  { method: 'POST', pattern: /^\/payroll\/details\/[^/]+\/acknowledge$/, action: 'PAYSLIP_ACKNOWLEDGE', resource: 'PAYROLL', description: 'Conformidad / firma de boleta' },
  { method: 'DELETE', pattern: /^\/benefits\/vacations\/[^/]+$/, action: 'VACATION_DELETE', resource: 'BENEFITS', description: 'Anulación de registro vacacional' },

  // Turnos y Asistencia
  { method: 'POST', pattern: /^\/attendance\/shifts\/save$/, action: 'SHIFT_SAVE', resource: 'ATTENDANCE', description: 'Creación / Edición de turno laboral' },
  { method: 'DELETE', pattern: /^\/attendance\/shifts\/[^/]+$/, action: 'SHIFT_DELETE', resource: 'ATTENDANCE', description: 'Eliminación de turno laboral' },
  { method: 'POST', pattern: /^\/attendance\/shifts\/reset$/, action: 'SHIFT_RESET', resource: 'ATTENDANCE', description: 'Restablecimiento de turnos legales' },
  { method: 'POST', pattern: /^\/attendance\/shifts\/assign$/, action: 'SHIFT_ASSIGN', resource: 'ATTENDANCE', description: 'Asignación de turno a colaborador' },
  { method: 'POST', pattern: /^\/attendance\/weekly-schedule\/clone-previous$/, action: 'WEEKLY_SCHEDULE_CLONE', resource: 'ATTENDANCE', description: 'Clonación de programación semanal' },
  { method: 'POST', pattern: /^\/attendance\/workera\//, action: 'WORKERA_SYNC', resource: 'ATTENDANCE', description: 'Configuración / Sincronización Workera' },

  // Adelantos y Vales
  { method: 'POST', pattern: /^\/advances$/, action: 'ADVANCE_CREATE', resource: 'ADVANCES', description: 'Registro de adelanto de sueldo' },
  { method: 'PATCH', pattern: /^\/advances\/[^/]+\/status$/, action: 'ADVANCE_STATUS_UPDATE', resource: 'ADVANCES', description: 'Cambio de estado de adelanto' },
  { method: 'DELETE', pattern: /^\/advances\/[^/]+$/, action: 'ADVANCE_DELETE', resource: 'ADVANCES', description: 'Eliminación de adelanto de sueldo' },
  { method: 'POST', pattern: /^\/vales$/, action: 'VALE_CREATE', resource: 'VALES', description: 'Registro de vale de consumo' },
  { method: 'PATCH', pattern: /^\/vales\/[^/]+\/status$/, action: 'VALE_STATUS_UPDATE', resource: 'VALES', description: 'Cambio de estado de vale' },
  { method: 'DELETE', pattern: /^\/vales\/[^/]+$/, action: 'VALE_DELETE', resource: 'VALES', description: 'Eliminación de vale de consumo' },

  // Almacén y Control Operativo
  { method: 'POST', pattern: /^\/warehouse\/items$/, action: 'WAREHOUSE_ITEM_SAVE', resource: 'WAREHOUSE', description: 'Registro / Edición de insumo en almacén' },
  { method: 'DELETE', pattern: /^\/warehouse\/items\/[^/]+$/, action: 'WAREHOUSE_ITEM_DELETE', resource: 'WAREHOUSE', description: 'Eliminación de insumo de almacén' },
  { method: 'POST', pattern: /^\/warehouse\/movements$/, action: 'WAREHOUSE_MOVEMENT_CREATE', resource: 'WAREHOUSE', description: 'Movimiento de kárdex en almacén' },
  { method: 'POST', pattern: /^\/control\/[^/]+\/save$/, action: 'CONTROL_SAVE', resource: 'CONTROL', description: 'Guardado de control operativo diario' },

  // Usuarios, RBAC, Configuración y Kiosko
  { method: 'POST', pattern: /^\/rbac\/reset$/, action: 'RBAC_RESET', resource: 'RBAC', description: 'Restablecimiento de matriz de permisos' },
  { method: 'POST', pattern: /^\/settings\/branding$/, action: 'BRANDING_UPDATE', resource: 'SETTINGS', description: 'Actualización de identidad corporativa' },
  { method: 'PUT', pattern: /^\/users\/[^/]+$/, action: 'USER_UPDATE', resource: 'USERS', description: 'Modificación de usuario o rol' },
  { method: 'PATCH', pattern: /^\/users\/[^/]+\/toggle-status$/, action: 'USER_TOGGLE_STATUS', resource: 'USERS', description: 'Activación / Suspensión de usuario' },
  { method: 'DELETE', pattern: /^\/users\/[^/]+$/, action: 'USER_DELETE', resource: 'USERS', description: 'Eliminación de usuario del sistema' },
  { method: 'POST', pattern: /^\/kiosk\/provisioning-link$/, action: 'KIOSK_PROVISION_LINK', resource: 'KIOSK', description: 'Generación de enlace QR de tablet' },
  { method: 'POST', pattern: /^\/kiosk\/devices\/[^/]+\/disconnect$/, action: 'KIOSK_DEVICE_DISCONNECT', resource: 'KIOSK', description: 'Desconexión de tablet kiosko' },
  { method: 'DELETE', pattern: /^\/kiosk\/pending\/[^/]+$/, action: 'KIOSK_PENDING_DELETE', resource: 'KIOSK', description: 'Eliminación de solicitud pendiente de tablet' },
  { method: 'PATCH', pattern: /^\/kiosk\/devices\/[^/]+$/, action: 'KIOSK_DEVICE_UPDATE', resource: 'KIOSK', description: 'Cambio de estado de tablet (Bloqueo/Activo)' },
  { method: 'DELETE', pattern: /^\/kiosk\/devices\/[^/]+$/, action: 'KIOSK_DEVICE_DELETE', resource: 'KIOSK', description: 'Eliminación definitiva de tablet kiosko' },
  { method: 'POST', pattern: /^\/kiosk\/rotate-secret$/, action: 'KIOSK_ROTATE_SECRET', resource: 'KIOSK', description: 'Rotación de secreto criptográfico Kiosko' },
];

export function sanitizeAuditValue(input: unknown, depth = 0): any {
  if (depth > 3 || input === null || input === undefined) return input;
  if (typeof input === 'string') {
    if (input.startsWith('data:image/') || input.length > 500) {
      return `[contenido ${input.length} chars]`;
    }
    return input;
  }
  if (typeof input !== 'object') return input;
  if (Array.isArray(input)) {
    return input.slice(0, 20).map((item) => sanitizeAuditValue(item, depth + 1));
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(input as Record<string, any>)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      out[k] = '[OCULTO]';
    } else {
      out[k] = sanitizeAuditValue(v, depth + 1);
    }
  }
  return out;
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

function resolveRule(method: string, path: string): AuditRouteRule {
  const cleanMethod = method.toUpperCase();
  const matched = AUDIT_ROUTE_RULES.find((r) => r.method === cleanMethod && r.pattern.test(path));
  if (matched) return matched;

  const segments = path.split('/').filter(Boolean);
  const firstSeg = (segments[0] || 'SYSTEM').toUpperCase();
  return {
    method: cleanMethod,
    pattern: /.*/,
    action: `${firstSeg}_${cleanMethod}`,
    resource: firstSeg,
    description: `${cleanMethod} ${path}`,
  };
}

async function fetchBeforeSnapshot(tenantId: string, method: string, path: string): Promise<any> {
  if (!['PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) return null;
  try {
    let m = path.match(/^\/employees\/([^/]+)$/);
    if (m) {
      return await prisma.employee.findFirst({
        where: { id: m[1], tenantId },
        select: { fullName: true, documentNumber: true, position: true, department: true, regime: true, basicSalary: true, fixedBonus: true, fixedCommission: true, mobilityAllowance: true, pensionSystem: true, healthSystem: true, hasSctr: true, hasLifeInsurance: true, status: true },
      });
    }
    m = path.match(/^\/payroll\/details\/([^/]+)$/);
    if (m) {
      return await prisma.payrollDetail.findFirst({
        where: { id: m[1], employee: { tenantId } },
        select: { basicSalary: true, familyAllowance: true, bonuses: true, commissions: true, mobilityAllowance: true, overtimeAmount25: true, overtimeAmount35: true, incomeTax5thCategory: true, totalDeductions: true, netSalary: true },
      });
    }
    m = path.match(/^\/users\/([^/]+?)(?:\/toggle-status)?$/);
    if (m) {
      return await prisma.user.findFirst({
        where: { id: m[1], tenantId },
        select: { email: true, fullName: true, role: true, isActive: true },
      });
    }
    m = path.match(/^\/advances\/([^/]+?)(?:\/status)?$/);
    if (m) {
      return await (prisma as any).salaryAdvance.findFirst({
        where: { id: m[1], tenantId },
        select: { code: true, employeeName: true, amount: true, status: true },
      });
    }
    m = path.match(/^\/vales\/([^/]+?)(?:\/status)?$/);
    if (m) {
      return await (prisma as any).vale.findFirst({
        where: { id: m[1], tenantId },
        select: { code: true, typeName: true, amount: true, status: true },
      });
    }
    m = path.match(/^\/warehouse\/items\/([^/]+)$/);
    if (m) {
      return await (prisma as any).warehouseItem.findFirst({
        where: { id: m[1], tenantId },
        select: { code: true, name: true, currentStock: true, unitCost: true },
      });
    }
    m = path.match(/^\/attendance\/shifts\/([^/]+)$/);
    if (m) {
      return await prisma.shift.findFirst({
        where: { id: m[1], tenantId },
        select: { name: true, startTime: true, endTime: true },
      });
    }
  } catch {
    return null;
  }
  return null;
}

export function createAuditMiddleware(resolveTenantId: (req: AuthRequest) => string | null) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    const method = req.method.toUpperCase();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      next();
      return;
    }

    const rule = resolveRule(method, req.path);
    if (rule.skipMiddleware) {
      next();
      return;
    }

    const tenantId = resolveTenantId(req);
    const beforeSnapshot = tenantId ? await fetchBeforeSnapshot(tenantId, method, req.path) : null;
    const reqBodySnapshot = sanitizeAuditValue(req.body);

    res.on('finish', () => {
      if (res.statusCode < 200 || res.statusCode >= 300 || (res.locals as any).auditLogged) {
        return;
      }
      const finalTenantId = tenantId || resolveTenantId(req);
      prisma.auditLog.create({
        data: {
          tenantId: finalTenantId,
          userId: req.user?.id || null,
          userEmail: req.user?.email || 'system',
          userRole: req.user?.role || 'SYSTEM',
          action: rule.action,
          resource: rule.resource,
          ipAddress: getClientIp(req),
          userAgent: String(req.headers['user-agent'] || '').slice(0, 250) || null,
          details: JSON.stringify({
            description: rule.description,
            method,
            path: req.path,
            ...(beforeSnapshot ? { before: beforeSnapshot } : {}),
            ...(reqBodySnapshot && Object.keys(reqBodySnapshot).length > 0 ? { payload: reqBodySnapshot } : {}),
          }),
        },
      }).catch(() => {});
    });

    next();
  };
}

export async function queryAuditLogs(params: {
  tenantId?: string;
  resource?: string;
  userEmail?: string;
  action?: string;
  from?: string;
  to?: string;
  q?: string;
  limit?: number;
}) {
  const { tenantId, resource, userEmail, action, from, to, q, limit = 250 } = params;
  const take = Math.min(1000, Math.max(20, Number(limit) || 250));

  const where: any = {};
  if (tenantId) where.tenantId = tenantId;
  if (resource && resource !== 'ALL') where.resource = resource.toUpperCase();
  if (userEmail && userEmail !== 'ALL') {
    where.userEmail = { contains: userEmail.trim(), mode: 'insensitive' };
  }
  if (action && action !== 'ALL') {
    where.action = { contains: action.trim(), mode: 'insensitive' };
  }
  if (from || to) {
    where.createdAt = {};
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
      where.createdAt.gte = new Date(`${from}T00:00:00-05:00`);
    }
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
      where.createdAt.lte = new Date(`${to}T23:59:59-05:00`);
    }
  }
  if (q && q.trim()) {
    const cleanQ = q.trim();
    where.OR = [
      { userEmail: { contains: cleanQ, mode: 'insensitive' } },
      { action: { contains: cleanQ, mode: 'insensitive' } },
      { resource: { contains: cleanQ, mode: 'insensitive' } },
      { details: { contains: cleanQ, mode: 'insensitive' } },
    ];
  }

  const [logs, totalCount, allActors, allResources] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      include: {
        tenant: { select: { id: true, businessName: true, ruc: true } },
      },
      orderBy: { createdAt: 'desc' },
      take,
    }),
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where: tenantId ? { tenantId } : {},
      select: { userEmail: true },
      distinct: ['userEmail'],
      take: 100,
    }),
    prisma.auditLog.findMany({
      where: tenantId ? { tenantId } : {},
      select: { resource: true },
      distinct: ['resource'],
      take: 50,
    }),
  ]);

  const formatted = logs.map((l) => {
    let parsed: any = null;
    try {
      parsed = l.details ? JSON.parse(l.details) : null;
    } catch {
      parsed = null;
    }
    return {
      id: l.id,
      tenantId: l.tenantId,
      tenantName: l.tenant?.businessName || null,
      userId: l.userId,
      userEmail: l.userEmail,
      userRole: l.userRole,
      action: l.action,
      resource: l.resource,
      ipAddress: l.ipAddress,
      userAgent: l.userAgent,
      createdAt: l.createdAt,
      details: parsed ?? l.details,
    };
  });

  return {
    logs: formatted,
    totalCount,
    distinctUsers: allActors.map((a) => a.userEmail).filter(Boolean).sort(),
    distinctResources: allResources.map((r) => r.resource).filter(Boolean).sort(),
  };
}
