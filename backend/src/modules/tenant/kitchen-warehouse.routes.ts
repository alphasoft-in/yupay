import { Router, Response } from 'express';
import { prisma } from '../../lib/prisma.js';
import { AuthRequest } from '../../middleware/auth.js';
import { requireModuleAccess } from '../../lib/system-config.js';
import {
  ensureAndGetWarehouse,
  computeStockStatus,
  getDailyControlWithWarehouse,
  getAllControlRecordsFromDb,
  getLimaDateInfo,
  nextSequentialCode,
} from '../../lib/operations-db.js';
import { getTenantId } from './tenant-context.js';

export const kitchenWarehouseRouter = Router();

// ==================== MÓDULO DE ALMACÉN & KARDEX (PostgreSQL Relacional) ====================

// GET /api/v1/tenant/warehouse
kitchenWarehouseRouter.get('/warehouse', requireModuleAccess('warehouse', 'READ'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const data = await ensureAndGetWarehouse(tenantId);
    res.json({ success: true, data });
  } catch (error: any) {
    console.error('Error al consultar almacén:', error);
    res.status(500).json({ success: false, message: 'Error al consultar inventario de almacén.' });
  }
});

// POST /api/v1/tenant/warehouse/items
kitchenWarehouseRouter.post('/warehouse/items', requireModuleAccess('warehouse', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id, code, name, category = 'carnes', unit = 'Kg', currentStock = 0, minStock = 5, idealStock = 20, unitCost = 0 } = req.body;

    if (!name || !String(name).trim()) {
      res.status(400).json({ success: false, message: 'El nombre del insumo es obligatorio.' });
      return;
    }

    let itemCode = String(code || '').trim().toUpperCase();
    if (!itemCode && !id) {
      const existingCodes = await prisma.warehouseItem.findMany({
        where: { tenantId, code: { startsWith: 'INS-' } },
        select: { code: true },
      });
      itemCode = nextSequentialCode(existingCodes, 'INS-');
    }

    let item;
    if (id) {
      const existing = await prisma.warehouseItem.findFirst({ where: { id: String(id), tenantId } });
      if (!existing) {
        res.status(404).json({ success: false, message: 'Insumo no encontrado en esta empresa.' });
        return;
      }
      item = await prisma.warehouseItem.update({
        where: { id: existing.id },
        data: {
          ...(itemCode ? { code: itemCode } : {}),
          name: String(name).trim(),
          category: String(category),
          unit: String(unit),
          currentStock: Number(currentStock) || 0,
          minimumStock: Number(minStock) || 5,
          costPrice: Number(unitCost) || 0,
          salePrice: Number(idealStock) || 20,
        },
      });
    } else {
      item = await prisma.warehouseItem.upsert({
        where: { tenantId_code: { tenantId, code: itemCode } },
        create: {
          tenantId,
          code: itemCode,
          name: String(name).trim(),
          category: String(category),
          unit: String(unit),
          currentStock: Number(currentStock) || 0,
          minimumStock: Number(minStock) || 5,
          costPrice: Number(unitCost) || 0,
          salePrice: Number(idealStock) || 20,
          isActive: true,
        },
        update: {
          name: String(name).trim(),
          category: String(category),
          unit: String(unit),
          currentStock: Number(currentStock) || 0,
          minimumStock: Number(minStock) || 5,
          costPrice: Number(unitCost) || 0,
          salePrice: Number(idealStock) || 20,
          isActive: true,
        },
      });
    }

    res.json({
      success: true,
      message: 'Insumo guardado en PostgreSQL.',
      data: {
        id: item.id,
        code: item.code,
        name: item.name,
        category: item.category,
        unit: item.unit,
        currentStock: item.currentStock,
        minStock: item.minimumStock,
        idealStock: item.salePrice || Math.max(20, item.minimumStock * 3),
        unitCost: item.costPrice,
        status: computeStockStatus(item.currentStock, item.minimumStock),
        updatedAt: item.updatedAt.toISOString().replace('T', ' ').substring(0, 16),
      },
    });
  } catch (error: any) {
    console.error('Error guardando insumo:', error);
    res.status(500).json({ success: false, message: 'Error al guardar insumo de almacén.' });
  }
});

// DELETE /api/v1/tenant/warehouse/items/:id
kitchenWarehouseRouter.delete('/warehouse/items/:id', requireModuleAccess('warehouse', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const existing = await prisma.warehouseItem.findFirst({ where: { id, tenantId } });
    if (!existing) {
      res.status(404).json({ success: false, message: 'Insumo no encontrado.' });
      return;
    }
    await prisma.warehouseItem.update({ where: { id }, data: { isActive: false } });
    res.json({ success: true, message: 'Insumo eliminado del catálogo.' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: 'Error al eliminar insumo.' });
  }
});

