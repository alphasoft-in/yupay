import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-daily-control-tab',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './daily-control-tab.component.html',
})
export class DailyControlTabComponent {
  host = input.required<App>();
}
