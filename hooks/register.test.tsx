import { expect, mock, test } from 'claude-code/testing'

import type { Player } from '../types'
import { FakeSpotify } from './fake'
import { fakeLyrics, lyricIndex, parseLrc } from './lyrics'
import { b64url, challengeFor, fmt, hearts, isClientId, parseCallback, requestPath, statusLines } from './spotify'

const text = (rows: { text: string }[][]) => rows.map(r => r.map(s => s.text).join(''))

const PLAYING: Player = {
  track: { uri: 'spotify:track:1', name: 'Midnight City', artist: 'M83', album: "Hurry Up, We're Dreaming", durationMs: 243_000 },
  isPlaying: true, progressMs: 100_000, at: 1_000, device: 'MacBook Pro', volume: 60, shuffle: false,
}

test('PKCE challenge matches RFC 7636 appendix B', async () => {
  expect(await challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  expect(b64url(new Uint8Array([0xfb, 0xff]))).toBe('-_8')
})

test('callback parsing', () => {
  expect(parseCallback('http://127.0.0.1:8888/callback?code=abc&state=xyz')).toEqual({ code: 'abc', state: 'xyz', error: undefined })
  expect(parseCallback('http://127.0.0.1:8888/callback?error=access_denied&state=x').error).toBe('access_denied')
  expect(parseCallback('nonsense').error).toBe('not a URL')
  expect(requestPath('GET /callback?code=a&state=b HTTP/1.1\r\nHost: x\r\n')).toBe('/callback?code=a&state=b')
  expect(isClientId('0123456789abcdef0123456789ABCDEF')).toBe(true)
  expect(isClientId('nope')).toBe(false)
})

test('status line: paused, no device, not set up, no room, offline, liked', () => {
  expect(fmt(243_000)).toBe('4:03')
  const paused = { ...PLAYING, isPlaying: false }
  expect(text(statusLines('connected', paused, 120, 5, 99_000))[0]).toMatch(/^♡  Midnight City \| M83 \| Hurry Up, We're Dreaming +⏸ 1:40 4:03 \| paused \| \/spotify play to resume$/)
  expect(text(statusLines('connected', paused, 60, 5, 99_000))[0]).toMatch(/^♡  Midnight City \| M83 +⏸ 1:40 4:03 \| paused$/)
  expect(text(statusLines('no-device', null, 120, 5, 0))).toEqual(['♡  Spotify | nothing playing | no active device. Open Spotify, or /spotify device to pick one'])
  expect(text(statusLines('unset', null, 120, 5, 0))).toEqual(['♡  Spotify | not set up | run /spotify setup (uses your own free Spotify app)'])
  expect(text(statusLines('unset', null, 40, 5, 0))).toEqual(['♡  Spotify | not set up'])
  expect(statusLines('connected', PLAYING, 120, 0, 0)).toEqual([])
  expect(text(statusLines('offline', { ...PLAYING, volume: null, device: null }, 120, 5, 0))[0]).toMatch(/^♡  Midnight City \| M83 \| Hurry Up, We're Dreaming +⏵ 1:39 4:03 \| offline$/)
  const liked = statusLines('connected', { ...PLAYING, liked: true }, 120, 5, 0)[0]![0]!
  const notLiked = statusLines('connected', { ...PLAYING, liked: false }, 120, 5, 0)[0]![0]!
  expect([liked.text, liked.color, notLiked.text, notLiked.dim]).toEqual(['♥  ', 'red', '♡  ', true])
  const bright = (q: Player) => statusLines('connected', q, 120, 5, 0)[0]!.filter(x => !x.dim && x.color !== 'subtle' && x.text.trim()).map(x => x.text.trim())
  expect(bright({ ...PLAYING, liked: true })).toEqual(['♥', 'Midnight City', '⏵', '1:39']) // red heart, white ⏵
  expect([{ LANG: 'en_US.UTF-8' }, {}, { LC_ALL: 'C', LANG: 'en_US.UTF-8' }, { LANG: 'C' }, { LANG: 'en_US.UTF-8', TERM: 'dumb' }].map(e => hearts(e).liked + hearts(e).notLiked))
    .toEqual(['♥♡', '♥♡', '*·', '*·', '*·'])
  expect(bright({ ...PLAYING, liked: true, isPlaying: false })).toEqual(['⏸']) // paused: all gray but ⏸
  expect(text(statusLines('connected', PLAYING, 120, 5, 1_000))[0]).toMatch(/ {3}1:40 4:03/) // odd second: ⏵ blinks off, same width
})

test('the status line draws "not set up" before setup', async $ => {
  const ui = await $.ui.mount({
    plugin: 'spotify-player', surface: 'terminal', component: 'StatusLine',
    props: { text: null, isManaged: false, isWorking: false, maxRows: 5, columns: 120 },
  })
  expect(await ui.find({ type: 'Text', text: /not set up/ })).toBeDefined()
  await ui.unmount()
})

for (const interactive of [true, false]) test(interactive ? 'a permission prompt dips the volume, then puts it back' : 'a `claude -p` run never dips', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on, { clientId: '0123456789abcdef0123456789abcdef', refreshToken: 'r' })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })) // no Keychain entry: the store's token is used
  const volumes: string[] = []
  on('http.fetch', (_$, e) => {
    const body = (o: unknown) => ({ value: { status: 200, ok: true, headers: {} as Record<string, string>, text: JSON.stringify(o) } })
    if (e.url.includes('/api/token')) return body({ access_token: 'a', expires_in: 3600 })
    if (e.url.includes('/me/player/volume')) return volumes.push(e.url.split('=')[1]!), body({})
    return body({ is_playing: true, progress_ms: 0, item: { uri: 'spotify:track:1', name: 'x', duration_ms: 1, artists: [], album: { name: '' } }, device: { name: 'Mac', volume_percent: 80 } })
  })
  on('classic.Notification', () => ({}))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('tool.register', (_$, e) => ({ value: { tool: e.name } }))
  await $.session.start({ cwd: '/', surface: interactive ? 'terminal' : null, isInteractive: interactive })
  await $.command.run({ command: 'spotify', args: 'now', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  await $.classic.Notification({ message: 'Claude needs your permission', notification_type: 'permission_prompt' })
  await clock.settle()
  expect(volumes).toEqual(interactive ? ['24'] : [])
  await clock.advance(2500)
  expect(volumes).toEqual(interactive ? ['24', '80'] : [])
})

