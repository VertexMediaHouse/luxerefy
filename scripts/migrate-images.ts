// One-off: move data-URL photos out of properties.images / tickets.images into storage buckets.
// Inline photos are re-downloaded on every full-table read, which is what blew the Supabase egress quota.
// Run `supabase/schema.sql` first (it creates the property-images bucket), then:
//   node --env-file=.env.local scripts/migrate-images.ts          report only
//   node --env-file=.env.local scripts/migrate-images.ts --apply  upload and rewrite the rows
import { createClient } from '@supabase/supabase-js'

const url = process.env.VITE_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) throw new Error('VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env.local')
const sb = createClient(url, key, { auth: { persistSession: false } })
const apply = process.argv.includes('--apply')

for (const [table, bucket] of [['properties', 'property-images'], ['tickets', 'ticket-images']] as const) {
  // Only id + images, a few rows at a time: this script must not cost the egress it is here to save.
  const { data: ids, error } = await sb.from(table).select('id')
  if (error) throw new Error(`${table}: ${error.message}`)
  let rows = 0, photos = 0, bytes = 0
  for (const { id } of ids) {
    const { data: row, error: e } = await sb.from(table).select('images').eq('id', id).single()
    if (e) throw new Error(`${table} ${id}: ${e.message}`)
    const inline = (row.images as string[]).filter(s => s.startsWith('data:'))
    if (!inline.length) continue
    rows++; photos += inline.length; bytes += inline.reduce((n, s) => n + s.length, 0)
    if (!apply) continue
    const images = await Promise.all((row.images as string[]).map(async src => {
      const m = src.match(/^data:([^;,]+)?(;base64)?,(.*)$/s)
      if (!m) return src
      const type = m[1] || 'image/jpeg'
      const body = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]))
      const path = `${crypto.randomUUID()}.${type.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg'}`
      const up = await sb.storage.from(bucket).upload(path, body, { contentType: type, cacheControl: '31536000' })
      if (up.error) throw new Error(`${table} ${id}: upload failed: ${up.error.message}`)
      return sb.storage.from(bucket).getPublicUrl(path).data.publicUrl
    }))
    const u = await sb.from(table).update({ images }).eq('id', id)
    if (u.error) throw new Error(`${table} ${id}: ${u.error.message}`)
    console.log(`${table} ${id}: ${inline.length} photo(s) moved`)
  }
  console.log(`${table}: ${rows} rows, ${photos} inline photos, ${(bytes / 1048576).toFixed(1)} MB${apply ? ' moved' : ' (dry run; add --apply)'}`)
}
