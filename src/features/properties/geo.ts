// Pure helpers for the property map. No maplibre import here, so the form and importer stay light.

/** Ahmedabad, the default city: where an empty map opens. [lng, lat], maplibre order. */
export const DEFAULT_CENTER: [number, number] = [72.5714, 23.0225]

const valid = (lat: number, lng: number) => isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)

/**
 * Coordinates from what people actually paste: "23.03, 72.51", or a Google Maps URL
 * (…/@23.03,72.51,17z, …?q=23.03,72.51, …!3d23.03!4d72.51). Short maps.app.goo.gl links
 * carry no coordinates until they redirect, so they return null.
 */
export function parseLatLng(text: string): { lat: number; lng: number } | null {
  const s = decodeURIComponent(String(text ?? '').trim())
  if (!s) return null
  const pin = s.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) // the dropped pin, more exact than the viewport
  const m = pin ?? s.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/) ?? s.match(/[?&](?:q|query|ll|destination)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/)
    ?? s.match(/^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/)
  if (!m) return null
  const lat = +m[1], lng = +m[2]
  return valid(lat, lng) ? { lat: +lat.toFixed(6), lng: +lng.toFixed(6) } : null
}

/**
 * A Google Maps short link in pasted text ("Komal Enclave https://maps.app.goo.gl/R7ir…"), rebuilt as a clean
 * https URL, else null. The server expands only what this returns, so it can never be pointed at another host.
 */
export function shortMapsLink(text: string): string | null {
  const m = String(text ?? '').match(/(?:https?:\/\/)?(maps\.app\.goo\.gl\/[\w-]+|goo\.gl\/maps\/[\w-]+)/i)
  return m ? 'https://' + m[1] : null
}

/** Bedroom counts in a config string: "4 & 5 BHK" → [4, 5]. Plots and offices → []. */
export function bhks(config: string): number[] {
  if (!/bhk|bed/i.test(config)) return []
  return [...config.matchAll(/(\d+)\s*(?=[&,/+-]|\s|bhk|bed)/gi)].map(m => +m[1]).filter(n => n > 0 && n < 20)
}
