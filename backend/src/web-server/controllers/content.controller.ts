import fs from 'node:fs/promises';

import { Body, Controller, Post, Query, Request, Route, Security, SuccessResponse, Tags, UploadedFile } from '@tsoa/runtime';

import type { OIBusFileContent } from '../../../shared/model/common/content.model';

import { OIBusValidationError } from '../../model/types';
import { SECURITY_SCHEME } from '../authentication';
import type { CustomExpressRequest } from '../express';

@Route('/api/content')
@Tags('Content')
/**
 * Content endpoints
 * @description Endpoints used to add content into north connectors caches. They are rejected (403) unless the content endpoints
 * are enabled in the web server settings of the engine.
 */
export class ContentController extends Controller {
  /**
   * Uploads a file and adds it to the specified North connector(s) cache.
   * The file will be processed according to the North connector's configuration, and cached under the name sent by the client.
   * A file larger than the limit of the web server settings (`contentEndpoint.maxFileSize`, 1 GiB by default) is rejected (413).
   * @summary Inject a file into North connector cache(s) queue
   * @param northId One or more North connector IDs, comma-separated (e.g. `id1,id2`). The file is queued in every listed connector.
   * @param dataSourceId An arbitrary identifier for the external source pushing the file. Used for tracing and logging.
   */
  @Post('/file')
  @Security(SECURITY_SCHEME, ['push:content'])
  @SuccessResponse(204, 'No Content')
  async addFile(
    @Query() northId: string,
    @Query() dataSourceId: string,
    @UploadedFile() file: Express.Multer.File,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    if (!file || !file.path) {
      throw new OIBusValidationError('Missing file');
    }
    const oIBusService = request.services.oIBusService;
    // The upload is stored under a random name: the Norths cache it under the name sent by the client (when there is one)
    const content: OIBusFileContent = { type: 'file', filePath: file.path, filename: file.originalname || undefined };
    try {
      const normalizedNorthIds = northId.split(',').filter(id => id.trim() !== '');
      for (const id of normalizedNorthIds) {
        await oIBusService.addExternalContent(id, dataSourceId, content);
      }
    } finally {
      // Cleanup: This block runs NO MATTER WHAT (success or failure)
      try {
        await fs.unlink(file.path);
      } catch {
        // catch the error but don't fail the request
      }
    }
  }

  /**
   * Adds any JSON content directly to the specified North connector(s) cache queue.
   * The body can be any valid JSON object or array. It is serialized and wrapped as
   * a file held in memory, allowing external systems to push arbitrary data
   * directly into OIBus for further processing by North connectors. A body larger than the limit of the web server
   * settings (`contentEndpoint.maxContentSize`, 20 MiB by default) is rejected (413).
   * @summary Inject any JSON content into North connector cache(s) queue
   * @param northId One or more North connector IDs, comma-separated (e.g. `id1,id2`). The content is queued in every listed connector.
   * @param dataSourceId An arbitrary identifier for the external source pushing the content. Used for tracing and logging.
   */
  @Post('/content')
  @Security(SECURITY_SCHEME, ['push:content'])
  @SuccessResponse(204, 'No Content')
  async addContent(
    @Query() northId: string,
    @Query() dataSourceId: string,
    @Body() body: Record<string, unknown>,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const oIBusService = request.services.oIBusService;
    const anyContent: OIBusFileContent = { type: 'file', content: JSON.stringify(body) };
    const normalizedNorthIds = northId.split(',').filter(id => id.trim() !== '');
    for (const id of normalizedNorthIds) {
      await oIBusService.addExternalContent(id, dataSourceId, anyContent);
    }
  }
}
