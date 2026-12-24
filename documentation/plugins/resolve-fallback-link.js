import fs from 'node:fs';
import path from 'node:path';

const DOCS_FOLDER = 'docs';

/**
 * Resolve the relative links Docusaurus cannot (`onBrokenMarkdownLinks` hook).
 *
 * A page which is not translated is shown in English in the other languages. Docusaurus then looks for the pages it links to next to
 * the English file, and does not find those which are translated: a link such as `./transformers.mdx` is reported as broken. The
 * addresses follow the files, so the link is built from the path of the English file. The locale is added by Docusaurus.
 */
export default function resolveFallbackLink({ sourceFilePath, url }) {
  const [file, anchor] = url.split('#');
  const siteFolder = process.cwd();
  const target = path.resolve(siteFolder, path.dirname(sourceFilePath), file);
  const relative = path.relative(path.join(siteFolder, DOCS_FOLDER), target);
  if (relative.startsWith('..') || !fs.existsSync(target)) {
    throw new Error(`The link ${url} of ${sourceFilePath} leads to no page`);
  }
  const page = relative
    .split(path.sep)
    .join('/')
    .replace(/\.mdx?$/, '')
    .replace(/(^|\/)index$/, '$1');
  return `/docs/${page}${anchor ? `#${anchor}` : ''}`;
}
