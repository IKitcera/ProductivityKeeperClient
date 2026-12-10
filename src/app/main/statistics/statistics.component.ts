import {AfterViewInit, Component, ElementRef, Input, OnDestroy, ViewChild} from '@angular/core';
import {StatisticService} from "../../core/services/statisticService";
import {UserStatistic} from "../../core/models/user-statistic.model";
import {GaugeComponent, LegendPosition, LineChartComponent, PieChartComponent} from "@swimlane/ngx-charts"
import {BehaviorSubject, tap} from "rxjs";
import {Category} from "../../core/models/category.model";
import {DonePerDay} from "../../core/models/done-per-day.model";
import {filter} from "rxjs/operators";
import {ChartHubService} from "../../core/services/hubs/chart-hub.service";
import {untilDestroyed} from "../../core/services/until-destroyed";
import {SignalRService} from "../../core/services/hubs/signalr.service";
import {ForestPlant, ForestSpecies} from "../../common-components/forest/forest.component";
import {TaskItem} from "../../core/models/task.model";

@Component({
    selector: 'app-statistics',
    templateUrl: './statistics.component.html',
    styleUrls: ['./statistics.component.css'],
    providers: [ChartHubService],
    standalone: false
})
export class StatisticsComponent implements OnDestroy, AfterViewInit {

  @ViewChild('gChart', {read: ElementRef, static: true}) gChart: GaugeComponent;
  @ViewChild('lChart') lChart: LineChartComponent;
  @ViewChild('pChart') pChart: PieChartComponent;

 // @Input() statistic: UserStatistic;

  @Input() set activeCtg(category: Category) {
    this.activeCategory = category;
    this.populateDonutChart();
  }

  /** every repeatable task across the unit — one growing tree each */
  @Input() set repeatTasks(list: TaskItem[] | null) {
    this.forestPlants = this.buildForest(list || []);
  }

  /** completed one-time tasks don't grow a tree, but they light a celebration mote */
  @Input() set doneRegularCount(count: number | null) {
    this.taskGlowCount = count || 0;
  }
  taskGlowCount = 0;

  private activeCategory: Category;
  public statisticSource$ = this.analytic.getStatistics();
  public statistic$ = new BehaviorSubject<UserStatistic>(null);

  // TODO: Replace with behaviour subj
  isLoading = false;
  lineChartScale = 1;
  single = [{'name': '', 'value': 0}];
  multi = [
    {
      'name': '',
      'series': [
        {
          "name": '',
          "value": 0
        }
      ]
    }
  ];

  donutChartData = [
    {
      "name": 'Done',
      value: 0
    },
    {
      "name": 'Not done',
      value: 0
    },
    {
      "name": 'Expired',
      value: 0
    },
  ];

  legend = true;
  legendPosition = LegendPosition.Below;

  forestPlants: ForestPlant[] = [];

  SelectedChart = SelectedChart;
  selectedChart = SelectedChart.Gauge;

  constructor(
    private analytic: StatisticService,
    private chartHub: ChartHubService
  ) {
    this.statisticSource$.pipe(
      tap(stat => this.statistic$.next(stat)),
      untilDestroyed(this)
    ).subscribe();

    this.chartHub.statistic$.pipe(
      tap(stat => this.statistic$.next(stat)),
      untilDestroyed(this)
    ).subscribe();

    this.statistic$.pipe(
      untilDestroyed(this)
    ).subscribe();


    this.chartHub.start();
  }


  ngAfterViewInit() {
    this.statistic$.pipe(
      filter(x => !!x),
      tap(statistic => {
        this.single = [
          {
            "name": "Today",
            "value": statistic.percentOfDoneToday * 100
          },
          {
            "name": "Total",
            "value": statistic.percentOfDoneTotal * 100
          }
        ];

        if (this.gChart) {
          this.gChart.textValue = Math.round(statistic.percentOfDoneToday * 100) + ' % / \n' +
            Math.round(statistic.percentOfDoneTotal * 100) + ' %';
          this.gChart.scaleText(true);

        }

        this.scaleLinearGraphicsData(this.lineChartScale);
      })
    ).subscribe();
  }


  ngOnDestroy() {
    this.chartHub.stop();
  }

  /**
   * Deleting a task only archives a status stub server-side (no text, no repeat
   * progress survives) — so once a repeatable task's tree is gone from the API
   * response there's no way to recover it. We keep our own snapshot of every
   * repeatable task's last-known growth in localStorage so its tree stays in the
   * forest (marked "· archived") instead of vanishing the moment the task is deleted.
   * Entries untouched for 60+ days are pruned so the forest doesn't grow forever.
   */
  private readonly forestSnapshotKey = 'pk.forest.tasks.snapshot.v1';
  private static readonly FOREST_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
  private static readonly FOREST_MAX_TREES = 24;

