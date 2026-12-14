import { HttpClient } from '@angular/common/http';
import { inject, Service } from '@angular/core';

import { Observable } from 'rxjs';

import { UserSessionDTO } from '@oibus/shared/internal/user-session.model';

/** The sessions of the web UI: those of the current user, or of every user, which any user can end */
@Service()
export class UserSessionService {
  private readonly http = inject(HttpClient);

  /**
   * @param allUsers whether to list the sessions of every user, rather than those of the current user
   */
  list(allUsers: boolean): Observable<Array<UserSessionDTO>> {
    return this.http.get<Array<UserSessionDTO>>('/internal/api/sessions', { params: allUsers ? { allUsers: true } : {} });
  }

  end(sessionId: string): Observable<void> {
    return this.http.delete<void>(`/internal/api/sessions/${sessionId}`);
  }
}
