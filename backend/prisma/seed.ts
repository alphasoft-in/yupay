import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Iniciando Seeding de Base de Datos SaaS de Planillas...');

  // 1. Crear o actualizar el Administrador General
  const superAdminEmail = 'rtipiani@gmail.com';
  const superAdminPasswordPlain = 'password123';
  const saltRounds = 10;
  const passwordHash = await bcrypt.hash(superAdminPasswordPlain, saltRounds);

  const superAdmin = await prisma.user.upsert({
    where: { email: superAdminEmail },
    update: {
      passwordHash,
      role: 'SUPER_ADMIN',
      fullName: 'Administrador General',
      isActive: true,
      tenantId: null,
    },
    create: {
      email: superAdminEmail,
      passwordHash,
      role: 'SUPER_ADMIN',
      fullName: 'Administrador General',
      isActive: true,
      tenantId: null,
    },
  });

  console.log(`✅ Superusuario configurado exitosamente:`);
  console.log(`   - Email: ${superAdmin.email}`);
  console.log(`   - Rol: ${superAdmin.role}`);
  console.log(`   - ID: ${superAdmin.id}`);

  // 2. Crear una Empresa Inquilina de Demostración (Tenant Demo)
  const demoTenant = await prisma.tenant.upsert({
    where: { ruc: '20601234567' },
    update: {},
    create: {
      ruc: '20601234567',
      businessName: 'INVERSIONES TECNOLÓGICAS DEL PERÚ S.A.C.',
      tradeName: 'TecnoPerú Soluciones',
      plan: 'ENTERPRISE',
      status: 'ACTIVE',
      maxEmployees: 500,
      contactEmail: 'contacto@tecnoperu.pe',
      contactPhone: '+51 987654321',
      address: 'Av. Javier Prado Este 456, San Isidro, Lima',
      ubigeo: '150131',
    },
  });

  console.log(`✅ Tenant Demo configurado: ${demoTenant.businessName} (RUC: ${demoTenant.ruc})`);

  // 3. Crear usuario Administrador del Tenant Demo
  const tenantAdminEmail = 'admin@tecnoperu.pe';
  const tenantAdminHash = await bcrypt.hash('password123', saltRounds);
  
  await prisma.user.upsert({
    where: { email: tenantAdminEmail },
    update: {
      tenantId: demoTenant.id,
      role: 'TENANT_ADMIN',
    },
    create: {
      email: tenantAdminEmail,
      passwordHash: tenantAdminHash,
      fullName: 'Carlos Mendoza (Gerente RRHH)',
      role: 'TENANT_ADMIN',
      isActive: true,
      tenantId: demoTenant.id,
    },
  });

  // 4. Sembrar Parámetros Legales del Perú con Vigencia
  const legalParametersData = [
    {
      parameterKey: 'RMV',
      category: 'LABOR_BENEFIT',
      name: 'Remuneración Mínima Vital',
      numericValue: 1230.00,
      referenceLaw: 'D.S. 015-2026-TR',
      effectiveStartDate: new Date('2026-01-01'),
      description: 'Piso salarial legal para jornada completa de 48 horas y base para Asignación Familiar (10%)',
    },
    {
      parameterKey: 'UIT',
      category: 'TAX',
      name: 'Unidad Impositiva Tributaria 2026',
      numericValue: 5500.00,
      referenceLaw: 'D.S. MEF 2026',
      effectiveStartDate: new Date('2026-01-01'),
      description: 'Base para la deducción de 7 UIT (S/ 38,500) y tramos progresivos de 5ta Categoría',
    },
    {
      parameterKey: 'ESSALUD_REGULAR',
      category: 'HEALTH',
      name: 'Aporte Empleador EsSalud',
      numericValue: 0.09,
      referenceLaw: 'Ley N° 26790',
      effectiveStartDate: new Date('2020-01-01'),
      description: '9% sobre la remuneración asegurable del mes',
    },
    {
      parameterKey: 'ESSALUD_EPS_CREDIT',
      category: 'HEALTH',
      name: 'Aporte Empleador EsSalud con Crédito EPS',
      numericValue: 0.0675,
      referenceLaw: 'Ley N° 26790',
      effectiveStartDate: new Date('2020-01-01'),
      description: '6.75% a EsSalud cuando la empresa ofrece Entidad Prestadora de Salud (EPS)',
    },
    {
      parameterKey: 'ONP_PERCENTAGE',
      category: 'PENSION',
      name: 'Aporte Trabajador ONP (D.L. 19990)',
      numericValue: 0.13,
      referenceLaw: 'D.L. 19990',
      effectiveStartDate: new Date('2020-01-01'),
      description: '13% de retención directa al sueldo asegurable',
    },
    {
      parameterKey: 'AFP_PRIMA_SEGURO_RATE',
      category: 'PENSION',
      name: 'Tasa Prima de Seguro AFP (SBS)',
      numericValue: 0.0137,
      referenceLaw: 'Circular SBS AFP',
      effectiveStartDate: new Date('2026-10-01'),
      description: '1.37% sobre remuneración hasta el tope máximo asegurable de la SBS',
    },
    {
      parameterKey: 'AFP_TOPE_SEGURO',
      category: 'PENSION',
      name: 'Remuneración Máxima Asegurable Prima SBS',
      numericValue: 12732.70,
      referenceLaw: 'Circular SBS AFP Noviembre 2026',
      effectiveStartDate: new Date('2026-10-01'),
      description: 'Tope trimestral para la aplicación de la tasa de prima de seguro previsional',
    },
    {
      parameterKey: 'ASIGNACION_FAMILIAR_PCT',
      category: 'LABOR_BENEFIT',
      name: 'Porcentaje Asignación Familiar',
      numericValue: 0.10,
      referenceLaw: 'Ley N° 25129',
      effectiveStartDate: new Date('2020-01-01'),
      description: '10% de la RMV vigente para trabajadores con hijos menores o con estudios superiores hasta 24 años',
    },
  ];

  for (const param of legalParametersData) {
    const existing = await prisma.legalParameter.findFirst({
      where: { parameterKey: param.parameterKey },
    });
    if (!existing) {
      await prisma.legalParameter.create({ data: param });
    }
  }

  console.log(`✅ Parámetros legales del Perú (RMV, UIT, EsSalud, ONP, AFP) sembrados correctamente.`);
  console.log('🎉 Seeding completado con éxito.');
}

main()
  .catch((e) => {
    console.error('❌ Error durante el seed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
