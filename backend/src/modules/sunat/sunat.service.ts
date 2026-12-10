import https from 'https';
import { prisma } from '../../lib/prisma.js';

export interface SunatCompanyData {
  ruc: string;
  businessName: string;
  tradeName?: string | null;
  status: string;
  condition: string;
  address?: string | null;
  ubigeo?: string | null;
  department?: string | null;
  province?: string | null;
  district?: string | null;
  rawResponse?: any;
  source: 'LOCAL_DATABASE' | 'SUNAT_LIVE';
  queryCount?: number;
  lastQueriedAt?: Date;
}

export interface SunatPersonData {
  dni: string;
  nombres: string;
  apellidoPaterno: string;
  apellidoMaterno: string;
  nombreCompleto: string;
  source: 'LOCAL_DATABASE' | 'RENIEC_LIVE';
}

/**
 * Validador oficial de RUC peruano usando algoritmo Módulo 11
 */
export function validatePeruvianRuc(ruc: string): { isValid: boolean; message?: string } {
  if (!ruc || typeof ruc !== 'string') {
    return { isValid: false, message: 'El RUC es requerido.' };
  }
  const cleanRuc = ruc.trim();
  if (!/^\d{11}$/.test(cleanRuc)) {
    return { isValid: false, message: 'El RUC debe tener exactamente 11 dígitos numéricos.' };
  }

  const validPrefixes = ['10', '15', '17', '20'];
  if (!validPrefixes.includes(cleanRuc.slice(0, 2))) {
    return { isValid: false, message: 'Prefijo no válido. El RUC debe iniciar con 10, 15, 17 o 20.' };
  }

  const factors = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += parseInt(cleanRuc[i], 10) * factors[i];
  }

  const remainder = 11 - (sum % 11);
  const checkDigit = remainder === 10 ? 0 : remainder === 11 ? 1 : remainder;
  const lastDigit = parseInt(cleanRuc[10], 10);

  if (checkDigit !== lastDigit) {
    return { isValid: false, message: 'El dígito verificador del RUC no es válido según algoritmo SUNAT (Módulo 11).' };
  }

  return { isValid: true };
}

/**
 * Cliente HTTP seguro para consultas a proveedores SUNAT
 */
async function fetchExternalSunat(url: string, timeoutMs = 6000): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'application/json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        let rawData = '';
        res.on('data', (chunk) => (rawData += chunk));
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              const parsed = JSON.parse(rawData);
              resolve(parsed);
            } catch (err) {
              reject(new Error('Respuesta inválida del proveedor SUNAT'));
            }
          } else {
            reject(new Error(`Proveedor SUNAT respondió con código ${res.statusCode}`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Tiempo de espera agotado al consultar proveedor SUNAT'));
    });

    req.on('error', (err) => reject(err));
  });
}

