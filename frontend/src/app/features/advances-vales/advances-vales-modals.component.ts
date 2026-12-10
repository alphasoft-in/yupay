import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-advances-vales-modals',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './advances-vales-modals.component.html',
})
export class AdvancesValesModalsComponent {
  host = input.required<App>();
}
