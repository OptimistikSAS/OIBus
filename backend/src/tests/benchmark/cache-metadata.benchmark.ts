/**
 * Benchmark of the north cache metadata: one metadata file per entry (CacheService, today) against one SQLite database per
 * north (CacheMetadataStore, prototype). Content stays in files in both.
 *
 * Run from backend/:
 *   node --import tsx src/tests/benchmark/cache-metadata.benchmark.ts [--entries 100000] [--batches 10000] [--retention 100000]
 *     [--dir <folder on the disk to measure>] [--backend both|files|sqlite]
 *
 * Each backend runs in its own process, so that the memory of one does not slow down the other. Phases:
 *   add        --entries entries of 10 elements added one at a time, as a north caches them
 *   startup    what a restart costs with those entries: the scan of every metadata file, or one aggregate query and the sweep
 *   send       --batches batches of up to 100 elements taken, read and removed (compaction, or grouping at send time)
 *   retention  --retention entries in error, reduced to 1 MB (enforceFolderMaxSize, or deletes by chunks)
 * Each phase reports its duration and the event-loop delay (p99 and max) measured while it runs.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

import type { CacheMetadata } from '../../../shared/model/domain/engine.model';

import { CONTENT_FOLDER, METADATA_FOLDER } from '../../model/engine.model';
import type { ILogger } from '../../model/logger.model';
import CacheService from '../../service/cache/cache.service';
import CacheMetadataStore, { CacheEntry, generateCacheEntryId } from '../../service/cache/cache-metadata-store';
import { generateRandomId } from '../../service/utils';

const ELEMENTS_PER_ENTRY = 10;
const MAX_ELEMENTS_PER_BATCH = 100;
const RETENTION_MAX_SIZE_MB = 1;
const FILE_CONCURRENCY = 32;
const RETENTION_CHUNK = 1_000;
const SWEEP_CHUNK = 2_000;
const CONTENT_TYPE = 'time-values';

interface PhaseResult {
  phase: string;
  durationMs: number;
  operations: number;
  eventLoopP99Ms: number;
  eventLoopMaxMs: number;
}

const { values: options } = parseArgs({
  options: {
    entries: { type: 'string', default: '100000' },
    batches: { type: 'string', default: '10000' },
    retention: { type: 'string', default: '100000' },
    dir: { type: 'string', default: path.join(os.tmpdir(), 'oibus-cache-benchmark') },
    backend: { type: 'string', default: 'both' }
  }
});
const entries = Number(options.entries);
const batches = Number(options.batches);
const retention = Number(options.retention);

const noop = (): void => undefined;
const logger: ILogger = {
  trace: noop,
  debug: noop,
  info: noop,
  warn: noop,
  error: (...args: Array<unknown>) => console.error(...args),
  fatal: noop,
  child: () => logger,
  isLevelEnabled: () => false
};

const content = (seed: number): Buffer => {
  const timestamp = new Date(Date.UTC(2026, 0, 1) + seed * 1000).toISOString();
  const values = Array.from({ length: ELEMENTS_PER_ENTRY }, (_, i) => ({
    pointId: `point-${(seed + i) % 100}`,
    timestamp,
    data: { value: Math.round(Math.sin(seed + i) * 1e6) / 1e3, quality: 'good' }
  }));
  return Buffer.from(JSON.stringify(values));
};

const sha256 = (data: Buffer): string => `sha256:${createHash('sha256').update(data).digest('hex')}`;

const parallel = async <T>(items: ReadonlyArray<T>, fn: (item: T) => Promise<unknown>): Promise<void> => {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      await fn(items[next++]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(FILE_CONCURRENCY, items.length) }, worker));
};

const measure = async (phase: string, operations: number, run: () => Promise<void>): Promise<PhaseResult> => {
  if (global.gc) global.gc();
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  const start = performance.now();
  await run();
  const durationMs = performance.now() - start;
  histogram.disable();
  const result = {
    phase,
    durationMs: Math.round(durationMs),
    operations,
    eventLoopP99Ms: Math.round(histogram.percentile(99) / 1e6),
    eventLoopMaxMs: Math.round(histogram.max / 1e6)
  };
  console.error(`  ${phase}: ${result.durationMs} ms, event loop p99 ${result.eventLoopP99Ms} ms, max ${result.eventLoopMaxMs} ms`);
  return result;
};

const createDataFolders = async (root: string): Promise<{ cache: string; error: string; archive: string }> => {
  const folders = { cache: path.join(root, 'cache'), error: path.join(root, 'error'), archive: path.join(root, 'archive') };
  for (const folder of Object.values(folders)) {
    await fs.mkdir(path.join(folder, METADATA_FOLDER), { recursive: true });
    await fs.mkdir(path.join(folder, CONTENT_FOLDER), { recursive: true });
  }
  return folders;
};

const runFiles = async (root: string): Promise<Array<PhaseResult>> => {
  const results: Array<PhaseResult> = [];
  const folders = await createDataFolders(path.join(root, 'send'));
  const writer = new CacheService(logger, folders.cache, folders.error, folders.archive);
  await writer.start();
  results.push(
    await measure('add', entries, async () => {
      for (let i = 0; i < entries; i++) {
        await writer.addCacheContent(content(i), { numberOfElement: ELEMENTS_PER_ENTRY, contentType: CONTENT_TYPE });
      }
    })
  );
  writer.stop();

  const service = new CacheService(logger, folders.cache, folders.error, folders.archive);
  results.push(await measure('startup', entries, () => service.start()));

  results.push(
    await measure('send', batches, async () => {
      for (let i = 0; i < batches; i++) {
        const toSend = await service.getCacheContentToSend(MAX_ELEMENTS_PER_BATCH);
        if (!toSend) break;
        await fs.readFile(path.join(folders.cache, CONTENT_FOLDER, toSend.filename));
        await service.updateCacheContent({
          cache: { remove: [toSend.filename], move: [] },
          error: { remove: [], move: [] },
          archive: { remove: [], move: [] }
        });
      }
    })
  );
  service.stop();
  await fs.rm(path.join(root, 'send'), { recursive: true, force: true });

  // Retention: entries written straight into the error folder, as moved there by failed sends
  const retentionFolders = await createDataFolders(path.join(root, 'retention'));
  const ids = Array.from({ length: retention }, () => generateRandomId(12));
  await parallel(
    ids.map((id, index) => ({ id, index })),
    async ({ id, index }) => {
      const data = content(index);
      const metadata: CacheMetadata = {
        contentFile: `${id}.json`,
        contentSize: data.length,
        contentHash: sha256(data),
        createdAt: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
        numberOfElement: ELEMENTS_PER_ENTRY,
        contentType: CONTENT_TYPE,
        dataSource: null
      };
      await fs.writeFile(path.join(retentionFolders.error, CONTENT_FOLDER, id), data);
      await fs.writeFile(path.join(retentionFolders.error, METADATA_FOLDER, id), JSON.stringify(metadata));
    }
  );
  const retentionService = new CacheService(logger, retentionFolders.cache, retentionFolders.error, retentionFolders.archive);
  await retentionService.start();
  results.push(await measure('retention', retention, () => retentionService.enforceFolderMaxSize('error', RETENTION_MAX_SIZE_MB)));
  retentionService.stop();
  await fs.rm(path.join(root, 'retention'), { recursive: true, force: true });
  return results;
};

const writeContentFile = async (contentFolder: string, id: string, data: Buffer): Promise<void> => {
  const target = path.join(contentFolder, id);
  await fs.writeFile(`${target}.tmp`, data);
  await fs.rename(`${target}.tmp`, target);
};

const entryOf = (id: string, data: Buffer, state: CacheEntry['state'], createdAt: number): CacheEntry => ({
  id,
  state,
  contentFile: `${id}.json`,
  contentSize: data.length,
  contentHash: sha256(data),
  contentType: CONTENT_TYPE,
  numberOfElement: ELEMENTS_PER_ENTRY,
  createdAt,
  stateChangedAt: createdAt,
  dataSourceId: null,
  dataSourceName: null,
  errorReason: null
});

const runSqlite = async (root: string): Promise<Array<PhaseResult>> => {
  const results: Array<PhaseResult> = [];
  const folder = path.join(root, 'send');
  const contentFolder = path.join(folder, CONTENT_FOLDER);
  await fs.mkdir(contentFolder, { recursive: true });
  const writer = new CacheMetadataStore(path.join(folder, 'metadata.db'));
  results.push(
    await measure('add', entries, async () => {
      for (let i = 0; i < entries; i++) {
        const id = generateCacheEntryId();
        const data = content(i);
        await writeContentFile(contentFolder, id, data);
        writer.insert(entryOf(id, data, 'cache', Date.now()));
      }
    })
  );
  writer.close();

  // Opened while the startup is measured, used by the next phases
  const opened: Array<CacheMetadataStore> = [];
  results.push(
    await measure('startup', entries, async () => {
      const store = new CacheMetadataStore(path.join(folder, 'metadata.db'));
      opened.push(store);
      store.totals();
      store.nextBatch(MAX_ELEMENTS_PER_BATCH);
      // The sweep of content files without a row, run at startup
      const orphans = await store.findOrphanContent(contentFolder, SWEEP_CHUNK, 60_000);
      if (orphans.length > 0) throw new Error(`${orphans.length} unexpected orphans`);
    })
  );
  const sendStore = opened[0];
  results.push(
    await measure('send', batches, async () => {
      for (let i = 0; i < batches; i++) {
        const batch = sendStore.nextBatch(MAX_ELEMENTS_PER_BATCH);
        if (batch.length === 0) break;
        for (const entry of batch) {
          await fs.readFile(path.join(contentFolder, entry.id));
        }
        const ids = batch.map(entry => entry.id);
        sendStore.remove(ids);
        await parallel(ids, id => fs.rm(path.join(contentFolder, id), { force: true }));
      }
    })
  );
  sendStore.close();
  await fs.rm(folder, { recursive: true, force: true });

  const retentionFolder = path.join(root, 'retention');
  const retentionContent = path.join(retentionFolder, CONTENT_FOLDER);
  await fs.mkdir(retentionContent, { recursive: true });
  const retentionStore = new CacheMetadataStore(path.join(retentionFolder, 'metadata.db'));
  const rows: Array<CacheEntry> = [];
  await parallel(
    Array.from({ length: retention }, (_, index) => index),
    async index => {
      const id = generateCacheEntryId();
      const data = content(index);
      await fs.writeFile(path.join(retentionContent, id), data);
      rows.push(entryOf(id, data, 'error', Date.UTC(2026, 0, 1) + index * 1000));
    }
  );
  retentionStore.insertMany(rows);
  results.push(
    await measure('retention', retention, async () => {
      const size = retentionStore.totals().error.size;
      const target = RETENTION_MAX_SIZE_MB * 1024 * 1024 * 0.9;
      await retentionStore.removeOldest('error', size - target, RETENTION_CHUNK, ids =>
        parallel(ids, id => fs.rm(path.join(retentionContent, id), { force: true }))
      );
    })
  );
  retentionStore.close();
  await fs.rm(retentionFolder, { recursive: true, force: true });
  return results;
};

const runBackend = async (backend: string): Promise<void> => {
  const root = path.join(options.dir, `${backend}-${process.pid}`);
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });
  console.error(`${backend}: ${entries} entries, ${batches} batches, ${retention} in retention, in ${root}`);
  try {
    const results = backend === 'files' ? await runFiles(root) : await runSqlite(root);
    console.info(JSON.stringify({ backend, results }));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
};

const compare = (): void => {
  const all: Record<string, Array<PhaseResult>> = {};
  for (const backend of ['files', 'sqlite']) {
    const child = spawnSync(process.execPath, [...process.execArgv, process.argv[1], ...process.argv.slice(2), '--backend', backend], {
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    });
    if (child.status !== 0) {
      throw new Error(`${backend} benchmark failed with status ${child.status}`);
    }
    all[backend] = (JSON.parse(child.stdout.trim().split('\n').pop()!) as { results: Array<PhaseResult> }).results;
  }
  const rows = all.files.map(files => {
    const sqlite = all.sqlite.find(result => result.phase === files.phase)!;
    return {
      phase: files.phase,
      'files ms': files.durationMs,
      'sqlite ms': sqlite.durationMs,
      'speed-up': `${(files.durationMs / Math.max(sqlite.durationMs, 1)).toFixed(1)}x`,
      'files ops/s': Math.round((files.operations * 1000) / Math.max(files.durationMs, 1)),
      'sqlite ops/s': Math.round((sqlite.operations * 1000) / Math.max(sqlite.durationMs, 1)),
      'files loop p99/max ms': `${files.eventLoopP99Ms}/${files.eventLoopMaxMs}`,
      'sqlite loop p99/max ms': `${sqlite.eventLoopP99Ms}/${sqlite.eventLoopMaxMs}`
    };
  });
  console.table(rows);
};

if (options.backend === 'both') {
  compare();
} else {
  runBackend(options.backend).catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
