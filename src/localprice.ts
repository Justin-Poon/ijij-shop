// Approximate local price, shown next to the US dollar price (23 Dec). Display only: everyone is still charged in US dollars.
// Most visitors are outside the US, and a bare "$29" doesn't say whose dollars. The rate comes from a free daily
// exchange-rate feed and is kept for 12 hours; if it can't be fetched, no local price is shown.

const EURO = ["AT", "BE", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK"];
const BY_COUNTRY: Record<string, string> = {
  AU: "AUD", NZ: "NZD", CA: "CAD", GB: "GBP", SG: "SGD", MY: "MYR", PH: "PHP", ID: "IDR", IN: "INR", JP: "JPY", HK: "HKD", TW: "TWD",
  KR: "KRW", TH: "THB", VN: "VND", CN: "CNY", BR: "BRL", MX: "MXN", PL: "PLN", CZ: "CZK", SE: "SEK", NO: "NOK", DK: "DKK", CH: "CHF",
  HU: "HUF", RO: "RON", TR: "TRY", ZA: "ZAR", AE: "AED", SA: "SAR", IL: "ILS",
  ...Object.fromEntries(EURO.map((c) => [c, "EUR"])),
};

export const currencyFor = (country: string | null | undefined): string | null => (country ? (BY_COUNTRY[country.toUpperCase()] ?? null) : null);

/** "about A$44": rounded to a whole number (bigger steps for currencies with large numbers), never cents. */
export function formatLocal(usdCents: number, rate: number, currency: string): string {
  const raw = (usdCents / 100) * rate;
  const step = raw >= 100000 ? 1000 : raw >= 10000 ? 100 : raw >= 1000 ? 10 : 1;
  const value = Math.round(raw / step) * step;
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0, minimumFractionDigits: 0 }).format(value);
}

const FEED = "https://open.er-api.com/v6/latest/USD";

/** USD -> everything rates, cached for 12 hours. Returns null when the feed is down. */
export async function usdRates(waitUntil?: (p: Promise<unknown>) => void): Promise<Record<string, number> | null> {
  const cache = typeof caches === "undefined" ? null : (caches as unknown as { default: Cache }).default;
  const key = new Request("https://shop.itsjustinjapan.com/__rates/usd");
  try {
    const hit = cache ? await cache.match(key) : undefined;
    if (hit) return ((await hit.json()) as { rates: Record<string, number> }).rates;
    const r = await fetch(FEED, { headers: { Accept: "application/json" } });
    if (!r.ok) return null;
    const d = (await r.json()) as { result?: string; rates?: Record<string, number> };
    if (d.result !== "success" || !d.rates) return null;
    const keep = cache?.put(key, new Response(JSON.stringify({ rates: d.rates }), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=43200" } })).catch(() => {});
    if (keep && waitUntil) waitUntil(keep);
    return d.rates;
  } catch {
    return null;
  }
}

// ---- Charging in the visitor's own currency (23 Dec) -----------------------------------------------------------
// Only two-decimal currencies Stripe settles without special rules. Anyone else pays in US dollars (and sees the
// approximate local price with "charged as US$…").
export const CHARGE_CURRENCIES = new Set(["AUD", "CAD", "GBP", "EUR", "SGD", "NZD", "HKD", "CHF", "SEK", "NOK", "DKK", "PLN"]);

/** The currency this visitor is charged in: their own when supported, otherwise null (= US dollars). */
export const chargeCurrencyFor = (country: string | null | undefined): string | null => {
  const c = currencyFor(country);
  return c && CHARGE_CURRENCIES.has(c) ? c : null;
};

/** A US-cent price as a round local price in cents: whole units, e.g. US$29 at 1.54 -> A$45.00 -> 4500. */
export const localCents = (usdCents: number, rate: number): number => Math.max(100, Math.round((usdCents / 100) * rate) * 100);

export interface Money { currency: string; bundle: number; upgrade: number; eat?: number; subtotal: number; discount: number; total: number }

/** Convert a US-dollar quote. List prices become round local prices; a discount keeps its exact proportion. */
export function toLocal(q: Money, currency: string, rate: number): Money {
  const bundle = q.bundle > 0 ? localCents(q.bundle, rate) : 0, eat = q.eat ? localCents(q.eat, rate) : 0, upgrade = q.upgrade > 0 ? localCents(q.upgrade, rate) : 0;
  const subtotal = bundle + upgrade + eat;
  const total = q.discount > 0 && q.subtotal > 0 ? Math.round(subtotal * (q.total / q.subtotal)) : subtotal;
  return { currency: currency.toLowerCase(), bundle, upgrade, ...(q.eat === undefined ? {} : { eat }), subtotal, discount: subtotal - total, total };
}

