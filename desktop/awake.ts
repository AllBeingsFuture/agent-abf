type Power = {
  start(type: 'prevent-app-suspension'): number
  stop(id: number): boolean
  isStarted(id: number): boolean
}

export type AwakeState = 'off' | 'idle' | 'battery' | 'hot' | 'active' | 'unavailable'

// A single process-wide assertion. Do not wake the display or change system settings.
export class TaskAwake {
  private id?: number
  status: AwakeState = 'off'
  constructor(private power: Power) {}

  sync(enabled: boolean, running: boolean, battery: boolean, thermal: string) {
    const desired = !enabled ? 'off' : !running ? 'idle' : battery ? 'battery' :
      thermal === 'serious' || thermal === 'critical' ? 'hot' : 'active'
    try {
      if (this.id !== undefined && !this.power.isStarted(this.id)) this.id = undefined
      if (desired === 'active') {
        this.id ??= this.power.start('prevent-app-suspension')
        if (!this.power.isStarted(this.id)) return this.status = 'unavailable'
      } else if (this.id !== undefined) {
        if (!this.power.stop(this.id) && this.power.isStarted(this.id)) return this.status = 'unavailable'
        this.id = undefined
      }
      return this.status = desired
    } catch {
      return this.status = 'unavailable'
    }
  }
}
