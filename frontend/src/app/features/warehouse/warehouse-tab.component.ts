import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-warehouse-tab',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './warehouse-tab.component.html',
})
export class WarehouseTabComponent {
  host = input.required<App>();
}
