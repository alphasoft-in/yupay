import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-advances-vales-tab',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './advances-vales-tab.component.html',
})
export class AdvancesValesTabComponent {
  host = input.required<App>();
}
