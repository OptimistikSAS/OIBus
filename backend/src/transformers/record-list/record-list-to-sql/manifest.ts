import type { TransformerManifest } from '../../../../shared/model/connector/transformer-manifest.model';

import { sqlOutputAttributes } from '../../sql-output';

/** Writes each record in a table of a database, its columns read from fields of the records */
const manifest: TransformerManifest = {
  id: 'record-list-to-sql',
  inputType: 'record-list',
  outputType: 'sql',
  settings: {
    type: 'object',
    key: 'options',
    translationKey: 'configuration.oibus.manifest.transformers.options',
    attributes: sqlOutputAttributes,
    enablingConditions: [],
    validators: [],
    displayProperties: { visible: true, wrapInBox: false }
  }
};

export default manifest;
