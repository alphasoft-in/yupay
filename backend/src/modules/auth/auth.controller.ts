import { Router, Response } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { config } from '../../config/index.js';
import {
  AuthRequest,
  authenticate,
  recordUserActivity,
  clearUserActivity,
  computePasswordSignature,
} from '../../middleware/auth.js';
import { createIpRateLimiter } from '../../lib/rate-limit.js';

const router = Router();
const loginRateLimiter = createIpRateLimiter({
  keyPrefix: 'auth_login',
  windowMs: 5 * 60_000,
  maxRequests: 25,
  message: 'Demasiados intentos de inicio de sesión desde esta IP. Espera unos minutos antes de reintentar.',
});

const loginSchema = z.object({
  email: z.string().email('Formato de correo electrónico inválido'),
  password: z.string().min(6, 'La contraseña debe tener al menos 6 caracteres'),
  recaptchaToken: z.string().optional(),
});

const registerSchema = z.object({
  ruc: z.string().regex(/^\d{11}$/, 'El RUC debe tener exactamente 11 dígitos numéricos'),
  businessName: z.string().min(2, 'La Razón Social es obligatoria'),
  tradeName: z.string().optional(),
  fullName: z.string().optional(),
  email: z.string().email('Formato de correo electrónico inválido'),
  password: z.string().min(6, 'La contraseña debe tener al menos 6 caracteres'),
  contactPhone: z.string().optional(),
  address: z.string().optional(),
  subdomain: z.string().regex(/^[a-z0-9-]{2,40}$/, 'El subdominio solo puede contener minúsculas, números y guiones').optional().or(z.literal('')),
  plan: z.enum(['STARTER', 'PRO', 'ENTERPRISE']).optional(),
  recaptchaToken: z.string().optional(),
});

const registerRateLimiter = createIpRateLimiter({
  keyPrefix: 'auth_register',
  windowMs: 15 * 60_000,
  maxRequests: 10,
  message: 'Demasiados registros desde esta IP. Intenta nuevamente en unos minutos.',
});

/**
 * Valida el token de reCAPTCHA contra la API de Google
 */
async function verifyRecaptcha(token?: string, remoteIp?: string): Promise<{ success: boolean; message?: string }> {
  const secretKey = config.recaptcha?.secretKey;
  if (!secretKey) {
    return { success: true };
  }

  // Tokens de prueba o desarrollo únicamente fuera de producción
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd && (token === 'dev-bypass-token' || (process.env.NODE_ENV === 'test' && token === 'test-token'))) {
    return { success: true };
  }

  if (!token) {
    return { success: false, message: 'La verificación de seguridad reCAPTCHA es obligatoria.' };
  }

  try {
    const params = new URLSearchParams();
    params.append('secret', secretKey);
    params.append('response', token);
    if (remoteIp) {
      params.append('remoteip', remoteIp);
    }

    const res = await fetch('https://www.google.com/recaptcha/api/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    const data: any = await res.json();
    if (data.success) {
      if (typeof data.score === 'number' && data.score < 0.3) {
        console.warn('[reCAPTCHA v3] Puntuación sospechosa:', data.score, data.action);
        return {
          success: false,
          message: 'Actividad sospechosa detectada por reCAPTCHA v3. Intenta nuevamente.',
        };
      }
      return { success: true };
    }

    console.warn('[reCAPTCHA] Verificación fallida:', data['error-codes']);
    return {
      success: false,
      message: 'Validación de reCAPTCHA fallida. Por favor, confirma que no eres un robot.',
    };
  } catch (error: any) {
    console.error('Error al conectar con reCAPTCHA Google:', error);
    return { success: false, message: 'No se pudo verificar el captcha con el servidor de Google.' };
  }
}

