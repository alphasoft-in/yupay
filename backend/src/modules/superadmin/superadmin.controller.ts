import { Router, Response } from 'express';
import bcrypt from 'bcrypt';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { AuthRequest, authenticate, requireSuperAdmin } from '../../middleware/auth.js';
import { queryAuditLogs } from '../../lib/audit-trail.js';
import { uploadBufferToS3, downloadBufferFromS3 } from '../../lib/s3-storage.js';
import {
  parseCdtPfx,
  buildSunatInvoiceXml,
  signSunatXml,
  sendBillToSunat,
} from '../../lib/sunat-billing.service.js';
import {
  DEFAULT_SAAS_PLANS,
  getSaasConfigJson,
  saveSaasConfigJson,
  resolvePlanFromCatalog,
  resolvePlanMaxEmployees,
} from '../../lib/saas-config.js';

const router = Router();

router.use(authenticate, requireSuperAdmin);

const createTenantSchema = z.object({
  ruc: z.string().regex(/^\d{11}$/, 'El RUC debe tener exactamente 11 dígitos numéricos'),
  businessName: z.string().min(2, 'La Razón Social es obligatoria'),
  tradeName: z.string().optional(),
  plan: z.string().trim().min(2).default('PRO').transform((v) => v.toUpperCase()),
  maxEmployees: z.number().int().positive().optional(),
  contactEmail: z.string().email('Correo de contacto inválido').optional().or(z.literal('')),
  contactPhone: z.string().optional(),
  address: z.string().optional(),
  ubigeo: z.string().optional(),
  subdomain: z.string().regex(/^[a-z0-9-]{2,40}$/).optional().or(z.literal('')),
  adminEmail: z.string().email().optional().or(z.literal('')),
  adminPassword: z.string().min(6).optional().or(z.literal('')),
  adminFullName: z.string().optional(),
});

// GET /api/v1/superadmin/metrics
router.get('/metrics', async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const [totalTenants, activeTenants, totalUsers, planGroups] = await Promise.all([
      prisma.tenant.count(),
      prisma.tenant.count({ where: { status: { in: ['ACTIVE', 'TRIAL'] } } }),
      prisma.user.count(),
      prisma.tenant.groupBy({
        by: ['plan'],
        _count: { plan: true },
      }),
    ]);

    res.json({
      success: true,
      data: {
        totalTenants,
        activeTenants,
        totalUsers,
        plansDistribution: planGroups.map((g) => ({
          plan: g.plan,
          count: g._count.plan,
        })),
        systemHealth: 'OPERATIONAL',
        platformVersion: '2.0.0-SAAS',
      },
    });
  } catch (error) {
    console.error('[SuperAdmin] Error obteniendo métricas SaaS:', error);
    res.status(500).json({ success: false, message: 'Error al consultar métricas del SaaS.' });
  }
});

// GET /api/v1/superadmin/tenants
router.get('/tenants', async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenants = await prisma.tenant.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: { users: true, employees: true },
        },
      },
    });

    const data = tenants.map((t) => ({
      id: t.id,
      ruc: t.ruc,
      businessName: t.businessName,
      tradeName: t.tradeName,
      plan: t.plan,
      status: t.status,
      maxEmployees: t.maxEmployees,
      usersCount: t._count.users,
      employeesCount: t._count.employees,
      contactEmail: t.contactEmail,
      contactPhone: t.contactPhone,
      address: t.address,
      ubigeo: t.ubigeo,
      subdomain: t.subdomain,
      customDomain: t.customDomain,
      domainStatus: t.domainStatus,
      createdAt: t.createdAt.toISOString(),
    }));

    res.json({ success: true, data });
  } catch (error) {
    console.error('[SuperAdmin] Error listando empresas:', error);
    res.status(500).json({ success: false, message: 'Error al listar empresas inquilinas.' });
  }
});

