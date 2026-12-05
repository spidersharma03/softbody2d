/**
 * Sound effects and background music. No assets: every sound is an oscillator
 * or a puff of noise with an envelope, and the music is a little sequencer
 * playing a tune written out below.
 */

interface Song {
  /** beats per minute */
  bpm: number
  /** one chord per bar: bass note, then the notes of the chord (MIDI numbers) */
  chords: number[][]
  /** the tune: eight notes per bar, 0 = rest */
  tune: number[]
  /** timbre of the lead */
  lead: OscillatorType
  /** how much of the lead goes to the echo */
  echo: number
  swing: number
}

const SONGS: Song[] = [
  // The Kitchen — a bouncy arpeggio in C
  {
    bpm: 108, lead: 'triangle', echo: 0.25, swing: 0.12,
    chords: [[36, 60, 64, 67], [36, 60, 64, 67], [33, 57, 60, 64], [33, 57, 60, 64], [41, 57, 60, 65], [41, 57, 60, 65], [43, 59, 62, 67], [43, 59, 62, 65]],
    tune: [
      64, 67, 72, 67, 64, 67, 72, 0,   74, 72, 67, 64, 67, 0, 0, 0,
      64, 69, 72, 69, 64, 69, 72, 0,   76, 72, 69, 64, 69, 0, 0, 0,
      65, 69, 72, 69, 65, 69, 72, 0,   77, 76, 72, 69, 72, 0, 69, 0,
      67, 71, 74, 71, 67, 71, 74, 0,   79, 77, 74, 71, 74, 0, 72, 74,
    ],
  },
  // The Workshop — clockwork, in D mixolydian
  {
    bpm: 116, lead: 'square', echo: 0.18, swing: 0,
    chords: [[38, 57, 62, 66], [38, 57, 62, 66], [36, 55, 60, 64], [36, 55, 60, 64], [43, 59, 62, 67], [43, 59, 62, 67], [38, 57, 62, 66], [45, 57, 61, 64]],
    tune: [
      62, 66, 69, 66, 74, 0, 69, 0,    72, 0, 69, 66, 69, 0, 0, 0,
      60, 64, 67, 64, 72, 0, 67, 0,    71, 0, 67, 64, 67, 0, 0, 0,
      67, 71, 74, 71, 79, 0, 74, 0,    78, 0, 74, 71, 74, 0, 0, 0,
      62, 66, 69, 74, 78, 0, 74, 0,    73, 0, 69, 64, 69, 0, 73, 76,
    ],
  },
  // The Waterworks — slow and floaty, in F
  {
    bpm: 92, lead: 'sine', echo: 0.5, swing: 0.08,
    chords: [[41, 60, 64, 69], [41, 60, 64, 69], [40, 59, 62, 67], [40, 59, 62, 67], [38, 57, 60, 65], [38, 57, 60, 65], [36, 55, 59, 64], [36, 55, 59, 64]],
    tune: [
      69, 0, 72, 0, 76, 0, 0, 72,      77, 0, 0, 76, 72, 0, 0, 0,
      67, 0, 71, 0, 74, 0, 0, 71,      76, 0, 0, 74, 71, 0, 0, 0,
      65, 0, 69, 0, 72, 0, 0, 69,      74, 0, 0, 72, 69, 0, 0, 0,
      64, 0, 67, 0, 71, 0, 0, 67,      72, 0, 0, 71, 67, 0, 69, 0,
    ],
  },
  // Clover Meadow — a skipping tune in G
  {
    bpm: 104, lead: 'triangle', echo: 0.3, swing: 0.16,
    chords: [[43, 59, 62, 67], [43, 59, 62, 67], [36, 60, 64, 67], [36, 60, 64, 67], [40, 59, 64, 67], [40, 59, 64, 67], [38, 57, 62, 66], [38, 57, 62, 66]],
    tune: [
      67, 0, 71, 74, 79, 0, 74, 0,     76, 74, 71, 0, 74, 0, 0, 0,
      67, 0, 72, 76, 79, 0, 76, 0,     84, 0, 79, 76, 79, 0, 0, 0,
      71, 0, 76, 79, 83, 0, 79, 0,     81, 79, 76, 0, 79, 0, 76, 0,
      74, 0, 78, 81, 86, 0, 81, 0,     78, 0, 74, 0, 69, 0, 74, 0,
    ],
  },
  // Willow River — flowing, in D
  {
    bpm: 94, lead: 'sine', echo: 0.45, swing: 0.06,
    chords: [[38, 57, 62, 66], [38, 57, 62, 66], [35, 59, 62, 66], [35, 59, 62, 66], [43, 59, 62, 67], [43, 59, 62, 67], [45, 57, 61, 64], [45, 57, 61, 67]],
    tune: [
      66, 69, 74, 69, 78, 74, 69, 74,  76, 0, 0, 74, 69, 0, 0, 0,
      66, 71, 74, 71, 78, 74, 71, 74,  76, 0, 0, 78, 74, 0, 0, 0,
      67, 71, 74, 71, 79, 74, 71, 74,  78, 0, 0, 76, 74, 0, 0, 0,
      64, 69, 73, 69, 76, 73, 69, 73,  74, 0, 73, 0, 69, 0, 0, 0,
    ],
  },
  // Whispering Woods — hushed, in A minor
  {
    bpm: 84, lead: 'sine', echo: 0.6, swing: 0.1,
    chords: [[45, 57, 60, 64], [45, 57, 60, 64], [41, 57, 60, 65], [41, 57, 60, 65], [36, 55, 60, 64], [36, 55, 60, 64], [40, 56, 59, 64], [40, 56, 59, 62]],
    tune: [
      69, 0, 0, 72, 76, 0, 0, 0,       74, 0, 72, 0, 69, 0, 0, 0,
      69, 0, 0, 72, 77, 0, 0, 0,       76, 0, 72, 0, 69, 0, 0, 0,
      67, 0, 0, 72, 76, 0, 0, 79,      76, 0, 72, 0, 67, 0, 0, 0,
      68, 0, 0, 71, 76, 0, 0, 0,       74, 0, 71, 0, 68, 0, 71, 0,
    ],
  },
  // Windy Hilltop — wide open, in C
  {
    bpm: 112, lead: 'triangle', echo: 0.35, swing: 0.12,
    chords: [[36, 60, 64, 67], [36, 60, 64, 67], [43, 59, 62, 67], [43, 59, 62, 67], [45, 57, 60, 64], [45, 57, 60, 64], [41, 57, 60, 65], [43, 59, 62, 65]],
    tune: [
      72, 0, 76, 79, 84, 0, 79, 76,    79, 0, 0, 0, 76, 0, 72, 0,
      74, 0, 79, 83, 86, 0, 83, 79,    83, 0, 0, 0, 79, 0, 74, 0,
      72, 0, 76, 81, 84, 0, 81, 76,    81, 0, 0, 0, 76, 0, 72, 0,
      72, 0, 77, 81, 84, 0, 0, 81,     79, 0, 83, 0, 86, 0, 79, 0,
    ],
  },
]

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12)

