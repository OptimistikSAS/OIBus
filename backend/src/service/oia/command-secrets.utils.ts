import { isDeepStrictEqual } from 'node:util';

import type { OIBusCommand } from '../../model/oianalytics-command.model';
import type { CustomTransformer, Transformer } from '../../model/transformer.model';
import { filterTransformerOptions } from '../transformer-options.utils';

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The content of a command without the secret options of its transformers, once it is no longer to be executed: unlike the
 * secrets of the connectors, OIAnalytics does not encrypt them with the public key of OIBus. `null` when it has none. All
 * the options of a transformer which no longer exists are removed, as the secret ones are not known.
 */
export const withoutCommandSecrets = (command: OIBusCommand, transformers: Array<Transformer>): JsonRecord | null => {
  const content = 'commandContent' in command ? (command.commandContent as unknown) : null;
  if (!isRecord(content)) return null;

  const filterOptions = (transformerId: string, options: JsonRecord): JsonRecord => {
    const transformer = transformers.find(element => element.id === transformerId);
    return transformer ? filterTransformerOptions(transformer, options) : {};
  };
  const filter = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(filter);
    if (!isRecord(value)) return value;
    const filtered = Object.fromEntries(Object.entries(value).map(([key, element]) => [key, filter(element)]));
    return typeof value.transformerId === 'string' && isRecord(value.options)
      ? { ...filtered, options: filterOptions(value.transformerId, value.options) }
      : filtered;
  };

  let filtered = filter(content) as JsonRecord;
  if (command.type === 'test-transformer' && isRecord(content.options)) {
    filtered = { ...filtered, options: filterOptions(command.transformerId, content.options) };
  } else if (command.type === 'test-custom-transformer') {
    const { command: transformer, testRequest } = command.commandContent;
    filtered = {
      ...filtered,
      testRequest: {
        ...testRequest,
        options: filterTransformerOptions(transformer as unknown as CustomTransformer, (testRequest.options ?? {}) as JsonRecord)
      }
    };
  }
  return isDeepStrictEqual(filtered, content) ? null : filtered;
};
