/**
 * What uses an element of the engine (a scan mode, a certificate, a custom transformer), the same way on every page:
 * the souths, norths and history queries, and the engine itself (its web server, its registration).
 */
export const USAGE_CATEGORIES = ['south', 'north', 'history-query', 'engine'] as const;
export type UsageCategory = (typeof USAGE_CATEGORIES)[number];

/** A translated text: its key and parameters */
export interface UsageDetail {
  key: string;
  params?: Record<string, unknown>;
}

/** Something using an element: a south, north, history query or a part of the engine, and what for */
export interface Usage {
  category: UsageCategory;
  /** The name of the south, north, history query, or of the part of the engine */
  name: string;
  /** Its page, for a `routerLink` */
  link: Array<string>;
  /** How it uses the element (e.g. "12 items", "Cache trigger") */
  details: Array<UsageDetail>;
}

/** The usages of an element as a list loads them: null while they are loaded, and whether they could not be */
export interface LoadedUsages {
  usages: ReadonlyArray<Usage> | null;
  unavailable: boolean;
}

/** The pages of the souths, norths and history queries */
export function usageLink(category: Exclude<UsageCategory, 'engine'>, id: string): Array<string> {
  switch (category) {
    case 'south':
      return ['/south', id];
    case 'north':
      return ['/north', id];
    case 'history-query':
      return ['/history-queries', id];
  }
}

/**
 * The usages of each element, by element id, from the rows of the API (one by element, user and purpose): the rows of a
 * same user are merged into one usage, with the details of each row.
 * @param row maps a row of the API to its usage (with its own details)
 */
export function groupUsages<R>(rows: ReadonlyArray<R>, elementId: (row: R) => string, row: (row: R) => Usage): Map<string, Array<Usage>> {
  const usages = new Map<string, Array<Usage>>();
  for (const element of rows) {
    const usage = row(element);
    const elementUsages = usages.get(elementId(element)) ?? [];
    const sameUser = elementUsages.find(
      existing => existing.category === usage.category && existing.link.join('/') === usage.link.join('/') && existing.name === usage.name
    );
    if (sameUser) {
      sameUser.details.push(...usage.details);
    } else {
      elementUsages.push({ ...usage, details: [...usage.details] });
    }
    usages.set(elementId(element), elementUsages);
  }
  return usages;
}

/** How many souths, norths, history queries and parts of the engine use an element, for the categories used */
export function countByCategory(usages: ReadonlyArray<Usage>): Array<{ category: UsageCategory; count: number }> {
  return USAGE_CATEGORIES.map(category => ({ category, count: usages.filter(usage => usage.category === category).length })).filter(
    entry => entry.count > 0
  );
}
