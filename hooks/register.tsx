import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import type { Player, Row, Status, Tab, Track, View } from '../types'
import {
  API, PORT, REDIRECT, SETUP_TEXT, TOKEN_URL,
  authorizeUrl, challengeFor, fmt, isClientId, parseCallback, randomString, requestPath,
  statusLines, toPlayer, toTrack,
} from './spotify'
import { FakeSpotify } from './fake'
import { fakeLyrics, lyricIndex, parseLrc, type LyricLine } from './lyrics'

type $ = EngineInterface
const P = 'spotify-player'
const PANE = 'spotify'
const TOOL = 'spotify'
const KEYCHAIN = ['-a', 'refresh-token', '-s', 'claude-code-spotify-player']
const EMPTY: View = { tab: 'search', query: '', offset: 0, title: '', rows: [], message: '', isInside: false }

const player = atom({ plugin: 'spotify-player', key: 'player' } as const, null, { shape: 'player-1' })
const status = atom({ plugin: 'spotify-player', key: 'status' } as const, 'unset', { shape: 'status-1' })
const view = atom({ plugin: 'spotify-player', key: 'view' } as const, EMPTY, { shape: 'view-1' })

class SpotifyError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

const OK_PAGE = [
  'HTTP/1.1 200 OK', 'Content-Type: text/html; charset=utf-8', 'Connection: close', '',
  '<!doctype html><title>Spotify connected</title><body style="font:16px system-ui;padding:40px">Connected. You can close this tab and go back to Claude Code.</body>',
].join('\r\n')

// Module variables start over on every reload; the refresh token is kept outside.
let options: PluginOptions = {}
let access = { token: '', exp: 0 }
let backoffUntil = 0
let lastFetch = 0
let dipUntil = 0
let interactive = true // false under `claude -p`: no status line to feed, no one to dip for
let fake: FakeSpotify | null = null
// Lyrics of the current track, from lrclib.net (Spotify's API has none), or made up in mock mode.
let lyrics: { uri: string; state: 'loading' | 'ok' | 'none' | 'error'; synced: boolean; lines: LyricLine[] } = { uri: '', state: 'none', synced: false, lines: [] }
let lyricsLine = true // /spotify lyrics line on|off
let likedCache: { uri: string; liked?: boolean } = { uri: '' } // asked once per track, not every poll // set by /spotify mock on

// ---------- auth ----------

const clientId = async ($: $) => String((await $.store.get('clientId')) || options.clientId || '')

async function saveRefresh($: $, token: string) {
  // `security -i` reads the command from stdin, so the token never shows in `ps`.
  if (/^[\w.-]+$/.test(token)) {
    try {
      await $.process.run(['security', '-i'], { stdin: `add-generic-password -U ${KEYCHAIN.join(' ')} -w ${token}\n` })
      if ((await keychainRead($)) === token) return void (await $.store.delete('refreshToken'))
    } catch {}
  }
  // shortcut: no Keychain (Linux, Windows) keeps it in the plugin store, upgrade to libsecret / Credential Manager later
  await $.store.set('refreshToken', token)
}

async function keychainRead($: $) {
  try {
    const r = await $.process.run(['security', 'find-generic-password', ...KEYCHAIN, '-w'])
    return r.exitCode === 0 ? r.stdout.trim() : ''
  } catch {
    return ''
  }
}

const loadRefresh = async ($: $) => (await keychainRead($)) || String((await $.store.get('refreshToken')) ?? '')

async function forget($: $) {
  access = { token: '', exp: 0 }
  try { await $.process.run(['security', 'delete-generic-password', ...KEYCHAIN]) } catch {}
  await $.store.delete('refreshToken')
}

async function tokenRequest($: $, form: Record<string, string>) {
  const r = await $.http.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  })
  const j = r.text ? JSON.parse(r.text) : {}
  if (!r.ok) throw new SpotifyError(r.status, j.error_description ?? j.error ?? `token request failed (${r.status})`)
  access = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 }
  if (j.refresh_token) await saveRefresh($, j.refresh_token)
}

async function token($: $): Promise<string | null> {
  if (access.token && Date.now() < access.exp - 60_000) return access.token
  const [refresh, id] = [await loadRefresh($), await clientId($)]
  if (!refresh || !id) return null
  try {
    await tokenRequest($, { grant_type: 'refresh_token', refresh_token: refresh, client_id: id })
    return access.token
  } catch (err) {
    // 400 invalid_grant: revoked or from another app, so log out. Anything else is the network: stay logged in.
    if (err instanceof SpotifyError && err.status === 400) return await forget($), null
    throw new SpotifyError(0, 'Spotify is unreachable right now.')
  }
}

// A mistyped ID passes isClientId but Spotify's approval page then shows only "client_id: Invalid".
// A dummy code exchange tells them apart: invalid_client for an unknown ID, invalid_grant for a real one.
async function unknownClient($: $, id: string): Promise<boolean> {
  try {
    const r = await $.http.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: 'check', redirect_uri: REDIRECT, client_id: id, code_verifier: randomString(48) }).toString(),
    })
    return /invalid_client/.test(r.text ?? '')
  } catch {
    return false // offline: let the browser try
  }
}

