import { AuthRequest } from '../../middleware/auth.js';

/**
 * Extrae el tenantId activo con aislamiento estricto multi-tenant.
 * - Usuarios de una empresa inquilina solo pueden operar sobre su propio tenantId.
 * - SUPER_ADMIN puede operar sobre cualquier tenant indicado en el header X-Tenant-Id.
 */
export function getTenantId(req: AuthRequest): string {
  if (req.user && req.user.role !== 'SUPER_ADMIN') {
    return req.user.tenantId || '';
  }

  const headerTenantId = String(req.headers['x-tenant-id'] || '').trim();
  if (
    headerTenantId &&
    headerTenantId !== 'default' &&
    headerTenantId !== 'null' &&
    headerTenantId !== 'undefined'
  ) {
    return headerTenantId;
  }

  return req.user?.tenantId || '';
}

export function normalizeEmployeeDocType(raw?: string | null): '01' | '04' | '07' {
  const val = String(raw || '').trim().toUpperCase();
  if (val === '04' || val === 'CE' || val === 'CARNET_EXTRANJERIA' || val === 'CARNE_EXTRANJERIA') return '04';
  if (val === '07' || val === 'PASAPORTE' || val === 'PAS' || val === 'PASSPORT') return '07';
  return '01';
}
