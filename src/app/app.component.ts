import {FocusTaskLinkService} from './core/services/focus/focus-task-link.service';
import {Component, Inject, isDevMode, NgZone, ViewChild, DOCUMENT, OnDestroy} from '@angular/core';
import {Router} from '@angular/router';
import {SwUpdate} from "@angular/service-worker";
import {AuthService} from "./core/services/authServices";
import {TaskListComponent} from "./main/task-list/task-list.component";
import {BehaviorSubject, debounceTime, filter, tap} from "rxjs";
import {StorageConstants} from "./core/constants/storage-constants";

import {StorageService} from "./core/services/storageService";
import {Theme} from "./core/enums/theme.enum";
import {findEnumByValueFn} from "./core/functions/find-enum-by-value.fuction";
import {toSignal} from "@angular/core/rxjs-interop";
import {untilDestroyed} from "./core/services/until-destroyed";
import {TRAJECTORY_LABEL, TRAJECTORY_PATH} from "./main/trajectory/trajectory.config";

import {TimerRunService} from "./core/services/timer-run.service";
import {FocusEngineService} from "./core/services/focus/focus-engine.service";
import {FOCUS_LABEL, FOCUS_PATH} from "./core/services/focus/focus.models";
@Component({
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss'],
  standalone: false
})
export class AppComponent implements OnDestroy {
  @ViewChild('router') router: any;
  title = 'ProductivityKeeperClient';
  readonly trajectoryLabel = TRAJECTORY_LABEL;
  readonly trajectoryPath = '/' + TRAJECTORY_PATH;
  readonly focusLabel = FOCUS_LABEL;
  readonly focusPath = '/' + FOCUS_PATH;
  isLoading$ = new BehaviorSubject(false);
  isLoading = toSignal(
    this.isLoading$.pipe(
      untilDestroyed(this),
      debounceTime(1000)
    )
  );

  private swPoll?: ReturnType<typeof setInterval>;

  constructor(
    public authService: AuthService,
    storageService: StorageService,
    swUpdate: SwUpdate,
    @Inject(DOCUMENT) document: Document,
    _timerRun: TimerRunService, // created eagerly: keeps a running timer ticking on every page
    _focus: FocusEngineService, // same for the focus routine timer: switches and sounds on every page
    _focusLink: FocusTaskLinkService, // focus pauses / resumes the task stopwatch on every page
    private ngRouter: Router,
    private zone: NgZone,
  ) {
    window.addEventListener('message', this.onParentNavigate);
    console.log(isDevMode())
    const existingTheme = storageService.retrieveProp<Theme>(
      StorageConstants.selectedTheme,
      Theme.Dark,
      (key, value) => findEnumByValueFn(Theme, value)
    );
    document.documentElement.classList.add(`${existingTheme}-theme`);

    // Pick up a redeployed build automatically. Without this the service worker
    // keeps serving the precached bundle to any client that never closes — e.g.
    // this app running inside the haven portal's <iframe>, which stays open
    // indefinitely, so it never sees a new version. Query-string cache-busting
    // on the iframe src can't help: the SW serves the precached index.html and
    // ignores the query. So we activate waiting versions from inside the app.
    if (swUpdate.isEnabled) {
      swUpdate.versionUpdates
        .pipe(
          filter(e => e.type === 'VERSION_READY'),
          untilDestroyed(this),
        )
        .subscribe(() => {
          swUpdate.activateUpdate().then(() => document.location.reload());
        });

      swUpdate.checkForUpdate();
      this.swPoll = setInterval(() => swUpdate.checkForUpdate(), 60_000);
    }
  }

  /** the haven portal asks Keeper to show a page (its focus chip opens Focus, not the tasks page) */
  private onParentNavigate = (e: MessageEvent) => {
    const path = e.data?.keeperNav;
    if (e.source !== window.parent || window.parent === window || typeof path !== 'string' || !path.startsWith('/')) return;
    this.zone.run(() => this.ngRouter.navigateByUrl(path));
  };

  ngOnDestroy() {
    window.removeEventListener('message', this.onParentNavigate);
    clearInterval(this.swPoll);
  }

  routeChanged(component: any) {
    const cast = component as TaskListComponent;
    if (cast && cast.loaderStateChanged) {
      cast.loaderStateChanged.pipe(
        tap(x => this.isLoading$.next(x)),
        untilDestroyed(this),
      ).subscribe();
    } else {
      this.isLoading$.next(false);
    }
  }
}