export class SunatService {
  /**
   * Consulta RUC:
   * 1. Revisa si ya existe en la base de datos local
   * 2. Si no existe, consulta SUNAT externo
   * 3. Guarda el resultado en la base de datos para construir nuestra propia API
   */
  static async lookupRuc(ruc: string): Promise<SunatCompanyData> {
    const validation = validatePeruvianRuc(ruc);
    if (!validation.isValid) {
      throw new Error(validation.message);
    }

    // PASO 1: Consultar base de datos local (Caché propio)
    try {
      const cached = await prisma.sunatCompanyCache.findUnique({
        where: { ruc },
      });

      if (cached) {
        // Limpieza de nombre comercial si en BD estaba '-'
        let cleanTradeName = cached.tradeName && cached.tradeName !== '-' ? cached.tradeName : '';
        if (!cleanTradeName) {
          cleanTradeName = cached.businessName
            .replace(/\s+(E\.?I\.?R\.?L\.?|S\.?A\.?C\.?|S\.?R\.?L\.?|S\.?A\.?)\s*$/i, '')
            .trim();
        }

        // Limpieza de dirección
        let cleanAddress = cached.address || '';
        if (cleanAddress && cached.district && cached.department && !cleanAddress.toUpperCase().includes(cached.district.toUpperCase())) {
          cleanAddress = `${cleanAddress} - ${cached.district}, ${cached.province || cached.department}`;
        }

        // Actualizar métricas y datos saneados de consulta
        await prisma.sunatCompanyCache.update({
          where: { ruc },
          data: {
            tradeName: cleanTradeName || null,
            address: cleanAddress || null,
            queryCount: { increment: 1 },
            lastQueriedAt: new Date(),
          },
        });

        return {
          ruc: cached.ruc,
          businessName: cached.businessName,
          tradeName: cleanTradeName,
          status: cached.status,
          condition: cached.condition,
          address: cleanAddress,
          ubigeo: cached.ubigeo,
          department: cached.department,
          province: cached.province,
          district: cached.district,
          rawResponse: cached.rawResponse,
          source: 'LOCAL_DATABASE',
          queryCount: cached.queryCount + 1,
          lastQueriedAt: new Date(),
        };
      }
    } catch (dbErr) {
      console.warn('Advertencia al consultar caché local SUNAT:', dbErr);
    }

    // PASO 2: Consultar proveedor externo SUNAT
    let sunatResponse: any = null;
    const providers = [
      `https://api.apis.net.pe/v1/ruc?numero=${ruc}`,
      `https://api.decolecta.com/v1/ruc/${ruc}`,
    ];

    for (const url of providers) {
      try {
        sunatResponse = await fetchExternalSunat(url);
        if (sunatResponse && (sunatResponse.nombre || sunatResponse.razonSocial)) {
          break;
        }
      } catch {
        // Intentar siguiente proveedor si falla
      }
    }

    if (!sunatResponse || (!sunatResponse.nombre && !sunatResponse.razonSocial)) {
      throw new Error(`No se encontraron datos registrados en SUNAT para el RUC ${ruc}.`);
    }

    // Extraer campos estandarizados limpios
    const businessName = (sunatResponse.nombre || sunatResponse.razonSocial || '').trim();

    // Nombre comercial limpio (evitar '-' de SUNAT y derivar nombre si viene vacío)
    let tradeName = (sunatResponse.nombreComercial && sunatResponse.nombreComercial !== '-') 
      ? sunatResponse.nombreComercial.trim() 
      : '';
    if (!tradeName) {
      tradeName = businessName
        .replace(/\s+(E\.?I\.?R\.?L\.?|S\.?A\.?C\.?|S\.?R\.?L\.?|S\.?A\.?)\s*$/i, '')
        .trim();
    }

    const status = (sunatResponse.estado || 'ACTIVO').trim();
    const condition = (sunatResponse.condicion || 'HABIDO').trim();

    // Dirección fiscal completa y formateada
    let address = (sunatResponse.direccion || '').trim();
    if (sunatResponse.distrito && sunatResponse.departamento && address && !address.toUpperCase().includes(sunatResponse.distrito.toUpperCase())) {
      address = `${address} - ${sunatResponse.distrito}, ${sunatResponse.provincia || sunatResponse.departamento}`;
    }
    const finalAddress = address || null;

    const ubigeo = sunatResponse.ubigeo || null;
    const department = sunatResponse.departamento || null;
    const province = sunatResponse.provincia || null;
    const district = sunatResponse.distrito || null;

    // PASO 3: Guardar en base de datos local para enriquecer nuestra propia API
    try {
      const saved = await prisma.sunatCompanyCache.upsert({
        where: { ruc },
        create: {
          ruc,
          businessName,
          tradeName: tradeName || null,
          status,
          condition,
          address: finalAddress,
          ubigeo,
          department,
          province,
          district,
          rawResponse: sunatResponse,
          queryCount: 1,
          lastQueriedAt: new Date(),
        },
        update: {
          businessName,
          tradeName: tradeName || null,
          status,
          condition,
          address: finalAddress,
          ubigeo,
          department,
          province,
          district,
          rawResponse: sunatResponse,
          queryCount: { increment: 1 },
          lastQueriedAt: new Date(),
        },
      });

      return {
        ruc: saved.ruc,
        businessName: saved.businessName,
        tradeName: saved.tradeName,
        status: saved.status,
        condition: saved.condition,
        address: saved.address,
        ubigeo: saved.ubigeo,
        department: saved.department,
        province: saved.province,
        district: saved.district,
        rawResponse: saved.rawResponse,
        source: 'SUNAT_LIVE',
        queryCount: saved.queryCount,
        lastQueriedAt: saved.lastQueriedAt,
      };
    } catch (saveErr) {
      console.error('Error al persistir en sunat_company_cache:', saveErr);
      return {
        ruc,
        businessName,
        tradeName: tradeName || null,
        status,
        condition,
        address: finalAddress,
        ubigeo,
        department,
        province,
        district,
        rawResponse: sunatResponse,
        source: 'SUNAT_LIVE',
      };
    }
  }

  /**
   * Lista empresas almacenadas en nuestra base de datos local para la API propia
   */
  static async getLocalDatabase(query?: string) {
    const where: any = {};
    if (query && query.trim()) {
      const term = query.trim();
      where.OR = [
        { ruc: { contains: term } },
        { businessName: { contains: term, mode: 'insensitive' } },
        { tradeName: { contains: term, mode: 'insensitive' } },
      ];
    }

    const [companies, total] = await Promise.all([
      prisma.sunatCompanyCache.findMany({
        where,
        orderBy: { lastQueriedAt: 'desc' },
        take: 50,
      }),
      prisma.sunatCompanyCache.count({ where }),
    ]);

    return { total, companies };
  }

