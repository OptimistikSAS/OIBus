import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { AuditLog } from '../model/audit.model';
import type AuditRepository from '../repository/config/audit.repository';
import AuditService, { redactAuditSnapshots } from './audit.service';
import { runInRequestContext } from './request-context';

let auditRepository: {
  record: ReturnType<typeof mock.fn>;
  search: ReturnType<typeof mock.fn>;
  findByEntity: ReturnType<typeof mock.fn>;
  findEntityReference: ReturnType<typeof mock.fn>;
};
let service: AuditService;

describe('Audit Service', () => {
  beforeEach(() => {
    auditRepository = {
      record: mock.fn(),
      search: mock.fn(),
      findByEntity: mock.fn(),
      findEntityReference: mock.fn(() => null)
    };
    service = new AuditService(auditRepository as unknown as AuditRepository);
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should record an audit log and strip bookkeeping fields from both entities', () => {
    const previousEntity = {
      id: 'id1',
      createdAt: '2020-01-01T00:00:00.000Z',
      createdBy: 'user1',
      updatedAt: '2020-01-02T00:00:00.000Z',
      updatedBy: 'user1',
      name: 'old name',
      port: 502
    };
    const newEntity = {
      id: 'id1',
      createdAt: '2020-01-01T00:00:00.000Z',
      createdBy: 'user1',
      updatedAt: '2020-01-03T00:00:00.000Z',
      updatedBy: 'user2',
      name: 'new name',
      port: 503
    };

    service.record('south_connector', 'id1', 'UPDATE', previousEntity, newEntity, 'user2');

    assert.strictEqual(auditRepository.record.mock.calls.length, 1);
    assert.deepStrictEqual(auditRepository.record.mock.calls[0].arguments, [
      'south_connector',
      'id1',
      'UPDATE',
      { name: 'old name', port: 502 },
      { name: 'new name', port: 503 },
      'user2',
      null
    ]);
  });

  it('should strip tracking fields from sub entities, keeping their ids', () => {
    const tracking = {
      createdAt: '2020-01-01T00:00:00.000Z',
      createdBy: 'user1',
      updatedAt: '2020-01-02T00:00:00.000Z',
      updatedBy: 'user1'
    };
    const entity = {
      id: 'south1',
      ...tracking,
      name: 'my south',
      settings: { port: 502 },
      items: [
        {
          id: 'item1',
          ...tracking,
          name: 'item',
          scanMode: { id: 'scanMode1', ...tracking, name: 'every second' },
          group: null
        }
      ]
    };

    service.record('south_connector', 'south1', 'CREATE', null, entity, 'user1');

    assert.deepStrictEqual(auditRepository.record.mock.calls[0].arguments[4], {
      name: 'my south',
      settings: { port: 502 },
      items: [{ id: 'item1', name: 'item', scanMode: { id: 'scanMode1', name: 'every second' }, group: null }]
    });
    // The recorded entity is not altered
    assert.strictEqual(entity.items[0].createdBy, 'user1');
  });

  describe('items of an update', () => {
    const recordedStates = (previousEntity: Record<string, unknown> | null, newEntity: Record<string, unknown> | null) => {
      service.record('south_connector', 'south1', 'UPDATE', previousEntity, newEntity, 'user1');
      return auditRepository.record.mock.calls.at(-1)!.arguments.slice(3, 5);
    };
    const item = (id: string, overrides: Record<string, unknown> = {}) => ({
      id,
      name: `name ${id}`,
      settings: { address: id },
      ...overrides
    });

    it('should only record the items added, changed or removed, with the number of the others', () => {
      const states = recordedStates(
        { name: 'south', items: [item('kept1'), item('removed'), item('changed'), item('kept2')] },
        {
          name: 'renamed south',
          items: [item('kept2'), item('kept1'), item('changed', { settings: { address: 'other' } }), item('added')]
        }
      );

      assert.deepStrictEqual(states, [
        { name: 'south', items: [item('removed'), item('changed')], itemsUnchanged: 2 },
        { name: 'renamed south', items: [item('changed', { settings: { address: 'other' } }), item('added')], itemsUnchanged: 2 }
      ]);
    });

    it('should not record an item whose tracking fields or group settings alone changed, but one moved to another group', () => {
      const states = recordedStates(
        {
          items: [
            item('item1', { updatedAt: '2020-01-01T00:00:00.000Z', group: { id: 'group1', name: 'group' } }),
            item('item2', { group: { id: 'group1', name: 'group' } }),
            item('item3', { group: null })
          ]
        },
        {
          items: [
            item('item1', { updatedAt: '2020-01-02T00:00:00.000Z', group: { id: 'group1', name: 'renamed group' } }),
            item('item2', { group: { id: 'group2', name: 'group' } }),
            item('item3', { group: { id: 'group1', name: 'renamed group' } })
          ]
        }
      );

      assert.deepStrictEqual(states, [
        { items: [item('item2', { group: { id: 'group1', name: 'group' } }), item('item3', { group: null })], itemsUnchanged: 1 },
        {
          items: [
            item('item2', { group: { id: 'group2', name: 'group' } }),
            item('item3', { group: { id: 'group1', name: 'renamed group' } })
          ],
          itemsUnchanged: 1
        }
      ]);
    });

    it('should leave out the unchanged items of the transformers, and the ones they exclude', () => {
      const transformer = (id: string, items: Array<unknown>, excludedItems: Array<unknown>) => ({
        id,
        source: { type: 'south', items, excludedItems }
      });
      const states = recordedStates(
        {
          transformers: [transformer('removed', [item('item1')], []), transformer('kept', [item('item1')], [item('item2'), item('item3')])]
        },
        { transformers: [transformer('kept', [item('item1')], [item('item3')]), transformer('added', [item('item1')], [])] }
      );

      assert.deepStrictEqual(states, [
        {
          transformers: [
            transformer('removed', [item('item1')], []),
            {
              id: 'kept',
              source: { type: 'south', items: [], excludedItems: [item('item2')], itemsUnchanged: 1, excludedItemsUnchanged: 1 }
            }
          ]
        },
        {
          transformers: [
            { id: 'kept', source: { type: 'south', items: [], excludedItems: [], itemsUnchanged: 1, excludedItemsUnchanged: 1 } },
            transformer('added', [item('item1')], [])
          ]
        }
      ]);
    });

    it('should record every item of a created or deleted entity', () => {
      assert.deepStrictEqual(recordedStates(null, { items: [item('item1')] }), [null, { items: [item('item1')] }]);
      assert.deepStrictEqual(recordedStates({ items: [item('item1')] }, null), [{ items: [item('item1')] }, null]);
    });

    it('should leave the lists of the settings and options as they are, even when they look like items', () => {
      const states = [
        {
          settings: { items: [item('item1')] },
          transformers: [
            {
              id: 't1',
              options: {
                items: [
                  { id: 1, v: 'a' },
                  { id: 1, v: 'b' }
                ]
              }
            }
          ]
        },
        {
          settings: { items: [item('item1')] },
          transformers: [
            {
              id: 't1',
              options: {
                items: [
                  { id: 1, v: 'c' },
                  { id: 1, v: 'b' }
                ]
              }
            }
          ]
        }
      ];

      assert.deepStrictEqual(recordedStates(states[0], states[1]), states);
    });

    it('should record the elements without id, and not alter the entities', () => {
      const previousEntity = { items: ['text', { name: 'no id' }, item('item1')], settings: { items: null } };
      const newEntity = { items: ['text', { name: 'no id' }, item('item1')], settings: { items: [item('item1')] } };

      assert.deepStrictEqual(recordedStates(previousEntity, newEntity), [
        { items: ['text', { name: 'no id' }], itemsUnchanged: 1, settings: { items: null } },
        { items: ['text', { name: 'no id' }], itemsUnchanged: 1, settings: { items: [item('item1')] } }
      ]);
      assert.strictEqual(previousEntity.items.length, 3);
      assert.strictEqual(newEntity.items.length, 3);
    });
  });

  it('should not call the repository when the userId is "system"', () => {
    service.record('south_connector', 'id1', 'CREATE', null, { name: 'my south' }, 'system');

    assert.strictEqual(auditRepository.record.mock.calls.length, 0);
  });

  it('should call the repository when the userId is "oianalytics"', () => {
    service.record('south_connector', 'id1', 'CREATE', null, { name: 'my south' }, 'oianalytics');

    assert.strictEqual(auditRepository.record.mock.calls.length, 1);
    assert.deepStrictEqual(auditRepository.record.mock.calls[0].arguments, [
      'south_connector',
      'id1',
      'CREATE',
      null,
      { name: 'my south' },
      'oianalytics',
      null
    ]);
  });

  it('should handle a null previous entity (CREATE) without throwing', () => {
    service.record('south_connector', 'id1', 'CREATE', null, { name: 'my south' }, 'user1');

    assert.deepStrictEqual(auditRepository.record.mock.calls[0].arguments, [
      'south_connector',
      'id1',
      'CREATE',
      null,
      { name: 'my south' },
      'user1',
      null
    ]);
  });

  it('should handle a null new entity (DELETE) without throwing', () => {
    service.record('south_connector', 'id1', 'DELETE', { name: 'my south' }, null, 'user1');

    assert.deepStrictEqual(auditRepository.record.mock.calls[0].arguments, [
      'south_connector',
      'id1',
      'DELETE',
      { name: 'my south' },
      null,
      'user1',
      null
    ]);
  });

  it('should pass search through to the repository', () => {
    const expectedResult = { content: [] as Array<AuditLog>, size: 50, number: 0, totalElements: 0, totalPages: 0 };
    auditRepository.search.mock.mockImplementationOnce(() => expectedResult);

    const searchParams = { entityType: 'south_connector' as const, page: 0 };
    const result = service.search(searchParams);

    assert.deepStrictEqual(auditRepository.search.mock.calls[0].arguments, [searchParams]);
    assert.strictEqual(result, expectedResult);
  });

  it('should pass findByEntity through to the repository', () => {
    const expectedResult: Array<AuditLog> = [];
    auditRepository.findByEntity.mock.mockImplementationOnce(() => expectedResult);

    const result = service.findByEntity('south_connector', 'id1');

    assert.deepStrictEqual(auditRepository.findByEntity.mock.calls[0].arguments, ['south_connector', 'id1']);
    assert.strictEqual(result, expectedResult);
  });

  it('should record the api token of the request that made the change', () => {
    runInRequestContext({ userId: 'user1', apiTokenName: 'Deployment script' }, () =>
      service.record('south_connector', 'id1', 'CREATE', null, { name: 'my south' }, 'user1')
    );

    assert.strictEqual(auditRepository.record.mock.calls[0].arguments[6], 'Deployment script');
  });

  it('should not record the api token of a request for a change made by someone else', () => {
    runInRequestContext({ userId: 'user1', apiTokenName: 'Deployment script' }, () =>
      service.record('south_connector', 'id1', 'CREATE', null, { name: 'my south' }, 'oianalytics')
    );

    assert.strictEqual(auditRepository.record.mock.calls[0].arguments[6], null);
  });

  describe('getEntityInfo()', () => {
    const baseLog: AuditLog = {
      id: 'audit1',
      entityType: 'south_connector',
      entityId: 'id1',
      action: 'UPDATE',
      previousState: { name: 'old name' },
      newState: { name: 'new name' },
      userId: 'user1',
      apiTokenName: null,
      createdAt: '2020-01-01T00:00:00.000Z'
    };

    it('should return the current reference when the entity exists', () => {
      auditRepository.findEntityReference.mock.mockImplementationOnce(() => ({
        name: 'current name',
        parentId: null
      }));

      assert.deepStrictEqual(service.getEntityInfo(baseLog), {
        exists: true,
        name: 'current name',
        parentId: null
      });
      assert.deepStrictEqual(auditRepository.findEntityReference.mock.calls[0].arguments, ['south_connector', 'id1']);
    });

    it('should fall back on the new state name, then the previous state name, when the entity does not exist', () => {
      assert.deepStrictEqual(service.getEntityInfo(baseLog), {
        exists: false,
        name: 'new name',
        parentId: null
      });
      assert.deepStrictEqual(service.getEntityInfo({ ...baseLog, action: 'DELETE', newState: null }), {
        exists: false,
        name: 'old name',
        parentId: null
      });
      assert.deepStrictEqual(service.getEntityInfo({ ...baseLog, previousState: null, newState: null }), {
        exists: false,
        name: null,
        parentId: null
      });
    });

    it('should use the relevant snapshot field for entities without name', () => {
      assert.strictEqual(service.getEntityInfo({ ...baseLog, entityType: 'user', newState: { login: 'john' } }).name, 'john');
      assert.strictEqual(
        service.getEntityInfo({ ...baseLog, entityType: 'user_session', previousState: { login: 'john' }, newState: null }).name,
        'john'
      );
      assert.strictEqual(
        service.getEntityInfo({ ...baseLog, entityType: 'oianalytics_registration', newState: { host: 'http://oia' } }).name,
        'http://oia'
      );
      assert.strictEqual(service.getEntityInfo({ ...baseLog, newState: { name: 42 } }).name, null);
    });

    it('should retrieve transformer names from north/history transformer snapshots', () => {
      assert.deepStrictEqual(
        service.getEntityInfo({ ...baseLog, entityType: 'transformer', newState: { type: 'custom', name: 'my transformer' } }),
        { exists: false, name: 'my transformer', parentId: null }
      );
      assert.deepStrictEqual(
        service.getEntityInfo({
          ...baseLog,
          entityType: 'north_transformer',
          newState: { transformer: { type: 'custom', name: 'my transformer' } }
        }),
        { exists: false, name: 'my transformer', parentId: null }
      );
      assert.deepStrictEqual(
        service.getEntityInfo({
          ...baseLog,
          entityType: 'north_transformer',
          newState: { transformer: { type: 'standard', functionName: 'file' } }
        }),
        { exists: false, name: 'file', parentId: null }
      );
      assert.deepStrictEqual(service.getEntityInfo({ ...baseLog, entityType: 'history_query_transformer', newState: { options: {} } }), {
        exists: false,
        name: null,
        parentId: null
      });
    });
  });

  describe('redactAuditSnapshots()', () => {
    const redact = (entity: Record<string, unknown>) => ({
      ...entity,
      password: '',
      nested: { ...(entity.nested as Record<string, unknown>), token: '' },
      list: (entity.list as Array<Record<string, unknown>>).map(element => ({ ...element, secret: '' }))
    });
    const entity = {
      name: 'name',
      password: 'pass',
      nested: { token: 'token', port: 1 },
      list: [{ key: 'a', secret: 's1' }]
    };

    it('should hide unchanged secrets', () => {
      assert.deepStrictEqual(redactAuditSnapshots(entity, { ...entity, name: 'new name' }, redact), [
        { name: 'name', password: '', nested: { token: '', port: 1 }, list: [{ key: 'a', secret: '' }] },
        { name: 'new name', password: '', nested: { token: '', port: 1 }, list: [{ key: 'a', secret: '' }] }
      ]);
    });

    it('should mark changed secrets, including nested and array ones', () => {
      const [previousState, newState] = redactAuditSnapshots(
        entity,
        {
          ...entity,
          password: 'new pass',
          nested: { token: 'new token', port: 1 },
          list: [
            { key: 'a', secret: 's1' },
            { key: 'b', secret: 's2' }
          ]
        },
        redact
      );
      assert.deepStrictEqual(previousState, {
        name: 'name',
        password: '',
        nested: { token: '', port: 1 },
        list: [{ key: 'a', secret: '' }]
      });
      assert.deepStrictEqual(newState, {
        name: 'name',
        password: '<changed>',
        nested: { token: '<changed>', port: 1 },
        list: [
          { key: 'a', secret: '' },
          { key: 'b', secret: '<changed>' }
        ]
      });
    });

    it('should mark a cleared secret as changed', () => {
      const [, newState] = redactAuditSnapshots(entity, { ...entity, password: '' }, redact);
      assert.strictEqual(newState!.password, '<changed>');
    });

    it('should mark secrets set on creation, but not empty ones', () => {
      const [previousState, newState] = redactAuditSnapshots(null, { ...entity, password: null, nested: { token: '', port: 1 } }, redact);
      assert.strictEqual(previousState, null);
      assert.deepStrictEqual(newState, {
        name: 'name',
        password: '',
        nested: { token: '', port: 1 },
        list: [{ key: 'a', secret: '<changed>' }]
      });
    });

    it('should only redact the previous state on deletion', () => {
      assert.deepStrictEqual(redactAuditSnapshots(entity, null, redact), [
        { name: 'name', password: '', nested: { token: '', port: 1 }, list: [{ key: 'a', secret: '' }] },
        null
      ]);
    });

    it('should not alter the raw entities', () => {
      const newEntity = { ...entity, password: 'new pass' };
      redactAuditSnapshots(entity, newEntity, redact);
      assert.strictEqual(entity.password, 'pass');
      assert.strictEqual(newEntity.password, 'new pass');
    });
  });
});
