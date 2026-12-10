import { HttpInterceptorFn, HttpErrorResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { AuthService } from '../services/auth.service';
import { catchError, throwError } from 'rxjs';

/**
 * Interceptor de autenticación para capturar tokens expirados (401)
 * y redirigir al usuario a la pantalla de inicio de sesión cuando sea necesario.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);

  return next(req).pipe(
    catchError((err: HttpErrorResponse) => {
      if (err.status === 403 && err.error?.code === 'TENANT_SUSPENDED') {
        const message =
          err.error?.message ||
          'El acceso de tu empresa ha sido suspendido. Contacta al administrador del SaaS.';
        auth.logout(message);
      }

      // Si la respuesta es 401 Unauthorized y no proviene del intento de login ni logout
      if (err.status === 401 && !req.url.includes('/auth/login') && !req.url.includes('/auth/logout')) {
        const isKioskFlow =
          req.url.includes('/tenant/kiosk/') ||
          (typeof window !== 'undefined' && window.location.pathname.startsWith('/kiosko'));
        if (!isKioskFlow) {
          console.warn('[Seguridad] Sesión expirada o no autorizada (401). Redirigiendo a pantalla de login...');
          const message =
            err.error?.message ||
            'Tu sesión ha expirado por inactividad (30 min). Por favor, ingresa de nuevo.';
          auth.logout(message);
        }
      }
      return throwError(() => err);
    })
  );
};
