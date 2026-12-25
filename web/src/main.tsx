import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/instrument-sans/index.css';
import './style.css';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { ArrowLeft, CalendarDays, ChartColumn, Check, Compass, Download, House, Library, ListFilter, LogOut, PanelLeftClose, PanelLeftOpen, Settings as Cog } from 'lucide-react';
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useNavigationType } from 'react-router';
import { api, client, post, type User } from './api.ts';
import { Calendar } from './pages/Calendar.tsx';
import { Home } from './pages/Home.tsx';
import { Discover } from './pages/Discover.tsx';
import { Gate } from './pages/Gate.tsx';
import { Import } from './pages/Import.tsx';
import { LibraryPage } from './pages/Library.tsx';
import { EditList, ListPage, Lists } from './pages/Lists.tsx';
import { Settings } from './pages/Settings.tsx';
import { Statistics } from './pages/Statistics.tsx';
import { TitlePage } from './pages/Title.tsx';
import { startApp } from './install.ts';
import { TrackDialog } from './Track.tsx';
import { Failed, sayError, Toasts, Version } from './ui.tsx';

export interface AuthState { user: User | null; needsSetup: boolean; oidc: { name: string } | null; localLogin: boolean }
const SLIM = 'curatarr.sidebar';
const NAV = [['/', House, 'Home'], ['/discover', Compass, 'Discover'], ['/library', Library, 'Library'], ['/lists', ListFilter, 'Lists']] as const;

/** New pages start at the top. Going back returns to where the page was left, once its content is there again. */
function useScrollMemory() {
  const { key, pathname } = useLocation(), how = useNavigationType();
  const spots = useRef(new Map<string, number>()), here = useRef({ key, pathname });
  useEffect(() => {
    history.scrollRestoration = 'manual';
    const note = () => { spots.current.set(here.current.key, scrollY); };
    // Browsers report scrolling a little late, so the spot is also noted at the moment of leaving.
    const when = ['scroll', 'click', 'popstate'];
    for (const e of when) addEventListener(e, note, { passive: true, capture: true });
    return () => { for (const e of when) removeEventListener(e, note, { capture: true }); };
  }, []);
  useLayoutEffect(() => {
    const moved = here.current.pathname !== pathname;
    here.current = { key, pathname };
    if (!moved) { if (!spots.current.has(key)) spots.current.set(key, scrollY); return; }
    const goal = how === 'POP' ? spots.current.get(key) ?? 0 : 0;
    scrollTo(0, goal);
    if (!goal) return;
    // The page may still be loading and too short. Stops as soon as the reader scrolls.
    const until = Date.now() + 3000;
    const stop = () => { clearInterval(timer); for (const e of ['wheel', 'touchstart', 'keydown', 'pointerdown']) removeEventListener(e, stop); };
    const timer = setInterval(() => { if (Math.abs(scrollY - goal) > 2) scrollTo(0, goal); if (Math.abs(scrollY - goal) <= 2 || Date.now() > until) stop(); }, 50);
    for (const e of ['wheel', 'touchstart', 'keydown', 'pointerdown']) addEventListener(e, stop, { passive: true });
    return stop;
  }, [key, pathname]);
}

/** On a phone, for the pages that the bar at the bottom does not open. An installed app has no other button for it. */
function Back() {
  const { pathname } = useLocation(), nav = useNavigate();
  if (pathname === '/' || /^\/(discover|library|settings)(\/|$)|^\/lists\/?$/.test(pathname)) return null;
  // Opened from a link or a bookmark, there is nothing to go back to.
  return <button type="button" className="back" aria-label="Back" onClick={() => { if (history.state?.idx > 0) nav(-1); else nav(pathname.startsWith('/lists') ? '/lists' : '/', { replace: true }); }}><ArrowLeft size={20} /></button>;
}

