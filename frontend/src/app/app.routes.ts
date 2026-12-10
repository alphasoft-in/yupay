import { Component } from '@angular/core';
import { Routes } from '@angular/router';

@Component({ standalone: true, template: '' })
class RouteShellComponent {}

export const routes: Routes = [
  { path: '', component: RouteShellComponent },
  { path: 'kiosko', component: RouteShellComponent },
  { path: '**', component: RouteShellComponent },
];
