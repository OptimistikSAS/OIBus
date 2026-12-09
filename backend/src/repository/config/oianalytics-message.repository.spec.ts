import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { Database } from 'better-sqlite3';

import { createPageFromArray } from '../../../shared/model/common/types';

import { emptyDatabase, initDatabase } from '../../tests/utils/database-utils';
import testData from '../../tests/utils/test-data';
import { createAuditServiceMock, stripAuditFields } from '../../tests/utils/test-utils';
import ConfigurationWorkflowRepository from './configuration-workflow.repository';
import OIAnalyticsMessageRepository from './oianalytics-message.repository';
import WorkflowRunRepository from './workflow-run.repository';

const TEST_DB_PATH = 'src/tests/test-config-message.db';

let database: Database;
describe('OIAnalyticsMessageRepository', () => {
  before(async () => {
    database = await initDatabase('config', true, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('config', TEST_DB_PATH);
  });

  let repository: OIAnalyticsMessageRepository;
  let createdId: string;
  let createdHistoryQueriesId: string;

  beforeEach(() => {
    repository = new OIAnalyticsMessageRepository(database);
  });

  it('should properly find by id', () => {
    assert.deepStrictEqual(
      stripAuditFields(repository.findById(testData.oIAnalytics.messages.oIBusList[0].id)),
      stripAuditFields(testData.oIAnalytics.messages.oIBusList[0])
    );
    assert.strictEqual(repository.findById('badId'), null);
  });

  it('should properly get messages page by search criteria', () => {
    const filteredResult = repository.search(
      {
        types: ['full-config'],
        status: ['PENDING'],
        start: testData.constants.dates.JANUARY_1ST_2020_UTC,
        end: testData.constants.dates.FAKE_NOW_IN_FUTURE
      },
      0
    );
    assert.deepStrictEqual(
      { ...filteredResult, content: filteredResult.content.map(stripAuditFields) },
      createPageFromArray(
        testData.oIAnalytics.messages.oIBusList
          .filter(element => ['full-config'].includes(element.type) && ['PENDING'].includes(element.status))
          .map(stripAuditFields),
        50,
        0
      )
    );

    const allResult = repository.search({ types: [], status: [], start: undefined, end: undefined }, 0);
    assert.deepStrictEqual(
      { ...allResult, content: allResult.content.map(stripAuditFields) },
      createPageFromArray(testData.oIAnalytics.messages.oIBusList.map(stripAuditFields), 50, 0)
    );
  });

  it('should properly get messages list by search criteria', () => {
    assert.deepStrictEqual(
      repository
        .list({
          types: ['full-config'],
          status: ['PENDING'],
          start: testData.constants.dates.JANUARY_1ST_2020_UTC,
          end: testData.constants.dates.FAKE_NOW_IN_FUTURE
        })
        .map(stripAuditFields),
      testData.oIAnalytics.messages.oIBusList
        .filter(element => ['full-config'].includes(element.type) && ['PENDING'].includes(element.status))
        .map(stripAuditFields)
    );
    assert.deepStrictEqual(
      repository.list({ types: [], status: [], start: undefined, end: undefined }).map(stripAuditFields),
      testData.oIAnalytics.messages.oIBusList.map(stripAuditFields)
    );
  });

  it('should create full-config message', () => {
    repository.create({ type: 'full-config' });
    const allMessages = repository.list({ types: ['full-config'], status: ['PENDING'], start: undefined, end: undefined });
    const newMessage = allMessages.find(m => !testData.oIAnalytics.messages.oIBusList.some(existing => existing.id === m.id));
    assert.ok(newMessage);
    createdId = newMessage.id;

    assert.deepStrictEqual(stripAuditFields(repository.findById(createdId)), {
      id: createdId,
      type: 'full-config',
      status: 'PENDING',
      error: null,
      completedDate: null
    });
  });

  it('should create history-queries message', () => {
    repository.create({ type: 'history-queries' });
    const allMessages = repository.list({ types: ['history-queries'], status: ['PENDING'], start: undefined, end: undefined });
    const newMessage = allMessages.find(m => !testData.oIAnalytics.messages.oIBusList.some(existing => existing.id === m.id));
    assert.ok(newMessage);
    createdHistoryQueriesId = newMessage.id;

    assert.deepStrictEqual(stripAuditFields(repository.findById(createdHistoryQueriesId)), {
      id: createdHistoryQueriesId,
      type: 'history-queries',
      status: 'PENDING',
      error: null,
      completedDate: null
    });
  });

  it('should create sync-metadata message with its run and payload', () => {
    const workflowRepository = new ConfigurationWorkflowRepository(database, createAuditServiceMock());
    const workflow = workflowRepository.create(
      {
        name: 'Message repository test workflow',
        description: null,
        southId: testData.south.list[0].id,
        discoveryScope: { query: 'SELECT tag_name FROM metadata_table' },
        identityKeyFields: ['tagName'],
        fieldProcesses: [],
        addedFields: [],
        eligibilityFilter: [],
        itemFieldMapping: null,
        pushToOIAnalytics: true,
        pushedFields: [],
        scanMode: null,
        enabled: true
      },
      'userTest'
    );
    const run = new WorkflowRunRepository(database).start(workflow.id, 'manual', 'userTest');
    const payload = JSON.stringify({ southId: testData.south.list[0].id, workflowId: workflow.id, records: [{ tagName: 'a' }] });

    const created = repository.create({ type: 'sync-metadata', workflowRunId: run.id, payload });

    assert.deepStrictEqual(stripAuditFields(created), {
      id: created.id,
      type: 'sync-metadata',
      status: 'PENDING',
      error: null,
      completedDate: null,
      workflowRunId: run.id,
      payload
    });
    assert.deepStrictEqual(stripAuditFields(repository.findById(created.id)), stripAuditFields(created));

    // Found by the workflow of its run, as long as it is still to send
    assert.deepStrictEqual(repository.findPendingSyncMetadataIds(workflow.id), [created.id]);
    assert.deepStrictEqual(repository.findPendingSyncMetadataIds('another workflow'), []);
    // The messages to send are listed oldest first: this one comes last
    const pending = repository.listPending();
    assert.ok(pending.every(message => message.status === 'PENDING'));
    assert.strictEqual(pending.at(-1)!.id, created.id);
    assert.strictEqual(repository.countPending(), pending.length);

    repository.markAsCompleted(created.id, testData.constants.dates.FAKE_NOW);
    assert.deepStrictEqual(repository.findPendingSyncMetadataIds(workflow.id), []);
    assert.ok(!repository.listPending().some(message => message.id === created.id));
  });

  it('should mark a command as COMPLETED', () => {
    repository.markAsCompleted(testData.oIAnalytics.messages.oIBusList[0].id, testData.constants.dates.FAKE_NOW);

    assert.deepStrictEqual(
      stripAuditFields(repository.findById(testData.oIAnalytics.messages.oIBusList[0].id)),
      stripAuditFields({
        ...JSON.parse(JSON.stringify(testData.oIAnalytics.messages.oIBusList[0])),
        status: 'COMPLETED',
        completedDate: testData.constants.dates.FAKE_NOW
      })
    );
  });

  it('should mark a command as ERRORED', () => {
    repository.markAsErrored(testData.oIAnalytics.messages.oIBusList[0].id, testData.constants.dates.FAKE_NOW, 'not ok');

    assert.deepStrictEqual(
      stripAuditFields(repository.findById(testData.oIAnalytics.messages.oIBusList[0].id)),
      stripAuditFields({
        ...JSON.parse(JSON.stringify(testData.oIAnalytics.messages.oIBusList[0])),
        status: 'ERRORED',
        completedDate: testData.constants.dates.FAKE_NOW,
        error: 'not ok'
      })
    );
  });

  it('should properly delete new message', () => {
    assert.notStrictEqual(repository.findById(createdId), null);
    repository.delete(createdId);
    assert.strictEqual(repository.findById(createdId), null);
  });
});
