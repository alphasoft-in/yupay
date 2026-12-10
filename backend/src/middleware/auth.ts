import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import { prisma } from '../lib/prisma.js';

import { getEffectiveTenantSettings, saveTenantOperationalSettings, KioskAuthorizedDevice } from '../lib/system-config.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: 'SUPER_ADMIN' | 'TENANT_ADMIN' | 'HR_MANAGER' | 'PAYROLL_ANALYST' | 'ATTENDANCE_SUPERVISOR' | 'EMPLOYEE' | 'KIOSK_TERMINAL';
  tenantId: string | null;
  employeeId: string | null;
  fullName: string;
  kioskDeviceId?: string;
  kioskDeviceSerialCode?: string;
  kioskDeviceName?: string;
  kioskHardwareSerial?: string;
}

export interface AuthRequest extends Request {
  user?: AuthenticatedUser;
}

// Control deslizante de inactividad por usuario (Sliding Inactivity Window: 30 min sin actividad)
const userLastActivityMap = new Map<string, number>();

// Caché corta en memoria (30s) para evitar un roundtrip extra a Neon Postgres en cada request autenticado
const AUTH_USER_CACHE_TTL_MS = 30_000;
const authUserCache = new Map<string, { user: any; expiresAt: number }>();

export function invalidateAuthUserCache(userId?: string): void {
  if (userId) {
    authUserCache.delete(userId);
  } else {
    authUserCache.clear();
  }
}

export function recordUserActivity(userId: string): void {
  if (userLastActivityMap.size > 5000) {
    userLastActivityMap.clear();
  }
  userLastActivityMap.set(userId, Date.now());
}

export function clearUserActivity(userId: string): void {
  userLastActivityMap.delete(userId);
}

/**
 * Firma derivada del hash de contraseña para revocar automáticamente JWTs previos
 * en todos los dispositivos cuando cambia la contraseña del usuario.
 */
