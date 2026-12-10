import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable, catchError, of } from 'rxjs';
import { AuthService, getApiBaseUrl } from './auth.service';

export interface LegalParameter {
  id: string;
  parameterKey: string;
  category: string;
  name: string;
  numericValue: number;
  effectiveStartDate: string;
  effectiveEndDate?: string | null;
  referenceLaw?: string;
  description?: string;
}

export const FALLBACK_LEGAL_PARAMS: LegalParameter[] = [
  {
    id: '1',
    parameterKey: 'RMV',
    category: 'LABOR_BENEFIT',
    name: 'Remuneración Mínima Vital',
    numericValue: 1230.00,
    referenceLaw: 'D.S. 015-2026-TR',
    effectiveStartDate: '2026-01-01T00:00:00.000Z',
    effectiveEndDate: null,
    description: 'Piso salarial legal para jornada completa de 48 horas y base para Asignación Familiar (10%)',
  },
  {
    id: '2',
    parameterKey: 'UIT',
    category: 'TAX',
    name: 'Unidad Impositiva Tributaria 2026',
    numericValue: 5500.00,
    referenceLaw: 'D.S. MEF 2026',
    effectiveStartDate: '2026-01-01T00:00:00.000Z',
    effectiveEndDate: '2026-12-31T23:59:59.000Z',
    description: 'Base para la deducción de 7 UIT (S/ 38,500) y tramos progresivos de 5ta Categoría',
  },
  {
    id: '3',
    parameterKey: 'ESSALUD_REGULAR',
    category: 'HEALTH',
    name: 'Aporte Empleador EsSalud',
    numericValue: 0.09,
    referenceLaw: 'Ley N° 26790',
    effectiveStartDate: '2020-01-01T00:00:00.000Z',
    effectiveEndDate: null,
    description: '9% sobre la remuneración asegurable del mes',
  },
  {
    id: '4',
    parameterKey: 'ESSALUD_EPS_CREDIT',
    category: 'HEALTH',
    name: 'Aporte Empleador EsSalud con Crédito EPS',
    numericValue: 0.0675,
    referenceLaw: 'Ley N° 26790',
    effectiveStartDate: '2020-01-01T00:00:00.000Z',
    effectiveEndDate: null,
    description: '6.75% a EsSalud cuando la empresa ofrece Entidad Prestadora de Salud (EPS)',
  },
  {
    id: '5',
    parameterKey: 'ONP_PERCENTAGE',
    category: 'PENSION',
    name: 'Aporte Trabajador ONP (D.L. 19990)',
    numericValue: 0.13,
    referenceLaw: 'D.L. 19990',
    effectiveStartDate: '2020-01-01T00:00:00.000Z',
    effectiveEndDate: null,
    description: '13% de retención directa al sueldo asegurable',
  },
  {
    id: '6',
    parameterKey: 'AFP_PRIMA_SEGURO_RATE',
    category: 'PENSION',
    name: 'Tasa Prima de Seguro AFP (SBS)',
    numericValue: 0.0137,
    referenceLaw: 'Circular SBS AFP',
    effectiveStartDate: '2026-10-01T00:00:00.000Z',
    effectiveEndDate: null,
    description: '1.37% sobre remuneración hasta el tope máximo asegurable de la SBS',
  },
  {
    id: '7',
    parameterKey: 'AFP_TOPE_SEGURO',
    category: 'PENSION',
    name: 'Remuneración Máxima Asegurable Prima SBS',
    numericValue: 12732.70,
    referenceLaw: 'Circular SBS AFP Noviembre 2026',
    effectiveStartDate: '2026-10-01T00:00:00.000Z',
    effectiveEndDate: null,
    description: 'Tope trimestral para la aplicación de la tasa de prima de seguro previsional',
  },
  {
    id: '8',
    parameterKey: 'ASIGNACION_FAMILIAR_PCT',
    category: 'LABOR_BENEFIT',
    name: 'Porcentaje Asignación Familiar',
    numericValue: 0.10,
    referenceLaw: 'Ley N° 25129',
    effectiveStartDate: '2020-01-01T00:00:00.000Z',
    effectiveEndDate: null,
    description: '10% de la RMV vigente (S/ 123.00)',
  },
];

@Injectable({
  providedIn: 'root',
})
export class LegalService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private apiUrl = `${getApiBaseUrl()}/legal-parameters`;

  getParameters(): Observable<{ success: boolean; data: LegalParameter[] }> {
    const token = this.auth.token();
    const headers = token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : new HttpHeaders();
    return this.http.get<{ success: boolean; data: LegalParameter[] }>(this.apiUrl, { headers }).pipe(
      catchError(() => of({ success: true, data: FALLBACK_LEGAL_PARAMS }))
    );
  }
}
