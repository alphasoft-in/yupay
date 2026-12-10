import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { prisma } from '../../lib/prisma.js';
import { config } from '../../config/index.js';
import { AuthRequest } from '../../middleware/auth.js';
import {
  getUserModulePermission,
  requireModuleAccess,
  getEffectiveTenantSettings,
  saveTenantOperationalSettings,
  ensureKioskDeviceSecret,
  resolveLunchRules,
} from '../../lib/system-config.js';
import {
  ensureAndGetShifts,
  getLimaDateInfo,
  assignEmployeeShiftInDb,
} from '../../lib/operations-db.js';
import { createIpRateLimiter } from '../../lib/rate-limit.js';
import { getTenantId, normalizeEmployeeDocType } from './tenant-context.js';
import { uploadDataUrlToS3, resolveStoredPhotoAsDataUrl } from '../../lib/s3-storage.js';

export const kioskPublicRouter = Router();
export const kioskProtectedRouter = Router();

const kioskActivateRateLimiter = createIpRateLimiter({
  keyPrefix: 'kiosk_activate',
  windowMs: 5 * 60_000,
  maxRequests: 30,
  message: 'Demasiados intentos de activación Kiosko desde esta IP. Espera unos minutos.',
});

const kioskAutoReconnectRateLimiter = createIpRateLimiter({
  keyPrefix: 'kiosk_reconnect',
  windowMs: 5 * 60_000,
  maxRequests: 30,
  message: 'Demasiados intentos de reconexión Kiosko desde esta IP. Espera unos minutos.',
});

const kioskUnlockRateLimiter = createIpRateLimiter({
  keyPrefix: 'kiosk_unlock_pin',
  windowMs: 5 * 60_000,
  maxRequests: 8,
  message: 'Demasiados intentos de PIN de supervisor. Espera 5 minutos antes de volver a intentar.',
});

// ==================== RUTAS PÚBLICAS DE ACTIVACIÓN / RECONEXIÓN KIOSKO ====================

// POST /api/v1/tenant/kiosk/activate-code - Canjea un código corto de QR (/kiosko?k=XXXXXXXXXX) por el token JWT de terminal
kioskPublicRouter.post('/kiosk/activate-code', kioskActivateRateLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const code = String(req.body?.code || '').trim().toUpperCase();
    if (!code || code.length < 6) {
      res.status(400).json({ success: false, code: 'KIOSK_LINK_EXPIRED', message: 'Código de activación Kiosko inválido.' });
      return;
    }

    const deviceId = String(req.headers['x-kiosk-device-id'] || '').trim();
    const fingerprintHash = String(req.headers['x-kiosk-device-fingerprint'] || '').trim();
    const legacyFingerprintHash = String(req.headers['x-kiosk-device-fingerprint-legacy'] || '').trim();
    const rawDetectedModel = String(req.headers['x-kiosk-device-model'] || '').trim().slice(0, 80);
    const detectedModel = rawDetectedModel && rawDetectedModel !== 'K' ? rawDetectedModel : '';

    const rows = await prisma.legalParameter.findMany({
      where: { category: 'SYSTEM_SETTINGS', parameterKey: { startsWith: 'TENANT_SETTINGS_' } },
    });

    const nowMs = Date.now();
    for (const r of rows) {
      const tenantId = r.parameterKey.replace('TENANT_SETTINGS_', '');
      if (!r.stringValue) continue;
      let parsed: any = null;
      try {
        parsed = JSON.parse(r.stringValue);
      } catch {
        continue;
      }
      if (!parsed || !parsed.kioskDeviceSecret) continue;

      const pendingList = Array.isArray(parsed.kioskPendingEnrollments) ? parsed.kioskPendingEnrollments : [];
      const pendingMatch = pendingList.find((p: any) => String(p.shortCode || '').toUpperCase() === code);
      if (pendingMatch) {
        if (new Date(pendingMatch.expiresAt).getTime() < nowMs) {
          res.status(403).json({
            success: false,
            code: 'KIOSK_LINK_EXPIRED',
            message: 'Este código QR expiró. Genere un nuevo enlace en Asistencia → Vincular Tablet / Móvil.',
          });
          return;
        }
        const kioskToken = jwt.sign(
          {
            type: 'KIOSK_TERMINAL',
            role: 'KIOSK_TERMINAL',
            tenantId,
            secret: parsed.kioskDeviceSecret,
            nonce: pendingMatch.nonce,
          },
          config.jwtSecret,
          { expiresIn: '365d' }
        );
        res.json({ success: true, data: { tenantId, kioskToken, mode: 'NEW_DEVICE' } });
        return;
      }

      const devicesList = Array.isArray(parsed.kioskAuthorizedDevices) ? parsed.kioskAuthorizedDevices : [];
      const devMatch = devicesList.find((d: any) => String(d.reconnectCode || '').toUpperCase() === code);
      if (devMatch) {
        if (devMatch.status !== 'ACTIVE') {
          res.status(403).json({
            success: false,
            code: 'KIOSK_DEVICE_REVOKED',
            message: `El equipo ${devMatch.id} fue revocado por Administración.`,
          });
          return;
        }
        const fpMatches =
          (!!fingerprintHash && devMatch.fingerprintHash === fingerprintHash) ||
          (!!legacyFingerprintHash && devMatch.fingerprintHash === legacyFingerprintHash);
        const idMatches = !!deviceId && devMatch.deviceId === deviceId;
        const modelMatches =
          !devMatch.detectedModel ||
          !detectedModel ||
          String(devMatch.detectedModel).toUpperCase() === detectedModel.toUpperCase();
        if ((!idMatches && !fpMatches) || !modelMatches) {
          res.status(403).json({
            success: false,
            code: !modelMatches ? 'KIOSK_HARDWARE_MISMATCH' : 'KIOSK_FINGERPRINT_MISMATCH',
            message: `Este QR pertenece exclusivamente al equipo ${devMatch.id} (${devMatch.name}).`,
          });
          return;
        }
        const kioskToken = jwt.sign(
          {
            type: 'KIOSK_TERMINAL',
            role: 'KIOSK_TERMINAL',
            tenantId,
            secret: parsed.kioskDeviceSecret,
            nonce: devMatch.nonce,
            boundDeviceId: devMatch.deviceId,
          },
          config.jwtSecret,
          { expiresIn: '365d' }
        );
        res.json({ success: true, data: { tenantId, kioskToken, mode: 'RECONNECT', resolvedDeviceId: devMatch.deviceId } });
        return;
      }
    }

    res.status(404).json({
      success: false,
      code: 'KIOSK_LINK_EXPIRED',
      message: 'Este enlace o código QR ya fue utilizado o expiró. Genere uno nuevo desde RRHH.',
    });
  } catch (error: any) {
    console.error('Error al activar código corto Kiosko:', error);
    res.status(500).json({ success: false, message: 'Error interno al validar código QR de Kiosko.' });
  }
});

