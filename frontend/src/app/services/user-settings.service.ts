import { HttpClient } from '@angular/common/http';
import { inject, Service } from '@angular/core';

import { Observable } from 'rxjs';

import { UserCommandDTO } from '@oibus/shared/api/user.model';
import { ChangePasswordCommand, UserDTO } from '@oibus/shared/internal/user.model';

@Service()
export class UserSettingsService {
  private readonly http = inject(HttpClient);

  // we do not use the current user service here, to make sure we get the actual data from the server and not the cached data
  currentUser(): Observable<UserDTO> {
    return this.http.get<UserDTO>('/internal/api/users/current-user');
  }

  update(userId: string, command: UserCommandDTO): Observable<void> {
    return this.http.put<void>(`/internal/api/users/${userId}`, command);
  }

  updatePassword(userId: string, command: ChangePasswordCommand): Observable<void> {
    return this.http.post<void>(`/internal/api/users/${userId}/password`, command);
  }
}
