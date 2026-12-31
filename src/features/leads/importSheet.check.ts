// Run: npm run check
import assert from 'node:assert/strict'
import { SOURCE_LABEL } from '../../lib/labels.ts'
import { COLUMNS, mapHeaders, money, parseRows, range, sheetDate, source } from './importSheet.ts'

// headers: exact alias wins over substring, so "Budget Min" is not read as plain "Budget"
assert.deepEqual(mapHeaders(['Client Name', 'Mobile No.', 'Budget Min', 'Budget Max', 'Lead Source']), {
  name: 'Client Name', phone: 'Mobile No.', budget_min: 'Budget Min', budget_max: 'Budget Max', source: 'Lead Source',
})
assert.equal(mapHeaders(['Budget (Cr)']).budget, 'Budget (Cr)')
assert.equal(mapHeaders(['Phone', 'Mobile']).phone, 'Phone', 'first column to claim a field keeps it')
assert.deepEqual(mapHeaders(['Unrelated', '']), {})

assert.equal(money('2.5 Cr'), 25000000)
assert.equal(money('85 L'), 8500000)
assert.equal(money('2,50,00,000'), 25000000)
assert.equal(money('25000000'), 25000000)
assert.equal(money('2.5'), 25000000, 'a bare number under 1000 is crores')
assert.equal(money(''), null)
assert.equal(money('n/a'), null)

assert.deepEqual(range('2 - 3 Cr'), [20000000, 30000000], 'the unit carries to both ends')
assert.deepEqual(range('1.5–2 Cr'), [15000000, 20000000])
assert.deepEqual(range('80 to 95 L'), [8000000, 9500000])
assert.deepEqual(range('3 Cr'), [30000000, null])

assert.equal(source('99acres'), '99acres')
assert.equal(source('Social media'), 'social_media')
assert.equal(source('WhatsApp'), 'other', 'WhatsApp is no longer a channel we track')
assert.equal(source('Walk-in'), 'walk_in')
assert.equal(source('Print Ad'), 'print_ad')
assert.equal(source('JBN'), 'jbn')
assert.equal(source('Magic Bricks'), 'magic_bricks')
assert.equal(source('MagicBricks'), 'magic_bricks')
assert.equal(source('Housing.com'), 'other', 'an unknown channel is not guessed')
assert.equal(source(''), 'other')
// custom sources arrive after module load (syncSources), and must still match
SOURCE_LABEL['src-vdnb0001'] = 'VDNB Sheet'
assert.equal(source('VDNB Sheet'), 'src-vdnb0001')
assert.equal(source('vdnb sheet '), 'src-vdnb0001')
delete SOURCE_LABEL['src-vdnb0001']

const parsed = parseRows([
  { Name: 'Rohan Mehta', Mobile: '098765 43210', Budget: '6 - 7 Cr', Source: 'Website', City: 'Ahmedabad' },
  { Name: 'No Phone', Mobile: '', Budget: '2 Cr' },
  { Name: 'Bad Phone', Mobile: '12345', Budget: '2 Cr' },
], 'pl-1')

assert.equal(parsed.length, 3, 'invalid rows are returned too, so the preview can explain them')
assert.equal(parsed[0].row, 2, 'row 1 is the header')
assert.equal(parsed[0].input?.phone, '+919876543210')
assert.equal(parsed[0].input?.pipeline_id, 'pl-1')
assert.deepEqual([parsed[0].input?.budget_min, parsed[0].input?.budget_max], [60000000, 70000000])
assert.equal(parsed[1].error, 'No phone number')
assert.equal(parsed[2].error, 'Not a valid mobile number')
assert.ok(!parsed[1].input && !parsed[2].input)

// the reported VDNB sheet's headers: Project is the project, Feedback is the notes
assert.deepEqual(mapHeaders(['Name', 'Phone', 'Project', 'Source', 'Feedback']), {
  name: 'Name', phone: 'Phone', project: 'Project', source: 'Source', notes: 'Feedback',
})
const fb = parseRows([{ Name: 'A', Phone: '9825049047', Project: 'Vraj', Feedback: 'call later' }], 'pl-1')[0].input
assert.equal(fb?.project, 'Vraj')
assert.equal(fb?.notes, 'call later')

console.log('importSheet ok')

// Mixed units in one range, and exact headers beating substring ones.
assert.deepEqual(range('1.5 Cr - 80 L'), [15000000, 8000000])
assert.equal(mapHeaders(['Project Name', 'Name', 'Mobile']).name, 'Name')
console.log('importSheet mixed-unit + header ok')

// Date column -> lead origin date. Day-first unless the column proves it is month-first.
const day = (iso: string | null) => {
  if (!iso) return iso
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}
assert.equal(day(sheetDate('05/01/2025')), '2025-1-5', 'day first, as Indian sheets write it')
assert.equal(day(sheetDate('05/01/2025', true)), '2025-5-1')
assert.equal(day(sheetDate('2025-1-15')), '2025-1-15', 'what ImportModal rewrites Excel date cells to')
assert.equal(day(sheetDate('5-Jan-25')), '2025-1-5')
assert.equal(day(sheetDate('5th January 2025')), '2025-1-5')
assert.equal(day(sheetDate('Jan 5, 2025')), '2025-1-5')
assert.equal(new Date(sheetDate('15/01/2025 2:30 PM')!).getHours(), 14)
assert.equal(new Date(sheetDate('15/01/2025 12:05 AM')!).getHours(), 0)
assert.equal(sheetDate('2025-01-15T10:00:00Z'), '2025-01-15T10:00:00.000Z', 'a zoned ISO keeps its zone')
assert.equal(sheetDate('31/02/2025'), null, 'no 31 February')
assert.equal(sheetDate('Jabber 5, 2025'), null)
assert.equal(sheetDate('soon'), null)

assert.equal(mapHeaders(['Phone', 'Date']).created_at, 'Date')
assert.equal(mapHeaders(['Phone', 'Date (DD/MM/YYYY)']).created_at, 'Date (DD/MM/YYYY)')
assert.equal(mapHeaders(['Phone', 'Enquiry Date']).created_at, 'Enquiry Date')
assert.equal(mapHeaders(['Phone', 'Follow-up Date', 'Last Updated']).created_at, undefined, 'other dates are not the origin date')

const dated = parseRows([
  { Phone: '9876543210', Date: '15/01/2025' },
  { Phone: '9876543211', Date: '' },
  { Phone: '9876543212', Date: 'yesterday-ish' },
  { Phone: '9876543213', Date: '01/01/2099' },
], 'pl-1')
assert.equal(day(dated[0].input!.created_at!), '2025-1-15')
assert.equal(dated[1].input?.created_at, null, 'blank date: the server stamps now()')
assert.equal(dated[2].error, 'Date not recognised: yesterday-ish')
assert.equal(dated[3].error, 'Date is in the future: 01/01/2099')
const us = parseRows([{ Phone: '9876543210', Date: '01/15/2025' }, { Phone: '9876543211', Date: '02/03/2025' }], 'pl-1')
assert.equal(day(us[1].input!.created_at!), '2025-2-3', 'one 01/15 makes the whole column month-first')
console.log('importSheet dates ok')

// The downloadable template must import cleanly: every header maps back to its own field.
assert.deepEqual(mapHeaders(COLUMNS.map(([, l]) => l)), Object.fromEntries(COLUMNS.map(([f, l]) => [f, l])))
console.log('importSheet template ok')
