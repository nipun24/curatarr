# Curatarr

Self-hosted movie and show tracking, with lists that feed Sonarr and Radarr. One container, one data folder.

![Home, with the next episode of each show, and rows of suggestions that say why they are there](docs/screenshots/home.jpg)

- **Track** a movie or the next episode from any page with one tap, or let Plex, Jellyfin or an API do it. Install it on your phone like an app.
- **Know what is next**: the next episode of each show on Home, and a calendar of the coming five weeks, which your own calendar app can subscribe to.
- **Find something to watch** in rows that say why they are there: because you loved something, on your server and not watched yet, or a hidden gem. Narrow them to movies, shows, under 100 minutes or what you already have. No ratings needed.
- **Discover** titles with the same filters that lists use, and save what you found as a list.
- **Build lists** from rules: genre, year, rating, votes, language, country, runtime, popular lists, streaming services by country, keyword, actor, director, studio, franchise, age rating, what you have seen, what you already own. Nest them with “all of” and “any of” groups, ask why a title is in a list, combine lists, or link to lists from elsewhere.
- **Feed Sonarr and Radarr** through a feed address or by adding titles directly.
- **Import** from IMDb, Trakt, TV Time, Letterboxd, Simkl or CSV. Check the matches first, undo it later, and export everything at any time.
- **Look back** with a day-by-day viewing history, and your top genres and shows.
- **Sign in** with a password or any OpenID Connect provider. Several users, each with their own history.
- **See it all on one page**: ratings that link to their sites, cast, trailer, episodes and similar titles, with a button that opens the title in Plex or Jellyfin.
- **Keep it safe** with daily backups that you can restore from Settings.

<p>
  <img src="docs/screenshots/title.jpg" width="69%" alt="A movie's page: ratings, summary, cast and similar titles, with your buttons, rating and viewings beside them">
  <img src="docs/screenshots/phone.jpg" width="28%" alt="A show's page on a phone, with one wide button for the next episode">
</p>

![Editing a list, with the titles that fit beside its rules](docs/screenshots/list.jpg)

![A year of viewings by day, and the top genres and shows](docs/screenshots/statistics.jpg)

The pictures show sample data, with posters and photos from TMDB. Those need a free TMDB key; without one, titles get plain covers.

## Deploy

The image is `ghcr.io/nipun24/curatarr`, for x86 (`linux/amd64`) and ARM (`linux/arm64`). Docker picks the right one.

### With Docker Compose

Save this as `docker-compose.yml` in a new folder:

```yaml
services:
  curatarr:
    image: ghcr.io/nipun24/curatarr:latest
    container_name: curatarr
    restart: unless-stopped
    ports:
      - "8484:8484"
    environment:
      PUID: 1000
      PGID: 1000
      TZ: Etc/UTC
    volumes:
      - ./config:/config
    security_opt:
      - no-new-privileges:true
    stop_grace_period: 20s
```

Set `PUID` and `PGID` to the user that should own the files (`id` shows yours), and start it:

```bash
docker compose up -d
```

### With docker run

```bash
docker run -d --name curatarr --restart unless-stopped -p 8484:8484 -e PUID=1000 -e PGID=1000 -v ./config:/config ghcr.io/nipun24/curatarr:latest
```

### First start

Open `http://YOUR-SERVER:8484` and create the administrator. On first start, Curatarr downloads about 240 MB and builds its catalogue, which takes a few minutes. You can create the administrator meanwhile. Allow 3 GB of disk space and 1 GB of memory.

Then add your TMDB and TVDB keys under Settings, Services.

### On your phone

Curatarr can be installed like an app. It needs an `https` address, which a reverse proxy can give it.

- **iPhone and iPad:** in Safari, tap Share, then Add to Home Screen.
- **Android and computers:** open Settings, Profile, and press **Install**, or use the browser's own menu.

It keeps a copy of its own files, so it opens at once. Your lists and history always come from your server.

### Update

