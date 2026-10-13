import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import { createRequire } from 'node:module';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { createMockResponse } from '../../tests/__mocks__/undici.mock';
import testData from '../../tests/utils/test-data';
import { assertContains, mockModule, reloadModule } from '../../tests/utils/test-utils';
import { ReqOptions } from '../http-request.utils';
import type OIAnalyticsClientType from './oianalytics-client.service';
import { readErrorBody } from '../http-request.utils';

const nodeRequire = createRequire(import.meta.url);

// Mocked module exports — mutated in-place between tests
let mockHttpRequest: Record<string, ReturnType<typeof mock.fn>>;
let mockUtils: Record<string, ReturnType<typeof mock.fn>>;
let mockUtilsOianalytics: Record<string, ReturnType<typeof mock.fn>>;

// Default mocked HTTP Options
const mockHttpOptions = {
  headers: { 'Existing-Header': 'value' },
  auth: { type: 'bearer', token: 'mock-token' },
  timeout: 10000
};

let OIAnalyticsClient: new () => InstanceType<typeof OIAnalyticsClientType>;

before(() => {
  mockHttpRequest = {
    readErrorBody,
    HTTPRequest: mock.fn(async () => createMockResponse(200))
  };
  mockUtils = {
    generateRandomId: mock.fn(() => '123ABC')
  };
  mockUtilsOianalytics = {
    buildHttpOptions: mock.fn(async (method: string) => ({ ...mockHttpOptions, method })),
    getHeaders: mock.fn(async () => ({})),
    getProxyOptions: mock.fn(() => ({ acceptUnauthorized: false, proxy: undefined })),
    getUrl: mock.fn((endpoint: string, host: string) => new URL(endpoint, host))
  };

  mockModule(nodeRequire, '../http-request.utils', mockHttpRequest);
  mockModule(nodeRequire, '../utils', mockUtils);
  mockModule(nodeRequire, '../utils-oianalytics', mockUtilsOianalytics);

  const mod = reloadModule<{ default: new () => InstanceType<typeof OIAnalyticsClientType> }>(nodeRequire, './oianalytics-client.service');
  OIAnalyticsClient = mod.default;
});

