import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-daily-control-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './daily-control-modal.component.html',
})
export class DailyControlModalComponent {
  host = input.required<App>();
}
