import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { afterEach, describe, it, mock } from 'node:test';

import { createMultipartFile } from './utils-multipart';

const readBody = async (body: Readable): Promise<string> => Buffer.concat(await body.toArray()).toString();

describe('Service utils multipart', () => {
  afterEach(() => {
    mock.timers.reset();
  });

  it('should create a body with the file', async () => {
    const { contentType, body } = createMultipartFile('my file_été.csv', Readable.from([Buffer.from('a;b'), Buffer.from('\n1;2')]));

    const boundary = contentType.match(/^multipart\/form-data; boundary=(OIBusBoundary[0-9a-f]{32})$/)![1];
    assert.strictEqual(
      await readBody(body),
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="my file_été.csv"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\na;b\n1;2\r\n--${boundary}--\r\n`
    );
  });

  it('should create a body with the content type of the file', async () => {
    const { body } = createMultipartFile('file.json', Readable.from([Buffer.from('{}')]), 'application/json');

    assert.ok((await readBody(body)).includes('; filename="file.json"\r\nContent-Type: application/json\r\n\r\n{}\r\n'));
  });

  it('should escape the quotes and the line breaks of the file name', async () => {
    const { body } = createMultipartFile('a"; name="other"\r\nX-Header: 1.csv', Readable.from([Buffer.from('data')]));

    const headers = (await readBody(body)).split('\r\n\r\n')[0].split('\r\n').slice(1);
    assert.deepStrictEqual(headers, [
      'Content-Disposition: form-data; name="file"; filename="a%22; name=%22other%22%0D%0AX-Header: 1.csv"',
      'Content-Type: application/octet-stream'
    ]);
  });

  it('should use another boundary for each file, even at the same time', () => {
    mock.timers.enable({ apis: ['Date'], now: 0 });
    const contentTypes = Array.from({ length: 10 }, () => createMultipartFile('file.csv', Readable.from([])).contentType);

    assert.strictEqual(new Set(contentTypes).size, 10);
  });
});