// POST /api/v1/tenant/kiosk/auto-reconnect - Reconexión automática de terminal YA registrada tras Desbloquear → Conectar en RRHH
kioskPublicRouter.post('/kiosk/auto-reconnect', kioskAutoReconnectRateLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const deviceId = String(req.headers['x-kiosk-device-id'] || '').trim();
    const fingerprintHash = String(req.headers['x-kiosk-device-fingerprint'] || '').trim();
    const legacyFingerprintHash = String(req.headers['x-kiosk-device-fingerprint-legacy'] || '').trim();
    const platformLabel = String(req.headers['x-kiosk-device-platform'] || '').trim().slice(0, 80);
    const rawDetectedModel = String(req.headers['x-kiosk-device-model'] || '').trim().slice(0, 80);
    const detectedModel = rawDetectedModel && rawDetectedModel !== 'K' ? rawDetectedModel : '';
    const hintTenantId = String(req.body?.tenantId || '').trim();

    if (!deviceId || deviceId.length < 12 || !fingerprintHash || fingerprintHash.length < 12) {
      res.status(403).json({
        success: false,
        code: 'KIOSK_INVALID_DEVICE_HEADERS',
        message: 'Identificador de dispositivo no válido.',
      });
      return;
    }

    const whereClause = hintTenantId
      ? { category: 'SYSTEM_SETTINGS', parameterKey: `TENANT_SETTINGS_${hintTenantId}` }
      : { category: 'SYSTEM_SETTINGS', parameterKey: { startsWith: 'TENANT_SETTINGS_' } };

    let rows = await prisma.legalParameter.findMany({ where: whereClause });
    if (hintTenantId && rows.length === 0) {
      rows = await prisma.legalParameter.findMany({
        where: { category: 'SYSTEM_SETTINGS', parameterKey: { startsWith: 'TENANT_SETTINGS_' } },
      });
    }

    for (const r of rows) {
      const tenantId = r.parameterKey.replace('TENANT_SETTINGS_', '');
      if (!r.stringValue) continue;
      let parsed: any = null;
      try {
        parsed = JSON.parse(r.stringValue);
      } catch {
        continue;
      }
      if (!parsed || !parsed.kioskDeviceSecret) continue;

      const devices: any[] = Array.isArray(parsed.kioskAuthorizedDevices) ? [...parsed.kioskAuthorizedDevices] : [];
      const fpMatches = (d: any): boolean =>
        d.fingerprintHash === fingerprintHash ||
        (!!legacyFingerprintHash && d.fingerprintHash === legacyFingerprintHash);
      const modelMatches = (d: any): boolean => {
        if (!d.detectedModel || !detectedModel) return true;
        return String(d.detectedModel).toUpperCase() === detectedModel.toUpperCase();
      };

      let matched = devices.find((d) => d.deviceId === deviceId);
      if (!matched) {
        // Si cambió de navegador/PWA (nuevo deviceId), permitir reconexión solo si Administración está buscando activamente ese hardware exacto (huella + modelo)
        const searchCandidates = devices.filter(
          (d) =>
            d.status === 'ACTIVE' &&
            d.isConnected === true &&
            !!d.disconnectedAt &&
            fpMatches(d) &&
            !!d.detectedModel &&
            !!detectedModel &&
            String(d.detectedModel).toUpperCase() === detectedModel.toUpperCase()
        );
        if (searchCandidates.length === 1) {
          matched = searchCandidates[0];
          matched.deviceId = deviceId;
        }
      }
      if (!matched) continue;

      if (!fpMatches(matched)) {
        res.status(403).json({
          success: false,
          code: 'KIOSK_FINGERPRINT_MISMATCH',
          message: 'La huella física de este equipo no coincide con la terminal autorizada.',
        });
        return;
      }

      if (!modelMatches(matched)) {
        res.status(403).json({
          success: false,
          code: 'KIOSK_HARDWARE_MISMATCH',
          message: 'El modelo de hardware no coincide con la terminal autorizada.',
        });
        return;
      }

      if (matched.status !== 'ACTIVE') {
        res.status(403).json({
          success: false,
          code: 'KIOSK_DEVICE_REVOKED',
          message: `El dispositivo "${matched.name}" está bloqueado por Administración.`,
        });
        return;
      }

      if (matched.isConnected !== true) {
        res.status(403).json({
          success: false,
          code: 'KIOSK_DEVICE_DISCONNECTED',
          message: `La terminal "${matched.name}" está desconectada. Pulsa Conectar en RRHH para reanudar sin QR.`,
        });
        return;
      }

      if (!matched.nonce) matched.nonce = crypto.randomBytes(12).toString('hex');
      if (detectedModel && !matched.detectedModel) {
        matched.detectedModel = detectedModel;
        if (!matched.deviceModel) matched.deviceModel = detectedModel;
      }
      if (platformLabel) matched.platformLabel = platformLabel;
      matched.lastSeenAt = new Date().toISOString();
      delete matched.disconnectedAt;

      await saveTenantOperationalSettings(tenantId, { kioskAuthorizedDevices: devices }).catch(() => {});

      const kioskToken = jwt.sign(
        {
          type: 'KIOSK_TERMINAL',
          role: 'KIOSK_TERMINAL',
          tenantId,
          secret: parsed.kioskDeviceSecret,
          nonce: matched.nonce,
          boundDeviceId: matched.deviceId,
        },
        config.jwtSecret,
        { expiresIn: '365d' }
      );

      res.json({
        success: true,
        data: {
          tenantId,
          kioskToken,
          resolvedDeviceId: matched.deviceId,
        },
      });
      return;
    }

    res.status(404).json({
      success: false,
      code: 'KIOSK_DEVICE_NOT_FOUND',
      message: 'Este equipo aún no está registrado. Solicite un Enlace Único en RRHH.',
    });
  } catch (error: any) {
    console.error('Error al reconectar terminal Kiosko automáticamente:', error);
    res.status(500).json({ success: false, message: 'Error interno al verificar reconexión automática.' });
  }
});

