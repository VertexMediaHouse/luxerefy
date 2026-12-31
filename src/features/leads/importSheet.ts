// Sheet rows -> CaptureInput. Pure and React-free so `npm run check` can run it in Node;
// imports carry .ts for the same reason. The actual .xlsx decoding lives in ImportModal.
import { normalizePhone, type CaptureInput } from '../../lib/rules.ts'
import { SOURCE_LABEL } from '../../lib/labels.ts'
import type { LeadSource } from '../../lib/types.ts'

export type SheetRow = Record<string, unknown>

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Agents name columns whatever they like, so match on a normalised alias then a substring. */
const ALIASES = {
  name: ['name', 'leadname', 'clientname', 'customername', 'fullname', 'contactname', 'customer', 'client'],
  phone: ['phone', 'mobile', 'mobileno', 'mobilenumber', 'phoneno', 'phonenumber', 'contactno', 'contactnumber', 'whatsapp', 'whatsappnumber', 'contact'],
  email: ['email', 'emailid', 'emailaddress', 'mail'],
  city: ['city', 'location', 'town'],
  project: ['project', 'projectname', 'scheme'],
  property_interest: ['propertyinterest', 'interest', 'property', 'requirement', 'lookingfor', 'enquiryfor', 'configuration', 'config'],
  budget: ['budgetrange', 'budget', 'pricerange', 'price'],
  budget_min: ['budgetmin', 'minbudget', 'budgetfrom', 'pricemin', 'minprice'],
  budget_max: ['budgetmax', 'maxbudget', 'budgetto', 'pricemax', 'maxprice'],
  source: ['leadsource', 'source', 'channel', 'medium', 'via'],
  notes: ['notes', 'note', 'message', 'remarks', 'remark', 'comments', 'comment', 'feedback'],
  created_at: ['date', 'leaddate', 'createdat', 'createdon', 'createddate', 'datecreated', 'dateadded', 'addedon', 'enquirydate', 'inquirydate', 'enquiredon', 'receivedon', 'receiveddate', 'origindate', 'timestamp'],
} as const

export type Field = keyof typeof ALIASES
const FIELDS = Object.keys(ALIASES) as Field[]
const aliases = (f: Field) => ALIASES[f] as readonly string[]

/** The template's headers and the preview's "Matched" list. Each label must map back to its field. */
export const COLUMNS: [Field, string][] = [
  ['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['city', 'City'],
  ['project', 'Project'], ['property_interest', 'Interest'], ['budget', 'Budget'], ['source', 'Source'], ['notes', 'Notes'],
  ['created_at', 'Date'],
]

/** The header row mapped onto our fields. First column to claim a field keeps it. */
export function mapHeaders(headers: string[]): Partial<Record<Field, string>> {
  // Exact names claim first across all headers, so "Project Name" can't take `name` from a later "Name".
  const out: Partial<Record<Field, string>> = {}
  const used = new Set<string>()
  for (const fuzzy of [false, true]) {
    for (const h of headers) {
      const n = norm(h)
      if (!n || used.has(h)) continue
      // A bare "date" only matches at the start ("Date (DD/MM)"), so "Follow-up Date" and "Last Updated" stay out.
      const hit = (a: string) => (!fuzzy ? n === a : a === 'date' ? n.startsWith(a) : n.includes(a))
      const field = FIELDS.find(f => !out[f] && aliases(f).some(hit))
      if (field) { out[field] = h; used.add(h) }
    }
  }
  return out
}

/**
 * "2.5 Cr", "85 L", "2,50,00,000" and bare numbers -> rupees.
 * ponytail: a bare number under 1000 reads as crores, which is how these sheets are written.
 * Add an explicit unit column if someone starts pasting rupee amounts under a thousand.
 */
export function money(v: unknown): number | null {
  const s = String(v ?? '').trim().toLowerCase()
  if (!s) return null
  const n = parseFloat(s.replace(/,/g, '').replace(/[^\d.]/g, ''))
  if (!isFinite(n) || n <= 0) return null
  if (/cr|crore/.test(s)) return Math.round(n * 1e7)
  if (/lakh|lac|l\s*$/.test(s)) return Math.round(n * 1e5)
  return n < 1000 ? Math.round(n * 1e7) : Math.round(n)
}

/** One budget column holding a range: "2 - 3 Cr", "2 to 3 cr", "1.5–2 Cr". */
export function range(v: unknown): [number | null, number | null] {
  const s = String(v ?? '').trim()
  const parts = s.split(/\s*(?:-|–|—|to)\s*/i).filter(Boolean)
  if (parts.length < 2) return [money(s), null]
  const unit = s.match(/crore|cr|lakh|lac|l\s*$/i)?.[0] ?? ''
  // "1.5 Cr - 80 L": a part that names its own unit keeps it; only bare parts borrow the shared one.
  const withUnit = (p: string) => money(/[a-z]/i.test(p) ? p : `${p} ${unit}`)
  return [withUnit(parts[0]), withUnit(parts[1])]
}

/** Reads SOURCE_LABEL on every call: db.ts refills it with the manager's custom sources after load. */
export function source(v: unknown): LeadSource {
  const n = norm(String(v ?? ''))
  if (!n) return 'other'
  const sources = Object.keys(SOURCE_LABEL)
  for (const s of sources) if (norm(s) === n || norm(SOURCE_LABEL[s]) === n) return s
  for (const s of sources) if (n.includes(norm(s)) || n.includes(norm(SOURCE_LABEL[s]))) return s
  return 'other'
}

const MONTHS = 'janfebmaraprmayjunjulaugsepoctnovdec'
const month = (s: string) => {
  const i = MONTHS.indexOf(s.slice(0, 3).toLowerCase())
  return i % 3 === 0 ? i / 3 + 1 : 0
}

/**
 * A sheet date -> ISO timestamp, or null when it can't be read. 05/01/2025 is 5 January
 * (day-first, as Indian sheets write it) unless monthFirst. Also 2025-01-05, 5-Jan-25,
 * 5 January 2025, Jan 5, 2025, each with an optional time. ImportModal rewrites real Excel
 * date cells to yyyy-m-d first, so the cell's display format never matters.
 */
export function sheetDate(v: unknown, monthFirst = false): string | null {
  const s = String(v ?? '').trim()
  // Full ISO with a zone (an API or CRM export): the zone is the truth.
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const t = Date.parse(s)
    return isNaN(t) ? null : new Date(t).toISOString()
  }
  let y = 0, m = 0, d = 0, x: RegExpMatchArray | null
  if ((x = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) [y, m, d] = [+x[1], +x[2], +x[3]]
  else if ((x = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/))) [d, m, y] = monthFirst ? [+x[2], +x[1], +x[3]] : [+x[1], +x[2], +x[3]]
  else if ((x = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[-\s/]*([a-z]{3,})\.?[-\s/,]*(\d{4}|\d{2})\b/i))) [d, m, y] = [+x[1], month(x[2]), +x[3]]
  else if ((x = s.match(/^([a-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/i))) [m, d, y] = [month(x[1]), +x[2], +x[3]]
  else return null
  if (y < 100) y += 2000
  const t = s.slice(x[0].length).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?/i)
  // No time: noon, so the date reads the same in any timezone.
  let h = t ? +t[1] : 12
  if (t?.[4]) h = (h % 12) + (/p/i.test(t[4]) ? 12 : 0)
  const at = new Date(y, m - 1, d, h, t ? +t[2] : 0, t?.[3] ? +t[3] : 0)
  // new Date rolls 31/02 into March; a date that moved was never a real one.
  if (at.getFullYear() !== y || at.getMonth() !== m - 1 || at.getDate() !== d) return null
  return at.toISOString()
}

