import { readFileSync, writeFileSync } from 'node:fs';

// tsoa writes the schemas of every model it meets, those of the hidden controllers of the internal API included: keep
// only the schemas the public endpoints reach, so that the published spec documents the public contract alone.
const SPEC = '../documentation/docs/api/openapi.json';

const spec = JSON.parse(readFileSync(SPEC, 'utf8'));
const schemas = spec.components?.schemas ?? {};

const collectRefs = (node, refs) => {
  if (Array.isArray(node)) {
    node.forEach(child => collectRefs(child, refs));
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') {
        refs.add(value.split('/').pop());
      } else {
        collectRefs(value, refs);
      }
    }
  }
  return refs;
};

const reached = new Set();
const pending = [...collectRefs(spec.paths, new Set())];
while (pending.length > 0) {
  const name = pending.pop();
  if (!reached.has(name)) {
    reached.add(name);
    pending.push(...collectRefs(schemas[name], new Set()));
  }
}

const removed = Object.keys(schemas).filter(name => !reached.has(name));
for (const name of removed) {
  delete schemas[name];
}
// tsoa writes the spec indented with tabs
writeFileSync(SPEC, JSON.stringify(spec, null, '\t'));
console.info(`openapi.json: ${removed.length} schemas of the internal API removed, ${reached.size} kept`);
