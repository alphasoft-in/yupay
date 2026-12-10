import { Router, Response } from 'express';
import { prisma } from '../../lib/prisma.js';
import { AuthRequest } from '../../middleware/auth.js';
import { requireModuleAccess } from '../../lib/system-config.js';
import { getLimaDateInfo, nextSequentialCode } from '../../lib/operations-db.js';
import { getTenantId } from './tenant-context.js';

export const advancesValesRouter = Router();

// ==========================================
// MÓDULO DE ADELANTOS DE SUELDO (PostgreSQL Relacional)
// ==========================================

// GET /api/v1/tenant/advances
advancesValesRouter.get('/advances', requireModuleAccess('advances_vales', 'OWN'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const level = (req as any).modulePermissionLevel;
    const where: any = { tenantId };
    if (level === 'OWN') {
      if (!req.user?.employeeId) {
        res.json({ success: true, data: [] });
        return;
      }
      where.employeeId = req.user.employeeId;
    }

    const advances = await prisma.salaryAdvance.findMany({
      where,
      include: {
        employee: {
          select: {
            id: true,
            fullName: true,
            documentNumber: true,
            position: true,
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    const formatted = advances.map((adv: any) => ({
      id: adv.id,
      code: adv.code,
      employeeId: adv.employeeId,
      employeeName: adv.employee?.fullName || 'Colaborador',
      employeeDocument: adv.employee?.documentNumber || '',
      employeePosition: adv.employee?.position || '',
      date: adv.date ? adv.date.toISOString().split('T')[0] : '',
      amount: adv.amount,
      reason: adv.reason,
      paymentMethod: adv.paymentMethod,
      bankName: adv.bankName,
      status: adv.status,
      notes: adv.notes || '',
      deductedIn: adv.deductedInPeriodId || null,
      createdAt: adv.createdAt
    }));

    res.json({ success: true, data: formatted });
  } catch (error: any) {
    console.error('Error al obtener adelantos:', error);
    res.status(500).json({ success: false, message: 'Error al consultar adelantos.' });
  }
});

// POST /api/v1/tenant/advances (Crear o Actualizar Adelanto)
advancesValesRouter.post('/advances', requireModuleAccess('advances_vales', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id, code, employeeId, amount, date, reason, paymentMethod, bankName, notes, status } = req.body;

    if (!employeeId || !amount || Number(amount) <= 0) {
      res.status(400).json({ success: false, message: 'Colaborador y monto válido son obligatorios.' });
      return;
    }

    const emp = await prisma.employee.findFirst({ where: { id: employeeId, tenantId } });
    if (!emp) {
      res.status(404).json({ success: false, message: 'Colaborador no encontrado en esta empresa.' });
      return;
    }

    let advanceCode = code ? String(code).trim().toUpperCase() : '';
    if (!advanceCode) {
      const existingCodes = await prisma.salaryAdvance.findMany({
        where: { tenantId, code: { startsWith: 'ADE-' } },
        select: { code: true },
      });
      advanceCode = nextSequentialCode(existingCodes, 'ADE-');
    }

    const payload = {
      tenantId,
      code: advanceCode,
      employeeId,
      amount: Number(amount),
      date: new Date(date || getLimaDateInfo().dateStr),
      reason: reason || 'Adelanto de Sueldo',
      paymentMethod: paymentMethod || 'TRANSFERENCIA',
      bankName: paymentMethod === 'TRANSFERENCIA' ? (bankName || 'BCP') : null,
      notes: notes || '',
      status: status || 'PENDING'
    };

    let result;
    if (id) {
      const existing = await prisma.salaryAdvance.findFirst({ where: { id, tenantId } });
      if (existing) {
        result = await prisma.salaryAdvance.update({
          where: { id },
          data: payload,
          include: { employee: true }
        });
      } else {
        result = await prisma.salaryAdvance.create({
          data: payload,
          include: { employee: true }
        });
      }
    } else {
      result = await prisma.salaryAdvance.create({
        data: payload,
        include: { employee: true }
      });
    }

    res.json({ success: true, data: result });
  } catch (error: any) {
    console.error('Error al guardar adelanto:', error);
    res.status(500).json({ success: false, message: 'Error al registrar adelanto.' });
  }
});

// PATCH /api/v1/tenant/advances/:id/status
advancesValesRouter.patch('/advances/:id/status', requireModuleAccess('advances_vales', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const { status } = req.body;

    const existing = await prisma.salaryAdvance.findFirst({ where: { id, tenantId } });
    if (!existing) {
      res.status(404).json({ success: false, message: 'Adelanto no encontrado.' });
      return;
    }

    const updated = await prisma.salaryAdvance.update({
      where: { id },
      data: { status }
    });
    res.json({ success: true, data: updated });
  } catch (error: any) {
    console.error('Error al actualizar estado de adelanto:', error);
    res.status(500).json({ success: false, message: 'Error al actualizar estado.' });
  }
});

// DELETE /api/v1/tenant/advances/:id
advancesValesRouter.delete('/advances/:id', requireModuleAccess('advances_vales', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const existing = await prisma.salaryAdvance.findFirst({ where: { id, tenantId } });
    if (!existing) {
      res.status(404).json({ success: false, message: 'Adelanto no encontrado.' });
      return;
    }
    await prisma.salaryAdvance.delete({ where: { id } });
    res.json({ success: true, message: 'Adelanto eliminado correctamente.' });
  } catch (error: any) {
    console.error('Error al eliminar adelanto:', error);
    res.status(500).json({ success: false, message: 'Error al eliminar adelanto.' });
  }
});

