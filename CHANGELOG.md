# Changes

## Unreleased

- The Calendar shows a week at a time, with a column for each day, or a row for each day on a phone. The arrows go up to five weeks ahead.
- Subscribe on the Calendar gives you a private link, so that your episodes show up in Apple Calendar, Google Calendar and others.
- Episodes appear on the day they air where you are. TVDB's air times were ignored, so an evening show in the United States was a day early in Asia and Australia, also in Up next. When TVDB or TMDB gives no time, TVmaze is asked.
- The installed app has a back button on large tablets too, such as an iPad held sideways.
- On a phone or tablet, Open in Plex opens the Plex app when it is installed, and the browser when it is not.
- A title that is in Sonarr or Radarr has a button that opens it there, also right after you send it. If you open those apps at another address than Curatarr does, enter it under Settings, Sonarr and Radarr.

## 1.9.0

- Up next shows each show's artwork, with the next episode and a button to mark it watched. On a phone you swipe through the shows, and suggestions start higher up.
- Suggestions come in short rows that say why they are there: because you loved something, on your server and not watched yet, picked for you, and hidden gems. Movies you may have seen have a row of their own.
- Choose what you are in the mood for above them: movies, shows, under 100 minutes, or on your server.
- A suggestion that was on screen on five days without you doing anything with it stays away for four weeks.
- Progress looks the same everywhere: one plain bar, instead of ticks or blocks that changed with the number of episodes. Up next shows how far you are through the season.
- Undo after marking an episode watched in Up next works again. It was applied to the episode after it.
- Pictures no longer pile up. They take up 1 GB at most, and those unseen for longest make room for new ones. Choose another size, or none, under Settings, System. Pictures older than 150 days are replaced when somebody looks at them, and deleted if nobody does.

## 1.8.1

- Creating the first account no longer fails with "database is locked" while the catalogue is being built. The same goes for anything else saved meanwhile.
- The page for the first account says that the catalogue is being built in the background, and asks you to wait while the account is created.
- The first catalogue is ready sooner: it waits for 240 MB instead of 300 MB, and is built in about half the time. Home shows how much has been downloaded.
- A download that is interrupted, also by a restart, goes on from where it stopped. Slow connections are no longer cut off after 30 minutes.

## 1.8.0

- A title's page has its artwork behind the top, from TMDB.
- Ratings are given with stars.
- Phones have a back button on every page that the bar at the bottom does not open.
- Trailer is one of the buttons beside Watchlist, on phones too.
- Age ratings follow a country chosen in Settings, Profile, and are the same on every device. Until you choose one, they are American.
- Running times read like 1h 50m.

## 1.7.1

- Home no longer has a search bar of its own. Track, on every page, and the / key open the same search.

## 1.7.0

- Follow is gone, because the watchlist does the same: a show on it has its new episodes on the Calendar, and moves to your library with the first episode you watch. Shows you followed and never started are moved to your watchlist. Imports do the same with shows followed elsewhere.

## 1.6.2

- Track opens with the keyboard ready on phones, without a second tap on the search box.
- Esc closes the Track window, and any other, also when something is typed in its search box.

## 1.6.1

- Starting something again in Jellyfin only counts as another viewing once it is finished. Before, it was added as soon as it began, even if you stopped after a minute.

## 1.6.0

- Jellyfin can be connected like Plex, under Settings, Plex and Jellyfin. What each person watches is recorded within minutes, without a plugin, and titles on the server get an “Open in Jellyfin” button.
- A saved list can be searched by title.
- On a title's page, each rating is the link to the title there, with the number of votes below it. The separate row of links is gone. Pages on Rotten Tomatoes and Metacritic are found through Wikidata, ahead of time, and a title without one opens a search.
- Title pages are laid out anew. Your buttons, rating and viewings have a column of their own, the cast and episodes start under the poster, and a phone shows tracking first with one row of buttons below it.
- Title pages end with more titles like this one, from TMDB.

## 1.5.0

- Popular lists take the place of the streaming filter. Pick any number of charts, public lists and streaming services, each with its own country, such as Netflix in the US with Sony LIV in India. Lists that used a streaming service are converted.
- Settings has a page for popular lists, where administrators see which ones work, add more and remove those that broke.
- Popular lists are read in the background, and keep their last titles when a source is down.

## 1.4.1

