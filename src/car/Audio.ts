/** Sound for the truck game: an engine note that follows the wheels, and a handful of synthesised effects. */
export class Audio {
  private ac: AudioContext | null = null
  private out: GainNode | null = null
  private engine: { a: OscillatorNode; b: OscillatorNode; gain: GainNode; filter: BiquadFilterNode } | null = null
  private noise: AudioBuffer | null = null
  private _muted = false

  get muted(): boolean { return this._muted }
  set muted(m: boolean) {
    this._muted = m
    if (this.out && this.ac) this.out.gain.setTargetAtTime(m ? 0 : 0.9, this.ac.currentTime, 0.03)
  }

  /** Browsers only allow audio after a gesture, so everything is built on first use. */
  wake(): void {
    try {
      if (!this.ac) {
        const ac = this.ac = new AudioContext()
        this.out = ac.createGain()
        this.out.gain.value = this._muted ? 0 : 0.9
        this.out.connect(ac.destination)
        const len = ac.sampleRate * 0.5
        this.noise = ac.createBuffer(1, len, ac.sampleRate)
        const d = this.noise.getChannelData(0)
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1
        const a = ac.createOscillator(), b = ac.createOscillator(), gain = ac.createGain(), filter = ac.createBiquadFilter()
        a.type = 'sawtooth'; b.type = 'square'
        filter.type = 'lowpass'; filter.frequency.value = 500; filter.Q.value = 2
        gain.gain.value = 0
        a.connect(filter); b.connect(filter); filter.connect(gain); gain.connect(this.out)
        a.start(); b.start()
        this.engine = { a, b, gain, filter }
      }
      if (this.ac.state === 'suspended') void this.ac.resume()
    } catch { /* no audio: the game is silent, nothing else changes */ }
  }

  /** Call every frame while driving. `spin` is how fast the wheels turn, `throttle` −1…1. */
  drive(spin: number, throttle: number, on: boolean): void {
    const e = this.engine, ac = this.ac
    if (!e || !ac) return
    const revs = Math.min(1, Math.abs(spin) / 22)
    const f = 46 + revs * 92 + Math.max(0, throttle) * 14
    const t = ac.currentTime
    e.a.frequency.setTargetAtTime(f, t, 0.05)
    e.b.frequency.setTargetAtTime(f * 0.502, t, 0.05)
    e.filter.frequency.setTargetAtTime(280 + revs * 900 + Math.max(0, throttle) * 500, t, 0.06)
    e.gain.gain.setTargetAtTime(on ? 0.035 + Math.abs(throttle) * 0.05 + revs * 0.02 : 0, t, 0.08)
  }

  private tone(from: number, to: number, dur: number, type: OscillatorType, gain: number, delay = 0): void {
    const ac = this.ac
    if (!ac || !this.out) return
    const t = ac.currentTime + delay
    const o = ac.createOscillator(), g = ac.createGain()
    o.type = type
    o.frequency.setValueAtTime(from, t)
    o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur)
    g.gain.setValueAtTime(0, t)
    g.gain.linearRampToValueAtTime(gain, t + 0.008)
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur)
    o.connect(g); g.connect(this.out)
    o.start(t); o.stop(t + dur + 0.02)
  }

  private burst(dur: number, freq: number, gain: number, type: BiquadFilterType = 'lowpass'): void {
    const ac = this.ac
    if (!ac || !this.out || !this.noise) return
    const t = ac.currentTime
    const src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain()
    src.buffer = this.noise
    f.type = type; f.frequency.value = freq
    g.gain.setValueAtTime(gain, t)
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur)
    src.connect(f); f.connect(g); g.connect(this.out)
    src.start(t); src.stop(t + dur + 0.02)
  }

  private streak = 0
  private lastCoin = 0
  coin(): void {
    // coins taken in a row climb a scale
    const now = performance.now()
    this.streak = now - this.lastCoin < 700 ? Math.min(9, this.streak + 1) : 0
    this.lastCoin = now
    const f = 880 * Math.pow(2, [0, 2, 4, 7, 9, 12, 14, 16, 19, 21][this.streak] / 12)
    this.tone(f, f, 0.09, 'square', 0.07)
    this.tone(f * 1.5, f * 1.5, 0.16, 'sine', 0.09, 0.05)
  }
  hop(): void { this.tone(170, 520, 0.16, 'sine', 0.2); this.burst(0.1, 1800, 0.06, 'highpass') }
  land(hard: number): void { const k = Math.min(1, hard / 14); this.burst(0.12 + k * 0.14, 240 + k * 200, 0.12 + k * 0.3); this.tone(110, 46, 0.16, 'sine', 0.12 + k * 0.22) }
  smash(): void { this.burst(0.07, 1400, 0.12, 'bandpass'); this.tone(240, 120, 0.06, 'square', 0.05) }
  lost(): void { this.tone(420, 140, 0.32, 'triangle', 0.16); this.tone(300, 90, 0.36, 'sine', 0.1, 0.05) }
  flip(): void { [660, 880, 1175, 1568].forEach((f, i) => this.tone(f, f, 0.12, 'square', 0.07, i * 0.05)) }
  fuel(): void { [392, 523, 659].forEach((f, i) => this.tone(f, f * 1.02, 0.14, 'triangle', 0.14, i * 0.07)) }
  star(i: number): void { const f = [784, 988, 1319][i] ?? 1319; this.tone(f, f, 0.3, 'triangle', 0.16); this.tone(f * 2, f * 2, 0.22, 'sine', 0.07, 0.03) }
  win(): void { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, f, 0.2, 'square', 0.08, i * 0.09)) }
  fail(): void { this.tone(300, 70, 0.6, 'sawtooth', 0.12); this.burst(0.3, 300, 0.2) }
  click(): void { this.tone(700, 500, 0.05, 'square', 0.05) }
}
