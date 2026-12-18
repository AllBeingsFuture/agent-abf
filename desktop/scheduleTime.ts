// Convert a wall-clock minute in an IANA zone to an instant without changing
// the process time zone. A DST gap is skipped and a repeated hour fires once.
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

export function nextRun({ day, time, zone, weekdays }: {
  day: number; time: string; zone: string; weekdays?: number[]
}, now: number) {
  const [hour, minute] = time.split(':').map(Number)
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric',
    hourCycle: 'h23', hour: 'numeric', minute: 'numeric',
  })
  const wall = (at: number) => {
    const p = Object.fromEntries(formatter.formatToParts(at).map(part => [part.type, Number(part.value)]))
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
  }
  const date = new Date(wall(now))
  date.setUTCHours(hour, minute, 0, 0)
  const oneDay = 86400000
  for (let i = 0; i <= 14; i++, date.setUTCDate(date.getUTCDate() + 1)) {
    const weekday = date.getUTCDay()
    if (day === -3 && !weekdays?.includes(weekday)) continue
    if (day === -2 ? weekday === 0 || weekday === 6 : day >= 0 && day !== weekday) continue
    const desired = date.getTime()
    const offsets = new Set([-oneDay, 0, oneDay].map(d => wall(desired + d) - (desired + d)))
    const matches = [...offsets].map(delta => desired - delta).filter(at => wall(at) === desired)
    const first = Math.min(...matches)
    if (matches.length && first > now) return first
  }
  throw Error('无法计算下次执行时间，请检查日期和时区。')
}
