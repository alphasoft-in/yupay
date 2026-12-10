import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-kiosk-provision-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './kiosk-provision-modal.component.html',
})
export class KioskProvisionModalComponent {
  host = input.required<App>();
}
