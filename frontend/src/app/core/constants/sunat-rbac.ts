export interface SalaryAdvance {
  id: string;
  code: string;
  employeeId: string;
  employeeName: string;
  employeeDocument: string;
  employeePosition?: string;
  date: string;
  amount: number;
  reason: string;
  paymentMethod: 'TRANSFERENCIA' | 'EFECTIVO' | 'CHEQUE';
  bankName?: string;
  status: 'PENDING' | 'DEDUCTED' | 'CANCELLED';
  notes?: string;
  createdAt: string;
  deductedAt?: string;
  deductedIn?: 'PLANILLA' | 'LIQUIDACION';
}

export interface Vale {
  id: string;
  code: string;
  type: 'CONSUMO_POLLERIA' | 'MERCADERIA' | 'CAJA_CHICA' | 'REFRIGERIO' | 'OTRO';
  typeName: string;
  date: string;
  amount: number;
  hasEmployee: boolean;
  employeeId?: string;
  employeeName?: string;
  employeeDocument?: string;
  employeePosition?: string;
  beneficiaryDescription?: string;
  isDeductibleFromLiquidation: boolean;
  reason: string;
  authorizedBy: string;
  status: 'PENDING' | 'DEDUCTED' | 'CANCELLED';
  notes?: string;
  createdAt: string;
  deductedAt?: string;
  deductedIn?: 'PLANILLA' | 'LIQUIDACION';
}

export interface SunatConceptDefinition {
  code: string;
  name: string;
  category: 'INGRESO' | 'DESCUENTO' | 'APORTE_TRABAJADOR' | 'APORTE_EMPLEADOR';
  affectsEssalud: boolean;
  affectsPension: boolean;
  affectsRenta5ta: boolean;
  description: string;
}

export interface CustomConceptEntry {
  id: string;
  code: string;
  name: string;
  category: 'INGRESO' | 'DESCUENTO' | 'APORTE_TRABAJADOR' | 'APORTE_EMPLEADOR';
  amount: number;
}

