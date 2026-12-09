import { of } from 'rxjs';

import { DEFAULT_TZ } from '@oibus/shared/common/types';
import { UserDTO } from '@oibus/shared/internal/user.model';

import { createMock } from '../../test/vitest-create-mock';
import { CurrentUserService } from './current-user.service';

const defaultCurrentUser = {
  timezone: DEFAULT_TZ
} as UserDTO;

/**
 * Provide a mock for the CurrentUserService with the given user (or a default one if not provided)
 * @param currentUser The user to provide
 */
export function provideCurrentUser(currentUser?: UserDTO) {
  const currentUserService = createMock(CurrentUserService);
  const user = currentUser ?? defaultCurrentUser;
  currentUserService.get.mockReturnValue(of(user));
  currentUserService.getTimezone.mockReturnValue(user.timezone);
  return { provide: CurrentUserService, useValue: currentUserService };
}
