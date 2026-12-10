import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-employees-modals',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './employees-modals.component.html',
})
export class EmployeesModalsComponent {
  host = input.required<App>();
}