test('the mock Spotify plays, queues, likes, shuffles and dips', async () => {
  let now = 0
  const f = new FakeSpotify(() => now)
  const api = (m: string, path: string, body?: unknown) => {
    const r = f.fetch(m, 'https://api.spotify.com/v1' + path, body === undefined ? undefined : JSON.stringify(body))
    return { status: r.status, json: r.text ? JSON.parse(r.text) : null }
  }
  expect(api('GET', '/me/player').json.is_playing).toBe(false)
  const hits = api('GET', '/search?q=calm&type=track,playlist&limit=10').json
  expect(hits.tracks.items[0].name).toBe('Calm Refactor')
  expect(hits.playlists.items[0].name).toBe('Calm Focus')
  expect(api('PUT', '/me/player/play', { context_uri: 'spotify:playlist:pl2', offset: { position: 1 } }).status).toBe(204)
  expect(api('GET', '/me/player').json.item.id).toBe('t22')
  api('POST', '/me/player/queue?uri=spotify:track:t00')
  now += 10 * 60_000 // far past the end of t22: the queued track comes next, then the playlist goes on
  const p = api('GET', '/me/player').json
  expect(api('GET', '/me/player/queue').json.queue.map((t: any) => t.id)).not.toContain('t00')
  expect(p.is_playing).toBe(true)
  api('PUT', '/me/library?uris=spotify:track:t11')
  expect(api('GET', '/me/library/contains?uris=spotify:track:t11,spotify:track:t12').json).toEqual([true, false])
  api('PUT', '/me/player/shuffle?state=true')
  expect(api('GET', '/me/player').json.shuffle_state).toBe(true)
  api('PUT', '/me/player/volume?volume_percent=24')
  expect(api('GET', '/me/player/devices').json.devices[0].volume_percent).toBe(24)
  api('PUT', '/me/player', { device_ids: ['d2'], play: true })
  expect(api('PUT', '/me/player/volume?volume_percent=50').json.error.reason).toBe('VOLUME_CONTROL_DISALLOW')
  expect(api('GET', '/nope').status).toBe(404)
})