function App() {
  const auth = useQuery({ queryKey: ['auth'], queryFn: () => api<AuthState>('auth/state'), staleTime: 60_000 });
  const { pathname } = useLocation();
  const [tracking, setTracking] = useState(false);
  const [slim, setSlim] = useState(() => { try { return localStorage.getItem(SLIM) === '1'; } catch { return false; } });
  const fold = () => { try { localStorage.setItem(SLIM, slim ? '0' : '1'); } catch { /* private window */ } setSlim(!slim); };
  const tip = (text: string) => (slim ? { 'data-tip': text } : {});
  useScrollMemory();
  useEffect(() => { setTracking(false); }, [pathname]);
  const signedIn = !!auth.data?.user;
  useEffect(() => {
    if (!signedIn) return;
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]');
      if (document.querySelector('dialog[open]') || !(((e.metaKey || e.ctrlKey) && e.key === 'k') || (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey))) return;
      e.preventDefault(); setTracking(true);
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [signedIn]);
  if (!auth.data) return auth.error ? <div className="gate"><div><Failed error={auth.error} retry={() => void auth.refetch()} /></div></div> : null;
  const { user } = auth.data;
  if (!user) return <Gate state={auth.data} />;
  const leave = async () => { try { await post('auth/logout'); client.clear(); location.href = '/'; } catch (e) { sayError(e); } };
  return <div className={`shell ${slim ? 'slim' : ''}`}>
    <nav className="nav" aria-label="Main">
      <div className="top"><Link className="brand" to="/" aria-label="Curatarr, home"><img src="/icon.svg" alt="" /><span>Curatarr</span></Link>
        <button className="btn quiet icon fold-nav" aria-expanded={!slim} aria-label={slim ? 'Expand the sidebar' : 'Collapse the sidebar'} {...tip('Expand')} onClick={fold}>{slim ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button></div>
      <button className="item track" title={slim ? undefined : 'Track something you watched (press /)'} {...tip('Track')} onClick={() => flushSync(() => setTracking(true))}><Check size={19} strokeWidth={2.6} /><span>Track</span><kbd>/</kbd></button>
      {NAV.map(([to, Icon, label]) => <NavLink key={to} to={to} end={to === '/'} className="item" {...tip(label)}><Icon size={19} /><span>{label}</span></NavLink>)}
      <NavLink to="/calendar" className="item wide" {...tip('Calendar')}><CalendarDays size={19} /><span>Calendar</span></NavLink>
      <NavLink to="/statistics" className="item wide" {...tip('Statistics')}><ChartColumn size={19} /><span>Statistics</span></NavLink>
      <NavLink to="/import" className="item wide" {...tip('Import')}><Download size={19} /><span>Import</span></NavLink>
      <NavLink to="/settings" className="item end" {...tip('Settings')}><Cog size={19} /><span>Settings</span></NavLink>
      <button className="item wide" {...tip('Sign out')} onClick={() => void leave()}><LogOut size={19} /><span>Sign out</span></button>
      <Version className="wide" />
    </nav>
    <main>
      <Back />
      <Routes>
        <Route path="/" element={<Home user={user} />} /><Route path="/calendar" element={<Calendar />} /><Route path="/statistics" element={<Statistics />} /><Route path="/discover" element={<Discover />} />
        <Route path="/library/:tab?" element={<LibraryPage />} /><Route path="/title/:id" element={<TitlePage user={user} />} />
        <Route path="/lists" element={<Lists />} /><Route path="/lists/new" element={<EditList />} /><Route path="/lists/:id" element={<ListPage user={user} />} /><Route path="/lists/:id/edit" element={<EditList />} />
        <Route path="/import" element={<Import />} /><Route path="/settings/:tab?" element={<Settings user={user} onLeave={() => void leave()} />} /><Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </main>
    {tracking && <TrackDialog onClose={() => setTracking(false)} />}
  </div>;
}
startApp();
createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={client}><BrowserRouter><App /><Toasts /></BrowserRouter></QueryClientProvider></StrictMode>);