describe('OIAnalytics Client', () => {
  let service: InstanceType<typeof OIAnalyticsClientType>;

  beforeEach(() => {
    // Reset all mock functions in-place so the SUT picks up the fresh fns
    mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(200));
    mockUtils.generateRandomId = mock.fn(() => '123ABC');
    mockUtilsOianalytics.buildHttpOptions = mock.fn(async (method: string) => ({ ...mockHttpOptions, method }));
    mockUtilsOianalytics.getHeaders = mock.fn(async () => ({}));
    mockUtilsOianalytics.getProxyOptions = mock.fn(() => ({ acceptUnauthorized: false, proxy: undefined }));
    mockUtilsOianalytics.getUrl = mock.fn((endpoint: string, host: string) => new URL(endpoint, host));

    service = new OIAnalyticsClient();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  describe('updateCommandStatus', () => {
    it('should call PUT endpoint with correct options', async () => {
      await service.updateCommandStatus(testData.oIAnalytics.registration.completed, 'payload');

      assert.strictEqual(mockUtilsOianalytics.buildHttpOptions.mock.calls.length, 1);
      assert.deepStrictEqual(mockUtilsOianalytics.buildHttpOptions.mock.calls[0].arguments, [
        'PUT',
        true,
        testData.oIAnalytics.registration.completed,
        null,
        30_000,
        null
      ]);

      assert.strictEqual(mockHttpRequest.HTTPRequest.mock.calls.length, 1);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/commands/status'));
      assert.strictEqual(calledOptions.body, 'payload');
      assertContains(calledOptions.headers as Record<string, unknown>, { 'Content-Type': 'application/json', 'Existing-Header': 'value' });
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'Bad Request'));
      await assert.rejects(() => service.updateCommandStatus(testData.oIAnalytics.registration.completed, 'payload'), /400 - Bad Request/);
    });

    it('should keep only the beginning of a long error answer', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'a'.repeat(10_000)));
      await assert.rejects(
        () => service.updateCommandStatus(testData.oIAnalytics.registration.completed, 'payload'),
        new Error(`400 - ${'a'.repeat(4096)}... (truncated)`)
      );
    });
  });

  describe('retrieveCancelledCommands', () => {
    const commands = [testData.oIAnalytics.commands.oIBusList[0]];

    it('should call GET endpoint with query params', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(200, []));

      const result = await service.retrieveCancelledCommands(testData.oIAnalytics.registration.completed, commands);

      assert.deepStrictEqual(result, []);
      assert.strictEqual(mockHttpRequest.HTTPRequest.mock.calls.length, 1);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/commands/list-by-ids'));
      assert.deepStrictEqual(calledOptions.query, { ids: ['commandId1'] });
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'Bad Request'));
      await assert.rejects(
        () => service.retrieveCancelledCommands(testData.oIAnalytics.registration.completed, commands),
        /400 - Bad Request/
      );
    });
  });

  describe('retrievePendingCommands', () => {
    it('should call GET endpoint', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(200, []));

      const result = await service.retrievePendingCommands(testData.oIAnalytics.registration.completed);

      assert.deepStrictEqual(result, []);
      assert.strictEqual(mockHttpRequest.HTTPRequest.mock.calls.length, 1);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/commands/pending'));
      assert.deepStrictEqual(calledOptions, { ...mockHttpOptions, method: 'GET' });
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'Bad Request'));
      await assert.rejects(() => service.retrievePendingCommands(testData.oIAnalytics.registration.completed), /400 - Bad Request/);
    });
  });

  describe('register', () => {
    it('should post payload', async () => {
      const mockResponse = { redirectUrl: 'url', expirationDate: 'date', activationCode: '123ABC' };
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(200, mockResponse));

      const result = await service.register(testData.oIAnalytics.registration.completed, testData.engine.oIBusInfo, 'public key');

      assert.strictEqual(mockHttpRequest.HTTPRequest.mock.calls.length, 1);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/registration'));
      assert.strictEqual(
        calledOptions.body,
        JSON.stringify({
          activationCode: '123ABC',
          oibusId: testData.engine.oIBusInfo.oibusId,
          oibusName: testData.engine.oIBusInfo.oibusName,
          oibusVersion: testData.engine.oIBusInfo.version,
          oibusOs: testData.engine.oIBusInfo.operatingSystem,
          oibusArch: testData.engine.oIBusInfo.architecture,
          publicKey: 'public key'
        })
      );
      assert.deepStrictEqual(result, mockResponse);
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'Bad Request'));
      await assert.rejects(
        () => service.register(testData.oIAnalytics.registration.completed, testData.engine.oIBusInfo, 'public key'),
        /400 - Bad Request/
      );
    });
  });

  describe('checkRegistration', () => {
    it('should call checkUrl', async () => {
      const mockResponse = { status: 'REGISTERED', expired: false, accessToken: 'token' };
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(200, mockResponse));

      const result = await service.checkRegistration(testData.oIAnalytics.registration.completed);

      assert.strictEqual(mockHttpRequest.HTTPRequest.mock.calls.length, 1);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes(testData.oIAnalytics.registration.completed.checkUrl!));
      assert.deepStrictEqual(calledOptions, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        acceptUnauthorized: false,
        proxy: undefined,
        timeout: 30000
      });
      assert.deepStrictEqual(result, mockResponse);
    });

    it('should throw if checkUrl is missing', async () => {
      await assert.rejects(
        () => service.checkRegistration({ ...testData.oIAnalytics.registration.completed, checkUrl: null }),
        /No check url specified/
      );
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'Bad Request'));
      await assert.rejects(() => service.checkRegistration(testData.oIAnalytics.registration.completed), /400 - Bad Request/);
    });
  });

  describe('sendConfiguration', () => {
    it('should call PUT endpoint', async () => {
      await service.sendConfiguration(testData.oIAnalytics.registration.completed, 'config-payload');

      assert.strictEqual(mockHttpRequest.HTTPRequest.mock.calls.length, 1);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/configuration'));
      assert.strictEqual(calledOptions.method, 'PUT');
      assert.strictEqual(calledOptions.body, 'config-payload');
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'Bad Request'));
      await assert.rejects(
        () => service.sendConfiguration(testData.oIAnalytics.registration.completed, 'config-payload'),
        /400 - Bad Request/
      );
    });
  });

  describe('sendHistoryQuery', () => {
    it('should call PUT endpoint', async () => {
      await service.sendHistoryQuery(testData.oIAnalytics.registration.completed, 'history-payload');

      assert.strictEqual(mockHttpRequest.HTTPRequest.mock.calls.length, 1);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/configuration/history-query'));
      assert.strictEqual(calledOptions.method, 'PUT');
      assert.strictEqual(calledOptions.body, 'history-payload');
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'Bad Request'));
      await assert.rejects(
        () => service.sendHistoryQuery(testData.oIAnalytics.registration.completed, 'history-payload'),
        /400 - Bad Request/
      );
    });
  });

  describe('sendConfigurationWorkflowResult', () => {
    it('should call PUT endpoint', async () => {
      await service.sendConfigurationWorkflowResult(testData.oIAnalytics.registration.completed, 'workflow-result-payload');

      assert.strictEqual(mockHttpRequest.HTTPRequest.mock.calls.length, 1);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/configuration/configuration-workflow-result'));
      assert.strictEqual(calledOptions.method, 'PUT');
      assert.strictEqual(calledOptions.body, 'workflow-result-payload');
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'Bad Request'));
      await assert.rejects(
        () => service.sendConfigurationWorkflowResult(testData.oIAnalytics.registration.completed, 'workflow-result-payload'),
        /400 - Bad Request/
      );
    });
  });

  describe('deleteHistoryQuery', () => {
    it('should call DELETE endpoint with query param', async () => {
      await service.deleteHistoryQuery(testData.oIAnalytics.registration.completed, 'hist-1');

      assert.strictEqual(mockUtilsOianalytics.buildHttpOptions.mock.calls.length, 1);
      assert.deepStrictEqual(mockUtilsOianalytics.buildHttpOptions.mock.calls[0].arguments, [
        'DELETE',
        true,
        testData.oIAnalytics.registration.completed,
        null,
        30000,
        null
      ]);

      assert.strictEqual(mockHttpRequest.HTTPRequest.mock.calls.length, 1);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/configuration/history-query'));
      assert.deepStrictEqual(calledOptions.query, { historyId: 'hist-1' });
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'Bad Request'));
      await assert.rejects(() => service.deleteHistoryQuery(testData.oIAnalytics.registration.completed, 'hist-1'), /400 - Bad Request/);
    });
  });

  describe('downloadFile', () => {
    it('should stream the download directly to disk without buffering in memory', async () => {
      const mockBuffer = Buffer.from('file-content');
      // .buffer is the shared pool — slice to an isolated ArrayBuffer so only the
      // actual data is streamed, not the full 64 KB pool.
      const isolatedArrayBuffer = mockBuffer.buffer.slice(
        mockBuffer.byteOffset,
        mockBuffer.byteOffset + mockBuffer.byteLength
      ) as ArrayBuffer;
      const mockResponse = createMockResponse(200, isolatedArrayBuffer);
      mockHttpRequest.HTTPRequest = mock.fn(async () => mockResponse);

      const writtenChunks: Array<Buffer> = [];
      const sink = new PassThrough();
      sink.on('data', (chunk: Buffer) => writtenChunks.push(chunk));
      mock.method(fsSync, 'createWriteStream', () => sink);

      await service.downloadFile(testData.oIAnalytics.registration.completed, 'asset-1', 'target.zip');

      assert.strictEqual(mockUtilsOianalytics.buildHttpOptions.mock.calls.length, 1);
      assert.deepStrictEqual(mockUtilsOianalytics.buildHttpOptions.mock.calls[0].arguments, [
        'GET',
        true,
        testData.oIAnalytics.registration.completed,
        null,
        900_000,
        null
      ]);

      assert.strictEqual(mockHttpRequest.HTTPRequest.mock.calls.length, 1);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/upgrade/asset'));
      assert.deepStrictEqual(calledOptions.query, { assetId: 'asset-1' });

      assert.strictEqual((fsSync.createWriteStream as unknown as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.strictEqual((fsSync.createWriteStream as unknown as ReturnType<typeof mock.fn>).mock.calls[0].arguments[0], 'target.zip');
      assert.deepStrictEqual(Buffer.concat(writtenChunks), mockBuffer);
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(400, 'Bad Request'));
      await assert.rejects(
        () => service.downloadFile(testData.oIAnalytics.registration.completed, 'asset-1', 'target.zip'),
        /400 - Bad Request/
      );
    });
  });

  describe('retrieveConfigurationFile', () => {
    it('should retrieve the content of a configuration file', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(200, '{"oibusVersion":"3.10.0"}'));

      const result = await service.retrieveConfigurationFile(testData.oIAnalytics.registration.completed, 'file-1');

      assert.strictEqual(result, '{"oibusVersion":"3.10.0"}');
      assert.deepStrictEqual(mockUtilsOianalytics.buildHttpOptions.mock.calls[0].arguments, [
        'GET',
        true,
        testData.oIAnalytics.registration.completed,
        null,
        900_000,
        null
      ]);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, Record<string, unknown>];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/commands/configuration-file'));
      assert.deepStrictEqual(calledOptions.query, { fileId: 'file-1' });
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(404, 'Not Found'));
      await assert.rejects(
        () => service.retrieveConfigurationFile(testData.oIAnalytics.registration.completed, 'file-1'),
        /404 - Not Found/
      );
    });
  });

  describe('uploadCommandFile', () => {
    it('should upload the file of a command as multipart', async () => {
      const response = createMockResponse(200, { fileId: 'file-1' });
      mockHttpRequest.HTTPRequest = mock.fn(async () => response);
      mock.method(fsSync, 'createReadStream', () => Readable.from([Buffer.from('zip content')]));

      const fileId = await service.uploadCommandFile(testData.oIAnalytics.registration.completed, 'command 1', 'path/file.zip', 'file.zip');

      assert.strictEqual(fileId, 'file-1');
      assert.deepStrictEqual(mockUtilsOianalytics.buildHttpOptions.mock.calls[0].arguments, [
        'POST',
        true,
        testData.oIAnalytics.registration.completed,
        null,
        900_000,
        null
      ]);
      assert.deepStrictEqual((fsSync.createReadStream as unknown as ReturnType<typeof mock.fn>).mock.calls[0].arguments, ['path/file.zip']);
      const [calledUrl, calledOptions] = mockHttpRequest.HTTPRequest.mock.calls[0].arguments as [URL, ReqOptions];
      assert.ok(calledUrl.href.includes('/api/oianalytics/oibus/commands/command%201/file'));
      const contentType = (calledOptions.headers as Record<string, string>)['content-type'];
      const boundary = contentType.replace('multipart/form-data; boundary=', '');
      const chunks: Array<Buffer> = [];
      for await (const chunk of calledOptions.body as Readable) {
        chunks.push(chunk);
      }
      assert.strictEqual(
        Buffer.concat(chunks).toString(),
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="file.zip"\r\nContent-Type: application/zip\r\n\r\n` +
          `zip content\r\n--${boundary}--\r\n`
      );
    });

    it('should throw on error response', async () => {
      mockHttpRequest.HTTPRequest = mock.fn(async () => createMockResponse(413, 'Payload Too Large'));
      mock.method(fsSync, 'createReadStream', () => Readable.from([]));
      await assert.rejects(
        () => service.uploadCommandFile(testData.oIAnalytics.registration.completed, 'command1', 'path/file.zip', 'file.zip'),
        /413 - Payload Too Large/
      );
    });
  });
});
