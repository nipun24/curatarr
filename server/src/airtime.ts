/**
 * TVDB gives a day for each episode, and one time for the show. That time is on the clock of the show's country: US Eastern for
 * the United States, and that of the capital or the largest city elsewhere.
 */
const ZONES: Record<string, string> = {
  are: 'Asia/Dubai', arg: 'America/Argentina/Buenos_Aires', aus: 'Australia/Sydney', aut: 'Europe/Vienna', bel: 'Europe/Brussels', bgr: 'Europe/Sofia',
  bra: 'America/Sao_Paulo', can: 'America/Toronto', che: 'Europe/Zurich', chl: 'America/Santiago', chn: 'Asia/Shanghai', col: 'America/Bogota', cze: 'Europe/Prague',
  deu: 'Europe/Berlin', dnk: 'Europe/Copenhagen', egy: 'Africa/Cairo', esp: 'Europe/Madrid', est: 'Europe/Tallinn', fin: 'Europe/Helsinki', fra: 'Europe/Paris',
  gbr: 'Europe/London', grc: 'Europe/Athens', hkg: 'Asia/Hong_Kong', hrv: 'Europe/Zagreb', hun: 'Europe/Budapest', idn: 'Asia/Jakarta', ind: 'Asia/Kolkata',
  irl: 'Europe/Dublin', isl: 'Atlantic/Reykjavik', isr: 'Asia/Jerusalem', ita: 'Europe/Rome', jpn: 'Asia/Tokyo', kor: 'Asia/Seoul', ltu: 'Europe/Vilnius',
  lva: 'Europe/Riga', mex: 'America/Mexico_City', mys: 'Asia/Kuala_Lumpur', nga: 'Africa/Lagos', nld: 'Europe/Amsterdam', nor: 'Europe/Oslo', nzl: 'Pacific/Auckland',
  pak: 'Asia/Karachi', per: 'America/Lima', phl: 'Asia/Manila', pol: 'Europe/Warsaw', prt: 'Europe/Lisbon', rou: 'Europe/Bucharest', rus: 'Europe/Moscow',
  sau: 'Asia/Riyadh', sgp: 'Asia/Singapore', srb: 'Europe/Belgrade', svk: 'Europe/Bratislava', svn: 'Europe/Ljubljana', swe: 'Europe/Stockholm', tha: 'Asia/Bangkok',
  tur: 'Europe/Istanbul', twn: 'Asia/Taipei', ukr: 'Europe/Kyiv', usa: 'America/New_York', vnm: 'Asia/Ho_Chi_Minh', zaf: 'Africa/Johannesburg',
};

const clocks = new Map<string, Intl.DateTimeFormat>();
/** What the clock in a zone shows at a moment, written as if it were UTC. */
function clock(zone: string, at: number) {
  let f = clocks.get(zone);
  if (!f) clocks.set(zone, f = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'medium' }));
  return Date.parse(`${f.format(at).replace(' ', 'T')}Z`);
}

/** The moment an episode airs, or just its day if the time or the country is not known. */
export function airsAt(day: string, time?: string | null, country?: string | null): string {
  const zone = ZONES[country?.toLowerCase() ?? ''], hm = /^([01]?\d|2[0-3]):([0-5]\d)/.exec(time ?? '');
  const want = zone && hm ? Date.parse(`${day}T${hm[1]!.padStart(2, '0')}:${hm[2]}:00Z`) : NaN;
  if (Number.isNaN(want)) return day;
  // The second step corrects a first guess on the other side of a clock change.
  let at = want;
  for (let i = 0; i < 2; i++) at = want - (clock(zone!, at) - at);
  return new Date(at).toISOString();
}