export interface Parsed {
  row: number
  name: string
  phone: string
  input: CaptureInput | null
  error: string | null
}

/** Every row comes back, valid or not, so the preview can show what will be skipped and why. */
export function parseRows(rows: SheetRow[], pipeline_id: string): Parsed[] {
  const headers = [...new Set(rows.flatMap(Object.keys))]
  const map = mapHeaders(headers)
  const get = (r: SheetRow, f: Field) => {
    const key = map[f]
    return key === undefined ? '' : String(r[key] ?? '').trim()
  }
  // One 01/15/2025 means the whole column is month-first (a US-locale Google Sheet export).
  const monthFirst = !!map.created_at && rows.some(r => +(get(r, 'created_at').match(/^\d{1,2}[-/.](\d{1,2})[-/.]/)?.[1] ?? 0) > 12)

  return rows.map((r, i) => {
    const row = i + 2 // sheet row: 1 is the header
    const name = get(r, 'name')
    const raw = get(r, 'phone')
    const phone = normalizePhone(raw)
    if (!raw) return { row, name, phone: raw, input: null, error: 'No phone number' }
    if (!phone) return { row, name, phone: raw, input: null, error: 'Not a valid mobile number' }
    // A blank date means today (the server's now()); a date we can't read is skipped, not guessed.
    const rawDate = get(r, 'created_at')
    const created_at = rawDate ? sheetDate(rawDate, monthFirst) : null
    if (rawDate && !created_at) return { row, name, phone, input: null, error: `Date not recognised: ${rawDate}` }
    if (created_at && Date.parse(created_at) > Date.now() + 864e5) return { row, name, phone, input: null, error: `Date is in the future: ${rawDate}` }

    let [min, max] = map.budget ? range(get(r, 'budget')) : [null, null]
    if (map.budget_min) min = money(get(r, 'budget_min'))
    if (map.budget_max) max = money(get(r, 'budget_max'))

    return {
      row, name: name || 'Unknown', phone, error: null,
      input: {
        name: name || 'Unknown', phone, pipeline_id, source: source(get(r, 'source')),
        email: get(r, 'email') || null, city: get(r, 'city') || null,
        property_interest: get(r, 'property_interest') || null, project: get(r, 'project') || null,
        budget_min: min, budget_max: max, message: get(r, 'notes') || null, notes: get(r, 'notes') || null,
        created_at,
      },
    }
  })
}
