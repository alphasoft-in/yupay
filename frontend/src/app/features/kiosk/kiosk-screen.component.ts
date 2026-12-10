import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-kiosk-screen',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './kiosk-screen.component.html',
})
export class KioskScreenComponent {
  host = input.required<App>();
}