// ==========================================
// MODO KIOSKO EXCLUSIVO (PWA + APROVISIONAMIENTO DE TABLETS / MÓVILES)
// ==========================================

const KIOSK_ONLINE_WINDOW_MS = 95 * 1000;

export function enrichKioskDevicesForResponse(devices: any[], nowMs = Date.now()) {
  return (Array.isArray(devices) ? devices : []).map((d) => {
    const lastSeenMs = d?.lastSeenAt ? new Date(d.lastSeenAt).getTime() : 0;
    const disconnectedAtMs = d?.disconnectedAt ? new Date(d.disconnectedAt).getTime() : 0;
    const validLastSeen = Number.isFinite(lastSeenMs) && lastSeenMs > 0;
    const seenAfterDisconnect = !disconnectedAtMs || (validLastSeen && lastSeenMs > disconnectedAtMs);
    const lastSeenSeconds = validLastSeen ? Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000)) : null;
    const isOnlineNow =
      d?.status === 'ACTIVE' &&
      d?.isConnected !== false &&
      validLastSeen &&
      seenAfterDisconnect &&
      nowMs - lastSeenMs <= KIOSK_ONLINE_WINDOW_MS;
    return {
      ...d,
      lastSeenSeconds,
      isOnlineNow,
    };
  });
}

// GET /api/v1/tenant/kiosk/devices - Listar terminales vinculadas, enlaces pendientes y PIN de supervisor
kioskProtectedRouter.get('/kiosk/devices', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const settings = await ensureKioskDeviceSecret(tenantId);
    const nowMs = Date.now();
    const devices = enrichKioskDevicesForResponse(settings.kioskAuthorizedDevices || [], nowMs);
    const pending = (Array.isArray(settings.kioskPendingEnrollments) ? settings.kioskPendingEnrollments : [])
      .filter((p) => new Date(p.expiresAt).getTime() > nowMs);

    res.json({
      success: true,
      data: {
        devices,
        pendingCount: pending.length,
        pendingEnrollments: pending,
        exitPin: settings.kioskExitPin || '1234',
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al consultar terminales autorizadas.' });
  }
});

// POST /api/v1/tenant/kiosk/provisioning-link - Generar enlace único de 1 SOLO USO para vincular 1 Tablet / Móvil específico
kioskProtectedRouter.post('/kiosk/provisioning-link', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const rawName = String(req.body?.deviceName || '').trim();
    const rawModel = String(req.body?.deviceModel || '').trim();
    const rawSerial = String(req.body?.hardwareSerial || '').trim();
    const requireHardwareSpecs = req.body?.requireHardwareSpecs === true;

    if (requireHardwareSpecs && (!rawName || !rawModel || !rawSerial)) {
      res.status(400).json({
        success: false,
        message: 'Ingresa nombre del dispositivo, modelo y N° de serie para evitar vinculaciones no autorizadas.',
      });
      return;
    }

    const deviceName = rawName ? rawName.slice(0, 60) : 'Tablet / Móvil Kiosko';
    const deviceModel = rawModel ? rawModel.slice(0, 80) : undefined;
    const hardwareSerial = rawSerial ? rawSerial.slice(0, 60) : undefined;

    const settings = await ensureKioskDeviceSecret(tenantId);
    const now = new Date();
    const existingDevices = Array.isArray(settings.kioskAuthorizedDevices) ? settings.kioskAuthorizedDevices : [];
    const activePending = (Array.isArray(settings.kioskPendingEnrollments) ? settings.kioskPendingEnrollments : [])
      .filter((p) => new Date(p.expiresAt).getTime() > now.getTime())
      .slice(-19);

    if (hardwareSerial) {
      const normalizedSerial = hardwareSerial.trim().toUpperCase();
      const conflictDevice = existingDevices.find(
        (d) => (d.hardwareSerial || '').trim().toUpperCase() === normalizedSerial
      );
      if (conflictDevice) {
        res.status(409).json({
          success: false,
          message: `El N° de Serie "${hardwareSerial}" ya pertenece al equipo "${conflictDevice.name}". Usa Conectar en ese equipo o edítalo sin duplicar.`,
        });
        return;
      }
      const conflictPending = activePending.find(
        (p) => (p.hardwareSerial || '').trim().toUpperCase() === normalizedSerial
      );
      if (conflictPending) {
        res.status(409).json({
          success: false,
          message: `Ya existe una solicitud pendiente con el N° de Serie "${hardwareSerial}". Usa "Ver QR" o elimínala antes de crear otra.`,
        });
        return;
      }
    }

    const nonce = crypto.randomBytes(12).toString('hex');
    const shortCode = crypto.randomBytes(5).toString('hex').toUpperCase();
    const expiresAt = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();

    activePending.push({
      nonce,
      shortCode,
      name: deviceName,
      deviceModel,
      hardwareSerial,
      createdAt: now.toISOString(),
      expiresAt,
    });

    const saved = await saveTenantOperationalSettings(tenantId, {
      kioskPendingEnrollments: activePending,
    });

    const kioskToken = jwt.sign(
      {
        type: 'KIOSK_TERMINAL',
        role: 'KIOSK_TERMINAL',
        tenantId,
        secret: saved.kioskDeviceSecret,
        nonce,
      },
      config.jwtSecret,
      { expiresIn: '365d' }
    );

    res.json({
      success: true,
      data: {
        tenantId,
        kioskToken,
        shortCode,
        nonce,
        deviceName,
        deviceModel: deviceModel || null,
        hardwareSerial: hardwareSerial || null,
        activationPath: `/kiosko?k=${shortCode}`,
        enrollPath: `/kiosko?enroll=${encodeURIComponent(kioskToken)}`,
        exitPin: saved.kioskExitPin || '1234',
        devices: enrichKioskDevicesForResponse(saved.kioskAuthorizedDevices || []),
        pendingCount: activePending.length,
        pendingEnrollments: activePending,
      },
    });
  } catch (error: any) {
    console.error('Error al generar enlace Kiosko:', error);
    res.status(500).json({ success: false, message: 'Error interno al generar enlace de Kiosko.' });
  }
});

