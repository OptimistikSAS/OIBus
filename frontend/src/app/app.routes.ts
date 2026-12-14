import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';

import { authenticationGuard, passwordChangeGuard } from './auth/authentication.guard';
import { queryParam, redirectToEditor } from './shared/editor-redirect';
import { dismissModalsGuard } from './shared/modal.service';

export const ROUTES: Routes = [
  { path: 'login', loadComponent: () => import('./auth/login/login.component').then(m => m.LoginComponent) },
  {
    path: 'change-password',
    canActivate: [passwordChangeGuard],
    loadComponent: () => import('./auth/change-password/change-password.component').then(m => m.ChangePasswordComponent)
  },
  {
    path: '',
    // leaving a page dismisses its modals first, an editor asking not to lose its unsaved changes
    canActivateChild: [dismissModalsGuard, authenticationGuard],
    children: [
      {
        path: '',
        loadComponent: () => import('./home/home.component').then(m => m.HomeComponent)
      },
      {
        path: 'engine',
        loadComponent: () => import('./engine/engine-detail.component').then(m => m.EngineDetailComponent)
      },
      {
        path: 'engine/oianalytics',
        loadComponent: () => import('./engine/oia-registration/oia-registration.component').then(m => m.OIARegistrationComponent)
      },
      {
        path: 'engine/scan-modes',
        loadComponent: () => import('./engine/scan-mode-list/scan-mode-list.component').then(m => m.ScanModeListComponent)
      },
      {
        path: 'engine/transformers',
        loadComponent: () => import('./engine/transformer-list/transformer-list.component').then(m => m.TransformerListComponent)
      },
      {
        path: 'north',
        loadComponent: () => import('./north/north-list.component').then(m => m.NorthListComponent)
      },
      // the connectors are created and edited in a modal: their former pages open it, or the page of the connector to edit
      {
        path: 'north/create',
        redirectTo: redirectToEditor('/north', (injector, queryParams) =>
          import('./north/north-editor.service').then(m =>
            injector
              .get(m.NorthEditorService)
              .open({ duplicateId: queryParam(queryParams, 'duplicate'), type: queryParam(queryParams, 'type') })
              .subscribe()
          )
        )
      },
      { path: 'north/:northId/edit', redirectTo: 'north/:northId' },
      {
        path: 'north/:northId/cache',
        loadComponent: () => import('./north/explore-north-cache/explore-north-cache.component').then(m => m.ExploreNorthCacheComponent)
      },
      {
        path: 'north/:northId',
        loadComponent: () => import('./north/north-detail/north-detail.component').then(m => m.NorthDetailComponent)
      },
      {
        path: 'south',
        loadComponent: () => import('./south/south-list.component').then(m => m.SouthListComponent)
      },
      // the connectors are created and edited in a modal: their former pages open it, or the page of the connector to edit
      {
        path: 'south/create',
        redirectTo: redirectToEditor('/south', (injector, queryParams) =>
          import('./south/south-editor.service').then(m =>
            injector
              .get(m.SouthEditorService)
              .open({ duplicateId: queryParam(queryParams, 'duplicate'), type: queryParam(queryParams, 'type') })
              .subscribe()
          )
        )
      },
      { path: 'south/:southId/edit', redirectTo: 'south/:southId' },
      {
        path: 'south/:southId/workflows/:workflowId/history',
        loadComponent: () =>
          import('./south/south-workflows/workflow-run-history/workflow-run-history.component').then(m => m.WorkflowRunHistoryComponent)
      },
      {
        path: 'south/:southId',
        loadComponent: () => import('./south/south-detail/south-detail.component').then(m => m.SouthDetailComponent)
      },
      {
        path: 'history-queries',
        loadComponent: () => import('./history-query/history-query-list.component').then(m => m.HistoryQueryListComponent)
      },
      // the history queries are created and edited in a modal: their former pages open it, or the page of the query to edit
      {
        path: 'history-queries/create',
        redirectTo: redirectToEditor('/history-queries', (injector, queryParams) =>
          import('./history-query/history-query-editor.service').then(m =>
            injector
              .get(m.HistoryQueryEditorService)
              .open({
                duplicateId: queryParam(queryParams, 'duplicate'),
                southId: queryParam(queryParams, 'southId'),
                northId: queryParam(queryParams, 'northId'),
                southType: queryParam(queryParams, 'southType'),
                northType: queryParam(queryParams, 'northType')
              })
              .subscribe()
          )
        )
      },
      { path: 'history-queries/:historyQueryId/edit', redirectTo: 'history-queries/:historyQueryId' },
      {
        path: 'history-queries/:historyQueryId/cache',
        loadComponent: () =>
          import('./history-query/explore-history-cache/explore-history-cache.component').then(m => m.ExploreHistoryCacheComponent)
      },
      {
        path: 'history-queries/:historyQueryId',
        loadComponent: () =>
          import('./history-query/history-query-detail/history-query-detail.component').then(m => m.HistoryQueryDetailComponent)
      },
      {
        path: 'certificates',
        loadComponent: () => import('./certificates/certificate-store.component').then(m => m.CertificateStoreComponent)
      },
      {
        path: 'monitoring',
        loadComponent: () => import('./monitoring/monitoring-page/monitoring-page.component').then(m => m.MonitoringPageComponent),
        children: [
          { path: '', pathMatch: 'full', redirectTo: 'metrics' },
          {
            path: 'metrics',
            loadComponent: () => import('./monitoring/monitoring.component').then(m => m.MonitoringComponent)
          },
          {
            path: 'logs',
            loadComponent: () => import('./logs/logs.component').then(m => m.LogsComponent)
          },
          {
            path: 'audit',
            loadComponent: () => import('./audit/audit-list.component').then(m => m.AuditListComponent)
          }
        ]
      },
      // the pages the Monitoring page replaced, their search kept
      { path: 'logs', redirectTo: ({ queryParams }) => inject(Router).createUrlTree(['/monitoring/logs'], { queryParams }) },
      { path: 'audit', redirectTo: ({ queryParams }) => inject(Router).createUrlTree(['/monitoring/audit'], { queryParams }) },
      {
        path: 'about',
        loadComponent: () => import('./about/about.component').then(m => m.AboutComponent)
      },
      {
        path: 'account',
        loadComponent: () => import('./user-settings/account/account.component').then(m => m.AccountComponent)
      },
      // the page of the account replaced the settings of the user
      { path: 'user-settings', redirectTo: 'account' }
    ]
  }
];
