// A fake Spotify Web API for `/spotify mock on`: answers the requests the mod makes with
// Spotify-shaped JSON, kept in memory, so every feature can be tried without Premium.
// No sound plays; time moves with the clock, and tracks advance when they end.

type Res = { status: number; ok: boolean; headers: Record<string, string>; text: string }

const ARTISTS = ['Neon Harbor', 'Velvet Static', 'Lumen Drift']
const ALBUMS = [
  { id: 'al1', name: 'Tidal Lights', artist: 0, year: '2021' },
  { id: 'al2', name: 'Soft Machines', artist: 1, year: '2019' },
  { id: 'al3', name: 'Night Shift', artist: 2, year: '2024' },
]
const NAMES = [
  ['Harbor Lights', 'Slow Current', 'Glass Waves', 'Pier at Dawn'],
  ['Static Bloom', 'Copper Rain', 'Analog Heart', 'Dial Tone'],
  ['Lo-fi Commit', 'Merge Conflict', 'Green Build', 'Calm Refactor'],
]

const TRACKS = ALBUMS.flatMap((al, a) =>
  NAMES[a]!.map((name, i) => ({
    id: `t${a}${i}`, uri: `spotify:track:t${a}${i}`, name, duration_ms: 150_000 + (a * 4 + i) * 9_000,
    artists: [{ name: ARTISTS[al.artist]! }], album: { name: al.name },
  })),
)
const PLAYLISTS = [
  { id: 'pl1', name: 'Calm Focus', tracks: ['t11', 't23', 't01', 't13', 't21'] },
  { id: 'pl2', name: 'Upbeat Coding', tracks: ['t10', 't22', 't02', 't12'] },
  { id: 'pl3', name: 'Late Night Lo-fi', tracks: ['t20', 't21', 't00', 't03', 't11', 't22'] },
]
const track = (id: string) => TRACKS.find(t => t.id === id)!
const playlistOut = (p: (typeof PLAYLISTS)[number]) =>
  ({ id: p.id, uri: `spotify:playlist:${p.id}`, name: p.name, owner: { display_name: 'You (mock)' }, items: { total: p.tracks.length } })
const albumOut = (al: (typeof ALBUMS)[number]) =>
  ({ id: al.id, uri: `spotify:album:${al.id}`, name: al.name, artists: [{ name: ARTISTS[al.artist]! }], release_date: `${al.year}-01-01` })

export class FakeSpotify {
  devices = [
    { id: 'd1', name: 'Mock Laptop', type: 'Computer', volume_percent: 60 as number | null, is_active: true },
    { id: 'd2', name: 'Mock Phone', type: 'Smartphone', volume_percent: null as number | null, is_active: false }, // refuses volume, like real phones
  ]
  list: string[] = PLAYLISTS[0]!.tracks.slice() // what plays next, in order
  index = 0
  queue: string[] = []
  liked = new Set<string>()
  shuffle = false
  playing = false
  progress = 0 // ms into the track at `at`
  at = 0

  constructor(public now: () => number = Date.now) { this.at = now() }

  fetch(method: string, url: string, body?: string): Res {
    try {
      const [path = '', query = ''] = url.replace(/^https:\/\/[^/]+\/v1/, '').split('?')
      const out = this.route(method, path, new URLSearchParams(query), body ? JSON.parse(body) : undefined)
      return out === undefined ? { status: 204, ok: true, headers: {}, text: '' } : { status: 200, ok: true, headers: {}, text: JSON.stringify(out) }
    } catch (err) {
      const e = err as { status?: number; message?: string; reason?: string }
      const status = e.status ?? 500
      return { status, ok: false, headers: {}, text: JSON.stringify({ error: { status, message: e.message ?? String(err), reason: e.reason } }) }
    }
  }

  private device() { return this.devices.find(d => d.is_active) }
  private current() { return this.list[this.index] }

  private tick() {
    const now = this.now()
    if (this.playing) {
      this.progress += now - this.at
      while (this.current() && this.progress >= track(this.current()!).duration_ms) {
        this.progress -= track(this.current()!).duration_ms
        if (!this.advance()) break
      }
    }
    this.at = now
  }

  private advance(): boolean {
    const q = this.queue.shift()
    if (q) { this.list.splice(this.index + 1, 0, q); this.index++; return true }
    if (this.index + 1 < this.list.length) { this.index++; return true }
    this.playing = false; this.progress = 0 // end of the list
    return false
  }

  private needDevice() {
    if (!this.device()) throw { status: 404, message: 'Player command failed: No active device found', reason: 'NO_ACTIVE_DEVICE' }
  }

