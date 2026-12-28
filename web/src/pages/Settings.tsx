import { useQuery } from '@tanstack/react-query';
import { LogOut, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useParams } from 'react-router';
import { api, bytes, client, countryName, del, fmtAgo, fmtDate, num, post, put, type User } from '../api.ts';
import { useInstall } from '../install.ts';
import { Check_, Confirm, Copy, Dialog, Field, Head, Load, say, sayError, Seg, useAct, usePageName, Version } from '../ui.tsx';

const TABS: [string, string][] = [['profile', 'Profile'], ['apps', 'Sonarr and Radarr'], ['media', 'Plex and Jellyfin'], ['users', 'Users'], ['sign-on', 'Single sign-on'], ['services', 'Services'], ['lists', 'Popular lists'], ['system', 'System']];
export function Settings({ user, onLeave }: { user: User; onLeave: () => void }) {
  const { tab = 'profile' } = useParams();
  const admin = user.role === 'admin';
  const at = !admin ? 'profile' : tab === 'plex' ? 'media' : tab; // Plex had a page of its own
  usePageName(at === 'profile' ? 'Settings' : `${TABS.find(([t]) => t === at)?.[1] ?? 'Settings'} settings`);
  return <><Head title="Settings"><Link className="btn quiet" to="/import">Import</Link><button className="btn quiet" onClick={onLeave}><LogOut size={16} />Sign out</button></Head>
    {admin && <div className="seg" style={{ marginBottom: 28 }}>{TABS.map(([t, l]) => <NavLink key={t} to={`/settings/${t}`} className={() => (t === at ? 'active' : '')}>{l}</NavLink>)}</div>}
    <div className="settings">{at === 'apps' ? <Apps /> : at === 'media' ? <Media /> : at === 'users' ? <Users me={user} /> : at === 'sign-on' ? <SignOn /> : at === 'services' ? <Services /> : at === 'lists' ? <PopularLists /> : at === 'system' ? <System /> : <Profile />}</div><p className="small soft" style={{ marginTop: 28 }}>Curatarr <Version /></p></>;
}
const Form = ({ onSubmit, children, busy, label = 'Save' }: { onSubmit: () => void; children: ReactNode; busy?: boolean; label?: string }) => <form className="panel stack" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>{children}<div><button className="btn main" disabled={busy}>{busy ? 'Working…' : label}</button></div></form>;
const useForm = <T extends object>(init: T) => { const [f, set] = useState(init); return [f, (p: Partial<T>) => set((x) => ({ ...x, ...p }))] as const; };
const useAuth = () => client.getQueryData<{ oidc: { name: string } | null; localLogin: boolean }>(['auth']);

function Profile() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api('me') });
  return <Load q={me}>{(m) => <ProfileForm m={m} />}</Load>;
}
const THEME = 'curatarr.theme';
/** Kept in the browser, as a phone and a desk by the window may want different ones. */
function Appearance() {
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem(THEME) ?? 'auto'; } catch { return 'auto'; } });
  const choose = (t: string) => { try { if (t === 'auto') localStorage.removeItem(THEME); else localStorage.setItem(THEME, t); } catch { /* private window */ } setTheme(t); dispatchEvent(new Event('storage')); };
  return <div className="panel stack"><h2>Appearance</h2><div><Seg label="Theme" value={theme} options={[['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']]} onChange={choose} /></div><p className="small soft">Automatic follows this device. The choice counts for this browser only.</p></div>;
}
function Install() {
  const app = useInstall();
  if (!app) return null;
  return <div className="panel stack"><h2>Put Curatarr on your home screen</h2>
    <p className="soft">{{ ask: 'It opens like any other app, full screen and without the browser around it.', ios: 'In Safari, tap Share, then Add to Home Screen.', menu: 'Look for Install, or Add to Home Screen, in your browser’s menu.', https: 'This needs an https address. Yours starts with http.' }[app.how]}</p>
    {app.how === 'ask' && <div><button className="btn main" onClick={app.run}>Install</button></div>}</div>;
}
/** Kept with the account, so that a title has the same rating on every device. */
function AgeRatings({ country }: { country: string }) {
  const q = useQuery({ queryKey: ['age-ratings', 'movie', 'US'], queryFn: () => api<{ countries: string[] }>('age-ratings?kind=movie&country=US'), staleTime: 6e5 });
  const save = useAct(async (c: string) => { await api('me', 'PATCH', { country: c }); await client.invalidateQueries({ queryKey: ['auth'] }); }, 'Saved');
  const all = [...new Set([country, 'US', ...(q.data?.countries ?? [])])].map((c) => [c, countryName(c)] as const).sort((a, b) => a[1].localeCompare(b[1]));
  return <div className="panel stack"><h2>Age ratings</h2><Field label="Country" hint="Titles without a rating there show the American one."><select value={country} disabled={save.isPending} onChange={(e) => save.mutate(e.target.value)}>{all.map(([c, name]) => <option key={c} value={c}>{name}</option>)}</select></Field></div>;
}
function ProfileForm({ m }: { m: any }) {
  const auth = useAuth();
  const [name, setName] = useState(m.displayName);
  const [pw, setPw] = useForm({ current: '', password: '' });
  const [key, setKey] = useState('');
  const save = useAct(() => api('me', 'PATCH', { displayName: name }), 'Saved');
  const suggest = useAct((on: boolean) => api('me', 'PATCH', { suggestions: on }), 'Saved'), again = useAct(() => del('me/rejected'), 'They can be suggested again');
  const change = useAct(() => post('me/password', pw), () => { setPw({ current: '', password: '' }); say('Password changed. Other devices are signed out.'); });
  const make = useAct(() => post('me/api-key'), (r) => setKey(r.key));
  const revoke = useAct(() => del('me/api-key'), () => { setKey(''); say('The API key no longer works'); });
  return <>
    <Form onSubmit={() => save.mutate()} busy={save.isPending}><h2>{m.username}</h2><Field label="Display name"><input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field></Form>
    <Install />
    <Appearance />
    <AgeRatings country={m.country} />
    <div className="panel stack"><h2>Suggestions</h2><Check_ label="Suggest things to watch on Home" value={m.suggestions} onChange={(v) => suggest.mutate(v)} /><p className="small soft">Chosen from what you watch, on this server. If a TMDB key is set, TMDB is asked which titles go with your favourites. It sees those titles, but not your name, dates or ratings.</p>{m.rejected > 0 && <div><button className="btn" onClick={() => again.mutate()}>Allow the {num(m.rejected)} you turned down</button></div>}</div>
    {auth?.localLogin && <Form onSubmit={() => change.mutate()} busy={change.isPending} label={m.hasPassword ? 'Change password' : 'Set password'}><h2>Password</h2>{m.hasPassword && <Field label="Current password"><input type="password" required autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ current: e.target.value })} /></Field>}<Field label="New password" hint="At least 10 characters."><input type="password" required minLength={10} autoComplete="new-password" value={pw.password} onChange={(e) => setPw({ password: e.target.value })} /></Field></Form>}
    {auth?.oidc && <div className="panel stack"><h2>{auth.oidc.name}</h2><p className="soft">{m.identities.length ? 'This account is linked. You can sign in either way.' : 'Link it to sign in to this account without a password.'}</p>{!m.identities.length && <div><a className="btn" href="/api/v1/auth/oidc/link">Link {auth.oidc.name}</a></div>}</div>}
    <div className="panel stack"><h2>API key</h2><p className="soft">For Tautulli, Jellyfin, Home Assistant and scripts. Send it in the X-Api-Key header.</p>{key && <><Copy label="API key" value={key} /><p className="small soft">Copy it now. It is not shown again.</p></>}<div className="row"><button className="btn" onClick={() => make.mutate()}>{m.hasApiKey ? 'Replace key' : 'Create key'}</button>{m.hasApiKey && <button className="btn quiet danger" onClick={() => revoke.mutate()}>Revoke</button>}</div></div>
  </>;
}

