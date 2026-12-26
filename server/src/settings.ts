import { config } from './config.ts';
import { decrypt, encrypt } from './crypto.ts';
import { get, run } from './db.ts';

export interface Settings {
  oidc: {
    issuer: string; clientId: string; clientSecret: string; name: string; scopes: string;
    autoCreate: boolean; adminGroup: string; allowedGroup: string; disableLocalLogin: boolean;
  };
  /** `from`: plays before this time, in Unix seconds, are never read. */
  plex: { url: string; token: string; webhookToken: string; machineId: string; from: number };
  /** `webUrl`: where people open Jellyfin, if that is not the address this server uses. */
  jellyfin: { url: string; webUrl: string; token: string; serverId: string; from: number };
  tmdb: { apiKey: string };
  tvdb: { apiKey: string; pin: string };
  trakt: { clientId: string; clientSecret: string };
  backups: { keep: number };
  /** In thousands of megabytes. Null: never make room. */
  pictures: { limitGb: number | null };
}

const defaults: Settings = {
  oidc: { issuer: '', clientId: '', clientSecret: '', name: 'Single sign-on', scopes: 'openid profile email', autoCreate: true, adminGroup: '', allowedGroup: '', disableLocalLogin: false },
  plex: { url: '', token: '', webhookToken: '', machineId: '', from: 0 },
  jellyfin: { url: '', webUrl: '', token: '', serverId: '', from: 0 },
  tmdb: { apiKey: '' },
  tvdb: { apiKey: '', pin: '' },
  trakt: { clientId: '', clientSecret: '' },
  backups: { keep: 7 },
  pictures: { limitGb: 1 },
};

/** Values are encrypted at rest because most groups hold a credential. */
export function getRaw<T>(key: string): T | undefined {
  const row = get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
  return row ? (JSON.parse(decrypt(row.value)) as T) : undefined;
}
export function setRaw(key: string, value: unknown) {
  run('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, encrypt(JSON.stringify(value)));
}

export function getSettings<K extends keyof Settings>(key: K): Settings[K] {
  const merged: Record<string, unknown> = { ...defaults[key], ...getRaw<object>(key) };
  if (key === 'oidc') {
    for (const [k, v] of Object.entries(config.oidc)) if (v !== undefined) merged[k] = v;
  }
  return merged as unknown as Settings[K];
}
export function saveSettings<K extends keyof Settings>(key: K, patch: Partial<Settings[K]>) {
  setRaw(key, { ...defaults[key], ...getRaw<object>(key), ...patch });
}
