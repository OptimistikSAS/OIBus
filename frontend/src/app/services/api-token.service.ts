import { HttpClient } from '@angular/common/http';
import { inject, Service } from '@angular/core';

import { Observable } from 'rxjs';

import { ApiTokenCommandDTO, ApiTokenDTO, CreatedApiTokenDTO } from '@oibus/shared/internal/api-token.model';

/** The API tokens of the current user, with which scripts and integrations call the public API */
@Service()
export class ApiTokenService {
  private readonly http = inject(HttpClient);

  list(): Observable<Array<ApiTokenDTO>> {
    return this.http.get<Array<ApiTokenDTO>>('/internal/api/api-tokens');
  }

  create(command: ApiTokenCommandDTO): Observable<CreatedApiTokenDTO> {
    return this.http.post<CreatedApiTokenDTO>('/internal/api/api-tokens', command);
  }

  delete(tokenId: string): Observable<void> {
    return this.http.delete<void>(`/internal/api/api-tokens/${tokenId}`);
  }
}
