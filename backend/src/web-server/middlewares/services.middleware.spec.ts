import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createMockServices } from '../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../express';
import { createInjectServicesMiddleware } from './services.middleware';

describe('createInjectServicesMiddleware', () => {
  it('should inject all 20 services into req.services and call next()', () => {
    const services = createMockServices();
    type LooseMiddlewareFn = (req: CustomExpressRequest, res: unknown, next: () => void) => void;
    const middleware = createInjectServicesMiddleware(
      services.apiTokenService,
      services.auditService,
      services.certificateService,
      services.configImportService,
      services.configTransferService,
      services.configurationWorkflowRunService,
      services.configurationWorkflowService,
      services.historyQueryService,
      services.logService,
      services.metricsHistoryReadService,
      services.northService,
      services.oIAnalyticsCommandService,
      services.oIAnalyticsRegistrationService,
      services.oIBusService,
      services.scanModeService,
      services.southService,
      services.transformerService,
      services.userService,
      services.userSessionService
    ) as LooseMiddlewareFn;

    const req = {} as CustomExpressRequest;
    let nextCalled = false;
    middleware(req, {}, () => {
      nextCalled = true;
    });

    assert.strictEqual(nextCalled, true);
    assert.strictEqual(req.services.apiTokenService, services.apiTokenService);
    assert.strictEqual(req.services.auditService, services.auditService);
    assert.strictEqual(req.services.certificateService, services.certificateService);
    assert.strictEqual(req.services.configImportService, services.configImportService);
    assert.strictEqual(req.services.configTransferService, services.configTransferService);
    assert.strictEqual(req.services.configurationWorkflowRunService, services.configurationWorkflowRunService);
    assert.strictEqual(req.services.configurationWorkflowService, services.configurationWorkflowService);
    assert.strictEqual(req.services.historyQueryService, services.historyQueryService);
    assert.strictEqual(req.services.logService, services.logService);
    assert.strictEqual(req.services.metricsHistoryReadService, services.metricsHistoryReadService);
    assert.strictEqual(req.services.northService, services.northService);
    assert.strictEqual(req.services.oIAnalyticsCommandService, services.oIAnalyticsCommandService);
    assert.strictEqual(req.services.oIAnalyticsRegistrationService, services.oIAnalyticsRegistrationService);
    assert.strictEqual(req.services.oIBusService, services.oIBusService);
    assert.strictEqual(req.services.scanModeService, services.scanModeService);
    assert.strictEqual(req.services.southService, services.southService);
    assert.strictEqual(req.services.transformerService, services.transformerService);
    assert.strictEqual(req.services.userService, services.userService);
    assert.strictEqual(req.services.userSessionService, services.userSessionService);
  });
});
