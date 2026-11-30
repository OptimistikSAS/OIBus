import { COMMAND_PERMISSIONS, CommandPermission, RegistrationCommandPermissions } from '../../../shared/model/domain/engine.model';
import { COMMAND_REQUIRED_PERMISSIONS, OIBUS_COMMAND_TYPES, OIBusCommandType } from '../../../shared/model/oia/command.model';

/*
 * OIBus stores, for each command, whether OIAnalytics is allowed to send it. OIBus and OIAnalytics only edit them through
 * the permissions scoped by risk (`RegistrationCommandPermissions`): granting a permission allows every command requiring
 * it (`COMMAND_REQUIRED_PERMISSIONS`), revoking it forbids them. Changing which permission a command requires then needs no
 * migration of the stored commands: a permission whose commands are only partly allowed is shown revoked, with a warning,
 * until it is saved again.
 */

/**
 * The commands deciding whether the permission is granted: the ones requiring it alone. A command requiring several
 * permissions (importing a configuration) follows them, and does not decide any.
 */
const commandsOfPermission = (
  permission: CommandPermission,
  commands: ReadonlyArray<OIBusCommandType> = OIBUS_COMMAND_TYPES
): Array<OIBusCommandType> => {
  const requiring = commands.filter(type => COMMAND_REQUIRED_PERMISSIONS[type].includes(permission));
  const alone = requiring.filter(type => COMMAND_REQUIRED_PERMISSIONS[type].length === 1);
  return alone.length > 0 ? alone : requiring;
};

/**
 * Whether OIAnalytics is allowed to send the command.
 */
export const isCommandAllowed = (type: OIBusCommandType, allowedCommands: ReadonlyArray<OIBusCommandType>): boolean =>
  allowedCommands.includes(type);

/**
 * The commands the permissions allow: the ones whose every required permission is granted.
 */
export const toAllowedCommands = (permissions: RegistrationCommandPermissions): Array<OIBusCommandType> =>
  OIBUS_COMMAND_TYPES.filter(type => COMMAND_REQUIRED_PERMISSIONS[type].every(permission => permissions[permission]));

/**
 * The permissions the allowed commands grant: a permission is granted when every command of it is allowed. A permission
 * whose commands are only partly allowed is revoked, the most restrictive. Only the given commands are considered (the
 * stored ones, which may not include the commands added by an update yet).
 */
export const toCommandPermissions = (
  allowedCommands: ReadonlyArray<OIBusCommandType>,
  commands: ReadonlyArray<OIBusCommandType> = OIBUS_COMMAND_TYPES
): RegistrationCommandPermissions =>
  Object.fromEntries(
    COMMAND_PERMISSIONS.map(permission => {
      const commandsOfIt = commandsOfPermission(permission, commands);
      return [permission, commandsOfIt.length > 0 && commandsOfIt.every(type => allowedCommands.includes(type))];
    })
  ) as Record<CommandPermission, boolean>;

/**
 * The permissions whose commands are only partly allowed, which happens when an update changes the permission a command
 * requires. They are shown revoked, and saving them applies their value to all their commands.
 */
export const getPartialCommandPermissions = (allowedCommands: ReadonlyArray<OIBusCommandType>): Array<CommandPermission> =>
  COMMAND_PERMISSIONS.filter(permission => {
    const commandsOfIt = commandsOfPermission(permission);
    const allowed = commandsOfIt.filter(type => allowedCommands.includes(type)).length;
    return allowed > 0 && allowed < commandsOfIt.length;
  });

/**
 * Whether the permission is granted, for the checks not tied to a command (the requests of an interactive session...).
 */
export const hasCommandPermission = (allowedCommands: ReadonlyArray<OIBusCommandType>, permission: CommandPermission): boolean =>
  toCommandPermissions(allowedCommands)[permission];

/**
 * The commands to allow among the ones not stored yet, added by an update: a new command is allowed when every permission
 * it requires is granted by the stored commands. A new permission, without any stored command, is revoked.
 */
export const getAllowedNewCommands = (
  storedCommands: ReadonlyArray<OIBusCommandType>,
  allowedCommands: ReadonlyArray<OIBusCommandType>
): Array<OIBusCommandType> => {
  const permissions = toCommandPermissions(allowedCommands, storedCommands);
  return OIBUS_COMMAND_TYPES.filter(
    type => !storedCommands.includes(type) && COMMAND_REQUIRED_PERMISSIONS[type].every(permission => permissions[permission])
  );
};

/**
 * Applies the permissions sent by OIAnalytics to the allowed commands. OIAnalytics can only revoke a permission, never grant
 * it: the commands of a permission it revokes are forbidden, the others are kept as they are.
 */
export const applyRemoteCommandPermissions = (
  allowedCommands: ReadonlyArray<OIBusCommandType>,
  sent: RegistrationCommandPermissions
): Array<OIBusCommandType> => allowedCommands.filter(type => COMMAND_REQUIRED_PERMISSIONS[type].every(permission => sent[permission]));
