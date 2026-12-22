import type { OIBusObjectAttribute } from '../../../shared/model/connector/form.model';

import type { CustomTransformer } from '../../model/transformer.model';
import testData from './test-data';

/** The manifest of a custom transformer with a secret option, "token" */
export const SECRET_OPTION_MANIFEST: OIBusObjectAttribute = {
  ...(testData.transformers.list[0] as CustomTransformer).customManifest,
  attributes: [
    {
      type: 'secret',
      key: 'token',
      translationKey: 'Token',
      validators: [],
      displayProperties: { row: 0, columns: 4, displayInViewMode: false }
    }
  ]
};

/** The first custom transformer of the test data, with a secret option */
export const SECRET_OPTION_TRANSFORMER: CustomTransformer = {
  ...(testData.transformers.list[0] as CustomTransformer),
  customManifest: SECRET_OPTION_MANIFEST
};
