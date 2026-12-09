import type { BaseEntity, Language, Theme, Timezone } from '../common/types';

/**
 * Data Transfer Object for a user.
 * Represents a user with their personal information, login credentials, preferences, and display name.
 */
export interface UserDTO extends BaseEntity {
  /**
   * The login username of the user.
   * @example "john.doe"
   */
  login: string;

  /**
   * The first name of the user.
   * Can be `null` if not provided.
   * @example "John"
   */
  firstName: string | null;

  /**
   * The last name of the user.
   * Can be `null` if not provided.
   * @example "Doe"
   */
  lastName: string | null;

  /**
   * The email address of the user.
   * Can be `null` if not provided.
   * @example "john.doe@example.com"
   */
  email: string | null;

  /**
   * The preferred language of the user.
   * @example "en"
   */
  language: Language;

  /**
   * The preferred timezone of the user.
   * @example "Europe/Paris"
   */
  timezone: Timezone;

  /**
   * The color theme of the interface for the user: light, dark, or the one of their operating system.
   * @example "light"
   */
  theme: Theme;

  /**
   * The friendly display name of the user.
   * @example "John Doe"
   */
  friendlyName: string;

  /**
   * Whether the user must change their password before doing anything else: true for the default account while it still
   * has its default password.
   * @example false
   */
  mustChangePassword: boolean;
}

/**
 * Command Data Transfer Object for creating or updating a user.
 * Used as the request body for user creation/update endpoints.
 */
export interface UserCommandDTO {
  /**
   * The login username of the user.
   * @example "john.doe"
   */
  login: string;

  /**
   * The first name of the user.
   * Can be `null` if not provided.
   * @example "John"
   */
  firstName: string | null;

  /**
   * The last name of the user.
   * Can be `null` if not provided.
   * @example "Doe"
   */
  lastName: string | null;

  /**
   * The email address of the user.
   * Can be `null` if not provided.
   * @example "john.doe@example.com"
   */
  email: string | null;

  /**
   * The preferred language of the user.
   * @example "en"
   */
  language: Language;

  /**
   * The preferred timezone of the user.
   * @example "Europe/Paris"
   */
  timezone: Timezone;

  /**
   * The color theme of the interface for the user: light, dark, or the one of their operating system.
   * @example "light"
   */
  theme: Theme;
}

/**
 * Command for changing a user's password.
 * Used as the request body for password change endpoints.
 */
export interface ChangePasswordCommand {
  /**
   * The current password of the authenticated user, confirming their identity: their own password when they change it,
   * and theirs too (not the one of the user changed) when they change the password of another user.
   * @example "oldPassword123"
   */
  currentPassword: string;

  /**
   * The new password for the user, from 8 to 128 characters.
   * @example "newSecurePassword456"
   */
  newPassword: string;
}