// ==========================================
// MÓDULO DE VALES Y CONSUMOS (PostgreSQL Relacional + Cruce Almacén)
// ==========================================

// GET /api/v1/tenant/vales
advancesValesRouter.get('/vales', requireModuleAccess('advances_vales', 'OWN'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const level = (req as any).modulePermissionLevel;
    const where: any = { tenantId };
    if (level === 'OWN') {
      if (!req.user?.employeeId) {
        res.json({ success: true, data: [] });
        return;
      }
      where.employeeId = req.user.employeeId;
    }

    const vales = await prisma.vale.findMany({
      where,
      include: {
        employee: {
          select: {
            id: true,
            fullName: true,
            documentNumber: true,
            position: true,
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    const formatted = vales.map((v: any) => ({
      id: v.id,
      code: v.code,
      type: v.type,
      typeName: v.typeName,
      hasEmployee: v.hasEmployee,
      employeeId: v.employeeId,
      employeeName: v.employee?.fullName || '',
      employeeDocument: v.employee?.documentNumber || '',
      employeePosition: v.employee?.position || '',
      beneficiaryDescription: v.beneficiaryDescription || '',
      isDeductibleFromLiquidation: v.isDeductibleFromLiquidation,
      amount: v.amount,
      date: v.date ? v.date.toISOString().split('T')[0] : '',
      reason: v.reason,
      authorizedBy: v.authorizedBy,
      status: v.status,
      notes: v.notes || '',
      deductedIn: v.deductedInPeriodId || null,
      createdAt: v.createdAt
    }));

    res.json({ success: true, data: formatted });
  } catch (error: any) {
    console.error('Error al obtener vales:', error);
    res.status(500).json({ success: false, message: 'Error al consultar vales.' });
  }
});

// POST /api/v1/tenant/vales (Crear o Actualizar Vale)
advancesValesRouter.post('/vales', requireModuleAccess('advances_vales', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const {
      id, code, type, typeName, hasEmployee, employeeId, beneficiaryDescription,
      isDeductibleFromLiquidation, amount, date, reason, authorizedBy, notes, status,
      warehouseItemId, warehouseQuantity
    } = req.body;

    if (!amount || Number(amount) <= 0) {
      res.status(400).json({ success: false, message: 'El monto del vale debe ser válido.' });
      return;
    }

    if (hasEmployee && employeeId) {
      const emp = await prisma.employee.findFirst({ where: { id: employeeId, tenantId } });
      if (!emp) {
        res.status(404).json({ success: false, message: 'Colaborador no encontrado en esta empresa.' });
        return;
      }
    }

    let valeCode = code ? String(code).trim().toUpperCase() : '';
    if (!valeCode) {
      const existingCodes = await prisma.vale.findMany({
        where: { tenantId, code: { startsWith: 'VAL-' } },
        select: { code: true },
      });
      valeCode = nextSequentialCode(existingCodes, 'VAL-');
    }

    const payload = {
      tenantId,
      code: valeCode,
      type: type || 'CONSUMO_POLLERIA',
      typeName: typeName || 'Consumo Pollería',
      hasEmployee: Boolean(hasEmployee),
      employeeId: hasEmployee && employeeId ? employeeId : null,
      beneficiaryDescription: !hasEmployee ? (beneficiaryDescription || '') : null,
      isDeductibleFromLiquidation: isDeductibleFromLiquidation !== undefined ? Boolean(isDeductibleFromLiquidation) : true,
      amount: Number(amount),
      date: new Date(date || getLimaDateInfo().dateStr),
      reason: reason || 'Consumo autorizado',
      authorizedBy: authorizedBy || req.user?.fullName || 'Administración',
      notes: notes || '',
      status: status || 'PENDING'
    };

    let result;
    if (id) {
      const existing = await prisma.vale.findFirst({ where: { id, tenantId } });
      if (existing) {
        result = await prisma.vale.update({
          where: { id },
          data: payload,
          include: { employee: true }
        });
      } else {
        result = await prisma.vale.create({
          data: payload,
          include: { employee: true }
        });
      }
    } else {
      result = await prisma.$transaction(async (tx) => {
        const createdVale = await tx.vale.create({
          data: payload,
          include: { employee: true },
        });

        // Cruce opcional Vale -> Almacén: si el vale retira mercadería de almacén, registrar salida en Kardex de forma atómica
        if (warehouseItemId && Number(warehouseQuantity) > 0) {
          const wItem = await tx.warehouseItem.findFirst({ where: { id: warehouseItemId, tenantId } });
          if (wItem) {
            const qty = Number(warehouseQuantity);
            const newStock = Math.max(0, wItem.currentStock - qty);
            await tx.warehouseItem.update({
              where: { id: wItem.id },
              data: { currentStock: newStock },
            });
            await tx.warehouseMovement.create({
              data: {
                tenantId,
                itemId: wItem.id,
                movementType: 'SALIDA_CONSUMO',
                quantity: qty,
                unitCost: wItem.costPrice,
                totalCost: Math.round(qty * wItem.costPrice * 100) / 100,
                balanceStock: newStock,
                referenceDoc: valeCode,
                responsible: createdVale.employee?.fullName || beneficiaryDescription || authorizedBy || 'Colaborador',
                notes: `Retiro automático por ${valeCode}: ${payload.reason}`,
              },
            });
          }
        }

        return createdVale;
      });
    }

    res.json({ success: true, data: result });
  } catch (error: any) {
    console.error('Error al guardar vale:', error);
    res.status(500).json({ success: false, message: 'Error al registrar vale.' });
  }
});

// PATCH /api/v1/tenant/vales/:id/status
advancesValesRouter.patch('/vales/:id/status', requireModuleAccess('advances_vales', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const { status } = req.body;
    const existing = await prisma.vale.findFirst({ where: { id, tenantId } });
    if (!existing) {
      res.status(404).json({ success: false, message: 'Vale no encontrado.' });
      return;
    }
    const updated = await prisma.vale.update({
      where: { id },
      data: { status }
    });
    res.json({ success: true, data: updated });
  } catch (error: any) {
    console.error('Error al actualizar estado de vale:', error);
    res.status(500).json({ success: false, message: 'Error al actualizar estado.' });
  }
});

// DELETE /api/v1/tenant/vales/:id
advancesValesRouter.delete('/vales/:id', requireModuleAccess('advances_vales', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const existing = await prisma.vale.findFirst({ where: { id, tenantId } });
    if (!existing) {
      res.status(404).json({ success: false, message: 'Vale no encontrado.' });
      return;
    }
    await prisma.vale.delete({ where: { id } });
    res.json({ success: true, message: 'Vale eliminado correctamente.' });
  } catch (error: any) {
    console.error('Error al eliminar vale:', error);
    res.status(500).json({ success: false, message: 'Error al eliminar vale.' });
  }
});
