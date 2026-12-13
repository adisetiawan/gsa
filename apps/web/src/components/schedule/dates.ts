import { useI18n } from 'vue-i18n'

/** Formats a club-local `YYYY-MM-DD` date as written, whatever the browser's timezone. */
export function useLocalDate() {
  const { locale } = useI18n()
  return (date: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale.value === 'id' ? 'id-ID' : 'en-GB', {
      ...options,
      timeZone: 'UTC',
    }).format(new Date(`${date}T00:00:00Z`))
}

/** Items grouped under their date, in the order they came. */
export function byDate<T extends { date: string }>(items: readonly T[]) {
  const days: { date: string; items: T[] }[] = []
  for (const item of items) {
    const last = days.at(-1)
    if (last?.date === item.date) last.items.push(item)
    else days.push({ date: item.date, items: [item] })
  }
  return days
}