export class Sound {
  private _muted = false
  private _music = true
  private ac: AudioContext | null = null
  private sfx: GainNode | null = null
  private musicBus: GainNode | null = null
  private echoIn: GainNode | null = null
  private noise: AudioBuffer | null = null

  private song = 0
  private step = 0
  private nextTime = 0
  timer: ReturnType<typeof setInterval> | null = null

  get muted(): boolean { return this._muted }
  set muted(m: boolean) {
    this._muted = m
    if (this.sfx && this.ac) this.sfx.gain.setTargetAtTime(m ? 0 : 1, this.ac.currentTime, 0.02)
  }

  get music(): boolean { return this._music }
  set music(on: boolean) {
    this._music = on
    if (this.musicBus && this.ac) this.musicBus.gain.setTargetAtTime(on ? 0.5 : 0, this.ac.currentTime, 0.15)
    if (on) this.ctx()
  }

  /** Browsers only allow audio after a gesture, so everything is built on first use. */
  private ctx(): AudioContext | null {
    try {
      if (!this.ac) {
        const ac = this.ac = new AudioContext()
        this.sfx = ac.createGain()
        this.sfx.gain.value = this._muted ? 0 : 1
        this.sfx.connect(ac.destination)
        this.musicBus = ac.createGain()
        this.musicBus.gain.value = this._music ? 0.5 : 0
        this.musicBus.connect(ac.destination)
        // a feedback delay, for a bit of room around the music
        const delay = ac.createDelay(1)
        delay.delayTime.value = 0.31
        const fb = ac.createGain()
        fb.gain.value = 0.34
        const tone = ac.createBiquadFilter()
        tone.type = 'lowpass'
        tone.frequency.value = 2200
        this.echoIn = ac.createGain()
        this.echoIn.connect(delay)
        delay.connect(tone).connect(fb).connect(delay)
        tone.connect(this.musicBus)
        // a second of white noise, for hats, splashes and smashes
        this.noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate)
        const d = this.noise.getChannelData(0)
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
        this.nextTime = ac.currentTime + 0.1
        this.timer = setInterval(() => this.schedule(), 40)
      }
      if (this.ac.state === 'suspended') void this.ac.resume()
    } catch {
      return null
    }
    return this.ac
  }

  /** Call on any user gesture: lets the music start. */
  wake(): void { this.ctx() }

  /** Which chapter's tune to play. Changes at the next bar. */
  setSong(i: number): void {
    const s = Math.max(0, Math.min(SONGS.length - 1, i))
    if (s !== this.song) { this.song = s; this.step = 0 }
  }

  // ---------------------------------------------------------------------- music

  private voice(freq: number, t: number, dur: number, type: OscillatorType, gain: number, out: AudioNode, echo = 0): void {
    const ac = this.ac!
    const osc = ac.createOscillator()
    const g = ac.createGain()
    osc.type = type
    osc.frequency.value = freq
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    osc.connect(g)
    g.connect(out)
    if (echo > 0 && this.echoIn) {
      const send = ac.createGain()
      send.gain.value = echo
      g.connect(send).connect(this.echoIn)
    }
    osc.start(t)
    osc.stop(t + dur + 0.03)
  }

  private hit(t: number, dur: number, freq: number, gain: number, out: AudioNode, type: BiquadFilterType = 'highpass'): void {
    const ac = this.ac!
    if (!this.noise) return
    const src = ac.createBufferSource()
    src.buffer = this.noise
    const f = ac.createBiquadFilter()
    f.type = type
    f.frequency.value = freq
    const g = ac.createGain()
    g.gain.setValueAtTime(gain, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    src.connect(f).connect(g).connect(out)
    src.start(t, Math.random() * 0.5)
    src.stop(t + dur + 0.02)
  }

  /** Queue up everything that falls in the next fifth of a second. */
  private schedule(): void {
    const ac = this.ac
    if (!ac || !this.musicBus) return
    if (ac.state !== 'running') { this.nextTime = ac.currentTime + 0.1; return }
    // after a stall (a background tab) do not try to catch up
    if (this.nextTime < ac.currentTime - 0.2) this.nextTime = ac.currentTime + 0.05
    const out = this.musicBus
    while (this.nextTime < ac.currentTime + 0.2) {
      const song = SONGS[this.song]
      const eighth = 60 / song.bpm / 2
      if (this._music) {
        const i = this.step % 64
        const bar = i >> 3, beat = i & 7
        const t = this.nextTime + (beat & 1 ? eighth * song.swing : 0)
        const chord = song.chords[bar]
        // bass: root on one and the "and" of two, the fifth on three
        if (beat === 0 || beat === 3) this.voice(hz(chord[0]), t, eighth * 1.6, 'triangle', 0.3, out)
        else if (beat === 4) this.voice(hz(chord[0] + 7), t, eighth * 1.4, 'triangle', 0.22, out)
        else if (beat === 6) this.voice(hz(chord[0] + 12), t, eighth, 'triangle', 0.16, out)
        // chord: soft stabs off the beat
        if (beat === 2 || beat === 6) {
          for (let k = 1; k < chord.length; k++) this.voice(hz(chord[k]), t, eighth * 1.5, 'sine', 0.07, out, 0.3)
        }
        // tune
        const note = song.tune[i]
        if (note) {
          const g = song.lead === 'square' ? 0.055 : song.lead === 'sine' ? 0.16 : 0.13
          this.voice(hz(note), t, eighth * (song.lead === 'sine' ? 2.6 : 1.5), song.lead, g, out, song.echo)
        }
        // a tick of percussion
        if (beat % 2 === 0) this.hit(t, 0.04, 7000, beat === 4 ? 0.07 : 0.035, out)
        if (beat === 0) this.voice(70, t, 0.14, 'sine', 0.3, out)
      }
      this.step++
      this.nextTime += eighth
    }
  }

  // -------------------------------------------------------------------- effects

  private tone(from: number, to: number, dur: number, type: OscillatorType, gain: number, delay = 0): void {
    const ac = this.ctx()
    if (!ac || !this.sfx || this._muted) return
    const t = ac.currentTime + delay
    const osc = ac.createOscillator()
    const g = ac.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(from, t)
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    osc.connect(g).connect(this.sfx)
    osc.start(t)
    osc.stop(t + dur + 0.02)
  }

  private burst(dur: number, freq: number, gain: number, type: BiquadFilterType = 'highpass'): void {
    const ac = this.ctx()
    if (!ac || !this.sfx || this._muted) return
    this.hit(ac.currentTime, dur, freq, gain, this.sfx, type)
  }

  jump(): void { this.tone(260, 620, 0.16, 'sine', 0.16) }
  land(): void { this.tone(150, 60, 0.12, 'triangle', 0.2) }
  star(): void { this.tone(880, 1320, 0.09, 'triangle', 0.14); this.tone(1320, 1760, 0.14, 'triangle', 0.12, 0.08) }
  button(): void { this.tone(420, 300, 0.07, 'square', 0.07) }
  die(): void { this.tone(400, 70, 0.4, 'sawtooth', 0.13) }
  win(): void { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, f, 0.2, 'triangle', 0.14, i * 0.09)) }
  click(): void { this.tone(700, 500, 0.05, 'triangle', 0.08) }
  bounce(): void { this.tone(180, 720, 0.22, 'sine', 0.2); this.tone(360, 900, 0.14, 'triangle', 0.08, 0.02) }
  pop(): void { this.burst(0.09, 1200, 0.35); this.tone(600, 150, 0.08, 'square', 0.08) }
  smash(): void { this.burst(0.35, 3200, 0.3); this.tone(2400, 900, 0.12, 'triangle', 0.08); this.tone(3100, 1400, 0.18, 'triangle', 0.06, 0.05) }
  snip(): void { this.tone(1500, 500, 0.05, 'square', 0.07); this.burst(0.04, 4000, 0.12) }
  splash(): void { this.burst(0.3, 900, 0.22, 'bandpass'); this.tone(300, 120, 0.2, 'sine', 0.1) }
  unlock(): void { this.tone(660, 660, 0.08, 'square', 0.07); this.tone(990, 990, 0.16, 'square', 0.07, 0.09) }
  sizzle(): void { this.burst(0.7, 5000, 0.2) }
  // the bunny game
  hop(): void { this.burst(0.03, 500, 0.05, 'bandpass') }
  rustle(): void { this.burst(0.16, 3800, 0.07, 'bandpass') }
  carrot(n = 0): void { const f = 660 * Math.pow(2, (n % 8) / 12); this.tone(f, f * 1.5, 0.08, 'triangle', 0.12) }
  gold(): void { [784, 988, 1175, 1568].forEach((f, i) => this.tone(f, f, 0.22, 'triangle', 0.13, i * 0.07)) }
  thump(): void { this.tone(120, 36, 0.3, 'sine', 0.5); this.burst(0.18, 300, 0.3, 'lowpass') }
  wish(): void { this.tone(1200, 2400, 0.5, 'sine', 0.06); this.burst(0.3, 6000, 0.04) }
  whoosh(): void { this.burst(0.5, 700, 0.1, 'bandpass') }
  locked(): void { this.tone(300, 240, 0.12, 'square', 0.06); this.tone(240, 200, 0.16, 'square', 0.06, 0.12) }
}
