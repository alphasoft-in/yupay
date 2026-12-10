import type { Request, Response, NextFunction, RequestHandler } from 'express';

export interface IpRateLimiterOptions {
  /** Ventana de tiempo en milisegundos */
  windowMs: number;
  /** Número máximo de peticiones permitidas por IP en la ventana */
  maxRequests: number;
  /** Mensaje devuelto con HTTP 429 cuando se excede el límite */
  message: string;
  /** Prefijo lógico para aislar contadores entre endpoints */
  keyPrefix?: string;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

/**
 * Extrae la IP real del cliente respetando cabeceras de proxy (Vercel / Nginx / Render).
 */
export function resolveClientIp(req: Pick<Request, 'headers' | 'ip' | 'socket'>): string {
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  if (Array.isArray(fwd) && fwd[0]) {
    return String(fwd[0]).split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * Crea un middleware Express de rate-limiting en memoria con limpieza automática
 * de ventanas vencidas para proteger rutas sensibles (login, activación Kiosko, SUNAT).
 */
export function createIpRateLimiter(options: IpRateLimiterOptions): RequestHandler {
  const { windowMs, maxRequests, message, keyPrefix = 'global' } = options;
  const buckets = new Map<string, RateBucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = `${keyPrefix}:${resolveClientIp(req)}`;

    // Evita crecimiento ilimitado si llegan miles de IPs efímeras
    if (buckets.size > 5000) {
      for (const [k, entry] of buckets.entries()) {
        if (now > entry.resetAt) buckets.delete(k);
      }
    }

    const existing = buckets.get(key);
    if (!existing || now > existing.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (existing.count >= maxRequests) {
      res.status(429).json({
        success: false,
        code: 'RATE_LIMIT_EXCEEDED',
        message,
      });
      return;
    }

    existing.count++;
    next();
  };
}
