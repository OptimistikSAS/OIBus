import { before, after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Database } from 'better-sqlite3';
import { emptyDatabase, initDatabase } from '../../tests/utils/test-utils';
import SouthCacheRepository from './south-cache.repository';

const TEST_DB_PATH = 'src/tests/test-cache-db.db';

let database: Database;
describe('Repository with populated database', () => {
  before(async () => {
    database = await initDatabase('cache', true, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('cache', TEST_DB_PATH);
  });

  describe('South Cache', () => {
    let repository: SouthCacheRepository;

    beforeEach(() => {
      repository = new SouthCacheRepository(database);
      // Clean up between tests so they don't interfere.
      database.prepare('DELETE FROM south_item_cache').run();
    });

    it('should return null from getItemLastValue when no row exists', () => {
      const result = repository.getItemLastValue('nonexistent-connector', 'someItemId');
      assert.strictEqual(result, null);
    });

    it('should handle invalid JSON in value when getting item last value', () => {
      database
        .prepare('INSERT INTO south_item_cache (south_id, item_id, group_id, query_time, value, tracked_instant) VALUES (?, ?, ?, ?, ?, ?)')
        .run('invalidJsonConnector', 'item1', null, null, 'not valid json', null);
      const result = repository.getItemLastValue('invalidJsonConnector', 'item1');
      assert.notStrictEqual(result, null);
      assert.strictEqual(result!.itemId, 'item1');
      assert.strictEqual(result!.value, 'not valid json');
    });

    it('should ignore deleteItemValue when no matching row exists', () => {
      assert.doesNotThrow(() => repository.deleteItemValue('nonexistent-connector', 'itemId'));
    });

    it('should save and update item with group id', () => {
      repository.saveItemLastValue('southId', { itemId: 'item1', groupId: 'group1', value: 'v1', queryTime: 'now', trackedInstant: 'ts1' });
      repository.saveItemLastValue('southId', {
        itemId: 'item1',
        groupId: 'group1',
        value: 'v2',
        queryTime: 'now2',
        trackedInstant: 'ts2'
      });
      const result = repository.getItemLastValue('southId', 'item1');
      assert.strictEqual(result!.value, 'v2');
      assert.strictEqual(result!.trackedInstant, 'ts2');
    });

    it('should save and update item with null group id', () => {
      repository.saveItemLastValue('southId', { itemId: 'item2', groupId: null, value: 'v1', queryTime: 'now', trackedInstant: 'ts1' });
      repository.saveItemLastValue('southId', { itemId: 'item2', groupId: null, value: 'v2', queryTime: 'now2', trackedInstant: 'ts2' });
      const result = repository.getItemLastValue('southId', 'item2');
      assert.strictEqual(result!.value, 'v2');
      assert.strictEqual(result!.trackedInstant, 'ts2');
    });

    it('should update the row of an item in place, with all its columns', () => {
      const getRows = () => database.prepare('SELECT rowid, * FROM south_item_cache ORDER BY item_id').all();
      repository.saveItemLastValue('southId', { itemId: 'item1', groupId: 'group1', value: 'v1', queryTime: 'q1', trackedInstant: 'ts1' });
      repository.saveItemLastValue('southId', { itemId: 'item2', groupId: null, value: 'other', queryTime: 'q', trackedInstant: 'ts' });
      const [item1, item2] = getRows() as Array<Record<string, unknown>>;

      repository.saveItemLastValue('southId', { itemId: 'item1', groupId: null, value: null, queryTime: 'q2', trackedInstant: null });
      assert.deepStrictEqual(getRows(), [
        { rowid: item1.rowid, south_id: 'southId', item_id: 'item1', group_id: null, query_time: 'q2', value: null, tracked_instant: null },
        item2
      ]);
    });

    it('should keep items from different connectors independent', () => {
      repository.saveItemLastValue('southA', { itemId: 'item1', groupId: null, value: 'A', queryTime: 'now', trackedInstant: 'ts1' });
      repository.saveItemLastValue('southB', { itemId: 'item1', groupId: null, value: 'B', queryTime: 'now', trackedInstant: 'ts2' });
      assert.strictEqual(repository.getItemLastValue('southA', 'item1')!.value, 'A');
      assert.strictEqual(repository.getItemLastValue('southB', 'item1')!.value, 'B');
    });

    it('should return null from getGroupLastValue when no row with that group exists', () => {
      assert.strictEqual(repository.getGroupLastValue('southId', 'nonexistent-group'), null);
    });

    it('getGroupLastValue should return the cached entry saved with that group_id', () => {
      repository.saveItemLastValue('southId', { itemId: 'lead-item', groupId: 'grp1', value: 'gv', queryTime: 'qt', trackedInstant: 'ts' });
      const result = repository.getGroupLastValue('southId', 'grp1');
      assert.ok(result);
      assert.strictEqual(result!.groupId, 'grp1');
      assert.strictEqual(result!.value, 'gv');
    });

    it('getGroupLastValue should be scoped to the connector', () => {
      repository.saveItemLastValue('southA', { itemId: 'item1', groupId: 'grp1', value: 'A', queryTime: 'now', trackedInstant: 'ts' });
      repository.saveItemLastValue('southB', { itemId: 'item1', groupId: 'grp1', value: 'B', queryTime: 'now', trackedInstant: 'ts' });
      assert.strictEqual(repository.getGroupLastValue('southA', 'grp1')!.value, 'A');
      assert.strictEqual(repository.getGroupLastValue('southB', 'grp1')!.value, 'B');
    });

    it('should delete item by itemId', () => {
      repository.saveItemLastValue('southId', { itemId: 'item3', groupId: 'group1', value: 'v', queryTime: 'now', trackedInstant: 'now' });
      assert.ok(repository.getItemLastValue('southId', 'item3'));
      repository.deleteItemValue('southId', 'item3');
      assert.strictEqual(repository.getItemLastValue('southId', 'item3'), null);
    });

    it('should delete item with null groupId', () => {
      repository.saveItemLastValue('southId', { itemId: 'item4', groupId: null, value: 'v', queryTime: 'now', trackedInstant: 'now' });
      assert.ok(repository.getItemLastValue('southId', 'item4'));
      repository.deleteItemValue('southId', 'item4');
      assert.strictEqual(repository.getItemLastValue('southId', 'item4'), null);
    });

    it('deleteItemsBySouth should remove all rows for the connector and leave others intact', () => {
      repository.saveItemLastValue('southA', { itemId: 'i1', groupId: null, value: 'v', queryTime: 'now', trackedInstant: 'ts' });
      repository.saveItemLastValue('southA', { itemId: 'i2', groupId: null, value: 'v', queryTime: 'now', trackedInstant: 'ts' });
      repository.saveItemLastValue('southB', { itemId: 'i1', groupId: null, value: 'v', queryTime: 'now', trackedInstant: 'ts' });

      repository.deleteItemsBySouth('southA');

      assert.strictEqual(repository.getItemLastValue('southA', 'i1'), null);
      assert.strictEqual(repository.getItemLastValue('southA', 'i2'), null);
      assert.ok(repository.getItemLastValue('southB', 'i1'));
    });
  });
});
