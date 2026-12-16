export type Track = { uri: string; name: string; artist: string; album: string; durationMs: number }

export type Player = {
  track: Track | null
  isPlaying: boolean
  progressMs: number
  /** Date.now() when progressMs was read, so the time can tick between polls. */
  at: number
  device: string | null
  volume: number | null
  shuffle: boolean
  /** Whether the track is in Liked Songs; absent until known. */
  liked?: boolean
}

export type Status = 'unset' | 'disconnected' | 'connected' | 'no-device' | 'offline'

declare module 'claude-code' {
  interface PluginState {
    'spotify-player': {
      player: Shaped<Player | null>
      status: Shaped<Status>
    }
  }
}
