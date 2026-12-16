// Pure helpers: no `$`, so the tests can call them directly.
import type { Player, Status, Track } from '../types'

export const API = 'https://api.spotify.com/v1'
export const TOKEN_URL = 'https://accounts.spotify.com/api/token'
export const PORT = 8888
export const REDIRECT = `http://127.0.0.1:${PORT}/callback`
export const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
  'user-library-modify',
].join(' ')

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** base64url without padding (RFC 4648 §5), as PKCE wants. */
export function b64url(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63)
    if (i + 1 < bytes.length) out += B64.charAt((n >> 6) & 63)
    if (i + 2 < bytes.length) out += B64.charAt(n & 63)
  }
  return out
}

export function randomString(bytes: number): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)))
}

export async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return b64url(new Uint8Array(digest))
}

export function authorizeUrl(clientId: string, challenge: string, state: string): string {
  const q = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: REDIRECT,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    scope: SCOPES,
    state,
  })
  return `https://accounts.spotify.com/authorize?${q}`
}

export function parseCallback(url: string): { code?: string; state?: string; error?: string } {
  try {
    const q = new URL(url.trim()).searchParams
    return { code: q.get('code') ?? undefined, state: q.get('state') ?? undefined, error: q.get('error') ?? undefined }
  } catch {
    return { error: 'not a URL' }
  }
}

/** The path of the first request line nc printed: `GET /callback?code=… HTTP/1.1`. */
export function requestPath(raw: string): string | undefined {
  return /^GET (\S+) HTTP/m.exec(raw)?.[1]
}

export const isClientId = (s: string) => /^[0-9a-f]{32}$/i.test(s)

export function toTrack(item: any): Track | null {
  if (!item) return null
  return {
    uri: item.uri,
    name: item.name ?? 'Unknown',
    artist: item.artists?.map((a: any) => a.name).join(', ') ?? item.show?.name ?? '',
    album: item.album?.name ?? item.show?.name ?? '',
    durationMs: item.duration_ms ?? 0,
  }
}

export function toPlayer(s: any, now: number): Player {
  return {
    track: toTrack(s.item),
    isPlaying: !!s.is_playing,
    progressMs: s.progress_ms ?? 0,
    at: now,
    device: s.device?.name ?? null,
    volume: s.device?.volume_percent ?? null,
    shuffle: !!s.shuffle_state,
  }
}