const UNKNOWN_CLIENT = (id: string) =>
  `Spotify doesn't know the Client ID ${id}. It was probably copied wrong.\n` +
  'Open your app at developer.spotify.com/dashboard → Settings, copy the Client ID again, then run: /spotify setup <client-id>'

async function login($: $): Promise<string> {
  const id = await clientId($)
  if (!id) return 'No Client ID yet. Run /spotify setup first.'
  if (await unknownClient($, id)) {
    await $.store.delete('clientId') // so status says "not set up" and points at /spotify setup
    const after: Status = (await clientId($)) ? 'disconnected' : 'unset'
    await update($, status, () => after)
    return UNKNOWN_CLIENT(id) + (options.clientId === id ? '\n(This ID comes from the plugin settings in /config: fix or clear it there.)' : '')
  }
  const verifier = randomString(48)
  const state = randomString(16)
  await $.store.set('pending', { verifier, state })
  const url = authorizeUrl(id, await challengeFor(verifier), state)
  void catchCallback($)
  await openUrl($, url)
  return [
    'Opening Spotify in your browser to approve access…',
    `If it didn't open: ${url}`,
    `Waiting for approval. If the browser can't reach ${REDIRECT}, copy its address bar and run: /spotify login <that URL>`,
  ].join('\n')
}

async function catchCallback($: $) {
  try {
    // One request, then nc exits. If the port is taken nc fails at once and the paste-back still works.
    const r = await $.process.run(['nc', '-l', '127.0.0.1', String(PORT)], { stdin: OK_PAGE, timeoutMs: 180_000 })
    const path = requestPath(r.stdout)
    if (path) $.ui.toast(await finishLogin($, `http://127.0.0.1:${PORT}${path}`))
  } catch {}
}

async function finishLogin($: $, url: string): Promise<string> {
  const { code, state, error } = parseCallback(url)
  const pending = (await $.store.get('pending')) as { verifier: string; state: string } | undefined
  if (error) return `Spotify login failed: ${error}`
  if (!code || !pending || state !== pending.state) return 'That login link is expired or not ours. Run /spotify login again.'
  try {
    await tokenRequest($, {
      grant_type: 'authorization_code', code, redirect_uri: REDIRECT,
      client_id: await clientId($), code_verifier: pending.verifier,
    })
  } catch (err) {
    const msg = (err as Error).message
    return /redirect/i.test(msg) ? `Spotify says: ${msg}. In your app's settings add exactly: ${REDIRECT}` : `Spotify login failed: ${msg}`
  }
  await $.store.delete('pending')
  const me = await api($, 'GET', '/me').catch(() => null)
  await poll($)
  return `Connected${me?.display_name ? ` as ${me.display_name}` : ''}. Try /spotify, or ask Claude to play something.`
}

async function openUrl($: $, url: string) {
  for (const cmd of [['open', url], ['xdg-open', url], ['rundll32', 'url.dll,FileProtocolHandler', url]]) {
    try {
      if ((await $.process.run(cmd, { timeoutMs: 5000 })).exitCode === 0) return
    } catch {}
  }
}

// ---------- Web API ----------

const realStatus = async ($: $): Promise<Status> => ((await clientId($)) ? ((await loadRefresh($)) ? 'connected' : 'disconnected') : 'unset')

