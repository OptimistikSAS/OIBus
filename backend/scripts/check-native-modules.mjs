// Fails the build of a binary when an optional native module has no binary for this platform.
//
// pnpm leaves out an optional dependency whose install script fails, and the install still succeeds. odbc publishes no
// binary: its install script downloads the one of the platform, or compiles it when there is none (linux arm64). When
// that fails, the pkg asset pattern of odbc matches nothing, pkg says nothing, and the binary only fails at runtime with
// "ODBC library not available".
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Optional native modules installed with node-pre-gyp: their binary is where node-pre-gyp finds it at runtime
const NODE_PRE_GYP_MODULES = ['odbc'];

const missing = NODE_PRE_GYP_MODULES.filter(name => {
  try {
    const nodePreGyp = require('@mapbox/node-pre-gyp');
    return !fs.existsSync(nodePreGyp.find(require.resolve(`${name}/package.json`)));
  } catch {
    // Not installed, or its node-pre-gyp neither
    return true;
  }
});
if (missing.length > 0) {
  console.error(
    `Native modules without a binary for this platform (see their install script in the pnpm install output): ${missing.join(', ')}`
  );
  process.exit(1);
}
console.info(`Native modules found: ${NODE_PRE_GYP_MODULES.join(', ')}`);
