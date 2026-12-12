export type Track = { uri: string; name: string; artist: string; album: string; durationMs: number }

export type Player = {
  track: Track | null
  isPlaying: boolean
  progressMs: number
  /** Date.now() when progressMs was read, so the bar can tick between polls. */
  at: number
  device: string | null
  volume: number | null
  shuffle: boolean
  /** Whether the track is in Liked Songs; absent until known. */
  liked?: boolean
}

export type Status = 'unset' | 'disconnected' | 'connected' | 'no-device' | 'offline'

export type Row = {
  id: string
  group: string
  name: string
  sub: string
  kind: 'track' | 'playlist' | 'album' | 'device' | 'info'
  uri: string
  /** For a track inside a playlist or album: play the context from this position. */
  context?: string
  position?: number
}

export type Tab = 'search' | 'playlists' | 'queue' | 'devices' | 'lyrics'

export type View = {
  tab: Tab
  query: string
  offset: number
  title: string
  rows: Row[]
  message: string
  /** True while showing one playlist's tracks, so "back" returns to the list. */
  isInside: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'spotify-player': {
      player: Shaped<Player | null>
      status: Shaped<Status>
      view: Shaped<View>
    }
  }
}