async function api($: $, method: string, path: string, body?: unknown): Promise<any> {
  if (Date.now() < backoffUntil) throw new SpotifyError(429, 'Spotify asked to slow down. Try again in a few seconds.')
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = fake ? 'mock' : await token($)
    if (!t) throw new SpotifyError(401, (await clientId($)) ? 'Not connected. Run /spotify login.' : 'Not set up. Run /spotify setup.')
    const r = fake ? fake.fetch(method, API + path, body === undefined ? undefined : JSON.stringify(body)) : await $.http.fetch(API + path, {
      method,
      headers: { authorization: `Bearer ${t}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? (method === 'GET' ? undefined : '') : JSON.stringify(body),
    })
    if (r.status === 401 && attempt === 0) { access.token = ''; continue }
    if (r.status === 429) {
      backoffUntil = Date.now() + (Number(r.headers['retry-after'] ?? r.headers['Retry-After']) || 5) * 1000
      throw new SpotifyError(429, 'Spotify asked to slow down. Try again in a few seconds.')
    }
    if (!r.ok) {
      let msg = r.text, reason = ''
      try { const j = JSON.parse(r.text); msg = j.error?.message ?? msg; reason = j.error?.reason ?? '' } catch {}
      if (reason === 'NO_ACTIVE_DEVICE' || (r.status === 404 && /device/i.test(msg))) msg = 'No active device. Open Spotify somewhere, or run /spotify device.'
      else if (reason === 'PREMIUM_REQUIRED') msg = 'Spotify Premium is required to control playback.'
      throw new SpotifyError(r.status, msg)
    }
    return r.text ? JSON.parse(r.text) : null
  }
}

async function poll($: $) {
  lastFetch = Date.now()
  try {
    const s = await api($, 'GET', '/me/player')
    const p = s ? toPlayer(s, Date.now()) : null
    if (p?.track) p.liked = await likedFor($, p.track.uri)
    await update($, player, () => p)
    if (p?.track && (lyricsLine || (await read($, view)).tab === 'lyrics')) void loadLyrics($, p.track)
    await update($, status, () => (s?.item ? 'connected' : 'no-device'))
  } catch (err) {
    const code = err instanceof SpotifyError ? err.status : 0
    const next: Status = code === 401 ? ((await clientId($)) ? 'disconnected' : 'unset') : code === 0 ? 'offline' : 'connected'
    await update($, status, () => next)
  }
}

async function likedFor($: $, uri: string) {
  if (likedCache.uri !== uri) {
    try {
      const [v] = await api($, 'GET', `/me/library/contains?uris=${encodeURIComponent(uri)}`)
      likedCache = { uri, liked: !!v }
    } catch {
      return undefined // unknown: the line shows the note, and the next poll asks again
    }
  }
  return likedCache.liked
}

async function fetchLyrics($: $, t: Track): Promise<{ synced: boolean; lines: LyricLine[] } | null> {
  if (fake) return { synced: true, lines: fakeLyrics(t.name, t.durationMs) }
  const artist = t.artist.split(', ')[0] ?? ''
  const headers = { 'user-agent': 'spotify-player (a Claude Code mod)' } // LRCLIB asks clients to name themselves
  const get = await $.http.fetch(`https://lrclib.net/api/get?${new URLSearchParams({ track_name: t.name, artist_name: artist, album_name: t.album, duration: String(Math.round(t.durationMs / 1000)) })}`, { headers })
  let j: any = get.ok ? JSON.parse(get.text) : null
  if (!j) {
    // An exact match failed (album or duration differ): take the best search hit.
    const s = await $.http.fetch(`https://lrclib.net/api/search?${new URLSearchParams({ track_name: t.name, artist_name: artist })}`, { headers })
    if (!s.ok && s.status !== 404) throw new Error(`lrclib ${s.status}`)
    j = s.ok ? (JSON.parse(s.text) as any[]).find(x => x.syncedLyrics) ?? (JSON.parse(s.text) as any[]).find(x => x.plainLyrics) : null
  }
  if (!j) return null
  if (j.instrumental) return { synced: true, lines: [{ t: 0, text: '(instrumental)' }] }
  if (j.syncedLyrics) return { synced: true, lines: parseLrc(j.syncedLyrics) }
  return j.plainLyrics ? { synced: false, lines: String(j.plainLyrics).split('\n').map(text => ({ t: 0, text })) } : null
}

async function loadLyrics($: $, t: Track) {
  if (lyrics.uri === t.uri) return
  lyrics = { uri: t.uri, state: 'loading', synced: false, lines: [] }
  $.ui.invalidate('ui.render')
  try {
    const got = await fetchLyrics($, t)
    if (lyrics.uri === t.uri) lyrics = got ? { uri: t.uri, state: 'ok', ...got } : { uri: t.uri, state: 'none', synced: false, lines: [] }
  } catch {
    if (lyrics.uri === t.uri) lyrics = { uri: t.uri, state: 'error', synced: false, lines: [] }
  }
  $.ui.invalidate('ui.render')
}

/** What the status line's lyrics row says after its note; undefined drops the row. */
function lyricRow(p: Player | null): { text: string; dim?: boolean }[] | undefined {
  if (!p?.track || lyrics.uri !== p.track.uri) return []
  if (lyrics.state === 'none') return undefined // no lyrics at all: no lyrics row
  if (lyrics.state === 'error') return [{ text: "couldn't load lyrics", dim: true }]
  if (lyrics.state === 'ok' && !lyrics.synced) return [{ text: 'lyrics not synced · /spotify lyrics shows them', dim: true }]
  const now = currentLyric(p)
  if (!now?.text) return [] // between lines: the note alone
  return [{ text: now.text }]
}

/** The synced line being sung now, if any. */
function currentLyric(p: Player | null): { index: number; text: string } | null {
  if (!p?.track || lyrics.uri !== p.track.uri || !lyrics.synced) return null
  const index = lyricIndex(lyrics.lines, p.progressMs + (p.isPlaying ? Date.now() - p.at : 0))
  return index < 0 ? null : { index, text: lyrics.lines[index]!.text }
}

const pollSoon = ($: $) => void $.clock.after(400, () => void poll($))

// ---------- actions (shared by commands, the pane and Claude's tool) ----------

async function search($: $, q: string, type: string, limit = 10, offset = 0) {
  return api($, 'GET', `/search?${new URLSearchParams({ q, type, limit: String(limit), offset: String(offset) })}`)
}

async function play($: $, target?: { uris?: string[]; context_uri?: string; offset?: { position: number } }) {
  await api($, 'PUT', '/me/player/play', target)
  pollSoon($)
}

async function playQuery($: $, query: string, type = 'track'): Promise<string> {
  if (query.startsWith('spotify:')) {
    await play($, query.startsWith('spotify:track:') ? { uris: [query] } : { context_uri: query })
    return `Playing ${query}`
  }
  const r = await search($, query, type, 1)
  const hit = r?.[`${type}s`]?.items?.find(Boolean)
  if (!hit) return `Nothing found for "${query}".`
  await play($, type === 'track' ? { uris: [hit.uri] } : { context_uri: hit.uri })
  const by = hit.artists?.[0]?.name ?? hit.owner?.display_name
  return `Playing ${hit.name}${by ? ` · ${by}` : ''}`
}

async function queueAdd($: $, query: string): Promise<string> {
  let uri = query, name = query
  if (!query.startsWith('spotify:track:')) {
    const hit = (await search($, query, 'track', 1))?.tracks?.items?.find(Boolean)
    if (!hit) return `Nothing found for "${query}".`
    uri = hit.uri
    name = `${hit.name} · ${hit.artists?.[0]?.name ?? ''}`
  }
  await api($, 'POST', `/me/player/queue?uri=${encodeURIComponent(uri)}`)
  return `Queued ${name}`
}

async function control($: $, action: 'pause' | 'next' | 'previous'): Promise<string> {
  await api($, action === 'pause' ? 'PUT' : 'POST', `/me/player/${action}`)
  pollSoon($)
  return { pause: 'Paused.', next: 'Skipped.', previous: 'Back one track.' }[action]
}

async function volume($: $, n: number): Promise<string> {
  const v = Math.max(0, Math.min(100, Math.round(n)))
  await api($, 'PUT', `/me/player/volume?volume_percent=${v}`)
  pollSoon($)
  return `Volume ${v}.`
}

async function devices($: $) {
  return ((await api($, 'GET', '/me/player/devices'))?.devices ?? []) as any[]
}

async function transfer($: $, id: string) {
  await api($, 'PUT', '/me/player', { device_ids: [id], play: true })
  pollSoon($)
}

async function nowPlaying($: $): Promise<string> {
  await poll($)
  const p = await read($, player)
  if (!p?.track) return 'Nothing is playing (no active Spotify device).'
  const t = p.track
  return `${p.isPlaying ? 'Playing' : 'Paused'}: ${t.name} · ${t.artist} · ${t.album} (${fmt(p.progressMs)}/${fmt(t.durationMs)}) on ${p.device ?? 'unknown device'}. uri ${t.uri}`
}

async function like($: $, remove = false): Promise<string> {
  await poll($)
  const t = (await read($, player))?.track
  if (!t) return 'Nothing is playing.'
  try {
    await api($, remove ? 'DELETE' : 'PUT', `/me/library?uris=${encodeURIComponent(t.uri)}`)
  } catch (err) {
    // Tokens from before this feature lack user-library-modify.
    if (err instanceof SpotifyError && err.status === 403) return 'Liking needs one more permission. Run /spotify login once.'
    throw err
  }
  likedCache = { uri: t.uri, liked: !remove }
  await update($, player, p => (p ? { ...p, liked: !remove } : p))
  return remove ? `Removed ${t.name} from Liked Songs.` : `❤ Liked ${t.name} · ${t.artist}`
}

async function shuffle($: $, want?: boolean): Promise<string> {
  const on = want ?? !(await read($, player))?.shuffle
  await api($, 'PUT', `/me/player/shuffle?state=${on}`)
  pollSoon($)
  return on ? 'Shuffle on.' : 'Shuffle off.'
}

// Lower the music for a moment when Claude finishes a long turn or needs you.
async function dip($: $) {
  if (!interactive || (await $.store.get('dip')) === 'off' || Date.now() < dipUntil) return
  const p = await read($, player)
  if (!p?.isPlaying || p.volume === null) return
  const v = p.volume
  dipUntil = Date.now() + 5000
  try {
    await api($, 'PUT', `/me/player/volume?volume_percent=${Math.round(v * 0.3)}`)
  } catch {
    return // e.g. a phone that refuses volume control
  }
  $.clock.after(2500, () => void api($, 'PUT', `/me/player/volume?volume_percent=${v}`).catch(() => {}))
}

const fail = (err: unknown) => (err instanceof Error ? err.message : String(err))

// ---------- the pane ----------

const setView = ($: $, patch: Partial<View>) => update($, view, v => ({ ...v, ...patch }))

const trackRow = (t: any, group: string, i: number, context?: string): Row => ({
  id: `${group}-${i}-${t.id ?? t.uri}`, group, kind: 'track', uri: t.uri, name: t.name,
  sub: `${t.artists?.map((a: any) => a.name).join(', ') ?? ''}  ${fmt(t.duration_ms ?? 0)}`,
  context, position: context ? i : undefined,
})

async function runSearch($: $, query: string, offset: number) {
  if (!query.trim()) return
  await setView($, { query, message: 'Searching…', isInside: false })
  try {
    const r = await search($, query, 'track,playlist,album', 10, offset)
    const rows: Row[] = [
      ...(r.tracks?.items ?? []).filter(Boolean).map((t: any, i: number) => trackRow(t, 'Tracks', offset + i)),
      ...(r.playlists?.items ?? []).filter(Boolean).map((p: any, i: number): Row => ({
        id: `pl-${offset + i}-${p.id}`, group: 'Playlists', kind: 'playlist', uri: p.uri, name: p.name,
        sub: `${p.owner?.display_name ?? ''} · ${p.items?.total ?? p.tracks?.total ?? '?'} tracks`,
      })),
      ...(r.albums?.items ?? []).filter(Boolean).map((a: any, i: number): Row => ({
        id: `al-${offset + i}-${a.id}`, group: 'Albums', kind: 'album', uri: a.uri, name: a.name,
        sub: `${a.artists?.[0]?.name ?? ''} · ${String(a.release_date ?? '').slice(0, 4)}`,
      })),
    ]
    await update($, view, v => ({ ...v, offset, message: rows.length ? '' : 'No results.', rows: offset ? [...v.rows, ...rows] : rows }))
  } catch (err) {
    await setView($, { message: fail(err) })
  }
}

async function switchTab($: $, tab: Tab) {
  await setView($, { tab, rows: [], message: 'Loading…', isInside: false, title: '' })
  try {
    if (tab === 'search') {
      const v = await read($, view)
      await setView($, { message: '' })
      if (v.query) await runSearch($, v.query, 0)
    } else if (tab === 'playlists') {
      const r = await api($, 'GET', '/me/playlists?limit=50')
      const rows: Row[] = (r?.items ?? []).filter(Boolean).map((p: any, i: number): Row => ({
        id: `my-${i}-${p.id}`, group: 'Your playlists', kind: 'playlist', uri: p.uri, name: p.name,
        sub: String(p.items?.total ?? p.tracks?.total ?? ''),
      }))
      await setView($, { rows, message: rows.length ? '' : 'No playlists yet.' })
    } else if (tab === 'queue') {
      const r = await api($, 'GET', '/me/player/queue')
      const now = toTrack(r?.currently_playing)
      const rows: Row[] = [
        ...(now ? [{ id: 'now', group: 'Now playing', kind: 'info' as const, uri: now.uri, name: `⏵ ${now.name}`, sub: now.artist }] : []),
        ...(r?.queue ?? []).slice(0, 30).map((t: any, i: number): Row => ({
          id: `q-${i}-${t.uri}`, group: 'Next up', kind: 'info', uri: t.uri, name: t.name,
          sub: t.artists?.[0]?.name ?? t.show?.name ?? '',
        })),
      ]
      await setView($, { rows, message: rows.length ? "Spotify's API can't reorder or remove queue items." : 'The queue is empty.' })
    } else if (tab === 'lyrics') {
      await setView($, { message: '' })
      const t = (await read($, player))?.track
      if (t && lyrics.state === 'error' && lyrics.uri === t.uri) lyrics.uri = '' // try again
      if (t) void loadLyrics($, t)
    } else {
      const list = await devices($)
      const rows: Row[] = list.map((d: any): Row => ({
        id: `dev-${d.id}`, group: 'Spotify Connect', kind: 'device', uri: d.id,
        name: `${d.is_active ? '● ' : ''}${d.name}`, sub: `${String(d.type).toLowerCase()}${d.volume_percent == null ? '' : ` · ${d.volume_percent}`}`,
      }))
      await setView($, { rows, message: rows.length ? '' : "No devices. Open Spotify on one; it then shows up here." })
    }
  } catch (err) {
    await setView($, { message: fail(err) })
  }
}

async function openPlaylist($: $, row: Row) {
  await setView($, { message: 'Loading…' })
  try {
    const id = row.uri.split(':').pop()
    const r = await api($, 'GET', `/playlists/${id}/items?limit=50`)
    const rows = (r?.items ?? [])
      .map((x: any) => x?.item ?? x?.track)
      .filter((t: any) => t?.uri)
      .map((t: any, i: number) => trackRow(t, row.name, i, row.uri))
    await setView($, {
      rows, isInside: true, title: row.name,
      message: rows.length ? '' : 'Spotify only lists tracks of playlists you own. Press ↵ on it in the list to play it.',
    })
  } catch (err) {
    // Since Feb 2026, playlists you don't own return no items: fall back to playing it whole.
    await setView($, { message: `${fail(err)}. Playing it whole instead.` })
    await play($, { context_uri: row.uri }).catch(e => setView($, { message: fail(e) }))
  }
}

async function activate($: $, row: Row) {
  try {
    if (row.kind === 'track') await play($, row.context ? { context_uri: row.context, offset: { position: row.position ?? 0 } } : { uris: [row.uri] })
    else if (row.kind === 'album') await play($, { context_uri: row.uri })
    else if (row.kind === 'playlist') {
      const v = await read($, view)
      if (v.tab === 'playlists' && !v.isInside) return openPlaylist($, row)
      await play($, { context_uri: row.uri })
    } else if (row.kind === 'device') {
      await transfer($, row.uri)
      await switchTab($, 'devices')
    }
  } catch (err) {
    await setView($, { message: fail(err) })
  }
}

const HELP = 'Usage: /spotify [play [song] | pause | next | prev | vol <0-100> | like | unlike | shuffle [on|off] | lyrics [line on|off] | device [name] | now | dip on|off | mock on|off | setup | login | logout]'

async function openPane($: $): Promise<string> {
  const opened = await $.ui.open({ id: PANE, title: 'Spotify', focus: true, closeOnEscape: true })
  if (!(await read($, view)).rows.length) void switchTab($, (await read($, view)).tab)
  return opened.isPlaced ? 'Spotify pane opened. Esc closes it.' : 'Spotify pane is waiting for a wider terminal.'
}

async function simpleCommand($: $, command: string, a: string): Promise<string> {
  if (command === 'play') return a ? playQuery($, a) : (await play($), 'Playing.')
  if (command === 'pause') return control($, 'pause')
  if (command === 'next') return control($, 'next')
  if (command === 'prev') return control($, 'previous')
  if (command === 'vol') return /^\d+$/.test(a) ? volume($, Number(a)) : 'Usage: /spotify vol <0-100>'
  if (command === 'lyrics') {
    if (a === 'line on' || a === 'line off') {
      lyricsLine = a === 'line on'
      await $.store.set('lyricsLine', lyricsLine ? 'on' : 'off')
      const t = (await read($, player))?.track
      if (lyricsLine && t) void loadLyrics($, t)
      $.ui.invalidate('ui.render')
      return lyricsLine ? 'Lyrics line on: the line being sung shows at the end of the status line, for songs with synced lyrics.' : 'Lyrics line off.'
    }
    if (a) return 'Usage: /spotify lyrics [line on|off]'
    await update($, view, v => ({ ...v, tab: 'lyrics' as const, rows: [] }))
    return openPane($)
  }
  if (command === 'like' || command === 'unlike') return like($, command === 'unlike')
  if (command === 'shuffle') return a === 'on' || a === 'off' || !a ? shuffle($, a ? a === 'on' : undefined) : 'Usage: /spotify shuffle [on|off]'
  if (command === 'dip') {
    if (a !== 'on' && a !== 'off') return `Volume dip is ${(await $.store.get('dip')) === 'off' ? 'off' : 'on'}. /spotify dip on|off changes it.`
    await $.store.set('dip', a)
    return a === 'on' ? 'Volume dip on: music dips when Claude finishes a long turn or needs you.' : 'Volume dip off.'
  }
  if (command !== 'device') return HELP
  const list = await devices($)
  if (!list.length) return 'No devices. Open Spotify on a computer, phone or speaker first.'
  if (!a) return list.map(d => `${d.is_active ? '●' : ' '} ${d.name} (${String(d.type).toLowerCase()})`).join('\n') + '\n/spotify device <name> moves playback there.'
  const d = list.find(x => x.name.toLowerCase().includes(a.toLowerCase()))
  if (!d) return `No device matching "${a}".`
  await transfer($, d.id)
  return `Playing on ${d.name}.`
}

/** The Lyrics tab: a window of lines around the one being sung, which is green. */
function lyricsPane(p: Player | null, Text: any) {
  const t = p?.track
  if (!t) return <Text dimColor>Nothing is playing.</Text>
  const head = <Text bold>{`${t.name} · ${t.artist}`}</Text>
  if (lyrics.uri !== t.uri || lyrics.state === 'loading') return [head, <Text dimColor>Loading lyrics…</Text>]
  if (lyrics.state === 'none') return [head, <Text dimColor>No lyrics found for this track.</Text>]
  if (lyrics.state === 'error') return [head, <Text dimColor>Couldn't reach lrclib.net. Press 5 to try again.</Text>]
  const now = currentLyric(p)?.index ?? -1
  const start = lyrics.synced ? Math.max(0, now - 3) : 0
  return [
    head,
    ...lyrics.lines.slice(start, start + 15).map((l, k) => {
      const i = start + k
      return <Text color={i === now ? 'green' : undefined} dimColor={lyrics.synced && i < now}>{`${i === now ? '⏵' : ' '} ${l.text}`}</Text>
    }),
    <Text dimColor>{`${lyrics.synced ? '' : 'not synced · '}${fake ? 'made-up lyrics (mock)' : 'lyrics from lrclib.net'}`}</Text>,
  ]
}

export const register: Register = (on, opts) => {
  options = opts

  // ---------- hooks ----------

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'spotify',
      description: 'Spotify: open the player, or run a subcommand',
      argumentHint: 'play [song] | pause | next | prev | vol <0-100> | like | shuffle | lyrics [line on|off] | device [name] | now | dip on|off | mock on|off | setup | login | logout',
      immediate: true,
    })

    await $.tool.register({
      name: TOOL,
      title: 'Spotify',
      description:
        "Control the user's Spotify playback on their own account (Spotify Connect: sound plays on their Spotify app or device, not here). " +
        'Actions: now_playing; play (no query or uri: resume; query: search and play the top match of `type`, default track; uri: a spotify: URI); ' +
        'pause; next; previous; queue (a track query or spotify:track: URI); volume (0-100); search (top 10 of `type`, with URIs, to pick from); devices; ' +
        'like (save the current track to Liked Songs); shuffle (toggle). ' +
        'For moods ("something calm"), search type playlist and play the best fit.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['now_playing', 'play', 'pause', 'next', 'previous', 'queue', 'volume', 'search', 'devices', 'like', 'shuffle'] },
          query: { type: 'string' },
          type: { type: 'string', enum: ['track', 'playlist', 'album', 'artist'] },
          uri: { type: 'string' },
          volume: { type: 'number' },
        },
        required: ['action'],
      },
      isDeferred: false,
      searchHint: 'spotify music play pause song playlist',
    })

    if ((await $.store.get('mock')) === 'on') fake = new FakeSpotify()
    lyricsLine = (await $.store.get('lyricsLine')) !== 'off' // on by default
    const first: Status = fake ? 'connected' : await realStatus($)
    await update($, status, () => first)
    interactive = e.isInteractive || e.surface !== null
    if (!interactive) return started // the tool still works; it fetches on demand
    if ((await read($, status)) === 'connected') void poll($)

    // Poll every 2 s while playing, 10 s otherwise; redraw each second so the bar moves in between.
    $.clock.every(1000, () => void (async () => {
      const s = await read($, status)
      if (s === 'unset' || s === 'disconnected') return
      const p = await read($, player)
      if (Date.now() - lastFetch >= (p?.isPlaying ? 2000 : 10_000)) await poll($)
      else if (p?.isPlaying) $.ui.invalidate('ui.render')
    })())
    return started
  })

  on('command.run', { command: 'spotify' }, async ($, e) => {
    const [sub = '', ...rest] = e.args.trim().split(/\s+/)
    const arg = rest.join(' ')
    if (sub === 'setup') {
      if (!arg) {
        void openUrl($, 'https://developer.spotify.com/dashboard')
        return { text: SETUP_TEXT }
      }
      if (!isClientId(arg)) return { text: `That doesn't look like a Client ID (32 letters and digits). Copy it from your app's page in the dashboard.` }
      if (await unknownClient($, arg)) return { text: UNKNOWN_CLIENT(arg) }
      await $.store.set('clientId', arg)
      await forget($)
      await update($, status, () => 'disconnected')
      return { text: `Client ID saved.\n${await login($)}` }
    }
    if (sub === 'login') {
      if (arg) {
        const text = await finishLogin($, arg)
        return { text }
      }
      return { text: await login($) }
    }
    if (sub === 'logout') {
      await forget($)
      await update($, player, () => null)
      const after: Status = (await clientId($)) ? 'disconnected' : 'unset'
      await update($, status, () => after)
      return { text: 'Logged out of Spotify. Your token was removed from this machine.' }
    }
    if (sub === 'mock') {
      if (arg !== 'on' && arg !== 'off') return { text: `Mock Spotify is ${fake ? 'on' : 'off'}. /spotify mock on|off changes it.` }
      fake = arg === 'on' ? new FakeSpotify() : null
      await $.store.set('mock', arg)
      await update($, player, () => null)
      const after: Status = fake ? 'connected' : await realStatus($)
      await update($, status, () => after)
      if (after === 'connected') await poll($)
      return {
        text: fake
          ? 'Mock Spotify on: a fake account with 12 tracks, 3 albums, 3 playlists and 2 devices (the phone refuses volume, like real phones). Nothing real is called and no sound plays. /spotify mock off goes back.'
          : 'Mock Spotify off. Back to your real account.',
      }
    }
    const s = await read($, status)
    if (s === 'unset') return { text: 'Not set up. Run /spotify setup.' }
    if (s === 'disconnected') return { text: 'Not connected. Run /spotify login.' }
    if (!sub) return { text: await openPane($) }
    if (sub === 'now') return { text: await nowPlaying($) }
    try {
      return { text: await simpleCommand($, sub, arg) }
    } catch (err) {
      return { text: fail(err) }
    }
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined && e.reason === 'answer' && e.durationMs >= 20_000) void dip($)
    return done
  })

  on('classic.Notification', async ($, e, next) => {
    if (e.notification_type === 'permission_prompt') void dip($)
    return next(e)
  })

  on('tool.run', { tool: 'mcp__spotify-player__spotify' }, async ($, e) => {
    const input = e as unknown as { action: string; query?: string; type?: string; uri?: string; volume?: number }
    let text: string
    try {
      switch (input.action) {
        case 'now_playing': text = await nowPlaying($); break
        case 'play': text = input.uri || input.query ? await playQuery($, input.uri || input.query!, input.type) : (await play($), 'Resumed.'); break
        case 'pause': text = await control($, 'pause'); break
        case 'next': text = await control($, 'next'); break
        case 'previous': text = await control($, 'previous'); break
        case 'queue': text = input.uri || input.query ? await queueAdd($, input.uri || input.query!) : 'queue needs a query or uri.'; break
        case 'volume': text = typeof input.volume === 'number' ? await volume($, input.volume) : 'volume needs a number 0-100.'; break
        case 'devices': text = (await devices($)).map(d => `${d.is_active ? '(active) ' : ''}${d.name} · ${d.type} · id ${d.id}`).join('\n') || 'No devices.'; break
        case 'search': {
          const type = input.type ?? 'track'
          const items = ((await search($, input.query ?? '', type, 10))?.[`${type}s`]?.items ?? []).filter(Boolean)
          text = items.map((x: any) => `${x.name}${x.artists ? ` · ${x.artists.map((a: any) => a.name).join(', ')}` : x.owner ? ` · by ${x.owner.display_name}` : ''} · ${x.uri}`).join('\n') || 'No results.'
          break
        }
        case 'like': text = await like($); break
        case 'shuffle': text = await shuffle($); break
        default: text = `Unknown action ${input.action}.`
      }
    } catch (err) {
      text = `Spotify error: ${fail(err)}`
    }
    return { result: text, content: [{ type: 'text', text }] }
  })

  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const { Box, Text } = $.ui.resolve(e)
    const own = e.props.text ? e.props.text.split('\n').length : 0
    const p = await read($, player)
    const lines = statusLines(await read($, status), p, e.props.columns, e.props.maxRows - own, Date.now(), lyricsLine ? lyricRow(p) : undefined)
    if (!lines.length) return next(e)
    return (
      <Box flexDirection="column">
        {await next(e)}
        {lines.map(segs => (
          <Text>{segs.map(s => <Text color={s.color} dimColor={s.dim}>{s.text}</Text>)}</Text>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const v = await read($, view)
    const s = await read($, status)
    const tabs: [Tab, string, string][] = [['search', 'Search', '1'], ['playlists', 'Playlists', '2'], ['queue', 'Queue', '3'], ['devices', 'Devices', '4'], ['lyrics', 'Lyrics', '5']]
    let group = ''

    if (s === 'unset' || s === 'disconnected')
      return (
        <Box flexDirection="column">
          <Text>{s === 'unset' ? 'Spotify is not set up yet.' : 'Spotify is not connected.'}</Text>
          <Text dimColor>Run {s === 'unset' ? '/spotify setup' : '/spotify login'} in the prompt.</Text>
        </Box>
      )

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={2}>
          {tabs.map(([id, label, key]) => (
            <Button key={`tab-${id}`} hotkey={key} onPress={() => void switchTab($, id)}>
              {v.tab === id ? <Text bold>{`[${label}]`}</Text> : <Text dimColor>{`${key} ${label}`}</Text>}
            </Button>
          ))}
          <Button key="like" hotkey="l" onPress={() => void like($).then(t => $.ui.toast(t), err => $.ui.toast(fail(err)))}><Text dimColor>l ❤ like</Text></Button>
          <Button key="shuffle" hotkey="s" onPress={() => void shuffle($).then(t => $.ui.toast(t), err => $.ui.toast(fail(err)))}>
            <Text dimColor>{`s ⇄ shuffle ${(await read($, player))?.shuffle ? 'on' : 'off'}`}</Text>
          </Button>
        </Box>
        {v.tab === 'search' && (
          <Input key="q" label="search " placeholder="song, artist, album, playlist" value={v.query} autoFocus submitLabel="search"
            onSubmit={q => void runSearch($, q, 0)} />
        )}
        {v.isInside && <Button key="back" hotkey="b" onPress={() => void switchTab($, 'playlists')}>{`‹ back   ${v.title}`}</Button>}
        {v.message !== '' && <Text dimColor>{v.message}</Text>}
        {v.tab === 'lyrics' && lyricsPane(await read($, player), Text)}
        {v.rows.map(row => {
          const heading = row.group !== group && !v.isInside ? (group = row.group) : null
          return (
            <Box flexDirection="column">
              {heading !== null && <Text dimColor>{heading}</Text>}
              {row.kind === 'info' ? (
                <Text>{`  ${row.name}  `}<Text dimColor>{row.sub}</Text></Text>
              ) : (
                <Box flexDirection="row" gap={1}>
                  <Button key={row.id} onPress={() => void activate($, row)}>{row.name} <Text dimColor>{row.sub}</Text></Button>
                  {row.kind === 'track' && <Button key={`q-${row.id}`} label="+queue" onPress={() => void queueAdd($, row.uri).then(t => $.ui.toast(t), err => $.ui.toast(fail(err)))} />}
                </Box>
              )}
            </Box>
          )
        })}
        {v.tab === 'search' && v.rows.length > 0 && (
          <Button key="more" hotkey="n" onPress={() => void runSearch($, v.query, v.offset + 10)}>n  more results</Button>
        )}
        <Text dimColor>↵ play · tab to move · 1-5 tabs · esc close</Text>
      </Box>
    )
  })
}
