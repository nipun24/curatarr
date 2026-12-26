# How Curatarr works

A Fastify server serves a JSON API and a React interface from one process, with SQLite in WAL mode. `server/src/index.ts` starts everything.

| Part | File |
| --- | --- |
| Schema and migrations | `db.ts` (append only) |
| Catalogue build, in a worker thread | `catalog/refresh.ts` |
| Matching, merging and search | `titles.ts` |
| TMDB and TVDB, and ID matching | `sources.ts` |
| Episodes, summaries and posters | `metadata.ts` |
| Local copies of pictures, their limit and age | `pictures.ts` |
| Cast, crew and scores of one title | `details.ts` |
| Links to Rotten Tomatoes and Metacritic | `pages.ts` |
| Keywords, people, studios and age ratings for filters | `facts.ts` |
| Suggestions and similar titles | `suggest.ts` |
| Popular lists | `charts.ts` |
| What is fetched before anybody asks | `ahead.ts` |
| Backups and restoring them | `backup.ts`, `restore.ts` |
| History and progress | `tracking.ts` |
| Rules, linked lists and feeds | `lists.ts` |
| Sonarr and Radarr | `arr.ts` |
| Plex | `plex.ts` |
| Jellyfin | `jellyfin.ts` |
| Plays neither could match | `missed.ts` |
| Import formats | `importers/parse.ts` |
| Import preview, writing and undo | `importers/apply.ts` |
| Import steps and stored previews | `importers/index.ts` |
| Statistics | `stats.ts` |
| Background work and schedules | `jobs.ts`, `tasks.ts` |
| Sign-in | `auth.ts`, `oidc.ts` |

## Decisions worth knowing

**Popular lists are copies.** `charts.ts` reads charts, public lists and streaming services in a job, and rules only ever look at `chart_titles`. Rules name a list by a key that means the same on every server, such as `service:movie:IN:8`, so backups and exports keep working. A read that fails or returns nothing changes only the error shown to administrators.

**The service worker only keeps the app itself.** `web/public/sw.js` stores the page and the files it names, and never anything under `/api`. An update is used once all of its files have arrived. When something other than the app answers, such as a sign-in page in front of the server, the copy is dropped so that it can be seen.

**Identity.** A title is found by IMDb ID, then TVDB (shows), then TMDB, then by name and year. A name match with a different ID is rejected. Imports may create titles the catalogue lacks; `mergeStubs` folds them in once it learns their IMDb ID.

**IDs.** IMDb's files hold no TMDB or TVDB IDs. `matchTitles` asks TMDB about every title and stores when it did in `tmdb_synced_at`; entries are asked for again after 150 days. After a check, IDs, languages and countries are only what TMDB or TVDB said; older values are cleared. A show in Sonarr keeps its TVDB ID. The map in `server/seed` only fills gaps in titles TMDB has not been asked about.

**Episodes.** The order is TVDB, Sonarr, TMDB, TVmaze, IMDb. If the source that filled a show fails, its episodes are kept as they are, because the next source may number them differently.

**Trend.** IMDb publishes totals only. Each refresh adds the votes gained since the last one to a score that halves every seven days. On the first run, this year's releases get an estimate.

**Best rated.** `weighted` is a Bayesian average, so a handful of perfect votes cannot outrank a well-known title.

**Duplicates.** Plays from automatic sources within six hours of an existing play of the same item are ignored, as Plex, webhooks and imports often report one viewing several times. Plays entered by hand are always kept.

**Smart lists are stored, not live.** Feeds read the last result, so a feed cannot become slow or empty while a refresh fails.

**Rules.** `describe` in `lists.ts` turns a rule set into parts, each with its wording and its SQL. The list query joins the parts, and “Why?” runs them one at a time, so the two cannot disagree. The simple filters always apply; the advanced tree is one more part.

**List loops.** Saving a list follows its sources, and theirs, and refuses a set of rules that leads back to the list.

**Imports.** The preview only reads, and follows the same rules as the import itself; the tests compare the two. An import tags the plays it adds and records the state of each title before and after, which is what undo uses. Undo only touches values that still are what the import made them.

**Deleted plays.** Plex and Jellyfin report their whole history again and again, so deletions are kept in `removed_plays`. A play that began after the deletion is treated as new.

**Reading Jellyfin.** It stores one date for each person and item, so `jellyfin_seen` keeps the date last read, and only a different one is a new viewing. The date already moves when somebody starts an item again, so a repeat with a saved position is skipped, and the activity log tells a finished one from one left in the first minutes. Reads go newest first and stop a day before the last read; once a day they go to the end, for items marked as watched with an older date.

**Reading Plex.** Each sync continues a day before the last play it saw. `rereadPlex` starts again from the chosen starting point, and makes a running sync start over, so a change made meanwhile is not skipped. Plays without a match go to `plex_missed`. The library is read separately into `plex_library`, by ID only, for links into Plex.

**Security.** Passwords use scrypt. Session tokens and API keys are stored as hashes. Credentials for other services are encrypted with AES-256-GCM and never sent to the browser. Linked list addresses are checked against private ranges inside the connection's own DNS lookup, on every redirect. Requests that change data are refused when they come from another origin.

## Add an import format

Write a function in `importers/parse.ts` that returns `ImportItem[]`, recognise the file in `parseUpload`, and add a test with a small sample. Matching, preview, duplicates, reporting and undo are handled for you.
