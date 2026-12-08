import { EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { describe, expect, test, vi } from 'vitest';

import { EmptyRouteComponent } from '../../test/empty-route.component';
import { queryParam, redirectToEditor } from './editor-redirect';

describe('redirectToEditor', () => {
  function setup(canActivate: () => boolean = () => true) {
    const openEditor = vi.fn((_injector: EnvironmentInjector, _queryParams: Record<string, unknown>) => Promise.resolve());
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'south', component: EmptyRouteComponent, canActivate: [canActivate] },
          { path: 'south/create', redirectTo: redirectToEditor('/south', openEditor) }
        ])
      ]
    });
    return { router: TestBed.inject(Router), openEditor };
  }

  test('should display the list and open the editor with the query params of the former page', async () => {
    const { router, openEditor } = setup();

    await router.navigateByUrl('/south/create?duplicate=southId1');

    expect(router.url).toBe('/south');
    expect(openEditor).toHaveBeenCalledWith(TestBed.inject(EnvironmentInjector), { duplicate: 'southId1' });
  });

  test('should not open the editor when the list is not displayed', async () => {
    const { router, openEditor } = setup(() => false);

    await router.navigateByUrl('/south/create?type=modbus');

    expect(openEditor).not.toHaveBeenCalled();
  });
});

describe('queryParam', () => {
  test.each([
    { queryParams: { type: 'modbus' }, expected: 'modbus' },
    { queryParams: { type: '' }, expected: undefined },
    { queryParams: { type: ['modbus', 'opcua'] }, expected: undefined },
    { queryParams: {}, expected: undefined }
  ])('should read $queryParams', ({ queryParams, expected }) => {
    expect(queryParam(queryParams, 'type')).toBe(expected);
  });
});
