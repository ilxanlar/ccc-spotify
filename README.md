# spotify-player for Claude Code

spotify-player is a Claude Code mod that controls your Spotify account from the terminal. It shows what's playing in two lines under the prompt, opens a pane for search and your library, and lets Claude play music when you ask in plain words.

```
❤ Copper Rain · Velvet Static · Soft Machines · ⇄ shuffle · vol 60 · Mock Laptop
⏵ 0:42 3:15 ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬   and every wave just pulls me in
```

Sound plays on your Spotify app or speaker through Spotify Connect, not in the terminal. Everything runs through one slash command, `/spotify`, so the mod takes no other command names.

| Part | What you get |
| --- | --- |
| Status line | Track, artist, album and liked heart; time and progress bar with shuffle, volume and device; the lyric being sung |
| Lyrics | The line being sung at the end of the status line, and the whole lyrics in the pane |
| `/spotify` command | Play, pause, skip, volume, like, shuffle, lyrics, devices, setup |
| Pane | Search, your playlists, the queue, your devices and lyrics, beside the chat |
| Claude tool | "Play something calm", "like this song", "skip" |
| Volume dip | The music dips when Claude finishes a long reply or asks for permission |
| Mock mode | A fake Spotify for trying every feature without Premium |

The terminal output in this README comes from the mod itself, running in mock mode, whose tracks and devices are made up.

## Needs

- **Spotify Premium** on the account that owns your Spotify developer app: Spotify allows playback control only for Premium accounts. Without it, mock mode still works.
- **Your own free Spotify developer app** (about two minutes, steps below).
- A Claude Code build with mods (function-hook plugins).
- macOS for automatic login and Keychain storage. Linux and Windows are not tested yet: there, login works by pasting the redirect URL, and the token is kept in the plugin's store.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install spotify-player --marketplace ilxanlar/ccc-spotify
```

Answer `y` to add the marketplace, then pick a scope (user is first; Enter picks it).

From a shell:

```
claude plugin install spotify-player --marketplace ilxanlar/ccc-spotify
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `ilxanlar/ccc-spotify`, then Add plugin.

To try it without Spotify at all, run `/spotify mock on` right after installing.

## Setup

Each person connects their own free Spotify developer app, because Spotify lets one app serve only its owner and 5 more people, and the unlimited tier is only for registered companies. There's no secret involved: login uses PKCE, which needs only the public Client ID.

### Why do I need my own Spotify app?

It sounds odd, but it's the normal way to use Spotify's API, and it's what keeps your account in your hands:

- **Spotify requires it.** Any program that controls playback must be registered as an "app" on developer.spotify.com. Creating one is free, takes two minutes, and isn't publishing anything: it's a private entry in your own account.
- **A shared app can't work.** Spotify lets an app in development mode serve only its owner and 5 other people, and lifts that limit only for registered companies. So each person registers their own.
- **Nothing goes through us.** The mod talks to `accounts.spotify.com` and `api.spotify.com` directly from your computer. There is no server of ours, and the token Spotify gives you stays in your macOS Keychain.
- **The Client ID isn't a password.** It's a public name for your app. Login uses PKCE, so no Client secret is needed: never paste the secret anywhere.
- **You can switch it off any time.** `/spotify logout` deletes the token here; deleting the app in the dashboard, or removing it at spotify.com/account/apps, cuts access everywhere.

### Steps

1. Run `/spotify setup`. It opens the Spotify developer dashboard and prints the steps:

   ```
   > /spotify setup
   spotify-player: Spotify setup (opened the dashboard in your browser)
   Why your own app: Spotify only lets a program control playback through an "app" registered on its developer site.
   It's free, it belongs to you, and the mod talks to Spotify straight from your computer: no server of ours sees anything.
     1. developer.spotify.com/dashboard → Create app. Any name and description.
     2. Redirect URI: http://127.0.0.1:8888/callback   API: Web API   → Save
        127.0.0.1 is your own computer: Spotify sends the login back to Claude Code there.
     3. Open the app's Settings, copy the Client ID (not the Client secret), then run:  /spotify setup <client-id>
   To change it later, run /spotify setup <client-id> again. Each person uses their own app: Spotify allows only 5 extra users per app. Needs Spotify Premium.
   ```