// POST /api/v1/superadmin/tenants
router.post('/tenants', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const parsed = createTenantSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || 'Datos inválidos para registrar empresa.',
        errors: parsed.error.errors,
      });
      return;
    }

    const input = parsed.data;
    const existing = await prisma.tenant.findUnique({ where: { ruc: input.ruc } });
    if (existing) {
      res.status(409).json({ success: false, message: `Ya existe una empresa registrada con el RUC ${input.ruc}.` });
      return;
    }

    const cleanSubdomain = input.subdomain?.trim().toLowerCase() || null;
    if (cleanSubdomain) {
      const subExists = await prisma.tenant.findUnique({ where: { subdomain: cleanSubdomain } });
      if (subExists) {
        res.status(409).json({ success: false, message: `El subdominio "${cleanSubdomain}" ya está en uso.` });
        return;
      }
    }

    const effectiveMaxEmployees = await resolvePlanMaxEmployees(input.plan, input.maxEmployees);

    const created = await prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          ruc: input.ruc,
          businessName: input.businessName.trim(),
          tradeName: input.tradeName?.trim() || null,
          plan: input.plan,
          status: 'ACTIVE',
          maxEmployees: effectiveMaxEmployees,
          contactEmail: input.contactEmail?.trim() || null,
          contactPhone: input.contactPhone?.trim() || null,
          address: input.address?.trim() || null,
          ubigeo: input.ubigeo?.trim() || null,
          subdomain: cleanSubdomain,
        },
      });

      if (input.adminEmail && input.adminPassword) {
        const passwordHash = await bcrypt.hash(input.adminPassword, 10);
        await tx.user.create({
          data: {
            email: input.adminEmail.trim().toLowerCase(),
            passwordHash,
            fullName: input.adminFullName?.trim() || `Admin ${tenant.tradeName || tenant.businessName}`,
            role: 'TENANT_ADMIN',
            isActive: true,
            tenantId: tenant.id,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          tenantId: tenant.id,
          userId: req.user?.id,
          userEmail: req.user?.email || 'superadmin',
          userRole: req.user?.role || 'SUPER_ADMIN',
          action: 'TENANT_CREATE',
          resource: 'TENANT',
          details: JSON.stringify({ ruc: tenant.ruc, businessName: tenant.businessName, plan: tenant.plan }),
        },
      });

      return tenant;
    });

    res.status(201).json({
      success: true,
      message: `Empresa "${created.businessName}" registrada correctamente.`,
      data: created,
    });
  } catch (error: any) {
    console.error('[SuperAdmin] Error creando empresa:', error);
    res.status(500).json({ success: false, message: 'Error al registrar la empresa.' });
  }
});

// PATCH /api/v1/superadmin/tenants/:id/status
router.patch('/tenants/:id/status', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const status = String(req.body?.status || '').trim().toUpperCase();
    if (!['ACTIVE', 'TRIAL', 'SUSPENDED', 'CANCELLED'].includes(status)) {
      res.status(400).json({ success: false, message: 'Estado inválido. Use ACTIVE, TRIAL, SUSPENDED o CANCELLED.' });
      return;
    }

    const updated = await prisma.tenant.update({
      where: { id },
      data: { status },
    });

    await prisma.auditLog.create({
      data: {
        tenantId: updated.id,
        userId: req.user?.id,
        userEmail: req.user?.email || 'superadmin',
        userRole: req.user?.role || 'SUPER_ADMIN',
        action: status === 'SUSPENDED' ? 'TENANT_SUSPEND' : 'TENANT_STATUS_UPDATE',
        resource: 'TENANT',
        details: JSON.stringify({ status }),
      },
    }).catch(() => {});

    res.json({ success: true, data: updated });
  } catch (error) {
    console.error('[SuperAdmin] Error actualizando estado:', error);
    res.status(500).json({ success: false, message: 'Error al actualizar estado de la empresa.' });
  }
});

// PATCH /api/v1/superadmin/tenants/:id/plan
router.patch('/tenants/:id/plan', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const plan = String(req.body?.plan || '').trim().toUpperCase();
    const reason = String(req.body?.reason || '').trim();
    const customMaxEmployees = req.body?.customMaxEmployees ? Number(req.body.customMaxEmployees) : undefined;

    const catalogMatch = await resolvePlanFromCatalog(plan);
    if (!catalogMatch && !['STARTER', 'PRO', 'ENTERPRISE'].includes(plan)) {
      res.status(400).json({ success: false, message: `El plan "${plan}" no existe en el catálogo de planes SaaS.` });
      return;
    }

    const maxEmployees = await resolvePlanMaxEmployees(plan, customMaxEmployees);

    const currentEmployees = await prisma.employee.count({ where: { tenantId: id } });
    const updated = await prisma.tenant.update({
      where: { id },
      data: { plan, maxEmployees },
    });

    await prisma.auditLog.create({
      data: {
        tenantId: updated.id,
        userId: req.user?.id,
        userEmail: req.user?.email || 'superadmin',
        userRole: req.user?.role || 'SUPER_ADMIN',
        action: 'TENANT_PLAN_MIGRATE',
        resource: 'TENANT',
        details: JSON.stringify({ plan, maxEmployees, reason }),
      },
    }).catch(() => {});

    const warning = currentEmployees > maxEmployees
      ? `La empresa tiene actualmente ${currentEmployees} colaboradores, lo cual excede el nuevo límite de ${maxEmployees}.`
      : undefined;

    res.json({
      success: true,
      message: `Plan actualizado a ${plan} (máx. ${maxEmployees} colaboradores).`,
      data: updated,
      ...(warning ? { warning } : {}),
    });
  } catch (error) {
    console.error('[SuperAdmin] Error migrando plan:', error);
    res.status(500).json({ success: false, message: 'Error al migrar el plan de la empresa.' });
  }
});

