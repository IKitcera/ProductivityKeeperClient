import {isDevMode, LOCALE_ID, NgModule} from '@angular/core';
import {BrowserModule} from '@angular/platform-browser';

import {AppComponent} from './app.component';
import {TaskListComponent} from './main/task-list/task-list.component';
import {LoginComponent} from './main/login/login.component';
import {BrowserAnimationsModule} from '@angular/platform-browser/animations';
import {MatCheckboxModule} from "@angular/material/checkbox";
import {MatExpansionModule} from "@angular/material/expansion";
import {MatIconModule} from "@angular/material/icon";
import {RouterModule, Routes} from "@angular/router";
import {AuthGuard} from "./core/services/auth-guard";
import {NotFoundError} from "rxjs";
import {MatButtonModule} from "@angular/material/button";
import {JwtModule} from "@auth0/angular-jwt";
import {AuthService} from "./core/services/authServices";
import {TaskService} from "./core/services/taskService";
import {HttpService} from "./core/services/httpService";
import { HTTP_INTERCEPTORS, HttpClient, provideHttpClient, withInterceptorsFromDi } from "@angular/common/http";
import {MatFormFieldModule} from "@angular/material/form-field";
import {FormsModule} from "@angular/forms";
import {MatInputModule} from "@angular/material/input";
import {MAT_DIALOG_DEFAULT_OPTIONS, MatDialogModule} from "@angular/material/dialog";
import {SingleInputDialogComponent} from './common-components/single-input-dialog/single-input-dialog.component';
import {MatTooltipModule} from "@angular/material/tooltip";
import {StatisticsComponent} from './main/statistics/statistics.component';
import {TimerComponent} from './main/timer/timer.component';
import {TimerFaceComponent} from './common-components/timer-face/timer-face.component';
import {TaskSessionComponent} from './main/timer/task-session/task-session.component';
import {ErrorInterceptor} from "./core/services/error-interceptor";
import {EditTimerDialogComponent} from './main/timer/edit-timer-dialog/edit-timer-dialog.component';
import {MatSelectModule} from "@angular/material/select";
import {TimerService} from "./core/services/timerService";
import {StatisticService} from "./core/services/statisticService";
import {EditTaskDialogComponent} from './main/task-list/edit-task-dialog/edit-task-dialog.component';
import {MatDatepickerModule} from "@angular/material/datepicker";
import {DateAdapter, MatNativeDateModule, NativeDateAdapter} from "@angular/material/core";
import {DragDropModule} from '@angular/cdk/drag-drop';
import {NgxChartsModule} from "@swimlane/ngx-charts";
import {ToastrModule} from "ngx-toastr";
import {MatSliderModule} from "@angular/material/slider";
import {MatDividerModule} from "@angular/material/divider";
import {MatTableModule} from "@angular/material/table";
import {MatProgressSpinnerModule} from "@angular/material/progress-spinner";
import {SettingsComponent} from './main/settings/settings.component';
import {MatCardModule} from "@angular/material/card";
import {StorageService} from "./core/services/storageService";
import {
  SimpleConfirmationDialogComponent
} from './common-components/simple-confirmation-dialog/simple-confirmation-dialog.component';
import {ColorPickerModule} from "ngx-color-picker";
import {MatRadioModule} from "@angular/material/radio";
import {FilterByPipe} from "./core/pipes/filterBy.pipe";
import {DialogService} from "./core/services/dialog.service";
import {FindByPipe} from "./core/pipes/findBy.pipe";
import {AnalyticsComponent} from './main/analytics/analytics.component';
import {Config} from '../configs/config';
import {ServiceWorkerModule} from '@angular/service-worker'
import {NotificationsService} from "./core/services/notifications.service";
import {MinsToDisplayPipe} from "./core/pipes/minsToDisplay.pipe";
import {MtxDatetimepickerModule} from "@ng-matero/extensions/datetimepicker";
import {MtxNativeDatetimeModule} from "@ng-matero/extensions/core";
import {DiaryComponent} from "./main/diary/diary/diary.component";
import {QuillModule} from "ngx-quill";
import {DiaryService} from "./core/services/diary.service";
import {Store, StoreModule} from "@ngrx/store";
import {DiaryViewConfigState, initialDiaryViewConfig} from "./main/diary/diary/store/diary-view-config.state";
import {diaryViewConfigReducer} from "./main/diary/diary/store/diary-view-config.reducer";
import { localStorageSync } from 'ngrx-store-localstorage';
import { ActionReducer, MetaReducer } from '@ngrx/store';
import {TrajectoryComponent} from "./main/trajectory/trajectory.component";
import {TRAJECTORY_PATH} from "./main/trajectory/trajectory.config";
import {ForestComponent} from "./common-components/forest/forest.component";
import {FocusComponent} from "./main/focus/focus.component";
import {FocusPillComponent} from "./common-components/focus-pill/focus-pill.component";
import {FOCUS_PATH} from "./core/services/focus/focus.models";

