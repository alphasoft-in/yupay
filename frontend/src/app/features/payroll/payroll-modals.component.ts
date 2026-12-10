import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-payroll-modals',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './payroll-modals.component.html',
})
export class PayrollModalsComponent {
  host = input.required<App>();
}
