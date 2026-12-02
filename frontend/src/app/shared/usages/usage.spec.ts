import { describe, expect, test } from 'vitest';

import { countByCategory, groupUsages, Usage, usageLink } from './usage';

describe('usages', () => {
  test('should link to the souths, norths and history queries', () => {
    expect(usageLink('south', 'id')).toEqual(['/south', 'id']);
    expect(usageLink('north', 'id')).toEqual(['/north', 'id']);
    expect(usageLink('history-query', 'id')).toEqual(['/history-queries', 'id']);
  });

  test('should group the usages by element, merging the rows of a same user', () => {
    const rows = [
      { element: 'a', name: 'South', detail: 'items' },
      { element: 'a', name: 'South', detail: 'groups' },
      { element: 'a', name: 'North', detail: 'cache' },
      { element: 'b', name: 'South', detail: 'items' }
    ];
    const usages = groupUsages(
      rows,
      row => row.element,
      row =>
        ({
          category: row.name === 'South' ? 'south' : 'north',
          name: row.name,
          link: [row.name],
          details: [{ key: row.detail }]
        }) satisfies Usage
    );

    expect(usages.get('a')).toEqual([
      { category: 'south', name: 'South', link: ['South'], details: [{ key: 'items' }, { key: 'groups' }] },
      { category: 'north', name: 'North', link: ['North'], details: [{ key: 'cache' }] }
    ]);
    expect(usages.get('b')).toHaveLength(1);
    expect(countByCategory(usages.get('a')!)).toEqual([
      { category: 'south', count: 1 },
      { category: 'north', count: 1 }
    ]);
  });
});
