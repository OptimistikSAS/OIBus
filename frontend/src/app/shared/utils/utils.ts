import { TranslateService } from '@ngx-translate/core';

import { TransformerDTO, TransformerSourceCommandDTO, TransformerSourceDTO } from '@oibus/shared/api/transformer.model';
import { OIBusSouthType } from '@oibus/shared/connector/south-manifest.model';
import { InputType } from '@oibus/shared/connector/transformer-manifest.model';

/**
 * The type of the data a south sends to the norths at runtime: point records (OPC UA, Modbus, OIAnalytics...) and query
 * rows (SQL...) are record lists, the others send files or payloads.
 */
export const getAssociatedInputType = (southType: OIBusSouthType): InputType => {
  switch (southType) {
    case 'ads':
    case 'bacnet':
    case 'ethernet-ip':
    case 'modbus':
    case 'oianalytics':
    case 'opc':
    case 'opcua':
    case 'osisoft-pi':
    case 's7':
    case 'influxdb':
    case 'mongodb':
    case 'mssql':
    case 'mysql':
    case 'odbc':
    case 'oledb':
    case 'oracle':
    case 'postgresql':
    case 'sqlite':
      return 'record-list';
    default:
      return 'file';
  }
};

/**
 * Whether a transformer can be applied to data of `dataType` (`null` when no source is selected yet) sent to a north
 * accepting `northTypes`.
 */
export const isTransformerApplicable = (transformer: TransformerDTO, dataType: InputType | null, northTypes: Array<string>): boolean =>
  northTypes.includes(transformer.outputType) && (!dataType || transformer.inputType === dataType);

export const toSourceCommand = (source: TransformerSourceDTO): TransformerSourceCommandDTO => {
  switch (source.type) {
    case 'south':
      return {
        type: 'south',
        southId: source.south.id,
        groupId: source.group?.id,
        items: source.items.map(item => ({
          id: item.id,
          name: item.name,
          enabled: item.enabled
        }))
      };
    case 'oianalytics-setpoint':
      return source;
    case 'oibus-api':
      return source;
  }
};

/**
 * The name of the copy of a South, North or history query: its name followed by "copy", numbered when another one has it
 * already (names compared as the uniqueness validators do: trimmed, ignoring the case).
 */
export const copyName = (name: string, existingNames: Array<string>, translateService: TranslateService): string => {
  const taken = new Set(existingNames.map(existing => existing.trim().toLowerCase()));
  let copy = translateService.instant('common.copy-name', { name: name.trim() });
  for (let number = 2; taken.has(copy.trim().toLowerCase()); number++) {
    copy = translateService.instant('common.copy-name-numbered', { name: name.trim(), number });
  }
  return copy;
};
