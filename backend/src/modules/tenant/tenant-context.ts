import { prisma } from '../../lib/prisma.js';
import { AuthRequest } from '../../middleware/auth.js';

let defaultPioRicoTenantId: string = 'piorico-rrhh-id';

// Inicializar empresa Pío Rico al arrancar en modo standalone
prisma.tenant
  .findFirst({
    where: {
      OR: [{ businessName: { contains: 'PIO RICO', mode: 'insensitive' } }, { ruc: '20100000001' }],
    },
  })
  .then(async (existing) => {
    if (existing) {
      defaultPioRicoTenantId = existing.id;
    } else {
      const firstAny = await prisma.tenant.findFirst({ orderBy: { createdAt: 'asc' } });
      if (firstAny) {
        defaultPioRicoTenantId = firstAny.id;
      } else {
        const created = await prisma.tenant.create({
          data: {
            id: 'piorico-rrhh-id',
            ruc: '20100000001',
            businessName: 'PÍO RICO S.A.C.',
            tradeName: 'Pío Rico',
            plan: 'ENTERPRISE',
            status: 'ACTIVE',
            maxEmployees: 100,
            address: 'Av. Nicolás de Piérola 450, Lima',
            contactEmail: 'rrhh@piorico.pe',
          },
        });
        defaultPioRicoTenantId = created.id;
      }
    }
  })
  .catch(() => {});

/**
 * Extrae el tenantId activo con aislamiento estricto multi-tenant.
 */
export function getTenantId(req: AuthRequest): string {
  // Usuarios de una empresa inquilina NO pueden suplantar otro tenant vía header X-Tenant-Id
  if (req.user && req.user.role !== 'SUPER_ADMIN') {
    if (req.user.tenantId) return req.user.tenantId;
    return defaultPioRicoTenantId;
  }

  const headerTenantId = req.headers['x-tenant-id'] as string;
  if (headerTenantId === 'piorico' || headerTenantId === 'piorico-rrhh-id') {
    return defaultPioRicoTenantId;
  }
  if (headerTenantId && headerTenantId !== 'default' && headerTenantId !== 'null' && headerTenantId !== 'undefined') {
    return headerTenantId;
  }
  if (req.user?.tenantId) return req.user.tenantId;
  return defaultPioRicoTenantId;
}

export function normalizeEmployeeDocType(raw?: string | null): '01' | '04' | '07' {
  const val = String(raw || '').trim().toUpperCase();
  if (val === '04' || val === 'CE' || val === 'CARNET_EXTRANJERIA' || val === 'CARNE_EXTRANJERIA') return '04';
  if (val === '07' || val === 'PASAPORTE' || val === 'PAS' || val === 'PASSPORT') return '07';
  return '01';
}