// PATCH /api/v1/superadmin/tenants/:id/domain
router.patch('/tenants/:id/domain', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const subdomain = req.body?.subdomain ? String(req.body.subdomain).trim().toLowerCase() : null;
    const customDomain = req.body?.customDomain ? String(req.body.customDomain).trim().toLowerCase() : null;
    const domainStatus = String(req.body?.domainStatus || 'ACTIVE').trim().toUpperCase();

    if (subdomain) {
      const conflict = await prisma.tenant.findFirst({
        where: { subdomain, NOT: { id } },
      });
      if (conflict) {
        res.status(409).json({ success: false, message: `El subdominio "${subdomain}" ya pertenece a otra empresa.` });
        return;
      }
    }

    if (customDomain) {
      const conflict = await prisma.tenant.findFirst({
        where: { customDomain, NOT: { id } },
      });
      if (conflict) {
        res.status(409).json({ success: false, message: `El dominio "${customDomain}" ya pertenece a otra empresa.` });
        return;
      }
    }

    const updated = await prisma.tenant.update({
      where: { id },
      data: { subdomain, customDomain, domainStatus },
    });

    res.json({
      success: true,
      message: 'Configuración de dominio actualizada.',
      data: updated,
    });
  } catch (error) {
    console.error('[SuperAdmin] Error actualizando dominio:', error);
    res.status(500).json({ success: false, message: 'Error al actualizar dominio de la empresa.' });
  }
});

// GET /api/v1/superadmin/audit-logs
router.get('/audit-logs', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const result = await queryAuditLogs({
      tenantId: req.query.tenantId ? String(req.query.tenantId) : undefined,
      resource: req.query.resource ? String(req.query.resource) : undefined,
      userEmail: req.query.userEmail ? String(req.query.userEmail) : undefined,
      from: req.query.from ? String(req.query.from) : undefined,
      to: req.query.to ? String(req.query.to) : undefined,
      q: req.query.q ? String(req.query.q) : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 250,
    });
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('[SuperAdmin] Error consultando auditoría global:', error);
    res.status(500).json({ success: false, message: 'Error al consultar registros de auditoría.' });
  }
});

// ============================================================================
// CONFIGURACIÓN GLOBAL DEL SAAS (Usuarios, Roles/Permisos, Planes, Facturación)
// ============================================================================

const DEFAULT_SAAS_RBAC = {
  SUPER_ADMIN: { tenants: 'TOTAL', users: 'TOTAL', plans: 'TOTAL', billing: 'TOTAL', audit: 'TOTAL', settings: 'TOTAL' },
  TENANT_ADMIN: { dashboard: 'TOTAL', employees: 'TOTAL', payroll: 'TOTAL', attendance: 'TOTAL', advances: 'TOTAL', settings: 'TOTAL', users: 'TOTAL' },
  HR_MANAGER: { dashboard: 'TOTAL', employees: 'TOTAL', payroll: 'LECTURA', attendance: 'TOTAL', advances: 'TOTAL', settings: 'LECTURA', users: 'LECTURA' },
  PAYROLL_ANALYST: { dashboard: 'LECTURA', employees: 'LECTURA', payroll: 'TOTAL', attendance: 'LECTURA', advances: 'TOTAL', settings: 'SIN_ACCESO', users: 'SIN_ACCESO' },
  ATTENDANCE_SUPERVISOR: { dashboard: 'LECTURA', employees: 'LECTURA', payroll: 'SIN_ACCESO', attendance: 'TOTAL', advances: 'SIN_ACCESO', settings: 'SIN_ACCESO', users: 'SIN_ACCESO' },
  EMPLOYEE: { dashboard: 'LECTURA', employees: 'SIN_ACCESO', payroll: 'LECTURA', attendance: 'LECTURA', advances: 'LECTURA', settings: 'SIN_ACCESO', users: 'SIN_ACCESO' },
};

const DEFAULT_BILLING_CONFIG = {
  emitterRuc: '20612026387',
  emitterBusinessName: 'ALPHASOFT INNOVATION TECHNOLOGY E.I.R.L.',
  emitterAddress: 'Lima, Perú',
  provider: 'SUNAT_DIRECTO_CDT',
  environment: 'BETA',
  solUser: '',
  solPassword: '',
  cdtCertificateName: '',
  cdtS3Uri: '',
  cdtPassword: '',
  cdtSubject: '',
  cdtValidTo: '',
  apiUrl: '',
  apiToken: '',
  facturaSeries: 'F001',
  boletaSeries: 'B001',
  igvPercent: 18,
  currency: 'PEN',
  autoIssueOnPlanChange: false,
};

