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

/**
 * The rows under the prompt: the track and its details, then time, progress and, with the lyrics line on
 * (`lyric` not undefined), the lyric being sung. One row when narrow or short on room.
 */
export function statusLines(status: Status, p: Player | null, columns: number, room: number, now: number, lyric?: Seg[]): Seg[][] {
  if (room < 1) return []
  return playerLines(status, p, columns < 80 || room < 2, columns, now, lyric)
}

function playerLines(status: Status, p: Player | null, one: boolean, columns: number, now: number, lyric?: Seg[]): Seg[][] {
  const pair = (a: Seg[], b: Seg[]) => (one ? [a] : [a, b])
  if (status === 'unset')
    return pair(
      [{ text: '♪ ', dim: true }, { text: 'Spotify' }, { text: ' · not set up', dim: true }],
      [{ text: 'run ', dim: true }, { text: '/spotify setup' }, { text: ' (uses your own free Spotify app)', dim: true }],
    )
  if (status === 'disconnected')
    return pair(
      [{ text: '♪ ', dim: true }, { text: 'Spotify' }, { text: ' · not connected', dim: true }],
      [{ text: 'run ', dim: true }, { text: '/spotify login' }, { text: ' to connect (Premium required)', dim: true }],
    )
  if (!p?.track)
    return pair(
      [{ text: '♪ ', dim: true }, { text: 'Spotify' }, { text: ' · nothing playing', dim: true }],
      [{ text: '! ', color: 'yellow' }, { text: 'no active device. Open Spotify, or ', dim: true }, { text: '/spotify device' }, { text: ' to pick one', dim: true }],
    )

  const t = p.track
  const pos = Math.min(t.durationMs, p.progressMs + (p.isPlaying ? now - p.at : 0))
  const offline = status === 'offline' ? ' · offline' : ''
  const heart: Seg = p.liked === undefined ? { text: '♪ ', color: p.isPlaying ? 'green' : undefined, dim: !p.isPlaying } : { text: '❤ ', color: p.liked ? 'red' : undefined, dim: !p.liked }
  const icon: Seg = p.isPlaying ? { text: '⏵ ', color: 'green' } : { text: '⏵ ', dim: true }

  if (one) return [[heart, { text: t.name, dim: !p.isPlaying }, { text: ` · ${t.artist}  `, dim: true }, icon, { text: `${fmt(pos)} `, dim: !p.isPlaying }, { text: `${fmt(t.durationMs)}${offline}`, dim: true }]]

  const width = Math.max(4, Math.min(15, Math.floor((columns - 60) / 2)))
  const filled = t.durationMs ? Math.round((pos / t.durationMs) * width) : 0
  const extra = p.isPlaying
    ? [p.shuffle ? '⇄ shuffle' : '', p.volume === null ? '' : `vol ${p.volume}`, p.device ?? ''].filter(Boolean).join(' · ')
    : 'paused · /spotify play to resume'
  return [
    [heart, { text: t.name, dim: !p.isPlaying }, { text: [` · ${t.artist}`, t.album, extra, offline && 'offline'].filter(Boolean).join(' · '), dim: true }],
    [
      icon,
      { text: `${fmt(pos)} ` },
      { text: `${fmt(t.durationMs)} `, dim: true },
      { text: '▬'.repeat(filled), color: p.isPlaying ? 'green' : undefined, dim: !p.isPlaying },
      { text: '▬'.repeat(width - filled), dim: true },
      ...(lyric?.length ? [{ text: '   ' }, ...lyric] : []),
    ],
  ]
}

export const SETUP_TEXT = `Spotify setup (opened the dashboard in your browser)
Why your own app: Spotify only lets a program control playback through an "app" registered on its developer site.
It's free, it belongs to you, and the mod talks to Spotify straight from your computer: no server of ours sees anything.
  1. developer.spotify.com/dashboard → Create app. Any name and description.
  2. Redirect URI: ${REDIRECT}   API: Web API   → Save
     127.0.0.1 is your own computer: Spotify sends the login back to Claude Code there.
  3. Open the app's Settings, copy the Client ID (not the Client secret), then run:  /spotify setup <client-id>
To change it later, run /spotify setup <client-id> again. Each person uses their own app: Spotify allows only 5 extra users per app. Needs Spotify Premium.`
