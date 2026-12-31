import { useMemo, useState, type DragEvent } from 'react'
import { AlertTriangle, Check, Download, FileSpreadsheet, Loader2, Upload } from 'lucide-react'
import { Button, ErrorText, Field, Modal, T, inlineInputCls } from '../../components/ui'
import { budget } from '../../lib/format'
import { SOURCE_LABEL } from '../../lib/labels'
import { COLUMNS, mapHeaders, parseRows, type SheetRow } from './importSheet'
import { chatToRows, parseChat, parseVcf, type ChatMessage } from './whatsapp'
import { useImportLeads } from './api'
import { useUser } from '../../lib/session'
import { isManager } from '../../lib/rules'
import { usePipelines } from '../pipeline/api'

/** A sheet is read in the browser, so cap it rather than freezing the tab on a 50k-row export. */
const MAX_ROWS = 2000
const PREVIEW = 8

/** Every column the importer reads, one example row, and a sheet saying how to fill each column. */
async function downloadTemplate() {
  const XLSX = await import('xlsx')
  const sources = Object.values(SOURCE_LABEL)
  const leads = XLSX.utils.aoa_to_sheet([
    COLUMNS.map(([, label]) => label),
    ['Rahul Sharma', '9876543210', 'rahul@example.com', 'Ahmedabad', 'Vraj Heights', '3 BHK', '2 - 3 Cr', sources[0] ?? 'Other', 'Wants a park-facing flat', '15/01/2025'],
  ])
  leads['!cols'] = COLUMNS.map(() => ({ wch: 20 }))
  const help = XLSX.utils.aoa_to_sheet([
    ['Column', 'Required', 'How to fill it'],
    ['Name', 'No', 'Full name. Blank becomes "Unknown".'],
    ['Phone', 'Yes', '10-digit mobile, e.g. 9876543210 or +91 98765 43210. Rows without one are skipped.'],
    ['Email', 'No', ''],
    ['City', 'No', ''],
    ['Project', 'No', 'Project or scheme name.'],
    ['Interest', 'No', 'What they are looking for, e.g. 3 BHK.'],
    ['Budget', 'No', 'e.g. 2.5 Cr, 85 L, or a range like 2 - 3 Cr.'],
    ['Source', 'No', `One of: ${sources.join(', ')}. Anything else becomes Other.`],
    ['Notes', 'No', 'Any remarks.'],
    ['Date', 'No', 'When the lead came in, day first: 15/01/2025. Blank means today.'],
    [],
    ['Delete the example row before importing. Keep the header row as it is.'],
  ])
  help['!cols'] = [{ wch: 12 }, { wch: 10 }, { wch: 90 }]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, leads, 'Leads')
  XLSX.utils.book_append_sheet(wb, help, 'How to fill')
  XLSX.writeFile(wb, 'luxerefy-leads-template.xlsx')
}

