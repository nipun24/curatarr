import { useQuery } from '@tanstack/react-query';
import { CalendarPlus, ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, code, post, readDate, type Episode } from '../api.ts';
import { onAndroid } from '../install.ts';
import { Copy, Dialog, Empty, Head, Load, Poster, say, useAct, useKept } from '../ui.tsx';

type Up = Episode & { titleId: number; show: string };
/** Episodes of one show on one day, such as a whole season released at once. */
interface Drop { first: Up; count: number }
interface Day { date: Date; drops: Drop[] }

const WEEKS = 5;
const range = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

/** Weeks of seven days that start today, so that no column is ever in the past. */
function weeksOf(eps: Up[]): Day[][] {
  const t = new Date();
  const days = Array.from({ length: WEEKS * 7 }, (_, i): Day => ({ date: new Date(t.getFullYear(), t.getMonth(), t.getDate() + i), drops: [] }));
  const byDay = new Map(days.map((d) => [d.date.toDateString(), d]));
  for (const e of [...eps].sort((a, b) => a.show.localeCompare(b.show) || a.season - b.season || a.number - b.number)) {
    const day = byDay.get(readDate(e.airDate!).toDateString()); // the server sends a day either side, as days begin at another time here
    const same = day?.drops.find((d) => d.first.titleId === e.titleId);
    if (same) same.count++; else day?.drops.push({ first: e, count: 1 });
  }
  return Array.from({ length: WEEKS }, (_, i) => days.slice(i * 7, i * 7 + 7));
}

function Item({ d: { first: e, count } }: { d: Drop }) {
  const what = code(e.season, e.number) + (count > 1 ? ` +${count - 1}` : '');
  return <Link to={`/title/${e.titleId}`} title={e.show} aria-label={`${e.show}, ${what}`}><Poster id={e.titleId} title={e.show} /><span className="small num soft">{what}</span></Link>;
}

function Week({ days, today }: { days: Day[]; today: boolean }) {
  return <ol className="week">{days.map(({ date, drops }, i) => <li key={+date} className={`${today && !i ? 'now' : ''} ${drops.length ? '' : 'none'}`}>
    <div className="date"><b className="num">{date.getDate()}</b><span>{today && !i ? 'Today' : date.toLocaleDateString(undefined, { weekday: 'short' })}</span></div>
    {drops.length > 0 && <div className="drops">{drops.map((d) => <Item key={d.first.id} d={d} />)}</div>}
  </li>)}</ol>;
}

function Subscribe({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ['calendar-link'], queryFn: () => post<{ token: string }>('calendar/link') });
  const replace = useAct(() => post('calendar/link', { replace: true }), () => say('The old link no longer works'));
  return <Dialog title="Subscribe to your calendar" onClose={onClose}>
    <p className="soft">New episodes appear in your calendar app and stay up to date.</p>
    <Load q={q}>{({ token }) => { const link = `${location.origin}/feeds/${token}/calendar.ics`; return <>
      {!onAndroid && <a className="btn main" href={link.replace(/^https?:/, 'webcal:')}>Open in calendar app</a>}
      <Copy label="Calendar link" value={link} />
      <p className="small soft">Anyone with this link can see the episodes on your calendar. Google Calendar can only read it if this address can be reached from the internet: add it there on a computer, under Other calendars, From URL.</p>
      <div><button className="btn quiet" disabled={replace.isPending} onClick={() => replace.mutate()}>Replace this link</button></div>
    </>; }}</Load>
  </Dialog>;
}

/** The next five weeks of the shows somebody watches or plans to watch, a week at a time. */
export function Calendar() {
  const q = useQuery({ queryKey: ['calendar'], queryFn: () => api<Up[]>('calendar') });
  const [at, setAt] = useKept('week', 0);
  const [subscribe, setSubscribe] = useState(false);
  return <><Head title="Calendar" sub="Your shows, five weeks ahead."><button className="btn" onClick={() => setSubscribe(true)}><CalendarPlus size={17} />Subscribe</button></Head>
    <Load q={q}>{(eps) => {
      const weeks = weeksOf(eps), days = weeks[at]!;
      if (!weeks.flat().some((d) => d.drops.length)) return <Empty title="Nothing in the next five weeks" text="Episodes appear here once you watch a show that is still running, or put it on your watchlist." />;
      return <><div className="weeks">
        <button className="btn icon" aria-label="Previous week" disabled={!at} onClick={() => setAt(at - 1)}><ChevronLeft size={18} /></button>
        <h2 className="num" aria-live="polite">{range.formatRange(days[0]!.date, days[6]!.date)}</h2>
        <button className="btn icon" aria-label="Next week" disabled={at === WEEKS - 1} onClick={() => setAt(at + 1)}><ChevronRight size={18} /></button>
      </div><Week days={days} today={!at} /></>;
    }}</Load>
    {subscribe && <Subscribe onClose={() => setSubscribe(false)} />}
  </>;
}
