import type { TransformerManifest } from '../../../../shared/model/connector/transformer-manifest.model';

import { influxDBOutputAttributes, influxDBOutputEnablingConditions } from '../../influxdb-output';
import { fileInputAttribute } from '../file-input';

/** Writes each row of a CSV or JSON file as a point in InfluxDB, its tags and values read from fields of the rows */
const manifest: TransformerManifest = {
  id: 'file-to-influxdb',
  inputType: 'file',
  outputType: 'influxdb',
  settings: {
    type: 'object',
    key: 'options',
    translationKey: 'configuration.oibus.manifest.transformers.options',
    attributes: [fileInputAttribute, ...influxDBOutputAttributes],
    enablingConditions: influxDBOutputEnablingConditions,
    validators: [],
    displayProperties: { visible: true, wrapInBox: false }
  }
};

export default manifest;
