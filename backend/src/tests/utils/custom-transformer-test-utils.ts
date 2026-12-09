import { createRequire } from 'node:module';
import vm from 'node:vm';

import ts from 'typescript';

const nodeRequire = createRequire(__filename);

// The libraries the sandbox exposes to custom transformers
const SANDBOX_MODULES: Record<string, () => unknown> = {
  luxon: () => nodeRequire('luxon'),
  'jsonpath-plus': () => nodeRequire('jsonpath-plus'),
  papaparse: () => nodeRequire('papaparse')
};

/**
 * Runs the code of a custom `transformers` table row as the sandbox does: transpiled when in TypeScript, called with
 * (content, source, filename, options), and its data serialized to JSON. Returns the parsed data.
 *
 * It runs in a node:vm context instead of the isolated-vm sandbox: an isolated-vm isolate created in a spec process
 * can make it abort at exit (`environment != nullptr` assertion), even when every test passed.
 */
export async function runCustomTransformerRow(row: Record<string, string | number>, content: unknown, options: object): Promise<unknown> {
  const customCode = String(row.custom_code);
  const code =
    row.language === 'typescript'
      ? ts.transpileModule(customCode, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
      : customCode;
  const module: { exports: Record<string, unknown> } = { exports: {} };
  const sandboxRequire = (name: string) => {
    if (!SANDBOX_MODULES[name]) throw new Error(`Module "${name}" is not allowed.`);
    return SANDBOX_MODULES[name]();
  };
  vm.runInNewContext(code, { module, exports: module.exports, require: sandboxRequire, console });
  const transform = module.exports.default as (
    content: string,
    source: object,
    filename: string,
    options: object
  ) => Promise<{ data: unknown }>;
  const result = await transform(JSON.stringify(content), { source: 'test' }, 'content.json', options);
  return JSON.parse(JSON.stringify(result.data));
}
