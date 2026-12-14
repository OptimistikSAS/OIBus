import { TestBed } from '@angular/core/testing';

import { firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { OIBusInfo } from '@oibus/shared/api/engine.model';

import { createMock, MockObject } from '../../test/vitest-create-mock';
import { EngineService } from '../services/engine.service';
import { VersionCheckService } from './version-check.service';

describe('VersionCheckService', () => {
  let service: VersionCheckService;
  let engineService: MockObject<EngineService>;

  const mockOIBusInfo: OIBusInfo = {
    version: '1.0.0',
    launcherVersion: '1.0.0',
    oibusName: 'Test OIBus',
    oibusId: 'test-id',
    dataDirectory: '/data',
    binaryDirectory: '/bin',
    processId: '12345',
    hostname: 'localhost',
    runningUser: 'oibus',
    operatingSystem: 'linux',
    architecture: 'x64',
    platform: 'ubuntu',
    ignoreIpFilters: false,
    ignoreRemoteUpdate: false
  };

  beforeEach(() => {
    engineService = createMock(EngineService);
    TestBed.configureTestingModule({
      providers: [VersionCheckService, { provide: EngineService, useValue: engineService }]
    });
    service = TestBed.inject(VersionCheckService);
  });

  afterEach(() => {
    service.reset();
    vi.useRealTimers();
  });

  test('should fetch initial version on start monitoring', () => {
    vi.useFakeTimers();
    engineService.getInfo.mockReturnValue(of(mockOIBusInfo));
    service.startMonitoring();
    vi.advanceTimersByTime(0);
    expect(engineService.getInfo).toHaveBeenCalled();
  });

  test('should detect version change', async () => {
    vi.useFakeTimers();
    engineService.getInfo.mockReturnValue(of(mockOIBusInfo));
    const versionChange = firstValueFrom(service.versionChange$);

    service.startMonitoring();
    vi.advanceTimersByTime(0);

    engineService.fetchInfo.mockReturnValue(of({ ...mockOIBusInfo, version: '2.0.0' }));
    vi.advanceTimersByTime(10000);

    await expect(versionChange).resolves.toEqual({ oldVersion: '1.0.0', newVersion: '2.0.0' });
  });

  test('should ignore failed version checks', async () => {
    vi.useFakeTimers();
    engineService.getInfo.mockReturnValue(of(mockOIBusInfo));
    const versionChange = firstValueFrom(service.versionChange$);
    service.startMonitoring();

    engineService.fetchInfo.mockReturnValue(throwError(() => new Error('offline')));
    vi.advanceTimersByTime(10000);
    engineService.fetchInfo.mockReturnValue(of({ ...mockOIBusInfo, version: '2.0.0' }));
    vi.advanceTimersByTime(10000);

    await expect(versionChange).resolves.toEqual({ oldVersion: '1.0.0', newVersion: '2.0.0' });
    expect(engineService.fetchInfo).toHaveBeenCalledTimes(2);
  });

  test('should not emit if version has not changed', () => {
    vi.useFakeTimers();
    engineService.getInfo.mockReturnValue(of(mockOIBusInfo));
    engineService.fetchInfo.mockReturnValue(of(mockOIBusInfo));

    let versionChangeCount = 0;
    service.versionChange$.subscribe(() => versionChangeCount++);

    service.startMonitoring();
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(10000);
    vi.advanceTimersByTime(10000);

    expect(versionChangeCount).toBe(0);
  });

  test('should stop monitoring when stopMonitoring is called', () => {
    vi.useFakeTimers();
    engineService.getInfo.mockReturnValue(of(mockOIBusInfo));
    engineService.fetchInfo.mockReturnValue(of(mockOIBusInfo));
    service.startMonitoring();
    vi.advanceTimersByTime(0);

    const callCountBefore = engineService.fetchInfo.mock.calls.length;
    service.stopMonitoring();
    vi.advanceTimersByTime(10000);
    const callCountAfter = engineService.fetchInfo.mock.calls.length;

    expect(callCountAfter).toBe(callCountBefore);
  });

  test('should stop monitoring after detecting a version change', () => {
    vi.useFakeTimers();
    engineService.getInfo.mockReturnValue(of(mockOIBusInfo));
    service.startMonitoring();
    vi.advanceTimersByTime(0);

    engineService.fetchInfo.mockReturnValue(of({ ...mockOIBusInfo, version: '2.0.0' }));
    vi.advanceTimersByTime(10000);

    const callCountBefore = engineService.fetchInfo.mock.calls.length;
    vi.advanceTimersByTime(10000);
    const callCountAfter = engineService.fetchInfo.mock.calls.length;

    expect(callCountAfter).toBe(callCountBefore);
  });

  test('should not poll while the page is hidden', () => {
    vi.useFakeTimers();
    let visibilityState: DocumentVisibilityState = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibilityState);
    engineService.getInfo.mockReturnValue(of(mockOIBusInfo));
    engineService.fetchInfo.mockReturnValue(of(mockOIBusInfo));
    service.startMonitoring();

    visibilityState = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(60_000);
    expect(engineService.fetchInfo).not.toHaveBeenCalled();

    visibilityState = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(10_000);
    expect(engineService.fetchInfo).toHaveBeenCalledTimes(1);
  });

  test('should not start monitoring twice', () => {
    vi.useFakeTimers();
    engineService.getInfo.mockReturnValue(of(mockOIBusInfo));
    service.startMonitoring();
    vi.advanceTimersByTime(0);
    service.startMonitoring();
    vi.advanceTimersByTime(0);
    expect(engineService.getInfo.mock.calls.length).toBe(1);
  });

  test('should reset state', () => {
    vi.useFakeTimers();
    engineService.getInfo.mockReturnValue(of(mockOIBusInfo));
    service.startMonitoring();
    vi.advanceTimersByTime(0);
    service.reset();
    service.startMonitoring();
    vi.advanceTimersByTime(0);
    expect(engineService.getInfo.mock.calls.length).toBe(2);
  });
});