  private route(m: string, path: string, q: URLSearchParams, body: any): unknown {
    this.tick()
    const key = `${m} ${path}`
    if (key === 'GET /me') return { display_name: 'Mock listener' }
    if (key === 'GET /me/player') {
      const d = this.device()
      if (!d) return undefined
      return { is_playing: this.playing, progress_ms: this.progress, shuffle_state: this.shuffle, device: d, item: this.current() ? track(this.current()!) : null }
    }
    if (key === 'GET /me/player/devices') return { devices: this.devices }
    if (key === 'PUT /me/player') {
      const d = this.devices.find(x => x.id === body?.device_ids?.[0])
      if (!d) throw { status: 404, message: 'Device not found' }
      this.devices.forEach(x => (x.is_active = x === d))
      if (body.play) this.playing = true
      return undefined
    }
    if (key === 'GET /search') {
      const words = (q.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean)
      const hit = (...s: string[]) => words.some(w => s.join(' ').toLowerCase().includes(w))
      const limit = Number(q.get('limit') ?? 5), offset = Number(q.get('offset') ?? 0)
      const page = <T>(xs: T[]) => ({ items: xs.slice(offset, offset + limit), total: xs.length })
      const types = (q.get('type') ?? '').split(',')
      const out: Record<string, unknown> = {}
      if (types.includes('track')) out.tracks = page(TRACKS.filter(t => hit(t.name, t.artists[0]!.name, t.album.name)))
      if (types.includes('playlist')) out.playlists = page(PLAYLISTS.filter(p => hit(p.name)).map(playlistOut))
      if (types.includes('album')) out.albums = page(ALBUMS.filter(a => hit(a.name, ARTISTS[a.artist]!)).map(albumOut))
      if (types.includes('artist')) out.artists = page(ARTISTS.filter(a => hit(a)).map((name, i) => ({ name, uri: `spotify:artist:a${i}` })))
      return out
    }
    if (key === 'GET /me/playlists') return { items: PLAYLISTS.map(playlistOut) }
    const items = path.match(/^\/playlists\/(\w+)\/items$/)
    if (m === 'GET' && items) {
      const p = PLAYLISTS.find(x => x.id === items[1])
      if (!p) throw { status: 404, message: 'Not found' }
      return { items: p.tracks.map(id => ({ item: track(id) })) }
    }
    if (key === 'GET /me/player/queue') {
      const rest = [...this.queue, ...this.list.slice(this.index + 1)]
      return { currently_playing: this.current() ? track(this.current()!) : null, queue: rest.map(track) }
    }
    if (key === 'GET /me/library/contains') return (q.get('uris') ?? '').split(',').map(u => this.liked.has(u))
    if (path === '/me/library' && (m === 'PUT' || m === 'DELETE')) {
      for (const u of (q.get('uris') ?? '').split(',')) m === 'PUT' ? this.liked.add(u) : this.liked.delete(u)
      return undefined
    }

    // Everything below needs a device, as on real Spotify.
    this.needDevice()
    if (key === 'PUT /me/player/play') {
      if (body?.uris) { this.list = body.uris.map((u: string) => u.split(':').pop()!); this.index = 0; this.progress = 0 }
      else if (body?.context_uri) {
        const [, kind, id] = String(body.context_uri).split(':')
        const ids = kind === 'playlist' ? PLAYLISTS.find(p => p.id === id)?.tracks
          : kind === 'album' ? TRACKS.filter(t => t.album.name === ALBUMS.find(a => a.id === id)?.name).map(t => t.id) : undefined
        if (!ids?.length) throw { status: 404, message: 'Context not found' }
        this.list = this.shuffle ? ids.slice().sort(() => Math.random() - 0.5) : ids.slice()
        this.index = Math.min(body.offset?.position ?? 0, ids.length - 1); this.progress = 0
      }
      if (!this.current()) throw { status: 404, message: 'Nothing to play' }
      this.playing = true
      return undefined
    }
    if (key === 'PUT /me/player/pause') { this.playing = false; return undefined }
    if (key === 'POST /me/player/next') { this.progress = 0; this.advance(); return undefined }
    if (key === 'POST /me/player/previous') {
      if (this.progress < 3000 && this.index > 0) this.index--
      this.progress = 0
      return undefined
    }
    if (key === 'POST /me/player/queue') { this.queue.push(String(q.get('uri')).split(':').pop()!); return undefined }
    if (key === 'PUT /me/player/volume') {
      const d = this.device()!
      if (d.volume_percent === null) throw { status: 403, message: 'Cannot control device volume', reason: 'VOLUME_CONTROL_DISALLOW' }
      d.volume_percent = Number(q.get('volume_percent'))
      return undefined
    }
    if (key === 'PUT /me/player/shuffle') { this.shuffle = q.get('state') === 'true'; return undefined }
    throw { status: 404, message: `The mock has no ${key}` }
  }
}
