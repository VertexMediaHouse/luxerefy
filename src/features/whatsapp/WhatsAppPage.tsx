import { useMemo, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { AlertTriangle, ChevronRight, FolderPlus, Loader2, MessageCircle, Pencil, Trash2, Upload, UserPlus } from 'lucide-react'
import { Badge, Button, Card, CardHeader, Empty, ErrorText, Field, inlineInputCls, inputCls, Loading, PageHeader, T } from '../../components/ui'
import type { Tone } from '../../lib/labels'
import { relative } from '../../lib/format'
import { normalizePhone } from '../../lib/rules'
import { chatTitle, chatToRows, parseChat, parseVcf, savedPhones } from '../leads/whatsapp'
import { parseRows } from '../leads/importSheet'
import { useImportLeads } from '../leads/api'
import { usePipelines } from '../pipeline/api'
import {
  useAddChats, useDeleteChat, useDeleteGroup, useSaveGroup, useUpdateChat, useWaChat, useWaChats, useWaGroups,
  type ChatStatus, type WaChat,
} from './api'

const STATUS: Record<ChatStatus, [string, Tone]> = { new: ['To review', 'blue'], converted: ['Converted', 'green'], dismissed: ['Not a lead', 'slate'] }
const isVcf = (f: File) => /\.vcf$/i.test(f.name)

/** A WhatsApp export (.txt, or .zip of it plus media) -> its text. SheetJS's CFB reader opens zips. */
async function chatText(file: File) {
  if (!/\.zip$/i.test(file.name)) return file.text()
  const XLSX = await import('xlsx')
  const txt = XLSX.CFB.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' })
    .FileIndex.find((f: { name: string }) => /\.txt$/i.test(f.name))
  if (!txt) throw new Error(`No chat .txt inside ${file.name}. Export the chat again from WhatsApp.`)
  return new TextDecoder().decode(new Uint8Array(txt.content))
}

async function readBook(files: File[]) {
  const book = new Map<string, string>()
  for (const f of files.filter(isVcf)) {
    const found = parseVcf(await f.text())
    if (!found.size) throw new Error(`No contacts with a phone number found in ${f.name}.`)
    for (const [k, v] of found) book.set(k, v)
  }
  return book
}

export function WhatsAppPage() {
  const [params, setParams] = useSearchParams()
  const g = params.get('g'), c = params.get('c')
  const go = (next: { g?: string | null; c?: string | null }) => {
    const p = new URLSearchParams()
    const gg = next.g === undefined ? g : next.g
    if (gg) p.set('g', gg)
    if (next.c) p.set('c', next.c)
    setParams(p)
  }

  return (
    <div>
      <PageHeader title="WhatsApp" subtitle="Import chat exports into groups, read them, then decide which become leads" />
      <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
        <Groups selected={g} onSelect={id => go({ g: id, c: null })} />
        {c ? <ChatView key={c} id={c} onBack={() => go({ c: null })} />
          : g ? <ChatList groupId={g} onOpen={id => go({ c: id })} />
          : <Card><Empty icon={MessageCircle}>Create or pick a group, then import chats into it.</Empty></Card>}
      </div>
    </div>
  )
}

function Groups({ selected, onSelect }: { selected: string | null; onSelect: (id: string | null) => void }) {
  const { data: groups, isLoading, error } = useWaGroups()
  const save = useSaveGroup()
  const del = useDeleteGroup()
  const [name, setName] = useState('')

  const add = (e: FormEvent) => {
    e.preventDefault()
    save.mutate({ name }, { onSuccess: g => { setName(''); onSelect(g.id) } })
  }
  const rename = (id: string, old: string) => {
    const n = prompt('Rename group', old)
    if (n && n.trim() !== old) save.mutate({ id, name: n })
  }
  const remove = (id: string, n: string, chats: number) => {
    if (!confirm(`Delete "${n}"${chats ? ` and its ${chats} imported chats` : ''}? Leads already created stay.`)) return
    del.mutate(id, { onSuccess: () => selected === id && onSelect(null) })
  }

  return (
    <Card className="self-start">
      <CardHeader title="Groups" />
      <form onSubmit={add} className="flex gap-2 border-b border-slate-100 p-3">
        <input value={name} onChange={e => setName(e.target.value)} placeholder="New group name" aria-label="New group name" className={inputCls} />
        <Button type="submit" variant="secondary" loading={save.isPending} aria-label="Create group"><FolderPlus className="size-4" /></Button>
      </form>
      <div className="p-1.5">
        {isLoading ? <Loading /> : !groups?.length ? <p className="px-3 py-4 text-xs text-slate-400">No groups yet.</p> : groups.map(gr => (
          <div key={gr.id} className={`group flex items-center gap-1 rounded-lg ${selected === gr.id ? 'bg-slate-100' : 'hover:bg-slate-50'}`}>
            <button type="button" onClick={() => onSelect(gr.id)} className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2.5 py-2 text-left text-sm">
              <span className="truncate font-medium text-slate-800">{gr.name}</span>
              <span className="text-xs text-slate-400 tabular-nums">{gr.chats}</span>
            </button>
            <button type="button" onClick={() => rename(gr.id, gr.name)} aria-label={`Rename ${gr.name}`} className="rounded p-1 text-slate-400 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-slate-900"><Pencil className="size-3.5" /></button>
            <button type="button" onClick={() => remove(gr.id, gr.name, gr.chats)} aria-label={`Delete ${gr.name}`} className="mr-1 rounded p-1 text-slate-400 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-red-600"><Trash2 className="size-3.5" /></button>
          </div>
        ))}
        <ErrorText error={error || save.error || del.error} />
      </div>
    </Card>
  )
}

function ChatList({ groupId, onOpen }: { groupId: string; onOpen: (id: string) => void }) {
  const { data: groups } = useWaGroups()
  const { data: chats, isLoading } = useWaChats(groupId)
  const add = useAddChats()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const group = groups?.find(x => x.id === groupId)

  async function importFiles(files: FileList | null) {
    const list = [...(files ?? [])]
    if (!list.length) return
    setBusy(true); setError(''); setNote('')
    try {
      // A saved contact shows only as a name in an export; a contacts .vcf dropped alongside maps it to a number.
      const book = await readBook(list)
      const chatFiles = list.filter(f => !isVcf(f))
      if (!chatFiles.length) throw new Error('Choose the WhatsApp chat exports (.txt or .zip) too, not only contacts.')
      const chats = await Promise.all(chatFiles.map(async f => {
        const messages = parseChat(await chatText(f))
        if (!messages.length) throw new Error(`${f.name} has no messages. Is it a WhatsApp "Export chat" file?`)
        return { group_id: groupId, name: chatTitle(f.name), messages, phones: savedPhones(messages, book) }
      }))
      const r = await add.mutateAsync(chats)
      setNote(`${r.added} ${r.added === 1 ? 'chat' : 'chats'} imported.`)
      if (r.failed.length) setError(r.failed.join('\n'))
    } catch (e) {
      setError((e as Error).message || 'Could not read those files.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader
        title={group?.name ?? 'Chats'}
        subtitle={`${chats?.length ?? 0} chats`}
        action={
          <label className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 ${busy ? 'pointer-events-none opacity-50' : ''}`}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />} Import chats
            <input type="file" multiple accept=".txt,text/plain,.zip,.vcf,text/vcard" className="hidden" onChange={e => { void importFiles(e.target.files); e.target.value = '' }} />
          </label>
        }
      />
      {(note || error) && (
        <div className="space-y-1 border-b border-slate-100 px-5 py-2.5 text-sm">
          {note && <p className="text-emerald-700">{note}</p>}
          {error && <p className="flex items-start gap-2 whitespace-pre-line text-red-600"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {error}</p>}
        </div>
      )}
      {isLoading ? <Loading /> : !chats?.length ? (
        <Empty icon={MessageCircle}>
          <span>No chats here yet.</span>
          <span className="max-w-md text-xs">In WhatsApp open a chat, tap ⋮ → More → Export chat → Without media. Pick one or more exports here; add your contacts .vcf with them so saved names get their numbers.</span>
        </Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className={T.table}>
            <thead className={T.head}><tr><th className={T.th}>Chat</th><th className={T.th}>Messages</th><th className={T.th}>Status</th><th className={`${T.th} hidden sm:table-cell`}>Imported</th><th className={T.th} /></tr></thead>
            <tbody className={T.body}>
              {chats.map(ch => (
                <tr key={ch.id} className={T.row} onClick={() => onOpen(ch.id)}>
                  <td className={`${T.td} font-medium text-slate-800`}>{ch.name}</td>
                  <td className={`${T.td} text-slate-600 tabular-nums`}>{ch.message_count}</td>
                  <td className={T.td}><Badge tone={STATUS[ch.status][1]}>{STATUS[ch.status][0]}{ch.status === 'converted' && ` · ${ch.lead_count}`}</Badge></td>
                  <td className={`${T.td} hidden text-slate-500 sm:table-cell`}>{relative(ch.created_at)}</td>
                  <td className={`${T.td} text-slate-300`}><ChevronRight className="size-4" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

/** ponytail: renders the latest messages only; a 20k-line group export would lock the tab. Paginate if people need the old ones often. */
const SHOWN = 500

function ChatView({ id, onBack }: { id: string; onBack: () => void }) {
  const { data: chat, isLoading, error } = useWaChat(id)
  const update = useUpdateChat()
  const del = useDeleteChat()
  const [all, setAll] = useState(false)
  const [vcfError, setVcfError] = useState('')

  if (isLoading) return <Card><Loading /></Card>
  if (!chat) return <Card className="p-5"><ErrorText error={error ?? 'Chat not found'} /></Card>

  const msgs = all ? chat.messages : chat.messages.slice(-SHOWN)
  const addContacts = async (files: FileList | null) => {
    setVcfError('')
    try {
      const phones = { ...chat.phones, ...savedPhones(chat.messages, await readBook([...(files ?? [])])) }
      update.mutate({ id, phones })
    } catch (e) { setVcfError((e as Error).message) }
  }
  const remove = () => confirm(`Delete the chat "${chat.name}"? Leads already created stay.`) && del.mutate(id, { onSuccess: onBack })

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-sm text-slate-400 hover:text-slate-900"><ChevronRight className="size-3.5 rotate-180" /> Chats</button>
        <h2 className="truncate text-base font-semibold text-slate-900">{chat.name}</h2>
        <Badge tone={STATUS[chat.status][1]}>{STATUS[chat.status][0]}</Badge>
        <div className="ml-auto flex flex-wrap gap-2">
          {chat.status === 'new'
            ? <Button variant="secondary" onClick={() => update.mutate({ id, status: 'dismissed' })}>Not a lead</Button>
            : <Button variant="secondary" onClick={() => update.mutate({ id, status: 'new' })}>Back to review</Button>}
          <Button variant="danger" onClick={remove} loading={del.isPending} aria-label="Delete chat"><Trash2 className="size-4" /></Button>
        </div>
      </div>
      <ErrorText error={update.error || del.error} />

      <div className="grid gap-4 xl:grid-cols-[1fr_22rem]">
        <Card>
          <CardHeader
            title="Messages"
            subtitle={`${chat.message_count} messages`}
            action={
              <label className="cursor-pointer text-xs font-medium text-slate-500 underline hover:text-slate-900">
                Add contacts (.vcf)
                <input type="file" multiple accept=".vcf,text/vcard" className="hidden" onChange={e => { void addContacts(e.target.files); e.target.value = '' }} />
              </label>
            }
          />
          {vcfError && <p className="px-5 pt-2 text-sm text-red-600">{vcfError}</p>}
          <div className="max-h-[70vh] space-y-2 overflow-y-auto bg-slate-50/60 p-4">
            {!all && chat.messages.length > SHOWN && (
              <button type="button" onClick={() => setAll(true)} className="mx-auto block text-xs font-medium text-slate-500 underline">Show all {chat.messages.length} messages</button>
            )}
            {msgs.map((m, i) => (
              <div key={i} className="max-w-[85%] rounded-lg bg-white px-3 py-2 text-sm shadow-sm ring-1 ring-slate-200/70">
                <p className="mb-0.5 flex gap-2 text-xs"><span className="font-medium text-emerald-700">{m.sender}</span><span className="text-slate-400">{m.date}</span></p>
                <p className="whitespace-pre-wrap break-words text-slate-700">{m.text}</p>
              </div>
            ))}
          </div>
        </Card>
        <Convert chat={chat} />
      </div>
    </div>
  )
}

/** Leads found in the chat (numbers in property posts, or saved senders' numbers), plus a manual one for 1:1 chats. */
function Convert({ chat }: { chat: WaChat }) {
  const { data: pipes } = usePipelines()
  const imp = useImportLeads()
  const update = useUpdateChat()
  const [pipelineId, setPipelineId] = useState('')
  const [off, setOff] = useState<Set<string>>(new Set())
  const firstPhone = Object.values(chat.phones)[0] ?? chat.messages.find(m => normalizePhone(m.sender))?.sender ?? ''
  const [manual, setManual] = useState({ name: chat.name, phone: firstPhone })
  const [badPhone, setBadPhone] = useState(false)
  const pid = pipelineId || pipes?.[0]?.id || ''

  const found = useMemo(
    () => parseRows(chatToRows(chat.messages, new Map(Object.entries(chat.phones))).rows, pid).filter(r => r.input),
    [chat.messages, chat.phones, pid],
  )
  const picked = found.filter(r => !off.has(r.phone))

  async function convert(inputs: NonNullable<(typeof found)[number]['input']>[]) {
    // Imported leads land unassigned with the owner, same as a sheet import (Leads → Assign).
    const r = await imp.mutateAsync(inputs.map(i => ({ ...i, assigned_to: null })))
    const made = r.created + r.merged
    if (made) update.mutate({ id: chat.id, status: 'converted', lead_count: chat.lead_count + made })
  }
  const addManual = (e: FormEvent) => {
    e.preventDefault()
    const phone = normalizePhone(manual.phone)
    setBadPhone(!phone)
    if (!phone) return
    // ponytail: last 40 messages as notes; the full chat stays here in the inbox.
    const transcript = chat.messages.slice(-40).map(m => `${m.date} ${m.sender}: ${m.text}`).join('\n')
    void convert([{ name: manual.name.trim() || 'Unknown', phone, pipeline_id: pid, source: 'whatsapp', notes: `From WhatsApp chat "${chat.name}":\n\n${transcript}`.slice(0, 4000) }])
  }

  return (
    <Card className="self-start">
      <CardHeader title="Convert to lead" />
      <div className="space-y-4 p-4">
        {(pipes?.length ?? 0) > 1 && (
          <select value={pid} onChange={e => setPipelineId(e.target.value)} className={`${inlineInputCls} w-full`} aria-label="Pipeline">
            {pipes?.map(p => <option key={p.id} value={p.id}>Into {p.name}</option>)}
          </select>
        )}

        {imp.data && (
          <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 ring-1 ring-emerald-200/70">
            {imp.data.created} created{imp.data.merged ? `, ${imp.data.merged} merged into an existing lead` : ''}.
            {imp.data.failed.length > 0 && <span className="block text-red-600">{imp.data.failed.map(f => f.error).join('; ')}</span>}
          </p>
        )}
        <ErrorText error={imp.error || update.error} />

        <div>
          <p className="mb-2 text-xs font-medium text-slate-600">Found in property messages ({found.length})</p>
          {!found.length ? <p className="text-xs text-slate-400">No numbers in property posts. Add contacts (.vcf) or add the lead below.</p> : (
            <>
              <ul className="max-h-64 space-y-1 overflow-y-auto">
                {found.map(r => (
                  <li key={r.phone}>
                    <label className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-slate-50">
                      <input type="checkbox" className="mt-1" checked={!off.has(r.phone)} onChange={() => setOff(s => { const n = new Set(s); if (!n.delete(r.phone)) n.add(r.phone); return n })} />
                      <span className="min-w-0"><span className="block truncate font-medium text-slate-800">{r.name}</span><span className="text-xs text-slate-500 tabular-nums">{r.phone}{r.input?.property_interest ? ` · ${r.input.property_interest}` : ''}</span></span>
                    </label>
                  </li>
                ))}
              </ul>
              <Button className="mt-2 w-full" disabled={!picked.length || !pid} loading={imp.isPending} onClick={() => void convert(picked.map(r => r.input!))}>
                Convert {picked.length} {picked.length === 1 ? 'lead' : 'leads'}
              </Button>
            </>
          )}
        </div>

        <form onSubmit={addManual} className="space-y-2 border-t border-slate-100 pt-4">
          <p className="text-xs font-medium text-slate-600">Or add this chat as one lead</p>
          <Field label="Name"><input value={manual.name} onChange={e => setManual(m => ({ ...m, name: e.target.value }))} className={inputCls} /></Field>
          <Field label="Mobile"><input value={manual.phone} onChange={e => setManual(m => ({ ...m, phone: e.target.value }))} inputMode="tel" placeholder="98xxxxxxxx" className={inputCls} /></Field>
          {badPhone && <p className="text-xs text-red-600">Enter a valid mobile number.</p>}
          <Button type="submit" variant="secondary" className="w-full" disabled={!pid} loading={imp.isPending}><UserPlus className="size-4" /> Add lead</Button>
        </form>
      </div>
    </Card>
  )
}