export function computePasswordSignature(passwordHash: string): string {
  return crypto.createHash('sha256').update(String(passwordHash || '')).digest('hex').slice(0, 16);
}

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ success: false, message: 'Token de autorización requerido.' });
    return;
  }

  const token = authHeader.split(' ')[1];
  if (!token || token === 'default-token' || token === 'jwt-default-superadmin-token') {
    res.status(401).json({ success: false, message: 'Sesión inválida o no autenticada.' });
    return;
  }

  let decoded: {
    userId?: string;
    role: string;
    type?: string;
    tenantId?: string;
    secret?: string;
    nonce?: string;
    boundDeviceId?: string;
    pwdSig?: string;
  };
  try {
    decoded = jwt.verify(token, config.jwtSecret) as typeof decoded;
  } catch (jwtErr: any) {
    if (jwtErr && jwtErr.name === 'TokenExpiredError') {
      res.status(401).json({
        success: false,
        message: 'Tu sesión ha expirado. Por favor, ingresa de nuevo.',
        code: 'TOKEN_EXPIRED',
      });
      return;
    }
    res.status(401).json({ success: false, message: 'Token inválido o expirado.' });
    return;
  }

  try {

    // Modo Terminal Kiosko (JWT persistente + Vinculación estricta por ID y Huella de Hardware)
    if (decoded.role === 'KIOSK_TERMINAL' && decoded.type === 'KIOSK_TERMINAL') {
      if (!decoded.tenantId || !decoded.secret) {
        res.status(401).json({ success: false, code: 'KIOSK_TOKEN_INVALID', message: 'Token de terminal Kiosko inválido.' });
        return;
      }
      const tenant = await prisma.tenant.findUnique({ where: { id: decoded.tenantId } });
      if (!tenant || tenant.status === 'SUSPENDED') {
        res.status(401).json({ success: false, code: 'KIOSK_SECRET_REVOKED', message: 'Empresa inactiva o terminal deshabilitada.' });
        return;
      }
      const settings = await getEffectiveTenantSettings(tenant.id);
      if (!settings.kioskDeviceSecret || decoded.secret !== settings.kioskDeviceSecret) {
        res.status(401).json({
          success: false,
          code: 'KIOSK_SECRET_REVOKED',
          message: 'Vínculo de terminal Kiosko revocado por administrador. Solicite un nuevo enlace.',
        });
        return;
      }

      const deviceId = String(req.headers['x-kiosk-device-id'] || '').trim();
      const fingerprintHash = String(req.headers['x-kiosk-device-fingerprint'] || '').trim();
      const legacyFingerprintHash = String(req.headers['x-kiosk-device-fingerprint-legacy'] || '').trim();
      const platformLabel = String(req.headers['x-kiosk-device-platform'] || 'Tablet / Móvil').trim().slice(0, 80);
      const rawDetectedModel = String(req.headers['x-kiosk-device-model'] || '').trim().slice(0, 80);
      const detectedModel = rawDetectedModel && rawDetectedModel !== 'K' ? rawDetectedModel : '';

      if (!deviceId || deviceId.length < 12 || !fingerprintHash || fingerprintHash.length < 12) {
        res.status(403).json({
          success: false,
          code: 'KIOSK_INVALID_DEVICE_HEADERS',
          message: 'Identificador de dispositivo o huella de equipo no válidos. Abra el enlace desde una terminal compatible.',
        });
        return;
      }

      const devices: KioskAuthorizedDevice[] = Array.isArray(settings.kioskAuthorizedDevices)
        ? [...settings.kioskAuthorizedDevices]
        : [];
      const pending = Array.isArray(settings.kioskPendingEnrollments)
        ? [...settings.kioskPendingEnrollments]
        : [];

      const nowIso = new Date().toISOString();
      const clientIp =
        (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
        req.socket?.remoteAddress ||
        '';

      const fingerprintMatches = (dev: KioskAuthorizedDevice): boolean =>
        dev.fingerprintHash === fingerprintHash ||
        (!!legacyFingerprintHash && dev.fingerprintHash === legacyFingerprintHash);

      const hardwareModelMatches = (dev: KioskAuthorizedDevice): boolean => {
        if (!dev.detectedModel || !detectedModel) return true;
        return dev.detectedModel.toUpperCase() === detectedModel.toUpperCase();
      };

      let matchedDevice: KioskAuthorizedDevice | undefined;
      let devicesDirty = false;

      // 1) Enlace de Reconexión Directa ("Conectar" sobre equipo ya registrado): permite re-identificar mismo hardware sin duplicar equipo
      if (decoded.boundDeviceId) {
        const reboundTarget = devices.find((d) => d.deviceId === decoded.boundDeviceId || d.id === decoded.boundDeviceId);
        if (!reboundTarget) {
          res.status(403).json({
            success: false,
            code: 'KIOSK_DEVICE_REVOKED',
            message: 'Esta terminal ya no existe en la lista de equipos autorizados. Genere un nuevo enlace único.',
          });
          return;
        }
        if (reboundTarget.status !== 'ACTIVE') {
          res.status(403).json({
            success: false,
            code: 'KIOSK_DEVICE_REVOKED',
            message: 'Este dispositivo fue bloqueado o revocado por Administración.',
          });
          return;
        }
        if (reboundTarget.isConnected === false || (decoded.nonce && reboundTarget.nonce !== decoded.nonce)) {
          res.status(403).json({
            success: false,
            code: 'KIOSK_DEVICE_DISCONNECTED',
            message: 'Esta terminal fue desconectada por Administración. Use "Conectar" en RRHH para volver a activarla.',
          });
          return;
        }
        if (!fingerprintMatches(reboundTarget) || !hardwareModelMatches(reboundTarget)) {
          const isModelMismatch = fingerprintMatches(reboundTarget) && !hardwareModelMatches(reboundTarget);
          res.status(403).json({
            success: false,
            code: isModelMismatch ? 'KIOSK_HARDWARE_MISMATCH' : 'KIOSK_FINGERPRINT_MISMATCH',
            message: `Este enlace de reconexión pertenece exclusivamente al equipo ${reboundTarget.id} (${reboundTarget.name}). Para otro dispositivo genere un enlace nuevo.`,
          });
          return;
        }
        if (reboundTarget.deviceId !== deviceId) {
          reboundTarget.deviceId = deviceId;
          devicesDirty = true;
        }
        if (detectedModel && !reboundTarget.detectedModel) {
          reboundTarget.detectedModel = detectedModel;
          if (!reboundTarget.deviceModel) reboundTarget.deviceModel = detectedModel;
          devicesDirty = true;
        }
        matchedDevice = reboundTarget;
      }

      // 2) Validación habitual por deviceId (y nonce si el token lo trae; tolera recarga de PWA con huella física coincidente si el equipo sigue conectado)
      if (!matchedDevice) {
        matchedDevice = devices.find(
          (d) =>
            d.deviceId === deviceId &&
            (!decoded.nonce || d.nonce === decoded.nonce || (d.status === 'ACTIVE' && d.isConnected === true && fingerprintMatches(d)))
        );
      }

      // 3) Si existe un registro anterior con el mismo deviceId pero sin nonce en token:
      if (!matchedDevice && !decoded.nonce) {
        matchedDevice = devices.find((d) => d.deviceId === deviceId);
      }

      if (matchedDevice) {
        if (matchedDevice.status !== 'ACTIVE') {
          res.status(403).json({
            success: false,
            code: 'KIOSK_DEVICE_REVOKED',
            message: 'Este dispositivo fue revocado o bloqueado por Administración. Solicite un nuevo enlace de vinculación.',
          });
          return;
        }
        if (!fingerprintMatches(matchedDevice)) {
          res.status(403).json({
            success: false,
            code: 'KIOSK_FINGERPRINT_MISMATCH',
            message: 'Dispositivo no reconocido: esta credencial pertenece a otro equipo físico autorizado.',
          });
          return;
        }
        if (!hardwareModelMatches(matchedDevice)) {
          res.status(403).json({
            success: false,
            code: 'KIOSK_HARDWARE_MISMATCH',
            message: 'Dispositivo no reconocido: el modelo de hardware no coincide con el equipo autorizado.',
          });
          return;
        }

        if (matchedDevice.isConnected === false && !decoded.boundDeviceId) {
          res.status(403).json({
            success: false,
            code: 'KIOSK_DEVICE_DISCONNECTED',
            message: 'Esta terminal fue desconectada por Administración. Use "Conectar" en RRHH para volver a activarla.',
          });
          return;
        }
        if (matchedDevice.isConnected !== true && (decoded.boundDeviceId || matchedDevice.isConnected === undefined)) {
          matchedDevice.isConnected = true;
          devicesDirty = true;
        }

        // Migrar silenciosamente huella legada a la huella V2 estable si coincide vía cabecera legacy
        if (matchedDevice.fingerprintHash !== fingerprintHash && legacyFingerprintHash && matchedDevice.fingerprintHash === legacyFingerprintHash) {
          matchedDevice.fingerprintHash = fingerprintHash;
          if (platformLabel) matchedDevice.platformLabel = platformLabel;
          devicesDirty = true;
        }
        if (detectedModel && !matchedDevice.detectedModel) {
          matchedDevice.detectedModel = detectedModel;
          if (!matchedDevice.deviceModel) matchedDevice.deviceModel = detectedModel;
          devicesDirty = true;
        }

        // Actualizar última conexión cada 25s para reflejar estado En línea / Sin señal real en RRHH
        const lastSeenMs = new Date(matchedDevice.lastSeenAt || 0).getTime();
        if (matchedDevice.disconnectedAt) {
          delete matchedDevice.disconnectedAt;
          devicesDirty = true;
        }
        if (devicesDirty || Date.now() - lastSeenMs > 25 * 1000) {
          matchedDevice.lastSeenAt = nowIso;
          if (clientIp) matchedDevice.lastIp = clientIp;
          await saveTenantOperationalSettings(tenant.id, { kioskAuthorizedDevices: devices }).catch(() => {});
        }
      } else {
        // Bloqueo estricto: si este equipo físico fue bloqueado por Administración, no permitir ni siquiera nueva vinculación
        const blockedMatch = devices.find(
          (d) => d.status === 'REVOKED' && (d.deviceId === deviceId || fingerprintMatches(d))
        );
        if (blockedMatch) {
          res.status(403).json({
            success: false,
            code: 'KIOSK_DEVICE_REVOKED',
            message: `El dispositivo "${blockedMatch.name}" está bloqueado por Administración y no puede acceder al sistema.`,
          });
          return;
        }

        // Primer enlace: solo permitir si el token incluye un nonce pendiente, no expirado y no usado por otro equipo
        const tokenNonce = decoded.nonce || '';
        const pendingIdx = pending.findIndex((p) => p.nonce === tokenNonce);
        const alreadyBoundToOther = tokenNonce ? devices.find((d) => d.nonce === tokenNonce) : null;

        if (!tokenNonce || alreadyBoundToOther || pendingIdx === -1) {
          res.status(403).json({
            success: false,
            code: alreadyBoundToOther ? 'KIOSK_NONCE_CONSUMED' : 'KIOSK_LINK_EXPIRED',
            message: alreadyBoundToOther
              ? 'Este enlace de vinculación ya fue utilizado en otro dispositivo. Solicite uno nuevo a RRHH.'
              : 'Enlace de vinculación expirado, inválido o no autorizado para este dispositivo.',
          });
          return;
        }

        const pendingEntry = pending[pendingIdx];
        if (new Date(pendingEntry.expiresAt).getTime() < Date.now()) {
          pending.splice(pendingIdx, 1);
          await saveTenantOperationalSettings(tenant.id, { kioskPendingEnrollments: pending }).catch(() => {});
          res.status(403).json({
            success: false,
            code: 'KIOSK_LINK_EXPIRED',
            message: 'El enlace de vinculación expiró. Solicite uno nuevo en Asistencia → Vincular Tablet / Móvil.',
          });
          return;
        }

        // Bloqueo anti-clonación: impedir que otro equipo robe o duplique un N° de Serie ya asignado a otra terminal
        const cleanSerialNorm = (pendingEntry.hardwareSerial || '').trim().toUpperCase();
        if (cleanSerialNorm) {
          const serialOwner = devices.find(
            (d) =>
              d.deviceId !== deviceId &&
              (d.hardwareSerial || '').trim().toUpperCase() === cleanSerialNorm
          );
          if (serialOwner) {
            res.status(403).json({
              success: false,
              code: 'KIOSK_SERIAL_CONFLICT',
              message: `El N° de Serie "${pendingEntry.hardwareSerial}" ya está vinculado al equipo "${serialOwner.name}". Use Reconectar en el equipo original.`,
            });
            return;
          }
        }

        // Consumir nonce (enlace de un solo uso) y amarrar dispositivo + modelo + huella de hardware
        const cleanSerialId = pendingEntry.hardwareSerial
          ? pendingEntry.hardwareSerial.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20)
          : '';
        const newDevice: KioskAuthorizedDevice = {
          id: cleanSerialId || `KSK-${deviceId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase()}`,
          name: pendingEntry.name || 'Tablet / Móvil Kiosko',
          deviceModel: pendingEntry.deviceModel || detectedModel || undefined,
          detectedModel: detectedModel || undefined,
          hardwareSerial: pendingEntry.hardwareSerial || undefined,
          deviceId,
          fingerprintHash,
          platformLabel,
          status: 'ACTIVE',
          isConnected: true,
          nonce: tokenNonce,
          boundAt: nowIso,
          lastSeenAt: nowIso,
          lastIp: clientIp || undefined,
        };

        pending.splice(pendingIdx, 1);
        // También limpiar invitaciones expiradas antiguas y reemplazar registro anterior si se re-vincula el mismo deviceId
        const cleanPending = pending.filter((p) => new Date(p.expiresAt).getTime() > Date.now());
        const dedupedDevices = devices.filter((d) => d.deviceId !== deviceId);
        dedupedDevices.unshift(newDevice);

        await saveTenantOperationalSettings(tenant.id, {
          kioskAuthorizedDevices: dedupedDevices,
          kioskPendingEnrollments: cleanPending,
        });

        await prisma.auditLog.create({
          data: {
            tenantId: tenant.id,
            userEmail: `kiosk@${tenant.id}`,
            userRole: 'KIOSK_TERMINAL',
            action: 'KIOSK_DEVICE_BOUND',
            resource: 'KIOSK_TERMINAL',
            details: JSON.stringify({
              terminalCode: newDevice.id,
              name: newDevice.name,
              deviceModel: newDevice.deviceModel,
              detectedModel: newDevice.detectedModel,
              hardwareSerial: newDevice.hardwareSerial,
              platformLabel: newDevice.platformLabel,
              lastIp: clientIp,
            }),
          },
        }).catch(() => {});

        matchedDevice = newDevice;
      }

      req.user = {
        id: `kiosk:${matchedDevice.deviceId}`,
        email: `kiosk@${tenant.id}`,
        role: 'KIOSK_TERMINAL',
        tenantId: tenant.id,
        employeeId: null,
        fullName: `${matchedDevice.name} (${matchedDevice.id})`,
        kioskDeviceId: matchedDevice.deviceId,
        kioskDeviceSerialCode: matchedDevice.id,
        kioskDeviceName: matchedDevice.name,
        kioskHardwareSerial: matchedDevice.hardwareSerial,
      };
      next();
      return;
    }

    if (!decoded.userId) {
      res.status(401).json({ success: false, message: 'Sesión inválida o no autenticada.' });
      return;
    }

    const nowMs = Date.now();
    const cachedAuth = authUserCache.get(decoded.userId);
    let user = cachedAuth && cachedAuth.expiresAt > nowMs ? cachedAuth.user : null;
    if (!user) {
      try {
        user = await prisma.user.findUnique({
          where: { id: decoded.userId },
          include: { tenant: true },
        });
      } catch {
        // Reintento único automático si Neon estaba despertando de scale-to-zero
        await new Promise((r) => setTimeout(r, 450));
        user = await prisma.user.findUnique({
          where: { id: decoded.userId },
          include: { tenant: true },
        });
      }
      if (user) {
        if (authUserCache.size > 500) authUserCache.clear();
        authUserCache.set(decoded.userId, { user, expiresAt: nowMs + AUTH_USER_CACHE_TTL_MS });
      }
    }

    if (!user || !user.isActive) {
      res.status(401).json({ success: false, message: 'Usuario no autorizado o inactivo.' });
      return;
    }

    if (decoded.pwdSig && decoded.pwdSig !== computePasswordSignature(user.passwordHash)) {
      res.status(401).json({
        success: false,
        code: 'PASSWORD_CHANGED',
        message: 'Tu sesión fue cerrada porque la contraseña de la cuenta cambió. Inicia sesión nuevamente.',
      });
      return;
    }

    // Si no es SUPER_ADMIN, validar que la empresa/tenant esté activa
    if (user.role !== 'SUPER_ADMIN' && user.tenant && user.tenant.status === 'SUSPENDED') {
      res.status(403).json({ success: false, message: 'La suscripción de la empresa se encuentra suspendida.' });
      return;
    }

    req.user = {
      id: user.id,
      email: user.email,
      role: user.role as AuthenticatedUser['role'],
      tenantId: user.tenantId,
      employeeId: user.employeeId ?? null,
      fullName: user.fullName,
    };

    // Control de inactividad deslizante según configuración de la empresa (default 24h)
    const now = Date.now();
    const lastActivity = userLastActivityMap.get(user.id);
    const tenantCfg = user.tenantId ? await getEffectiveTenantSettings(user.tenantId).catch(() => null) : null;
    const configuredTimeoutMin = Number(tenantCfg?.sessionTimeoutMinutes);
    const effectiveTimeoutMin = Number.isFinite(configuredTimeoutMin) && configuredTimeoutMin >= 30 ? configuredTimeoutMin : 1440;
    const maxInactivityMs = effectiveTimeoutMin * 60 * 1000;

    if (lastActivity && (now - lastActivity > maxInactivityMs)) {
      userLastActivityMap.delete(user.id);
      res.status(401).json({
        success: false,
        message: `Tu sesión ha expirado por inactividad (${effectiveTimeoutMin} min). Por favor, ingresa de nuevo.`,
        code: 'TOKEN_EXPIRED',
      });
      return;
    }

    // Actualizar última actividad del usuario
    userLastActivityMap.set(user.id, now);

    next();
  } catch (error: any) {
    // Error transitorio de base de datos o red: nunca devolver 401 para no cerrar sesión falsamente
    console.error('[AUTH] Error interno validando sesión:', error?.message || error);
    res.status(503).json({
      success: false,
      code: 'AUTH_DB_UNAVAILABLE',
      message: 'Error temporal de conexión al validar sesión. Intenta nuevamente en unos segundos.',
    });
    return;
  }
};

export const requireRoles = (...roles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'No autenticado.' });
      return;
    }

    if (!roles.includes(req.user.role)) {
      res.status(403).json({
        success: false,
        message: `Acceso denegado. Se requiere uno de los siguientes roles: ${roles.join(', ')}.`,
      });
      return;
    }

    next();
  };
};

export const requireSuperAdmin = requireRoles('SUPER_ADMIN');