test('lyrics: LRC parsing and the current line', () => {
  const lines = parseLrc('[ar: x]\n[00:05.50] first\n[00:01.00][00:09.00] chorus\nno stamp')
  expect(lines).toEqual([{ t: 1000, text: 'chorus' }, { t: 5500, text: 'first' }, { t: 9000, text: 'chorus' }])
  expect([lyricIndex(lines, 0), lyricIndex(lines, 5500), lyricIndex(lines, 60_000)]).toEqual([-1, 1, 2])
  expect(fakeLyrics('Slow Current', 159_000).length).toBeGreaterThan(10)
  expect(text(statusLines('connected', PLAYING, 120, 5, 1_000, []))[0]).not.toContain('♪') // between lines: no lyric
})

test('a mistyped Client ID is refused before the browser opens, also on a later /spotify login', async ($, on) => {
  const good = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', bad = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  mock.store(on, { clientId: bad })
  const opened: string[] = []
  on('process.run', (_$, e) => (e.argv[0] === 'open' && opened.push(e.argv[1]!), { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_$, e) => ({ value: { status: 400, ok: false, headers: {}, text: JSON.stringify({ error: JSON.stringify(e).includes(good) ? 'invalid_grant' : 'invalid_client' }) } }))
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('tool.register', (_$, e) => ({ value: { tool: e.name } }))
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  const run = async (args: string) => (await $.command.run({ command: 'spotify', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })) as { text: string }
  expect((await run('login')).text).toContain("Spotify doesn't know the Client ID")
  expect((await run('')).text).toContain('Not set up') // the bad ID was dropped
  expect((await run(`setup ${bad}`)).text).toContain("Spotify doesn't know the Client ID")
  expect(opened).toEqual([])
  expect((await run(`setup ${good}`)).text).toContain('Client ID saved')
  expect(opened.some(u => u.includes(`client_id=${good}`))).toBe(true)
})

test('status line: one line, parts drop in order when it is too narrow', () => {
  const line = (cols: number, lyric?: { text: string }[]) => text(statusLines('connected', PLAYING, cols, 5, 2_000, lyric))
  const wide = line(120, [{ text: 'and every wave just pulls me in' }])
  expect(wide.length).toBe(1)
  expect(wide[0]!.length).toBe(119)
  expect(wide[0]).toMatch(/^♡  Midnight City \| M83   ♪ and every wave just pulls me in +⏵ 1:41 4:03 \| Vol\. 60 \| MacBook Pro$/)
  expect(line(70, [{ text: 'and every wave just pulls me in' }])[0]).toMatch(/^♡  Midnight City \| M83 +⏵ 1:41 4:03 \| Vol\. 60 \| MacBook Pro$/)
  expect(line(40)[0]).toMatch(/^♡  Midnight City \| M83 +⏵ 1:41 4:03$/)
  expect(line(140)[0]).toMatch(/^♡  Midnight City \| M83 \| Hurry Up, We're Dreaming +⏵ 1:41 4:03 \| Vol\. 60 \| MacBook Pro$/) // no lyric: the album fits
  expect(text(statusLines('connected', { ...PLAYING, shuffle: true }, 140, 5, 1_000))[0]).toMatch(/1:40 4:03 \| % \| Vol\. 60 \| MacBook Pro$/)
})
