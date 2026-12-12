import nodemailer, { type Transporter } from 'nodemailer';
import { prisma } from '../../lib/prisma.js';

export interface SendPayslipResult {
  detailId: string;
  employeeId: string;
  fullName: string;
  documentNumber: string;
  email: string | null;
  phone: string | null;
  emailStatus: 'SENT' | 'SIMULATED' | 'FAILED' | 'SKIPPED_NO_EMAIL';
  emailError?: string;
  whatsappStatus: 'READY' | 'SKIPPED_NO_PHONE';
  whatsappUrl?: string;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolvePortalBaseUrl(portalUrl?: string, customDomain?: string | null, subdomain?: string | null): string {
  const candidates = [
    portalUrl,
    process.env.APP_URL,
    process.env.FRONTEND_URL,
    customDomain ? (customDomain.startsWith('http') ? customDomain : `https://${customDomain}`) : '',
    subdomain ? `https://${subdomain}.vercel.app` : '',
    process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '',
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '',
  ];
  for (const c of candidates) {
    const clean = String(c || '').trim().replace(/\/+$/, '');
    if (clean && /^https?:\/\//i.test(clean)) {
      return clean;
    }
  }
  return 'http://localhost:4201';
}

export class NotificationService {
  private transporter: Transporter | null = null;
  private isConfigured = false;

  constructor() {
    this.initTransporter();
  }

  private initTransporter() {
    const host = process.env.SMTP_HOST || '';
    const user = process.env.SMTP_USER || '';
    const pass = process.env.SMTP_PASS || '';

    if (host && user && pass) {
      this.transporter = nodemailer.createTransport({
        host,
        port: parseInt(process.env.SMTP_PORT || '587', 10),
        secure: process.env.SMTP_SECURE === 'true',
        auth: { user, pass },
      });
      this.isConfigured = true;
    } else {
      this.isConfigured = false;
    }
  }

  /**
   * Formatea un número telefónico a formato internacional de WhatsApp Perú (51XXXXXXXXX)
   */
  public formatWhatsAppPhone(rawPhone?: string | null): string | null {
    if (!rawPhone) return null;
    const digits = rawPhone.replace(/\D/g, '');
    if (digits.length === 9 && digits.startsWith('9')) {
      return `51${digits}`;
    }
    if (digits.length === 11 && digits.startsWith('519')) {
      return digits;
    }
    return digits.length >= 9 ? digits : null;
  }

