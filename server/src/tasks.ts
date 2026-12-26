import { instances, syncArr } from './arr.ts';
import { getAhead } from './ahead.ts';
import { createBackup } from './backup.ts';
import { refreshCharts } from './charts.ts';
import { catalogReady, runRefresh } from './catalog/index.ts';
import { applyJob, readJob, tidyImports, traktJob } from './importers/index.ts';
import { syncJellyfin, syncJellyfinLibrary } from './jellyfin.ts';
import { defineJob, enqueue } from './jobs.ts';
import { refreshAll } from './lists.ts';
import { refreshTracked } from './metadata.ts';
import { tidyPictures } from './pictures.ts';
import { syncPlex, syncPlexLibrary } from './plex.ts';
import { getSettings } from './settings.ts';
import { hasTmdb, matchTitles } from './sources.ts';
import { suggestAll } from './suggest.ts';

export function registerJobs() {
  defineJob('catalog.refresh', { label: 'Update the catalogue', everyMinutes: 24 * 60, handler: async (_p, c) => { const r = await runRefresh(c.progress); enqueue('lists.refresh'); return r; } });
  defineJob('plex.sync', { label: 'Read Plex history', everyMinutes: 15, enabled: () => !!getSettings('plex').token, handler: (_p, c) => syncPlex(c.progress) });
  defineJob('plex.library', { label: 'Read the Plex library', everyMinutes: 60, enabled: () => !!getSettings('plex').token && catalogReady(), handler: (_p, c) => syncPlexLibrary(c.progress) });
  defineJob('jellyfin.sync', { label: 'Read what was watched in Jellyfin', everyMinutes: 5, enabled: () => !!getSettings('jellyfin').token, handler: (_p, c) => syncJellyfin(c.progress) });
  defineJob('jellyfin.library', { label: 'Read the Jellyfin library', everyMinutes: 60, enabled: () => !!getSettings('jellyfin').token && catalogReady(), handler: (_p, c) => syncJellyfinLibrary(c.progress) });
  defineJob('lists.refresh', { label: 'Refresh lists', everyMinutes: 6 * 60, enabled: catalogReady, handler: async (_p, c) => { const r = await refreshAll(c.progress); if (instances().length) enqueue('arr.sync'); return r; } });
  defineJob('charts', { label: 'Refresh popular lists', everyMinutes: 12 * 60, enabled: catalogReady, handler: async (_p, c) => { const r = await refreshCharts(c); if (r.refreshed) enqueue('lists.refresh'); return r; } });
  defineJob('arr.sync', { label: 'Sync Sonarr and Radarr', everyMinutes: 60, enabled: () => instances().length > 0, handler: (_p, c) => syncArr(c.progress) });
  defineJob('titles.match', { label: 'Match titles with TMDB', everyMinutes: 60, enabled: () => hasTmdb() && catalogReady(), handler: async (_p, c) => {
    const r = await matchTitles(c);
    if (r.matched >= 500) enqueue('lists.refresh'); // new languages and countries can change what fits
    return r;
  } });
  defineJob('shows.refresh', { label: 'Update episodes', everyMinutes: 6 * 60, handler: (_p, c) => refreshTracked(c.progress) });
  defineJob('suggestions', { label: 'Choose suggestions', everyMinutes: 24 * 60, enabled: catalogReady, handler: async (_p, c) => { const r = await suggestAll(c); enqueue('ahead'); return r; } });
  defineJob('ahead', { label: 'Fetch posters and details ahead', everyMinutes: 6 * 60, enabled: catalogReady, handler: (_p, c) => getAhead(c) });
  defineJob('pictures', { label: 'Delete old pictures', everyMinutes: 24 * 60, handler: async () => tidyPictures() });
  defineJob('backup', { label: 'Back up', everyMinutes: 24 * 60, handler: async () => { tidyImports(); return createBackup(); } });

  defineJob('import.read', { label: 'Read an import', handler: readJob });
  defineJob('import.trakt', { label: 'Read a Trakt account', handler: traktJob });
  defineJob('import.apply', { label: 'Import', handler: applyJob });
}
