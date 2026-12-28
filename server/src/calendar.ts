import type { User } from './auth.ts';
import { randomToken } from './crypto.ts';
import { run } from './db.ts';
import { upcoming } from './tracking.ts';

/** The secret in somebody's calendar link. It is made when they first ask for it. */
export function calendarToken(user: User, replace: boolean) {
  if (user.calendar_token && !replace) return user.calendar_token;
  const token = randomToken(18);
  run('UPDATE users SET calendar_token = ? WHERE id = ?', token, user.id);
  return token;
}

const text = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d+/g, '');
/** The format allows 75 bytes a line. The rest continues on lines that start with a space. */
function fold(line: string) {
  let out = '', used = 0;
  for (const c of line) {
    const n = Buffer.byteLength(c);
    if (used + n > 75) { out += '\r\n '; used = 1; }
    out += c; used += n;
  }
  return out;
}
const two = (n: number) => String(n).padStart(2, '0');

/** Upcoming episodes as an iCalendar file. A show's episodes that come out together are one entry. */
export function calendarFile(userId: number, base: string) {
  const drops: { e: ReturnType<typeof upcoming>[number]; count: number }[] = [];
  for (const e of upcoming(userId)) {
    const same = drops.find((d) => d.e.title_id === e.title_id && d.e.air_date === e.air_date);
    if (same) same.count++; else drops.push({ e, count: 1 });
  }
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Curatarr//Calendar//EN', 'METHOD:PUBLISH', 'NAME:Curatarr', 'X-WR-CALNAME:Curatarr', 'REFRESH-INTERVAL;VALUE=DURATION:PT6H', 'X-PUBLISHED-TTL:PT6H'];
  for (const { e, count } of drops) {
    const at = e.air_date!, start = new Date(at);
    // TVmaze gives noon UTC to an episode whose time it does not know.
    const timed = at.length > 10 && !/T12:00:00(\.000)?Z$/.test(at);
    const nextDay = new Date(Date.parse(at.slice(0, 10)) + 86400_000);
    lines.push('BEGIN:VEVENT', `UID:${e.title_id}-${e.season}x${e.number}@curatarr`, `DTSTAMP:${stamp(new Date())}`,
      ...(timed
        ? [`DTSTART:${stamp(start)}`, `DTEND:${stamp(new Date(+start + (e.runtime || 30) * count * 60_000))}`]
        : [`DTSTART;VALUE=DATE:${at.slice(0, 10).replaceAll('-', '')}`, `DTEND;VALUE=DATE:${stamp(nextDay).slice(0, 8)}`]),
      `SUMMARY:${text(`${e.show} S${two(e.season)}E${two(e.number)}${count > 1 ? ` and ${count - 1} more` : ''}`)}`,
      `URL:${base}/title/${e.title_id}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  return [...lines, 'END:VCALENDAR', ''].map(fold).join('\r\n');
}
