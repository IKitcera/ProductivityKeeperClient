import {Injectable} from '@angular/core';
import {Observable, of} from 'rxjs';
import {catchError, map} from 'rxjs/operators';
import {HttpService} from './httpService';
import {AuthService} from './authServices';

/** mirrors ProductivityKeeperWeb/Domain/DTO/TrajectoryStateDto.cs */
export interface TrajectoryStateDto {
  goalsJson: string;
  habitsJson: string;
  updatedAt: string;
}

/**
 * Cross-device persistence for the Trajectory page. The server stores one row per
 * unit with goals/habits as opaque JSON blobs — the client stays the owner of the
 * shape. Every call is best-effort: offline / logged-out / server-down all resolve
 * to a null-ish result so the caller can fall back to its localStorage cache.
 */
@Injectable({providedIn: 'root'})
export class TrajectorySyncService {
  private readonly apiUrl = 'api/Trajectory';

  constructor(private http: HttpService, private auth: AuthService) {}

  /** only worth hitting the network when there's a session to attach the row to */
  get canSync(): boolean {
    return this.auth.isAuthorized();
  }

  /** the server blob, or null if unavailable (offline, logged out, 4xx/5xx) */
  load(): Observable<TrajectoryStateDto | null> {
    if (!this.canSync) return of(null);
    return this.http
      .get<TrajectoryStateDto>(this.apiUrl)
      .pipe(catchError(() => of(null)));
  }

  /** push the current lists; resolves to true on a confirmed save, false otherwise */
  save(goals: unknown, habits: unknown): Observable<boolean> {
    if (!this.canSync) return of(false);
    const dto: TrajectoryStateDto = {
      goalsJson: JSON.stringify(goals ?? []),
      habitsJson: JSON.stringify(habits ?? []),
      updatedAt: new Date().toISOString(),
    };
    return this.http
      .put<TrajectoryStateDto>(this.apiUrl, dto)
      .pipe(
        map(() => true),
        catchError(() => of(false)),
      );
  }
}
