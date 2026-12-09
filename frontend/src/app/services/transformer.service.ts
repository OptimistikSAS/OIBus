import { HttpClient } from '@angular/common/http';
import { inject, Service } from '@angular/core';

import { BehaviorSubject, Observable, shareReplay } from 'rxjs';
import { switchMap, tap } from 'rxjs/operators';

import { SouthConnectorItemTestResult } from '@oibus/shared/api/south-connector.model';
import { CustomTransformerCommandDTO, TransformerDTO, TransformerTestRequest } from '@oibus/shared/api/transformer.model';
import { TransformerUsage } from '@oibus/shared/domain/transformer.model';
import {
  FieldProcessTestCommandDTO,
  FieldProcessTestResultDTO,
  InputTemplate,
  TransformerTestResponse
} from '@oibus/shared/internal/transformer.model';

/**
 * Service used to interact with the backend for CRUD operations on Transformers
 */
@Service()
export class TransformerService {
  private readonly http = inject(HttpClient);

  private readonly listTrigger$ = new BehaviorSubject<void>(undefined);
  private readonly list$ = this.listTrigger$.pipe(
    switchMap(() => this.http.get<Array<TransformerDTO>>(`/api/transformers/list`)),
    shareReplay(1)
  );

  /**
   * Get the transformers
   */
  list(): Observable<Array<TransformerDTO>> {
    return this.list$;
  }

  /**
   * What uses the transformers: the norths and the history queries
   */
  listUsages(): Observable<Array<TransformerUsage>> {
    return this.http.get<Array<TransformerUsage>>(`/internal/api/transformers/usages`);
  }

  /**
   * Get one transformer
   * @param transformerId - the ID of the transformer
   */
  findById(transformerId: string): Observable<TransformerDTO> {
    return this.http.get<TransformerDTO>(`/api/transformers/${transformerId}`);
  }

  /**
   * Create a new transformer
   * @param command - the new transformer
   */
  create(command: CustomTransformerCommandDTO): Observable<TransformerDTO> {
    return this.http.post<TransformerDTO>(`/api/transformers`, command).pipe(tap(() => this.listTrigger$.next()));
  }

  /**
   * Update the selected transformer
   * @param transformerId - the ID of the transformer
   * @param command - the new values of the selected transformer
   */
  update(transformerId: string, command: CustomTransformerCommandDTO) {
    return this.http.put<void>(`/api/transformers/${transformerId}`, command).pipe(tap(() => this.listTrigger$.next()));
  }

  /**
   * Delete the selected transformer
   * @param transformerId - the ID of the transformer to delete
   */
  delete(transformerId: string) {
    return this.http.delete<void>(`/api/transformers/${transformerId}`).pipe(tap(() => this.listTrigger$.next()));
  }

  /**
   * Test a custom transformer with input data
   * @param command - the transformer command to test
   * @param testRequest - the test request with input data and options
   */
  test(command: CustomTransformerCommandDTO, testRequest: TransformerTestRequest): Observable<TransformerTestResponse> {
    return this.http.post<TransformerTestResponse>(`/internal/api/transformers/test`, { transformer: command, testRequest });
  }

  /**
   * Test a configured transformer (standard or custom, by id) with its options against pasted input.
   * @param transformerId - the catalog id of the transformer to run
   * @param testRequest - the input data and the transformer options
   */
  testTransformer(transformerId: string, testRequest: TransformerTestRequest): Observable<SouthConnectorItemTestResult> {
    return this.http.post<SouthConnectorItemTestResult>(`/internal/api/transformers/${transformerId}/test`, testRequest);
  }

  /**
   * Apply the operations of a field process (of a transformer setting, or of a configuration workflow) to values - each value
   * comes back processed, or with why an operation failed on it
   */
  testFieldProcess(command: FieldProcessTestCommandDTO): Observable<Array<FieldProcessTestResultDTO>> {
    return this.http.post<Array<FieldProcessTestResultDTO>>('/internal/api/transformers/test/field-process', command);
  }

  /**
   * Get input template for a specific input type
   * @param inputType - the input type to get template for
   */
  getInputTemplate(inputType: string): Observable<InputTemplate> {
    return this.http.get<InputTemplate>(`/internal/api/transformers/template/${inputType}`);
  }
}
