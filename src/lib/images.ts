import { supabase } from './supabase'
import { uid } from './rules'

/** A photo shrunk to a ~100-300 KB JPEG data URL, for preview until it is uploaded. */
export async function shrink(file: File, max = 1600): Promise<string> {
  const img = await createImageBitmap(file)
  const k = Math.min(1, max / Math.max(img.width, img.height))
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) })
  const g = c.getContext('2d')!
  g.fillStyle = '#fff' // JPEG has no alpha: transparent PNG areas would turn black
  g.fillRect(0, 0, c.width, c.height)
  g.drawImage(img, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.8)
}

/**
 * Data URLs -> public bucket URLs; other URLs pass through. Images must never sit inline in a row:
 * db.ts re-reads whole tables, so every inline photo is downloaded again on every refresh.
 * ponytail: a removed image stays in the bucket; sweep orphans if storage ever matters.
 */
export async function uploadImages(srcs: string[], bucket: string): Promise<string[]> {
  return Promise.all(srcs.map(async src => {
    if (!src.startsWith('data:')) return src
    const blob = await (await fetch(src)).blob()
    const path = `${uid()}.${blob.type.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg'}`
    const up = await supabase.storage.from(bucket).upload(path, blob, { contentType: blob.type || 'image/jpeg', cacheControl: '31536000' })
    if (up.error) throw new Error(`Could not upload the image: ${up.error.message}`)
    return supabase.storage.from(bucket).getPublicUrl(path).data.publicUrl
  }))
}