// POST /api/v1/tenant/kiosk/devices/:deviceId/reconnect-link - Reconectar una terminal YA REGISTRADA sin generar duplicados ni nuevo cupo pendiente
kioskProtectedRouter.post('/kiosk/devices/:deviceId/reconnect-link', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { deviceId } = req.params;

    const settings = await ensureKioskDeviceSecret(tenantId);
    const devices = Array.isArray(settings.kioskAuthorizedDevices) ? [...settings.kioskAuthorizedDevices] : [];
    const target = devices.find((d) => d.deviceId === deviceId || d.id === deviceId);

    if (!target) {
      res.status(404).json({ success: false, message: 'Terminal Kiosko no encontrada.' });
      return;
    }

    let modified = false;
    if (target.status !== 'ACTIVE') {
      target.status = 'ACTIVE';
      modified = true;
    }
    if (target.isConnected !== true) {
      target.isConnected = true;
      modified = true;
    }
    if (!target.nonce) {
      target.nonce = crypto.randomBytes(12).toString('hex');
      modified = true;
    }
    const reconnectCode = crypto.randomBytes(5).toString('hex').toUpperCase();
    target.reconnectCode = reconnectCode;
    modified = true;

    // Si un administrador autenticado hace clic en "Conectar" directamente desde la misma tablet/móvil, adoptar su ID y huella V2 estable sin duplicar equipo
    let nextDevicesList = devices;
    if (req.body?.adoptCurrentDevice === true) {
      const headerDeviceId = String(req.headers['x-kiosk-device-id'] || '').trim();
      const headerFp = String(req.headers['x-kiosk-device-fingerprint'] || '').trim();
      const headerPlatform = String(req.headers['x-kiosk-device-platform'] || '').trim().slice(0, 80);
      const rawHeaderModel = String(req.headers['x-kiosk-device-model'] || '').trim().slice(0, 80);
      const headerModel = rawHeaderModel && rawHeaderModel !== 'K' ? rawHeaderModel : '';
      if (headerDeviceId.length >= 12 && headerFp.length >= 12) {
        if (target.deviceId !== headerDeviceId || target.fingerprintHash !== headerFp || (headerModel && !target.detectedModel)) {
          target.deviceId = headerDeviceId;
          target.fingerprintHash = headerFp;
          if (headerPlatform) target.platformLabel = headerPlatform;
          if (headerModel) {
            target.detectedModel = headerModel;
            if (!target.deviceModel) target.deviceModel = headerModel;
          }
          target.lastSeenAt = new Date().toISOString();
          delete target.disconnectedAt;
          modified = true;
        }
        const deduped = devices.filter((d) => d === target || d.deviceId !== headerDeviceId);
        if (deduped.length !== devices.length) {
          nextDevicesList = deduped;
          modified = true;
        }
      }
    }

    const saved = modified
      ? await saveTenantOperationalSettings(tenantId, { kioskAuthorizedDevices: nextDevicesList })
      : settings;

    const kioskToken = jwt.sign(
      {
        type: 'KIOSK_TERMINAL',
        role: 'KIOSK_TERMINAL',
        tenantId,
        secret: saved.kioskDeviceSecret,
        nonce: target.nonce,
        boundDeviceId: target.deviceId,
      },
      config.jwtSecret,
      { expiresIn: '365d' }
    );

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: 'KIOSK_DEVICE_RECONNECT_ENABLED',
        resource: 'KIOSK_TERMINAL',
        details: JSON.stringify({ terminalCode: target.id, name: target.name }),
      },
    }).catch(() => {});

    const enrichedDevices = enrichKioskDevicesForResponse(saved.kioskAuthorizedDevices || []);
    const enrichedTarget = enrichedDevices.find((d) => d.deviceId === target.deviceId) || target;

    res.json({
      success: true,
      message: `Buscando "${target.name}" (${target.id}) para reconectar automáticamente.`,
      data: {
        tenantId,
        device: enrichedTarget,
        kioskToken,
        shortCode: reconnectCode,
        activationPath: `/kiosko?k=${reconnectCode}`,
        enrollPath: `/kiosko?enroll=${encodeURIComponent(kioskToken)}`,
        exitPin: saved.kioskExitPin || '1234',
        devices: enrichedDevices,
      },
    });
  } catch (error: any) {
    console.error('Error al generar enlace de reconexión Kiosko:', error);
    res.status(500).json({ success: false, message: 'Error interno al generar reconexión del dispositivo.' });
  }
});

// POST /api/v1/tenant/kiosk/devices/:deviceId/disconnect - Desconectar sesión activa de una terminal sin bloquearla
kioskProtectedRouter.post('/kiosk/devices/:deviceId/disconnect', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { deviceId } = req.params;

    const settings = await getEffectiveTenantSettings(tenantId);
    const devices = Array.isArray(settings.kioskAuthorizedDevices) ? [...settings.kioskAuthorizedDevices] : [];
    const target = devices.find((d) => d.deviceId === deviceId || d.id === deviceId);

    if (!target) {
      res.status(404).json({ success: false, message: 'Terminal Kiosko no encontrada.' });
      return;
    }

    target.isConnected = false;
    target.disconnectedAt = new Date().toISOString();
    target.nonce = crypto.randomBytes(12).toString('hex');
    delete target.reconnectCode;

    await saveTenantOperationalSettings(tenantId, { kioskAuthorizedDevices: devices });

    res.json({
      success: true,
      message: `Dispositivo "${target.name}" desconectado correctamente.`,
      data: { devices: enrichKioskDevicesForResponse(devices) },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al desconectar dispositivo Kiosko.' });
  }
});