function Apps() {
  const q = useQuery({ queryKey: ['arr'], queryFn: () => api<any[]>('arr') });
  const [edit, setEdit] = useState<any>(), [gone, setGone] = useState<any>();
  const remove = useAct((i: any) => del(`arr/${i.id}`), 'Disconnected');
  return <><p className="soft">Curatarr reads what each library holds, borrows posters and summaries from it, and can add titles from your lists.</p>
    <Load q={q}>{(d) => <>{d.map((i) => <div key={i.id} className="panel row between"><div><h3>{i.name}</h3><p className="small soft">{i.url}<br />{num(i.library)} titles, synced {fmtAgo(i.syncedAt)}{!i.enabled && ', paused'}</p>{i.error && <p className="small bad">{i.error}</p>}{(!i.rootFolder || !i.qualityProfileId) && <p className="small bad">Choose a folder and quality profile before sending titles.</p>}</div><div className="row"><button className="btn" onClick={() => setEdit(i)}>Edit</button><button className="btn quiet danger" onClick={() => setGone(i)}>Disconnect</button></div></div>)}
      <div className="row"><button className="btn main" onClick={() => setEdit({ type: 'radarr', name: 'Radarr' })}>Connect Radarr</button><button className="btn main" onClick={() => setEdit({ type: 'sonarr', name: 'Sonarr' })}>Connect Sonarr</button></div></>}</Load>
    {edit && <ArrDialog i={edit} onClose={() => setEdit(undefined)} />}
    {gone && <Confirm title={`Disconnect ${gone.name}?`} text="Lists stop being sent to it. Nothing is removed from the app itself." action="Disconnect" onYes={() => remove.mutate(gone)} onClose={() => setGone(undefined)} />}</>;
}
function ArrDialog({ i, onClose }: { i: any; onClose: () => void }) {
  const [f, set] = useForm({ type: i.type, name: i.name, url: i.url ?? '', webUrl: i.webUrl ?? '', apiKey: '', qualityProfileId: i.qualityProfileId ?? null, rootFolder: i.rootFolder ?? null, monitored: i.monitored ?? true, searchOnAdd: i.searchOnAdd ?? false, minimumAvailability: i.minimumAvailability ?? 'released', tags: i.tags ?? [], enabled: i.enabled ?? true });
  const [o, setO] = useState<any>();
  const test = useAct(() => post('arr/test', { id: i.id, type: f.type, url: f.url, apiKey: f.apiKey || undefined }), (r) => { setO(r); set({ qualityProfileId: f.qualityProfileId ?? r.profiles[0]?.id ?? null, rootFolder: f.rootFolder ?? r.rootFolders[0]?.path ?? null }); });
  useEffect(() => { if (i.id) test.mutate(); }, []);
  const save = useAct(() => (i.id ? put(`arr/${i.id}`, { ...f, apiKey: f.apiKey || undefined }) : post('arr', f)), () => { say(`${f.name} connected`); onClose(); });
  return <Dialog title={i.id ? `Edit ${i.name}` : `Connect ${i.name}`} onClose={onClose}><form className="stack" onSubmit={(e) => { e.preventDefault(); if (o) save.mutate(); else test.mutate(); }}>
    <Field label="Name"><input required value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
    <Field label="Address" hint="As seen from the Curatarr container. In the same Docker network, use the container name."><input type="url" required placeholder={f.type === 'radarr' ? 'http://radarr:7878' : 'http://sonarr:8989'} value={f.url} onChange={(e) => { set({ url: e.target.value }); setO(undefined); }} /></Field>
    <Field label="API key" hint={i.id ? 'Leave empty to keep the saved key.' : 'In Settings, General.'}><input type="password" autoComplete="off" required={!i.id} value={f.apiKey} onChange={(e) => { set({ apiKey: e.target.value }); setO(undefined); }} /></Field>
    {o && <><Field label={`Address you open ${f.type === 'radarr' ? 'Radarr' : 'Sonarr'} at`} hint="For the Open button on a title. Needed when the address above is a container name, or when you are away from home."><input type="url" placeholder={f.url} value={f.webUrl} onChange={(e) => set({ webUrl: e.target.value.trim() })} /></Field><div className="two"><Field label="Quality profile"><select value={f.qualityProfileId ?? ''} onChange={(e) => set({ qualityProfileId: Number(e.target.value) || null })}><option value="">Choose…</option>{o.profiles.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field><Field label="Root folder"><select value={f.rootFolder ?? ''} onChange={(e) => set({ rootFolder: e.target.value || null })}><option value="">Choose…</option>{o.rootFolders.map((p: any) => <option key={p.path} value={p.path}>{p.path}{p.freeSpace ? ` (${bytes(p.freeSpace)} free)` : ''}</option>)}</select></Field></div>
      {f.type === 'radarr' && <Field label="Download once it is"><select value={f.minimumAvailability} onChange={(e) => set({ minimumAvailability: e.target.value })}><option value="announced">Announced</option><option value="inCinemas">In cinemas</option><option value="released">Released</option></select></Field>}
      {o.tags.length > 0 && <div className="field">Tags<div className="chips">{o.tags.map((t: any) => <button type="button" key={t.id} className={`chip ${f.tags.includes(t.id) ? 'in' : ''}`} aria-pressed={f.tags.includes(t.id)} onClick={() => set({ tags: f.tags.includes(t.id) ? f.tags.filter((x: number) => x !== t.id) : [...f.tags, t.id] })}>{t.label}</button>)}</div></div>}
      <Check_ label="Monitor added titles" value={f.monitored} onChange={(monitored) => set({ monitored })} /><Check_ label="Search for downloads right away" value={f.searchOnAdd} onChange={(searchOnAdd) => set({ searchOnAdd })} /><Check_ label="Keep in sync" value={f.enabled} onChange={(enabled) => set({ enabled })} /></>}
    <div><button className="btn main" disabled={test.isPending || save.isPending}>{test.isPending ? 'Connecting…' : o ? 'Save' : 'Connect'}</button></div></form></Dialog>;
}

const busyJob = (j: any) => j?.status === 'running' || j?.status === 'queued';
/** One of the two is enough, so the one in use opens first. */
function Media() {
  const plex = useServer('plex'), jellyfin = useServer('jellyfin');
  const [pick, setPick] = useState<'plex' | 'jellyfin'>();
  const at = pick ?? (jellyfin.data?.connected && !plex.data?.connected ? 'jellyfin' : 'plex');
  if (!pick && (plex.isPending || jellyfin.isPending)) return <p className="soft" role="status">Loading…</p>;
  return <><div><Seg label="Media server" value={at} onChange={setPick} options={[['plex', 'Plex'], ['jellyfin', 'Jellyfin']]} /></div>{at === 'plex' ? <Plex q={plex} /> : <Jellyfin q={jellyfin} />}</>;
}
const useServer = (server: string) => useQuery({ queryKey: [server], queryFn: () => api(server), refetchInterval: (x) => (busyJob(x.state.data?.sync) ? 2000 : 30_000) });
type Server = ReturnType<typeof useServer>;
type Plays = 'all' | 'new';
const connected = (name: string, history: Plays) => (history === 'all' ? `Connected to ${name}. Reading its history.` : `Connected to ${name}. New plays are recorded from now on.`);
const WhatToRead = ({ name, value, onChange }: { name: string; value: Plays; onChange: (v: Plays) => void }) => <div className="panel stack"><h2>What to read</h2><Field label="Plays to record" hint={value === 'all' ? 'If you already imported your history from Trakt or elsewhere, a viewing with a different date there is counted twice.' : 'Best if your past viewings are already here. You can still read older plays later.'}><select value={value} onChange={(e) => onChange(e.target.value as Plays)}><option value="all">Everything {name} remembers</option><option value="new">Only what is watched from now on</option></select></Field></div>;

/** A connected media server. `children` is what only one of them has. */
function Connected({ server, name, d, older, children }: { server: string; name: string; d: any; older: string; children: ReactNode }) {
  const [everything, setEverything] = useState(false), [gone, setGone] = useState(false);
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('users') });
  const read = useAct((b: { everything?: boolean }) => post(`${server}/read`, b), `Reading the ${name} history`);
  const keep = useAct((m: any) => put(`${server}/missed`, { type: m.type, title: m.title, dismissed: false })), dismiss = useAct((m: any) => put(`${server}/missed`, { type: m.type, title: m.title, dismissed: true }), (_r, m) => say(`${m.title} dismissed`, () => keep.mutate(m)));
  const map = useAct((b: object) => put(`${server}/accounts`, { accounts: [b] }), `Saved. The ${name} history is being read for them.`);
  const off = useAct(() => del(server), `${name} disconnected`);
  return <>
    <div className="panel row between"><div className="grow" style={{ minWidth: 220 }}><h2>{name} is connected</h2><p className="soft">{d.url}</p><p className={`small ${d.sync?.status === 'failed' ? 'bad' : 'soft'}`} role="status">{busyJob(d.sync) ? d.sync.message ?? 'Reading the history' : d.sync?.status === 'failed' ? d.sync.error : d.sync ? `Read ${fmtAgo(d.sync.finishedAt)}, ${num(d.sync.result?.added ?? 0)} added` : 'Not read yet'}</p>{d.from && <p className="small soft">Only plays since {fmtDate(d.from)} are recorded.</p>}</div><div className="row">{d.from && <button className="btn" onClick={() => setEverything(true)}>Read older plays too</button>}<button className="btn quiet danger" onClick={() => setGone(true)}>Disconnect</button></div></div>
    <div className="panel stack"><h2>Whose plays count for whom</h2><p className="soft">{d.accounts.some((a: any) => a.userId) ? 'Plays by accounts without a user are ignored.' : 'Nobody is matched yet, so nothing is recorded. Choose who each account belongs to.'}</p><div className="rows">{d.accounts.map((a: any) => <div key={a.id}><span className="grow">{a.name}</span><select style={{ width: 200 }} aria-label={`User for ${a.name}`} value={a.userId ?? ''} onChange={(e) => map.mutate({ id: a.id, userId: Number(e.target.value) || null })}><option value="">Ignore</option>{users.data?.map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}</select></div>)}</div></div>
    {children}
    {d.missed.total > 0 && <div className="panel stack"><div className="row between"><h2>Plays that were not recognised</h2><button className="btn" disabled={read.isPending || busyJob(d.sync)} onClick={() => read.mutate({})}>Try again</button></div>
      <p className="soft">{num(d.missed.total)} {d.missed.total === 1 ? 'play is' : 'plays are'} missing from your history. Choose Find and mark it as watched yourself, or fix the match in {name} and try again. Dismiss home videos and anything you do not track.</p>
      <div className="rows missed">{d.missed.items.map((m: any) => <div key={m.type + m.title}><div className="grow"><b>{m.title}</b><p className="small soft">{[m.type === 'movie' ? 'Movie' : m.plays === 1 && m.number !== null ? `S${String(m.season ?? 0).padStart(2, '0')}E${String(m.number).padStart(2, '0')}` : 'Show', m.plays > 1 && `${num(m.plays)} plays`, m.accounts, `last on ${fmtDate(new Date(m.lastAt * 1000).toISOString())}`].filter(Boolean).join(', ')}</p></div><Link className="btn quiet" aria-label={`Find ${m.title}`} to={`/discover?${new URLSearchParams({ q: m.title })}`}>Find</Link><button className="btn quiet" aria-label={`Dismiss ${m.title}`} disabled={dismiss.isPending} onClick={() => dismiss.mutate(m)}>Dismiss</button></div>)}</div></div>}
    {everything && <Confirm title="Read older plays too?" text={`${older} A viewing you also imported from Trakt or elsewhere is counted twice if the two dates are more than 6 hours apart. This cannot be undone in one step.`} action="Read everything" onYes={() => read.mutate({ everything: true })} onClose={() => setEverything(false)} />}
    {gone && <Confirm title={`Disconnect ${name}?`} text="New plays are no longer recorded. Your history stays." action="Disconnect" onYes={() => off.mutate()} onClose={() => setGone(false)} />}
  </>;
}
function Plex({ q }: { q: Server }) {
  const [history, setHistory] = useState<Plays>('all'), [f, set] = useForm({ url: '', token: '' });
  const [pin, setPin] = useState<{ id: number; url: string }>(), [servers, setServers] = useState<any[]>();
  const connect = useAct((b: { urls: string[]; token: string }) => put('plex', { ...b, history }), (r) => { setServers(undefined); say(connected(r.name, history)); });
  // The window has to open inside the click, or the browser blocks it.
  const begin = async () => { const w = window.open('', '_blank'); try { const p = await post('plex/pin'); if (w) w.location.href = p.url; setPin(p); } catch (e) { w?.close(); sayError(e); } };
  useEffect(() => {
    if (!pin) return;
    const until = Date.now() + 5 * 6e4;
    const t = setInterval(async () => { try { const r = await api(`plex/pin/${pin.id}`); if (r.ready) { setPin(undefined); setServers(r.servers); } else if (Date.now() > until) setPin(undefined); } catch (e) { setPin(undefined); sayError(e); } }, 2500);
    return () => clearInterval(t);
  }, [pin]);
  return <Load q={q}>{(d) => d.connected ? <Connected server="plex" name="Plex" d={d} older="Plex's whole history is added to yours.">
    <div className="panel stack"><h2>Instant updates</h2><p className="soft">History is read every 15 minutes. With Plex Pass, add this address under Settings, Webhooks in Plex to record plays at once, and to copy ratings.</p><Copy label="Webhook address" value={d.webhookUrl} /></div>
  </Connected> : <>
    <WhatToRead name="Plex" value={history} onChange={setHistory} />
    <div className="panel stack"><h2>Connect with your Plex account</h2><p className="soft">Signs in on plex.tv and finds your server.</p>{servers ? (servers.length ? <div className="rows">{servers.map((s) => <div key={s.token + s.name}><span className="grow">{s.name}</span><button className="btn main" disabled={connect.isPending} onClick={() => connect.mutate({ urls: s.urls, token: s.token })}>{connect.isPending ? 'Connecting…' : 'Use this server'}</button></div>)}</div> : <p className="bad">That account does not own a Plex server.</p>) : <div><button className="btn main" disabled={!!pin} onClick={() => void begin()}>{pin ? 'Waiting for Plex…' : 'Sign in with Plex'}</button></div>}</div>
    <Form onSubmit={() => connect.mutate({ urls: [f.url], token: f.token })} busy={connect.isPending} label="Connect"><h2>Or enter the details</h2><p className="soft">This never contacts plex.tv.</p><Field label="Server address"><input type="url" required placeholder="http://192.168.1.10:32400" value={f.url} onChange={(e) => set({ url: e.target.value })} /></Field><Field label="Token"><input type="password" required autoComplete="off" value={f.token} onChange={(e) => set({ token: e.target.value })} /></Field></Form>
  </>}</Load>;
}
function Jellyfin({ q }: { q: Server }) {
  const [history, setHistory] = useState<Plays>('all'), [f, set] = useForm({ url: '', token: '' }), [web, setWeb] = useState<string>();
  const connect = useAct(() => put('jellyfin', { ...f, history }), (r) => { set({ token: '' }); say(connected(r.name, history)); });
  const links = useAct((webUrl: string) => put('jellyfin/links', { webUrl }), 'Saved');
  return <Load q={q}>{(d) => d.connected ? <Connected server="jellyfin" name="Jellyfin" d={d} older="The last viewing of everything watched in Jellyfin is added to your history.">
    <Form onSubmit={() => links.mutate((web ?? d.webUrl).trim())} busy={links.isPending} label="Save"><h2>Links to Jellyfin</h2><Field label="Address you open Jellyfin at" hint="Only needed when it differs from the address above, for example away from home."><input type="url" placeholder={d.url} value={web ?? d.webUrl} onChange={(e) => setWeb(e.target.value)} /></Field></Form>
  </Connected> : <>
    <WhatToRead name="Jellyfin" value={history} onChange={setHistory} />
    <Form onSubmit={() => connect.mutate()} busy={connect.isPending} label="Connect"><h2>Connect Jellyfin</h2><p className="soft">Make a key in Jellyfin under Dashboard, API Keys. What you watch is then read every 5 minutes.</p><Field label="Server address"><input type="url" required placeholder="http://192.168.1.10:8096" value={f.url} onChange={(e) => set({ url: e.target.value })} /></Field><Field label="API key"><input type="password" required autoComplete="off" value={f.token} onChange={(e) => set({ token: e.target.value })} /></Field></Form>
  </>}</Load>;
}

