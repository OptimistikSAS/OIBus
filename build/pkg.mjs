// Builds a binary with @yao-pkg/pkg, leaving out the native modules built for other platforms.
//
// Usage, from backend/ or launcher/: node ../build/pkg.mjs <pkg arguments>, with one --target nodeXX-<os>-<arch>
// and no --config: the configuration is the pkg field of the project's package.json.
//
// pkg bundles every file a dependency publishes, so the prebuilt binaries of all the platforms a package supports
// (argon2, better-sqlite3, isolated-vm, oracledb, …) would end up in each binary. This script adds to pkg.ignore the
// .node files whose path names another platform, CPU, C library or Node.js ABI than the target's. The other .node files
// (a binary compiled on the build machine, a name this script does not recognize) are kept.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// pkg target names of the operating systems, as Node.js names them (process.platform)
const PLATFORMS = { macos: 'darwin', linux: 'linux', win: 'win32' };
// Node.js names of the platforms and CPUs found in prebuilt binary paths. The longest names come first, so that
// linuxmusl is not read as linux, nor arm64 as arm
const PLATFORM_NAMES = ['linuxmusl', 'linux', 'darwin', 'win32', 'freebsd', 'openbsd', 'android', 'sunos', 'aix'];
const ARCH_NAMES = ['arm64', 'arm', 'x64', 'ia32', 'ppc64', 's390x', 'riscv64', 'loong64'];
// <platform>-<arch> as a whole path segment or name part: prebuilds/linux-x64/…, darwin-arm64.node,
// oracledb-26.1.0-win32-x64.node
const PLATFORM_ARCH = new RegExp(`(?:^|[/-])(${PLATFORM_NAMES.join('|')})-(${ARCH_NAMES.join('|')})(?=[/.]|$)`);
// node-gyp-build names its binaries with the Node.js ABI (isolated-vm.abi147.node) and the C library (.glibc, .musl)
const ABI = /\.abi(\d+)\./;
const LIBC = /\.(glibc|musl)\.node$/;

const args = process.argv.slice(2);
if (args.includes('--config') || args.includes('-c')) {
  throw new Error('build/pkg.mjs gives pkg its configuration: remove --config');
}
const targetIndex = args.findIndex(arg => arg === '--target' || arg === '-t');
const target = targetIndex === -1 ? undefined : args[targetIndex + 1];
const [, nodeMajor, os, arch] = /^node(\d+)-(macos|linux|win)-(x64|arm64)$/.exec(target ?? '') ?? [];
if (!nodeMajor) {
  throw new Error(`build/pkg.mjs needs one --target nodeXX-<macos|linux|win>-<x64|arm64>, got ${target}`);
}
const platform = PLATFORMS[os];
// The ABI of the target is the one of the Node.js running the build when they share a major version (the build runs
// on the version of the engines field); otherwise the binaries of every ABI are kept
const abi = process.versions.node.split('.')[0] === nodeMajor ? process.versions.modules : undefined;

/** Whether a .node file, by its path relative to node_modules, is built for another target than the binary's. */
const isForAnotherTarget = file => {
  const platformArch = PLATFORM_ARCH.exec(file);
  if (platformArch) {
    // The Linux binaries of pkg link to glibc: binaries built for musl (Alpine) never load
    if (platformArch[1] !== platform || platformArch[2] !== arch) return true;
  }
  const fileAbi = ABI.exec(file);
  if (fileAbi && abi && fileAbi[1] !== abi) return true;
  const libc = LIBC.exec(file);
  return Boolean(libc && platform === 'linux' && libc[1] === 'musl');
};

const listNativeFiles = (folder, relativeFolder = '') =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const relativePath = relativeFolder ? `${relativeFolder}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return listNativeFiles(path.join(folder, entry.name), relativePath);
    return entry.isFile() && entry.name.endsWith('.node') ? [relativePath] : [];
  });

const otherTargetFiles = listNativeFiles(path.resolve('node_modules')).filter(isForAnotherTarget);
// Characters picomatch reads as glob syntax (extglobs such as @(…) or +(…) all need a parenthesis)
const unsafe = otherTargetFiles.find(file => /[*?[\]{}()!\\]/.test(file));
if (unsafe) {
  throw new Error(`build/pkg.mjs cannot write a glob pattern matching only ${unsafe}`);
}

// pkg resolves the assets and scripts of a configuration file from its folder: write it next to package.json
const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8'));
packageJson.pkg.ignore = [...(packageJson.pkg.ignore ?? []), ...otherTargetFiles.map(file => `**/node_modules/${file}`)];
const configPath = path.resolve('pkg-build-config.json');
fs.writeFileSync(configPath, JSON.stringify(packageJson, null, 2));
console.info(`build/pkg.mjs: leaving out ${otherTargetFiles.length} native files built for other targets than ${target}`);

const { exec } = createRequire(path.resolve('package.json'))('@yao-pkg/pkg');
try {
  await exec([...args, '--config', configPath]);
} finally {
  fs.rmSync(configPath, { force: true });
}
