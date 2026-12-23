import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MYSQL_WRITE_DIALECT } from './mysql-write-dialect';

describe('MySQL write dialect', () => {
  it('should insert rows, in the table of another database too', () => {
    assert.strictEqual(
      MYSQL_WRITE_DIALECT.insert('plant.my `table`', ['id', 'value'], 2),
      'INSERT INTO `plant`.`my ``table``` (`id`, `value`) VALUES (?, ?), (?, ?)'
    );
  });

  it('should update the rows whose key exists', () => {
    assert.strictEqual(
      MYSQL_WRITE_DIALECT.upsert('measures', ['id', 'at', 'value', 'unit'], ['id', 'at'], 1),
      'INSERT INTO `measures` (`id`, `at`, `value`, `unit`) VALUES (?, ?, ?, ?) ' +
        'ON DUPLICATE KEY UPDATE `id` = IF(`id` = VALUES(`id`), `id`, (SELECT 1 UNION SELECT 2)), ' +
        '`at` = IF(`at` = VALUES(`at`), `at`, (SELECT 1 UNION SELECT 2)), ' +
        '`value` = VALUES(`value`), `unit` = VALUES(`unit`)'
    );
  });

  it('should leave the rows whose key exists when every column is a key', () => {
    assert.strictEqual(
      MYSQL_WRITE_DIALECT.upsert('measures', ['id'], ['id'], 1),
      'INSERT INTO `measures` (`id`) VALUES (?) ON DUPLICATE KEY UPDATE `id` = IF(`id` = VALUES(`id`), `id`, (SELECT 1 UNION SELECT 2))'
    );
  });

  it('should send as texts the numbers which would lose digits', () => {
    assert.deepStrictEqual(
      [null, 'a', '', true, 5, -999_999_999_999_999, 1e15, 0.1, 1.2e-7, Infinity].map(MYSQL_WRITE_DIALECT.toParameter!),
      [null, 'a', '', true, 5, -999_999_999_999_999, '1000000000000000', '0.1', '0.00000012', 'Infinity']
    );
  });
});
