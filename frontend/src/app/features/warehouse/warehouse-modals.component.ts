import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-warehouse-modals',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './warehouse-modals.component.html',
})
export class WarehouseModalsComponent {
  host = input.required<App>();
}
