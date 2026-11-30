/**
 * Business days. A day turns over at `dayStartsAt` in the restaurant's own time
 * zone, so a bill settled at 1am counts towards the evening it belongs to —
 * whatever the clock setting of the computer doing the sums.
 */
const formatters = new Map();

function parts(at, timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-CA', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return Object.fromEntries(formatters.get(timeZone).formatToParts(at).map((p) => [p.type, p.value]));
}

export function businessDay(at, settings) {
  const p = parts(at, settings.timeZone);
  return Number(p.hour) < settings.dayStartsAt
    ? shiftDay(`${p.year}-${p.month}-${p.day}`, -1)
    : `${p.year}-${p.month}-${p.day}`;
}

/** Calendar arithmetic in UTC, so daylight saving can never skip a day. */
export function shiftDay(day, by) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + by)).toISOString().slice(0, 10);
}

export function stamp(at, settings) {
  const p = parts(at, settings.timeZone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

export const clockTime = (at, settings) => stamp(at, settings).slice(11, 16);

export const isDay = (text) =>
  /^\d{4}-\d{2}-\d{2}$/.test(text || '') && !Number.isNaN(Date.parse(text)) && shiftDay(text, 0) === text;