  /**
   * Genera el mensaje y link directo de WhatsApp para una boleta
   */
  public generateWhatsAppLink(
    phone: string,
    employeeName: string,
    periodCode: string,
    netSalary: number,
    businessName: string,
    portalUrl?: string
  ): string {
    const fn = (v: number) => (v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const appUrl = resolvePortalBaseUrl(portalUrl);
    const accessLink = `${appUrl}/#boleta?period=${encodeURIComponent(periodCode)}`;

    const text = `*${businessName.toUpperCase()}*\n` +
      `*BOLETA DE PAGO ELECTRÓNICA (D.S. 001-98-TR)*\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `Estimado(a) *${employeeName}*:\n` +
      `Se ha emitido tu Boleta Oficial de Pago correspondiente al periodo: *${periodCode}*.\n\n` +
      `💵 *Importe Neto a Cobrar:* S/ ${fn(netSalary)}\n\n` +
      `Puedes ingresar a revisar tu boleta firmada digitalmente aquí:\n` +
      `👉 ${accessLink}\n\n` +
      `_Documento emitido con plena validez legal conforme al D.S. N° 009-2011-TR y la Ley N° 27269._`;

    return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
  }

  /**
   * Genera plantilla HTML corporativa para el correo de la boleta
   */
  private generateEmailHtml(
    employeeName: string,
    periodCode: string,
    grossSalary: number,
    deductions: number,
    netSalary: number,
    businessName: string,
    ruc: string,
    portalUrl?: string
  ): string {
    const fn = (v: number) => (v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const appUrl = escapeHtml(resolvePortalBaseUrl(portalUrl));
    const safeName = escapeHtml(employeeName);
    const safePeriod = escapeHtml(periodCode);
    const safeBusiness = escapeHtml(businessName);
    const safeRuc = escapeHtml(ruc);

    return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; margin: 0; padding: 24px; color: #1e293b; }
    .card { max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05); }
    .header { background: #0f172a; padding: 24px; color: #ffffff; text-align: center; }
    .badge { display: inline-block; background: rgba(16, 185, 129, 0.2); border: 1px solid #10b981; color: #34d399; font-size: 11px; padding: 4px 10px; rounded: 9999px; border-radius: 20px; font-weight: 500; margin-top: 8px; }
    .content { padding: 24px; }
    .box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 20px 0; }
    .row { display: flex; justify-content: space-between; padding: 6px 0; font-size: 13px; border-bottom: 1px dashed #e2e8f0; }
    .row:last-child { border-bottom: none; }
    .net-row { font-size: 16px; font-weight: 700; color: #047857; margin-top: 8px; padding-top: 8px; border-top: 2px solid #cbd5e1; }
    .btn { display: block; width: 100%; box-sizing: border-box; text-align: center; background: #2563eb; color: #ffffff !important; padding: 12px 20px; border-radius: 10px; font-weight: 600; text-decoration: none; margin-top: 24px; }
    .footer { font-size: 11px; color: #94a3b8; text-align: center; padding: 16px 24px; border-top: 1px solid #f1f5f9; background: #fafafa; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h2 style="margin: 0; font-size: 18px; font-weight: 600; letter-spacing: 0.5px;">${safeBusiness}</h2>
      <p style="margin: 4px 0 0; font-size: 12px; color: #94a3b8;">RUC: ${safeRuc}</p>
      <div class="badge">Boleta de Pago Electrónica Oficial</div>
    </div>
    <div class="content">
      <p style="font-size: 14px; margin-top: 0;">Estimado(a) <strong>${safeName}</strong>:</p>
      <p style="font-size: 13px; color: #475569; line-height: 1.5;">
        Se ha emitido tu Boleta Oficial de Pago correspondiente al periodo <strong>${safePeriod}</strong> conforme a la legislación laboral peruana (D.S. N° 001-98-TR y D.S. N° 009-2011-TR).
      </p>

      <div class="box">
        <div class="row">
          <span style="color: #64748b;">Periodo Liquidado:</span>
          <span style="font-weight: 600;">${safePeriod}</span>
        </div>
        <div class="row">
          <span style="color: #64748b;">Total Ingresos Brutos:</span>
          <span>S/ ${fn(grossSalary)}</span>
        </div>
        <div class="row">
          <span style="color: #64748b;">Total Descuentos / Aportes:</span>
          <span style="color: #e11d48;">- S/ ${fn(deductions)}</span>
        </div>
        <div class="row net-row">
          <span>Neto Líquido a Pagar:</span>
          <span>S/ ${fn(netSalary)}</span>
        </div>
      </div>

      <a href="${appUrl}" target="_blank" class="btn">Ingresar al Portal de Autoservicio</a>
    </div>
    <div class="footer">
      Este es un mensaje automático de nómina emitido por el Sistema Integral de Recursos Humanos de ${safeBusiness}.<br>
      Validez legal amparada por la Ley de Firmas y Certificados Digitales N° 27269.
    </div>
  </div>
</body>
</html>`;
  }

  /**
   * Envía un correo electrónico individual para una boleta
   */
  public async sendSingleEmail(
    toEmail: string,
    employeeName: string,
    periodCode: string,
    grossSalary: number,
    deductions: number,
    netSalary: number,
    businessName: string,
    ruc: string,
    portalUrl?: string
  ): Promise<{ status: 'SENT' | 'SIMULATED' | 'FAILED'; error?: string }> {
    const html = this.generateEmailHtml(employeeName, periodCode, grossSalary, deductions, netSalary, businessName, ruc, portalUrl);
    const subject = `Boleta de Pago Electrónica - ${periodCode} - ${businessName}`;
    const from = process.env.SMTP_FROM || `"${businessName} RRHH" <no-reply@yupaycloud.com>`;

    if (this.isConfigured && this.transporter) {
      try {
        await this.transporter.sendMail({
          from,
          to: toEmail,
          subject,
          html,
        });
        return { status: 'SENT' };
      } catch (err: any) {
        console.error(`Error enviando boleta por correo a ${toEmail}:`, err);
        return { status: 'FAILED', error: err?.message || 'Error en servidor SMTP' };
      }
    } else {
      // Modo simulación cuando SMTP no está provisto en variables de entorno
      console.log(`[SIMULACIÓN DE CORREO] Boleta enviada a: ${toEmail} | Asunto: ${subject}`);
      return { status: 'SIMULATED' };
    }
  }

  /**
   * Notifica a los administradores SaaS cuando una nueva empresa se registra en YupayCloud
   */
  public async sendNewTenantAlertEmail(params: {
    ruc: string;
    businessName: string;
    tradeName?: string | null;
    adminEmail: string;
    contactPhone?: string | null;
    plan: string;
    status: string;
  }): Promise<{ status: 'SENT' | 'SIMULATED' | 'FAILED'; error?: string }> {
    const recipients = (
      process.env.SAAS_ALERT_EMAILS ||
      'rtipiani@gmail.com, hola@alphasoftinnovation.com'
    )
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean);

    if (recipients.length === 0) return { status: 'SIMULATED' };

    const registeredAt = new Date().toLocaleString('es-PE', {
      timeZone: 'America/Lima',
      dateStyle: 'medium',
      timeStyle: 'short',
    });

    const subject = `Nueva empresa registrada en YupayCloud: ${params.businessName} (RUC ${params.ruc})`;
    const from = process.env.SMTP_FROM || `"YupayCloud SaaS" <no-reply@yupaycloud.com>`;
    const html = `
      <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:580px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;background:#ffffff;">
        <div style="background:#0f172a;color:#ffffff;padding:20px 24px;">
          <p style="margin:0;font-size:11px;letter-spacing:1.2px;text-transform:uppercase;color:#94a3b8;">YupayCloud SaaS · Notificación de Registro</p>
          <h2 style="margin:6px 0 0;font-size:18px;font-weight:600;">Nueva Empresa Registrada</h2>
        </div>
        <div style="padding:22px 24px;color:#1e293b;font-size:13.5px;line-height:1.55;">
          <p style="margin:0 0 14px;">Se ha registrado una nueva empresa en la plataforma:</p>
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <tr><td style="padding:7px 0;color:#64748b;width:160px;">Razón Social:</td><td style="padding:7px 0;font-weight:600;">${escapeHtml(params.businessName)}</td></tr>
            <tr><td style="padding:7px 0;color:#64748b;">RUC:</td><td style="padding:7px 0;font-family:monospace;">${escapeHtml(params.ruc)}</td></tr>
            <tr><td style="padding:7px 0;color:#64748b;">Correo Acceso:</td><td style="padding:7px 0;">${escapeHtml(params.adminEmail)}</td></tr>
            ${params.contactPhone ? `<tr><td style="padding:7px 0;color:#64748b;">Teléfono:</td><td style="padding:7px 0;">${escapeHtml(params.contactPhone)}</td></tr>` : ''}
            <tr><td style="padding:7px 0;color:#64748b;">Plan / Estado:</td><td style="padding:7px 0;">${escapeHtml(params.plan)} (${escapeHtml(params.status)})</td></tr>
            <tr><td style="padding:7px 0;color:#64748b;">Fecha (Lima):</td><td style="padding:7px 0;">${escapeHtml(registeredAt)}</td></tr>
          </table>
        </div>
        <div style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:12px 24px;font-size:11.5px;color:#64748b;">
          YupayCloud — Notificación automática de alta SaaS
        </div>
      </div>
    `;

    if (this.isConfigured && this.transporter) {
      try {
        await this.transporter.sendMail({
          from,
          to: recipients.join(', '),
          subject,
          html,
        });
        return { status: 'SENT' };
      } catch (err: any) {
        console.error('[SMTP] Error enviando alerta de nuevo registro SaaS:', err);
        return { status: 'FAILED', error: err?.message || 'Error SMTP' };
      }
    }

    console.log(`[SIMULACIÓN DE CORREO] Alerta nuevo registro -> ${recipients.join(', ')} | ${subject}`);
    return { status: 'SIMULATED' };
  }

