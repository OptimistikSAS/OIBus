import type { Instant } from '../common/types';
import type { FieldOperation, RecordFieldValue } from '../connector/field-process.model';
import type { InputType } from '../connector/transformer-manifest.model';

export interface InputTemplate {
  type: InputType;
  data: string;
  description: string;
}

/**
 * Response from a transformer test run.
 */
export interface TransformerTestResponse {
  /**
   * The serialised transformation output produced by the transformer.
   * @example "{\"topic\":\"sensors/sensor1\",\"payload\":42}"
   */
  output: string;

  /**
   * Execution metadata produced during the test run.
   */
  metadata: {
    /**
     * MIME type of the output content.
     * @example "application/json"
     */
    contentType: string;

    /**
     * File path of the output content, if the transformer produced a file.
     * @example "/tmp/transformer-output-1234.csv"
     */
    contentFile: string;

    /**
     * Size of the output content in bytes.
     * @example 256
     */
    contentSize: number;

    /**
     * Timestamp at which the output was produced.
     * @example "2024-01-01T00:00:00.000Z"
     */
    createdAt: Instant;

    /**
     * Number of data elements in the output (e.g. number of time-value points).
     * @example 1
     */
    numberOfElement: number;
  };
}

/** The values to test the operations of a field process on. */
export interface FieldProcessTestCommandDTO {
  operations: Array<FieldOperation>;
  values: Array<RecordFieldValue>;
}

/** One value tested through the operations of a field process. */
export interface FieldProcessTestResultDTO {
  /** The value tested */
  value: RecordFieldValue;
  /** The processed value - null when an operation failed */
  result: RecordFieldValue;
  /** Why an operation failed on the value, null when none did */
  error: string | null;
}
