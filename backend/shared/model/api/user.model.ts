import type { Language, Theme, Timezone } from '../common/types';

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