2. Paste the Client ID. The mod checks with Spotify that the ID exists (a mistyped one is refused here, before the browser opens), saves it and opens Spotify's approval page:

   ```
   > /spotify setup <client-id>
   spotify-player: Client ID saved.
   Opening Spotify in your browser to approve access…
   If it didn't open: https://accounts.spotify.com/authorize?client_id=…
   Waiting for approval. If the browser can't reach http://127.0.0.1:8888/callback, copy its address bar and run: /spotify login <that URL>
   ```
3. Approve in the browser. The tab shows "Connected. You can close this tab", and the status line starts showing your music.

The redirect URI is the same for everyone. 127.0.0.1 always means the computer you're on: after you approve, Spotify sends your browser back there, and the mod listens on port 8888 for a few minutes to catch the login. Nothing goes through anyone else's server. If that port is busy, the browser shows an error page: copy its address and run `/spotify login <that URL>`.

You can also put the Client ID in the plugin's settings (`/config`, or the screen `/plugin install` shows). The refresh token is kept in the macOS Keychain, and `/spotify logout` removes it.

## Status line

The status line is two lines under the prompt. The mod asks Spotify every 2 seconds while music plays and every 10 seconds otherwise, and moves the bar on by itself in between. Your own status line, if you have one, stays above these lines.

| Line | Shows |
| --- | --- |
| 1 | ❤ (red: in Liked Songs; gray: not; ♪ while the mod is still checking), track · artist · album, then shuffle, volume and device, or "paused" |
| 2 | ⏵ (green while playing, gray while paused), the time and the length (gray), a short progress bar (green for the played part, gray for the rest), then the line being sung |

Between lyric lines, and for tracks with no lyrics, the line ends after the bar. Every icon is one character, one cell wide, so nothing shifts as states change.

**Playing, liked, shuffle on**

```
❤ Copper Rain · Velvet Static · Soft Machines · ⇄ shuffle · vol 60 · Mock Laptop
⏵ 0:42 3:15 ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬   and every wave just pulls me in
```

**Paused, between lyric lines** (heart, ⏵, track and bar are gray)

```
❤ Copper Rain · Velvet Static · Soft Machines · paused · /spotify play to resume
⏵ 0:42 3:15 ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
```

**Narrow terminal (under 80 columns): one line, no lyrics**

```
❤ Copper Rain · Velvet Static  ⏵ 0:42 3:15
```

**Spotify open nowhere**

```
♪ Spotify · nothing playing
! no active device. Open Spotify, or /spotify device to pick one
```

**Not set up, or logged out**

```
♪ Spotify · not set up
run /spotify setup (uses your own free Spotify app)
```

```
♪ Spotify · not connected
run /spotify login to connect (Premium required)
```

## The /spotify command

`/spotify` alone opens the pane. Every other action is a subcommand, and autocomplete shows the list as you type.

| Subcommand | Does |
| --- | --- |
| `play [song]` | Resume, or play the top match for a search |
| `pause` · `next` · `prev` | Pause, skip, go back one track |
| `vol <0-100>` | Set the volume |
| `like` · `unlike` | Save the current track to Liked Songs, or remove it |
| `shuffle [on\|off]` | Toggle shuffle, or set it |
| `lyrics` | Open the pane's Lyrics tab |
| `lyrics line on\|off` | Show or hide the lyric at the end of the status line (on by default) |
| `device [name]` | List devices, or move playback to one |
| `now` | What's playing, in one line |
| `dip on\|off` | Turn the volume dip on or off |
| `mock on\|off` | Switch to the fake Spotify and back |
| `setup` · `login` · `logout` | Connect your Spotify app, reconnect, forget the token |

