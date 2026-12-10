import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { AuthService, getApiBaseUrl } from './auth.service';

export interface SunatCompanyResult {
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
  source: 'LOCAL_DATABASE' | 'SUNAT_LIVE';
  queryCount?: number;
}

export interface SunatCompanyResponse {
  success: boolean;
  message: string;
  data: SunatCompanyResult;
}

export type SunatResponse = SunatCompanyResponse;

export interface SunatPersonResult {
  dni: string;
  nombres: string;
  apellidoPaterno: string;
  apellidoMaterno: string;
  nombreCompleto: string;
  source: 'LOCAL_DATABASE' | 'RENIEC_LIVE';
}

export interface SunatPersonResponse {
  success: boolean;
  message: string;
  data: SunatPersonResult;
}

@Injectable({
  providedIn: 'root',
})
export class SunatService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private apiUrl = `${getApiBaseUrl()}/sunat`;

  private getHeaders(): HttpHeaders {
    const token =
      this.auth.token() ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('piorico_kiosk_device_token') : null);
    return token ? new HttpHeaders({ Authorization: `Bearer ${token}` }) : new HttpHeaders();
  }

  lookupRuc(ruc: string): Observable<SunatCompanyResponse> {
    return this.http.get<SunatCompanyResponse>(`${this.apiUrl}/ruc/${ruc}`, {
      headers: this.getHeaders(),
    });
  }

  lookupDni(dni: string, force: boolean = false): Observable<SunatPersonResponse> {
    const params = force ? '?force=true' : '';
    return this.http.get<SunatPersonResponse>(`${this.apiUrl}/dni/${dni}${params}`, {
      headers: this.getHeaders(),
    });
  }

  getCachedCatalog(query?: string): Observable<{ success: boolean; data: { total: number; companies: SunatCompanyResult[] } }> {
    const params = query ? `?q=${encodeURIComponent(query)}` : '';
    return this.http.get<{ success: boolean; data: { total: number; companies: SunatCompanyResult[] } }>(
      `${this.apiUrl}/cache${params}`,
      { headers: this.getHeaders() }
    );
  }
}
