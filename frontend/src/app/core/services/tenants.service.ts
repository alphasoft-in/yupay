import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable } from 'rxjs';
import { AuthService, getApiBaseUrl } from './auth.service';

export interface Tenant {
  id: string;
  ruc: string;
  businessName: string;
  tradeName?: string;
  plan: string;
  status: string;
  maxEmployees: number;
  usersCount?: number;
  contactEmail?: string;
  contactPhone?: string;
  address?: string;
  ubigeo?: string;
  subdomain?: string;
  customDomain?: string;
  domainStatus?: string;
  createdAt: string;
}

export interface SaaSMetrics {
  totalTenants: number;
  activeTenants: number;
  totalUsers: number;
  plansDistribution: { plan: string; count: number }[];
  systemHealth: string;
  platformVersion: string;
}

export const FALLBACK_TENANTS: Tenant[] = [];

export const FALLBACK_METRICS: SaaSMetrics = {
  totalTenants: 0,
  activeTenants: 0,
  totalUsers: 0,
  plansDistribution: [],
  systemHealth: 'OPERATIONAL',
  platformVersion: '1.0.0-PE',
};

@Injectable({
  providedIn: 'root',
})
export class TenantsService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private apiUrl = `${getApiBaseUrl()}/superadmin`;

  private getHeaders(): HttpHeaders {
    const token = this.auth.token();
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return new HttpHeaders(headers);
  }

  getMetrics(): Observable<{ success: boolean; data: SaaSMetrics }> {
    return this.http.get<{ success: boolean; data: SaaSMetrics }>(`${this.apiUrl}/metrics`, {
      headers: this.getHeaders(),
    });
  }

  getTenants(): Observable<{ success: boolean; data: Tenant[] }> {
    return this.http.get<{ success: boolean; data: Tenant[] }>(`${this.apiUrl}/tenants`, {
      headers: this.getHeaders(),
    });
  }

  createTenant(data: {
    ruc: string;
    businessName: string;
    tradeName?: string;
    plan: string;
    maxEmployees: number;
    contactEmail?: string;
    contactPhone?: string;
    address?: string;
    ubigeo?: string;
    adminEmail?: string;
    adminPassword?: string;
    adminFullName?: string;
  }): Observable<{ success: boolean; message: string; data: Tenant }> {
    return this.http.post<{ success: boolean; message: string; data: Tenant }>(
      `${this.apiUrl}/tenants`,
      data,
      { headers: this.getHeaders() }
    );
  }

  updateTenantStatus(id: string, status: string): Observable<{ success: boolean; data: Tenant }> {
    return this.http.patch<{ success: boolean; data: Tenant }>(
      `${this.apiUrl}/tenants/${id}/status`,
      { status },
      { headers: this.getHeaders() }
    );
  }

  migrateTenantPlan(
    id: string,
    plan: string,
    reason?: string,
    customMaxEmployees?: number
  ): Observable<{ success: boolean; message: string; data: Tenant; warning?: string }> {
    return this.http.patch<{ success: boolean; message: string; data: Tenant; warning?: string }>(
      `${this.apiUrl}/tenants/${id}/plan`,
      { plan, reason, customMaxEmployees },
      { headers: this.getHeaders() }
    );
  }

  updateTenantDomain(
    id: string,
    subdomain: string,
    customDomain?: string | null,
    domainStatus?: string
  ): Observable<{ success: boolean; message: string; data: Tenant }> {
    return this.http.patch<{ success: boolean; message: string; data: Tenant }>(
      `${this.apiUrl}/tenants/${id}/domain`,
      { subdomain, customDomain, domainStatus },
      { headers: this.getHeaders() }
    );
  }

  resolveTenantByDomain(identifier: string): Observable<{ success: boolean; data: any }> {
    return this.http.get<{ success: boolean; data: any }>(
      `${getApiBaseUrl()}/tenant/resolve/${identifier}`
    );
  }

  getAuditLogs(filters?: {
    tenantId?: string;
    resource?: string;
    userEmail?: string;
    from?: string;
    to?: string;
    q?: string;
    limit?: number;
  }): Observable<{ success: boolean; data: { logs: any[]; totalCount: number; distinctUsers: string[]; distinctResources: string[] } }> {
    const params = new URLSearchParams();
    if (filters?.tenantId && filters.tenantId !== 'ALL') params.set('tenantId', filters.tenantId);
    if (filters?.resource && filters.resource !== 'ALL') params.set('resource', filters.resource);
    if (filters?.userEmail && filters.userEmail !== 'ALL') params.set('userEmail', filters.userEmail);
    if (filters?.from) params.set('from', filters.from);
    if (filters?.to) params.set('to', filters.to);
    if (filters?.q) params.set('q', filters.q);
    if (filters?.limit) params.set('limit', String(filters.limit));
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any>(`${this.apiUrl}/audit-logs${qs}`, {
      headers: this.getHeaders(),
    });
  }

  getSaasUsers(): Observable<{ success: boolean; data: any[] }> {
    return this.http.get<{ success: boolean; data: any[] }>(`${this.apiUrl}/users`, { headers: this.getHeaders() });
  }

  createSaasUser(payload: { email: string; fullName: string; password: string; role: string }): Observable<any> {
    return this.http.post(`${this.apiUrl}/users`, payload, { headers: this.getHeaders() });
  }

  toggleSaasUserStatus(id: string): Observable<any> {
    return this.http.patch(`${this.apiUrl}/users/${id}/toggle-status`, {}, { headers: this.getHeaders() });
  }

  deleteSaasUser(id: string): Observable<any> {
    return this.http.delete(`${this.apiUrl}/users/${id}`, { headers: this.getHeaders() });
  }

  getSaasRbac(): Observable<{ success: boolean; data: Record<string, Record<string, string>> }> {
    return this.http.get<{ success: boolean; data: Record<string, Record<string, string>> }>(`${this.apiUrl}/rbac`, {
      headers: this.getHeaders(),
    });
  }

  saveSaasRbac(matrix: Record<string, Record<string, string>>): Observable<any> {
    return this.http.put(`${this.apiUrl}/rbac`, matrix, { headers: this.getHeaders() });
  }

  getSaasPlans(): Observable<{ success: boolean; data: any[] }> {
    return this.http.get<{ success: boolean; data: any[] }>(`${this.apiUrl}/plans`, { headers: this.getHeaders() });
  }

  saveSaasPlan(plan: any): Observable<any> {
    return this.http.post(`${this.apiUrl}/plans`, plan, { headers: this.getHeaders() });
  }

  deleteSaasPlan(code: string): Observable<any> {
    return this.http.delete(`${this.apiUrl}/plans/${code}`, { headers: this.getHeaders() });
  }

  getBillingConfig(): Observable<{ success: boolean; data: any }> {
    return this.http.get<{ success: boolean; data: any }>(`${this.apiUrl}/billing-config`, { headers: this.getHeaders() });
  }

  saveBillingConfig(cfg: any): Observable<any> {
    return this.http.put(`${this.apiUrl}/billing-config`, cfg, { headers: this.getHeaders() });
  }

  getSaasInvoices(): Observable<{ success: boolean; data: any[] }> {
    return this.http.get<{ success: boolean; data: any[] }>(`${this.apiUrl}/invoices`, { headers: this.getHeaders() });
  }

  issueSaasInvoice(payload: { tenantId: string; documentType: 'FACTURA' | 'BOLETA'; amount: number; description: string }): Observable<any> {
    return this.http.post(`${this.apiUrl}/invoices`, payload, { headers: this.getHeaders() });
  }

  uploadBillingCdt(payload: { fileName: string; pfxBase64: string; password: string }): Observable<any> {
    return this.http.post(`${this.apiUrl}/billing-config/cdt`, payload, { headers: this.getHeaders() });
  }

  downloadInvoiceArtifact(id: string, type: 'xml' | 'cdr'): Observable<Blob> {
    return this.http.get(`${this.apiUrl}/invoices/${id}/${type}`, {
      headers: this.getHeaders(),
      responseType: 'blob',
    });
  }

  sendInvoiceByEmail(id: string, email: string): Observable<{ success: boolean; simulated?: boolean; message: string }> {
    return this.http.post<{ success: boolean; simulated?: boolean; message: string }>(
      `${this.apiUrl}/invoices/${id}/send-email`,
      { email },
      { headers: this.getHeaders() }
    );
  }

  getSaasNotifications(): Observable<{ success: boolean; data: any[] }> {
    return this.http.get<{ success: boolean; data: any[] }>(`${this.apiUrl}/notifications`, { headers: this.getHeaders() });
  }

  createSaasNotification(payload: { title: string; message: string; severity: string; targetTenantId: string }): Observable<any> {
    return this.http.post(`${this.apiUrl}/notifications`, payload, { headers: this.getHeaders() });
  }
}
