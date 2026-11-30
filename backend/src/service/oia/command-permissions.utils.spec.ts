import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { COMMAND_PERMISSIONS, CommandPermission, RegistrationCommandPermissions } from '../../../shared/model/domain/engine.model';
import { OIBUS_COMMAND_TYPES, OIBusCommandType } from '../../../shared/model/oia/command.model';

import {
  applyRemoteCommandPermissions,
  getAllowedNewCommands,
  getPartialCommandPermissions,
  hasCommandPermission,
  isCommandAllowed,
  toAllowedCommands,
  toCommandPermissions
} from './command-permissions.utils';

const permissions = (granted: boolean, overrides: Partial<RegistrationCommandPermissions> = {}): RegistrationCommandPermissions => ({
  ...(Object.fromEntries(COMMAND_PERMISSIONS.map(permission => [permission, granted])) as Record<CommandPermission, boolean>),
  ...overrides
});

const ALL_COMMANDS: Array<OIBusCommandType> = [...OIBUS_COMMAND_TYPES];
const without = (...types: Array<OIBusCommandType>) => ALL_COMMANDS.filter(type => !types.includes(type));

describe('Command permissions', () => {
  describe('isCommandAllowed', () => {
    it('should allow the allowed commands only', () => {
      assert.ok(isCommandAllowed('create-south', ['create-south']));
      assert.ok(!isCommandAllowed('delete-south', ['create-south']));
    });
  });

  describe('toAllowedCommands', () => {
    it('should allow every command when every permission is granted', () => {
      assert.deepStrictEqual(toAllowedCommands(permissions(true)), ALL_COMMANDS);
    });

    it('should allow the commands of the granted permissions', () => {
      assert.deepStrictEqual(toAllowedCommands(permissions(false, { diagnostics: true, setpoint: true })), [
        'dump-memory',
        'retrieve-logs-database',
        'setpoint'
      ]);
    });

    it('should not allow testing a transformer reading an item without connecting to the data sources', () => {
      assert.ok(!toAllowedCommands(permissions(true, { connectToDataSources: false })).includes('test-transformer'));
    });

    for (const permission of ['configureEngine', 'configureDataFlow', 'configureCustomCode', 'manageAccess'] as const) {
      it(`should not allow importing a configuration without ${permission}`, () => {
        assert.ok(!toAllowedCommands(permissions(true, { [permission]: false })).includes('import-configuration'));
      });
    }
  });

  describe('toCommandPermissions', () => {
    it('should grant the permissions whose commands are all allowed', () => {
      assert.deepStrictEqual(toCommandPermissions(ALL_COMMANDS), permissions(true));
      assert.deepStrictEqual(toCommandPermissions([]), permissions(false));
    });

    it('should revoke a permission whose commands are only partly allowed', () => {
      assert.deepStrictEqual(toCommandPermissions(without('delete-south')), permissions(true, { configureDataFlow: false }));
    });

    it('should not revoke a permission when a command requiring other revoked permissions is forbidden', () => {
      const allowed = toAllowedCommands(permissions(true, { configureCustomCode: false }));

      assert.ok(!allowed.includes('import-configuration'));
      assert.deepStrictEqual(toCommandPermissions(allowed), permissions(true, { configureCustomCode: false }));
    });

    it('should only consider the given commands', () => {
      assert.ok(toCommandPermissions(['create-south'], ['create-south']).configureDataFlow);
    });
  });

  describe('getPartialCommandPermissions', () => {
    it('should list the permissions whose commands are only partly allowed', () => {
      assert.deepStrictEqual(getPartialCommandPermissions(without('delete-south', 'dump-memory', 'retrieve-logs-database')), [
        'configureDataFlow'
      ]);
    });

    it('should list none when the permissions apply to all their commands', () => {
      assert.deepStrictEqual(getPartialCommandPermissions(toAllowedCommands(permissions(true, { setpoint: false }))), []);
    });
  });

  describe('hasCommandPermission', () => {
    it('should tell whether every command of the permission is allowed', () => {
      assert.ok(hasCommandPermission(ALL_COMMANDS, 'configureDataFlow'));
      assert.ok(!hasCommandPermission(without('update-north'), 'configureDataFlow'));
    });
  });

  describe('getAllowedNewCommands', () => {
    it('should allow the new commands of the granted permissions', () => {
      const stored = without('import-certificate', 'setpoint');
      const allowed = stored.filter(type => type !== 'dump-memory' && type !== 'retrieve-logs-database');

      assert.deepStrictEqual(getAllowedNewCommands(stored, allowed), ['import-certificate']);
    });

    it('should not allow a new command whose permission is only partly allowed', () => {
      const stored = without('import-certificate');

      assert.deepStrictEqual(getAllowedNewCommands(stored, without('import-certificate', 'delete-south')), []);
    });

    it('should not allow the commands of a new permission', () => {
      const stored = without('dump-memory', 'retrieve-logs-database');

      assert.deepStrictEqual(getAllowedNewCommands(stored, stored), []);
    });
  });

  describe('applyRemoteCommandPermissions', () => {
    it('should forbid the commands of the permissions revoked by OIAnalytics', () => {
      assert.deepStrictEqual(applyRemoteCommandPermissions(ALL_COMMANDS, permissions(true, { setpoint: false })), without('setpoint'));
    });

    it('should not allow the commands forbidden locally', () => {
      assert.deepStrictEqual(applyRemoteCommandPermissions(without('dump-memory'), permissions(true)), without('dump-memory'));
    });

    it('should keep the commands of a partly allowed permission OIAnalytics does not revoke', () => {
      assert.deepStrictEqual(applyRemoteCommandPermissions(without('delete-south'), permissions(true)), without('delete-south'));
    });
  });
});