function Users({ me }: { me: User }) {
  const q = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('users') });
  const [f, set] = useForm({ username: '', password: '', role: 'user' });
  const [gone, setGone] = useState<User>(), [reset, setReset] = useState<User>(), [pw, setPw] = useState('');
  const add = useAct(() => post('users', f), () => { say(`${f.username} can sign in now`); set({ username: '', password: '' }); });
  const edit = useAct(({ id, ...b }: any) => api(`users/${id}`, 'PATCH', b), 'Saved');
  const remove = useAct((u: User) => del(`users/${u.id}`), 'User deleted');
  return <><div className="panel scroll"><Load q={q}>{(d) => <table className="table"><thead><tr><th>User</th><th>Role</th><th /></tr></thead><tbody>{d.map((u) => <tr key={u.id}><td><b>{u.username}</b>{u.disabled && <span className="bad"> disabled</span>}</td><td><select style={{ width: 140 }} aria-label={`Role of ${u.username}`} value={u.role} onChange={(e) => edit.mutate({ id: u.id, role: e.target.value })}><option value="user">User</option><option value="admin">Administrator</option></select></td><td>{u.id !== me.id && <div className="row"><button className="btn quiet" onClick={() => { setPw(''); setReset(u); }}>Set password</button><button className="btn quiet" onClick={() => edit.mutate({ id: u.id, disabled: !u.disabled })}>{u.disabled ? 'Enable' : 'Disable'}</button><button className="btn quiet danger" onClick={() => setGone(u)}>Delete</button></div>}</td></tr>)}</tbody></table>}</Load></div>
    <Form onSubmit={() => add.mutate()} busy={add.isPending} label="Add user"><h2>Add someone</h2><div className="two"><Field label="Username"><input required autoComplete="off" value={f.username} onChange={(e) => set({ username: e.target.value })} /></Field><Field label="Password" hint="At least 10 characters."><input type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={(e) => set({ password: e.target.value })} /></Field></div></Form>
    {reset && <Dialog title={`New password for ${reset.username}`} onClose={() => setReset(undefined)}><form className="stack" onSubmit={(e) => { e.preventDefault(); edit.mutate({ id: reset.id, password: pw }); setReset(undefined); }}><Field label="Password" hint="At least 10 characters. They are signed out everywhere."><input type="password" required minLength={10} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field><div><button className="btn main">Set password</button></div></form></Dialog>}
    {gone && <Confirm title={`Delete ${gone.username}?`} text="Their history, ratings and lists are deleted too. It cannot be undone." action="Delete user" onYes={() => remove.mutate(gone)} onClose={() => setGone(undefined)} />}</>;
}