**Playback**

```
> /spotify now
Paused: Copper Rain · Velvet Static · Soft Machines (0:00/3:15) on Mock Laptop. uri spotify:track:t11
> /spotify play
Playing.
> /spotify pause
Paused.
> /spotify next
Skipped.
> /spotify prev
Back one track.
> /spotify play calm refactor
Playing Calm Refactor · Lumen Drift
```

**Volume**

```
> /spotify vol 30
Volume 30.
> /spotify vol abc
Usage: /spotify vol <0-100>
```

**Like and shuffle**

```
> /spotify like
❤ Liked Copper Rain · Velvet Static
> /spotify unlike
Removed Copper Rain from Liked Songs.
> /spotify shuffle
Shuffle on.
> /spotify shuffle off
Shuffle off.
```

**Devices**

```
> /spotify device
● Mock Laptop (computer)
  Mock Phone (smartphone)
/spotify device <name> moves playback there.
> /spotify device phone
Playing on Mock Phone.
> /spotify vol 50
Cannot control device volume
> /spotify device laptop
Playing on Mock Laptop.
```

Phones and some speakers refuse volume changes; the mod passes Spotify's answer on, as above.

## The pane

`/spotify` opens a pane beside the chat with five tabs, so you can keep working while you browse. The output below is the pane's text with each button shown in square brackets; in the terminal they are focusable buttons.

| Key | Does |
| --- | --- |
| `1` `2` `3` `4` `5` | Search, Playlists, Queue, Devices, Lyrics |
| Enter | Play the focused row, or open a playlist |
| Tab | Move between rows |
| `l` | Like the current track |
| `s` | Toggle shuffle |
| `n` | Load 10 more search results |
| `b` | Back out of a playlist |
| Esc | Close the pane |

**1 Search** (Spotify returns up to 10 results per type)

```
[ [Search] ]   [ 2 Playlists ]   [ 3 Queue ]   [ 4 Devices ]   [ 5 Lyrics ]   [ l ❤ like ]   [ s ⇄ shuffle off ]
search › calm
Tracks
[ Calm Refactor Lumen Drift  4:09 ]   [ +queue ]
Playlists
[ Calm Focus You (mock) · 5 tracks ]
[ n  more results ]
↵ play · tab to move · 1-5 tabs · esc close
```

**2 Playlists**

```
[ 1 Search ]   [ [Playlists] ]   [ 3 Queue ]   [ 4 Devices ]   [ 5 Lyrics ]   [ l ❤ like ]   [ s ⇄ shuffle off ]
Your playlists
[ Calm Focus 5 ]
[ Upbeat Coding 4 ]
[ Late Night Lo-fi 6 ]
```

**Inside a playlist** (Enter on a track plays the playlist from there)

```
[ ‹ back   Calm Focus ]
[ Copper Rain Velvet Static  3:15 ]   [ +queue ]
[ Calm Refactor Lumen Drift  4:09 ]   [ +queue ]
[ Slow Current Neon Harbor  2:39 ]   [ +queue ]
[ Dial Tone Velvet Static  3:33 ]   [ +queue ]
[ Merge Conflict Lumen Drift  3:51 ]   [ +queue ]
```

**3 Queue** (read only: Spotify's API can't reorder or remove queue items)

```
[ 1 Search ]   [ 2 Playlists ]   [ [Queue] ]   [ 4 Devices ]   [ 5 Lyrics ]   [ l ❤ like ]   [ s ⇄ shuffle off ]
Spotify's API can't reorder or remove queue items.
Now playing
  ⏵ Copper Rain  Velvet Static
Next up
  Harbor Lights  Neon Harbor
  Calm Refactor  Lumen Drift
  Slow Current  Neon Harbor
  Dial Tone  Velvet Static
  Merge Conflict  Lumen Drift
```

