import { Router, Response } from 'express';
import { prisma } from '../../lib/prisma.js';
import { AuthRequest, authenticate, requireSuperAdmin } from '../../middleware/auth.js';

const router = Router();

// Consultar parámetros legales (Accesible por autenticados, pero editable solo por SUPER_ADMIN)
router.get('/', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const parameters = await prisma.legalParameter.findMany({
      where: {
        category: {
          notIn: ['SYSTEM_SETTINGS', 'SETTLEMENT_RECORD'],
        },
      },
      orderBy: { parameterKey: 'asc' },
    });

    res.json({
      success: true,
      data: parameters,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al consultar parámetros legales.' });
  }
});

// Registrar o actualizar un parámetro por vigencia temporal (Solo SUPER_ADMIN)
router.post('/', authenticate, requireSuperAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const {
      parameterKey,
      category,
      name,
      numericValue,
      effectiveStartDate,
      effectiveEndDate,
      referenceLaw,
      description,
    } = req.body;

    if (!parameterKey || !name || numericValue === undefined || !effectiveStartDate) {
      res.status(400).json({ success: false, message: 'Faltan campos obligatorios para el parámetro legal.' });
      return;
    }

    const newParam = await prisma.legalParameter.create({
      data: {
        parameterKey,
        category: category || 'GENERAL',
        name,
        numericValue: parseFloat(numericValue),
        effectiveStartDate: new Date(effectiveStartDate),
        effectiveEndDate: effectiveEndDate ? new Date(effectiveEndDate) : null,
        referenceLaw: referenceLaw || null,
        description: description || null,
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: req.user!.id,
        userEmail: req.user!.email,
        userRole: req.user!.role,
        action: 'LEGAL_PARAM_CREATE',
        resource: 'LEGAL_PARAMETERS',
        details: JSON.stringify(newParam),
      },
    });

    res.status(201).json({
      success: true,
      message: 'Parámetro legal registrado con vigencia histórica.',
      data: newParam,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error al registrar parámetro legal.' });
  }
});

export default router;
