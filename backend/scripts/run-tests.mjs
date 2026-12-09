import { globSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// node --test's own CLI glob resolution is unreliable on Windows for recursive `**` patterns
// (matches nothing, no error). Resolving the glob ourselves via fs.globSync and passing the
// resulting file list to --test sidesteps that entirely.
const files = globSync('src/**/*.spec.ts');
if (files.length === 0) {
  console.error('No test files found matching src/**/*.spec.ts');
  process.exit(1);
}

// The coverage of the TypeScript sources, through the source maps of tsx (enable-source-maps in test.config.json): its
// table after the results of the spec reporter (of test.config.json, to stdout), and coverage/lcov.info for the IDEs and
// coverage viewers. The test runner does not create the folder of a reporter destination.
mkdirSync('coverage', { recursive: true });
const result = spawnSync(
  process.execPath,
  [
    '--experimental-config-file=test.config.json',
    '--experimental-test-coverage',
    '--test-reporter-destination=stdout',
    '--test-reporter=lcov',
    '--test-reporter-destination=coverage/lcov.info',
    '--test',
    ...files
  ],
  { stdio: 'inherit' }
);
process.exit(result.status ?? 1);
