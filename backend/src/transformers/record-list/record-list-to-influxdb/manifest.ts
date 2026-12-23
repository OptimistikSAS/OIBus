import type { TransformerManifest } from '../../../../shared/model/connector/transformer-manifest.model';

import { influxDBOutputAttributes, influxDBOutputEnablingConditions } from '../../influxdb-output';

/** Writes each record as a point in InfluxDB, its tags and values read from fields of the records */
const manifest: TransformerManifest = {
  id: 'record-list-to-influxdb',
  inputType: 'record-list',
  outputType: 'influxdb',
  settings: {
    type: 'object',
    key: 'options',
    translationKey: 'configuration.oibus.manifest.transformers.options',
    attributes: influxDBOutputAttributes,
    enablingConditions: influxDBOutputEnablingConditions,
    validators: [],
    displayProperties: { visible: true, wrapInBox: false }
  }
};

export default manifest;
