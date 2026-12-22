import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';

/**
 * Multipart body of an HTTP request sending a single file, with its content type. The boundary is random so that the
 * content of the file cannot contain it. The file name is escaped as browsers do, since a quote or a line break would
 * otherwise end it.
 */
export const createMultipartFile = (
  filename: string,
  dataStream: AsyncIterable<Buffer>,
  fileContentType = 'application/octet-stream'
): { contentType: string; body: Readable } => {
  const boundary = `OIBusBoundary${randomBytes(16).toString('hex')}`;
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Readable.from(multipartStream(boundary, escapeFilename(filename), dataStream, fileContentType))
  };
};

const escapeFilename = (filename: string): string => filename.replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

async function* multipartStream(boundary: string, filename: string, dataStream: AsyncIterable<Buffer>, fileContentType: string) {
  yield Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${fileContentType}\r\n\r\n`
  );
  for await (const chunk of dataStream) {
    yield chunk;
  }
  yield Buffer.from(`\r\n--${boundary}--\r\n`);
}
