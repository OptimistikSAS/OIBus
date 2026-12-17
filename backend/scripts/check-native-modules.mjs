// Fails the build when a native module bundled into the binary has no binary for this platform.
//
// npm ci runs with --ignore-scripts on CI, and the internal:build:lib scripts run the install script of the native
// modules that need one. odbc publishes no binary: its install script downloads (or compiles) it with node-pre-gyp.
// Without it, the pkg asset pattern matches nothing, pkg says nothing, and the binary fails at runtime with
// "Cannot find module '…/odbc.node'".
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const nodePreGyp = require('@mapbox/node-pre-gyp');

// Native modules installed with node-pre-gyp: their binary is where node-pre-gyp finds it at runtime
const NODE_PRE_GYP_MODULES = ['odbc'];

const missing = NODE_PRE_GYP_MODULES.map(name => nodePreGyp.find(require.resolve(`${name}/package.json`))).filter(
  binary => !fs.existsSync(binary)
);
if (missing.length > 0) {
  console.error(`Native modules missing (run their install script): ${missing.join(', ')}`);
  process.exit(1);
}
console.info(`Native modules found: ${NODE_PRE_GYP_MODULES.join(', ')}`);
