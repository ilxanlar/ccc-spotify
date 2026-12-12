// Lyrics: LRCLIB's synced format ("[01:02.34] words"), the line being sung, and made-up lyrics for mock mode.

export type LyricLine = { t: number; text: string }

/** Parses LRC text into lines sorted by time (ms). A line with several stamps appears once per stamp. */
export function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = []
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)]
    const text = raw.replace(/\[[^\]]*\]/g, '').trim()
    for (const m of stamps) out.push({ t: Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000), text })
  }
  return out.sort((a, b) => a.t - b.t)
}

/** Index of the line being sung at `posMs`, or -1 before the first line. */
export function lyricIndex(lines: LyricLine[], posMs: number): number {
  let i = -1
  for (let j = 0; j < lines.length && lines[j]!.t <= posMs; j++) i = j
  return i
}

const PHRASES = [
  'the harbor lights are low tonight', 'and every wave just pulls me in', 'I left a message on the line',
  'the static hums a song we knew', 'we were running out of time', 'green lights all the way down',
  'hold on, the build is almost through', 'nothing here is what it seems', 'carry me home on the slow current',
  'we merged our hearts and lost the main', '',
]

/** Made-up synced lyrics for the mock's fake tracks: a line every 6 s, the title as the chorus. */
export function fakeLyrics(name: string, durationMs: number): LyricLine[] {
  const seed = [...name].reduce((a, c) => a + c.charCodeAt(0), 0)
  const lines: LyricLine[] = []
  for (let i = 0, t = 8000; t < durationMs - 4000; i++, t += 6000)
    lines.push({ t, text: i % 5 === 4 ? `${name.toLowerCase()}, ${name.toLowerCase()}` : PHRASES[(seed + i) % PHRASES.length]! })
  return lines
}