// DELETE /api/v1/tenant/kiosk/pending/:nonce - Eliminar una solicitud pendiente (o 'ALL' para limpiar todas)
kioskProtectedRouter.delete('/kiosk/pending/:nonce', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { nonce } = req.params;
    const settings = await getEffectiveTenantSettings(tenantId);
    const currentPending = Array.isArray(settings.kioskPendingEnrollments) ? settings.kioskPendingEnrollments : [];
    const nowMs = Date.now();
    const nextPending =
      nonce === 'ALL'
        ? []
        : currentPending.filter((p) => p.nonce !== nonce && new Date(p.expiresAt).getTime() > nowMs);

    await saveTenantOperationalSettings(tenantId, { kioskPendingEnrollments: nextPending });
    res.json({
      success: true,
      message: nonce === 'ALL' ? 'Solicitudes pendientes eliminadas.' : 'Solicitud pendiente eliminada.',
      data: { pendingCount: nextPending.length, pendingEnrollments: nextPending },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al eliminar solicitud pendiente.' });
  }
});

// PATCH /api/v1/tenant/kiosk/devices/:deviceId - Bloquear, desbloquear o editar alias/serie de una terminal específica
kioskProtectedRouter.patch('/kiosk/devices/:deviceId', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { deviceId } = req.params;
    const { status, name, deviceModel, hardwareSerial } = req.body || {};

    const settings = await getEffectiveTenantSettings(tenantId);
    const devices = Array.isArray(settings.kioskAuthorizedDevices) ? [...settings.kioskAuthorizedDevices] : [];
    const target = devices.find((d) => d.deviceId === deviceId || d.id === deviceId);

    if (!target) {
      res.status(404).json({ success: false, message: 'Terminal Kiosko no encontrada.' });
      return;
    }

    if (typeof hardwareSerial === 'string' && hardwareSerial.trim()) {
      const normalizedSn = hardwareSerial.trim().toUpperCase();
      const conflict = devices.find(
        (d) => d.deviceId !== target.deviceId && (d.hardwareSerial || '').trim().toUpperCase() === normalizedSn
      );
      if (conflict) {
        res.status(409).json({
          success: false,
          message: `El N° de Serie "${hardwareSerial.trim()}" ya está asignado a "${conflict.name}".`,
        });
        return;
      }
    }

    if (status === 'ACTIVE' || status === 'REVOKED') {
      target.status = status;
      target.disconnectedAt = new Date().toISOString();
      if (status === 'REVOKED') {
        target.isConnected = false;
        delete target.reconnectCode;
      } else {
        target.isConnected = false;
      }
    }
    if (typeof name === 'string' && name.trim()) target.name = name.trim().slice(0, 60);
    if (typeof deviceModel === 'string') {
      const cleanModel = deviceModel.trim().slice(0, 80);
      target.deviceModel = cleanModel || undefined;
    }
    if (typeof hardwareSerial === 'string') {
      const cleanSn = hardwareSerial.trim().slice(0, 60);
      target.hardwareSerial = cleanSn || undefined;
    }

    await saveTenantOperationalSettings(tenantId, { kioskAuthorizedDevices: devices });

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: status === 'REVOKED' ? 'KIOSK_DEVICE_REVOKED' : 'KIOSK_DEVICE_UPDATED',
        resource: 'KIOSK_TERMINAL',
        details: JSON.stringify({ terminalCode: target.id, status: target.status, name: target.name, deviceModel: target.deviceModel, hardwareSerial: target.hardwareSerial }),
      },
    }).catch(() => {});

    res.json({
      success: true,
      message: status === 'REVOKED'
        ? `Dispositivo "${target.name}" bloqueado. Ya no podrá acceder al sistema.`
        : `Dispositivo "${target.name}" actualizado.`,
      data: { devices: enrichKioskDevicesForResponse(devices) },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al actualizar estado de terminal.' });
  }
});

// DELETE /api/v1/tenant/kiosk/devices/:deviceId - Eliminar registro de una terminal revocada/descartada
kioskProtectedRouter.delete('/kiosk/devices/:deviceId', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { deviceId } = req.params;

    const settings = await getEffectiveTenantSettings(tenantId);
    const devices = Array.isArray(settings.kioskAuthorizedDevices) ? settings.kioskAuthorizedDevices : [];
    const filtered = devices.filter((d) => d.deviceId !== deviceId && d.id !== deviceId);

    await saveTenantOperationalSettings(tenantId, { kioskAuthorizedDevices: filtered });
    res.json({ success: true, message: 'Terminal eliminada de la lista de dispositivos.', data: { devices: enrichKioskDevicesForResponse(filtered) } });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al eliminar terminal.' });
  }
});

// POST /api/v1/tenant/kiosk/rotate-secret - Rotar secreto global (revoca TODAS las tablets/enlaces previos) y opcionalmente actualizar PIN
kioskProtectedRouter.post('/kiosk/rotate-secret', requireModuleAccess('attendance', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { exitPin, rotateToken = true } = req.body || {};
    const current = await ensureKioskDeviceSecret(tenantId);
    const newSecret = rotateToken ? crypto.randomBytes(16).toString('hex') : current.kioskDeviceSecret;
    const cleanPin =
      typeof exitPin === 'string' && exitPin.trim().length >= 4 && exitPin.trim().length <= 12
        ? exitPin.trim()
        : (current.kioskExitPin || '1234');

    const currentDevices = Array.isArray(current.kioskAuthorizedDevices) ? current.kioskAuthorizedDevices : [];
    const updatedDevices = rotateToken
      ? currentDevices.map((d) => ({ ...d, status: 'REVOKED' as const }))
      : currentDevices;

    let newNonce = '';
    const nextPending = rotateToken ? [] : (Array.isArray(current.kioskPendingEnrollments) ? [...current.kioskPendingEnrollments] : []);
    if (rotateToken) {
      newNonce = crypto.randomBytes(12).toString('hex');
      const now = new Date();
      nextPending.push({
        nonce: newNonce,
        name: 'Nueva Terminal Kiosko',
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString(),
      });
    }

    const saved = await saveTenantOperationalSettings(tenantId, {
      kioskDeviceSecret: newSecret,
      kioskExitPin: cleanPin,
      kioskAuthorizedDevices: updatedDevices,
      kioskPendingEnrollments: nextPending,
    });

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || 'system',
        userRole: req.user?.role || 'SYSTEM',
        action: rotateToken ? 'KIOSK_SECRET_ROTATED' : 'KIOSK_PIN_UPDATED',
        resource: 'KIOSK_TERMINAL',
        details: JSON.stringify({ rotateToken, pinUpdated: !!exitPin }),
      },
    }).catch(() => {});

    const kioskToken = rotateToken
      ? jwt.sign(
          {
            type: 'KIOSK_TERMINAL',
            role: 'KIOSK_TERMINAL',
            tenantId,
            secret: saved.kioskDeviceSecret,
            nonce: newNonce,
          },
          config.jwtSecret,
          { expiresIn: '365d' }
        )
      : '';

    res.json({
      success: true,
      message: rotateToken
        ? 'Todas las terminales anteriores fueron revocadas. Se generó un nuevo enlace único.'
        : 'PIN de supervisor del Kiosko actualizado.',
      data: {
        tenantId,
        kioskToken,
        activationPath: kioskToken ? `/kiosko?enroll=${encodeURIComponent(kioskToken)}` : '',
        exitPin: saved.kioskExitPin,
        devices: saved.kioskAuthorizedDevices,
      },
    });
  } catch (error: any) {
    console.error('Error al rotar secreto Kiosko:', error);
    res.status(500).json({ success: false, message: 'Error interno al actualizar seguridad de Kiosko.' });
  }
});

