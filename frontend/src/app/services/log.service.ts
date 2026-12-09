import { HttpClient } from '@angular/common/http';
import { inject, Service } from '@angular/core';

import { Observable } from 'rxjs';

import { LogDTO } from '@oibus/shared/api/logs.model';
import { Page } from '@oibus/shared/common/types';
import { Group, Item, LogSearchParam, Scope } from '@oibus/shared/domain/logs.model';

/**
 * Service used to interact with the backend Log repository
 */
@Service()
export class LogService {
  private readonly http = inject(HttpClient);

  /**
   * Retrieve the Logs from search params
   * @param searchParams - The search params
   */
  search(searchParams: LogSearchParam): Observable<Page<LogDTO>> {
    const params: Record<string, string | Array<string>> = {
      page: `${searchParams.page || 0}`
    };
    if (searchParams.messageContent) {
      params['messageContent'] = searchParams.messageContent;
    }
    if (searchParams.start) {
      params['start'] = searchParams.start;
    }
    if (searchParams.end) {
      params['end'] = searchParams.end;
    }
    if (searchParams.scopeTypes) {
      params['scopeTypes'] = searchParams.scopeTypes.join(',');
    }
    if (searchParams.scopeIds) {
      params['scopeIds'] = searchParams.scopeIds.join(',');
    }
    if (searchParams.itemIds) {
      params['itemIds'] = searchParams.itemIds.join(',');
    }
    if (searchParams.groupIds?.length) {
      params['groupIds'] = searchParams.groupIds.join(',');
    }
    if (searchParams.levels) {
      params['levels'] = searchParams.levels.join(',');
    }
    return this.http.get<Page<LogDTO>>(`/api/logs`, { params });
  }

  suggestScopes(name: string): Observable<Array<Scope>> {
    return this.http.get<Array<Scope>>('/internal/api/logs/scopes/suggest', { params: { name } });
  }

  getScopeById(id: string): Observable<Scope | null> {
    return this.http.get<Scope | null>(`/internal/api/logs/scopes/${id}`);
  }

  /** @param scopeId Restricts suggestions to a single connector/history query (e.g. when embedded on its page). */
  suggestItems(name: string, scopeId?: string): Observable<Array<Item>> {
    return this.http.get<Array<Item>>('/internal/api/logs/items/suggest', { params: scopeId ? { name, scopeId } : { name } });
  }

  getItemById(id: string): Observable<Item | null> {
    return this.http.get<Item | null>(`/internal/api/logs/items/${id}`);
  }

  /** @param scopeId Restricts suggestions to a single connector (e.g. when embedded on its page). */
  suggestGroups(name: string, scopeId?: string): Observable<Array<Group>> {
    return this.http.get<Array<Group>>('/internal/api/logs/groups/suggest', { params: scopeId ? { name, scopeId } : { name } });
  }

  getGroupById(id: string): Observable<Group | null> {
    return this.http.get<Group | null>(`/internal/api/logs/groups/${id}`);
  }
}
