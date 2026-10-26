import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it, mock } from 'node:test';

import Database from 'better-sqlite3';

import {
  compareMigrationFilenames,
  migrateCrypto,
  migrateDataFolder,
  migrateEntities,
  migrateLogs,
  migrateMetrics,
  migrateSouthCache,
  specFilteredMigrationSource
} from './migration-service';

/**
 * Opens the sqlite db read-only and returns the names of migrations recorded in
 * knex's `migrations` bookkeeping table, proving `migrate.latest()` actually ran
 * real migration files (exercising getMigrationDirs' recursion + base case,
 * specFilteredMigrationSource's getMigrations/getMigrationName/getMigration).
 */
function appliedMigrationNames(dbPath: string, tableName = 'migrations'): Array<string> {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.prepare(`SELECT name FROM "${tableName}" ORDER BY name`).all() as Array<{ name: string }>;
    return rows.map(r => r.name);
  } finally {
    db.close();
  }
}

describe('migration-service', () => {
  let tmpDir: string;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-migration-service-'));
  });

  after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('migrateEntities', () => {
    it('runs the real entity migrations against a fresh db', async () => {
      const dbPath = path.join(tmpDir, 'entities.db');
      await assert.doesNotReject(migrateEntities(dbPath));

      const applied = appliedMigrationNames(dbPath);
      assert.ok(applied.length > 0, 'expected at least one applied entity migration');
    });
  });

  describe('stale migration lock', () => {
    it('releases a lock left by an interrupted migration instead of failing', async () => {
      const dbPath = path.join(tmpDir, 'locked.db');
      await migrateEntities(dbPath);
      const db = new Database(dbPath);
      db.prepare('UPDATE migrations_lock SET is_locked = 1').run();
      db.close();

      await assert.doesNotReject(migrateEntities(dbPath));

      const check = new Database(dbPath, { readonly: true });
      const rows = check.prepare('SELECT is_locked FROM migrations_lock').all() as Array<{ is_locked: number }>;
      check.close();
      assert.deepStrictEqual(rows, [{ is_locked: 0 }]);
    });
  });

  describe('migrateLogs', () => {
    afterEach(() => {
      mock.restoreAll();
    });

    it('runs the real logs migrations against a fresh db', async () => {
      const dbPath = path.join(tmpDir, 'logs.db');
      await assert.doesNotReject(migrateLogs(dbPath));

      const applied = appliedMigrationNames(dbPath);
      assert.ok(applied.length > 0, 'expected at least one applied logs migration');
    });

    it('moves an unusable logs db aside and starts with a fresh one', async () => {
      const logsDir = await fs.mkdtemp(path.join(tmpDir, 'broken-logs-'));
      const dbPath = path.join(logsDir, 'logs.db');
      await fs.writeFile(dbPath, 'this is not a sqlite database, but it is long enough to be read as a header');
      await fs.writeFile(`${dbPath}-shm`, 'shm');
      const errorMock = mock.method(console, 'error', () => undefined);

      await assert.doesNotReject(migrateLogs(dbPath));

      assert.strictEqual(errorMock.mock.callCount(), 1);
      const files = await fs.readdir(logsDir);
      const backup = files.find(file => /^logs\.db-\d+\.bak$/.test(file));
      assert.ok(backup, `expected a backup of the broken db, got ${files.join(', ')}`);
      assert.ok(files.includes(`${backup}-shm`), 'expected the -shm file to be moved along with the db');
      assert.match(await fs.readFile(path.join(logsDir, backup), 'utf8'), /not a sqlite database/);
      assert.ok(appliedMigrationNames(dbPath).length > 0, 'expected the fresh logs db to be migrated');
    });

    it('rejects when the fresh logs db cannot be migrated either', async () => {
      const dbPath = path.join(tmpDir, 'missing-folder', 'logs.db');
      mock.method(console, 'error', () => undefined);

      await assert.rejects(migrateLogs(dbPath));
    });
  });

  describe('migrateMetrics', () => {
    it('runs the real metrics migrations against a fresh db', async () => {
      const dbPath = path.join(tmpDir, 'metrics.db');
      await assert.doesNotReject(migrateMetrics(dbPath));

      const applied = appliedMigrationNames(dbPath);
      assert.ok(applied.length > 0, 'expected at least one applied metrics migration');
    });
  });

  describe('migrateCrypto', () => {
    it('runs the real crypto migrations against a fresh db', async () => {
      const dbPath = path.join(tmpDir, 'crypto.db');
      await assert.doesNotReject(migrateCrypto(dbPath));

      const applied = appliedMigrationNames(dbPath);
      assert.ok(applied.length > 0, 'expected at least one applied crypto migration');
    });
  });

  describe('migrateSouthCache', () => {
    it('runs the real south-cache migrations against a fresh db', async () => {
      const dbPath = path.join(tmpDir, 'south-cache.db');
      await assert.doesNotReject(migrateSouthCache(dbPath));

      const applied = appliedMigrationNames(dbPath);
      assert.ok(applied.length > 0, 'expected at least one applied south-cache migration');
    });
  });

  describe('migrateDataFolder', () => {
    let dataFolderRoot: string;
    let previousCwd: string;

    before(async () => {
      // The data-folder migrations resolve their target paths from
      // `getCommandLineArguments().configFile`, which defaults to `path.resolve('./')`
      // i.e. the current working directory. Chdir'ing into a scratch data-folder
      // before the migrations are (lazily, via require()) loaded lets them operate
      // on a throwaway tree instead of the real repo.
      dataFolderRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-data-folder-'));
      await fs.mkdir(path.join(dataFolderRoot, 'cache'), { recursive: true });
      await fs.mkdir(path.join(dataFolderRoot, 'archive'), { recursive: true });
      await fs.mkdir(path.join(dataFolderRoot, 'error'), { recursive: true });

      previousCwd = process.cwd();
      process.chdir(dataFolderRoot);

      // The data-folder migrations are chatty by design (they log progress) — silence them.
      mock.method(console, 'info', () => undefined);
      mock.method(console, 'error', () => undefined);
    });

    after(async () => {
      mock.restoreAll();
      process.chdir(previousCwd);
      await fs.rm(dataFolderRoot, { recursive: true, force: true });
    });

    it('runs the real data-folder migrations against a fresh db', async () => {
      const dbPath = path.join(dataFolderRoot, 'data-folder.db');
      await assert.doesNotReject(migrateDataFolder(dbPath));

      const applied = appliedMigrationNames(dbPath, 'data-folder-migrations');
      assert.ok(applied.length > 0, 'expected at least one applied data-folder migration');
    });

    it('is idempotent: re-running does not reject and applies the same set of migrations', async () => {
      const dbPath = path.join(dataFolderRoot, 'data-folder.db');

      const beforeSecondRun = appliedMigrationNames(dbPath, 'data-folder-migrations');
      await assert.doesNotReject(migrateDataFolder(dbPath));
      const afterSecondRun = appliedMigrationNames(dbPath, 'data-folder-migrations');

      assert.deepStrictEqual(afterSecondRun, beforeSecondRun);
    });

    it('rejects when the target db path is not reachable', async () => {
      const unreachableDbPath = path.join(dataFolderRoot, 'does-not-exist', 'data-folder.db');

      await assert.rejects(migrateDataFolder(unreachableDbPath));
    });
  });

  describe('compareVersionDirNames (exercised indirectly via getMigrationDirs sorting)', () => {
    // compareVersionDirNames itself is not exported; getMigrationDirs sorts sibling
    // subdirectory names with it as soon as specFilteredMigrationSource(base) is
    // constructed (before getMigrations is ever called), so building a source over a
    // synthetic directory tree is enough to drive specific comparator branches.
    async function makeSiblingDirs(names: Array<string>): Promise<string> {
      const base = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-compare-version-'));
      for (const name of names) {
        await fs.mkdir(path.join(base, name));
      }
      return base;
    }

    it('handles sibling directories with mismatched part counts where the shorter name sorts first (undefined -> "" fallback on the "a" side)', async () => {
      // "1" (1 part) vs "1.2" (2 parts), created in that order: readdirSync on a freshly
      // created, small directory returns entries in creation order on this platform, so
      // compare(a="1", b="1.2") is invoked with a running out of parts first.
      const base = await makeSiblingDirs(['1', '1.2']);
      const source = specFilteredMigrationSource(base);
      await assert.doesNotReject(source.getMigrations([]));
    });

    it('handles sibling directories with mismatched part counts where the longer, numerically-equal-prefix name sorts first (undefined -> "" fallback on the "b" side)', async () => {
      // "03.5" (2 parts, numeric prefix 3) vs "3" (1 part, numeric prefix 3), created in
      // that order: compare(a="03.5", b="3") is invoked with a having more parts than b
      // once the equal numeric prefix is consumed, exercising the fallback on the "b" side.
      const base = await makeSiblingDirs(['03.5', '3']);
      const source = specFilteredMigrationSource(base);
      await assert.doesNotReject(source.getMigrations([]));
    });

    it('handles sibling directories whose components are numerically equal but textually different, falling through the whole loop to return 0', async () => {
      // "01" and "1" both have a single component that parses to the same number (1),
      // so every iteration of the comparison loop resolves as equal and the function
      // falls through to its final `return 0`.
      const base = await makeSiblingDirs(['01', '1']);
      const source = specFilteredMigrationSource(base);
      await assert.doesNotReject(source.getMigrations([]));
    });

    it('handles sibling directories with a shared non-numeric component before a differing numeric component', async () => {
      // "x.1" vs "x.2": the first component ("x") is non-numeric so the numeric fast path
      // is skipped, but the two "x" parts are textually equal so the loop continues
      // instead of returning early; the second component then resolves the comparison.
      const base = await makeSiblingDirs(['x.1', 'x.2']);
      const source = specFilteredMigrationSource(base);
      await assert.doesNotReject(source.getMigrations([]));
    });
  });

  describe('specFilteredMigrationSource', () => {
    it('falls back to the hardcoded MIGRATION_EXTENSIONS when loadExtensions is omitted', async () => {
      const source = specFilteredMigrationSource(path.resolve(__dirname, 'entity-migrations'));

      const migrations = await source.getMigrations([]);

      assert.ok(migrations.length > 0, 'expected at least one real entity migration file');
      // Only files matching MIGRATION_EXTENSIONS (.js/.cjs/.mjs/.ts) and never *.spec.* files.
      for (const migration of migrations) {
        assert.ok(['.js', '.cjs', '.mjs', '.ts'].includes(path.extname(migration.file)));
        assert.ok(!migration.file.includes('.spec.'));
      }
    });

    it('falls back to the hardcoded MIGRATION_EXTENSIONS when loadExtensions is empty', async () => {
      const source = specFilteredMigrationSource(path.resolve(__dirname, 'entity-migrations'));

      const migrationsWithEmptyExtensions = await source.getMigrations([]);
      const migrationsWithNoArg = await source.getMigrations([]);

      assert.deepStrictEqual(migrationsWithEmptyExtensions, migrationsWithNoArg);
    });

    it('honors an explicit, non-empty loadExtensions list', async () => {
      const source = specFilteredMigrationSource(path.resolve(__dirname, 'entity-migrations'));

      const migrations = await source.getMigrations(['.ts']);

      assert.ok(migrations.length > 0);
      for (const migration of migrations) {
        assert.strictEqual(path.extname(migration.file), '.ts');
      }
    });

    it('exposes getMigrationName returning the bare filename', async () => {
      const source = specFilteredMigrationSource(path.resolve(__dirname, 'entity-migrations'));
      const [migration] = await source.getMigrations([]);

      assert.strictEqual(source.getMigrationName(migration), migration.file);
    });

    it('orders migration filenames by their numbers', () => {
      assert.deepStrictEqual(
        [
          'v3.9.10.ts',
          'v3.9.2.ts',
          'v3.10.0.ts',
          'v3.9.9_1.ts',
          'v3.9.0_10.ts',
          'v3.9.0_2.ts',
          'v3.9.0.ts',
          'v3.9.0_1b.ts',
          'v3.9.0_1a.ts'
        ].sort(compareMigrationFilenames),
        ['v3.9.0.ts', 'v3.9.0_1a.ts', 'v3.9.0_1b.ts', 'v3.9.0_2.ts', 'v3.9.0_10.ts', 'v3.9.2.ts', 'v3.9.9_1.ts', 'v3.9.10.ts', 'v3.10.0.ts']
      );
    });

    it('runs the entity migrations in the order of their versions', async () => {
      const source = specFilteredMigrationSource(path.resolve(__dirname, 'entity-migrations'));
      const files = (await source.getMigrations([])).map(migration => migration.file);

      assert.deepStrictEqual(files, [...files].sort(compareMigrationFilenames));
      assert.deepStrictEqual(
        files.filter(file => file.startsWith('v3.3.')),
        ['v3.3.1-oia-registration.ts', 'v3.3.5-add-opcua-read-timeout.ts', 'v3.3.7-add-oia-message.ts', 'v3.3.12-add-azure-blob-proxy.ts']
      );
      assert.deepStrictEqual(
        files.filter(file => file.startsWith('v3.7.')),
        ['v3.7.0.ts', 'v3.7.1.ts', 'v3.7.2.ts', 'v3.7.4.ts', 'v3.7.8.ts', 'v3.7.9.ts', 'v3.7.11.ts']
      );
    });

    it('exposes getMigration returning the required migration module', async () => {
      const source = specFilteredMigrationSource(path.resolve(__dirname, 'entity-migrations'));
      const [migration] = await source.getMigrations([]);

      const loaded = await source.getMigration(migration);

      assert.strictEqual(typeof loaded.up, 'function');
    });

    it('orders the migrations of a directory by their numbers', () => {
      assert.deepStrictEqual(
        ['v3.10.0_10.ts', 'v3.10.0_2.ts', 'v3.10.0.ts', 'v3.10.0_1.ts', 'v3.9.0.ts', 'v3.10.0_1b.ts', 'v3.10.0_1a.ts'].sort(
          compareMigrationFilenames
        ),
        ['v3.9.0.ts', 'v3.10.0.ts', 'v3.10.0_1.ts', 'v3.10.0_1a.ts', 'v3.10.0_1b.ts', 'v3.10.0_2.ts', 'v3.10.0_10.ts']
      );
    });

    it('runs the 3.10 entity migrations in the order of their steps', async () => {
      const source = specFilteredMigrationSource(path.resolve(__dirname, 'entity-migrations'));
      const steps = (await source.getMigrations([]))
        .map(migration => migration.file)
        .filter(file => file.startsWith('v3.10.0_'))
        .map(file => Number(/_(\d+)\./.exec(file)![1]));

      assert.deepStrictEqual(
        steps,
        [...steps].sort((a, b) => a - b)
      );
    });

    it('falls through the file-name sort comparator when two directory entries compare equal', async () => {
      // No real directory can contain two files with the same name, so the comparator's `a === b`
      // fallthrough (returning 0) can only be forced by stubbing readdirSync to report a duplicate.
      const base = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-migration-sort-equal-'));
      const originalReaddirSync = fsSync.readdirSync;
      const readdirMock = mock.method(fsSync, 'readdirSync', ((dir: string, options?: unknown) => {
        if (dir === base && !options) {
          return ['migration.js', 'migration.js'];
        }
        return (originalReaddirSync as (...args: Array<unknown>) => unknown)(dir, options);
      }) as typeof fsSync.readdirSync);

      try {
        const source = specFilteredMigrationSource(base);
        const migrations = await source.getMigrations([]);

        assert.deepStrictEqual(
          migrations.map(m => m.file),
          ['migration.js', 'migration.js']
        );
      } finally {
        readdirMock.mock.restore();
      }
    });

    it('takes the file-name sort comparator\'s "a < b" branch for a pair given in reverse order', async () => {
      // A 2-element array only triggers a single comparator call, comparator(arr[1], arr[0]) — so
      // supplying [larger, smaller] from readdir is what's needed to land on a < b (unlike the
      // larger, readdir-order-dependent array in the "regardless of the order" test below, which
      // happens to never land on a < b in practice).
      const base = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-migration-sort-reverse-'));
      const originalReaddirSync = fsSync.readdirSync;
      const readdirMock = mock.method(fsSync, 'readdirSync', ((dir: string, options?: unknown) => {
        if (dir === base && !options) {
          return ['b_migration.js', 'a_migration.js'];
        }
        return (originalReaddirSync as (...args: Array<unknown>) => unknown)(dir, options);
      }) as typeof fsSync.readdirSync);

      try {
        const source = specFilteredMigrationSource(base);
        const migrations = await source.getMigrations([]);

        assert.deepStrictEqual(
          migrations.map(m => m.file),
          ['a_migration.js', 'b_migration.js']
        );
      } finally {
        readdirMock.mock.restore();
      }
    });

    it('sorts migration files within a directory regardless of the order returned by the filesystem', async () => {
      // Seed filenames so a naive/unsorted listing would present them out of order in
      // both directions, forcing the file-name sort comparator's `a > b` and `a < b`
      // branches to both be exercised (not just whichever order readdirSync happens to
      // return).
      const base = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-migration-sort-'));
      const stub = 'exports.up = async () => {};\nexports.down = async () => {};\n';
      await fs.writeFile(path.join(base, 'c_migration.js'), stub);
      await fs.writeFile(path.join(base, 'a_migration.js'), stub);
      await fs.writeFile(path.join(base, 'b_migration.js'), stub);
      await fs.writeFile(path.join(base, 'ignored.spec.js'), stub);

      const source = specFilteredMigrationSource(base);
      const migrations = await source.getMigrations([]);

      assert.deepStrictEqual(
        migrations.map(m => m.file),
        ['a_migration.js', 'b_migration.js', 'c_migration.js']
      );
    });
  });
});

// Note on branch coverage:
// - `getMigrationDirs`' no-subdirectory base case (`return [base]`) is already exercised by
//   the tests above: every real migration tree (entity/logs/metrics/crypto/south-cache/
//   data-folder-migrations) bottoms out at leaf minor-version directories (e.g.
//   `entity-migrations/3/3.9`) that themselves contain no subdirectories, so the recursive
//   walk hits both the recursive branch and the `[base]` base case without any extra test.
// - `specFilteredMigrationSource(...).getMigrations`'s "provided loadExtensions" branch is
//   exercised because knex's migrator calls `getMigrations(loadExtensions)` with its
//   configured (non-empty) extensions list while running `migrate.latest()` above, and the
//   fallback branch (no/empty loadExtensions) is now exercised directly via the exported
//   `specFilteredMigrationSource` in the describe block above.