export const SUNAT_TABLA_22: SunatConceptDefinition[] = [
  // INGRESOS
  {
    code: '0105',
    name: 'TRABAJO EN SOBRETIEMPO (HORAS EXTRAS 25%)',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Remuneración por horas laboradas en exceso a la jornada ordinaria legal (primeras 2 horas con sobretasa del 25%).'
  },
  {
    code: '0106',
    name: 'TRABAJO EN SOBRETIEMPO (HORAS EXTRAS 35%)',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Remuneración por horas laboradas en sobretiempo a partir de la tercera hora diaria con sobretasa del 35%.'
  },
  {
    code: '0107',
    name: 'TRABAJO EN FERIADO O DÍA DE DESCANSO',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Remuneración y sobretasa del 100% por labor realizada en día feriado no laborable o descanso semanal obligatorio sin descanso sustitutorio.'
  },
  {
    code: '0114',
    name: 'VACACIONES TRUNCAS',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Compensación vacacional proporcional por cese antes de completar el año de récord de servicios.'
  },
  {
    code: '0115',
    name: 'REMUNERACIÓN VACACIONAL',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Remuneración ordinaria abonada al trabajador durante el descanso físico vacacional anual.'
  },
  {
    code: '0118',
    name: 'REMUNERACIÓN EN ESPECIE',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Bienes o servicios entregados al trabajador con libre disposición valorizados a precio de mercado.'
  },
  {
    code: '0121',
    name: 'REMUNERACIÓN O JORNAL BÁSICO',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Contraprestación principal en dinero que recibe el trabajador por sus servicios prestados.'
  },
  {
    code: '0201',
    name: 'ASIGNACIÓN FAMILIAR',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Beneficio legal equivalente al 10% de la RMV vigente para trabajadores con hijos menores o que cursen estudios superiores (Ley N° 25129).'
  },
  {
    code: '0304',
    name: 'REINTEGRO DE REMUNERACIONES',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Abono de diferencias o importes remunerativos devengados omitidos en periodos anteriores.'
  },
  {
    code: '0308',
    name: 'COMPENSACIÓN POR DÍAS DE DESCANSO Y FERIADOS',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Retribución que corresponde al descanso semanal obligatorio y días feriados de ámbito nacional.'
  },
  {
    code: '0309',
    name: 'BONIFICACIÓN POR TURNO NOCTURNO (20% / 35%)',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Sobretasa legal para trabajadores que prestan servicios entre las 22:00 y las 06:00 horas (D.S. 007-2002-TR).'
  },
  {
    code: '0312',
    name: 'BONIFICACIÓN POR TIEMPO DE SERVICIOS',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Compensación otorgada por permanencia, quinquenios o antigüedad en el centro de trabajo.'
  },
  {
    code: '0313',
    name: 'BONIFICACIONES REGULARES POR PRODUCTIVIDAD',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Bonificaciones de carácter habitual pactadas por cumplimiento de metas y eficiencia operativa.'
  },
  {
    code: '0402',
    name: 'BONIFICACIONES EXTRAORDINARIAS',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: true,
    description: 'Bonificaciones a título de liberalidad otorgadas de manera excepcional y no recurrente.'
  },
  {
    code: '0403',
    name: 'GRATIFICACIONES EXTRAORDINARIAS',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: true,
    description: 'Gratificaciones eventuales otorgadas a discreción del empleador sin carácter vinculante.'
  },
  {
    code: '0406',
    name: 'GRATIFICACIONES FIESTAS PATRIAS Y NAVIDAD',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: true,
    description: 'Gratificación legal obligatoria semestral de julio y diciembre regulada por la Ley N° 27735.'
  },
  {
    code: '0407',
    name: 'BONIFICACIÓN EXTRAORDINARIA TEMPORAL (LEY 29351 / 30334)',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Equivalente al 9% de aporte a EsSalud que se abona directamente al colaborador en las gratificaciones ordinarias.'
  },
  {
    code: '0501',
    name: 'COMISIONES O DESTAJO',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Remuneración variable calculada en función de ventas realizadas o unidades de obra producidas.'
  },
  {
    code: '0502',
    name: 'PRODUCCIÓN O RENDIMIENTO',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Incentivo dinerario mensual por superación de metas de cocina, salón o despacho.'
  },
  {
    code: '0901',
    name: 'COMPENSACIÓN POR TIEMPO DE SERVICIOS (CTS)',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Beneficio social de previsión de contingencias que origina el cese (D. Leg. 650).'
  },
  {
    code: '0902',
    name: 'PARTICIPACIÓN EN LAS UTILIDADES',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: true,
    description: 'Distribución obligatoria de utilidades líquidas a favor de los trabajadores (D. Leg. 892).'
  },
  {
    code: '0903',
    name: 'INDEMNIZACIÓN POR DESPIDO ARBITRARIO',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Reparación económica por terminación unilateral injustificada del vínculo laboral.'
  },
  {
    code: '0904',
    name: 'INDEMNIZACIÓN VACACIONAL',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Indemnización pecuniaria por no haber gozado de descanso vacacional dentro del año legal siguiente.'
  },
  {
    code: '0909',
    name: 'MOVILIDAD SUPEDITADA A ASISTENCIA (CUBRE TRASLADO)',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Concepto no remunerativo para el traslado del trabajador de su domicilio al centro laboral.'
  },
  {
    code: '0910',
    name: 'ALIMENTACIÓN PRINCIPAL EN DINERO',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Alimentación principal suministrada en dinero convenida con el trabajador.'
  },
  {
    code: '0911',
    name: 'ALIMENTACIÓN PRINCIPAL EN ESPECIE',
    category: 'INGRESO',
    affectsEssalud: true,
    affectsPension: true,
    affectsRenta5ta: true,
    description: 'Suministro de desayuno, almuerzo o cena en el propio centro de trabajo.'
  },
  {
    code: '0917',
    name: 'CONDICIONES DE TRABAJO (VIÁTICOS, VESTUARIO, HERRAMIENTAS)',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Bienes o montos indispensables para la prestación del servicio que no constituyen ventaja patrimonial.'
  },
  {
    code: '0918',
    name: 'CANASTA DE NAVIDAD O VALES DE ALIMENTOS',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Vales o víveres otorgados con ocasión de festividades navideñas u ocasiones análogas.'
  },
  {
    code: '0999',
    name: 'OTROS CONCEPTOS NO GRAVADOS / LIBERALIDADES',
    category: 'INGRESO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Cualquier otra prestación que por expresa disposición de ley no tiene naturaleza remunerativa.'
  },

  // DESCUENTOS AL TRABAJADOR
  {
    code: '0701',
    name: 'ADELANTO DE SUELDO O QUINCENA',
    category: 'DESCUENTO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Anticipo concedido a cuenta de las remuneraciones del periodo de pago respectivo.'
  },
  {
    code: '0702',
    name: 'CUOTA SINDICAL',
    category: 'DESCUENTO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Aporte regular retenido por mandato sindical legalmente acreditado.'
  },
  {
    code: '0703',
    name: 'PRÉSTAMOS AL TRABAJADOR',
    category: 'DESCUENTO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Amortización pactada de préstamos económicos concedidos por el empleador.'
  },
  {
    code: '0704',
    name: 'TARDANZAS Y SALIDAS ANTES DE HORA',
    category: 'DESCUENTO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Deducción proporcional al tiempo de jornada no laborado por ingreso impuntual.'
  },
  {
    code: '0705',
    name: 'INASISTENCIAS Y FALTAS INJUSTIFICADAS',
    category: 'DESCUENTO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Descuento por inasistencia al centro de trabajo sin causa justificada y pérdida proporcional de DSO.'
  },
  {
    code: '0706',
    name: 'OTROS DESCUENTOS NO DEDUCIBLES DE BASE IMPONIBLE',
    category: 'DESCUENTO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Vales de consumo, pérdidas, consumos de pollería, penalidades o descuentos varios autorizados.'
  },
  {
    code: '0707',
    name: 'RETENCIÓN JUDICIAL (JUICIO DE ALIMENTOS)',
    category: 'DESCUENTO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Retención judicial obligatoria por orden de juzgado de paz o de familia para pensión de alimentos.'
  },
  {
    code: '0708',
    name: 'FONDO DE CESANTÍA / COOPERATIVAS',
    category: 'DESCUENTO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Aporte a cooperativas de ahorro y crédito o cajas mutuas debidamente convenidas.'
  },
  {
    code: '0709',
    name: 'DESCUENTOS AUTORIZADOS POR EL TRABAJADOR',
    category: 'DESCUENTO',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Cualquier otra deducción debidamente consentida por escrito por el colaborador.'
  },

  // APORTES Y RETENCIONES DEL TRABAJADOR
  {
    code: '0601',
    name: 'AFP - COMISIÓN PORCENTUAL (POR FLUJO O MIXTA)',
    category: 'APORTE_TRABAJADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Comisión de administración cobrada por la AFP sobre la remuneración asegurable.'
  },
  {
    code: '0605',
    name: 'RETENCIÓN RENTA DE QUINTA CATEGORÍA',
    category: 'APORTE_TRABAJADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Retención mensual a cuenta del Impuesto a la Renta del trabajo dependiente proyectado.'
  },
  {
    code: '0606',
    name: 'AFP - PRIMA DE SEGURO (INVALIDEZ Y SOBREVIVENCIA)',
    category: 'APORTE_TRABAJADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Prima de cobertura de seguro SIS administrada por la SBS para afiliados al SPP.'
  },
  {
    code: '0607',
    name: 'SISTEMA NACIONAL DE PENSIONES (ONP D.L. 19990 - 13%)',
    category: 'APORTE_TRABAJADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Aporte obligatorio del 13% sobre la remuneración asegurable al fondo público de pensiones.'
  },
  {
    code: '0608',
    name: 'AFP - APORTE OBLIGATORIO AL FONDO DE PENSIONES (10%)',
    category: 'APORTE_TRABAJADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Aporte del 10% que ingresa a la Cuenta Individual de Capitalización (CIC) del trabajador.'
  },
  {
    code: '0611',
    name: 'RETENCIÓN RENTA DE CUARTA CATEGORÍA (8%)',
    category: 'APORTE_TRABAJADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Retención del 8% sobre recibos por honorarios de locación de servicios que superan el límite legal.'
  },

  // APORTACIONES DEL EMPLEADOR (COSTO PATRONAL)
  {
    code: '0804',
    name: 'ESSALUD REGULAR (9.00%)',
    category: 'APORTE_EMPLEADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Contribución patronal de seguridad social en salud asumida 100% por el empleador (D.L. 26790).'
  },
  {
    code: '0805',
    name: 'ESSALUD + VIDA (SEGURO DE ACCIDENTES)',
    category: 'APORTE_EMPLEADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Póliza de seguro por accidentes de tránsito y personales para trabajadores afiliados a EsSalud.'
  },
  {
    code: '0810',
    name: 'SCTR SALUD (SEGURO COMPLEMENTARIO DE RIESGO)',
    category: 'APORTE_EMPLEADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Cobertura médica y asistencial para actividades económicas comprendidas en alto riesgo laboral.'
  },
  {
    code: '0811',
    name: 'SCTR PENSIÓN (ONP O ASEGURADORA PRIVADA)',
    category: 'APORTE_EMPLEADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Cobertura de pensiones de invalidez y sobrevivencia por accidentes de trabajo o enfermedad profesional.'
  },
  {
    code: '0812',
    name: 'SENATI (CONTRIBUCIÓN INDUSTRIAL 0.75%)',
    category: 'APORTE_EMPLEADOR',
    affectsEssalud: false,
    affectsPension: false,
    affectsRenta5ta: false,
    description: 'Contribución patronal para actividades industriales manufactureras según Ley N° 26272.'
  }
];


