import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/instrument-sans/index.css';
import './style.css';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { CalendarDays, ChartColumn, Compass, Download, House, Library, ListFilter, LogOut, Settings as Cog } from 'lucide-react';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router';
import { api, client, post, type User } from './api.ts';
import { Calendar, Home } from './pages/Home.tsx';
import { Discover } from './pages/Discover.tsx';
import { Gate } from './pages/Gate.tsx';
import { Import } from './pages/Import.tsx';
import { LibraryPage } from './pages/Library.tsx';
import { EditList, ListPage, Lists } from './pages/Lists.tsx';
import { Settings } from './pages/Settings.tsx';
import { Statistics } from './pages/Statistics.tsx';
import { TitlePage } from './pages/Title.tsx';
import { Failed, sayError, Toasts } from './ui.tsx';

export interface AuthState { user: User | null; needsSetup: boolean; oidc: { name: string } | null; localLogin: boolean }
const NAV = [['/', House, 'Home'], ['/discover', Compass, 'Discover'], ['/library', Library, 'Library'], ['/lists', ListFilter, 'Lists']] as const;

function App() {
  const auth = useQuery({ queryKey: ['auth'], queryFn: () => api<AuthState>('auth/state'), staleTime: 60_000 });
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  if (!auth.data) return auth.error ? <div className="gate"><div><Failed error={auth.error} retry={() => void auth.refetch()} /></div></div> : null;
  const { user } = auth.data;
  if (!user) return <Gate state={auth.data} />;
  const leave = async () => { try { await post('auth/logout'); client.clear(); location.href = '/'; } catch (e) { sayError(e); } };
  return <div className="shell">
    <nav className="nav" aria-label="Main">
      <Link className="brand" to="/"><img src="/icon.svg" alt="" />Curatarr</Link>
      {NAV.map(([to, Icon, label]) => <NavLink key={to} to={to} end={to === '/'} className="item"><Icon size={19} />{label}</NavLink>)}
      <NavLink to="/calendar" className="item wide"><CalendarDays size={19} />Calendar</NavLink>
      <NavLink to="/statistics" className="item wide"><ChartColumn size={19} />Statistics</NavLink>
      <NavLink to="/import" className="item wide"><Download size={19} />Import</NavLink>
      <NavLink to="/settings" className="item end"><Cog size={19} />Settings</NavLink>
      <button className="item wide" onClick={() => void leave()}><LogOut size={19} />Sign out</button>
    </nav>
    <main>
      <Routes>
        <Route path="/" element={<Home user={user} />} /><Route path="/calendar" element={<Calendar />} /><Route path="/statistics" element={<Statistics />} /><Route path="/discover" element={<Discover />} />
        <Route path="/library/:tab?" element={<LibraryPage />} /><Route path="/title/:id" element={<TitlePage user={user} />} />
        <Route path="/lists" element={<Lists />} /><Route path="/lists/new" element={<EditList />} /><Route path="/lists/:id" element={<ListPage user={user} />} /><Route path="/lists/:id/edit" element={<EditList />} />
        <Route path="/import" element={<Import />} /><Route path="/settings/:tab?" element={<Settings user={user} onLeave={() => void leave()} />} /><Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </main>
  </div>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={client}><BrowserRouter><App /><Toasts /></BrowserRouter></QueryClientProvider></StrictMode>);
