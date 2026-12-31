// Run: node src/features/leads/whatsapp.check.ts
import assert from 'node:assert/strict'
import { chatToRows, parseChat, parseVcf } from './whatsapp.ts'

const chat = [
  '17/04/2026, 6:07 pm - Admin created group "Postings".',
  '20/11/2026, 1:33 pm - Munish Ji: Looking for 4 bhk flat, budget 2-3 cr',
  '20/11/2026, 3:23 pm - +91 98250 00001: *Plot For Resale*',
  '',
  'Plot size - 1101 sqyd',
  '21/11/2026, 3:50 pm - Bro Nishit Shah: Yes.',
  '21/11/2026, 6:40 pm - Bro Ravi: *Showroom on Sell*',
  'Size - 1540 Sqft',
  'Abhay Agarwal | 9033300002',
  '22/11/2026, 9:00 am - Bro Ravi: 3 BHK on rent, call on 90333 00002 <This message was edited>',
  '[23/11/26, 12:27:05 PM] Nimisha: 3 BHK for sale',
  'Nimisha Patel',
  '9879500003',
  '24/11/2026, 1:00 pm - Bro A: Site contacts for the office project',
  'A 9800000011', 'B 9800000012', 'C 9800000013', 'D 9800000014',
].join('\n')

const msgs = parseChat(chat)
assert.equal(msgs.length, 7, 'system line dropped, multi-line kept, iOS line parsed')
assert.equal(msgs[1].text, '*Plot For Resale*\n\nPlot size - 1101 sqyd')
assert.ok(!msgs[4].text.includes('edited'))

const { rows, messages, noPhone } = chatToRows(msgs)
const by = Object.fromEntries(rows.map(r => [r.Phone, r]))
assert.equal(noPhone, 1, 'Munish Ji is a saved contact with no number in the text')
assert.equal(messages, 6, '"Yes." is not a property message')
assert.equal(rows.length, 3, 'directory message skipped, Ravi\'s two posts merged by phone')
assert.equal(by['+919825000001'].Name, '', 'unsaved sender has no name')
assert.equal(by['+919825000001'].Interest, 'plot for sale')
assert.equal(by['+919033300002'].Name, 'Abhay Agarwal', 'name beside the number beats the sender')
assert.match(String(by['+919033300002'].Notes), /Showroom[\s\S]*---[\s\S]*3 BHK on rent/)
assert.equal(by['+919879500003'].Name, 'Nimisha Patel', 'name on the line above the number')
assert.equal(by['+919879500003'].Interest, '3 BHK for sale')

// Saved contacts come back through the phone's contacts export.
const vcf = [
  'BEGIN:VCARD', 'VERSION:3.0', 'FN:Munish Ji', 'TEL;TYPE=CELL:+91 98765 00004', 'END:VCARD',
  'BEGIN:VCARD', 'VERSION:2.1', 'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=E0=A4=B0=E0=A4=BE=E0=A4=AE', 'TEL;CELL:09876500005', 'END:VCARD',
  'BEGIN:VCARD', 'VERSION:3.0', 'FN:No Number', 'END:VCARD',
].join('\r\n')
const book = parseVcf(vcf)
assert.equal(book.size, 2, 'card without a phone dropped')
assert.equal(book.get('राम'), '+919876500005', 'quoted-printable name decoded, local number normalized')
const withBook = chatToRows(msgs, book)
assert.equal(withBook.noPhone, 0)
assert.equal(withBook.matched, 1)
const munish = withBook.rows.find(r => r.Phone === '+919876500004')
assert.equal(munish?.Name, 'Munish Ji', 'saved contact imported under their saved name')
assert.equal(munish?.Budget, '2-3 cr')
console.log('whatsapp checks passed')

import { chatTitle, savedPhones } from './whatsapp.ts'
assert.equal(chatTitle('WhatsApp Chat with Ravi Shah.zip'), 'Ravi Shah')
assert.equal(chatTitle('WhatsApp Chat - Postings.txt'), 'Postings')
const saved = savedPhones(parseChat('20/11/2026, 1:33 pm - Munish Ji: hi'), new Map([['munish ji', '+919825000009']]))
assert.deepEqual(saved, { 'munish ji': '+919825000009' })
assert.equal(chatToRows(parseChat('20/11/2026, 1:33 pm - Munish Ji: need 3 bhk flat'), new Map(Object.entries(saved))).rows[0].Phone, '+919825000009')
console.log('whatsapp helpers ok')