const useSettings = () => useQuery({ queryKey: ['settings'], queryFn: () => api('settings') });
const SignOn = () => { const q = useSettings(); return <Load q={q}>{(d) => <SignOnForm s={d.oidc} />}</Load>; };
function SignOnForm({ s }: { s: any }) {
  const [f, set] = useForm({ issuer: s.issuer, clientId: s.clientId, clientSecret: '', name: s.name, scopes: s.scopes, autoCreate: s.autoCreate, adminGroup: s.adminGroup, allowedGroup: s.allowedGroup, disableLocalLogin: s.disableLocalLogin });
  const save = useAct(() => put('settings/oidc', f), () => { say('Single sign-on saved'); void client.invalidateQueries({ queryKey: ['auth'] }); });
  const text = (k: keyof typeof f, label: string, hint?: string, extra: object = {}) => <Field label={label} hint={s.fromEnvironment.includes(k) ? 'Set by the environment.' : hint}><input disabled={s.fromEnvironment.includes(k)} value={String(f[k])} onChange={(e) => set({ [k]: e.target.value })} {...extra} /></Field>;
  return <Form onSubmit={() => save.mutate()} busy={save.isPending}><h2>OpenID Connect</h2><p className="soft">Works with Authentik, Authelia, Keycloak, Pocket ID, Zitadel, Google and any other OpenID Connect provider. Register this redirect address there:</p><Copy label="Redirect address" value={s.redirectUri} />
    {text('issuer', 'Issuer address', 'Leave empty to turn single sign-on off.', { type: 'url', placeholder: 'https://auth.example.com/application/o/curatarr/' })}<div className="two">{text('clientId', 'Client ID')}{text('clientSecret', 'Client secret', s.hasClientSecret ? 'Leave empty to keep the saved secret.' : 'Empty for public clients.', { type: 'password', autoComplete: 'off' })}</div><div className="two">{text('name', 'Button label')}{text('scopes', 'Scopes')}</div><div className="two">{text('allowedGroup', 'Only allow this group', 'Optional. Needs a groups claim.')}{text('adminGroup', 'Administrators group', 'Optional. Members become administrators at sign-in; others become users.')}</div>
    <Check_ label="Create an account the first time someone signs in" value={f.autoCreate} onChange={(autoCreate) => set({ autoCreate })} /><Check_ label="Turn off password sign-in" hint="An administrator has to be linked first, from their profile." value={f.disableLocalLogin} onChange={(disableLocalLogin) => set({ disableLocalLogin })} /></Form>;
}
const Services = () => { const q = useSettings(); return <Load q={q}>{(d) => <ServicesForm d={d} />}</Load>; };
function ServicesForm({ d }: { d: any }) {
  const [key, setKey] = useState(''), [v, setV] = useForm({ apiKey: '', pin: '' }), [t, set] = useForm({ clientId: d.trakt.clientId, clientSecret: '' });
  const tmdb = useAct((apiKey: string) => put('settings/tmdb', { apiKey }), () => { setKey(''); say(key ? 'Saved. Matching has started.' : 'Key removed'); });
  const tvdb = useAct((b: object) => put('settings/tvdb', b), () => { setV({ apiKey: '', pin: '' }); say(v.apiKey ? 'Saved. Episodes are being updated.' : 'Key removed'); });
  const trakt = useAct(() => put('settings/trakt', t), 'Saved');
  const link = (href: string, text: string) => <a href={href} target="_blank" rel="noreferrer">{text}</a>;
  const saved = (remove: () => void) => <>A key is saved. <button type="button" className="chip" onClick={remove}>Remove it</button></>;
  return <><p className="soft">TMDB and TVDB are the main sources for title details. Each key is tested before it is saved. If a service is down, Curatarr uses what it already has, then Sonarr, Radarr and TVmaze.</p>
    <Form onSubmit={() => tmdb.mutate(key)} busy={tmdb.isPending}><h2>TMDB</h2><p className="soft">Posters, summaries, languages, countries, and the IDs Radarr and Sonarr need. Keys are free in your {link('https://www.themoviedb.org/settings/api', 'TMDB account settings')}.</p><Field label="API key or read token" hint={d.tmdb.hasApiKey ? saved(() => tmdb.mutate('')) : undefined}><input type="password" required autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></Field></Form>
    <Form onSubmit={() => tvdb.mutate(v)} busy={tvdb.isPending}><h2>TVDB</h2><p className="soft">Episodes, numbered the same way as in Sonarr. Get a key on the {link('https://thetvdb.com/api-information', 'TVDB API page')}.</p><div className="two"><Field label="API key" hint={d.tvdb.hasApiKey ? saved(() => tvdb.mutate({ apiKey: '' })) : undefined}><input type="password" required autoComplete="off" value={v.apiKey} onChange={(e) => setV({ apiKey: e.target.value })} /></Field><Field label="Subscriber PIN" hint="Only if your key needs one."><input type="password" autoComplete="off" value={v.pin} onChange={(e) => setV({ pin: e.target.value })} /></Field></div></Form>
    <Form onSubmit={() => trakt.mutate()} busy={trakt.isPending}><h2>Trakt</h2><p className="soft">Lets users copy their account with a sign-in, not a file. Create an app on Trakt with the redirect address urn:ietf:wg:oauth:2.0:oob.</p><div className="two"><Field label="Client ID"><input value={t.clientId} onChange={(e) => set({ clientId: e.target.value })} /></Field><Field label="Client secret" hint={d.trakt.hasClientSecret ? 'Leave empty to keep the saved secret.' : undefined}><input type="password" autoComplete="off" value={t.clientSecret} onChange={(e) => set({ clientSecret: e.target.value })} /></Field></div></Form></>;
}
interface ChartRow { key: string; kind: 'movie' | 'show'; name: string; source: string; address: string | null; removed: boolean; own: boolean; service: boolean; titles: number; fetchedAt: string | null; error: string | null; failingSince: string | null; needs: 'TMDB' | 'Trakt' | null; usedBy: number }
/** Every list that filters can use, with what is wrong with it. Broken ones come first. */
function PopularLists() {
  const q = useQuery({ queryKey: ['charts-admin'], queryFn: () => api<ChartRow[]>('charts') });
  const [f, set] = useForm({ name: '', address: '', kind: 'movie' as 'movie' | 'show' }), [gone, setGone] = useState<ChartRow>();
  const add = useAct(() => post('charts', f), (r) => { set({ name: '', address: '' }); say(`Added, with ${num(r.titles)} titles`); });
  const again = useAct((key: string) => post('charts/refresh', { key }), 'List refreshed'), back = useAct((key: string) => post('charts/restore', { key }), 'The list is back and is being read');
  const remove = useAct((c: ChartRow) => post('charts/remove', { key: c.key }), (_, c) => say(`${c.name} removed`, c.own || c.service ? undefined : () => back.mutate(c.key)));
  const state = (c: ChartRow) => c.error ? <span className="bad">{c.failingSince ? `Not working since ${fmtDate(c.failingSince)}. ` : ''}{c.error}{c.titles ? `. The last ${num(c.titles)} titles stay in use.` : ''}</span>
    : c.needs ? <>Needs a {c.needs === 'TMDB' ? 'TMDB key' : 'Trakt app'}, under Services</> : c.fetchedAt ? `${num(c.titles)} titles, updated ${fmtAgo(c.fetchedAt)}` : 'Not read yet';
  const rows = (xs: ChartRow[]) => <div className="rows">{xs.map((c) => <div key={c.key}><div className="grow"><b>{c.name}</b><div className="small soft">{c.address ? <a href={c.address} target="_blank" rel="noreferrer">{c.source}</a> : c.source}{c.usedBy > 0 && `, used by ${c.usedBy} ${c.usedBy === 1 ? 'list' : 'lists'}`}</div><div className="small soft">{state(c)}</div></div>
    {!c.needs && <button className="btn quiet icon" aria-label={`Refresh ${c.name}`} title="Refresh" disabled={again.isPending && again.variables === c.key} onClick={() => again.mutate(c.key)}><RefreshCw size={16} /></button>}
    <button className="btn quiet icon" aria-label={`Remove ${c.name}`} title="Remove" onClick={() => (c.usedBy ? setGone(c) : remove.mutate(c))}><Trash2 size={16} /></button></div>)}</div>;
  return <><form className="panel stack" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}><h2>Add a list</h2><p className="soft">Any public address that gives MDBList JSON, a Radarr or Sonarr custom list, an IMDb CSV, or IMDb IDs. It is read before it is saved.</p>
      <div className="two"><Field label="Name"><input required maxLength={100} value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field><Field label="Address"><input type="url" required placeholder="https://mdblist.com/lists/user/name/json" value={f.address} onChange={(e) => set({ address: e.target.value })} /></Field></div>
      <div className="row"><Seg label="Contents" value={f.kind} options={[['movie', 'Movies'], ['show', 'Shows']]} onChange={(kind) => set({ kind })} /><button className="btn main" disabled={add.isPending}>{add.isPending ? 'Reading it…' : 'Add list'}</button></div></form>
    <Load q={q}>{(d) => { const on = d.filter((c) => !c.removed), pick = (t: (c: ChartRow) => boolean) => on.filter(t).sort((a, b) => +!!b.error - +!!a.error || +!!a.needs - +!!b.needs || a.name.localeCompare(b.name)), off = d.filter((c) => c.removed), services = pick((c) => c.service);
      return <>{([['Movies', 'movie'], ['Shows', 'show']] as const).map(([title, kind]) => <div key={kind} className="panel stack"><h2>{title}</h2>{rows(pick((c) => c.kind === kind && !c.service))}</div>)}
        {services.length > 0 && <div className="panel stack"><h2>Streaming services in use</h2><p className="small soft">Added when somebody picks one in a filter, and dropped a month after nobody uses it.</p>{rows(services)}</div>}
        {off.length > 0 && <div className="panel stack"><h2>Removed</h2><div className="rows">{off.map((c) => <div key={c.key}><div className="grow">{c.name} <span className="small soft">{c.kind === 'movie' ? 'Movies' : 'Shows'}, {c.source}</span></div><button className="btn" onClick={() => back.mutate(c.key)}>Put back</button></div>)}</div></div>}</>; }}</Load>
    {gone && <Confirm title={`Remove ${gone.name}?`} text={`${gone.usedBy === 1 ? 'One list uses it and loses' : `${gone.usedBy} lists use it and lose`} its titles at the next refresh. Sonarr and Radarr keep what they already added.`} action="Remove" onYes={() => remove.mutate(gone)} onClose={() => setGone(undefined)} />}</>;
}
/** Shows what is inside a backup before anything is replaced. */
function RestoreDialog({ from, onClose }: { from: { name: string } | File; onClose: () => void }) {
  const [c, setC] = useState<any>(), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {
    let off = false;
    let body: object = from;
    if (from instanceof File) { body = new FormData(); (body as FormData).append('file', from); }
    // Started a moment later, so a dialog that closes at once asks for nothing.
    const start = setTimeout(() => api('restore/check', 'POST', body).then((r) => { if (off) void del('restore').catch(() => {}); else setC(r); }, (e) => { if (!off) setError(e.message); }));
    return () => { off = true; clearTimeout(start); };
  }, []);
  const close = () => { if (busy) return; if (c) void del('restore').catch(() => {}); onClose(); };
  const go = async () => {
    setBusy(true); setError('');
    // Everyone is signed out by this, so the page starts afresh.
    try { await post('restore/apply', { id: c.id }); location.assign('/'); } catch (e) { setBusy(false); setC(undefined); setError((e as Error).message); }
  };
  return <Dialog title="Restore a backup" onClose={close}>
    {error ? <><p className="bad" role="alert">{error}</p><div><button className="btn" onClick={close}>Close</button></div></>
      : !c ? <p className="soft" role="status">{from instanceof File ? 'Uploading and checking the file…' : 'Checking the backup…'}</p>
      : <><p>This backup holds <b>{num(c.plays)} viewings</b> of {num(c.titles)} titles and {num(c.lists)} {c.lists === 1 ? 'list' : 'lists'}, for {c.users.map((u: any) => u.name).join(', ')}.{c.lastPlay && ` The latest viewing is from ${fmtDate(c.lastPlay)}.`}</p>
        <p className="soft">It replaces everything here: users, history, lists and settings. What is here now is backed up first. Everyone is signed out, and you sign in with a username and password from the backup. The rest of the catalogue then refills by itself, which takes a few minutes.</p>
        {c.credentialsLost && <p className="bad">This backup was made with a different secret key. You will have to enter API keys and connect Plex, Jellyfin, Sonarr and Radarr again.</p>}
        <div className="row"><button className="btn danger" disabled={busy} onClick={() => void go()}>{busy ? 'Restoring…' : 'Replace everything'}</button><button className="btn" disabled={busy} onClick={close}>Cancel</button></div></>}
  </Dialog>;
}
const SIZES = [1, 3, 5];
function Pictures({ limit, use }: { limit: number | null; use: { bytes: number; count: number } }) {
  const save = useAct((limitGb: number | null) => put('settings/pictures', { limitGb }), 'Saved');
  const [own, setOwn] = useState(limit !== null && !SIZES.includes(limit)), [gb, setGb] = useState(String(limit ?? 10));
  const pick = (v: string) => { setOwn(v === 'own'); if (v !== 'own') save.mutate(v === 'never' ? null : Number(v)); };
  return <div className="panel stack"><h2>Pictures</h2><p className="soft">Posters, artwork and cast photos are kept on this server, so pages open quickly. {num(use.count)} of them take up {bytes(use.bytes)}.</p>
    <Field label="Make room when they take up more than" hint={own || limit !== null ? 'Those nobody has looked at for longest go first, and are downloaded again when needed.' : 'They may take up any amount of space.'}><select value={own ? 'own' : limit ?? 'never'} disabled={save.isPending} onChange={(e) => pick(e.target.value)}>{SIZES.map((n) => <option key={n} value={n}>{n} GB</option>)}<option value="own">Custom</option><option value="never">Never</option></select></Field>
    {own && <form className="row" onSubmit={(e) => { e.preventDefault(); save.mutate(Number(gb)); }}><label className="row">Size in GB <input type="number" required min={0.5} max={10000} step={0.5} style={{ width: 100 }} value={gb} onChange={(e) => setGb(e.target.value)} /></label><button className="btn main" disabled={save.isPending}>Save</button></form>}
    <p className="small soft">Whatever the size, pictures nobody looks at for 150 days are deleted.</p></div>;
}
function System() {
  const [restore, setRestore] = useState<{ name: string } | File>();
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: () => api('jobs'), refetchInterval: 3000 }), sys = useQuery({ queryKey: ['system'], queryFn: () => api('system') }), cfg = useSettings();
  const run = useAct((t: string) => post(`jobs/${t}/run`)), keep = useAct((n: number) => put('settings/backups', { keep: n }), 'Saved');
  const every = (m: number) => (m >= 1440 ? 'daily' : m >= 60 ? `every ${m / 60 === 1 ? 'hour' : `${m / 60} hours`}` : `every ${m} minutes`);
  return <><div className="panel stack"><h2>Scheduled work</h2><Load q={jobs}>{(d) => <div className="rows">{d.schedules.map((s: any) => { const busy = s.last?.status === 'running' || s.last?.status === 'queued'; return <div key={s.type}><div className="grow"><b>{s.label}</b> <span className="small soft">{every(s.everyMinutes)}</span><p className={`small ${s.last?.status === 'failed' ? 'bad' : 'soft'}`}>{!s.enabled ? 'Not set up' : busy ? s.last.message ?? 'Starting' : s.last?.status === 'failed' ? s.last.error : s.last ? `Finished ${fmtAgo(s.last.finishedAt)}` : 'Not run yet'}{s.last?.result?.warnings?.map((w: string) => <span key={w} className="bad"><br />{w}</span>)}</p></div><button className="btn" disabled={busy || !s.enabled} onClick={() => run.mutate(s.type)}>{busy ? 'Running' : 'Run now'}</button></div>; })}</div>}</Load></div>
    <Load q={sys}>{(d) => <><div className="panel stack"><h2>Backups</h2><p className="soft">Each one holds all users, history, lists and settings. Also keep a copy of secret.key, or your SECRET_KEY, as saved credentials cannot be read without it.</p>{d.backups.length > 0 && <div className="rows">{d.backups.map((b: any) => <div key={b.name} style={{ flexWrap: 'wrap' }}><span className="grow num" style={{ flexBasis: 150 }}>{new Date(b.createdAt).toLocaleString()}</span><span className="small soft">{bytes(b.size)}</span><a className="btn quiet" href={`/api/v1/backups/${b.name}`}>Download</a><button className="btn quiet" onClick={() => setRestore({ name: b.name })}>Restore</button></div>)}</div>}{cfg.data && <label className="row small">Keep the last <input type="number" style={{ width: 80 }} min={1} max={365} defaultValue={cfg.data.backups.keep} onBlur={(e) => Number(e.target.value) !== cfg.data.backups.keep && keep.mutate(Number(e.target.value))} /> backups</label>}
        <div><label className="btn pick">Restore from a file<input type="file" accept=".db" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setRestore(f); }} /></label></div></div>
      {cfg.data && <Pictures limit={cfg.data.pictures.limitGb} use={d.pictures} />}
      {restore && <RestoreDialog from={restore} onClose={() => setRestore(undefined)} />}
      <p className="small soft num">Curatarr {d.version}. {num(d.titles)} titles in a {bytes(d.databaseBytes)} database at {d.dataDir}. Catalogue data courtesy of IMDb (imdb.com), used with permission. <a href="https://www.themoviedb.org" target="_blank" rel="noreferrer"><img src="/tmdb.svg" alt="TMDB" style={{ height: 14, verticalAlign: '-2px' }} /></a> This product uses the TMDB API but is not endorsed or certified by TMDB. Metadata provided by <a href="https://thetvdb.com" target="_blank" rel="noreferrer">TheTVDB</a>. Please consider adding missing information or subscribing. Backup episode data from TVmaze.</p></>}</Load></>;
}
