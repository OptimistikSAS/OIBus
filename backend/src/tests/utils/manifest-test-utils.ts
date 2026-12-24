import type { OIBusAttribute } from '../../../shared/model/connector/form.model';

/**
 * Returns a description of every attribute of a manifest (or of any part of it) having the same label as another one of the
 * same object: the form would show two fields the user cannot tell apart.
 */
export function findDuplicatedLabels(node: unknown, path = ''): Array<string> {
  if (node === null || typeof node !== 'object') {
    return [];
  }
  const { attributes } = node as { attributes?: unknown };
  const labels = Array.isArray(attributes) ? (attributes as Array<OIBusAttribute>) : [];
  const duplicated = labels
    .filter((attribute, index) => labels.findIndex(other => other.translationKey === attribute.translationKey) !== index)
    .map(attribute => `${path}.${attribute.key}: '${attribute.translationKey}'`);
  return [...duplicated, ...Object.entries(node).flatMap(([key, child]) => findDuplicatedLabels(child, `${path}.${key}`))];
}

/**
 * Returns a description of every string-select attribute of a manifest (or of any part of it) whose default value, or a
 * value it warns about, is not one of its selectable values: the form would show an empty select, and the API would reject
 * the default, or the warning would never show.
 */
export function findInvalidSelectDefaults(node: unknown, path = ''): Array<string> {
  if (Array.isArray(node)) {
    return node.flatMap((child, index) => findInvalidSelectDefaults(child, `${path}[${index}]`));
  }
  if (node === null || typeof node !== 'object') {
    return [];
  }
  const attribute = node as { type?: unknown; key?: unknown; defaultValue?: unknown; selectableValues?: unknown; warnedValues?: unknown };
  const selectable = attribute.type === 'string-select' && Array.isArray(attribute.selectableValues) ? attribute.selectableValues : null;
  const values = [
    ...(attribute.defaultValue != null ? [attribute.defaultValue] : []),
    ...(Array.isArray(attribute.warnedValues) ? attribute.warnedValues : [])
  ];
  const invalid = selectable
    ? values
        .filter(value => !selectable.includes(value))
        .map(value => `${path}.${attribute.key}: '${value}' not in ${JSON.stringify(selectable)}`)
    : [];
  return [...invalid, ...Object.entries(node).flatMap(([key, child]) => findInvalidSelectDefaults(child, `${path}.${key}`))];
}
