import type { TransformerManifest } from '../../../../shared/model/connector/transformer-manifest.model';

import { sqlOutputAttributes } from '../../sql-output';
import { fileInputAttribute } from '../file-input';

/** Writes each row of a CSV or JSON file in a table of a database, its columns read from fields of the rows */
const manifest: TransformerManifest = {
  id: 'file-to-sql',
  inputType: 'file',
  outputType: 'sql',
  settings: {
    type: 'object',
    key: 'options',
    translationKey: 'configuration.oibus.manifest.transformers.options',
    attributes: [fileInputAttribute, ...sqlOutputAttributes],
    enablingConditions: [],
    validators: [],
    displayProperties: { visible: true, wrapInBox: false }
  }
};

export default manifest;