const routes: Routes = [
  {path: '', component: TaskListComponent, canActivate: [AuthGuard]},
  {path: 'tasks', redirectTo: ''},
  {path: 'login', component: LoginComponent},
  {path: 'settings', component: SettingsComponent, canActivate: [AuthGuard]},
  {path: 'analytics', component: AnalyticsComponent, canActivate: [AuthGuard]},
  {path: 'diary', component: DiaryComponent, canActivate: [AuthGuard]},
  {path: TRAJECTORY_PATH, component: TrajectoryComponent},
  {path: FOCUS_PATH, component: FocusComponent, canActivate: [AuthGuard]},
  {path: '**', component: NotFoundError},  // Wildcard route for a 404 page
];

export function tokenGetter() {
  return localStorage.getItem('_token');
}

export function localStorageSyncReducer(reducer: ActionReducer<any>): ActionReducer<any> {
  return localStorageSync({
    keys: ['diaryConfig'],
    rehydrate: true
  })(reducer);
}

const metaReducers: Array<MetaReducer<any, any>> = [localStorageSyncReducer];

@NgModule({ declarations: [
        AppComponent,
        TaskListComponent,
        LoginComponent,
        SingleInputDialogComponent,
        StatisticsComponent,
        TimerComponent,
        TimerFaceComponent,
        TaskSessionComponent,
        EditTimerDialogComponent,
        EditTaskDialogComponent,
        SettingsComponent,
        SimpleConfirmationDialogComponent,
        FilterByPipe,
        FindByPipe,
        AnalyticsComponent
    ],
    exports: [
        FilterByPipe,
        FindByPipe
    ],
    bootstrap: [AppComponent], imports: [BrowserModule,
        BrowserAnimationsModule,
        MatCheckboxModule,
        MatExpansionModule,
        MatIconModule,
        MatDialogModule,
        RouterModule.forRoot(routes),
        JwtModule.forRoot({
            config: {
                tokenGetter: tokenGetter,
                allowedDomains: [new URL(Config.apiUrl).host, 'localhost:44398']
            }
        }),
        MatButtonModule,
        MatFormFieldModule,
        MatInputModule,
        FormsModule,
        MatTooltipModule,
        MatSelectModule,
        MatDatepickerModule,
        MatNativeDateModule,
        MtxNativeDatetimeModule,
        DragDropModule,
        NgxChartsModule,
        ToastrModule.forRoot(),
        MatSliderModule,
        MatDividerModule,
        MatTableModule,
        ColorPickerModule,
        MatProgressSpinnerModule,
        MatCardModule,
        MatRadioModule,
        ServiceWorkerModule.register('/ngsw-worker.js', {
            enabled: !isDevMode(),
            registrationStrategy: 'registerWhenStable:30000'
        }),
        MinsToDisplayPipe,
        MtxDatetimepickerModule,
        QuillModule.forRoot(),
        StoreModule.forRoot({
          diaryConfig: diaryViewConfigReducer
        }, { metaReducers }),
        ForestComponent,
        FocusPillComponent,
    ], providers: [
        AuthGuard,
        HttpClient,
        HttpService,
        AuthService,
        TaskService,
        TimerService,
        StatisticService,
        StorageService,
        DialogService,
        NotificationsService,
        DiaryService,
        { provide: MAT_DIALOG_DEFAULT_OPTIONS, useValue: { panelClass: 'app-dialog' } },
        { provide: HTTP_INTERCEPTORS, useClass: ErrorInterceptor, multi: true },
        { provide: 'API_URL', useValue: Config.apiUrl },
        { provide: LOCALE_ID, useValue: 'en-CA' },
        provideHttpClient(withInterceptorsFromDi()),
    ] })
export class AppModule {
}
