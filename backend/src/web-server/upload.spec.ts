import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import express from 'express';
import multer from 'multer';

import { createUploadMiddleware, MAX_UPLOAD_FILE_SIZE, rejectOversizedUpload } from './upload';

describe('createUploadMiddleware', () => {
  let uploadFolder: string;
  let server: http.Server;
  let url: string;
  let port: number;

  beforeEach(async () => {
    uploadFolder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oibus-upload-spec-')), 'uploads');
    const app = express();
    // A limit of 1 KiB, to test it without sending 1 GiB
    app.post('/upload', createUploadMiddleware(uploadFolder, 1024).single('file'), (req, res) => {
      res.json({ path: req.file!.path, originalname: req.file!.originalname, content: fs.readFileSync(req.file!.path, 'utf8') });
    });
    app.post('/checked', rejectOversizedUpload(1024), (_req, res) => {
      res.json({ checked: true });
    });
    app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ code: err instanceof multer.MulterError ? err.code : null });
    });
    await new Promise<void>(resolve => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    port = (server.address() as AddressInfo).port;
    url = `http://127.0.0.1:${port}/upload`;
  });

  afterEach(async () => {
    await new Promise<void>(resolve => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
    fs.rmSync(path.dirname(uploadFolder), { recursive: true, force: true });
  });

  const upload = async (content: string) => {
    const form = new FormData();
    form.append('file', new Blob([content]), 'data.csv');
    const response = await fetch(url, { method: 'POST', body: form });
    return { status: response.status, body: (await response.json()) as { path: string; originalname: string; content: string } };
  };

  it('should limit the uploads to 1 GiB by default', () => {
    assert.equal(MAX_UPLOAD_FILE_SIZE, 1024 * 1024 * 1024);
  });

  it('should store each upload in its folder under a random name, keeping the name sent by the client', async () => {
    const first = await upload('first upload');
    const second = await upload('second upload');

    for (const [result, content] of [
      [first, 'first upload'],
      [second, 'second upload']
    ] as const) {
      assert.equal(result.status, 200);
      assert.equal(result.body.originalname, 'data.csv');
      assert.equal(result.body.content, content);
      assert.equal(path.dirname(result.body.path), uploadFolder);
      assert.match(path.basename(result.body.path), /^[0-9a-f]{32}$/);
    }
    assert.notEqual(first.body.path, second.body.path);
  });

  it('should create its folder again when it is removed', async () => {
    await upload('first upload');
    fs.rmSync(uploadFolder, { recursive: true, force: true });

    const result = await upload('second upload');

    assert.equal(result.status, 200);
    assert.equal(result.body.content, 'second upload');
  });

  it('should fail the upload when its folder cannot be created', async () => {
    fs.writeFileSync(uploadFolder, 'a file where the folder should be');

    const result = await upload('content');

    assert.deepEqual(result, { status: 500, body: { code: null } });
  });

  it('should reject a file larger than the limit, removing what was written of it', async () => {
    const result = await upload('x'.repeat(1025));

    assert.deepEqual(result, { status: 500, body: { code: 'LIMIT_FILE_SIZE' } });
    assert.deepEqual(fs.readdirSync(uploadFolder), []);
  });

  it('should accept a file of the size of the limit', async () => {
    const result = await upload('x'.repeat(1024));

    assert.equal(result.status, 200);
    assert.equal(result.body.content.length, 1024);
  });

  // The status of a request announcing `contentLength` bytes, without sending any of them
  const checkAnnouncedLength = (contentLength: number) =>
    new Promise<number>((resolve, reject) => {
      const request = http.request({
        host: '127.0.0.1',
        port,
        path: '/checked',
        method: 'POST',
        headers: { 'Content-Length': contentLength }
      });
      request.on('response', response => {
        response.resume();
        request.destroy();
        resolve(response.statusCode!);
      });
      request.on('error', reject);
      request.flushHeaders();
    });

  it('should answer 413 to a request announcing a file larger than the limit, before reading it', async () => {
    assert.equal(await checkAnnouncedLength(1024 + 1024 * 1024 + 1), 413);
  });

  it('should let through a request announcing a file within the limit, with its multipart overhead', async () => {
    const form = new FormData();
    form.append('file', new Blob(['x'.repeat(1024)]), 'data.csv');
    const response = await fetch(`http://127.0.0.1:${port}/checked`, { method: 'POST', body: form });

    assert.deepEqual({ status: response.status, body: await response.json() }, { status: 200, body: { checked: true } });
  });
});
