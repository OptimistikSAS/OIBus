import multer from 'multer';

/**
 * The largest file accepted by the endpoints that receive files (the content endpoint, the imports of items, configurations
 * and certificates): 1 GiB. It stops a client from filling the disk with a single request; a file larger than that is
 * better sent another way (a folder scanned by OIBus, an FTP or SFTP server...).
 */
export const MAX_UPLOAD_FILE_SIZE = 1024 * 1024 * 1024;

/**
 * The multer middleware of the endpoints that receive files. Each file is written in `folder` under a random name, so that
 * two uploads of the same name never share a file (the name sent by the client stays in `originalname`). A file larger
 * than `maxFileSize` aborts the request with a `MulterError` `LIMIT_FILE_SIZE`, and what was written of it is removed.
 */
export const createUploadMiddleware = (folder: string, maxFileSize = MAX_UPLOAD_FILE_SIZE): multer.Multer =>
  multer({
    // Without a filename function, multer names each file with 16 random bytes
    storage: multer.diskStorage({ destination: folder }),
    limits: { fieldNameSize: 255, fileSize: maxFileSize }
  });
