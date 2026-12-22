import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isApiPath, isContentEndpoint, isDocumentationPath, isPublicApiPath, isSamePath, requiresAuthentication } from './paths';

describe('paths', () => {
  /** Tells which of the paths match, each one in the case given, in lower case and in upper case */
  const matching = (matches: (path: string) => boolean, paths: Array<string>) =>
    paths.filter(path => {
      const results = [path, path.toLowerCase(), path.toUpperCase()].map(matches);
      assert.strictEqual(new Set(results).size, 1, path);
      return results[0];
    });

  it('should recognize the public and internal APIs whatever the case of the path', () => {
    const paths = ['/Api/engine', '/Internal/Api/users', '/apis', '/internal/other', '/', '/web/api/'];
    assert.deepStrictEqual(matching(isApiPath, paths), ['/Api/engine', '/Internal/Api/users']);
    assert.deepStrictEqual(matching(isPublicApiPath, paths), ['/Api/engine']);
  });

  it('should require authentication on both APIs, except for the status', () => {
    assert.deepStrictEqual(
      matching(requiresAuthentication, [
        '/Api/engine',
        '/Internal/Api/users',
        '/Api/status',
        '/Api/Engine/Status',
        '/Api/Engine/Status/x',
        '/'
      ]),
      ['/Api/engine', '/Internal/Api/users', '/Api/Engine/Status/x']
    );
  });

  it('should recognize the content endpoints and the documentation, not the paths which only start the same way', () => {
    assert.deepStrictEqual(matching(isContentEndpoint, ['/Api/Content', '/Api/Content/file', '/Api/contents', '/Internal/Api/content']), [
      '/Api/Content',
      '/Api/Content/file'
    ]);
    assert.deepStrictEqual(matching(isDocumentationPath, ['/Documentation', '/Documentation/guide', '/Documentation-settings']), [
      '/Documentation',
      '/Documentation/guide'
    ]);
  });

  it('should compare a path whatever its case', () => {
    assert.strictEqual(isSamePath('/Api/Engine/Info', '/api/engine/info'), true);
    assert.strictEqual(isSamePath('/api/engine', '/api/engine/info'), false);
  });
});
