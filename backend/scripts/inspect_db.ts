import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
dotenv.config();

const prisma = new PrismaClient();
async function main() {
  const cols = await prisma.$queryRawUnsafe(`
    SELECT column_name, data_type 
    FROM information_schema.columns 
    WHERE table_name = 'Employee' 
    ORDER BY ordinal_position;
  `);
  console.log('Employee columns in DB:', cols);

  const tenants = await prisma.tenant.findMany({ select: { id: true, businessName: true, ruc: true } });
  console.log('Tenants:', tenants);
  const users = await prisma.user.findMany({ select: { id: true, email: true, fullName: true, role: true, tenantId: true } });
  console.log('Users:', users);
  const empCount = await prisma.employee.count();
  const payrollCount = await prisma.payrollPeriod.count();
  const detailCount = await prisma.payrollDetail.count();
  const attendanceCount = await prisma.attendanceRecord.count();
  const userCount = await prisma.user.count();
  console.log({ empCount, payrollCount, detailCount, attendanceCount, userCount });
}
main().catch(console.error).finally(() => prisma.$disconnect());