// Helper seguro: datos operativos reales para el Kiosko (colaboradores activos, marcaciones reales del día y turnos configurados)
async function buildKioskLiveData(tenantId: string, includePhotos = true) {
  const { utcDate } = getLimaDateInfo(new Date());
  const [settings, shifts, activeEmployees, todayRecords] = await Promise.all([
    getEffectiveTenantSettings(tenantId),
    ensureAndGetShifts(tenantId),
    prisma.employee.findMany({
      where: { tenantId, status: 'ACTIVE' },
      select: {
        id: true,
        fullName: true,
        documentType: true,
        documentNumber: true,
        position: true,
        department: true,
        birthDate: true,
        biometric: {
          select: {
            ...(includePhotos ? { faceDescriptor: true } : {}),
            isActive: true,
            deviceSyncDate: true,
          },
        },
      },
      orderBy: { fullName: 'asc' },
    }),
    prisma.attendanceRecord.findMany({
      where: { tenantId, date: utcDate },
      include: {
        employee: {
          select: { id: true, fullName: true, documentNumber: true, position: true },
        },
      },
    }),
  ]);

  const formatLimaTime = (dt: Date) =>
    dt.toLocaleTimeString('es-PE', {
      timeZone: 'America/Lima',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });

  type KioskFeedItem = {
    ts: number;
    employeeName: string;
    documentNumber: string;
    step: string;
    time: string;
    status: 'on_time' | 'late' | 'break' | 'checkout';
    statusLabel: string;
  };
  const events: KioskFeedItem[] = [];

  for (const r of todayRecords) {
    const empName = r.employee?.fullName || 'Colaborador';
    const docNum = r.employee?.documentNumber || '';
    if (r.checkIn) {
      const lateMin = Number(r.lateMinutes || 0);
      events.push({
        ts: r.checkIn.getTime(),
        employeeName: empName,
        documentNumber: docNum,
        step: 'Ingreso',
        time: formatLimaTime(r.checkIn),
        status: lateMin > 0 ? 'late' : 'on_time',
        statusLabel: lateMin > 0 ? `Tardanza (+${lateMin}m)` : 'Puntual',
      });
    }
    if (r.lunchOut) {
      events.push({
        ts: r.lunchOut.getTime(),
        employeeName: empName,
        documentNumber: docNum,
        step: 'Salida Intermedia',
        time: formatLimaTime(r.lunchOut),
        status: 'break',
        statusLabel: 'Pausa / Corte',
      });
    }
    if (r.lunchReturn) {
      const excMin = Number(r.lunchExcessMinutes || 0);
      events.push({
        ts: r.lunchReturn.getTime(),
        employeeName: empName,
        documentNumber: docNum,
        step: 'Reingreso',
        time: formatLimaTime(r.lunchReturn),
        status: excMin > 0 ? 'late' : 'on_time',
        statusLabel: excMin > 0 ? `Exceso (+${excMin}m)` : 'Retorno puntual',
      });
    }
    if (r.checkOut) {
      const ot = Number(r.overtimeHours || 0);
      events.push({
        ts: r.checkOut.getTime(),
        employeeName: empName,
        documentNumber: docNum,
        step: 'Salida Final',
        time: formatLimaTime(r.checkOut),
        status: 'checkout',
        statusLabel: ot > 0 ? `+${ot}h extra` : 'Salida',
      });
    }
  }

  events.sort((a, b) => b.ts - a.ts);
  const recentPunches = events.slice(0, 12).map(({ ts: _ts, ...rest }) => rest);

  return {
    photosIncluded: includePhotos,
    employees: await Promise.all(activeEmployees.map(async (e: any) => {
      const bioPhoto = includePhotos && e.biometric?.isActive && e.biometric?.faceDescriptor
        ? await resolveStoredPhotoAsDataUrl(e.biometric.faceDescriptor)
        : undefined;
      return {
        id: e.id,
        fullName: e.fullName,
        documentType: e.documentType || '01',
        documentNumber: e.documentNumber,
        position: e.position,
        department: e.department,
        birthDate: e.birthDate ? e.birthDate.toISOString() : null,
        photoUrl: bioPhoto,
        biometricEnrolled: Boolean(e.biometric?.isActive),
        enrolledAt: e.biometric?.deviceSyncDate ? e.biometric.deviceSyncDate.toISOString() : null,
      };
    })),
    recentPunches,
    shifts: shifts.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      hours: s.hours,
      isSplitShift: Boolean(s.isSplitShift),
      toleranceMinutes: s.toleranceMinutes,
      breakMinutes: s.breakMinutes,
      type: s.type,
    })),
    kioskRules: (() => {
      const rules = resolveLunchRules(settings);
      return {
        toleranceMinutes: rules.entryGraceMin,
        lunchMinutes: rules.lunchAllowedMin,
        lunchGraceMinutes: rules.lunchGraceMin,
      };
    })(),
    summary: {
      totalActiveEmployees: activeEmployees.length,
      markedTodayCount: todayRecords.length,
      totalEventsToday: events.length,
    },
  };
}

