import { Injectable, signal, computed, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, tap } from 'rxjs';

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: 'SUPER_ADMIN' | 'TENANT_ADMIN' | 'HR_MANAGER' | 'PAYROLL_ANALYST' | 'ATTENDANCE_SUPERVISOR' | 'EMPLOYEE';
  employeeId?: string | null;
  tenant?: {
    id: string;
    ruc: string;
    businessName: string;
    tradeName?: string | null;
    plan: string;
    status: string;
  } | null;
}

export interface AuthResponse {
  success: boolean;
  message: string;
  data: {
    token: string;
    user: User;
  };
}

export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    const runtimeUrl = String((window as any).__PIORICO_API_URL__ || '').trim().replace(/\/+$/, '');
    if (runtimeUrl) {
      return runtimeUrl.endsWith('/api/v1') ? runtimeUrl : `${runtimeUrl}/api/v1`;
    }
    if (window.location.port === '4201' || window.location.port === '4200') {
      return 'http://localhost:3001/api/v1';
    }
  }
  return '/api/v1';
}

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private http = inject(HttpClient);
  private apiUrl = `${getApiBaseUrl()}/auth`;

  // Control de timers y tracking de inactividad
  private idleCheckInterval: any = null;
  private heartbeatInterval: any = null;
  private lastActivityTime: number = Date.now();
  private lastThrottledRecordTime: number = 0;
  private activityListeners: Array<{ event: string; handler: (e: any) => void }> = [];
  private storageListener: ((e: StorageEvent) => void) | null = null;

  currentUser = signal<User | null>(this.getStoredUser());
  token = signal<string | null>(this.getStoredToken());
  isAuthenticated = computed(() => !!this.token());
  isSuperAdmin = computed(() => this.currentUser()?.role === 'SUPER_ADMIN');
  isTenantSuspended = signal<boolean>(false);
  sessionExpiredReason = signal<string | null>(null);

  constructor() {
    if (this.isAuthenticated() && !this.isKioskModeContext()) {
      // Verificar si ya pasaron más de 30 min sin actividad desde la última vez (solo en Portal Administrativo)
      const storedLast = this.getLastStoredActivity();
      const timeoutMs = this.getSessionTimeoutMinutes() * 60 * 1000;
      if (storedLast && Date.now() - storedLast > timeoutMs) {
        this.logout(`Tu sesión ha expirado por inactividad (${this.getSessionTimeoutMinutes()} min). Por favor, ingresa de nuevo.`);
      } else {
        this.initActivityTracker();
      }
    } else if (this.isAuthenticated()) {
      this.initActivityTracker();
    }
  }

  private isKioskModeContext(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      const search = new URLSearchParams(window.location.search);
      return (
        window.location.pathname.startsWith('/kiosko') ||
        search.has('enroll') ||
        search.has('k') ||
        localStorage.getItem('piorico_kiosk_open_flag') === '1'
      );
    } catch {
      return false;
    }
  }

  getSessionTimeoutMinutes(): number {
    if (typeof localStorage === 'undefined') return 1440;
    const val = Number(localStorage.getItem('sec_session_timeout'));
    return (!isNaN(val) && val > 0) ? val : 1440;
  }

  private getLastStoredActivity(): number {
    if (typeof localStorage === 'undefined') return Date.now();
    const stored = Number(localStorage.getItem('piorico_last_activity'));
    return (!isNaN(stored) && stored > 0) ? stored : Date.now();
  }

  /**
   * Inicializa el rastreador de inactividad del usuario (teclado, mouse, scroll, clics)
   * y sincroniza las pestañas del navegador vía localStorage.
   */
  initActivityTracker(): void {
    this.destroyActivityTracker();
    if (typeof window === 'undefined') return;

    this.lastActivityTime = Date.now();
    try {
      localStorage.setItem('piorico_last_activity', String(this.lastActivityTime));
    } catch (_) {}

    // Manejador unificado de actividad con limitación (throttle) a 4 segundos
    const handleActivity = () => {
      const now = Date.now();
      if (now - this.lastThrottledRecordTime > 4000) {
        this.lastThrottledRecordTime = now;
        this.lastActivityTime = now;
        try {
          localStorage.setItem('piorico_last_activity', String(now));
        } catch (_) {}
      }
    };

    // Eventos DOM para detectar actividad real del usuario
    const userEvents = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click'];
    userEvents.forEach((evt) => {
      const listener = { event: evt, handler: handleActivity };
      this.activityListeners.push(listener);
      window.addEventListener(evt, handleActivity, { passive: true });
    });

    // Sincronización entre múltiples pestañas abiertas
    this.storageListener = (e: StorageEvent) => {
      if (e.key === 'piorico_last_activity' && e.newValue) {
        const remoteTime = Number(e.newValue);
        if (!isNaN(remoteTime)) {
          this.lastActivityTime = Math.max(this.lastActivityTime, remoteTime);
        }
      } else if (e.key === 'payroll_saas_token' && !e.newValue) {
        // Otra pestaña cerró la sesión
        this.logout();
      }
    };
    window.addEventListener('storage', this.storageListener);

    // 1. Verificación periódica de inactividad (cada 10 segundos)
    // Nunca cerrar sesión ni pedir contraseña mientras el equipo esté operando en Modo Kiosko
    this.idleCheckInterval = setInterval(() => {
      if (!this.isAuthenticated() || this.isKioskModeContext()) return;

      const timeoutMinutes = this.getSessionTimeoutMinutes();
      const maxIdleMs = timeoutMinutes * 60 * 1000;
      const storedLast = this.getLastStoredActivity();
      const effectiveLast = Math.max(this.lastActivityTime, storedLast);
      const idleDuration = Date.now() - effectiveLast;

      if (idleDuration >= maxIdleMs) {
        console.warn(`[Seguridad] Sesión cerrada tras ${timeoutMinutes} minutos de inactividad continua.`);
        this.logout(`Tu sesión ha expirado por inactividad (${timeoutMinutes} min). Por favor, ingresa de nuevo.`);
      }
    }, 10000);

    // 2. Heartbeat de sesión activa (cada 8 minutos)
    // Mientras el usuario esté activo o el Kiosko esté operativo, renueva la sesión silenciosamente para que nunca expire
    this.heartbeatInterval = setInterval(() => {
      if (!this.isAuthenticated()) return;

      const timeoutMinutes = this.getSessionTimeoutMinutes();
      const maxIdleMs = timeoutMinutes * 60 * 1000;
      const storedLast = this.getLastStoredActivity();
      const effectiveLast = Math.max(this.lastActivityTime, storedLast);
      const idleDuration = Date.now() - effectiveLast;

      // No refrescar indefinidamente la sesión administrativa cuando el equipo opera en Modo Kiosko
      if (!this.isKioskModeContext() && idleDuration < maxIdleMs) {
        this.refreshToken().subscribe({
          next: () => {
            // Actividad y token extendidos con éxito
          },
          error: (err) => {
            if (err?.status === 401 && !this.isKioskModeContext()) {
              this.logout(`Tu sesión ha expirado por inactividad (${timeoutMinutes} min). Por favor, ingresa de nuevo.`);
            }
          },
        });
      }
    }, 5 * 60 * 1000);
  }

  /**
   * Destruye listeners y temporizadores para liberar recursos
   */
  destroyActivityTracker(): void {
    if (this.idleCheckInterval) {
      clearInterval(this.idleCheckInterval);
      this.idleCheckInterval = null;
    }
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    if (typeof window !== 'undefined') {
      this.activityListeners.forEach(({ event, handler }) => {
        window.removeEventListener(event, handler);
      });
      this.activityListeners = [];
      if (this.storageListener) {
        window.removeEventListener('storage', this.storageListener);
        this.storageListener = null;
      }
    }
  }

  // Compatibilidad con invocaciones existentes
  startTokenRefreshTimer(): void {
    this.initActivityTracker();
  }

  stopTokenRefreshTimer(): void {
    this.destroyActivityTracker();
  }

  login(credentials: { email: string; password: string; recaptchaToken?: string }): Observable<AuthResponse> {
    this.sessionExpiredReason.set(null);
    return this.http.post<AuthResponse>(`${this.apiUrl}/login`, credentials).pipe(
      tap((res) => {
        if (res.success && res.data) {
          this.sessionExpiredReason.set(null);
          this.token.set(res.data.token);
          this.currentUser.set(res.data.user);
          const st = res.data.user?.tenant?.status;
          this.isTenantSuspended.set(res.data.user?.role !== 'SUPER_ADMIN' && (st === 'SUSPENDED' || st === 'CANCELLED'));
          localStorage.setItem('payroll_saas_token', res.data.token);
          localStorage.setItem('payroll_saas_user', JSON.stringify(res.data.user));
          this.initActivityTracker();
        }
      })
    );
  }

  register(payload: {
    ruc: string;
    businessName: string;
    tradeName?: string;
    fullName: string;
    email: string;
    password: string;
    contactPhone?: string;
    subdomain?: string;
    plan?: 'STARTER' | 'PRO' | 'ENTERPRISE';
    recaptchaToken?: string;
  }): Observable<AuthResponse> {
    this.sessionExpiredReason.set(null);
    return this.http.post<AuthResponse>(`${this.apiUrl}/register`, payload).pipe(
      tap((res) => {
        if (res.success && res.data) {
          this.sessionExpiredReason.set(null);
          this.token.set(res.data.token);
          this.currentUser.set(res.data.user);
          const st = res.data.user?.tenant?.status;
          this.isTenantSuspended.set(res.data.user?.role !== 'SUPER_ADMIN' && (st === 'SUSPENDED' || st === 'CANCELLED'));
          localStorage.setItem('payroll_saas_token', res.data.token);
          localStorage.setItem('payroll_saas_user', JSON.stringify(res.data.user));
          this.initActivityTracker();
        }
      })
    );
  }

  /**
   * Elimina de inmediato cualquier sesión administrativa residual cuando el navegador opera
   * como Terminal Kiosko autorizada, impidiendo acceder al panel al deslizar/recargar.
   */
  clearSessionSilentlyForKiosk(): void {
    this.destroyActivityTracker();
    this.token.set(null);
    this.currentUser.set(null);
    this.isTenantSuspended.set(false);
    this.sessionExpiredReason.set(null);
    try {
      localStorage.removeItem('payroll_saas_token');
      localStorage.removeItem('payroll_saas_user');
      localStorage.removeItem('piorico_last_activity');
      localStorage.removeItem('piorico_active_tenant');
      localStorage.removeItem('piorico_active_view_mode');
      localStorage.removeItem('yupaycloud_active_tenant');
      localStorage.removeItem('yupaycloud_active_view_mode');
      localStorage.removeItem('piorico_kiosk_open_flag');
    } catch (_) {}
  }

  logout(reason?: string): void {
    const currentToken = this.token();
    this.destroyActivityTracker();
    this.token.set(null);
    this.currentUser.set(null);
    this.isTenantSuspended.set(false);
    try {
      localStorage.removeItem('payroll_saas_token');
      localStorage.removeItem('payroll_saas_user');
      localStorage.removeItem('piorico_last_activity');
      localStorage.removeItem('piorico_active_tenant');
      localStorage.removeItem('piorico_active_view_mode');
      localStorage.removeItem('yupaycloud_active_tenant');
      localStorage.removeItem('yupaycloud_active_view_mode');
    } catch (_) {}

    if (reason) {
      this.sessionExpiredReason.set(reason);
    }

    // Notificar al backend de manera silenciosa si había sesión
    if (currentToken) {
      try {
        const headers = { Authorization: `Bearer ${currentToken}` };
        this.http.post(`${this.apiUrl}/logout`, {}, { headers }).subscribe({
          error: () => {}
        });
      } catch (_) {}
    }
  }

  /**
   * Actualiza la contraseña del usuario autenticado en PostgreSQL
   */
  changePassword(
    currentPassword: string,
    newPassword: string
  ): Observable<{ success: boolean; message: string; data?: { token?: string } }> {
    const currentToken = this.token();
    const headers: Record<string, string> = currentToken ? { Authorization: `Bearer ${currentToken}` } : {};
    return this.http
      .post<{ success: boolean; message: string; data?: { token?: string } }>(
        `${this.apiUrl}/change-password`,
        { currentPassword, newPassword },
        { headers }
      )
      .pipe(
        tap((res) => {
          const refreshedToken = res?.data?.token;
          if (res?.success && refreshedToken) {
            this.token.set(refreshedToken);
            if (typeof localStorage !== 'undefined') {
              localStorage.setItem('payroll_saas_token', refreshedToken);
            }
          }
        })
      );
  }

  /**
   * Renueva el token actual extendiendo la validez deslizante
   */
  refreshToken(): Observable<AuthResponse> {
    const currentToken = this.token();
    const headers = { Authorization: `Bearer ${currentToken}` };
    return this.http.post<AuthResponse>(`${this.apiUrl}/refresh`, {}, { headers }).pipe(
      tap((res) => {
        if (res.success && res.data) {
          this.token.set(res.data.token);
          this.currentUser.set(res.data.user);
          localStorage.setItem('payroll_saas_token', res.data.token);
          localStorage.setItem('payroll_saas_user', JSON.stringify(res.data.user));
        }
      })
    );
  }

  private getStoredToken(): string | null {
    if (typeof localStorage === 'undefined') return null;
    const token = localStorage.getItem('payroll_saas_token');
    if (!token || token === 'default-token') {
      return null;
    }
    return token;
  }

  private getStoredUser(): User | null {
    if (typeof localStorage === 'undefined') return null;
    const token = this.getStoredToken();
    if (!token) return null;

    const raw = localStorage.getItem('payroll_saas_user');
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
}