// POST /api/v1/tenant/warehouse/movements (Registrar Movimiento Kardex atómico en PostgreSQL)
kitchenWarehouseRouter.post('/warehouse/movements', requireModuleAccess('warehouse', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    const { itemId, type, date, quantity, unitCost, documentNumber, destinationOrSupplier, responsible, notes } = req.body;

    const item = await prisma.warehouseItem.findFirst({ where: { id: itemId, tenantId } });
    if (!item) {
      res.status(404).json({ success: false, message: 'Insumo no encontrado en almacén.' });
      return;
    }

    const qty = Number(quantity) || 0;
    if (qty <= 0) {
      res.status(400).json({ success: false, message: 'La cantidad debe ser mayor a 0.' });
      return;
    }

    const movType = String(type || 'ENTRADA').toUpperCase();
    if ((movType.startsWith('SALIDA') || movType === 'MERMA') && item.currentStock < qty) {
      res.status(400).json({
        success: false,
        message: `Stock insuficiente. Solo hay ${item.currentStock} ${item.unit} disponibles.`,
      });
      return;
    }

    let newStock = item.currentStock;
    const effectiveUnitCost = Number(unitCost) || item.costPrice;
    if (movType === 'ENTRADA') {
      newStock += qty;
    } else if (movType.startsWith('SALIDA') || movType === 'MERMA') {
      newStock = Math.max(0, newStock - qty);
    } else if (movType === 'AJUSTE') {
      newStock = qty;
    }

    const totalCost = Math.round(qty * effectiveUnitCost * 100) / 100;
    const movDate = date ? new Date(`${String(date).slice(0, 10)}T12:00:00.000Z`) : new Date();

    const [updatedItem, movement] = await prisma.$transaction([
      prisma.warehouseItem.update({
        where: { id: item.id },
        data: {
          currentStock: newStock,
          ...(movType === 'ENTRADA' && effectiveUnitCost > 0 ? { costPrice: effectiveUnitCost } : {}),
        },
      }),
      prisma.warehouseMovement.create({
        data: {
          tenantId,
          itemId: item.id,
          movementType: movType,
          quantity: qty,
          unitCost: effectiveUnitCost,
          totalCost,
          balanceStock: newStock,
          referenceDoc: documentNumber || (movType === 'ENTRADA' ? 'GR-S/N' : 'VALE-INT'),
          responsible: responsible || req.user?.fullName || 'Responsable Almacén',
          notes: `${destinationOrSupplier ? `[${destinationOrSupplier}] ` : ''}${notes || ''}`.trim(),
          date: movDate,
        },
      }),
    ]);

    res.json({
      success: true,
      message: 'Movimiento de Kardex registrado en PostgreSQL.',
      data: {
        item: {
          id: updatedItem.id,
          code: updatedItem.code,
          name: updatedItem.name,
          category: updatedItem.category,
          unit: updatedItem.unit,
          currentStock: updatedItem.currentStock,
          minStock: updatedItem.minimumStock,
          idealStock: updatedItem.salePrice || Math.max(20, updatedItem.minimumStock * 3),
          unitCost: updatedItem.costPrice,
          status: computeStockStatus(updatedItem.currentStock, updatedItem.minimumStock),
          updatedAt: updatedItem.updatedAt.toISOString().replace('T', ' ').substring(0, 16),
        },
        movement: {
          id: movement.id,
          itemId: updatedItem.id,
          itemCode: updatedItem.code,
          itemName: updatedItem.name,
          category: updatedItem.category,
          type: movement.movementType,
          date: movement.date.toISOString().split('T')[0],
          quantity: movement.quantity,
          unit: updatedItem.unit,
          unitCost: movement.unitCost,
          totalCost: movement.totalCost,
          balanceStock: movement.balanceStock,
          documentNumber: movement.referenceDoc || '',
          destinationOrSupplier: destinationOrSupplier || '',
          responsible: movement.responsible || '',
          notes: notes || '',
        },
      },
    });
  } catch (error: any) {
    console.error('Error al registrar movimiento de almacén:', error);
    res.status(500).json({ success: false, message: 'Error al registrar movimiento en Kardex.' });
  }
});

// ==================== MÓDULO DE CONTROL OPERATIVO (PARRILLAS, COCINA, BAR -> PostgreSQL + Cruce Almacén) ====================