// GET /api/v1/tenant/kiosk/live-data - Obtener marcaciones reales del día y colaboradores activos en el Kiosko
kioskProtectedRouter.get('/kiosk/live-data', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const role = req.user?.role || '';
    const isKioskRole = role === 'KIOSK_TERMINAL';
    const isSupervisorRole = ['SUPER_ADMIN', 'TENANT_ADMIN', 'HR_MANAGER', 'ATTENDANCE_SUPERVISOR'].includes(role);
    const hasAttendanceTotal = (await getUserModulePermission(role, 'attendance', tenantId)) === 'TOTAL';

    if (!isKioskRole && !isSupervisorRole && !hasAttendanceTotal) {
      res.status(403).json({ success: false, message: 'No autorizado para consultar datos del Kiosko.' });
      return;
    }

    const includePhotos = !(req.query.lite === '1' || req.query.lite === 'true' || req.query.includePhotos === '0' || req.query.includePhotos === 'false');
    const liveData = await buildKioskLiveData(tenantId, includePhotos);
    res.json({ success: true, data: liveData });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al obtener datos en vivo del Kiosko.' });
  }
});

// GET /api/v1/tenant/kiosk/verify - Verifica si la terminal/sesión está autorizada para operar e instalar el Kiosko PWA
kioskProtectedRouter.get('/kiosk/verify', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const role = req.user?.role || '';
    const isKioskRole = role === 'KIOSK_TERMINAL';
    const isSupervisorRole = ['SUPER_ADMIN', 'TENANT_ADMIN', 'HR_MANAGER', 'ATTENDANCE_SUPERVISOR'].includes(role);
    const hasAttendanceTotal = (await getUserModulePermission(role, 'attendance', tenantId)) === 'TOTAL';

    if (!isKioskRole && !isSupervisorRole && !hasAttendanceTotal) {
      res.status(403).json({
        success: false,
        message: 'Esta cuenta no tiene permisos para operar o instalar una Terminal Kiosko.',
      });
      return;
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, businessName: true, tradeName: true, status: true },
    });

    if (!tenant || tenant.status === 'SUSPENDED') {
      res.status(403).json({ success: false, message: 'Empresa suspendida o no encontrada.' });
      return;
    }

    const liveData = await buildKioskLiveData(tenantId);

    res.json({
      success: true,
      data: {
        valid: true,
        mode: isKioskRole ? 'KIOSK_TERMINAL' : 'SUPERVISOR_SESSION',
        tenantId: tenant.id,
        businessName: tenant.businessName,
        tradeName: tenant.tradeName,
        deviceSerialCode: req.user?.kioskDeviceSerialCode || null,
        deviceName: req.user?.kioskDeviceName || null,
        hardwareSerial: req.user?.kioskHardwareSerial || null,
        resolvedDeviceId: req.user?.kioskDeviceId || null,
        liveData,
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al verificar autorización de Kiosko.' });
  }
});

// POST /api/v1/tenant/kiosk/unlock - Valida el PIN de supervisor para desbloquear acciones del Kiosko
kioskProtectedRouter.post('/kiosk/unlock', kioskUnlockRateLimiter, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const pin = String(req.body?.pin || '').trim();
    if (!pin) {
      res.status(400).json({ success: false, message: 'Debe ingresar el PIN de supervisor.' });
      return;
    }

    const settings = await getEffectiveTenantSettings(tenantId);
    const expectedPin = (settings.kioskExitPin || '1234').trim();

    if (pin !== expectedPin) {
      res.status(403).json({ success: false, valid: false, message: 'PIN de supervisor incorrecto.' });
      return;
    }

    res.json({ success: true, valid: true, message: 'PIN de supervisor verificado.' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al verificar PIN de supervisor.' });
  }
});

