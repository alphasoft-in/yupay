import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import dotenv from 'dotenv';
dotenv.config();

const prisma = new PrismaClient();
async function main() {
  console.log('📦 Generando backup de seguridad completo...');
  
  const tenants = await prisma.tenant.findMany();
  const users = await prisma.user.findMany();
  const legalParameters = await prisma.legalParameter.findMany();
  const employees = await prisma.employee.findMany();
  const payrollPeriods = await prisma.payrollPeriod.findMany();
  const payrollDetails = await prisma.payrollDetail.findMany();
  const attendanceRecords = await prisma.attendanceRecord.findMany();

  const backupData = {
    timestamp: new Date().toISOString(),
    tenants,
    users,
    legalParameters,
    employees,
    payrollPeriods,
    payrollDetails,
    attendanceRecords
  };

  const backupDir = path.resolve(process.cwd(), 'backend/data/backups');
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const filename = `backup_full_${Date.now()}.json`;
  const fullPath = path.join(backupDir, filename);
  fs.writeFileSync(fullPath, JSON.stringify(backupData, null, 2), 'utf-8');

  console.log(`✅ Backup guardado exitosamente en: ${fullPath}`);
  console.log({
    tenants: tenants.length,
    users: users.length,
    employees: employees.length,
    payrollPeriods: payrollPeriods.length,
    payrollDetails: payrollDetails.length,
    attendanceRecords: attendanceRecords.length
  });
}

main().catch(console.error).finally(() => prisma.$disconnect());