// POST /api/v1/auth/login
router.post('/login', loginRateLimiter, async (req, res: Response): Promise<void> => {
  try {
    const parseResult = loginSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({
        success: false,
        message: 'Datos de inicio de sesión inválidos',
        errors: parseResult.error.errors,
      });
      return;
    }

    const { email, password, recaptchaToken } = parseResult.data;

    // Validación de reCAPTCHA
    const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.ip;
    const captchaCheck = await verifyRecaptcha(recaptchaToken, clientIp);
    if (!captchaCheck.success) {
      res.status(400).json({
        success: false,
        message: captchaCheck.message,
      });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { email: email.toLowerCase() },
      include: { tenant: true },
    });

    if (!user) {
      res.status(401).json({ success: false, message: 'Credenciales inválidas.' });
      return;
    }

    if (!user.isActive) {
      res.status(403).json({ success: false, message: 'Esta cuenta ha sido desactivada.' });
      return;
    }

    if (user.role !== 'SUPER_ADMIN' && (user.tenant?.status === 'SUSPENDED' || user.tenant?.status === 'CANCELLED')) {
      res.status(403).json({
        success: false,
        code: 'TENANT_SUSPENDED',
        message: 'La empresa vinculada se encuentra suspendida o cancelada.',
      });
      return;
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      res.status(401).json({ success: false, message: 'Credenciales inválidas.' });
      return;
    }

    // Actualizar última fecha de login
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    // Registrar en auditoría
    await prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        userEmail: user.email,
        userRole: user.role,
        action: user.role === 'SUPER_ADMIN' ? 'SUPERADMIN_LOGIN' : 'USER_LOGIN',
        resource: 'AUTH',
        ipAddress: req.ip || req.socket.remoteAddress || null,
        userAgent: req.headers['user-agent'] || null,
        details: JSON.stringify({ email: user.email, role: user.role, timestamp: new Date() }),
      },
    });

    // Registrar actividad inicial del usuario
    recordUserActivity(user.id);

    // Generar JWT con firma de versión de contraseña para revocación inmediata ante cambio de clave
    const token = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        tenantId: user.tenantId,
        pwdSig: computePasswordSignature(user.passwordHash),
      },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn as any }
    );

    res.json({
      success: true,
      message: 'Inicio de sesión exitoso.',
      data: {
        token,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          role: user.role,
          employeeId: user.employeeId || null,
          tenant: user.tenant ? {
            id: user.tenant.id,
            ruc: user.tenant.ruc,
            businessName: user.tenant.businessName,
            tradeName: user.tenant.tradeName,
            plan: user.tenant.plan,
            status: user.tenant.status,
          } : null,
        },
      },
    });
  } catch (error) {
    console.error('Error en login:', error);
    res.status(500).json({ success: false, message: 'Error interno en el servidor.' });
  }
});

// POST /api/v1/auth/refresh (Renovación Silenciosa / Sliding Session)
router.post('/refresh', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (req.user?.role === 'KIOSK_TERMINAL') {
      res.status(403).json({ success: false, message: 'Terminal Kiosko no tiene acceso a cuentas de usuario.' });
      return;
    }
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: { tenant: true },
    });

    if (!user || !user.isActive) {
      res.status(401).json({ success: false, message: 'Usuario no válido o inactivo.' });
      return;
    }

    if (user.role !== 'SUPER_ADMIN' && user.tenant && (user.tenant.status === 'SUSPENDED' || user.tenant.status === 'CANCELLED')) {
      res.status(403).json({
        success: false,
        code: 'TENANT_SUSPENDED',
        message: 'La empresa vinculada se encuentra suspendida o cancelada.',
      });
      return;
    }

    // Registrar actividad actualizada del usuario
    recordUserActivity(user.id);

    // Emitir nuevo token extendido por 30 minutos más
    const token = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        tenantId: user.tenantId,
        pwdSig: computePasswordSignature(user.passwordHash),
      },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn as any }
    );

    res.json({
      success: true,
      message: 'Token renovado exitosamente.',
      data: {
        token,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          role: user.role,
          employeeId: user.employeeId || null,
          tenant: user.tenant ? {
            id: user.tenant.id,
            ruc: user.tenant.ruc,
            businessName: user.tenant.businessName,
            tradeName: user.tenant.tradeName,
            plan: user.tenant.plan,
            status: user.tenant.status,
          } : null,
        },
      },
    });
  } catch (error) {
    console.error('Error al renovar token:', error);
    res.status(500).json({ success: false, message: 'Error interno al renovar sesión.' });
  }
});

// POST /api/v1/auth/logout
router.post('/logout', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (req.user?.id) {
      clearUserActivity(req.user.id);
    }
    res.json({ success: true, message: 'Sesión cerrada exitosamente.' });
  } catch (error) {
    res.json({ success: true, message: 'Sesión finalizada.' });
  }
});

// GET /api/v1/auth/me
router.get('/me', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (req.user?.role === 'KIOSK_TERMINAL') {
      res.status(403).json({ success: false, message: 'Terminal Kiosko no tiene acceso a perfiles de usuario.' });
      return;
    }
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: { tenant: true },
    });

    if (!user) {
      res.status(404).json({ success: false, message: 'Usuario no encontrado.' });
      return;
    }

    res.json({
      success: true,
      data: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        employeeId: user.employeeId || null,
        tenant: user.tenant,
        lastLoginAt: user.lastLoginAt,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al recuperar perfil.' });
  }
});