export function ImportLeadsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const user = useUser()
  const { data: pipes } = usePipelines()
  const [sheet, setSheet] = useState<SheetRow[] | null>(null)
  const [name, setName] = useState('')
  const [pipelineId, setPipelineId] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const [chatNote, setChatNote] = useState('')
  const [chat, setChat] = useState<ChatMessage[] | null>(null)
  const [skipped, setSkipped] = useState(0)
  // Kept across "Choose another": a contacts file applies to every chat from the same phone.
  const [contacts, setContacts] = useState<Map<string, string>>(new Map())
  const imp = useImportLeads()

  const pid = pipelineId || pipes?.[0]?.id || ''
  const rows = useMemo(() => (sheet ? parseRows(sheet, pid) : null), [sheet, pid])
  const found = useMemo(() => (sheet ? mapHeaders([...new Set(sheet.flatMap(Object.keys))]) : {}), [sheet])
  const valid = rows?.filter(r => r.input) ?? []
  const bad = rows?.filter(r => !r.input) ?? []

  const reset = () => { setSheet(null); setChat(null); setSkipped(0); setName(''); setChatNote(''); setError(''); imp.reset() }
  const close = () => { reset(); onClose() }

  function showChat(msgs: ChatMessage[], book: Map<string, string>, fileName: string) {
    const { rows, messages, noPhone, matched } = chatToRows(msgs, book)
    if (!rows.length) throw new Error('No phone numbers found in property messages in that chat.')
    if (rows.length > MAX_ROWS) throw new Error(`That chat has ${rows.length} numbers. Export a shorter chat.`)
    setChat(msgs)
    setSheet(rows)
    setName(fileName)
    setSkipped(noPhone)
    setChatNote(`${messages} property messages read.`
      + (matched ? ` ${matched} matched to a number from your contacts file.` : '')
      + (noPhone ? ` ${noPhone} came from saved contacts with no number in the text${book.size ? ' or in your contacts file' : ''}, so they were skipped.` : ''))
  }

  async function read(files: FileList | null | undefined) {
    const list = [...(files ?? [])]
    if (!list.length) return
    setError('')
    setBusy(true)
    try {
      // A saved contact shows as a name in the chat; the phone's contacts export (.vcf) maps it back to a number.
      let book = contacts
      for (const f of list.filter(f => /\.vcf$/i.test(f.name))) {
        const found = parseVcf(await f.text())
        if (!found.size) throw new Error(`No contacts with a phone number found in ${f.name}.`)
        book = new Map([...book, ...found])
      }
      if (book !== contacts) setContacts(book)
      const file = list.find(f => !/\.vcf$/i.test(f.name))
      if (!file) { if (chat) showChat(chat, book, name); return }
      // Dynamic import keeps the spreadsheet parser out of the main bundle.
      const XLSX = await import('xlsx')
      if (/\.(txt|zip)$/i.test(file.name)) {
        // WhatsApp "Export chat": a .txt, or a .zip of it plus media. SheetJS's CFB reader opens zips.
        let text = await file.text()
        if (/\.zip$/i.test(file.name)) {
          const txt = XLSX.CFB.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' })
            .FileIndex.find((f: { name: string }) => /\.txt$/i.test(f.name))
          if (!txt) throw new Error('No chat .txt inside that zip. Export the chat again from WhatsApp.')
          text = new TextDecoder().decode(new Uint8Array(txt.content))
        }
        showChat(parseChat(text), book, file.name)
        return
      }
      setChat(null)
      setChatNote('')
      // raw:true keeps a CSV's cells as typed; otherwise SheetJS reads 05/01/2025 as US May 1.
      // cellNF keeps each Excel cell's number format so real date cells can be found below.
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: true, cellNF: true })
      const first = wb.SheetNames[0]
      if (!first) throw new Error('That file has no sheets in it.')
      const ws = wb.Sheets[first]
      // Excel shows a date in the cell's own format, often US 1/15/25. Rewrite real date cells as
      // yyyy-m-d (plus the time, if any) so sheetDate reads them the same whatever the format.
      for (const [k, c] of Object.entries(ws)) {
        if (k[0] === '!' || c?.t !== 'n' || !c.z || !XLSX.SSF.is_date(c.z)) continue
        const p = XLSX.SSF.parse_date_code(c.v)
        c.w = `${p.y}-${p.m}-${p.d}` + (p.H || p.M ? ` ${p.H}:${String(p.M).padStart(2, '0')}` : '')
      }
      // raw:false gives us the formatted text, so "2.5 Cr" survives as written.
      const json = XLSX.utils.sheet_to_json<SheetRow>(ws, { defval: '', raw: false })
      if (!json.length) throw new Error('That sheet has a header but no rows under it.')
      if (json.length > MAX_ROWS) throw new Error(`That sheet has ${json.length} rows. Split it into files of ${MAX_ROWS} or fewer.`)
      const headers = mapHeaders([...new Set(json.flatMap(Object.keys))])
      if (!headers.phone) throw new Error('No phone column found. Name one of the columns Phone or Mobile.')
      setSheet(json)
      setName(file.name)
    } catch (e) {
      setError((e as Error).message || 'Could not read that file.')
      // A bad contacts file added to a loaded chat keeps the chat preview; anything else starts over.
      if (list.some(f => !/\.vcf$/i.test(f.name)) || !chat) setSheet(null)
    } finally {
      setBusy(false)
    }
  }

  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files) }

  return (
    <Modal open={open} onClose={close} title="Import leads" wide>
      {imp.data ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl bg-emerald-50 p-3.5 ring-1 ring-emerald-200/70">
            <Check className="mt-0.5 size-5 shrink-0 text-emerald-600" />
            <div className="text-sm text-slate-700">
              <p className="font-medium text-slate-900">{imp.data.created} {imp.data.created === 1 ? 'lead' : 'leads'} created</p>
              <p className="mt-0.5 text-slate-600">
                {imp.data.merged > 0 && <>{imp.data.merged} merged into an existing open lead. </>}
                {bad.length > 0 && <>{bad.length} {bad.length === 1 ? 'row' : 'rows'} skipped. </>}
                They all landed on the entry stage of the selected pipeline.
              </p>
            </div>
          </div>
          {imp.data.failed.length > 0 && (
            <ul className="max-h-32 space-y-1 overflow-y-auto text-xs text-red-600">
              {imp.data.failed.map(f => <li key={f.row}>Row {f.row}: {f.error}</li>)}
            </ul>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={reset}>Import another</Button>
            <Button onClick={close}>Done</Button>
          </div>
        </div>
      ) : !rows ? (
        <div className="space-y-4">
          <label
            onDragOver={e => { e.preventDefault(); setOver(true) }}
            onDragLeave={() => setOver(false)}
            onDrop={drop}
            className={`flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed p-8 text-center transition-colors ${
              over ? 'border-slate-400 bg-slate-50' : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50/70'
            }`}
          >
            {busy
              ? <Loader2 className="size-6 animate-spin text-slate-400" />
              : <Upload className="size-6 text-slate-400" />}
            <span className="text-sm font-medium text-slate-700">{busy ? 'Reading the file…' : 'Drop an Excel, CSV or WhatsApp chat export here'}</span>
            <span className="text-xs text-slate-400">.xlsx, .xls, .csv, or a WhatsApp .zip / .txt (plus your contacts .vcf) — or click to choose</span>
            <input type="file" multiple accept=".xlsx,.xls,.csv,text/csv,.txt,text/plain,.zip,.vcf,text/vcard" className="hidden" onChange={e => { void read(e.target.files); e.target.value = '' }} />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => void downloadTemplate()}>
              <Download className="size-4 text-emerald-600" /> Download Excel template
            </Button>
            <span className="text-xs text-slate-500">Fill it in, then drop it above.</span>
          </div>

          {error && <p className="flex items-start gap-2 text-sm text-red-600"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {error}</p>}
          {contacts.size > 0 && <p className="text-xs text-emerald-700">{contacts.size} contacts loaded. Now drop the WhatsApp chat export.</p>}

          <p className="text-xs leading-relaxed text-slate-500">
            The first sheet is read and the header row is matched automatically. Recognised columns:{' '}
            <span className="text-slate-700">Name, Phone, Email, City, Project, Interest, Budget, Source, Notes, Date</span>. Only Phone is required.
            Budgets may be written as <span className="text-slate-700">2.5 Cr</span>, <span className="text-slate-700">85 L</span> or <span className="text-slate-700">2 – 3 Cr</span>.
            A Date column (e.g. <span className="text-slate-700">15/01/2025</span>, day first) sets when each lead came in; without one, leads are dated today.
          </p>
          <p className="text-xs leading-relaxed text-slate-500">
            WhatsApp: open the group, tap ⋮ → More → Export chat → Without media, then drop the file here.
            Every phone number in a property message becomes one lead, with its posts in the notes.
            Contacts saved in your phone show only as names in the export: add your contacts as a .vcf
            (Google Contacts → Export → vCard, or Contacts app → Share/Export) to import them too.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex min-w-0 items-center gap-2 text-sm text-slate-700">
              <FileSpreadsheet className="size-4 shrink-0 text-emerald-600" /> <span className="truncate font-medium">{name}</span>
            </span>
            <button type="button" onClick={reset} className="text-xs font-medium text-slate-500 underline hover:text-slate-900">Choose another</button>
            {(pipes?.length ?? 0) > 1 && (
              <Field label="" className="ml-auto">
                <select value={pid} onChange={e => setPipelineId(e.target.value)} className={inlineInputCls} aria-label="Import into pipeline">
                  {pipes?.map(p => <option key={p.id} value={p.id}>Into {p.name}</option>)}
                </select>
              </Field>
            )}
          </div>

          {chatNote && (
            <p className="text-xs text-slate-500">
              {chatNote}{' '}
              {skipped > 0 && (
                <label className="cursor-pointer font-medium text-slate-700 underline hover:text-slate-900">
                  {busy ? 'Reading contacts…' : 'Add contacts file (.vcf) to include them'}
                  <input type="file" multiple accept=".vcf,text/vcard" className="hidden" onChange={e => { void read(e.target.files); e.target.value = '' }} />
                </label>
              )}
            </p>
          )}
          {error && <p className="flex items-start gap-2 text-sm text-red-600"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {error}</p>}
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span className="font-medium text-slate-900">{valid.length} ready</span>
            {bad.length > 0 && <span className="text-amber-700">{bad.length} will be skipped</span>}
            <span className="text-slate-400">
              Matched: {COLUMNS.filter(([f]) => found[f]).map(([, l]) => l).join(', ') || 'nothing'}
            </span>
          </div>

          <div className="max-h-64 overflow-auto rounded-xl ring-1 ring-slate-200">
            <table className={T.table}>
              <thead className={T.head}>
                <tr>
                  <th className={T.th}>Row</th>
                  <th className={T.th}>Name</th>
                  <th className={T.th}>Phone</th>
                  <th className={`${T.th} hidden sm:table-cell`}>Budget</th>
                  <th className={`${T.th} hidden sm:table-cell`}>Source</th>
                  {found.created_at && <th className={`${T.th} hidden sm:table-cell`}>Date</th>}
                </tr>
              </thead>
              <tbody className={T.body}>
                {rows.slice(0, PREVIEW).map(r => (
                  <tr key={r.row} className={r.error ? 'bg-red-50/50' : undefined}>
                    <td className={`${T.td} text-slate-400 tabular-nums`}>{r.row}</td>
                    <td className={`${T.td} font-medium text-slate-800`}>{r.name || <span className="text-slate-400">—</span>}</td>
                    <td className={T.td}>
                      {r.error
                        ? <span className="text-red-600">{r.phone || '—'} — {r.error}</span>
                        : <span className="text-slate-600 tabular-nums">{r.phone}</span>}
                    </td>
                    <td className={`${T.td} hidden whitespace-nowrap text-slate-600 sm:table-cell`}>{r.input ? budget(r.input.budget_min ?? null, r.input.budget_max ?? null) : '—'}</td>
                    <td className={`${T.td} hidden text-slate-600 sm:table-cell`}>{r.input ? SOURCE_LABEL[r.input.source] : '—'}</td>
                    {found.created_at && (
                      <td className={`${T.td} hidden whitespace-nowrap text-slate-600 sm:table-cell`}>
                        {r.input?.created_at ? new Date(r.input.created_at).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : r.input ? 'Today' : '—'}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length > PREVIEW && <p className="px-4 py-2 text-xs text-slate-400">…and {rows.length - PREVIEW} more rows</p>}
          </div>

          <ErrorText error={imp.error} />

          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" onClick={close}>Cancel</Button>
            {/* Imported leads land with the owner; the team only sees them once assigned (Leads → Assign).
                A rep importing their own sheet keeps those leads. */}
            <Button
              disabled={!valid.length || imp.isPending}
              onClick={() => imp.mutate(valid.map(r => ({ ...r.input!, assigned_to: isManager(user) ? null : user.id })))}
            >
              {imp.isPending ? <><Loader2 className="size-4 animate-spin" /> Importing…</> : <>Import {valid.length} {valid.length === 1 ? 'lead' : 'leads'}</>}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