  private buildForest(tasks: TaskItem[]): ForestPlant[] {
    const species: ForestSpecies[] = ['round', 'bush', 'pine', 'birch'];
    const now = Date.now();
    const snapshot = this.readForestSnapshot();

    const liveIds = new Set<string>();
    for (const t of tasks) {
      if (!t || !t.isRepeatable) continue;
      const id = 'rt:' + t.id;
      liveIds.add(id);
      const done = Math.max(0, t.goalRepeatCount || 0);
      const target = t.timesToRepeat && t.timesToRepeat > 0 ? t.timesToRepeat : done + 4;
      const ratio = Math.min(1, done / target);
      snapshot[id] = {
        label: t.text + (t.timesToRepeat > 0 ? ` — ${done}/${t.timesToRepeat}` : ` — ${done}`),
        dormant: done === 0 && !t.isChecked,
        growth: Math.min(1, 0.14 + ratio * 0.7 + (t.isChecked ? 0.16 : 0)),
        ts: now,
      };
    }

    for (const id of Object.keys(snapshot)) {
      if (!liveIds.has(id) && now - snapshot[id].ts > StatisticsComponent.FOREST_MAX_AGE_MS) {
        delete snapshot[id];
      }
    }
    this.writeForestSnapshot(snapshot);

    return Object.keys(snapshot)
      .sort((a, b) => snapshot[b].ts - snapshot[a].ts)
      .slice(0, StatisticsComponent.FOREST_MAX_TREES)
      .map((id, i) => ({
        id,
        label: snapshot[id].label + (liveIds.has(id) ? '' : ' · archived'),
        species: species[i % species.length],
        dormant: snapshot[id].dormant,
        growth: snapshot[id].growth,
      }));
  }

  private readForestSnapshot(): Record<string, {label: string; dormant: boolean; growth: number; ts: number}> {
    try {
      const raw = localStorage.getItem(this.forestSnapshotKey);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeForestSnapshot(snapshot: Record<string, unknown>): void {
    try {
      localStorage.setItem(this.forestSnapshotKey, JSON.stringify(snapshot));
    } catch {
      /* private mode / quota — ignore */
    }
  }

  getGaugeText(): string {
    return this.statistic$.value ? Math.round(this.statistic$.value.percentOfDoneToday * 100) + ' % / \n' +
      Math.round(this.statistic$.value.percentOfDoneTotal * 100) + ' %' :
      '-0%-/-0%-';
  }

  public populateDonutChart(): void {
    if (!this.activeCategory) return;

    if (this.pChart)
      this.pChart.margins = [0, 0, 0, 0];
    const tasks = (this.activeCategory.subcategories || []).map(s => s.tasks || []).flat();

    this.donutChartData = [
      {
        "name": 'Done',
        value: tasks.filter(t => t.isChecked).length || 0
      },
      {
        "name": 'Not done',
        value: tasks.filter(t => !t.isChecked).length || 0
      },
      {
        "name": 'Expired',
        value: tasks.filter(t => (t.deadline && t.doneDate && new Date(t.doneDate) >= new Date(t.deadline))
          || (!t.doneDate && t.deadline && new Date(t.deadline) < new Date() && !t.isChecked)).length || 0
      },
    ];
  }

  getCustomColors() {
    return [
      {"name": "Done", "value": "#32a88b"},
      {"name": "Not done", "value": "#93a39f"},
      {"name": "Expired", "value": "#d66d4d"}
    ]
  }

  scaleLinearGraphicsData(scaleWeek: number): void {
    this.lineChartScale = scaleWeek;

    const initData = this.statistic$.value.perDayStatistic;
    const thresholdDate = new Date();
    thresholdDate.setDate(new Date().getDate() - 7 * scaleWeek - 1);

    let filteredByDate = initData.filter(pd => new Date(pd.date) > thresholdDate);
    let resultChartData = filteredByDate;

    if (filteredByDate.length > 10) {
      resultChartData = [];

      let min = new Date(filteredByDate[0].date);
      let max = new Date(filteredByDate[filteredByDate.length - 1].date);

      const differenceInDays = (max.getTime() - min.getTime()) / (1000 * 3600 * 24);
      let step = Math.round((differenceInDays < 7 * scaleWeek ? differenceInDays : (7 * scaleWeek - differenceInDays)) / 10);

      let lastDonePerDay = new DonePerDay();
      lastDonePerDay.date = new Date(filteredByDate[0].date);
      lastDonePerDay.date.setDate(lastDonePerDay.date.getDate() + step);

      let minDate = new Date(min);

      for (let i = 0; i < 10; i++) {
        const upRangeDate = new Date(minDate);
        upRangeDate.setDate(upRangeDate.getDate() + step);

        const filteredByDateRange = filteredByDate.filter(dpd =>
          (new Date(dpd.date) >= minDate && new Date(dpd.date) <= upRangeDate));

        const resultItem = new DonePerDay();
        resultItem.date = upRangeDate;
        resultItem.countOfDone = filteredByDateRange
          .map(ite => ite.countOfDone)
          .reduce((x, y) => {
            const value = x + y;
            return value && !isNaN(value) ? value : 0;
          }, 0);
        if (resultItem.countOfDone > 0) {
          resultItem.countOfDone /= filteredByDateRange.length;
        }
        resultChartData.push(resultItem);
        minDate = upRangeDate;
      }
    }
    this.setLinearChart(resultChartData, scaleWeek);
  }

  private setLinearChart(data: DonePerDay[], scaleWeek: number) {
    const formatDate = (date: Date) => date.toLocaleDateString('uk');
      this.multi = [
      {
        'name': 'Tasks/Day',
        'series': data.map(pd => {
          const date = new Date(pd.date);
          const tomorrowDate = new Date(pd.date);
          tomorrowDate.setDate(date.getDate() + 1);
          const sliceVal = scaleWeek > 4 ||
          formatDate(tomorrowDate).slice(0, 2) === '01' ||
          formatDate(date).slice(0, 2) === '01' ? 5 : 2;
          return {
            "name": formatDate(date).slice(0, sliceVal),
            "value": pd.countOfDone
          }
        })
      }
    ];
  }
}


export enum SelectedChart {
  Gauge,
  Line,
  Donut
}


