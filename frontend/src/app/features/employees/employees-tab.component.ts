import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-employees-tab',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './employees-tab.component.html',
})
export class EmployeesTabComponent {
  host = input.required<App>();
}
