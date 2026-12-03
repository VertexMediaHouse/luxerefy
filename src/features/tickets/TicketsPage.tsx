import { useState, type ClipboardEvent, type FormEvent } from 'react'
import { CheckCircle2, Headphones, ImagePlus, LifeBuoy, Pencil, Plus, X } from 'lucide-react'
import { Badge, Button, Card, Empty, ErrorText, Field, inputCls, Loading, Modal, PageHeader, RecordCount, T, Tabs, Toolbar } from '../../components/ui'
import { TICKET_STATUS_LABEL, TICKET_STATUS_TONE } from '../../lib/labels'
import { dateTime, relative } from '../../lib/format'
import { useUser } from '../../lib/session'
import type { TicketStatus } from '../../lib/types'
import { useCreateTicket, useDeleteTicket, useEditTicket, useTickets, useUpdateTicket, type TicketRow } from './api'

export const ticketNo = (n: number) => `#TK-${String(n).padStart(3, '0')}`

export function TicketsPage() {
  const { data } = useTickets()
  const [tab, setTab] = useState<TicketStatus | 'all'>('all')
  const [raising, setRaising] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  if (!data) return <Loading />

  const rows = tab === 'all' ? data : data.filter(t => t.status === tab)
  const open = data.find(t => t.id === openId)

  return (
    <>
      <PageHeader
        icon={LifeBuoy}
        title="Tickets"
        subtitle="Raise issues or support requests and track them through resolution"
        actions={
          <Button onClick={() => setRaising(true)}>
            <Plus className="size-4" /> Raise ticket
          </Button>
        }
      />

      <Card>
        <Toolbar>
          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { value: 'all', label: 'All', count: data.length },
              ...(['pending', 'in_progress', 'resolved'] as const).map(s => ({
                value: s,
                label: TICKET_STATUS_LABEL[s],
                count: data.filter(t => t.status === s).length,
              })),
            ]}
          />
        </Toolbar>
        <div className="overflow-x-auto">
          <table className={T.table}>
            <thead className={T.head}>
              <tr>
                <th className={`${T.th} hidden sm:table-cell`}>Number</th>
                <th className={T.th}>Subject</th>
                <th className={T.th}>Status</th>
                <th className={`${T.th} hidden md:table-cell`}>Date Raised</th>
              </tr>
            </thead>
            <tbody className={T.body}>
              {rows.map(t => (
                <tr key={t.id} onClick={() => setOpenId(t.id)} className={T.row}>
                  <td className={`${T.td} hidden font-medium whitespace-nowrap text-slate-500 sm:table-cell`}>
                    {ticketNo(t.number)}
                  </td>
                  <td className={T.td}>
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation()
                        setOpenId(t.id)
                      }}
                      className="block max-w-[32rem] truncate text-left font-semibold text-slate-900 hover:text-blue-700 hover:underline"
                    >
                      {t.title}
                    </button>
                    <span className="block max-w-[32rem] truncate text-xs text-slate-500">
                      {t.description || 'No description provided'}
                    </span>
                  </td>
                  <td className={T.td}>
                    <Badge tone={TICKET_STATUS_TONE[t.status]}>{TICKET_STATUS_LABEL[t.status]}</Badge>
                  </td>
                  <td className={`${T.td} hidden whitespace-nowrap text-xs text-slate-500 md:table-cell`}>
                    {relative(t.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length ? (
          <RecordCount shown={rows.length} total={data.length} noun="tickets" />
        ) : (
          <Empty icon={LifeBuoy}>No tickets here.</Empty>
        )}
      </Card>

      <Modal open={raising} onClose={() => setRaising(false)} title="Raise a ticket" wide>
        <TicketForm onDone={() => setRaising(false)} />
      </Modal>
      <Modal open={!!open} onClose={() => setOpenId(null)} title={open ? `${ticketNo(open.number)}: ${open.title}` : ''} wide>
        {open && <TicketDetail t={open} onDeleted={() => setOpenId(null)} />}
      </Modal>
    </>
  )
}

