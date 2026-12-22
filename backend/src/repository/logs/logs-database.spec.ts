import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { Database } from 'better-sqlite3';

import { createPageFromArray } from '../../../shared/model/common/types';

import type { PinoLog } from '../../model/logs.model';
import { emptyDatabase, initDatabase } from '../../tests/utils/database-utils';
import testData from '../../tests/utils/test-data';
import LogRepository from './log.repository';

const TEST_DB_PATH = 'src/tests/test-logs-db.db';

let database: Database;
describe('Repository with populated database', () => {
  before(async () => {
    database = await initDatabase('logs', true, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('logs', TEST_DB_PATH);
  });

  describe('Logs', () => {
    let repository: LogRepository;

    beforeEach(() => {
      repository = new LogRepository(database);
    });

    it('should save all logs and search them', () => {
      repository.saveAll(
        testData.logs.list.map(log => {
          let pinoLevel: string;
          switch (log.level) {
            case 'trace':
              pinoLevel = '10';
              break;
            case 'debug':
              pinoLevel = '20';
              break;
            case 'info':
              pinoLevel = '30';
              break;
            case 'warn':
              pinoLevel = '40';
              break;
            case 'error':
              pinoLevel = '50';
              break;
            default:
              pinoLevel = '20';
              break;
          }

          return {
            msg: log.message,
            scopeType: log.scopeType,
            scopeId: log.scopeId,
            scopeName: log.scopeName,
            time: log.timestamp,
            level: pinoLevel
          };
        })
      );
      repository.saveAll([]);

      assert.deepStrictEqual(
        repository.search({
          levels: [testData.logs.list[0].level],
          scopeIds: [testData.logs.list[0].scopeId as string],
          scopeTypes: [testData.logs.list[0].scopeType],
          itemIds: [],
          groupIds: [],
          messageContent: 'message',
          page: 0,
          start: testData.constants.dates.DATE_1,
          end: testData.constants.dates.DATE_2
        }),
        createPageFromArray([testData.logs.list[0]], 50, 0)
      );

      assert.strictEqual(repository.count(), testData.logs.list.length);

      assert.strictEqual(
        repository.search({
          levels: [],
          scopeIds: [],
          scopeTypes: ['internal'],
          itemIds: [],
          groupIds: [],
          messageContent: '',
          page: 0,
          start: testData.constants.dates.DATE_1,
          end: testData.constants.dates.DATE_2
        }).totalElements,
        1
      );

      assert.strictEqual(
        repository.search({
          levels: [],
          scopeIds: [],
          scopeTypes: [],
          itemIds: [],
          groupIds: [],
          messageContent: '',
          page: 0,
          start: testData.constants.dates.DATE_1,
          end: testData.constants.dates.DATE_2
        }).totalElements,
        4
      );
    });

    it('should delete the logs of a scope by chunks', async () => {
      const scopeId = 'chunked-scope';
      database
        .prepare(
          `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 25000)
           INSERT INTO logs (timestamp, level, scope_type, scope_id, message) SELECT '2020-01-01T00:00:00.000Z', 'info', 'north', ?, 'log' FROM n;`
        )
        .run(scopeId);
      const countScope = () =>
        (database.prepare(`SELECT COUNT(*) AS count FROM logs WHERE scope_id = ?;`).get(scopeId) as { count: number }).count;

      const deletion = repository.deleteLogsByScopeId('north', scopeId);
      // The first chunk is deleted at once, the next ones after other work
      assert.strictEqual(countScope(), 15_000);
      await deletion;

      assert.strictEqual(countScope(), 0);
    });

    it('should delete the logs of some levels logged before a date, the oldest first and at most a given number', () => {
      const scopeId = 'expiring-scope';
      const insert = database.prepare(`INSERT INTO logs (timestamp, level, scope_type, scope_id, message) VALUES (?, ?, 'north', ?, ?);`);
      insert.run('2020-01-01T00:00:00.000Z', 'warn', scopeId, 'old warning');
      insert.run('2020-01-02T00:00:00.000Z', 'error', scopeId, 'old error');
      insert.run('2020-01-03T00:00:00.000Z', 'info', scopeId, 'old info');
      insert.run('2020-02-01T00:00:00.000Z', 'error', scopeId, 'recent error');
      const messages = () =>
        (
          database.prepare(`SELECT message FROM logs WHERE scope_id = ? ORDER BY timestamp;`).all(scopeId) as Array<{ message: string }>
        ).map(row => row.message);

      assert.strictEqual(repository.deleteOlderThan(['error', 'warn'], '2020-01-15T00:00:00.000Z', 1), 1);
      assert.deepStrictEqual(messages(), ['old error', 'old info', 'recent error']);
      assert.strictEqual(repository.deleteOlderThan(['error', 'warn'], '2020-01-15T00:00:00.000Z', 10), 1);
      assert.deepStrictEqual(messages(), ['old info', 'recent error']);

      database.prepare(`DELETE FROM logs WHERE scope_id = ?;`).run(scopeId);
    });

    it('should delete logs', async () => {
      const deletedCount = repository.delete(1);
      assert.strictEqual(deletedCount, 1);
      assert.strictEqual(repository.count(), testData.logs.list.length - 1);

      await repository.deleteLogsByScopeId('south', testData.logs.list[0].scopeId as string);
      assert.strictEqual(repository.count(), testData.logs.list.length - 2);

      // No vacuum() / incrementalVacuum() to assert here — the v3.8.0 logs
      // migration sets `auto_vacuum = FULL`, so SQLite reclaims free pages
      // itself as part of the DELETE transaction. The repository no longer
      // exposes any vacuum API.
    });

    it('should search scopes and find by id', () => {
      const result = repository.suggestScopes(testData.logs.list[2].scopeName as string);
      assert.deepStrictEqual(result, [{ scopeId: testData.logs.list[2].scopeId, scopeName: testData.logs.list[2].scopeName }]);

      const scope = repository.getScopeById(testData.logs.list[2].scopeId as string);
      assert.deepStrictEqual(scope, { scopeId: testData.logs.list[2].scopeId, scopeName: testData.logs.list[2].scopeName });

      assert.strictEqual(repository.getScopeById('bad id'), null);
    });

    it('should find internal scopes by scope_id when scope_name is null', () => {
      repository.saveAll([
        {
          msg: 'engine log',
          scopeType: 'internal',
          scopeId: 'engine',
          scopeName: null,
          time: testData.constants.dates.DATE_1,
          level: '30'
        }
      ]);

      const result = repository.suggestScopes('engine');
      assert.ok(
        result.some(s => s.scopeId === 'engine' && s.scopeName === null),
        'expected engine internal scope to be suggested by scope_id'
      );
    });

    it('should search items and find by id', () => {
      repository.saveAll([
        {
          msg: 'item log',
          scopeType: 'south',
          scopeId: 'south-1',
          scopeName: 'South 1',
          itemId: 'item-abc',
          itemName: 'Temperature Sensor',
          time: testData.constants.dates.DATE_1,
          level: '30'
        },
        {
          msg: 'another item log',
          scopeType: 'south',
          scopeId: 'south-1',
          scopeName: 'South 1',
          itemId: 'item-def',
          itemName: 'Pressure Gauge',
          time: testData.constants.dates.DATE_1,
          level: '30'
        }
      ]);

      const suggestions = repository.suggestItems('Sensor');
      assert.deepStrictEqual(suggestions, [
        { itemId: 'item-abc', itemName: 'Temperature Sensor', scopeId: 'south-1', scopeName: 'South 1' }
      ]);

      const allItems = repository.suggestItems('');
      assert.strictEqual(allItems.length, 2);

      const found = repository.getItemById('item-abc');
      assert.deepStrictEqual(found, { itemId: 'item-abc', itemName: 'Temperature Sensor', scopeId: 'south-1', scopeName: 'South 1' });

      assert.strictEqual(repository.getItemById('bad-id'), null);
    });

    it('should restrict item suggestions to the given scope', () => {
      repository.saveAll([
        {
          msg: 'item log on south-1',
          scopeType: 'south',
          scopeId: 'south-1',
          scopeName: 'South 1',
          itemId: 'item-abc',
          itemName: 'Shared Name',
          time: testData.constants.dates.DATE_1,
          level: '30'
        },
        {
          msg: 'item log on south-2',
          scopeType: 'south',
          scopeId: 'south-2',
          scopeName: 'South 2',
          itemId: 'item-def',
          itemName: 'Shared Name',
          time: testData.constants.dates.DATE_1,
          level: '30'
        }
      ]);

      const suggestions = repository.suggestItems('Shared', 'south-1');
      assert.deepStrictEqual(suggestions, [{ itemId: 'item-abc', itemName: 'Shared Name', scopeId: 'south-1', scopeName: 'South 1' }]);

      const unfiltered = repository.suggestItems('Shared');
      assert.strictEqual(unfiltered.length, 2);
    });

    it('should filter search results by itemIds', () => {
      repository.saveAll([
        {
          msg: 'item log',
          scopeType: 'south',
          scopeId: 'south-x',
          scopeName: 'South X',
          itemId: 'item-xyz',
          itemName: 'Flow Meter',
          time: testData.constants.dates.DATE_1,
          level: '30'
        }
      ]);

      const result = repository.search({
        levels: [],
        scopeIds: [],
        scopeTypes: [],
        itemIds: ['item-xyz'],
        groupIds: [],
        messageContent: '',
        page: 0,
        start: testData.constants.dates.DATE_1,
        end: testData.constants.dates.DATE_2
      });

      assert.strictEqual(result.totalElements, 1);
      assert.strictEqual(result.content[0].itemId, 'item-xyz');
      assert.strictEqual(result.content[0].itemName, 'Flow Meter');
    });

    it('should filter search results by itemIds OR groupIds when both are set, since a log row never carries both', () => {
      repository.saveAll([
        {
          msg: 'item only log',
          scopeType: 'south',
          scopeId: 'south-combo',
          scopeName: 'South Combo',
          itemId: 'item-only',
          itemName: 'Item Only',
          time: testData.constants.dates.DATE_1,
          level: '30'
        },
        {
          msg: 'group only log',
          scopeType: 'south',
          scopeId: 'south-combo',
          scopeName: 'South Combo',
          groupId: 'group-only',
          groupName: 'Group Only',
          time: testData.constants.dates.DATE_1,
          level: '30'
        },
        {
          msg: 'unrelated log',
          scopeType: 'south',
          scopeId: 'south-combo',
          scopeName: 'South Combo',
          itemId: 'item-other',
          itemName: 'Item Other',
          time: testData.constants.dates.DATE_1,
          level: '30'
        }
      ]);

      const result = repository.search({
        levels: [],
        scopeIds: [],
        scopeTypes: [],
        itemIds: ['item-only'],
        groupIds: ['group-only'],
        messageContent: '',
        page: 0,
        start: testData.constants.dates.DATE_1,
        end: testData.constants.dates.DATE_2
      });

      assert.strictEqual(result.totalElements, 2);
      assert.deepStrictEqual(result.content.map(log => log.message).sort(), ['group only log', 'item only log']);
    });

    it('should filter search results by groupIds', () => {
      repository.saveAll([
        {
          msg: 'group filter log',
          scopeType: 'south',
          scopeId: 'south-y',
          scopeName: 'South Y',
          groupId: 'group-xyz',
          groupName: 'Flow Group',
          time: testData.constants.dates.DATE_1,
          level: '30'
        }
      ]);

      const result = repository.search({
        levels: [],
        scopeIds: [],
        scopeTypes: [],
        itemIds: [],
        groupIds: ['group-xyz'],
        messageContent: '',
        page: 0,
        start: testData.constants.dates.DATE_1,
        end: testData.constants.dates.DATE_2
      });

      assert.strictEqual(result.totalElements, 1);
      assert.strictEqual(result.content[0].groupId, 'group-xyz');
      assert.strictEqual(result.content[0].groupName, 'Flow Group');
    });

    it('should search groups and find by id', () => {
      repository.saveAll([
        {
          msg: 'group log',
          scopeType: 'south',
          scopeId: 'south-g',
          scopeName: 'South G',
          groupId: 'group-abc',
          groupName: 'Sensors Group',
          time: testData.constants.dates.DATE_1,
          level: '30'
        },
        {
          msg: 'another group log',
          scopeType: 'south',
          scopeId: 'south-g',
          scopeName: 'South G',
          groupId: 'group-def',
          groupName: 'Other Group',
          time: testData.constants.dates.DATE_1,
          level: '30'
        }
      ]);

      const suggestions = repository.suggestGroups('Sensors');
      assert.deepStrictEqual(suggestions, [{ groupId: 'group-abc', groupName: 'Sensors Group', scopeId: 'south-g', scopeName: 'South G' }]);

      const found = repository.getGroupById('group-abc');
      assert.deepStrictEqual(found, { groupId: 'group-abc', groupName: 'Sensors Group', scopeId: 'south-g', scopeName: 'South G' });

      assert.strictEqual(repository.getGroupById('bad-id'), null);
    });

    it('should restrict group suggestions to the given scope', () => {
      repository.saveAll([
        {
          msg: 'group log on south-g',
          scopeType: 'south',
          scopeId: 'south-g',
          scopeName: 'South G',
          groupId: 'group-abc',
          groupName: 'Shared Name',
          time: testData.constants.dates.DATE_1,
          level: '30'
        },
        {
          msg: 'group log on south-h',
          scopeType: 'south',
          scopeId: 'south-h',
          scopeName: 'South H',
          groupId: 'group-def',
          groupName: 'Shared Name',
          time: testData.constants.dates.DATE_1,
          level: '30'
        }
      ]);

      const suggestions = repository.suggestGroups('Shared', 'south-g');
      assert.deepStrictEqual(suggestions, [{ groupId: 'group-abc', groupName: 'Shared Name', scopeId: 'south-g', scopeName: 'South G' }]);

      const unfiltered = repository.suggestGroups('Shared');
      assert.strictEqual(unfiltered.length, 2);
    });

    describe('with many logs', () => {
      const buildLog = (log: Partial<PinoLog>): PinoLog => ({
        msg: 'message',
        scopeType: 'south',
        scopeId: null,
        scopeName: null,
        time: testData.constants.dates.DATE_1,
        level: '30',
        ...log
      });

      const searchParams = {
        levels: [],
        scopeIds: [],
        scopeTypes: [],
        itemIds: [],
        groupIds: [],
        messageContent: '',
        page: 0,
        start: testData.constants.dates.DATE_1,
        end: testData.constants.dates.DATE_2
      };

      beforeEach(() => {
        repository.delete(repository.count());
      });

      it('should suggest the same scopes, items and groups as a full scan of the table', () => {
        const logs: Array<PinoLog> = [];
        for (let i = 0; i < 3000; i++) {
          // 7, 40 and 11 have no common divisor with each other: ids are interleaved in the table
          const scope = i % 7;
          const scopeLog = {
            scopeId: `scope-${scope}`,
            scopeName: `Connector ${scope}`,
            scopeType: scope % 2 ? 'south' : 'north'
          } as const;
          logs.push(buildLog(scopeLog));
          logs.push(buildLog({ ...scopeLog, itemId: `item-${scope}-${i % 40}`, itemName: `Item ${i % 40}` }));
          logs.push(buildLog({ ...scopeLog, groupId: `group-${scope}-${i % 11}`, groupName: `Group ${i % 11}` }));
          logs.push(buildLog({ scopeType: 'internal' }));
          logs.push(buildLog({ scopeType: 'internal', scopeId: i % 2 ? 'web-server' : 'engine' }));
        }
        repository.saveAll(logs);

        const scan = (columns: string, condition: string, order: string, ...params: Array<string>) =>
          database.prepare(`SELECT DISTINCT ${columns} FROM logs WHERE ${condition} ORDER BY LENGTH(${order}), ${order}`).all(...params);
        // Items of several connectors have the same name: the order between them does not matter
        const sorted = (suggestions: Array<unknown>) => suggestions.map(suggestion => JSON.stringify(suggestion)).sort();

        for (const name of ['', '1', 'conn', 'ENGINE', 'r', 'Item 3', 'nothing', '%', '_']) {
          assert.deepStrictEqual(
            repository.suggestScopes(name),
            scan(
              'scope_id AS scopeId, scope_name AS scopeName',
              `scope_id IS NOT NULL AND (scope_name LIKE '%' || ? || '%' OR (scope_type = 'internal' AND scope_id LIKE '%' || ? || '%'))`,
              'COALESCE(scope_name, scope_id)',
              name,
              name
            )
          );
          for (const type of ['item', 'group'] as const) {
            const columns = `${type}_id AS ${type}Id, ${type}_name AS ${type}Name, scope_id AS scopeId, scope_name AS scopeName`;
            const condition = `${type}_id IS NOT NULL AND ${type}_name LIKE '%' || ? || '%'`;
            const suggest = (scopeId?: string) =>
              type === 'item' ? repository.suggestItems(name, scopeId) : repository.suggestGroups(name, scopeId);
            assert.deepStrictEqual(sorted(suggest()), sorted(scan(columns, condition, `${type}_name`, name)));
            assert.deepStrictEqual(suggest('scope-3'), scan(columns, `${condition} AND scope_id = ?`, `${type}_name`, name, 'scope-3'));
          }
        }
      });

      it('should not scan the table to suggest scopes, items and groups', () => {
        const queries: Array<string> = [];
        const spiedRepository = new LogRepository({
          prepare: (query: string) => {
            queries.push(query);
            return database.prepare(query);
          }
        } as unknown as Database);
        spiedRepository.suggestScopes('name');
        spiedRepository.suggestItems('name', 'scope');
        spiedRepository.suggestGroups('name', 'scope');

        assert.strictEqual(queries.length, 3);
        for (const query of queries) {
          const params = new Array(query.split('?').length - 1).fill('name');
          const plan = (database.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...params) as Array<{ detail: string }>).map(row => row.detail);
          assert.ok(plan.some(detail => detail.startsWith('SEARCH logs USING COVERING INDEX')));
          assert.deepStrictEqual(
            plan.filter(detail => detail.startsWith('SCAN logs')),
            []
          );
        }
      });

      it('should find a renamed scope or item by its first and its current name', () => {
        repository.saveAll([
          buildLog({ scopeId: 'scope', scopeName: 'Old South', itemId: 'item', itemName: 'Old Item' }),
          buildLog({ scopeId: 'scope', scopeName: 'Old South', itemId: 'item', itemName: 'Old Item' }),
          buildLog({ scopeId: 'scope', scopeName: 'New South', itemId: 'item', itemName: 'New Item' })
        ]);

        assert.deepStrictEqual(repository.suggestScopes('Old'), [{ scopeId: 'scope', scopeName: 'Old South' }]);
        assert.deepStrictEqual(repository.suggestScopes('New'), [{ scopeId: 'scope', scopeName: 'New South' }]);
        assert.strictEqual(repository.suggestScopes('South').length, 2);
        assert.deepStrictEqual(repository.suggestItems('Old'), [
          { itemId: 'item', itemName: 'Old Item', scopeId: 'scope', scopeName: 'Old South' }
        ]);
        assert.deepStrictEqual(repository.suggestItems('New'), [
          { itemId: 'item', itemName: 'New Item', scopeId: 'scope', scopeName: 'New South' }
        ]);
      });

      it('should find a renamed history query by its current name, whatever the types of its logs are', () => {
        for (const scopeType of ['history-query', 'north', 'south'] as const) {
          repository.delete(repository.count());
          repository.saveAll([
            ...(['history-query', 'north', 'south'] as const).map(type => buildLog({ scopeType: type, scopeId: 'h', scopeName: 'Old' })),
            buildLog({ scopeType, scopeId: 'h', scopeName: 'New' })
          ]);
          assert.deepStrictEqual(repository.suggestScopes('New'), [{ scopeId: 'h', scopeName: 'New' }]);
          assert.deepStrictEqual(repository.suggestScopes('Old'), [{ scopeId: 'h', scopeName: 'Old' }]);
        }
      });

      it('should suggest a name typed in full even when many other names contain it', () => {
        repository.saveAll(
          Array.from({ length: 2000 }, (_, i) => {
            // The ids are not in the order of the names: "1" has the last one
            const id = i === 1 ? 'z' : `a${i}`;
            return buildLog({
              scopeId: id,
              scopeName: `South ${i}`,
              itemId: id,
              itemName: `Item ${i}`,
              groupId: id,
              groupName: `Group ${i}`
            });
          })
        );

        assert.strictEqual(repository.suggestScopes('South 1')[0].scopeName, 'South 1');
        assert.strictEqual(repository.suggestItems('Item 1')[0].itemName, 'Item 1');
        assert.strictEqual(repository.suggestGroups('Group 1')[0].groupName, 'Group 1');
        assert.strictEqual(repository.suggestItems('Item 1').length, 500);
      });

      it('should limit the number of suggestions', () => {
        repository.saveAll(
          Array.from({ length: 600 }, (_, i) =>
            buildLog({
              scopeId: `scope-${i}`,
              scopeName: `South ${i}`,
              itemId: `item-${i}`,
              itemName: `Item ${i}`,
              groupId: `group-${i}`,
              groupName: `Group ${i}`
            })
          )
        );

        assert.strictEqual(repository.suggestScopes('').length, 500);
        assert.strictEqual(repository.suggestItems('').length, 500);
        assert.strictEqual(repository.suggestGroups('').length, 500);
        assert.strictEqual(repository.suggestItems('Item 599').length, 1);
      });

      it('should give the total number of logs on every page', () => {
        repository.saveAll(Array.from({ length: 120 }, (_, i) => buildLog({ msg: `message ${i}` })));

        const expectedLengths = [50, 50, 20, 0];
        for (let page = 0; page < expectedLengths.length; page++) {
          const result = repository.search({ ...searchParams, page });
          assert.strictEqual(result.content.length, expectedLengths[page]);
          assert.strictEqual(result.totalElements, 120);
          assert.strictEqual(result.totalPages, 3);
        }

        const noMatch = repository.search({ ...searchParams, messageContent: 'nothing' });
        assert.strictEqual(noMatch.totalElements, 0);
        assert.strictEqual(noMatch.totalPages, 0);

        repository.delete(20);
        const fullLastPage = repository.search({ ...searchParams, page: 1 });
        assert.strictEqual(fullLastPage.content.length, 50);
        assert.strictEqual(fullLastPage.totalElements, 100);
      });
    });
  });
});