// GET /api/v1/superadmin/users (Usuarios globales de la plataforma SaaS)
router.get('/users', async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const users = await prisma.user.findMany({
      where: { OR: [{ tenantId: null }, { role: 'SUPER_ADMIN' }] },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
      },
    });
    res.json({ success: true, data: users });
  } catch (error) {
    console.error('[SuperAdmin] Error listando usuarios globales:', error);
    res.status(500).json({ success: false, message: 'Error al listar usuarios del SaaS.' });
  }
});

// POST /api/v1/superadmin/users
router.post('/users', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const fullName = String(req.body?.fullName || '').trim();
    const password = String(req.body?.password || '');
    const role = String(req.body?.role || 'SUPER_ADMIN').trim().toUpperCase();

    if (!email || !fullName || password.length < 6) {
      res.status(400).json({ success: false, message: 'Correo, nombre completo y contraseña (mín. 6 caracteres) son obligatorios.' });
      return;
    }

    const exists = await prisma.user.findUnique({ where: { email } });
    if (exists) {
      res.status(409).json({ success: false, message: 'Ya existe un usuario registrado con ese correo.' });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const created = await prisma.user.create({
      data: {
        email,
        fullName,
        passwordHash,
        role,
        isActive: true,
        tenantId: null,
      },
      select: { id: true, email: true, fullName: true, role: true, isActive: true, createdAt: true },
    });

    res.status(201).json({ success: true, message: 'Usuario global creado.', data: created });
  } catch (error) {
    console.error('[SuperAdmin] Error creando usuario global:', error);
    res.status(500).json({ success: false, message: 'Error al crear usuario global.' });
  }
});

// PATCH /api/v1/superadmin/users/:id/toggle-status
router.patch('/users/:id/toggle-status', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (req.user?.id === id) {
      res.status(400).json({ success: false, message: 'No puedes desactivar tu propia cuenta.' });
      return;
    }
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) {
      res.status(404).json({ success: false, message: 'Usuario no encontrado.' });
      return;
    }
    const updated = await prisma.user.update({
      where: { id },
      data: { isActive: !target.isActive },
      select: { id: true, email: true, fullName: true, role: true, isActive: true },
    });
    res.json({ success: true, data: updated });
  } catch (error) {
    console.error('[SuperAdmin] Error cambiando estado de usuario:', error);
    res.status(500).json({ success: false, message: 'Error al cambiar estado del usuario.' });
  }
});

// DELETE /api/v1/superadmin/users/:id
router.delete('/users/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    if (req.user?.id === id) {
      res.status(400).json({ success: false, message: 'No puedes eliminar tu propia cuenta.' });
      return;
    }
    await prisma.user.delete({ where: { id } });
    res.json({ success: true, message: 'Usuario eliminado.' });
  } catch (error) {
    console.error('[SuperAdmin] Error eliminando usuario:', error);
    res.status(500).json({ success: false, message: 'Error al eliminar usuario.' });
  }
});

// GET /api/v1/superadmin/rbac
router.get('/rbac', async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const matrix = await getSaasConfigJson('SAAS_DEFAULT_RBAC_MATRIX', DEFAULT_SAAS_RBAC);
    res.json({ success: true, data: matrix });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al cargar matriz de roles y permisos.' });
  }
});

// PUT /api/v1/superadmin/rbac
router.put('/rbac', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const saved = await saveSaasConfigJson('SAAS_DEFAULT_RBAC_MATRIX', 'Matriz Global RBAC SaaS', req.body || DEFAULT_SAAS_RBAC);
    res.json({ success: true, message: 'Matriz de roles y permisos guardada.', data: saved });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al guardar matriz de roles y permisos.' });
  }
});

// GET /api/v1/superadmin/plans
router.get('/plans', async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const plans = await getSaasConfigJson('SAAS_PLANS_CATALOG', DEFAULT_SAAS_PLANS);
    res.json({ success: true, data: plans });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al obtener planes SaaS.' });
  }
});