function TicketDetail({ t, onDeleted }: { t: TicketRow; onDeleted: () => void }) {
  const user = useUser()
  const update = useUpdateTicket()
  const del = useDeleteTicket()
  const [editing, setEditing] = useState(false)
  if (editing) return <TicketForm t={t} onDone={() => setEditing(false)} />
  const steps = [
    { at: t.created_at, label: `Raised by ${t.raised_by_name ?? 'User'}`, icon: Plus, done: true },
    { at: t.in_progress_at, label: 'Work started', icon: Headphones, done: !!t.in_progress_at },
    { at: t.resolved_at, label: 'Resolved', icon: CheckCircle2, done: !!t.resolved_at },
  ].filter(s => s.done || s.icon === Headphones || s.icon === CheckCircle2)

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
        <Badge tone={TICKET_STATUS_TONE[t.status]}>{TICKET_STATUS_LABEL[t.status]}</Badge>
        <span className="text-xs text-slate-400">Created {dateTime(t.created_at)}</span>
      </div>

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">Subject</h4>
        <p className="text-base font-semibold text-slate-900">{t.title}</p>
      </div>

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">Body / Description</h4>
        <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-4">
          <p className="text-sm leading-relaxed whitespace-pre-line text-slate-800">
            {t.description || 'No description provided.'}
          </p>
        </div>
      </div>

      {!!t.images?.length && (
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">Images</h4>
          <div className="space-y-3">
            {t.images.map((src, i) => <img key={i} src={src} alt={`Attachment ${i + 1}`} className="w-full rounded-lg border border-slate-200" />)}
          </div>
        </div>
      )}

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Activity History</h4>
        <ol className="relative space-y-0 rounded-lg bg-slate-50 p-4">
          {steps.map((s, i) => (
            <li key={s.label} className="relative flex gap-3 pb-4 last:pb-0">
              {i < steps.length - 1 && (
                <span
                  className={`absolute left-[11px] top-6 h-[calc(100%-12px)] w-0.5 ${
                    s.done ? 'bg-blue-600' : 'bg-slate-200'
                  }`}
                />
              )}
              <span
                className={`relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full ${
                  s.done ? 'bg-blue-600 text-white' : 'bg-slate-200 text-slate-400'
                }`}
              >
                <s.icon className="size-3.5" />
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <span className={`block text-sm font-semibold ${s.done ? 'text-slate-900' : 'text-slate-400'}`}>
                  {s.label}
                </span>
                {s.done && s.at && <span className="block text-xs text-slate-500">{dateTime(s.at)}</span>}
              </div>
            </li>
          ))}
        </ol>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
        <ErrorText error={update.error ?? del.error} />
        <Button variant="danger" disabled={del.isPending} onClick={() => confirm('Delete this ticket?') && del.mutate(t.id, { onSuccess: onDeleted })}>
          Delete
        </Button>
        {t.raised_by === user.id && (
          <Button variant="secondary" onClick={() => setEditing(true)}>
            <Pencil className="size-4" /> Edit
          </Button>
        )}
        {t.status === 'pending' && (
          <Button variant="secondary" onClick={() => update.mutate({ id: t.id, status: 'in_progress' })}>
            Start work
          </Button>
        )}
        {t.status !== 'resolved' && (
          <Button onClick={() => update.mutate({ id: t.id, status: 'resolved' })}>
            Mark resolved
          </Button>
        )}
        {t.status === 'resolved' && (
          <Button variant="secondary" onClick={() => update.mutate({ id: t.id, status: 'pending' })}>
            Reopen
          </Button>
        )}
      </div>
    </div>
  )
}

const MAX_IMAGES = 5

/**
 * Images are saved inline on the ticket row, so shrink them first (a screenshot lands around 100-300 KB).
 * ponytail: data URLs in tickets.images, like properties.images. Move to a storage bucket if tickets get heavy.
 */
async function shrink(file: File): Promise<string> {
  const img = await createImageBitmap(file)
  const k = Math.min(1, 1600 / Math.max(img.width, img.height))
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) })
  const g = c.getContext('2d')!
  g.fillStyle = '#fff' // JPEG has no alpha: transparent PNG areas would turn black
  g.fillRect(0, 0, c.width, c.height)
  g.drawImage(img, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.8)
}

/** Raise a ticket, or edit one already raised (`t`). */
function TicketForm({ t, onDone }: { t?: TicketRow; onDone: () => void }) {
  const create = useCreateTicket()
  const edit = useEditTicket()
  const saving = t ? edit : create
  const [images, setImages] = useState<string[]>(t?.images ?? [])
  const [adding, setAdding] = useState(false)
  const [imgError, setImgError] = useState('')

  const addFiles = async (files: File[]) => {
    const picked = files.filter(f => f.type.startsWith('image/'))
    if (!picked.length) return
    setAdding(true)
    setImgError('')
    try {
      const urls = await Promise.all(picked.map(shrink))
      setImages(prev => [...prev, ...urls].slice(0, MAX_IMAGES))
    } catch {
      setImgError('That image could not be read. Try a PNG or JPG.')
    } finally {
      setAdding(false)
    }
  }
  const paste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files]
    if (files.some(f => f.type.startsWith('image/'))) { e.preventDefault(); void addFiles(files) }
  }

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const input = { title: String(f.get('title') ?? ''), description: String(f.get('description') ?? ''), images }
    if (t) edit.mutate({ id: t.id, ...input }, { onSuccess: onDone })
    else create.mutate(input, { onSuccess: onDone })
  }

  return (
    <form onSubmit={submit} onPaste={paste} className="space-y-4">
      <Field label="Subject *">
        <input
          name="title"
          required
          defaultValue={t?.title}
          className={inputCls}
          placeholder="What is the issue or request?"
          autoFocus
        />
      </Field>
      <Field label="Body (Description) *">
        <textarea
          name="description"
          required
          rows={5}
          defaultValue={t?.description}
          className={inputCls}
          placeholder="Describe the issue or details here..."
        />
      </Field>
      <div>
        <span className="mb-1.5 block text-xs font-medium text-slate-600">Images / screenshots</span>
        <div className="flex flex-wrap gap-2">
          {images.map((src, i) => (
            <div key={i} className="relative">
              <img src={src} alt={`Attachment ${i + 1}`} className="size-20 rounded-lg border border-slate-200 object-cover" />
              <button
                type="button"
                aria-label={`Remove image ${i + 1}`}
                onClick={() => setImages(prev => prev.filter((_, j) => j !== i))}
                className="absolute -top-1.5 -right-1.5 rounded-full bg-slate-900 p-0.5 text-white hover:bg-red-600"
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
          {images.length < MAX_IMAGES && (
            <label className="flex size-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 text-xs text-slate-500 hover:border-blue-400 hover:text-blue-600 focus-within:border-blue-400">
              <ImagePlus className="size-5" />
              {adding ? 'Adding…' : 'Add'}
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={adding}
                className="sr-only"
                onChange={e => { void addFiles([...(e.target.files ?? [])]); e.target.value = '' }}
              />
            </label>
          )}
        </div>
        <span className="mt-1 block text-xs text-slate-500">Up to {MAX_IMAGES}. You can also paste a screenshot (Ctrl+V).</span>
        {imgError && <span className="mt-1 block text-xs text-red-600">{imgError}</span>}
      </div>
      <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
        <ErrorText error={saving.error} />
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving.isPending || adding}>
          {t ? 'Save changes' : 'Raise ticket'}
        </Button>
      </div>
    </form>
  )
}
