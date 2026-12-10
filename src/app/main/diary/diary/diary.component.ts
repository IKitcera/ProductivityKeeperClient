import {Component, computed, OnDestroy} from '@angular/core';
import {DatePipe} from "@angular/common";
import {MatButtonToggle, MatButtonToggleGroup} from "@angular/material/button-toggle";
import {FormsModule} from "@angular/forms";
import {MatIconButton} from "@angular/material/button";
import {MatIcon} from "@angular/material/icon";
import {WriteDiaryRecordDialogComponent} from "./write-diary-record-dialog/write-diary-record-dialog.component";
import {MatDialog} from "@angular/material/dialog";
import {BehaviorSubject, filter, map, ReplaySubject, Subject, switchMap, take, tap} from "rxjs";
import {MatMenu, MatMenuItem, MatMenuTrigger} from "@angular/material/menu";
import {ViewDiaryRecordDialogComponent} from "./view-diary-record-dialog/view-diary-record-dialog.component";
import {DiaryItemDto, DiaryService} from "../../../core/services/diary.service";
import {
  SimpleConfirmationDialogComponent
} from "../../../common-components/simple-confirmation-dialog/simple-confirmation-dialog.component";
import {ToastrService} from "ngx-toastr";
import {toSignal} from "@angular/core/rxjs-interop";
import {untilDestroyed} from "../../../core/services/until-destroyed";
import {Store} from '@ngrx/store';
import {selectDiaryViewConfig} from './store/diary-view-config.selectors';
import {setDiaryViewConfig} from './store/diary-view-config.actions';
import {DiaryViewConfigState} from './store/diary-view-config.state';
import {gradients} from "./diary-gradient-config";
import {DiaryPreviewItem} from "../../../core/models/diary-preview-item";

@Component({
  selector: 'app-diary',
  imports: [
    DatePipe,
    MatButtonToggleGroup,
    MatButtonToggle,
    FormsModule,
    MatIconButton,
    MatIcon,
    MatMenuTrigger,
    MatMenu,
    MatMenuItem,
  ],
  templateUrl: './diary.component.html',
  styleUrl: './diary.component.scss'
})
export class DiaryComponent implements OnDestroy {
  private diaryViewConfigSignal = this.store.selectSignal(selectDiaryViewConfig);
  /** always resolve to the exact object from `gradients` so mat-button-toggle-group
      (which matches its value by reference) can highlight the active swatch even
      after the store is rehydrated from localStorage into a fresh object */
  public diaryViewConfig = computed(() => {
    const stored = this.diaryViewConfigSignal();
    return gradients.find(g => g.name === stored?.name) ?? gradients[5];
  });

  private listReloadingSubject$ = new BehaviorSubject<void>(null);
  public items = toSignal<DiaryPreviewItem[]>(this.listReloadingSubject$.pipe(
    switchMap(_ => this.diaryService.getAll()),
    untilDestroyed(this)
  ));

  constructor(private dialog: MatDialog,
              private diaryService: DiaryService,
              private toastr: ToastrService,
              private store: Store<{diaryConfig: DiaryViewConfigState}>) {

  }

  public ngOnDestroy() {

  }

  public onGradientChange(config: DiaryViewConfig) {
    this.store.dispatch(setDiaryViewConfig({config}));
  }

  protected viewDiaryRecord(item: DiaryPreviewItem) {
    this.dialog.open<ViewDiaryRecordDialogComponent, number>(ViewDiaryRecordDialogComponent, {
      panelClass: 'diary-dialog',
      width: 'min(680px, 92vw)',
      maxHeight: '80vh',
      data: item.id,
    }).afterClosed().pipe(
      take(1)
    ).subscribe();
  }

  protected editDiaryRecord(item?: DiaryPreviewItem) {
    this.dialog.open<WriteDiaryRecordDialogComponent, number>(WriteDiaryRecordDialogComponent, {
      panelClass: 'diary-dialog',
      width: 'min(680px, 92vw)',
      maxHeight: '85vh',
      data: item?.id,
    }).afterClosed().pipe(
      take(1),
      filter(x => !!x),
      switchMap(diaryRecord => diaryRecord?.id
        ? this.diaryService.update(diaryRecord.id, diaryRecord)
        : this.diaryService.create(diaryRecord)
      ),
      tap(_ => {
        this.toastr.success(`Diary record was ${item ? 'updated' : 'created'} successfully`);
        this.listReloadingSubject$.next();
      })
    ).subscribe();
  }

  protected deleteDiaryRecord(item: DiaryPreviewItem) {
    return this.dialog.open<SimpleConfirmationDialogComponent>(SimpleConfirmationDialogComponent, {
      data: {
        label: 'Are u sure you want to delete this diary record? This action cannot be undone.',
      }
    }).afterClosed().pipe(
      take(1),
      filter(Boolean),
      switchMap(_ => this.diaryService.delete(item.id)),
      tap(_ => {
        this.toastr.success('Diary record deleted successfully');
        this.listReloadingSubject$.next();
      })
    ).subscribe();
  }

  protected readonly gradients = gradients;
}

export interface DiaryViewConfig {
  name: string;
  /** feeds only the mood swatch's own preview now — the page stays on the app's dark surface */
  backgroundImage: string;
  /** the one colour from that mood that's allowed onto the page itself (header glow, avatar ring) */
  accentColor: string;
}

export interface DiaryRecord {
  id: number;
  title: string;
  content: string;
  createdAt: Date;
  imageUrl?: string;
}

