import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Check, Eye, EyeOff, Lock, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Button, ErrorText, inputCls, Modal } from '../../components/ui'
import { db, ok, respond, write } from '../../lib/db'
import { BUILTIN_SOURCES } from '../../lib/labels'
import { isManager, uid } from '../../lib/rules'
import { useUser } from '../../lib/session'
import { supabase } from '../../lib/supabase'
import type { LeadSourceRow } from '../../lib/types'

const useSources = () =>
  useQuery({
    queryKey: ['lead-sources'],
    queryFn: () => respond([...db.lead_sources].sort((a, b) => a.position - b.position)),
  })

function useSourceActions() {
  const user = useUser()
  // RLS enforces the same; this only names the reason.
  const guard = () => { if (!isManager(user)) throw new Error('Only owners and managers can change lead sources.') }
  const clean = (label: string, id?: string) => {
    const v = label.trim()
    if (!v) throw new Error('Give the source a name.')
    if (v.length > 40) throw new Error('Keep the source name under 40 characters.')
    if (db.lead_sources.some(s => s.id !== id && s.label.toLowerCase() === v.toLowerCase())) throw new Error('That source already exists.')
    return v
  }
  const run = (fn: () => Promise<unknown>) => write(async () => (guard(), fn()))

  return useMutation({
    mutationFn: (a: { op: 'add'; label: string } | { op: 'edit'; id: string; patch: Partial<Pick<LeadSourceRow, 'label' | 'active'>> } | { op: 'delete'; id: string }) =>
      run(async () => {
        if (a.op === 'add') {
          const position = Math.max(-1, ...db.lead_sources.map(s => s.position)) + 1
          ok(await supabase.from('lead_sources').insert({ id: `src-${uid().slice(0, 8)}`, label: clean(a.label), position, active: true }))
        } else if (a.op === 'edit') {
          const patch = a.patch.label === undefined ? a.patch : { ...a.patch, label: clean(a.patch.label, a.id) }
          ok(await supabase.from('lead_sources').update(patch).eq('id', a.id))
        } else {
          if (BUILTIN_SOURCES.has(a.id)) throw new Error('Built-in sources can be hidden, not deleted.')
          const n = db.leads.filter(l => l.source === a.id).length
          if (n) throw new Error(`${n} lead(s) use this source. Hide it instead, or move those leads first.`)
          ok(await supabase.from('lead_sources').delete().eq('id', a.id))
        }
      }),
  })
}

export function SourcesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title="Customise lead sources">
      <SourcesEditor />
    </Modal>
  )
}

function SourcesEditor() {
  const { data: sources = [] } = useSources()
  const act = useSourceActions()
  const [adding, setAdding] = useState('')
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null)

  const add = (e: FormEvent) => {
    e.preventDefault()
    act.mutate({ op: 'add', label: adding }, { onSuccess: () => setAdding('') })
  }
  const saveEdit = (e: FormEvent) => {
    e.preventDefault()
    if (editing) act.mutate({ op: 'edit', id: editing.id, patch: { label: editing.label } }, { onSuccess: () => setEditing(null) })
  }
  const counts = new Map<string, number>()
  for (const l of db.leads) counts.set(l.source, (counts.get(l.source) ?? 0) + 1)

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-500">
        Rename, hide or add sources. Hidden sources leave the new-lead picker but still label and filter existing leads.
      </p>

      <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto rounded-lg ring-1 ring-slate-200/80">
        {sources.map(s => {
          const builtin = BUILTIN_SOURCES.has(s.id)
          const n = counts.get(s.id) ?? 0
          return (
            <li key={s.id} className={`flex items-center gap-2 px-3 py-2 ${s.active ? '' : 'bg-slate-50'}`}>
              {editing?.id === s.id ? (
                <form onSubmit={saveEdit} className="flex flex-1 items-center gap-1.5">
                  <input
                    autoFocus
                    value={editing.label}
                    onChange={e => setEditing({ ...editing, label: e.target.value })}
                    className={inputCls}
                    aria-label="Source name"
                  />
                  <button type="submit" className="rounded-md p-1.5 text-emerald-600 hover:bg-emerald-50" aria-label="Save">
                    <Check className="size-4" />
                  </button>
                  <button type="button" onClick={() => setEditing(null)} className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Cancel">
                    <X className="size-4" />
                  </button>
                </form>
              ) : (
                <>
                  <span className={`min-w-0 flex-1 truncate text-sm ${s.active ? 'text-slate-900' : 'text-slate-400 line-through'}`}>
                    {s.label}
                    {builtin && <Lock className="ml-1.5 inline size-3 text-slate-300" aria-label="Built-in" />}
                  </span>
                  <span className="shrink-0 text-xs text-slate-400">{n} lead{n === 1 ? '' : 's'}</span>
                  <button
                    type="button"
                    onClick={() => setEditing({ id: s.id, label: s.label })}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    aria-label={`Rename ${s.label}`}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => act.mutate({ op: 'edit', id: s.id, patch: { active: !s.active } })}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    aria-label={s.active ? `Hide ${s.label}` : `Show ${s.label}`}
                    title={s.active ? 'Hide from new-lead picker' : 'Show in new-lead picker'}
                  >
                    {s.active ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                  </button>
                  {!builtin && (
                    <button
                      type="button"
                      disabled={n > 0}
                      onClick={() => confirm(`Delete "${s.label}"?`) && act.mutate({ op: 'delete', id: s.id })}
                      className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400"
                      aria-label={`Delete ${s.label}`}
                      title={n > 0 ? 'In use: hide it instead' : 'Delete'}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </>
              )}
            </li>
          )
        })}
      </ul>

      <form onSubmit={add} className="flex gap-2">
        <input value={adding} onChange={e => setAdding(e.target.value)} placeholder="New source, e.g. Housing.com" className={inputCls} aria-label="New source name" />
        <Button type="submit" disabled={!adding.trim() || act.isPending}>
          <Plus className="size-4" /> Add
        </Button>
      </form>
      <ErrorText error={act.error} />
    </div>
  )
}
