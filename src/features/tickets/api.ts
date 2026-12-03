import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { cron, db, ok, respond, write } from '../../lib/db'
import { supabase } from '../../lib/supabase'
import { canSeeTicket, soleOwner, uid } from '../../lib/rules'
import { useUser } from '../../lib/session'
import type { Profile, Ticket, TicketStatus } from '../../lib/types'

const name = (id?: string | null) => (id ? db.profiles.find(p => p.id === id)?.full_name ?? null : null)

export const visibleTickets = (user: Profile) => {
  cron()
  return db.tickets.filter(t => canSeeTicket(user, t))
}

export function useTickets() {
  const user = useUser()
  return useQuery({
    queryKey: ['tickets', user.id],
    queryFn: () =>
      respond(
        visibleTickets(user)
          .sort((a, b) => b.number - a.number)
          .map(t => ({
            ...t,
            raised_by_name: name(t.raised_by),
            assignee_name: name(t.assigned_to ?? null),
          })),
      ),
  })
}
export type TicketRow = NonNullable<ReturnType<typeof useTickets>['data']>[number]

/** A ticket is raised with subject (title) and body (description). */
const TICKET_FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSf7mJfoEweAUSoMozOUYD6dVQ-T5Nzqz8zaKyxfBQEtRNa9DQ/formResponse'

/** The form's image question. It must be a Short answer / Paragraph question: Google Forms cannot take a
 *  File upload from outside the form (and a File upload question makes the whole form require sign-in). */
const FORM_IMAGES = 'entry.000000000' // TODO: real entry id of the image question

type TicketInput = { title: string; description: string; images: string[] }

/** New screenshots arrive as data URLs; upload them to the public bucket so the form and email can link them.
 *  ponytail: a removed or never-saved image stays in the bucket; sweep orphans if storage ever matters. */
async function clean(f: TicketInput) {
  if (!f.title.trim()) throw new Error('Enter a subject')
  if (!f.description.trim()) throw new Error('Enter a body description')
  const images = await Promise.all(f.images.map(async src => {
    if (!src.startsWith('data:')) return src
    const path = `${uid()}.jpg`
    const up = await supabase.storage.from('ticket-images').upload(path, await (await fetch(src)).blob(), { contentType: 'image/jpeg' })
    if (up.error) throw new Error(`Could not upload the image: ${up.error.message}`)
    return supabase.storage.from('ticket-images').getPublicUrl(path).data.publicUrl
  }))
  return { title: f.title.trim(), description: f.description.trim(), images }
}

/** File the ticket on the Google Form and email it. Both fire-and-forget: a failure must not undo the saved ticket. */
async function notify(t: Ticket, updated: boolean) {
  // no-cors: Google sends no CORS headers, so the response is opaque.
  fetch(TICKET_FORM, {
    method: 'POST',
    mode: 'no-cors',
    body: new URLSearchParams({
      'entry.619169916': `#TK-${String(t.number).padStart(3, '0')} ${t.title}${updated ? ' (updated)' : ''}`, // Subject
      'entry.120387872': t.description, // Body
      [FORM_IMAGES]: (t.images ?? []).join('\n'), // Image links
    }),
  }).catch(() => {})
  const { data } = await supabase.auth.getSession()
  fetch('/api/admin/ticket-email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: JSON.stringify({ id: t.id, updated }),
  }).then(r => { if (!r.ok) r.json().then(b => console.error('Ticket email failed:', b.error)) }, e => console.error('Ticket email failed:', e))
}

export function useCreateTicket() {
  const user = useUser()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (f: TicketInput) =>
      write(async () => {
        // An agent cannot see every ticket, so the number guessed here can collide; the
        // ticket_number trigger renumbers it server side when it does.
        return ok(await supabase.from('tickets').insert({
          ...(await clean(f)),
          number: Math.max(0, ...db.tickets.map(t => t.number)) + 1,
          status: 'pending',
          raised_by: user.id,
          assigned_to: soleOwner(db)?.id ?? null,
        }).select().single()) as Ticket
      }),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['tickets'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      void notify(t, false)
    },
  })
}

/** The raiser adds to their own ticket after raising it; the update is re-sent like a new one. */
export function useEditTicket() {
  const user = useUser()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...f }: TicketInput & { id: string }) =>
      write(async () => {
        const t = db.tickets.find(t => t.id === id)
        if (!t || t.raised_by !== user.id) throw new Error('Only the person who raised this ticket can edit it')
        // RLS denial updates 0 rows without an error, so check what came back.
        const [row] = ok(await supabase.from('tickets').update(await clean(f)).eq('id', id).select()) ?? []
        if (!row) throw new Error('You do not have permission to edit this ticket')
        return row as Ticket
      }),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['tickets'] })
      void notify(t, true)
    },
  })
}

export function useDeleteTicket() {
  const user = useUser()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      write(async () => {
        const t = db.tickets.find(t => t.id === id)
        if (!t || !canSeeTicket(user, t)) throw new Error('Ticket not found')
        // RLS denial deletes 0 rows without an error, so check what came back.
        if (!ok(await supabase.from('tickets').delete().eq('id', id).select('id'))?.length)
          throw new Error('You do not have permission to delete this ticket')
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tickets'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}

export function useUpdateTicket() {
  const user = useUser()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status?: TicketStatus }) =>
      write(async () => {
        const t = db.tickets.find(t => t.id === id)
        if (!t || !canSeeTicket(user, t)) throw new Error('Ticket not found')
        if (!status || status === t.status) return
        const now = new Date().toISOString()
        ok(await supabase.from('tickets').update({
          status,
          in_progress_at: status === 'in_progress' ? t.in_progress_at ?? now : t.in_progress_at,
          resolved_at: status === 'resolved' ? now : null,
        }).eq('id', id))
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tickets'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })
}
