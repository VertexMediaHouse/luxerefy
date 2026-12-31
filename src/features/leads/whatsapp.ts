// WhatsApp "Export chat" (.txt) -> sheet rows for the lead importer, so the chat path reuses
// parseRows, the preview and capture_leads' phone dedupe. Pure and React-free for `npm run check`.
import { normalizePhone } from '../../lib/rules.ts'
import type { SheetRow } from './importSheet.ts'

export interface ChatMessage { date: string; sender: string; text: string }

// Android: "23/11/2026, 12:27 pm - Name: text"   iOS: "[23/11/26, 12:27:05 PM] Name: text"
// Newer exports put a narrow no-break space (U+202F) before am/pm and an LRM (U+200E) at line starts.
const HEAD = /^‎?\[?(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}),?\s+\d{1,2}:\d{2}(?::\d{2})?(?:[\s ]*[ap]\.?\s?m\.?)?\]?\s*(?:-\s*)?(.*)$/i

export function parseChat(text: string): ChatMessage[] {
  const out: ChatMessage[] = []
  let cur: ChatMessage | null = null
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(HEAD)
    if (!m) { if (cur) cur.text += '\n' + line; continue }
    const sep = m[2].indexOf(': ')
    // No "Name: " means a system line (joined, left, created group, security code changed).
    cur = sep < 0 ? null : { date: m[1], sender: m[2].slice(0, sep).replace(/^[~‎\s]+/, ''), text: m[2].slice(sep + 2) }
    if (cur) out.push(cur)
  }
  for (const c of out) c.text = c.text.replace(/\s*<This message was edited>/g, '').trim()
  return out
}

// ponytail: keyword filter keeps chit-chat ("Yes.", "congrats") from unsaved numbers out of the CRM.
// Extend the list if real listings get skipped.
const PROPERTY = /\b(\d\s*bhk|bhk|sq\.?\s?(ft|yd|yard|mt)|sqft|sqyd|sbu|carpet|rent|sale|sell|lease|resale|plot|land|office|shop|showroom|flat|apartment|bungalow|villa|penthouse|duplex|warehouse|godown|property|budget|requirement|required|looking for|cr|crore|lakh|lac)\b/i
// Indian mobile, optionally +91, digits may be split by spaces or dashes ("9690 55 1313"), never by a newline.
const MOBILE = /(?<!\d)(?:\+?91[ -]*)?[6-9](?:[ -]*\d){9}(?!\d)/g
const NOT_A_NAME = /call|contact|detail|whatsapp|mob|phone|\bph\b|more|visit|enquir|regards|rgds|\bon\b|for\b/i
const TYPES = /\b(penthouse|bungalow|villa|duplex|apartment|flat|plot|land|office|showroom|shop|warehouse|godown|pg)\b/i

const clean = (s: string) => s.replace(/[*_~]/g, '').replace(/^[^\p{L}]+|[^\p{L}.]+$/gu, '').trim()
const asName = (s: string, words: number) => {
  const n = clean(s)
  return n.length >= 3 && n.split(/\s+/).length <= words && !/\d/.test(n) && !NOT_A_NAME.test(n) ? n : ''
}

/** The person next to a number: text on its own line ("Abhay | 90333 02421"), else the line above it. */
function nameNear(lines: string[], i: number, phone: string): string {
  return asName(lines[i].replace(phone, ''), 4) || (i > 0 ? asName(lines[i - 1], 3) : '')
}

function interest(text: string): string {
  const bhk = text.match(/(\d)\s*bhk/i)?.[1]
  const type = text.match(TYPES)?.[1]?.toLowerCase()
  const intent = /\b(looking for|require|required|requirement|wanted|need)\b/i.test(text) ? 'requirement'
    : /\b(rent|lease)\b/i.test(text) ? 'for rent' : /\b(sale|sell|resale)\b/i.test(text) ? 'for sale' : ''
  return [bhk && `${bhk} BHK`, type, intent].filter(Boolean).join(' ')
}

/** How a contact name is compared: an export shows the phone's display name, give or take case and punctuation. */
const nameKey = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()

