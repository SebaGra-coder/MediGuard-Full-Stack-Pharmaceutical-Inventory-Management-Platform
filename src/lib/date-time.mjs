/**
 * Date and time helpers for medication schedules.
 *
 * User-entered calendar dates and HH:mm values are interpreted in Europe/Rome.
 * Database DateTime values remain absolute UTC instants (Prisma Date objects).
 * This keeps browser/server time zones from changing a scheduled local hour.
 */
export const APP_TIME_ZONE = 'Europe/Rome';

const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const timePattern = /^([01]\d|2[0-3]):([0-5]\d)$/;
const formatterCache = new Map();

function getFormatter(timeZone) {
  if (!formatterCache.has(timeZone)) {
    formatterCache.set(timeZone, new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }));
  }
  return formatterCache.get(timeZone);
}

function dateParts(dateString) {
  const match = datePattern.exec(dateString || '');
  if (!match) return null;
  const [, yearText, monthText, dayText] = match;
  const parts = {
    year: Number(yearText),
    month: Number(monthText),
    day: Number(dayText)
  };
  const check = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  if (
    check.getUTCFullYear() !== parts.year ||
    check.getUTCMonth() !== parts.month - 1 ||
    check.getUTCDate() !== parts.day
  ) return null;
  return parts;
}

function zonedParts(instant, timeZone = APP_TIME_ZONE) {
  const values = getFormatter(timeZone).formatToParts(instant);
  return Object.fromEntries(values.map(({ type, value }) => [type, Number(value)]));
}

export function getDateStringInTimeZone(instant = new Date(), timeZone = APP_TIME_ZONE) {
  const parts = zonedParts(instant, timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

export function dateOnlyFromValue(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === 'string') {
    const candidate = value.slice(0, 10);
    return dateParts(candidate) ? candidate : null;
  }
  return null;
}

export function addCalendarDays(dateString, amount) {
  const parts = dateParts(dateString);
  if (!parts || !Number.isInteger(amount)) throw new RangeError('Data o numero di giorni non valido.');
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + amount));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/** Difference in calendar days (toDate - fromDate), independent of time-of-day and host TZ. */
export function differenceInCalendarDays(fromDateString, toDateString) {
  const from = dateParts(fromDateString);
  const to = dateParts(toDateString);
  if (!from || !to) throw new RangeError('Date di calendario non valide.');
  const fromUtc = Date.UTC(from.year, from.month - 1, from.day);
  const toUtc = Date.UTC(to.year, to.month - 1, to.day);
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

/**
 * Convert a local wall-clock date/time to an absolute instant.
 * If the clock time is repeated when DST ends, the earlier occurrence is used.
 * If the clock time does not exist when DST starts, that occurrence moves to
 * the first valid local minute after the clock jump.
 */
export function zonedDateTimeToUtc(dateString, timeString, timeZone = APP_TIME_ZONE) {
  const date = dateParts(dateString);
  const time = timePattern.exec(timeString || '');
  if (!date || !time) return null;

  const hour = Number(time[1]);
  const minute = Number(time[2]);
  const findCandidates = (minutesAfterMidnight) => {
    const target = new Date(Date.UTC(date.year, date.month - 1, date.day, 0, minutesAfterMidnight));
    const targetParts = {
      year: target.getUTCFullYear(), month: target.getUTCMonth() + 1,
      day: target.getUTCDate(), hour: target.getUTCHours(), minute: target.getUTCMinutes()
    };
    const wallClockAsUtc = target.getTime();
    const matches = [];

    // Time-zone offsets are minute-aligned; checking the full practical range
    // handles DST ambiguity without depending on the host machine's zone.
    for (let offsetMinutes = -14 * 60; offsetMinutes <= 14 * 60; offsetMinutes += 15) {
      const candidate = new Date(wallClockAsUtc - offsetMinutes * 60_000);
      const actual = zonedParts(candidate, timeZone);
      if (
        actual.year === targetParts.year && actual.month === targetParts.month &&
        actual.day === targetParts.day && actual.hour === targetParts.hour &&
        actual.minute === targetParts.minute && actual.second === 0
      ) matches.push(candidate);
    }
    return matches.sort((a, b) => a.getTime() - b.getTime());
  };

  const requestedMinutes = hour * 60 + minute;
  const exactCandidates = findCandidates(requestedMinutes);
  if (exactCandidates.length) return exactCandidates[0];

  // During the spring DST jump some local times do not exist. Move that
  // occurrence to the first valid minute after the gap rather than dropping it.
  for (let shift = 1; shift <= 180 && requestedMinutes + shift < 24 * 60; shift += 1) {
    const shifted = findCandidates(requestedMinutes + shift);
    if (shifted.length) return shifted[0];
  }
  return null;
}

export function getStartOfDayUtc(dateString, timeZone = APP_TIME_ZONE) {
  return zonedDateTimeToUtc(dateString, '00:00', timeZone);
}

export function getTodayStartUtc(now = new Date(), timeZone = APP_TIME_ZONE) {
  return getStartOfDayUtc(getDateStringInTimeZone(now, timeZone), timeZone);
}

export function getEndOfDayUtc(dateString, timeZone = APP_TIME_ZONE) {
  const nextDayStart = getStartOfDayUtc(addCalendarDays(dateString, 1), timeZone);
  return nextDayStart ? new Date(nextDayStart.getTime() - 1) : null;
}

export function getTimeStringInTimeZone(instant, timeZone = APP_TIME_ZONE) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).format(instant);
}