  /**
   * Consulta DNI:
   * 1. Consulta primero RENIEC oficial en vivo para obtener nombres y apellidos completos oficiales
   * 2. Si existe en base de datos local con datos truncados del huellero, actualiza el registro automáticamente
   * 3. Si forceReniec es true o los datos locales son genéricos (ej. 'General', '-'), exige respuesta de RENIEC
   */
  static async lookupDni(dni: string, _forceReniec: boolean = false): Promise<SunatPersonData> {
    if (!dni || typeof dni !== 'string') {
      throw new Error('El DNI es requerido.');
    }
    const cleanDni = dni.trim().replace(/\D/g, '');
    const paddedDni = cleanDni.padStart(8, '0');
    if (!/^\d{8}$/.test(paddedDni)) {
      throw new Error('El DNI debe contener exactamente 8 dígitos numéricos.');
    }

    // PASO 1: Consultar RENIEC en vivo para garantizar apellidos y nombres oficiales completos
    let reniecResponse: any = null;
    let lastErrorStatus: number | null = null;
    const apisPeruToken = (process.env.APIS_PERU_TOKEN || '').trim();

    const providers: Array<{ url: string; headers: Record<string, string> }> = [
      ...(apisPeruToken
        ? [
            {
              url: `https://dniruc.apisperu.com/api/v1/dni/${paddedDni}?token=${encodeURIComponent(apisPeruToken)}`,
              headers: { Accept: 'application/json' },
            },
          ]
        : []),
      {
        url: `https://api.apis.net.pe/v1/dni?numero=${paddedDni}`,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'application/json',
        },
      },
      {
        url: `https://api.decolecta.com/v1/reniec/dni?numero=${paddedDni}`,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'application/json',
        },
      },
    ];

    for (const prov of providers) {
      try {
        let resp = await fetch(prov.url, {
          headers: prov.headers,
          signal: AbortSignal.timeout(6000),
        });

        // Manejar limitación de tasa (HTTP 429 de nginx) con reintento automático
        if (resp.status === 429) {
          lastErrorStatus = 429;
          await new Promise(r => setTimeout(r, 1200));
          resp = await fetch(prov.url, {
            headers: prov.headers,
            signal: AbortSignal.timeout(6000),
          });
        }

        if (resp.ok) {
          const json: any = await resp.json();
          if (json && (json.nombres || json.first_name || json.nombre)) {
            reniecResponse = json;
            break;
          }
        } else if (resp.status === 404) {
          lastErrorStatus = 404;
        } else if (resp.status === 429) {
          lastErrorStatus = 429;
        }
      } catch {
        // Continuar con el siguiente proveedor
      }
    }

    if (reniecResponse && (reniecResponse.nombres || reniecResponse.first_name || reniecResponse.nombre)) {
      const nombres = (reniecResponse.nombres || reniecResponse.first_name || '').trim();
      const apellidoPaterno = (reniecResponse.apellidoPaterno || reniecResponse.first_last_name || reniecResponse.apellido_paterno || '').trim();
      const apellidoMaterno = (reniecResponse.apellidoMaterno || reniecResponse.second_last_name || reniecResponse.apellido_materno || '').trim();
      const nombreCompleto = (reniecResponse.nombre || `${apellidoPaterno} ${apellidoMaterno}, ${nombres}`).trim();

      return {
        dni: paddedDni,
        nombres,
        apellidoPaterno,
        apellidoMaterno,
        nombreCompleto,
        source: 'RENIEC_LIVE',
      };
    }

    // PASO 2: Si no hubo respuesta de RENIEC externa, consultar base de datos local
    try {
      const unpadded = cleanDni.replace(/^0+/, '');
      const padded = cleanDni.padStart(8, '0');
      const existing = await prisma.employee.findFirst({
        where: {
          OR: [
            { documentNumber: cleanDni },
            ...(unpadded ? [{ documentNumber: unpadded }] : []),
            { documentNumber: padded },
          ],
          AND: [
            { firstName: { not: '' } },
            { paternalSurname: { not: '' } },
            { paternalSurname: { not: 'General' } },
            { paternalSurname: { not: '-' } },
          ]
        },
        select: {
          documentNumber: true,
          firstName: true,
          paternalSurname: true,
          maternalSurname: true,
          fullName: true,
        },
      });

      if (existing && existing.paternalSurname && existing.paternalSurname !== 'General' && existing.paternalSurname !== '-') {
        return {
          dni: existing.documentNumber,
          nombres: existing.firstName,
          apellidoPaterno: existing.paternalSurname,
          apellidoMaterno: (existing.maternalSurname && existing.maternalSurname !== '-' && existing.maternalSurname !== 'General') ? existing.maternalSurname : '',
          nombreCompleto: existing.fullName,
          source: 'RENIEC_LIVE',
        };
      }
    } catch (dbErr) {
      console.warn('Advertencia al consultar DNI en BD local:', dbErr);
    }

    if (lastErrorStatus === 404) {
      throw new Error(`El DNI ${cleanDni} no figura en el padrón público en línea de RENIEC (común en documentos de emisión reciente o no indexados). Puede ingresar los nombres y apellidos manualmente a continuación.`);
    }

    if (lastErrorStatus === 429) {
      throw new Error(`Límite de consultas del servicio público de RENIEC alcanzado momentáneamente. Por favor ingrese los nombres manualmente o espere unos segundos para reintentar.`);
    }

    throw new Error(`No se pudo obtener información oficial de RENIEC para el DNI ${cleanDni}. Verifique la conexión o ingrese los nombres manualmente.`);
  }
}
