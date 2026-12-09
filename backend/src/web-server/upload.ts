import fs from 'node:fs/promises';

import type express from 'express';
import multer from 'multer';

/**
 * The largest file accepted by the endpoints that receive files (the content endpoint, the imports of items, configurations
 * and certificates): 1 GiB. It stops a client from filling the disk with a single request; a file larger than that is
 * better sent another way (a folder scanned by OIBus, an FTP or SFTP server...).
 */
export const MAX_UPLOAD_FILE_SIZE = 1024 * 1024 * 1024;

/**
 * What a multipart request may hold besides its file: the boundaries and the headers of its parts (the name of the file
 * included). A request announcing more than the file limit plus this can only hold a file over the limit.
 */
const MULTIPART_OVERHEAD = 1024 * 1024;

export const fileTooLargeMessage = (maxFileSize: number): string => `The file is larger than the limit of ${maxFileSize} bytes`;

/**
 * The multer middleware of the endpoints that receive files. Each file is written in `folder` under a random name, so that
 * two uploads of the same name never share a file (the name sent by the client stays in `originalname`). A file larger
 * than `maxFileSize` aborts the request with a `MulterError` `LIMIT_FILE_SIZE`, and what was written of it is removed.
 */
export const createUploadMiddleware = (folder: string, maxFileSize: number): multer.Multer =>
  multer({
    // Without a filename function, multer names each file with 16 random bytes
    storage: multer.diskStorage({
      // Created for each upload rather than once, in case the folder is removed while OIBus runs
      destination: (_req, _file, cb) => {
        fs.mkdir(folder, { recursive: true }).then(
          () => cb(null, folder),
          (error: Error) => cb(error, folder)
        );
      }
    }),
    limits: { fieldNameSize: 255, fileSize: maxFileSize }
  });

/**
 * Rejects (413) a request whose announced length can only hold a file larger than `maxFileSize`, before its body is read.
 * Multer only rejects the file once the limit is reached, and reads the rest of the request before answering. A request
 * without a length (chunked) is left to multer.
 */
export const rejectOversizedUpload =
  (maxFileSize: number): express.RequestHandler =>
  (req, res, next) => {
    const contentLength = Number(req.headers['content-length']);
    if (contentLength > maxFileSize + MULTIPART_OVERHEAD) {
      // The body is not read: close the connection once answered rather than reading it
      res.set('Connection', 'close');
      res.status(413).json({ message: fileTooLargeMessage(maxFileSize) });
      return;
    }
    next();
  };
