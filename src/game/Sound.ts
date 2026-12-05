/** A few synthesised blips. No assets: every sound is an oscillator and an envelope. */
export class Sound {
  muted = false
  private ac: AudioContext | null = null

  /** Browsers only allow audio after a gesture, so the context is made on first use. */
  private ctx(): AudioContext | null {
    if (this.muted) return null
    try {
      this.ac ??= new AudioContext()
      if (this.ac.state === 'suspended') void this.ac.resume()
    } catch {
      return null
    }
    return this.ac
  }

  private tone(from: number, to: number, dur: number, type: OscillatorType, gain: number, delay = 0): void {
    const ac = this.ctx()
    if (!ac) return
    const t = ac.currentTime + delay
    const osc = ac.createOscillator()
    const g = ac.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(from, t)
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    osc.connect(g).connect(ac.destination)
    osc.start(t)
    osc.stop(t + dur + 0.02)
  }

  jump(): void { this.tone(260, 620, 0.16, 'sine', 0.16) }
  land(): void { this.tone(150, 60, 0.12, 'triangle', 0.2) }
  star(): void { this.tone(880, 1320, 0.09, 'triangle', 0.14); this.tone(1320, 1760, 0.14, 'triangle', 0.12, 0.08) }
  button(): void { this.tone(420, 300, 0.07, 'square', 0.07) }
  die(): void { this.tone(400, 70, 0.4, 'sawtooth', 0.13) }
  win(): void { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, f, 0.2, 'triangle', 0.14, i * 0.09)) }
  click(): void { this.tone(700, 500, 0.05, 'triangle', 0.08) }
}