**4 Devices** (Enter moves playback there)

```
[ 1 Search ]   [ 2 Playlists ]   [ 3 Queue ]   [ [Devices] ]   [ 5 Lyrics ]   [ l ❤ like ]   [ s ⇄ shuffle off ]
Spotify Connect
[ ● Mock Laptop computer · 30 ]
[ Mock Phone smartphone ]
```

**5 Lyrics**

```
[ 1 Search ]   [ 2 Playlists ]   [ 3 Queue ]   [ 4 Devices ]   [ [Lyrics] ]   [ l ❤ like ]   [ s ⇄ shuffle off ]
Copper Rain · Velvet Static
  we merged our hearts and lost the main
  the harbor lights are low tonight
⏵ and every wave just pulls me in
  copper rain, copper rain
  the static hums a song we knew
  ...
made-up lyrics (mock)
```

## Lyrics

The mod shows the words of the song in two places: at the end of the status line's second line, and in the Lyrics tab of the pane. Spotify's API has no lyrics, so they come from [lrclib.net](https://lrclib.net), a free community database with lyrics timed line by line.

**Lyrics tab.** `/spotify lyrics`, or `5` in the pane, shows up to 15 lines. The line being sung is green with ⏵ in front, lines already sung are gray, and the view keeps the current line near the top as the song plays. Lyrics without timings are shown whole and marked "not synced".

**Lyrics line.** On by default, at the end of the status line's second line. It needs room for two lines and a terminal 80 columns or wider.

```
> /spotify lyrics line off
Lyrics line off.
> /spotify lyrics line on
Lyrics line on: the line being sung shows at the end of the status line, for songs with synced lyrics.
```

| Case | Lyrics line | Lyrics tab |
| --- | --- | --- |
| Synced lyrics | The line being sung | Lines with the current one green |
| Between lines | Nothing after the bar | Last line stays green |
| No lyrics at all | Left out | "No lyrics found for this track." |
| Lyrics without timings | gray "lyrics not synced · /spotify lyrics shows them" | All lines, marked "not synced" |
| Instrumental | (instrumental) | (instrumental) |
| lrclib.net unreachable | gray "couldn't load lyrics" | "Couldn't reach lrclib.net. Press 5 to try again." |

The mod looks lyrics up once per track: first an exact match on title, artist, album and length, then LRCLIB's search.

## Asking Claude

The mod gives Claude a `spotify` tool, so you can ask in plain words: "play something calm", "queue Harbor Lights", "like this song". For a mood, Claude searches playlists and plays the best fit.

| Action | Input |
| --- | --- |
| `now_playing` | none |
| `play` | nothing to resume; `query` (+ `type`) to play the top match; `uri` for a spotify: URI |
| `pause` · `next` · `previous` | none |
| `queue` | a track `query` or `spotify:track:` URI |
| `volume` | `volume` 0–100 |
| `search` | `query` + `type` (track, playlist, album, artist); returns the top 10 with URIs |
| `devices` | none |
| `like` | none: saves the current track |
| `shuffle` | none: toggles it |

```
⏺ spotify(action: "search", query: "calm", type: "playlist")
  ⎿ Calm Focus · by You (mock) · spotify:playlist:pl1
⏺ spotify(action: "play", uri: "spotify:playlist:pl1")
  ⎿ Playing spotify:playlist:pl1
⏺ spotify(action: "queue", query: "harbor lights")
  ⎿ Queued Harbor Lights · Neon Harbor
⏺ spotify(action: "like")
  ⎿ ❤ Liked Copper Rain · Velvet Static
```

## Volume dip

The music drops to 30% of its volume for 2.5 seconds, then comes back, so you notice Claude without a sound of its own. It happens in two cases, only while music plays:

- Claude finishes a reply that took more than 20 seconds.
- Claude Code asks for your permission.

While it dips, the volume on the first line drops, here from 60 to 18:

```
❤ Copper Rain · Velvet Static · Soft Machines · vol 18 · Mock Laptop
⏵ 0:42 3:15 ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬   and every wave just pulls me in
```

It is on by default; `/spotify dip off` turns it off. Devices that refuse volume control, such as most phones, don't dip. If you change the volume yourself during the 2.5 seconds, the mod sets it back to the level from before the dip.

## Mock mode

Mock mode swaps Spotify for a fake inside the mod, so every feature can be tried without Premium, a login or the network. No sound plays, but time moves: the progress bar runs and tracks end and advance.

```
> /spotify mock on
Mock Spotify on: a fake account with 12 tracks, 3 albums, 3 playlists and 2 devices (the phone refuses volume, like real phones). Nothing real is called and no sound plays. /spotify mock off goes back.
```

| The fake has | |
| --- | --- |
| Artists | Neon Harbor, Velvet Static, Lumen Drift |
| Albums | Tidal Lights, Soft Machines, Night Shift (4 tracks each) |
| Playlists | Calm Focus (5), Upbeat Coding (4), Late Night Lo-fi (6) |
| Devices | Mock Laptop, Mock Phone (refuses volume) |

The fake answers at the point where the mod sends its web requests, with the JSON and error reasons the real Spotify uses, so the mod's own code runs as it would for real. Each fake track has made-up synced lyrics, and nothing is sent to lrclib.net. Mock mode stays on across reloads until `/spotify mock off`, but each reload resets the fake's queue, liked tracks and current track.

## Limits

Set by Spotify's Web API (as of 2026):

- Controlling playback needs Premium on the account that owns the Spotify app.
- No recommendations, radio or audio features: Spotify removed them.
- Only your own playlists list their tracks. Enter on someone else's playlist plays it whole.
- The queue can't be reordered or cleared.
- Search returns at most 10 results per type at a time.

## Privacy

The mod talks to Spotify (`accounts.spotify.com`, `api.spotify.com`) from your machine, and to lrclib.net for lyrics. Nothing else is sent anywhere. The refresh token is kept in the macOS Keychain (service `claude-code-spotify-player`), and `/spotify logout` deletes it.

**Lyrics.** While the lyrics line or tab is on (the line is on by default), each new track's title, artist, album and length are sent to lrclib.net, a third party. `/spotify lyrics line off` stops that unless you open the Lyrics tab. Lyrics are copyrighted by their authors; the mod only shows them to you.

## Troubleshooting

| You see | Why | Fix |
| --- | --- | --- |
| `Active premium subscription required for the owner of the app.` | The account that created the Spotify app has no Premium, or it started only hours ago | Get Premium and wait a few hours, or use `/spotify mock on` meanwhile |
| `No active device. Open Spotify somewhere, or run /spotify device.` | Spotify isn't open on any computer, phone or speaker | Open Spotify, then `/spotify device` |
| `Cannot control device volume` | The device, often a phone, refuses volume changes | Change the volume on the device |
| `Liking needs one more permission. Run /spotify login once.` | Your login is older than the like feature | `/spotify login` |
| `Spotify asked to slow down. Try again in a few seconds.` | Too many requests in a short time | Wait a few seconds |
| Status line's first line ends in `· offline` | Spotify can't be reached | It recovers by itself when the network is back |
| `Spotify doesn't know the Client ID …` | The ID was copied wrong, or the app was deleted | Copy it again from the app's Settings and run `/spotify setup <client-id>`. `logout` keeps the ID; `setup` replaces it |
| Spotify says `INVALID_CLIENT` or a redirect URI error | The app's redirect URI doesn't match | Add exactly `http://127.0.0.1:8888/callback` in the app's settings |

## Development

```
claude plugin validate .
claude plugin test .
```

`claude --plugin-dir .` starts a session with the mod loaded from this folder.

## License

[MIT](LICENSE)