export function fmt(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export type Seg = { text: string; color?: string; dim?: boolean }

// What gives way when the line is too narrow, first to last. The liked dot, track, artist, ⏵/⏸ and time always stay.
const DROP = ['album', 'shuffle', 'device', 'volume', 'hint', 'lyric'] as const
type Part = (typeof DROP)[number]
// Between parts: a bar in the theme's `subtle` color, a step grayer than the dim text around it.
const SEP: Seg = { text: ' | ', color: 'subtle' }

/** Liked / not-liked marks: ♥ ♡, or * · when the locale says the terminal is not UTF-8 (or TERM=dumb). No locale set counts as UTF-8. */
export function hearts(env: Record<string, string | undefined>): { liked: string; notLiked: string } {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG
  return env.TERM === 'dumb' || (locale && !/utf-?8/i.test(locale)) ? { liked: '*', notLiked: '·' } : { liked: '♥', notLiked: '♡' }
}
// Set once at startup from the terminal's env (the plugin runtime has no process.env).
export const marks = hearts({})

/**
 * The one row under the prompt: track, artist, album and the lyric being sung on the left,
 * time, shuffle, volume and device (or "paused") pinned to the right edge. Parts drop in DROP order until it fits.
 */
export function statusLines(status: Status, p: Player | null, columns: number, room: number, now: number, lyric?: Seg[]): Seg[][] {
  if (room < 1) return []
  columns -= 1 // a full-width line can wrap; keep one cell free
  const note = (what: string, hint: string): Seg[][] => {
    const line: Seg[] = [{ text: `${marks.notLiked}  `, dim: true }, { text: 'Spotify' }, SEP, { text: what, dim: true }]
    const full: Seg[] = [...line, SEP, { text: hint, dim: true }]
    return [cells(full) <= columns ? full : line]
  }
  if (status === 'unset') return note('not set up', 'run /spotify setup (uses your own free Spotify app)')
  if (status === 'disconnected') return note('not connected', 'run /spotify login to connect (Premium required)')
  if (!p?.track) return note('nothing playing', 'no active device. Open Spotify, or /spotify device to pick one')

  const t = p.track
  const pos = Math.min(t.durationMs, p.progressMs + (p.isPlaying ? now - p.at : 0))
  const heart: Seg = p.liked && p.isPlaying ? { text: `${marks.liked}  `, color: 'red' } : { text: `${p.liked ? marks.liked : marks.notLiked}  `, dim: true } // paused: all gray
  const build = (hide: Set<Part>) => {
    const left: Seg[] = [heart, { text: t.name, dim: !p.isPlaying }, SEP, { text: t.artist, dim: true }]
    if (!hide.has('album') && t.album) left.push(SEP, { text: t.album, dim: true })
    if (!hide.has('lyric') && lyric?.length) left.push({ text: '   ♪ ', dim: true }, ...lyric.map(s => ({ ...s, dim: true }))) // lyric in the artist's dim color
    const extra = p.isPlaying
      ? [!hide.has('shuffle') && p.shuffle && '%', !hide.has('volume') && p.volume !== null && `Vol. ${p.volume}`, !hide.has('device') && p.device]
      : ['paused', !hide.has('hint') && '/spotify play to resume']
    const tail = [...extra, status === 'offline' && 'offline'].filter((x): x is string => !!x).flatMap(x => [SEP, { text: x, dim: true }])
    // ⏵ blinks with the once-a-second redraw: shown on even seconds, a same-width blank on odd ones.
    // shortcut: parity of the wall clock, so a late tick can hold a frame twice; count ticks instead if it stutters
    const icon = p.isPlaying ? (Math.floor(now / 1000) % 2 ? '  ' : '⏵ ') : '⏸ '
    const right: Seg[] = [{ text: icon }, { text: fmt(pos), dim: !p.isPlaying }, { text: ` ${fmt(t.durationMs)}`, dim: true }, ...tail]
    return { left, right, fits: cells(left) + 2 + cells(right) <= columns }
  }
  const hide = new Set<Part>()
  for (const part of DROP) if (!build(hide).fits) hide.add(part)
  // Hiding a later part can free room for an earlier one: put back what fits, most important first.
  for (const part of [...hide].reverse()) {
    hide.delete(part)
    if (!build(hide).fits) hide.add(part)
  }
  const { left, right } = build(hide)
  return [[...left, { text: ' '.repeat(Math.max(1, columns - cells(left) - cells(right))) }, ...right]]
}

// shortcut: counts code points, so wide (CJK, emoji) titles are under-measured; upgrade to a cell-width count if they misalign
const cells = (segs: Seg[]) => segs.reduce((n, s) => n + [...s.text].length, 0)

export const SETUP_TEXT = `Spotify setup (opened the dashboard in your browser)
Why your own app: Spotify only lets a program control playback through an "app" registered on its developer site.
It's free, it belongs to you, and the mod talks to Spotify straight from your computer: no server of ours sees anything.
  1. developer.spotify.com/dashboard → Create app. Any name and description.
  2. Redirect URI: ${REDIRECT}   API: Web API   → Save
     127.0.0.1 is your own computer: Spotify sends the login back to Claude Code there.
  3. Open the app's Settings, copy the Client ID (not the Client secret), then run:  /spotify setup <client-id>
To change it later, run /spotify setup <client-id> again. Each person uses their own app: Spotify allows only 5 extra users per app. Needs Spotify Premium.`