// POST /api/v1/tenant/kiosk/employees/enroll - Registrar nuevo colaborador y/o guardar enrolamiento facial desde la tablet Kiosko
kioskProtectedRouter.post('/kiosk/employees/enroll', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const role = req.user?.role || '';
    const isKioskRole = role === 'KIOSK_TERMINAL';
    const isSupervisorRole = ['SUPER_ADMIN', 'TENANT_ADMIN', 'HR_MANAGER', 'ATTENDANCE_SUPERVISOR'].includes(role);
    const hasAttendanceTotal = (await getUserModulePermission(role, 'attendance', tenantId)) === 'TOTAL';

    if (!isKioskRole && !isSupervisorRole && !hasAttendanceTotal) {
      res.status(403).json({ success: false, message: 'No autorizado para registrar o enrolar colaboradores desde el Kiosko.' });
      return;
    }

    const body = req.body || {};
    const mode: 'NEW' | 'EXISTING' = body.mode === 'EXISTING' ? 'EXISTING' : 'NEW';
    const cleanDoc = String(body.documentNumber || '').trim().replace(/\s+/g, '').toUpperCase();

    if (!cleanDoc && mode === 'NEW') {
      res.status(400).json({ success: false, message: 'Ingrese el DNI / documento del colaborador.' });
      return;
    }

    const rawPhoto = typeof body.photoDataUrl === 'string' ? body.photoDataUrl.trim() : '';
    const hasPhoto = Boolean(rawPhoto);
    if (hasPhoto) {
      if (!rawPhoto.startsWith('data:image/')) {
        res.status(400).json({ success: false, message: 'Formato de captura facial inválido.' });
        return;
      }
      if (rawPhoto.length > 1_800_000) {
        res.status(400).json({ success: false, message: 'La fotografía facial supera el tamaño máximo permitido.' });
        return;
      }
    }

    let employee: { id: string; fullName: string; documentNumber: string; position: string; department: string | null } | null = null;

    if (mode === 'EXISTING') {
      const empId = typeof body.employeeId === 'string' ? body.employeeId.trim() : '';
      if (empId) {
        employee = await prisma.employee.findFirst({
          where: { id: empId, tenantId, status: 'ACTIVE' },
          select: { id: true, fullName: true, documentNumber: true, position: true, department: true },
        });
      }
      if (!employee && cleanDoc) {
        employee = await prisma.employee.findFirst({
          where: { tenantId, documentNumber: cleanDoc, status: 'ACTIVE' },
          select: { id: true, fullName: true, documentNumber: true, position: true, department: true },
        });
      }
      if (!employee) {
        res.status(404).json({ success: false, message: 'Colaborador activo no encontrado.' });
        return;
      }
      if (!hasPhoto) {
        res.status(400).json({ success: false, message: 'Capture la fotografía facial antes de guardar el enrolamiento.' });
        return;
      }
    } else {
      const documentType = normalizeEmployeeDocType(body.documentType);
      if (documentType === '01') {
        if (!/^\d{8}$/.test(cleanDoc)) {
          res.status(400).json({
            success: false,
            message: `DNI inválido (ingresó ${cleanDoc.length} ${cleanDoc.length === 1 ? 'carácter' : 'caracteres'}). El DNI peruano debe tener exactamente 8 dígitos numéricos.`,
          });
          return;
        }
      } else if (!/^[A-Z0-9-]{6,20}$/.test(cleanDoc)) {
        res.status(400).json({
          success: false,
          message: 'El Carné de Extranjería / Pasaporte debe tener entre 6 y 20 caracteres alfanuméricos.',
        });
        return;
      }

      const firstName = String(body.firstName || '').trim();
      const paternalSurname = String(body.paternalSurname || '').trim();
      const maternalSurname = String(body.maternalSurname || '').trim();
      const position = String(body.position || '').trim();
      const department = String(body.department || '').trim() || 'Operaciones';
      const parsedSalary = Number(body.basicSalary);
      const basicSalary = Number.isFinite(parsedSalary) && parsedSalary >= 1230 ? parsedSalary : 1230;

      if (!firstName || !paternalSurname || !position) {
        res.status(400).json({
          success: false,
          message: 'Complete nombres, apellido paterno y cargo del colaborador.',
        });
        return;
      }

      const existing = await prisma.employee.findUnique({
        where: { tenantId_documentNumber: { tenantId, documentNumber: cleanDoc } },
        select: { id: true },
      });

      if (!existing) {
        const [tenant, activeCount] = await Promise.all([
          prisma.tenant.findUnique({ where: { id: tenantId }, select: { maxEmployees: true, status: true } }),
          prisma.employee.count({ where: { tenantId, status: { not: 'TERMINATED' } } }),
        ]);
        if (!tenant || tenant.status === 'SUSPENDED') {
          res.status(403).json({ success: false, message: 'Empresa suspendida o no encontrada.' });
          return;
        }
        if (activeCount >= tenant.maxEmployees) {
          res.status(400).json({
            success: false,
            message: `Límite máximo de colaboradores alcanzado (${tenant.maxEmployees}).`,
          });
          return;
        }
      }

      const kioskSurnameParts = [paternalSurname, maternalSurname].filter((s) => s && s.trim() !== '' && s !== '-');
      const fullName =
        kioskSurnameParts.length > 0
          ? `${kioskSurnameParts.join(' ')}, ${firstName}`.toUpperCase()
          : firstName.toUpperCase();
      employee = await prisma.employee.upsert({
        where: { tenantId_documentNumber: { tenantId, documentNumber: cleanDoc } },
        update: {
          documentType,
          firstName: firstName.toUpperCase(),
          paternalSurname: paternalSurname.toUpperCase(),
          maternalSurname: maternalSurname.toUpperCase(),
          fullName,
          position,
          department,
          basicSalary,
          status: 'ACTIVE',
          terminationDate: null,
          terminationReason: null,
        },
        create: {
          tenantId,
          documentType,
          documentNumber: cleanDoc,
          firstName: firstName.toUpperCase(),
          paternalSurname: paternalSurname.toUpperCase(),
          maternalSurname: maternalSurname.toUpperCase(),
          fullName,
          position,
          department,
          basicSalary,
          hireDate: new Date(),
          regime: 'DL_728',
          pensionSystem: 'ONP',
          status: 'ACTIVE',
        },
        select: { id: true, fullName: true, documentNumber: true, position: true, department: true },
      });

      const shiftId = typeof body.shiftId === 'string' ? body.shiftId.trim() : '';
      const restDay = typeof body.restDay === 'string' && body.restDay.trim() ? body.restDay.trim() : 'Domingo';
      if (shiftId) {
        await assignEmployeeShiftInDb(tenantId, employee.id, shiftId, restDay).catch(() => {});
      }
    }

    if (hasPhoto && employee) {
      const s3Uri = await uploadDataUrlToS3(`employees/${tenantId}/${employee.id}`, rawPhoto);
      const storedDescriptor = s3Uri || rawPhoto;
      await prisma.employeeBiometric.upsert({
        where: { employeeId: employee.id },
        update: {
          faceDescriptor: storedDescriptor,
          deviceSyncDate: new Date(),
          isActive: true,
        },
        create: {
          employeeId: employee.id,
          faceDescriptor: storedDescriptor,
          deviceSyncDate: new Date(),
          isActive: true,
        },
      });
    }

    await prisma.auditLog.create({
      data: {
        tenantId,
        userId: req.user?.id,
        userEmail: req.user?.email || req.user?.kioskDeviceName || 'kiosk-tablet',
        userRole: role || 'KIOSK_TERMINAL',
        action: 'KIOSK_EMPLOYEE_ENROLLED',
        resource: 'EMPLOYEE',
        details: JSON.stringify({
          mode,
          employeeId: employee.id,
          documentNumber: employee.documentNumber,
          fullName: employee.fullName,
          biometricCaptured: hasPhoto,
          kioskDeviceId: req.user?.kioskDeviceId || null,
        }),
      },
    }).catch(() => {});

    const liveData = await buildKioskLiveData(tenantId);

    res.status(mode === 'NEW' ? 201 : 200).json({
      success: true,
      message:
        mode === 'NEW'
          ? hasPhoto
            ? `Colaborador ${employee.fullName} registrado y enrolado biométricamente.`
            : `Colaborador ${employee.fullName} registrado correctamente.`
          : `Rostro de ${employee.fullName} enrolado en esta terminal.`,
      data: {
        employee: {
          ...employee,
          photoUrl: hasPhoto ? rawPhoto : undefined,
          biometricEnrolled: hasPhoto,
        },
        liveData,
      },
    });
  } catch (error: any) {
    console.error('Error al enrolar colaborador desde Kiosko:', error);
    res.status(500).json({ success: false, message: 'Error interno al guardar colaborador o enrolamiento biométrico.' });
  }
});
