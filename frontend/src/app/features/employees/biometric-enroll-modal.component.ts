import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-biometric-enroll-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './biometric-enroll-modal.component.html',
})
export class BiometricEnrollModalComponent {
  host = input.required<App>();
}