- Filters and lists are 4 to 10 times as fast on a full catalogue. The database grows by about 200 MB for it, and the first start after the update takes some seconds longer.
- Posters and details of what you are likely to open are fetched ahead, in the background. Allow about 600 MB for the pictures.
- Pages open right away and fill in the rest, where they used to wait for other servers.

## 1.4.0

- Curatarr can be installed on a phone or computer like an app, with its own icon and no browser around it. Settings, Profile shows how. It needs an https address.
- It opens at once, also on a slow connection, from a copy of the app’s own files. Your lists and history are never stored on the device this way.
- New filters in Discover and smart lists: keyword, actor, director or creator, studio or network, franchise and age rating. They need a TMDB key, and cover titles with 500 or more IMDb votes and everything you use. After the update they fill in over an hour or more, most popular titles first.
- A new filter screen: the common filters sit above the titles, everything in use shows as chips you can remove, and “All filters” opens the rest beside the results.
- The sidebar can be collapsed to icons.
- Calendar and Statistics can be reached on a phone again, from Library.
- Settings has a theme choice: automatic, light or dark, for each browser.
- Removing something from your history can be undone.
- On touch screens, a poster shows only the button that marks a movie watched. The rest moved to a menu beside the title. Rating stars and episode ticks are easier to tap.
- Every page has its own name in the browser tab.
- Amber text and buttons are easier to read in the light theme.
- Home shows every suggestion made for you, nine across: about 60. Home scrolls again.
- Shows left halfway are no longer suggested on Home. They are still in Library.
- The three Up next cards share the full width again instead of leaving a gap on wide screens.
- “Seen it?” suggestions are recent movies that fit your taste, on your watchlist or not. Being on the watchlist no longer puts a movie first.
- History shows posters by month, with the date and episode number. An evening of one show's episodes is one poster, and its ✕ removes them all.

## 1.3.0

- Home fits on one screen: the search, the next three episodes, and one grid of suggestions sized to the window.
- The suggestions are made from what you watch, with the reason for each when you point at a poster. No ratings needed. They mix shows left halfway, new shows and movies, and movies you may have seen. The ✕ on a poster takes it away, and Settings turns them all off.
- Plex plays that were not recognised leave the list once you mark them watched yourself, and can be dismissed.
- The Calendar shows the next 30 days with posters, by month. A show's episodes released on one day share one poster.
- Sign-ins no longer store the browser's name, which nothing used.

## 1.2.0

- Track anything in seconds: a Track button on every page (or press `/`), and a search on Home. One tap records it. The date and a rating are optional.
- Search understands typos and loose spelling, and puts what people know first. With a TMDB key, popular new releases lead too.
- A list can be switched between movies and shows after it is made, and a linked list says so when its address holds the other kind.
- Back returns to where you were on a page, with the same filters.
- A simpler Home: what you watch now, movies you may have just seen, and little else.
- Filter by streaming service and country, in Discover and in smart lists, with a TMDB key.
- The version is shown under the menu and in Settings, with a link to what is new.
- Show pages say whether a show has ended or is continuing, and set your lists apart from links to other sites.

## 1.1.0

- Restore a backup from Settings, from the list or from a file. It shows what is inside first, and backs up what it replaces.
- Title pages show the cast, director or creator, writers, release date, age rating, studio or network, tagline and trailer.
- Rotten Tomatoes and Metacritic scores, when Radarr or Plex is connected.
- Placeholders while a title's details load.
- Episodes of a show opened for the first time appear by themselves, however long their source takes.

## 1.0.0

The first release.

- **Tracking** for movies and shows: by hand, from Plex, or through an API. Progress for each show, what to watch next, a calendar and statistics.
- **Lists** from rules, with nested "all of" and "any of" groups and an explanation of why a title is in a list. Also lists you pick by hand, and lists linked from elsewhere.
- **Sonarr and Radarr**: a feed address for each list, or titles added directly.
- **Plex**: history every 15 minutes, or at once with Plex Pass. Choose to read everything or only new plays, see which plays were not recognised, and open titles in Plex.
- **Import** from IMDb, Trakt, TV Time, Letterboxd, Simkl and CSV, with a preview and undo. Export everything at any time.
- **Accounts**: several users, each with their own history, and sign-in with a password or OpenID Connect.
- **One container** for x86 and ARM, with daily backups.

Plex, Sonarr, Radarr, single sign-on and copying a Trakt account directly have been tested against stand-ins, not yet against the real services. Please report anything that does not work.
