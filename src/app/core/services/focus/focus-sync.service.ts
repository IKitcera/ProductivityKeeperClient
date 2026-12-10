import {Inject, Injectable, NgZone, OnDestroy} from '@angular/core';
import {HttpClient, HttpContext, HttpParams} from '@angular/common/http';
import {Observable, of} from 'rxjs';
import {catchError, map} from 'rxjs/operators';
import {AuthService} from '../authServices';
import {SILENT_HTTP_ERRORS} from '../error-interceptor';
import {FOCUS_KEYS, FocusEvent, FocusStateDto, FocusStats, localDay} from './focus.models';

const OUTBOX_LIMIT = 5000;
const FLUSH_EVERY_MS = 30_000;

/**
 * Offline-first transport for the focus timer.
 * - Events go to a localStorage outbox first and are uploaded in batches; the server
 *   dedups by id, so re-sending after a dropped connection is harmless.
 * - Today's events are also kept locally so quotas and stats work without the server.
 * - Every request is silent (no error toasts): being offline is a normal state here.
 */
@Injectable({providedIn: 'root'})
export class FocusSyncService implements OnDestroy {
  private readonly url: string;
  private flushing = false;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly intervalId: ReturnType<typeof setInterval>;
  private readonly onOnline = () => this.flush();

  constructor(private http: HttpClient,
              private auth: AuthService,
              private zone: NgZone,
              @Inject('API_URL') apiUrl: string) {
    this.url = `${apiUrl}/api/Focus`;
    window.addEventListener('online', this.onOnline);
    this.intervalId = this.zone.runOutsideAngular(() => setInterval(() => this.flush(), FLUSH_EVERY_MS));
  }

  ngOnDestroy() {
    window.removeEventListener('online', this.onOnline);
    clearInterval(this.intervalId);
  }

  get canSync(): boolean {
    return this.auth.isAuthorized() && navigator.onLine !== false;
  }

  private get ctx() {
    return {context: new HttpContext().set(SILENT_HTTP_ERRORS, true)};
  }

  // ---------- routine / run blobs ----------

  load(): Observable<FocusStateDto | null> {
    if (!this.canSync) return of(null);
    return this.http.get<FocusStateDto>(this.url, this.ctx).pipe(catchError(() => of(null)));
  }

  saveRoutine(json: string, updatedAt: number): Observable<FocusStateDto | null> {
    return this.put('routine', json, updatedAt);
  }

  saveRun(json: string, updatedAt: number): Observable<FocusStateDto | null> {
    return this.put('run', json, updatedAt);
  }

  private put(what: 'routine' | 'run', json: string, updatedAt: number): Observable<FocusStateDto | null> {
    if (!this.canSync) return of(null);
    const body = {json, updatedAt: new Date(updatedAt).toISOString()};
    return this.http.put<FocusStateDto>(`${this.url}/${what}`, body, this.ctx).pipe(catchError(() => of(null)));
  }

  // ---------- events ----------

  /** stores locally (outbox + today's log) and schedules an upload */
  record(events: FocusEvent[]): void {
    if (!events.length) return;
    this.writeOutbox([...this.readOutbox(), ...events].slice(-OUTBOX_LIMIT));

    const today = localDay();
    const log = this.readLog();
    const keep = log.day === today ? log.events : [];
    const ids = new Set(keep.map(e => e.id));
    const fresh = events.filter(e => !ids.has(e.id) && localDay(new Date(e.at)) === today);
    this.writeLog({day: today, events: [...keep, ...fresh]});

    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flush(), 1500);
  }

  /** today's events recorded on this device */
  todayEvents(): FocusEvent[] {
    const log = this.readLog();
    return log.day === localDay() ? log.events : [];
  }

  get pendingCount(): number {
    return this.readOutbox().length;
  }

  flush(): void {
    if (this.flushing || !this.canSync) return;
    const batch = this.readOutbox().slice(0, 500);
    if (!batch.length) return;

    this.flushing = true;
    this.http.post<{ accepted: string[] }>(`${this.url}/events`, batch, this.ctx).subscribe({
      next: res => {
        const accepted = new Set((res?.accepted ?? []).map(id => id.toLowerCase()));
        // events the server rejected as invalid are dropped too, or they would block the queue forever
        const sent = new Set(batch.map(e => e.id.toLowerCase()));
        this.writeOutbox(this.readOutbox().filter(e => !sent.has(e.id.toLowerCase()) && !accepted.has(e.id.toLowerCase())));
        this.flushing = false;
        if (this.readOutbox().length) this.flush();
      },
      error: () => {
        this.flushing = false;
      },
    });
  }

  stats(from: Date, to: Date): Observable<FocusStats | null> {
    if (!this.canSync) return of(null);
    const params = new HttpParams().set('from', from.toISOString()).set('to', to.toISOString());
    return this.http.get<FocusStats>(`${this.url}/stats`, {params, ...this.ctx}).pipe(
      map(s => s ?? null),
      catchError(() => of(null)),
    );
  }

  // ---------- storage ----------

  private readOutbox(): FocusEvent[] {
    return read<FocusEvent[]>(FOCUS_KEYS.outbox, []);
  }

  private writeOutbox(events: FocusEvent[]) {
    write(FOCUS_KEYS.outbox, events);
  }

  private readLog(): { day: string, events: FocusEvent[] } {
    return read(FOCUS_KEYS.log, {day: '', events: []});
  }

  private writeLog(log: { day: string, events: FocusEvent[] }) {
    write(FOCUS_KEYS.log, log);
  }
}

export function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

export function write(key: string, value: unknown) {
  try {
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* storage full / unavailable: state lives in memory for this tab */ }
}