/** A phone's contacts export (.vcf) -> display name to normalized mobile. Cards without a valid number are dropped. */
export function parseVcf(text: string): Map<string, string> {
  const book = new Map<string, string>()
  // Unfold: vCard 3/4 continue a line with a leading space; 2.1 quoted-printable ends a line with "=".
  const flat = text.replace(/\r/g, '').replace(/\n[ \t]/g, '').replace(/=\n/g, '')
  for (const card of flat.split(/BEGIN:VCARD/i).slice(1)) {
    const fn = card.match(/^FN([^:\n]*):(.*)$/im)
    const tel = [...card.matchAll(/^(?:item\d+\.)?TEL[^:\n]*:(.+)$/gim)].map(t => normalizePhone(t[1])).find(Boolean)
    if (!fn || !tel) continue
    let name = fn[2].replace(/\\([,;\\])/g, '$1')
    // Android's vCard 2.1 export writes non-English names as quoted-printable UTF-8.
    if (/QUOTED-PRINTABLE/i.test(fn[1])) try { name = decodeURIComponent(name.replace(/=([0-9A-F]{2})/gi, '%$1')) } catch { /* keep raw */ }
    if (nameKey(name)) book.set(nameKey(name), tel)
  }
  return book
}

export interface ChatImport { rows: SheetRow[]; messages: number; noPhone: number; matched: number }

/**
 * One row per phone number. A number found in the text wins over the sender's (members post for colleagues);
 * the sender's own number is used only when the text has none.
 * Saved contacts show as names in an export, so their number comes from `contacts` (see parseVcf);
 * without a match, their posts with no number in the text can't become leads.
 */
export function chatToRows(msgs: ChatMessage[], contacts: Map<string, string> = new Map()): ChatImport {
  const byPhone = new Map<string, { name: string; notes: string[]; interest: string; budget: string }>()
  let messages = 0, noPhone = 0, matched = 0
  for (const m of msgs) {
    if (!PROPERTY.test(m.text)) continue
    messages++
    const lines = m.text.split('\n')
    const found: [string, string][] = [] // [phone, name]
    lines.forEach((l, i) => {
      for (const raw of l.match(MOBILE) ?? []) found.push([raw, nameNear(lines, i, raw)])
    })
    const senderIsNumber = /^\+?[\d\s-]{10,}$/.test(m.sender)
    const saved = senderIsNumber ? '' : contacts.get(nameKey(m.sender)) ?? ''
    if (!found.length && senderIsNumber) found.push([m.sender, ''])
    else if (!found.length && saved) { found.push([saved, '']); matched++ }
    if (!found.length) { noPhone++; continue }
    // ponytail: more than 3 numbers is a directory ("site contacts for project X"), not a posting.
    if (new Set(found.map(([p]) => normalizePhone(p))).size > 3) continue

    for (const [raw, near] of found) {
      const phone = normalizePhone(raw)
      if (!phone) continue
      const lead = byPhone.get(phone) ?? { name: '', notes: [], interest: interest(m.text), budget: '' }
      lead.name ||= near || (senderIsNumber ? '' : m.sender)
      lead.budget ||= m.text.match(/budget\D{0,15}([\d.]+\s*(?:-|to)\s*[\d.]+\s*(?:cr|crore|lakh|lac|l)\b|[\d.]+\s*(?:cr|crore|lakh|lac|l)\b)/i)?.[1] ?? ''
      const note = `${m.date}: ${m.text}`
      if (!lead.notes.includes(note)) lead.notes.push(note)
      byPhone.set(phone, lead)
    }
  }
  const rows = [...byPhone].map(([phone, l]) => ({
    Name: l.name, Phone: phone, Interest: l.interest, Budget: l.budget, Source: 'WhatsApp',
    // ponytail: notes capped so a broker who posted 200 listings doesn't make one giant row.
    Notes: `From WhatsApp chat:\n\n${l.notes.join('\n\n---\n\n')}`.slice(0, 4000),
  }))
  return { rows, messages, noPhone, matched }
}

/** Senders of `msgs` found in a contacts book, keyed as chatToRows looks them up: stored with a chat so it converts later. */
export function savedPhones(msgs: ChatMessage[], book: Map<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of msgs) { const k = nameKey(m.sender), p = book.get(k); if (p) out[k] = p }
  return out
}

/** "WhatsApp Chat with Ravi Shah.txt" -> "Ravi Shah". */
export const chatTitle = (file: string) =>
  file.replace(/\.(txt|zip)$/i, '').replace(/^WhatsApp Chat\s*(with|-)\s*/i, '').trim() || file
