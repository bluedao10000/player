import { registry, type AppLocale } from './registry'

export function makeFormat(locale: AppLocale) {
  const { tag } = registry[locale]
  const number = new Intl.NumberFormat(tag)
  const list = new Intl.ListFormat(tag)
  const plural = new Intl.PluralRules(tag)
  return {
    number: (value: number) => number.format(value),
    list: (values: readonly string[]) => list.format(values),
    plural: (value: number, forms: { other: string } & Partial<Record<Intl.LDMLPluralRule, string>>) =>
      forms[plural.select(value)] ?? forms.other,
    currency: (majorUnits: number, currency: string) =>
      new Intl.NumberFormat(tag, { style: 'currency', currency }).format(majorUnits),
    date: (value: Date | number, timeZone: string, options: Intl.DateTimeFormatOptions = {}) =>
      new Intl.DateTimeFormat(tag, { ...options, timeZone }).format(value),
  }
}
