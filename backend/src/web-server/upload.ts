import fs from 'node:fs/promises';

import type express from 'express';
import multer from 'multer';

/** One MiB, the unit of the size limits of the content endpoints in the engine settings */
export const MEBIBYTE = 1024 * 1024;

/**
 * The largest file accepted by the endpoints that receive files (the imports of items, configurations and certificates):
 * 1 GiB. It stops a client from filling the disk with a single request; a file larger than that is better sent another
 * way (a folder scanned by OIBus, an FTP or SFTP server...). The content endpoint has its own limit, set in the engine
 * settings (see `rejectOversizedUpload`).
 */
export const MAX_UPLOAD_FILE_SIZE = 1024 * MEBIBYTE;

/**
 * What a multipart request may hold besides its file: the boundaries and the headers of its parts (the name of the file
 * included). A request announcing more than the file limit plus this can only hold a file over the limit.
 */
const MULTIPART_OVERHEAD = MEBIBYTE;

export const fileTooLargeMessage = (maxFileSize: number): string => `The file is larger than the limit of ${maxFileSize} bytes`;

/**
 * The largest file accepted for the request, in bytes: the one recorded by `rejectOversizedUpload` for the endpoints with
 * their own limit, `MAX_UPLOAD_FILE_SIZE` otherwise.
 */
export const uploadLimitOf = (res: express.Response): number =>
  (res.locals.maxUploadFileSize as number | undefined) ?? MAX_UPLOAD_FILE_SIZE;

/**
 * The multer middleware of the endpoints that receive files. Each file is written in `folder` under a random name, so that
 * two uploads of the same name never share a file (the name sent by the client stays in `originalname`). A file larger
 * than the limit of the request (see `uploadLimitOf`) aborts the request with a `MulterError` `LIMIT_FILE_SIZE`, and what
 * was written of it is removed.
 *
 * The routes take the middleware they use from this one when they are registered: the multer instance applying the limit
 * is built for each request, the limit of the content endpoint changing without restarting the web server.
 */
export const createUploadMiddleware = (folder: string): multer.Multer => {
  // Without a filename function, multer names each file with 16 random bytes
  const storage = multer.diskStorage({
    // Created for each upload rather than once, in case the folder is removed while OIBus runs
    destination: (_req, _file, cb) => {
      fs.mkdir(folder, { recursive: true }).then(
        () => cb(null, folder),
        (error: Error) => cb(error, folder)
      );
    }
  });
  const forRequest =
    (middleware: (upload: multer.Multer) => express.RequestHandler): express.RequestHandler =>
    (req, res, next) =>
      middleware(multer({ storage, limits: { fieldNameSize: 255, fileSize: uploadLimitOf(res) } }))(req, res, next);
  return {
    single: fieldName => forRequest(upload => upload.single(fieldName)),
    array: (fieldName, maxCount) => forRequest(upload => upload.array(fieldName, maxCount)),
    fields: fields => forRequest(upload => upload.fields(fields)),
    any: () => forRequest(upload => upload.any()),
    none: () => forRequest(upload => upload.none())
  };
};

/**
 * Sets the largest file accepted for the request to `getMaxFileSize()` (in bytes, read for each request), and rejects
 * (413) a request whose announced length can only hold a larger file, before its body is read. Multer only rejects the
 * file once the limit is reached, and reads the rest of the request before answering. A request without a length
 * (chunked) is left to multer.
 */
export const rejectOversizedUpload =
  (getMaxFileSize: () => number): express.RequestHandler =>
  (req, res, next) => {
    const maxFileSize = getMaxFileSize();
    res.locals.maxUploadFileSize = maxFileSize;
    const contentLength = Number(req.headers['content-length']);
    if (contentLength > maxFileSize + MULTIPART_OVERHEAD) {
      // The body is not read: close the connection once answered rather than reading it
      res.set('Connection', 'close');
      res.status(413).json({ message: fileTooLargeMessage(maxFileSize) });
      return;
    }
    next();
  };