// POST /api/v1/superadmin/plans (Crear o actualizar plan SaaS)
router.post('/plans', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const code = String(req.body?.code || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '');
    const name = String(req.body?.name || '').trim();
    if (!code || !name) {
      res.status(400).json({ success: false, message: 'Código y nombre del plan son obligatorios.' });
      return;
    }

    const plans = await getSaasConfigJson<any[]>('SAAS_PLANS_CATALOG', DEFAULT_SAAS_PLANS);
    const planObj = {
      code,
      name,
      badge: String(req.body?.badge || '').trim() || 'Plan SaaS',
      monthlyPrice: Number(req.body?.monthlyPrice || 0),
      annualPrice: Number(req.body?.annualPrice || 0),
      maxEmployees: Number(req.body?.maxEmployees || 50),
      features: Array.isArray(req.body?.features)
        ? req.body.features
        : String(req.body?.features || '')
            .split(',')
            .map((s: string) => s.trim())
            .filter(Boolean),
      isActive: req.body?.isActive !== false,
    };

    const idx = plans.findIndex((p) => p.code === code);
    if (idx >= 0) {
      plans[idx] = planObj;
    } else {
      plans.push(planObj);
    }

    await saveSaasConfigJson('SAAS_PLANS_CATALOG', 'Catálogo de Planes SaaS', plans);
    res.json({ success: true, message: `Plan ${code} guardado correctamente.`, data: plans });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al guardar plan SaaS.' });
  }
});

// DELETE /api/v1/superadmin/plans/:code
router.delete('/plans/:code', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    const plans = await getSaasConfigJson<any[]>('SAAS_PLANS_CATALOG', DEFAULT_SAAS_PLANS);
    const filtered = plans.filter((p) => p.code !== code);
    await saveSaasConfigJson('SAAS_PLANS_CATALOG', 'Catálogo de Planes SaaS', filtered);
    res.json({ success: true, message: `Plan ${code} eliminado.`, data: filtered });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al eliminar plan SaaS.' });
  }
});

// GET /api/v1/superadmin/billing-config
router.get('/billing-config', async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const cfg = await getSaasConfigJson('SAAS_ELECTRONIC_BILLING_CONFIG', DEFAULT_BILLING_CONFIG);
    res.json({ success: true, data: cfg });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al cargar configuración de facturación electrónica.' });
  }
});

// PUT /api/v1/superadmin/billing-config
router.put('/billing-config', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const current = await getSaasConfigJson('SAAS_ELECTRONIC_BILLING_CONFIG', DEFAULT_BILLING_CONFIG);
    const updated = { ...current, ...(req.body || {}) };
    await saveSaasConfigJson('SAAS_ELECTRONIC_BILLING_CONFIG', 'Configuración Facturación Electrónica SaaS', updated);
    res.json({ success: true, message: 'Configuración de facturación electrónica guardada.', data: updated });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al guardar configuración de facturación electrónica.' });
  }
});

// GET /api/v1/superadmin/invoices
router.get('/invoices', async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invoices = await getSaasConfigJson<any[]>('SAAS_INVOICES_HISTORY', []);
    res.json({ success: true, data: invoices });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al listar comprobantes electrónicos.' });
  }
});

