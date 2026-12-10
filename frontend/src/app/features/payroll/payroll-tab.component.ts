import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-payroll-tab',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './payroll-tab.component.html',
})
export class PayrollTabComponent {
  host = input.required<App>();
}
