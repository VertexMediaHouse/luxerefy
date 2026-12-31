// Run: npm run check
import assert from 'node:assert/strict'
import { bhks, parseLatLng, shortMapsLink } from './geo.ts'

assert.deepEqual(parseLatLng('23.0225, 72.5714'), { lat: 23.0225, lng: 72.5714 })
assert.deepEqual(parseLatLng('23.0225 72.5714'), { lat: 23.0225, lng: 72.5714 })
assert.deepEqual(parseLatLng('https://www.google.com/maps/@23.0412,72.5101,17z'), { lat: 23.0412, lng: 72.5101 })
assert.deepEqual(parseLatLng('https://maps.google.com/?q=23.05,72.49'), { lat: 23.05, lng: 72.49 })
// The !3d!4d pin wins over the @ viewport centre.
assert.deepEqual(parseLatLng('https://www.google.com/maps/place/X/@23.1,72.6,17z/data=!3m1!4b1!4m6!3m5!3d23.0533!4d72.5122'), { lat: 23.0533, lng: 72.5122 })
assert.equal(parseLatLng('https://maps.app.goo.gl/abc123'), null)
assert.equal(parseLatLng('0,0'), null)
assert.equal(parseLatLng('95, 72'), null)
assert.equal(parseLatLng(''), null)

assert.deepEqual(bhks('4 & 5 BHK Sky Residences'), [4, 5])
assert.deepEqual(bhks('3 BHK Duplex'), [3])
assert.deepEqual(bhks('2BHK'), [2])
assert.deepEqual(bhks('Office floor'), [])
assert.deepEqual(bhks('NA farm plot'), [])

// Short links: found inside shared text, rebuilt as clean https, never any other host.
assert.equal(shortMapsLink('Komal Enclave\nhttps://maps.app.goo.gl/R7irPwhW7o4Y5Hr38?g_st=iw'), 'https://maps.app.goo.gl/R7irPwhW7o4Y5Hr38')
assert.equal(shortMapsLink('goo.gl/maps/abc-12'), 'https://goo.gl/maps/abc-12')
assert.equal(shortMapsLink('https://evil.example/maps.app.goo.gl/x'), 'https://maps.app.goo.gl/x')
assert.equal(shortMapsLink('https://www.google.com/maps/@23.04,72.51,17z'), null)
// What the user's short link redirects to: the pin, not the viewport.
assert.deepEqual(parseLatLng('https://www.google.com/maps/place/KOMAL+ENCLAVE,+Paldi,+Ahmedabad/@22.999103,72.5607944,17z/data=!3m1!4b1!4m6!3m5!1s0x395e850942818d11:0x15e690144d669d8a!8m2!3d22.999115!4d72.5631833!16s%2Fg%2F12hqrywxl?entry=tts'), { lat: 22.999115, lng: 72.563183 })

console.log('geo checks passed')
