import { Body, Controller, Get, Hidden, Path, Post, Request, Route } from '@tsoa/runtime';

import type { SouthConnectorItemTestResult } from '../../../../shared/model/api/south-connector.model';
import type { CustomTransformerCommandDTO, TransformerTestRequest } from '../../../../shared/model/api/transformer.model';
import type { InputType, TransformerManifest } from '../../../../shared/model/connector/transformer-manifest.model';
import type { TransformerUsage } from '../../../../shared/model/domain/transformer.model';
import type {
  FieldProcessTestCommandDTO,
  FieldProcessTestResultDTO,
  InputTemplate,
  TransformerTestResponse
} from '../../../../shared/model/internal/transformer.model';

import { OIBusTestingError } from '../../../model/types';
import { testFieldOperations } from '../../../service/field-process.utils';
import type TransformerService from '../../../service/transformer.service';
import type { CustomExpressRequest } from '../../express';

@Route('/internal/api/transformers')
@Hidden()
/**
 * @class TransformerInternalController
 * @description Endpoints the web UI uses for the transformers: an internal API, changing without notice
 */
export class TransformerInternalController extends Controller {
  /**
   * Retrieves a list of all available transformer types
   * @summary List all transformer types
   * @returns {Promise<Array<{ id: string; inputType: string; outputType: string }>>} Array of transformer type objects
   */
  @Get('/types')
  listManifest(@Request() request: CustomExpressRequest): Array<{ id: string; inputType: string; outputType: string }> {
    const transformerService = request.services.transformerService as TransformerService;
    return transformerService.listManifest().map(manifest => ({
      id: manifest.id,
      inputType: manifest.inputType,
      outputType: manifest.outputType
    }));
  }

  /**
   * Retrieves a specific transformer manifest by its type
   * @summary Get transformer manifest
   * @returns {Promise<TransformerManifest>} The transformer manifest
   */
  @Get('/manifests/{type}')
  getManifest(@Path() type: string, @Request() request: CustomExpressRequest): TransformerManifest {
    const transformerService = request.services.transformerService as TransformerService;
    return transformerService.getManifest(type);
  }

  /**
   * Retrieves what uses the transformers: the norths and history queries transforming their data with them
   * @summary List the usages of the transformers
   * @returns {Array<TransformerUsage>} The usages, by transformer, north or history query
   */
  @Get('/usages')
  findAllUsages(@Request() request: CustomExpressRequest): Array<TransformerUsage> {
    const transformerService = request.services.transformerService;
    return transformerService.findAllUsages();
  }

  /**
   * Runs a custom transformer against the provided input data and returns the transformed output.
   * Use this endpoint to validate transformer logic before saving it.
   * @summary Test a custom transformer
   * @returns {Promise<TransformerTestResponse>} The transformation output and execution metadata
   */
  @Post('/test')
  async test(
    @Body() command: { transformer: CustomTransformerCommandDTO; testRequest: TransformerTestRequest },
    @Request() request: CustomExpressRequest
  ): Promise<TransformerTestResponse> {
    const transformerService = request.services.transformerService;
    try {
      return await transformerService.test(command.transformer, command.testRequest);
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Applies the operations of a field process (of a transformer setting, or of a configuration workflow) to values - e.g.
   * the first ones of the field - telling why an operation fails on a value. Nothing is saved.
   * @summary Test a field process
   * @returns {Array<FieldProcessTestResultDTO>} Each value, processed
   */
  @Post('/test/field-process')
  testFieldProcess(@Body() command: FieldProcessTestCommandDTO): Array<FieldProcessTestResultDTO> {
    return testFieldOperations(command.operations, command.values);
  }

  /**
   * Runs a configured transformer (standard or custom, by id) with the given options against the
   * provided input data, returning both the wrapped input and the transformed output. Used to test a
   * north/history transformer with its configured options.
   * @summary Test a transformer with input data
   * @returns {Promise<SouthConnectorItemTestResult>} The wrapped input and transformed output
   */
  @Post('/{transformerId}/test')
  async testTransformer(
    @Path() transformerId: string,
    @Body() testRequest: TransformerTestRequest,
    @Request() request: CustomExpressRequest
  ): Promise<SouthConnectorItemTestResult> {
    const transformerService = request.services.transformerService;
    try {
      return await transformerService.testTransformer(
        transformerId,
        (testRequest.options as Record<string, unknown>) || {},
        testRequest.inputData,
        testRequest.retrieveSecretsFromTransformer
      );
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Returns a sample input payload for the given input type, useful as a starting point when writing or testing a custom transformer.
   * @summary Get input template for a transformer input type
   * @returns {Promise<InputTemplate>} A template object with sample data for the requested input type
   */
  @Get('/template/{inputType}')
  getInputTemplate(@Path() inputType: InputType, @Request() request: CustomExpressRequest): InputTemplate {
    const transformerService = request.services.transformerService;
    return transformerService.generateTemplate(inputType);
  }
}
