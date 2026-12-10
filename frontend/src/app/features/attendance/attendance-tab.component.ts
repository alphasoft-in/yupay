import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-attendance-tab',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './attendance-tab.component.html',
})
export class AttendanceTabComponent {
  host = input.required<App>();

  formatExceptionReason(exc: any): string {
    const raw = String(exc?.notes || '').trim();
    if (!raw) {
      return exc?.absMin >= 480
        ? 'Falta en registro biométrico'
        : (exc?.lateMin > 0 ? 'Tardanza al ingreso' : 'Salida anticipada');
    }
    // Tomar el evento más reciente si hay historial separado por "|"
    const parts = raw.split('|').map((s) => s.trim()).filter(Boolean);
    const latest = parts[parts.length - 1] || raw;
    const motivoMatch = /Motivo:\s*(.+)$/i.exec(latest);
    if (motivoMatch && motivoMatch[1]) {
      const motivo = motivoMatch[1].trim();
      if (/\[CORRECCI[ÓO]N SUNAFIL\]/i.test(latest)) {
        return `Corrección: ${motivo}`;
      }
      if (/\[MANUAL RRHH\]/i.test(latest)) {
        return `Manual: ${motivo}`;
      }
      return motivo;
    }
    return latest
      .replace(/^\[(?:MANUAL RRHH|CORRECCI[ÓO]N SUNAFIL|TRABAJO EN DSO)\]\s*/i, '')
      .trim();
  }
}