// POST /api/v1/superadmin/billing-config/cdt (Subir y validar Certificado Digital Tributario .pfx/.p12)
router.post('/billing-config/cdt', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const fileName = String(req.body?.fileName || 'cdt_sunat.pfx').trim();
    const pfxBase64Raw = String(req.body?.pfxBase64 || '').trim();
    const cdtPassword = String(req.body?.password || '');

    if (!pfxBase64Raw || !cdtPassword) {
      res.status(400).json({ success: false, message: 'El archivo .pfx/.p12 y su contraseña son obligatorios.' });
      return;
    }

    const cleanBase64 = pfxBase64Raw.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    const pfxBuffer = Buffer.from(cleanBase64, 'base64');
    if (pfxBuffer.length === 0) {
      res.status(400).json({ success: false, message: 'El archivo CDT está vacío o corrupto.' });
      return;
    }

    let parsed;
    try {
      parsed = parseCdtPfx(pfxBuffer, cdtPassword);
    } catch (err: any) {
      res.status(400).json({
        success: false,
        message: `No se pudo abrir el certificado CDT (verifica la contraseña o formato .pfx/.p12): ${err?.message || ''}`,
      });
      return;
    }

    const s3Key = `billing/cdt/${Date.now()}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const s3Uri = await uploadBufferToS3(s3Key, pfxBuffer, 'application/x-pkcs12');
    if (!s3Uri) {
      res.status(500).json({ success: false, message: 'No se pudo almacenar el certificado CDT en Object Storage (S3).' });
      return;
    }

    const current = await getSaasConfigJson('SAAS_ELECTRONIC_BILLING_CONFIG', DEFAULT_BILLING_CONFIG);
    const updated = {
      ...current,
      cdtCertificateName: fileName,
      cdtS3Uri: s3Uri,
      cdtPassword,
      cdtSubject: parsed.subject,
      cdtValidTo: parsed.validTo,
    };
    await saveSaasConfigJson('SAAS_ELECTRONIC_BILLING_CONFIG', 'Configuración Facturación Electrónica SaaS', updated);

    res.json({
      success: true,
      message: `Certificado CDT validado (${parsed.subject}) y guardado de forma segura.`,
      data: updated,
    });
  } catch (error) {
    console.error('[SuperAdmin] Error subiendo CDT:', error);
    res.status(500).json({ success: false, message: 'Error al procesar certificado CDT.' });
  }
});

// POST /api/v1/superadmin/invoices (Emitir Factura/Boleta Electrónica a Empresa)
router.post('/invoices', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = String(req.body?.tenantId || '').trim();
    const documentType = String(req.body?.documentType || 'FACTURA').toUpperCase() === 'BOLETA' ? 'BOLETA' : 'FACTURA';
    const description = String(req.body?.description || 'Suscripción Mensual Plataforma YupayCloud SaaS').trim();
    const totalAmount = Number(req.body?.amount || 0);

    if (!tenantId || totalAmount <= 0) {
      res.status(400).json({ success: false, message: 'Selecciona una empresa y un monto válido mayor a 0.' });
      return;
    }

    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) {
      res.status(404).json({ success: false, message: 'Empresa no encontrada.' });
      return;
    }

    const cfg = await getSaasConfigJson('SAAS_ELECTRONIC_BILLING_CONFIG', DEFAULT_BILLING_CONFIG);
    const invoices = await getSaasConfigJson<any[]>('SAAS_INVOICES_HISTORY', []);
    const series = documentType === 'FACTURA' ? (cfg.facturaSeries || 'F001') : (cfg.boletaSeries || 'B001');
    const sameSeriesCount = invoices.filter((i) => i.series === series).length + 1;
    const correlative = String(sameSeriesCount).padStart(8, '0');
    const igvRate = Number(cfg.igvPercent ?? 18) / 100;
    const subtotal = Number((totalAmount / (1 + igvRate)).toFixed(2));
    const igv = Number((totalAmount - subtotal).toFixed(2));

    let sunatStatus = 'DEMO_BETA';
    let sunatCode = 'DEMO';
    let sunatMessage = 'Comprobante emitido en modo DEMO (BETA). Sube tu CDT y Usuario SOL para envío real a SUNAT.';
    let xmlS3Uri: string | null = null;
    let cdrS3Uri: string | null = null;

    const docTypeCode = documentType === 'FACTURA' ? '01' : '03';
    const now = new Date();
    const limaNow = new Date(now.getTime() - 5 * 60 * 60 * 1000);
    const issueDate = limaNow.toISOString().slice(0, 10);
    const issueTime = limaNow.toISOString().slice(11, 19);
    const emitterRuc = cfg.emitterRuc || '20612026387';
    const fileName = `${emitterRuc}-${docTypeCode}-${series}-${correlative}`;

    const rawXml = buildSunatInvoiceXml({
      documentTypeCode: docTypeCode,
      series,
      correlative,
      issueDate,
      issueTime,
      currency: cfg.currency || 'PEN',
      emitterRuc,
      emitterBusinessName: cfg.emitterBusinessName || 'ALPHASOFT INNOVATION TECHNOLOGY E.I.R.L.',
      emitterAddress: cfg.emitterAddress || 'Lima, Perú',
      emitterUbigeo: (cfg as any).emitterUbigeo || '150101',
      customerDocType: tenant.ruc.length === 11 ? '6' : '1',
      customerDocNumber: tenant.ruc,
      customerBusinessName: tenant.businessName,
      description,
      subtotal,
      igv,
      total: Number(totalAmount.toFixed(2)),
      igvPercent: Number(cfg.igvPercent ?? 18),
    });

    if (
      cfg.provider === 'SUNAT_DIRECTO_CDT' &&
      emitterRuc &&
      cfg.solUser &&
      cfg.solPassword &&
      cfg.cdtS3Uri &&
      cfg.cdtPassword
    ) {
      const pfxBuffer = await downloadBufferFromS3(cfg.cdtS3Uri);
      if (pfxBuffer) {
        const signedXml = signSunatXml(rawXml, pfxBuffer, cfg.cdtPassword);
        xmlS3Uri = await uploadBufferToS3(`billing/xml/${fileName}.xml`, Buffer.from(signedXml, 'utf8'), 'application/xml');

        const sunatResp = await sendBillToSunat({
          environment: cfg.environment === 'PRODUCCION' ? 'PRODUCCION' : 'BETA',
          emitterRuc,
          solUser: cfg.solUser,
          solPassword: cfg.solPassword,
          fileName,
          signedXml,
        });

        sunatStatus = sunatResp.sunatStatus;
        sunatCode = sunatResp.responseCode;
        sunatMessage = sunatResp.description;

        if (sunatResp.cdrXml) {
          cdrS3Uri = await uploadBufferToS3(
            `billing/cdr/R-${fileName}.xml`,
            Buffer.from(sunatResp.cdrXml, 'utf8'),
            'application/xml'
          );
        }
      } else {
        sunatStatus = 'ERROR_CDT';
        sunatMessage = 'No se pudo descargar el certificado CDT desde Object Storage.';
      }
    } else {
      // Modo DEMO (BETA): generar y almacenar el XML UBL 2.1 de demostración
      xmlS3Uri = await uploadBufferToS3(`billing/xml/${fileName}.xml`, Buffer.from(rawXml, 'utf8'), 'application/xml');
    }

    const invoice = {
      id: `INV-${Date.now()}`,
      documentType,
      series,
      correlative,
      number: `${series}-${correlative}`,
      tenantId: tenant.id,
      tenantRuc: tenant.ruc,
      tenantBusinessName: tenant.businessName,
      description,
      currency: cfg.currency || 'PEN',
      subtotal,
      igv,
      total: Number(totalAmount.toFixed(2)),
      provider: cfg.provider || 'SUNAT_DIRECTO_CDT',
      environment: cfg.environment || 'BETA',
      sunatStatus,
      sunatCode,
      sunatMessage,
      xmlS3Uri,
      cdrS3Uri,
      issuedAt: new Date().toISOString(),
      issuedBy: req.user?.email || 'superadmin',
    };

    const updatedList = [invoice, ...invoices];
    await saveSaasConfigJson('SAAS_INVOICES_HISTORY', 'Historial Comprobantes Electrónicos SaaS', updatedList);
    res.status(201).json({ success: true, message: `Comprobante ${invoice.number}: ${sunatStatus}.`, data: invoice });
  } catch (error) {
    console.error('[SuperAdmin] Error emitiendo comprobante:', error);
    res.status(500).json({ success: false, message: 'Error al emitir comprobante electrónico.' });
  }
});

// GET /api/v1/superadmin/invoices/:id/xml
router.get('/invoices/:id/xml', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invoices = await getSaasConfigJson<any[]>('SAAS_INVOICES_HISTORY', []);
    const inv = invoices.find((i) => i.id === req.params.id);
    if (!inv?.xmlS3Uri) {
      res.status(404).json({ success: false, message: 'XML firmado no disponible para este comprobante.' });
      return;
    }
    const buf = await downloadBufferFromS3(inv.xmlS3Uri);
    if (!buf) {
      res.status(404).json({ success: false, message: 'No se pudo recuperar el XML desde S3.' });
      return;
    }
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${inv.number}.xml"`);
    res.send(buf);
  } catch {
    res.status(500).json({ success: false, message: 'Error al descargar XML.' });
  }
});

