/**
 * Rename the page here.
 * TRAJECTORY_LABEL  -> text shown in the nav and page header
 * TRAJECTORY_PATH   -> the route (/{{path}}); keep it url-safe, no leading slash
 * Change these two lines and everything (route, nav link, header, storage key) follows.
 */
export const TRAJECTORY_LABEL = 'Trajectory';
export const TRAJECTORY_PATH = 'trajectory';

/** localStorage keys. Bump a suffix to force that list to re-seed. */
export const TRAJECTORY_STORAGE_KEY = `pk.${TRAJECTORY_PATH}.goals.v1`;
export const TRAJECTORY_HABITS_KEY = `pk.${TRAJECTORY_PATH}.habits.v1`;

/**
 * First day of the plan (ISO yyyy-mm-dd). The habit check-in strip grows forward
 * from this date instead of showing empty weeks that pre-date the plan; once the
 * plan is older than TRAJECTORY_STRIP_DAYS it becomes a rolling window.
 */
export const TRAJECTORY_START = '2026-09-01';
export const TRAJECTORY_STRIP_DAYS = 21;
