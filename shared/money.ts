// Earnings shown in the organizer's own money, as an estimate only. No money is converted.

/** Currencies Kofa can show, by the two-letter country code in the browser's language setting. */
const BY_COUNTRY: Record<string, string> = { NG: "ngn", KE: "kes", GH: "ghs", ZA: "zar", GB: "gbp", IN: "inr", US: "usd" };
const EURO = new Set(["AT", "BE", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK"]);
export const CURRENCIES = ["usd", "ngn", "kes", "ghs", "zar", "eur", "gbp", "inr"] as const;

export function currencyFor(locale: string): string {
  const country = /[-_]([A-Za-z]{2})\b/.exec(locale)?.[1]?.toUpperCase() ?? "";
  return BY_COUNTRY[country] ?? (EURO.has(country) ? "eur" : "usd");
}

/** e.g. "₦18.80". Small amounts keep two significant figures, so they don't round to nothing. */
export function localEstimate(ckb: number, perCkb: number, currency: string, locale?: string): string {
  const v = ckb * perCkb;
  const opts: Intl.NumberFormatOptions = v !== 0 && Math.abs(v) < 1 ? { maximumSignificantDigits: 2 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  return new Intl.NumberFormat(locale, { style: "currency", currency: currency.toUpperCase(), ...opts }).format(v);
}