export type PermissionLevel = 'TOTAL' | 'READ' | 'OWN' | 'NONE';

export interface ModulePermissionRow {
  id: string;
  moduleName: string;
  description: string;
  permissions: {
    TENANT_ADMIN: PermissionLevel;
    HR_MANAGER: PermissionLevel;
    PAYROLL_ANALYST: PermissionLevel;
    ATTENDANCE_SUPERVISOR: PermissionLevel;
    EMPLOYEE: PermissionLevel;
  };
}

export const DEFAULT_RBAC_MATRIX: ModulePermissionRow[] = [
  {
    id: 'directory',
    moduleName: 'Directorio y Alta T-Registro',
    description: 'Legajos, contratos laborales, altas SUNAT y derechohabientes',
    permissions: {
      TENANT_ADMIN: 'TOTAL',
      HR_MANAGER: 'TOTAL',
      PAYROLL_ANALYST: 'READ',
      ATTENDANCE_SUPERVISOR: 'READ',
      EMPLOYEE: 'NONE'
    }
  },
  {
    id: 'payroll',
    moduleName: 'Procesar Planillas y Liquidaciones',
    description: 'Cálculo de quincenas, sobretiempos, descuentos y aportes de ley',
    permissions: {
      TENANT_ADMIN: 'TOTAL',
      HR_MANAGER: 'READ',
      PAYROLL_ANALYST: 'TOTAL',
      ATTENDANCE_SUPERVISOR: 'NONE',
      EMPLOYEE: 'NONE'
    }
  },
  {
    id: 'plame_afp',
    moduleName: 'Exportación PDT PLAME (.rem, .jor) y AFPnet',
    description: 'Archivos planos normativos validados para SUNAT y portales previsionales',
    permissions: {
      TENANT_ADMIN: 'TOTAL',
      HR_MANAGER: 'READ',
      PAYROLL_ANALYST: 'TOTAL',
      ATTENDANCE_SUPERVISOR: 'NONE',
      EMPLOYEE: 'NONE'
    }
  },
  {
    id: 'payslips',
    moduleName: 'Boletas de Pago Oficiales y Firmas',
    description: 'Emisión masiva, firmas digitales, despacho por email y descarga PDF',
    permissions: {
      TENANT_ADMIN: 'TOTAL',
      HR_MANAGER: 'TOTAL',
      PAYROLL_ANALYST: 'TOTAL',
      ATTENDANCE_SUPERVISOR: 'READ',
      EMPLOYEE: 'OWN'
    }
  },
  {
    id: 'attendance',
    moduleName: 'Asistencia, Tareo y Biometría',
    description: 'Huellero digital, cámara IA, incidencias, tardanzas y sobretiempos',
    permissions: {
      TENANT_ADMIN: 'TOTAL',
      HR_MANAGER: 'TOTAL',
      PAYROLL_ANALYST: 'READ',
      ATTENDANCE_SUPERVISOR: 'TOTAL',
      EMPLOYEE: 'OWN'
    }
  },
  {
    id: 'closing',
    moduleName: 'Cuadre Operativo Diario (Parrilla/Cocina/Bar)',
    description: 'Control de producción en cocina, asignación por área y cierre diario',
    permissions: {
      TENANT_ADMIN: 'TOTAL',
      HR_MANAGER: 'NONE',
      PAYROLL_ANALYST: 'NONE',
      ATTENDANCE_SUPERVISOR: 'TOTAL',
      EMPLOYEE: 'NONE'
    }
  },
  {
    id: 'advances_vales',
    moduleName: 'Adelantos de Sueldo y Vales de Consumo',
    description: 'Emisión de vales de restaurante, anticipos quincenales y deducción en boleta',
    permissions: {
      TENANT_ADMIN: 'TOTAL',
      HR_MANAGER: 'TOTAL',
      PAYROLL_ANALYST: 'TOTAL',
      ATTENDANCE_SUPERVISOR: 'READ',
      EMPLOYEE: 'OWN'
    }
  },
  {
    id: 'warehouse',
    moduleName: 'Almacén e Inventario de Insumos',
    description: 'Kardex, stock mínimo de pollos/insumos, proveedores y mermas',
    permissions: {
      TENANT_ADMIN: 'TOTAL',
      HR_MANAGER: 'NONE',
      PAYROLL_ANALYST: 'NONE',
      ATTENDANCE_SUPERVISOR: 'TOTAL',
      EMPLOYEE: 'NONE'
    }
  },
  {
    id: 'settings',
    moduleName: 'Configuración y Seguridad del Sistema',
    description: 'RUC institucional, parámetros legales SUNAT, cuentas de acceso y copias',
    permissions: {
      TENANT_ADMIN: 'TOTAL',
      HR_MANAGER: 'READ',
      PAYROLL_ANALYST: 'NONE',
      ATTENDANCE_SUPERVISOR: 'NONE',
      EMPLOYEE: 'NONE'
    }
  }
];