// GET /api/v1/superadmin/invoices/:id/cdr
router.get('/invoices/:id/cdr', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invoices = await getSaasConfigJson<any[]>('SAAS_INVOICES_HISTORY', []);
    const inv = invoices.find((i) => i.id === req.params.id);
    if (!inv?.cdrS3Uri) {
      res.status(404).json({ success: false, message: 'CDR de SUNAT no disponible para este comprobante.' });
      return;
    }
    const buf = await downloadBufferFromS3(inv.cdrS3Uri);
    if (!buf) {
      res.status(404).json({ success: false, message: 'No se pudo recuperar el CDR desde S3.' });
      return;
    }
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="R-${inv.number}.xml"`);
    res.send(buf);
  } catch {
    res.status(500).json({ success: false, message: 'Error al descargar CDR.' });
  }
});

// POST /api/v1/superadmin/invoices/:id/send-email
router.post('/invoices/:id/send-email', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const invoices = await getSaasConfigJson<any[]>('SAAS_INVOICES_HISTORY', []);
    const inv = invoices.find((i) => i.id === req.params.id);
    if (!inv) {
      res.status(404).json({ success: false, message: 'Comprobante no encontrado.' });
      return;
    }

    const toEmail = String(req.body?.email || '').trim();
    if (!toEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toEmail)) {
      res.status(400).json({ success: false, message: 'Ingrese un correo electrónico válido.' });
      return;
    }

    const cfg = await getSaasConfigJson<any>('SAAS_ELECTRONIC_BILLING_CONFIG', {});
    const emitterName = cfg.emitterBusinessName || 'ALPHASOFT INNOVATION TECHNOLOGY E.I.R.L.';
    const emitterRuc = cfg.emitterRuc || '20612026387';
    const host = process.env.SMTP_HOST || '';
    const user = process.env.SMTP_USER || '';
    const pass = process.env.SMTP_PASS || '';

    if (!host || !user || !pass) {
      res.json({
        success: true,
        simulated: true,
        message: `SMTP no configurado en el servidor. Se preparó el envío para ${toEmail}.`,
      });
      return;
    }

    const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = [];
    if (inv.xmlS3Uri) {
      const xmlBuf = await downloadBufferFromS3(inv.xmlS3Uri).catch(() => null);
      if (xmlBuf) attachments.push({ filename: `${inv.number}.xml`, content: xmlBuf, contentType: 'application/xml' });
    }
    if (inv.cdrS3Uri) {
      const cdrBuf = await downloadBufferFromS3(inv.cdrS3Uri).catch(() => null);
      if (cdrBuf) attachments.push({ filename: `R-${inv.number}.xml`, content: cdrBuf, contentType: 'application/xml' });
    }

    const transporter = nodemailer.createTransport({
      host,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user, pass },
    });

    const html = `
      <div style="font-family: Arial, sans-serif; color: #1e293b; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px;">
        <h2 style="margin: 0 0 6px; font-size: 18px; color: #0f172a;">Comprobante Electrónico ${inv.number}</h2>
        <p style="margin: 0 0 16px; font-size: 13px; color: #64748b;">Emisor: ${emitterName} (RUC ${emitterRuc})</p>
        <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 16px;">
          <tr><td style="padding: 6px 0; color: #64748b;">Cliente:</td><td style="padding: 6px 0; text-align: right;">${inv.tenantBusinessName} (RUC ${inv.tenantRuc})</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">Tipo:</td><td style="padding: 6px 0; text-align: right;">${inv.documentType}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">Concepto:</td><td style="padding: 6px 0; text-align: right;">${inv.description}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">Op. Gravada:</td><td style="padding: 6px 0; text-align: right;">S/ ${Number(inv.subtotal || 0).toFixed(2)}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">IGV (18%):</td><td style="padding: 6px 0; text-align: right;">S/ ${Number(inv.igv || 0).toFixed(2)}</td></tr>
          <tr style="border-top: 1px solid #e2e8f0;"><td style="padding: 10px 0; font-weight: bold;">Total:</td><td style="padding: 10px 0; text-align: right; font-weight: bold;">S/ ${Number(inv.total || 0).toFixed(2)}</td></tr>
        </table>
        <p style="font-size: 12px; color: #64748b; margin: 0;">Estado SUNAT: <strong>${inv.sunatStatus}</strong>${attachments.length ? ' · Se adjuntan XML/CDR oficiales.' : ''}</p>
      </div>
    `;

    await transporter.sendMail({
      from: process.env.SMTP_FROM || `"${emitterName}" <${user}>`,
      to: toEmail,
      subject: `Comprobante Electrónico ${inv.number} - ${emitterName}`,
      html,
      attachments,
    });

    res.json({ success: true, simulated: false, message: `Comprobante ${inv.number} enviado a ${toEmail}.` });
  } catch (error: any) {
    console.error('[SuperAdmin] Error enviando comprobante por correo:', error);
    res.status(500).json({ success: false, message: error?.message || 'Error al enviar comprobante por correo.' });
  }
});

// GET /api/v1/superadmin/notifications
router.get('/notifications', async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const items = await getSaasConfigJson<any[]>('SAAS_NOTIFICATIONS_LOG', []);
    res.json({ success: true, data: items });
  } catch {
    res.status(500).json({ success: false, message: 'Error al cargar notificaciones del SaaS.' });
  }
});

// POST /api/v1/superadmin/notifications
router.post('/notifications', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const title = String(req.body?.title || '').trim();
    const message = String(req.body?.message || '').trim();
    const severity = String(req.body?.severity || 'INFO').toUpperCase();
    const targetTenantId = String(req.body?.targetTenantId || 'ALL').trim();

    if (!title || !message) {
      res.status(400).json({ success: false, message: 'El título y el mensaje son obligatorios.' });
      return;
    }

    const items = await getSaasConfigJson<any[]>('SAAS_NOTIFICATIONS_LOG', []);
    const item = {
      id: `NOTIF-${Date.now()}`,
      title,
      message,
      severity: ['INFO', 'WARNING', 'CRITICAL', 'SUCCESS'].includes(severity) ? severity : 'INFO',
      targetTenantId,
      createdAt: new Date().toISOString(),
      createdBy: req.user?.email || 'superadmin',
    };
    const updated = [item, ...items].slice(0, 100);
    await saveSaasConfigJson('SAAS_NOTIFICATIONS_LOG', 'Notificaciones y Comunicados SaaS', updated);
    res.status(201).json({ success: true, message: 'Notificación enviada.', data: item });
  } catch {
    res.status(500).json({ success: false, message: 'Error al enviar notificación.' });
  }
});

export default router;