  /**
   * Procesa el envío masivo de boletas por Periodo de Planilla
   */
  public async processBulkDispatch(
    tenantId: string,
    payrollPeriodId: string,
    channel: 'EMAIL' | 'WHATSAPP' | 'BOTH',
    employeeIds?: string[],
    portalUrl?: string
  ): Promise<{
    periodCode: string;
    totalEmployees: number;
    sentEmailCount: number;
    failedEmailCount: number;
    readyWhatsAppCount: number;
    results: SendPayslipResult[];
  }> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { businessName: true, ruc: true, subdomain: true, customDomain: true },
    });

    if (!tenant) {
      throw new Error('Empresa no encontrada.');
    }

    const period = await prisma.payrollPeriod.findFirst({
      where: { id: payrollPeriodId, tenantId },
      include: {
        details: {
          include: {
            employee: true,
          },
        },
      },
    });

    if (!period) {
      throw new Error('Periodo de planilla no encontrado.');
    }

    const targetDetails = employeeIds && employeeIds.length > 0
      ? period.details.filter(d => employeeIds.includes(d.employeeId))
      : period.details;

    const effectivePortalUrl = resolvePortalBaseUrl(portalUrl, tenant.customDomain, tenant.subdomain);
    const results: SendPayslipResult[] = [];
    let sentEmailCount = 0;
    let failedEmailCount = 0;
    let readyWhatsAppCount = 0;

    for (const d of targetDetails) {
      const emp = d.employee;
      const email = emp.email?.trim() || null;
      const rawPhone = emp.phone?.trim() || null;
      const formattedPhone = this.formatWhatsAppPhone(rawPhone);

      let emailStatus: SendPayslipResult['emailStatus'] = 'SKIPPED_NO_EMAIL';
      let emailError: string | undefined;
      let whatsappStatus: SendPayslipResult['whatsappStatus'] = 'SKIPPED_NO_PHONE';
      let whatsappUrl: string | undefined;

      // 1. Envío por Correo
      if (channel === 'EMAIL' || channel === 'BOTH') {
        if (email && email.includes('@')) {
          const emailRes = await this.sendSingleEmail(
            email,
            emp.fullName,
            period.periodCode,
            d.grossSalary,
            d.totalDeductions,
            d.netSalary,
            tenant.businessName,
            tenant.ruc,
            effectivePortalUrl
          );
          emailStatus = emailRes.status;
          emailError = emailRes.error;
          if (emailRes.status === 'SENT' || emailRes.status === 'SIMULATED') {
            sentEmailCount++;
          } else {
            failedEmailCount++;
          }
        } else {
          emailStatus = 'SKIPPED_NO_EMAIL';
        }
      }

      // 2. Generación de Enlace WhatsApp
      if (channel === 'WHATSAPP' || channel === 'BOTH') {
        if (formattedPhone) {
          whatsappUrl = this.generateWhatsAppLink(
            formattedPhone,
            emp.fullName,
            period.periodCode,
            d.netSalary,
            tenant.businessName,
            effectivePortalUrl
          );
          whatsappStatus = 'READY';
          readyWhatsAppCount++;
        } else {
          whatsappStatus = 'SKIPPED_NO_PHONE';
        }
      }

      results.push({
        detailId: d.id,
        employeeId: emp.id,
        fullName: emp.fullName,
        documentNumber: emp.documentNumber,
        email,
        phone: rawPhone,
        emailStatus,
        emailError,
        whatsappStatus,
        whatsappUrl,
      });
    }

    return {
      periodCode: period.periodCode,
      totalEmployees: targetDetails.length,
      sentEmailCount,
      failedEmailCount,
      readyWhatsAppCount,
      results,
    };
  }
}

export const notificationService = new NotificationService();
