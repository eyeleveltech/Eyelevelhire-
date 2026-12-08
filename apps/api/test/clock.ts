// The tests run on a controlled clock, but new rows and tasks are stamped by the real one (the database's now()).
// A test clock behind the real date leaves every task "not due yet", so the tests start on the first weekday
// (Monday to Friday) after today: always ahead of the real clock, and at most three days ahead.
const DAY = 86_400_000;

function firstWeekdayAfterToday(): Date {
  const today = new Date();
  let d = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) + DAY;
  while ([0, 6].includes(new Date(d).getUTCDay())) d += DAY;
  return new Date(d);
}

const DAY0 = firstWeekdayAfterToday();

/** "YYYY-MM-DD" of the test's first day, plus some days. */
export const testYmd = (days = 0) => new Date(DAY0.getTime() + days * DAY).toISOString().slice(0, 10);

/** A moment on a test day, given as UTC time ("04:30" is 10:00 in Chennai). */
export const testAt = (days: number, utcTime: string) => new Date(`${testYmd(days)}T${utcTime}:00Z`);