// POST /api/v1/auth/change-password
router.post('/change-password', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const schema = z.object({
      currentPassword: z.string().min(1, 'Ingrese su contraseña actual'),
      newPassword: z.string().min(6, 'La nueva contraseña debe tener al menos 6 caracteres'),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || 'Datos de contraseña inválidos.',
      });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!user) {
      res.status(404).json({ success: false, message: 'Usuario no encontrado.' });
      return;
    }

    const valid = await bcrypt.compare(parsed.data.currentPassword, user.passwordHash);
    if (!valid) {
      res.status(401).json({ success: false, message: 'La contraseña actual ingresada es incorrecta.' });
      return;
    }

    const newHash = await bcrypt.hash(parsed.data.newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: newHash },
    });

    const refreshedToken = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        tenantId: user.tenantId,
        pwdSig: computePasswordSignature(newHash),
      },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn as any }
    );

    await prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        userEmail: user.email,
        userRole: user.role,
        action: 'PASSWORD_CHANGE',
        resource: 'AUTH',
        ipAddress: req.ip || null,
        userAgent: req.headers['user-agent'] || null,
      },
    }).catch(() => {});

    res.json({
      success: true,
      message: 'Contraseña de acceso actualizada correctamente en base de datos.',
      data: { token: refreshedToken },
    });
  } catch (error) {
    console.error('Error al cambiar contraseña:', error);
    res.status(500).json({ success: false, message: 'Error interno al actualizar contraseña.' });
  }
});

// POST /api/v1/auth/register (Auto-registro SaaS de nueva empresa + TENANT_ADMIN)
router.post('/register', registerRateLimiter, async (req, res: Response): Promise<void> => {
  try {
    const parseResult = registerSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({
        success: false,
        message: parseResult.error.errors[0]?.message || 'Datos de registro inválidos.',
        errors: parseResult.error.errors,
      });
      return;
    }

    const input = parseResult.data;
    const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.ip;
    const captchaCheck = await verifyRecaptcha(input.recaptchaToken, clientIp);
    if (!captchaCheck.success) {
      res.status(400).json({ success: false, message: captchaCheck.message });
      return;
    }

    const normalizedEmail = input.email.trim().toLowerCase();
    const cleanSubdomain = input.subdomain?.trim().toLowerCase() || null;

    const [existingUser, existingTenant, existingSubdomain] = await Promise.all([
      prisma.user.findUnique({ where: { email: normalizedEmail } }),
      prisma.tenant.findUnique({ where: { ruc: input.ruc } }),
      cleanSubdomain ? prisma.tenant.findUnique({ where: { subdomain: cleanSubdomain } }) : Promise.resolve(null),
    ]);

    if (existingUser) {
      res.status(409).json({ success: false, message: 'El correo electrónico ya está registrado en el sistema.' });
      return;
    }
    if (existingTenant) {
      res.status(409).json({ success: false, message: `Ya existe una empresa registrada con el RUC ${input.ruc}.` });
      return;
    }
    if (existingSubdomain) {
      res.status(409).json({ success: false, message: `El subdominio "${cleanSubdomain}" ya está en uso.` });
      return;
    }

    const plan = input.plan || 'ENTERPRISE';
    const maxEmployees = plan === 'ENTERPRISE' ? 1000 : plan === 'PRO' ? 200 : 25;
    const passwordHash = await bcrypt.hash(input.password, 10);
    const adminName = input.fullName?.trim() || 'Administrador';

    const { tenant, user } = await prisma.$transaction(async (tx) => {
      const createdTenant = await tx.tenant.create({
        data: {
          ruc: input.ruc,
          businessName: input.businessName.trim(),
          tradeName: input.tradeName?.trim() || input.businessName.trim(),
          plan,
          status: 'TRIAL',
          maxEmployees,
          contactEmail: normalizedEmail,
          contactPhone: input.contactPhone?.trim() || null,
          address: input.address?.trim() || null,
          subdomain: cleanSubdomain,
        },
      });

      const createdUser = await tx.user.create({
        data: {
          email: normalizedEmail,
          passwordHash,
          fullName: adminName,
          role: 'TENANT_ADMIN',
          isActive: true,
          tenantId: createdTenant.id,
          lastLoginAt: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          tenantId: createdTenant.id,
          userId: createdUser.id,
          userEmail: createdUser.email,
          userRole: createdUser.role,
          action: 'TENANT_SELF_REGISTER',
          resource: 'AUTH',
          ipAddress: req.ip || req.socket.remoteAddress || null,
          userAgent: req.headers['user-agent'] || null,
          details: JSON.stringify({ ruc: createdTenant.ruc, businessName: createdTenant.businessName, plan }),
        },
      });

      return { tenant: createdTenant, user: createdUser };
    });

    recordUserActivity(user.id);

    const token = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        tenantId: tenant.id,
        pwdSig: computePasswordSignature(user.passwordHash),
      },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn as any }
    );

    res.status(201).json({
      success: true,
      message: `Empresa "${tenant.businessName}" registrada en modo prueba (TRIAL).`,
      data: {
        token,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          role: user.role,
          employeeId: null,
          tenant: {
            id: tenant.id,
            ruc: tenant.ruc,
            businessName: tenant.businessName,
            tradeName: tenant.tradeName,
            plan: tenant.plan,
            status: tenant.status,
          },
        },
      },
    });
  } catch (error) {
    console.error('Error en auto-registro SaaS:', error);
    res.status(500).json({ success: false, message: 'Error interno al registrar la empresa.' });
  }
});

export default router;