```bash
docker compose pull && docker compose up -d
```

The database is upgraded on start. Going back to an older version needs a backup from before the upgrade.

| Tag            | What you get                        |
| -------------- | ----------------------------------- |
| `latest`       | The newest build of the main branch |
| `1.9.0`, `1.9` | A fixed release |
| `sha-…`        | One exact build, to go back to      |

[CHANGELOG.md](CHANGELOG.md) lists what changed in each release.

### Build it yourself

```bash
git clone https://github.com/nipun24/curatarr.git && cd curatarr && docker compose up -d --build
```

## What it depends on

The catalogue, search, lists and history all live in your own database. These sources fill it:

| Source                                                      | Used for                                                                                                                                                                                                  | Account      | If it disappears                                      |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------- |
| IMDb datasets                                               | Titles, ratings, votes                                                                                                                                                                                    | None         | The last copy stays in use. New titles stop arriving. |
| TMDB                                                        | IDs, posters, summaries, cast, languages, countries, the keywords, people, studios, franchises and age ratings used in filters, what is popular when you search, and which titles go with your favourites | Free key     | IDs, summaries and episodes stay. Pictures and cast go after about six months. |
| TMDB, with data from [JustWatch](https://www.justwatch.com) | What is popular on a streaming service in a country                                                                                                                                                       | The same key | The last results stay in use.                         |
| [MDBList](https://mdblist.com)                              | Copies of the IMDb and JustWatch charts, which do not let programs read them, and two lists by its members                                                                                                | None         | The last results stay in use.                         |
| [StevenLu](https://movies.stevenlu.com)                     | Lists of popular movies                                                                                                                                                                                   | None         | The last results stay in use.                         |
| [Wikidata](https://www.wikidata.org)                        | Links from a score to the title's page on Rotten Tomatoes and Metacritic                                                                                                                                  | None         | Links found before stay. Others open a search.        |
| Trakt                                                       | Its charts                                                                                                                                                                                                | Optional app | The last results stay in use.                         |
| TVDB                                                        | Episodes                                                                                                                                                                                                  | Key          | What was fetched stays in use, then the next source.  |
| Sonarr, Radarr                                              | The same details, when TMDB or TVDB has no answer                                                                                                                                                         | Yours        | The next source is used.                              |
| TVmaze                                                      | Episodes and show posters, as a backup                                                                                                                                                                    | None         | Season and episode numbers come from IMDb.            |
| Trakt                                                       | Copying an account without a file                                                                                                                                                                         | Optional app | Upload the export file.                               |

**Add your keys** under Settings, Services. Once a TMDB key is saved, Curatarr works through the catalogue in the background: titles you use first, then the rest by popularity. The full catalogue takes about eight hours, and everything works in the meantime. It carries on after a restart.

Without keys, Curatarr still runs. It starts with an ID map that ships with the app, made from Wikidata's public data, but titles released later get no TMDB or TVDB ID, language or country until you add a TMDB key.

Pictures are stored locally once fetched. They take up 1 GB at most, or another size you choose under Settings, System; those unseen for longest go first. A picture older than 150 days is replaced the next time somebody looks at it, and deleted if nobody does. Linked lists keep their last good contents when the source fails or suddenly returns nothing.

The IMDb datasets are [licensed for personal and non-commercial use](https://developer.imdb.com/non-commercial-datasets/).

## Suggestions

They are chosen on your server once a day, or sooner after you watch something, from what you finished, watched again, rated or left early. They start once there are about five titles you liked. With a TMDB key, TMDB is asked which titles go with your favourites, which gives the “Because you loved…” rows. It sees those titles, but not your name, dates or ratings.

**Not interested** takes a title away for good. One that was on your screen on five days without you doing anything with it stays away for four weeks. Under Settings, Profile, you can turn suggestions off.

## Import

Upload an export on the Import page. Curatarr reads it and shows what it would add, without saving anything. Titles the catalogue cannot place are looked up on TMDB or TVDB, if you added a key. **Check matches** lists best guesses and titles that were not found, where you can pick the right one or leave an entry out. Then choose **Import**.

**Undo import** removes what it added and puts back the ratings and watchlist entries it replaced. Anything you changed since then is kept. A preview nobody acts on is deleted after 14 days.

## Popular lists

Filters can look at charts and public lists: IMDb Moviemeter, TMDB and Trakt charts, StevenLu, and any streaming service in any country, such as “Netflix · India”. Pick as many as you like. A title has to be on one of them, and the other filters narrow that down.

They are read in the background twice a day. When one stops working, its last titles stay in use. Under Settings, Popular lists, an administrator sees which ones work, adds more by address, and removes those that broke. Trakt's charts need a Trakt app, under Services.

## Connect Sonarr and Radarr

**Feed address.** Open a list, choose **Use in Radarr** or **Use in Sonarr**, and copy the address. In Radarr add a _StevenLu Custom_ or _Custom Lists_ import list; in Sonarr, a _Custom List_.

**Direct.** Add the app under Settings, then switch it on for a list. Curatarr checks every hour, adds at most the number you set, and skips titles on the app's exclusion list. Each title is added once, so anything you delete stays deleted.

Titles that are in either app get an **Open in Sonarr** or **Open in Radarr** button, for administrators. If Curatarr reaches the app at an address your browser cannot open, such as `http://radarr:7878`, edit the app under Settings and enter the address you use.

## Plex

Connect under Settings, with a Plex sign-in or a server address and token. Choose whether to read everything Plex remembers or only new plays; if you imported your past viewings from elsewhere, start with new plays so nothing is counted twice. History is read every 15 minutes and needs no Plex Pass. With Plex Pass, the webhook address shown there records plays at once and copies your Plex ratings. A play you delete in Curatarr stays deleted, even though Plex still has it. Plays that could not be matched to a title are listed on the same page.

Movies and shows on your server get an **Open in Plex** button, for administrators and anyone matched to a Plex account. On a phone or tablet it opens the Plex app if you have it, and otherwise the browser. On a computer it opens Plex in the browser, because Plex's desktop app cannot be opened from a web page. The library is read every hour.

## Jellyfin

Make a key in Jellyfin under Dashboard, API Keys, and enter it with the server's address under Settings, Plex and Jellyfin. What people watch is read every 5 minutes; no plugin is needed. Then choose which Jellyfin account belongs to whom.

Jellyfin remembers only the last time each item was watched, not every time, so older repeat viewings cannot be read. Each time you watch something again from then on, it is added once you finish it. Items marked as watched without a date are left out.

Movies and shows on the server get an **Open in Jellyfin** button. If you open Jellyfin at another address than Curatarr does, such as `https://jellyfin.example.com`, enter it under Links to Jellyfin.

## Calendar link

On the Calendar, press **Subscribe** to open your episodes in your calendar app, or to copy the link. The app reads it again on its own schedule, which can take Google many hours. Episodes with a known time appear at that time, and others as all-day entries.

The link needs no sign-in, so anyone who has it can see those episodes. **Replace this link** stops the old one. Google Calendar reads it from the internet, so it cannot reach a server that is only on your home network. If your proxy asks for a sign-in of its own, let addresses under `/feeds/` through.

## Ratings

IMDb ratings are always there, and TMDB's with a TMDB key. Rotten Tomatoes has no free service of its own, so its scores come from Radarr (movies) and from Plex or Jellyfin (movies and shows on your server). Radarr also gives Metacritic scores.

## Single sign-on

Register the redirect address `https://YOUR-ADDRESS/api/v1/auth/oidc/callback` with your provider, then fill in Settings, Single sign-on, or use the variables below. Link existing accounts from their profile page. GitHub does not offer OpenID Connect sign-in, so it needs a provider such as Authentik in between.

## Settings

| Variable                                                                                                             | Default   |                                                                                        |
| -------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------- |
| `PUID`, `PGID`                                                                                                       | `1000`    | Owner of the files in `/config`                                                        |
| `PORT`                                                                                                               | `8484`    | The port inside the container, for when it uses the host's network                    |
| `PUBLIC_URL`                                                                                                         |           | The address you open, such as `https://curatarr.example.com`. Set it behind a proxy.   |
| `TRUST_PROXY`                                                                                                        | `false`   | `true`, or the proxy's address. Needed for correct sign-in rate limits behind a proxy. |
| `SECRET_KEY`                                                                                                         | generated | Encrypts stored credentials. Without it, a key is kept in `/config/secret.key`.        |
| `CATALOG_MIN_VOTES`                                                                                                  | `10`      | Titles with fewer IMDb votes are left out, unless new or tracked                       |
| `ALLOW_PRIVATE_LIST_URLS`                                                                                            | `false`   | Lets linked lists use addresses on your own network                                    |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`                                                                |           | Single sign-on                                                                         |
| `OIDC_NAME`, `OIDC_SCOPES`, `OIDC_AUTO_CREATE`, `OIDC_ADMIN_GROUP`, `OIDC_ALLOWED_GROUP`, `DISABLE_LOCAL_LOGIN`      |           | Single sign-on options                                                                 |
| `LOG_LEVEL`                                                                                                          | `info`    | `debug`, `info`, `warn`, `error`                                                       |
| `IMDB_DATASET_URL`, `TMDB_URL`, `TVDB_URL`, `TVMAZE_URL`, `TRAKT_URL`, `MDBLIST_URL`, `STEVENLU_URL`, `WIKIDATA_URL` |           | Point at a mirror                                                                      |

`SECRET_KEY` and `OIDC_CLIENT_SECRET` also accept a `_FILE` form for Docker secrets.

## Look after it

**Back up.** A compact backup is written to `/config/backups` every day, and the last seven are kept, or as many as you choose under Settings, System. Copy that folder and `/config/secret.key` somewhere else.

**Restore.** Under Settings, System, choose **Restore** next to a backup, or **Restore from a file**. Curatarr shows what is inside before it replaces anything, and backs up what is there now first. Afterwards you sign in with a username and password from the backup, and the catalogue refills itself.

On a new server, create any administrator, then restore from a file. Put your old `secret.key` in `/config` before the first start, or set the same `SECRET_KEY`. Without it, everything comes back except saved API keys and connections, which you enter again.

If Curatarr does not start, restore by hand: stop the container, delete `curatarr.db-wal` and `curatarr.db-shm`, put the backup in place as `/config/curatarr.db`, and start it.

**Upgrade.** See [Update](#update).

**Locked out.**

```bash
docker exec curatarr curatarr reset-password alice
```

```bash
docker exec curatarr curatarr enable-local-login
```

## API

Create a key on your profile page and send it as `X-Api-Key`. To record a viewing from Tautulli, Jellyfin or a script:

```bash
curl -X POST https://curatarr.example.com/api/v1/scrobble -H 'X-Api-Key: KEY' -H 'Content-Type: application/json' -d '{"type":"episode","tvdb":81189,"season":1,"episode":1}'
```

`imdb` and `tmdb` work too, or an exact `title` and `year`. For episodes, send those of the show. `GET /healthz` reports health.

## Develop

Needs Node 24 or later.

```bash
npm ci --ignore-scripts
```

```bash
npm run dev
```

```bash
npm run dev:web
```

`npm test` runs the suite against local stand-ins for Plex, Jellyfin, Sonarr, Radarr, TMDB and the other services, so it needs no accounts and no internet. [docs/architecture.md](docs/architecture.md) explains how the parts fit together.

## License

[Apache 2.0](LICENSE)

The IMDb, Rotten Tomatoes, Metacritic and TMDB names and logos are trademarks of their owners, are not covered by this license, and do not imply endorsement.