// GET /api/v1/tenant/control-records (Listar todos los registros de control operativo reales desde PostgreSQL)
kitchenWarehouseRouter.get('/control-records', requireModuleAccess('closing', 'READ'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const records = await getAllControlRecordsFromDb(tenantId);
    res.json({ success: true, data: records });
  } catch (error: any) {
    console.error('Error al listar registros de control operativo:', error);
    res.status(500).json({ success: false, message: 'Error al consultar registros de control.' });
  }
});

// GET /api/v1/tenant/control/:category (Obtener hoja de control por fecha y categoría + despachos de almacén)
kitchenWarehouseRouter.get('/control/:category', requireModuleAccess('closing', 'READ'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { category } = req.params;
    const date = (req.query.date as string) || getLimaDateInfo().dateStr;

    const result = await getDailyControlWithWarehouse(tenantId, category, date);
    res.json({
      success: true,
      date,
      category,
      data: result.data,
      warehouseDispatches: result.warehouseDispatches,
    });
  } catch (error: any) {
    console.error('Error al obtener control operativo:', error);
    res.status(500).json({ success: false, message: 'Error al consultar hoja de control.' });
  }
});

// POST /api/v1/tenant/control/:category/save (Guardar hoja de control diaria en PostgreSQL)
kitchenWarehouseRouter.post('/control/:category/save', requireModuleAccess('closing', 'TOTAL'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tenantId = getTenantId(req);
    if (!tenantId) {
      res.status(400).json({ success: false, message: 'Se requiere X-Tenant-Id.' });
      return;
    }

    const { category } = req.params;
    const { date = getLimaDateInfo().dateStr, items, notes, supervisor } = req.body;
    const cleanCat = category.toUpperCase();
    const targetDate = new Date(`${String(date).slice(0, 10)}T00:00:00.000Z`);

    const itemsList = Array.isArray(items) ? items : [];
    await prisma.$transaction(
      async (tx) => {
        const controlHeader = await tx.dailyShiftControl.upsert({
          where: {
            tenantId_category_date_shiftType: {
              tenantId,
              category: cleanCat,
              date: targetDate,
              shiftType: 'AMBOS',
            },
          },
          create: {
            tenantId,
            category: cleanCat,
            date: targetDate,
            shiftType: 'AMBOS',
            status: 'CLOSED',
            supervisor: supervisor || req.user?.fullName || '',
            notes: notes || '',
          },
          update: {
            supervisor: supervisor || req.user?.fullName || '',
            notes: notes || '',
            status: 'CLOSED',
          },
        });

        await tx.dailyShiftControlItem.deleteMany({
          where: { controlId: controlHeader.id },
        });

        if (itemsList.length === 0) {
          await tx.dailyShiftControl.delete({
            where: { id: controlHeader.id },
          });
        } else {
          await tx.dailyShiftControlItem.createMany({
            data: itemsList.map((it: any) => ({
              controlId: controlHeader.id,
              productName: String(it.productName || 'PRODUCTO').toUpperCase(),
              shift: it.shift === 'NIGHT' ? 'NIGHT' : 'DAY',
              initialStock: Number(it.initialStock) || 0,
              incomingQty: Number(it.production) || 0,
              totalAvailable: Number(it.totalStock) || 0,
              salesShop: Number(it.salesStore) || 0,
              salesDelivery: Number(it.salesDelivery) || 0,
              salesTotal: Number(it.totalSales) || 0,
              reportedLoss: Number(it.physicalLoss) || 0,
              finalStock: Number(it.finalStock) || 0,
              calculatedStock: Number(it.realConsumption) || 0,
              difference: Number(it.difference) || 0,
              responsible: String(it.supervisor || supervisor || ''),
              notes: JSON.stringify({
                salesAmount: Number(it.salesAmount) || 0,
                textNotes: it.notes || '',
                salesBreakdown: it.salesBreakdown || undefined,
              }),
            })),
          });
        }
      },
      { maxWait: 10000, timeout: 15000 }
    );

    const payload = {
      tenantId,
      category,
      date,
      items: itemsList,
      notes: notes || '',
      supervisor: supervisor || '',
      updatedAt: new Date().toISOString(),
    };

    res.json({ success: true, message: `Hoja de control de ${category} guardada en PostgreSQL para la fecha ${date}.`, data: payload });
  } catch (error: any) {
    console.error('Error al guardar control operativo:', error);
    res.status(500).json({ success: false, message: 'Error al guardar hoja de control.' });
  }
});
