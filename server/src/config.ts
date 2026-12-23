import fs from 'node:fs';
import path from 'node:path';

const env = process.env;
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const int = (v: string | undefined, d: number) => {
  if (!v) return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Expected a number, got "${v}"`);
  return n;
};
/** Supports the Docker secrets convention: NAME_FILE points at a file holding the value. */
const secret = (name: string) => {
  const file = env[`${name}_FILE`];
  return file ? fs.readFileSync(file, 'utf8').trim() : env[name] || undefined;
};
const trustProxy = (): boolean | string => {
  const v = env.TRUST_PROXY;
  if (!v) return false;
  return /^(true|false|1|0|yes|no|on|off)$/i.test(v) ? bool(v, false) : v;
};

export const config = {
  version: '1.5.0',
  port: int(env.PORT, 8484),
  host: env.HOST || '0.0.0.0',
  dataDir: path.resolve(env.DATA_DIR || './data'),
  publicUrl: env.PUBLIC_URL?.replace(/\/+$/, '') || undefined,
  trustProxy: trustProxy(),
  logLevel: env.LOG_LEVEL || 'info',
  secretKey: secret('SECRET_KEY'),
  minVotes: int(env.CATALOG_MIN_VOTES, 10),
  allowPrivateListUrls: bool(env.ALLOW_PRIVATE_LIST_URLS, false),
  imdbDatasetUrl: (env.IMDB_DATASET_URL || 'https://datasets.imdbws.com').replace(/\/+$/, ''),
  tmdbUrl: (env.TMDB_URL || 'https://api.themoviedb.org/3').replace(/\/+$/, ''),
  tvdbUrl: (env.TVDB_URL || 'https://api4.thetvdb.com/v4').replace(/\/+$/, ''),
  tvmazeUrl: (env.TVMAZE_URL || 'https://api.tvmaze.com').replace(/\/+$/, ''),
  mdblistUrl: (env.MDBLIST_URL || 'https://mdblist.com').replace(/\/+$/, ''),
  stevenluUrl: (env.STEVENLU_URL || 'https://popular-movies-data.stevenlu.com').replace(/\/+$/, ''),
  traktUrl: (env.TRAKT_URL || 'https://api.trakt.tv').replace(/\/+$/, ''),
  wikidataUrl: env.WIKIDATA_URL || 'https://query.wikidata.org/sparql',
  backgroundJobs: bool(env.BACKGROUND_JOBS, true),
  oidc: {
    issuer: env.OIDC_ISSUER || undefined,
    clientId: env.OIDC_CLIENT_ID || undefined,
    clientSecret: secret('OIDC_CLIENT_SECRET'),
    name: env.OIDC_NAME || undefined,
    scopes: env.OIDC_SCOPES || undefined,
    autoCreate: env.OIDC_AUTO_CREATE === undefined ? undefined : bool(env.OIDC_AUTO_CREATE, true),
    adminGroup: env.OIDC_ADMIN_GROUP || undefined,
    allowedGroup: env.OIDC_ALLOWED_GROUP || undefined,
    disableLocalLogin: env.DISABLE_LOCAL_LOGIN === undefined ? undefined : bool(env.DISABLE_LOCAL_LOGIN, false),
  },
};

export const dirs = () => ({
  cache: path.join(config.dataDir, 'cache'),
  images: path.join(config.dataDir, 'images'),
  backups: path.join(config.dataDir, 'backups'),
  uploads: path.join(config.dataDir, 'uploads'),
});

export function ensureDirs() {
  for (const d of [config.dataDir, ...Object.values(dirs())]) fs.mkdirSync(d, { recursive: true });
}
