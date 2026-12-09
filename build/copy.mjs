// Copies files and folders into a folder, on every platform the binaries are built on (the npm scripts run in cmd.exe on
// Windows, which has no cp).
//
// Usage: node ../build/copy.mjs <source>... <destination folder>
// A source file is copied into the destination folder with its name, the content of a source folder is merged into it.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.length < 2) {
  console.error('Usage: node copy.mjs <source>... <destination folder>');
  process.exit(1);
}
const destination = args.pop();
for (const source of args) {
  const target = fs.statSync(source).isDirectory() ? destination : path.join(destination, path.basename(source));
  fs.cpSync(source, target, { recursive: true });
}
