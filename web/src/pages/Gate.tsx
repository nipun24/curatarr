import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { client, post } from '../api.ts';
import type { AuthState } from '../main.tsx';
import { Field, usePageName } from '../ui.tsx';

export function Gate({ state }: { state: AuthState }) {
  const setup = state.needsSetup;
  usePageName(setup ? 'Set up' : 'Sign in');
  const [username, setU] = useState(''), [password, setP] = useState('');
  const [problem] = useState(() => new URLSearchParams(location.search).get('error'));
  const go = useMutation({
    mutationFn: () => post(setup ? 'auth/setup' : 'auth/login', { username, password }),
    // Waiting for the refreshed state keeps the button busy until this page is gone.
    onSuccess: () => { if (location.pathname === '/login') history.replaceState(null, '', '/'); return client.invalidateQueries(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); go.mutate(); };
  const message = go.error?.message ?? problem;
  return <div className="gate"><div className="stack">
    <div className="brand"><img src="/icon.svg" alt="" />Curatarr</div>
    {setup && <div><h2>Create the administrator</h2><p className="soft">This account manages users, connections and settings.</p></div>}
    {message && <div className="notice err" role="alert" style={{ margin: 0 }}>{message}</div>}
    {(state.localLogin || setup) && <form className="stack" onSubmit={submit}>
      <Field label="Username"><input autoFocus required autoComplete="username" autoCapitalize="none" value={username} onChange={(e) => setU(e.target.value)} /></Field>
      <Field label="Password" hint={setup ? 'At least 10 characters.' : undefined}><input type="password" required minLength={setup ? 10 : undefined} autoComplete={setup ? 'new-password' : 'current-password'} value={password} onChange={(e) => setP(e.target.value)} /></Field>
      <button className="btn main" disabled={go.isPending}>{go.isPending ? (setup ? 'Creating account…' : 'Signing in…') : setup ? 'Create account' : 'Sign in'}</button>
      {setup && <p className="small soft" role="status" style={{ margin: 0 }}>{go.isPending ? 'Please wait. This can take a few seconds while the catalogue is being built.' : 'Curatarr is already building its catalogue in the background. You do not have to wait for it.'}</p>}
    </form>}
    {state.oidc && <>{state.localLogin && <div className="or">or</div>}<a className="btn" href="/api/v1/auth/oidc/login">Continue with {state.oidc.name}</a></>}
  </div></div>;
}
