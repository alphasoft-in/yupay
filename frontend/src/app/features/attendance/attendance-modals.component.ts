import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-attendance-modals',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './attendance-modals.component.html',
})
export class AttendanceModalsComponent {
  host = input.required<App>();
}
