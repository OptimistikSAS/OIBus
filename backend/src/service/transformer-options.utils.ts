import type { OIBusAttribute, OIBusObjectAttribute } from '../../shared/model/connector/form.model';

import type { Transformer } from '../model/transformer.model';
import { encryptionService } from './encryption.service';

/** A transformer of a North connector or of a history query, with its options */
export interface ConfiguredTransformer {
  id: string;
  transformer: Transformer;
  options: Record<string, unknown>;
}

/** Whether the options of a manifest hold a secret (the password of a proxy is one), at any level */
const holdsSecret = (attribute: OIBusAttribute): boolean => {
  switch (attribute.type) {
    case 'secret':
    case 'proxy':
      return true;
    case 'array':
      return holdsSecret(attribute.rootAttribute);
    case 'object':
      // The manifest of a custom transformer is not validated: it may have no attributes
      return (attribute.attributes ?? []).some(holdsSecret);
    default:
      return false;
  }
};

/**
 * The manifest of the options of a transformer, when some are secret: null otherwise. Only the ones of a custom transformer
 * can be: its manifest is written by the user, and no standard transformer has a secret option (see the tests).
 */
const getSecretOptionsManifest = (transformer: Transformer): OIBusObjectAttribute | null =>
  transformer.type === 'custom' && transformer.customManifest && holdsSecret(transformer.customManifest)
    ? transformer.customManifest
    : null;

/** Whether some options of a transformer are secret */
export const hasSecretOptions = (transformer: Transformer): boolean => getSecretOptionsManifest(transformer) !== null;

/**
 * The options of a transformer to save, with their secrets encrypted. One left empty keeps the one of `saved`, when it is the
 * same transformer (see `EncryptionService.encryptConnectorSecrets`).
 */
export const encryptTransformerOptions = (
  transformer: Transformer,
  options: Record<string, unknown>,
  saved: ConfiguredTransformer | null | undefined
): Record<string, unknown> => {
  const manifest = getSecretOptionsManifest(transformer);
  return manifest
    ? encryptionService.encryptConnectorSecrets(options ?? {}, saved?.transformer.id === transformer.id ? saved.options : null, manifest)
    : options;
};

/** The options of a saved transformer to run it with, with their secrets decrypted */
export const decryptTransformerOptions = (transformer: Transformer, options: Record<string, unknown>): Record<string, unknown> => {
  const manifest = getSecretOptionsManifest(transformer);
  return manifest ? encryptionService.decryptConnectorSecrets(options ?? {}, manifest) : options;
};

/** The options of a saved transformer to show, export or record in the audit log, without their secrets */
export const filterTransformerOptions = (transformer: Transformer, options: Record<string, unknown>): Record<string, unknown> => {
  const manifest = getSecretOptionsManifest(transformer);
  return manifest ? encryptionService.filterSecrets(options ?? {}, manifest) : options;
};

/** A saved transformer without the secrets of its options (see `filterTransformerOptions`) */
export const withoutSecretOptions = <T extends Omit<ConfiguredTransformer, 'id'>>(configured: T): T => ({
  ...configured,
  options: filterTransformerOptions(configured.transformer, configured.options)
});

/**
 * The saved transformer a transformer to save comes from: the one with its id, or the one it is a copy of, the web UI naming
 * the transformers of a duplicated connector or history query `temp_<id>`.
 */
export const findSavedTransformer = <T extends ConfiguredTransformer>(
  saved: Array<T> | null | undefined,
  id: string | null | undefined
): T | null => (id && saved?.find(element => element.id === id.replace(/^temp_/, ''))) || null;
