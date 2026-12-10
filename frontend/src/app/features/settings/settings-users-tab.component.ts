import { Component, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { App } from '../../app';

@Component({
  selector: 'app-settings-users-tab',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './settings-users-tab.component.html',
})
export class SettingsUsersTabComponent {
  host = input.required<App>();
}
