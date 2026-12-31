// The property map: a clustered MapLibre map with a filter panel. One explorer, two pages:
// staff (/properties/map, every listing, links to the edit form) and public (/map, is_public only,
// links to /p/:slug, embeddable on the client's website with ?embed=1). Lazy-loaded from App and
// the property form, so maplibre (~1 MB) only downloads when a map is opened.
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link, useSearchParams } from 'react-router'
import { GeoJSONSource, LngLatBounds, Map as MapLibre, Marker, NavigationControl, setWorkerUrl, type ExpressionSpecification, type LngLatBoundsLike, type RasterSourceSpecification } from 'maplibre-gl'
import type { FeatureCollection, Point } from 'geojson'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { Check, Code2, ExternalLink, ImageOff, Locate, Map as MapIcon, MapPinOff, X } from 'lucide-react'
import { Badge, Button, buttonCls, Loading, PageHeader, SearchBox, TONE_HEX } from '../../components/ui'
import { Brand } from '../../components/Layout'
import { CATEGORIES, CATEGORY_LABEL, PROPERTY_STATUS_LABEL, PROPERTY_STATUS_TONE } from '../../lib/labels'
import { askingPrice, inr, propertyFacts } from '../../lib/format'
import type { Property, PropertyCategory } from '../../lib/types'
import { useProperties } from './api'
import { bhks, DEFAULT_CENTER } from './geo'

setWorkerUrl(workerUrl)

// OpenFreeMap: free vector tiles, no key, no usage cap. Positron's quiet greys sit on the CRM's slate
// canvas and let the pins carry the colour, on the property map and the form's pin picker alike.
const BROWSE = 'https://tiles.openfreemap.org/styles/positron'
// ponytail: Esri World Imagery, free and keyless with attribution; for heavy commercial traffic Esri wants an
// ArcGIS account, swap the URL for a keyed provider (MapTiler, Mapbox) then.
const SATELLITE: RasterSourceSpecification = {
  type: 'raster', tileSize: 256, maxzoom: 19,
  tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
  attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
}

/** Map / Satellite switch. The imagery layer is added on first use, so no tiles load for people who never flip it. */
function useSatellite(map: RefObject<MapLibre | null>) {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const m = map.current
    if (!m) return
    const apply = () => {
      if (!m.getLayer('satellite')) {
        m.addSource('satellite', SATELLITE)
        // Under the base map's labels, so street and area names stay readable on the imagery.
        m.addLayer({ id: 'satellite', type: 'raster', source: 'satellite' }, m.getStyle().layers.find(l => l.type === 'symbol')?.id)
      }
      m.setLayoutProperty('satellite', 'visibility', on ? 'visible' : 'none')
    }
    if (m.isStyleLoaded()) apply()
    else { m.once('load', apply); return () => { m.off('load', apply) } }
  }, [on])
  return [on, setOn] as const
}

function SatelliteToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div role="group" aria-label="Map style" className="absolute top-2.5 left-2.5 z-10 inline-flex gap-0.5 rounded-lg bg-white p-0.5 shadow-[0_0_0_2px_rgb(0_0_0/0.1)]">
      {([false, true] as const).map(v => (
        <button key={String(v)} type="button" aria-pressed={on === v} onClick={() => onChange(v)} className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 ${on === v ? 'bg-ink text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}>
          {v ? 'Satellite' : 'Map'}
        </button>
      ))}
    </div>
  )
}
const INK = '#0e1420' // --color-ink
// Pins use the same status colours as the property badges: available green, reserved sky, sold grey.
const statusColor = ['match', ['get', 'status'],
  ...Object.entries(PROPERTY_STATUS_TONE).flatMap(([s, t]) => [s, TONE_HEX[t]]), TONE_HEX.slate] as unknown as ExpressionSpecification

type Pinned = Property & { lat: number; lng: number }
const pinned = (p: Property): p is Pinned => p.lat != null && p.lng != null

// ───────────────────────────── filters ─────────────────────────────

type Range = [number, number]
interface Filters {
  q: string; category: PropertyCategory | 'all'; beds: number[]; price: Range; area: Range
  amenities: string[]; ready: boolean; showSold: boolean
}

const BEDS = [1, 2, 3, 4, 5]
const isReady = (p: Property) => [p.specs['Availability'], p.specs['Possession']].some(v => /ready/i.test(v ?? ''))
/** A slider left at both ends filters nothing, so "price on request" listings stay in. */
const inRange = (v: number, [lo, hi]: Range, max: number) => (lo <= 0 && hi >= max) || (v > 0 && v >= lo && v <= hi)

function applyFilters(list: Property[], f: Filters, max: { price: number; area: number }, publicView: boolean) {
  const needle = f.q.trim().toLowerCase()
  // Buyers only ever see what is on offer; staff can opt in to sold and off-market stock.
  const onOffer = (p: Property) => p.status === 'available' || p.status === 'reserved'
  return list.filter(p =>
    (onOffer(p) || (!publicView && f.showSold)) &&
    (f.category === 'all' || p.category === f.category) &&
    (!needle || [p.title, p.project, p.locality, p.city, p.config].some(v => v.toLowerCase().includes(needle))) &&
    (!f.beds.length || bhks(p.config).some(n => f.beds.includes(Math.min(n, 5)))) &&
    inRange(p.price, f.price, max.price) &&
    inRange(p.area_sqft, f.area, max.area) &&
    f.amenities.every(a => p.amenities.includes(a)) &&
    (!f.ready || isReady(p)),
  )
}

/** Two native range inputs stacked on one track: keyboard and screen readers work as normal. */
function DualRange({ label, value, max, step, format, onChange }: { label: string; value: Range; max: number; step: number; format: (n: number) => string; onChange: (r: Range) => void }) {
  const [lo, hi] = value
  const thumb = 'pointer-events-none absolute inset-0 h-5 w-full appearance-none bg-transparent focus-visible:outline-none [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:bg-blue-600 [&::-webkit-slider-thumb]:shadow-[0_1px_3px_rgb(8_18_40/0.3)] focus-visible:[&::-webkit-slider-thumb]:ring-4 focus-visible:[&::-webkit-slider-thumb]:ring-blue-200 [&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:cursor-pointer [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-white [&::-moz-range-thumb]:bg-blue-600 [&::-moz-range-thumb]:shadow-[0_1px_3px_rgb(8_18_40/0.3)]'
  const pct = (n: number) => (max ? (n / max) * 100 : 0)
  return (
    <div>
      <div className="mb-1.5 flex justify-between text-xs">
        <span className="font-medium text-slate-600">{label}</span>
        <span className="text-slate-500 tabular-nums">{lo <= 0 && hi >= max ? 'Any' : `${format(lo)} – ${hi >= max ? 'Any' : format(hi)}`}</span>
      </div>
      <div className="relative h-5">
        <div className="absolute top-1/2 h-1 w-full -translate-y-1/2 rounded bg-slate-200" />
        <div className="absolute top-1/2 h-1 -translate-y-1/2 rounded bg-blue-600" style={{ left: `${pct(lo)}%`, right: `${100 - pct(hi)}%` }} />
        <input type="range" aria-label={`Minimum ${label}`} min={0} max={max} step={step} value={lo} onChange={e => onChange([Math.min(+e.target.value, hi), hi])} className={thumb} />
        <input type="range" aria-label={`Maximum ${label}`} min={0} max={max} step={step} value={hi} onChange={e => onChange([lo, Math.max(+e.target.value, lo)])} className={thumb} />
      </div>
    </div>
  )
}

const chip = (on: boolean) => `rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600 ${
  on ? 'border-blue-200 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'}`
const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <div><p className="mb-1.5 text-xs font-medium text-slate-600">{title}</p>{children}</div>
)

// ───────────────────────────── map canvas ─────────────────────────────

const toGeoJSON = (list: Pinned[]): FeatureCollection => ({
  type: 'FeatureCollection',
  features: list.map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: { id: p.id, status: p.status } })),
})

function boundsOf(list: Pinned[]): LngLatBoundsLike | null {
  if (!list.length) return null
  const b = new LngLatBounds()
  list.forEach(p => b.extend([p.lng, p.lat]))
  return b
}

function MapCanvas({ items, selected, onSelect, onView }: { items: Pinned[]; selected: Pinned | null; onSelect: (id: string | null) => void; onView: (b: LngLatBounds) => void }) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MapLibre | null>(null)
  // Latest props for the map's event handlers, which are bound once.
  const live = useRef({ items, onSelect, onView, fitted: false })
  live.current = { ...live.current, items, onSelect, onView }
  const [satellite, setSatellite] = useSatellite(map)

  const fit = (list: Pinned[], animate = true) => {
    const b = boundsOf(list)
    if (b && map.current) map.current.fitBounds(b, { padding: 60, maxZoom: 15, animate })
  }

  useEffect(() => {
    const m = new MapLibre({ container: el.current!, style: BROWSE, center: DEFAULT_CENTER, zoom: 11, attributionControl: { compact: true } })
    map.current = m
    m.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    m.on('load', () => {
      m.addSource('p', { type: 'geojson', data: toGeoJSON(live.current.items), cluster: true, clusterRadius: 42, clusterMaxZoom: 14 })
      const cluster: ExpressionSpecification = ['has', 'point_count']
      const single: ExpressionSpecification = ['!', ['has', 'point_count']]
      // Clusters in ink, like the primary buttons: neutral, so they never read as a status.
      m.addLayer({ id: 'cluster-halo', type: 'circle', source: 'p', filter: cluster, paint: { 'circle-color': INK, 'circle-opacity': 0.12, 'circle-radius': ['step', ['get', 'point_count'], 19, 10, 24, 50, 30] } })
      m.addLayer({ id: 'cluster', type: 'circle', source: 'p', filter: cluster, paint: { 'circle-color': INK, 'circle-radius': ['step', ['get', 'point_count'], 13, 10, 17, 50, 22], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } })
      m.addLayer({ id: 'cluster-count', type: 'symbol', source: 'p', filter: cluster, layout: { 'text-field': '{point_count_abbreviated}', 'text-font': ['Noto Sans Bold'], 'text-size': 12 }, paint: { 'text-color': '#fff' } })
      m.addLayer({ id: 'pt', type: 'circle', source: 'p', filter: single, paint: { 'circle-color': statusColor, 'circle-radius': 7, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5 } })
      m.addLayer({ id: 'pt-selected', type: 'circle', source: 'p', filter: ['==', ['get', 'id'], ''], paint: { 'circle-color': 'transparent', 'circle-radius': 12, 'circle-stroke-color': INK, 'circle-stroke-width': 2.5 } })

      m.on('click', 'cluster', async e => {
        const f = e.features?.[0]
        if (!f) return
        const zoom = await (m.getSource('p') as GeoJSONSource).getClusterExpansionZoom(f.properties.cluster_id)
        m.easeTo({ center: (f.geometry as Point).coordinates as [number, number], zoom })
      })
      m.on('click', 'pt', e => { const id = e.features?.[0]?.properties.id; if (id) live.current.onSelect(id) })
      m.on('click', e => { if (!m.queryRenderedFeatures(e.point, { layers: ['pt', 'cluster'] }).length) live.current.onSelect(null) })
      for (const layer of ['pt', 'cluster']) {
        m.on('mouseenter', layer, () => { m.getCanvas().style.cursor = 'pointer' })
        m.on('mouseleave', layer, () => { m.getCanvas().style.cursor = '' })
      }
      if (live.current.items.length) { fit(live.current.items, false); live.current.fitted = true }
      live.current.onView(m.getBounds())
    })
    m.on('moveend', () => live.current.onView(m.getBounds()))
    return () => { m.remove(); map.current = null }
  }, [])

  // New filter result: swap the data in place, so the camera stays where the user left it.
  useEffect(() => {
    const m = map.current
    const src = m?.getSource('p') as GeoJSONSource | undefined
    if (!m || !src) return
    src.setData(toGeoJSON(items))
    // The rows usually land after the map does: frame them once, the first time they arrive.
    if (!live.current.fitted && items.length) { fit(items); live.current.fitted = true }
    onView(m.getBounds())
  }, [items])

  useEffect(() => {
    const m = map.current
    if (!m?.getLayer('pt-selected')) return
    m.setFilter('pt-selected', ['==', ['get', 'id'], selected?.id ?? ''])
    // Past clusterMaxZoom (14) so the pick is its own dot, not hidden inside a cluster.
    if (selected) m.easeTo({ center: [selected.lng, selected.lat], zoom: Math.max(m.getZoom(), 15) })
  }, [selected])

  return (
    <>
      {/* Not absolute: maplibre.css forces position:relative on its container. */}
      <div ref={el} className="size-full" />
      <SatelliteToggle on={satellite} onChange={setSatellite} />
      <button type="button" onClick={() => fit(items)} disabled={!items.length} title="Show all results" aria-label="Show all results" className="absolute top-[86px] right-2.5 flex size-[29px] items-center justify-center rounded bg-white text-slate-700 shadow-[0_0_0_2px_rgb(0_0_0/0.1)] hover:bg-slate-50 disabled:opacity-40">
        <Locate className="size-4" />
      </button>
    </>
  )
}

// ───────────────────────────── explorer ─────────────────────────────

function PropertyLink({ p, publicView, className, children }: { p: Property; publicView: boolean; className: string; children: ReactNode }) {
  return publicView
    ? <a href={`/p/${p.slug}`} target="_blank" rel="noreferrer" className={className}>{children}</a>
    : <Link to={`/properties/${p.id}`} className={className}>{children}</Link>
}

function Thumb({ p, className }: { p: Property; className: string }) {
  return p.images[0]
    ? <img src={p.images[0]} alt="" loading="lazy" className={`object-cover ${className}`} />
    : <div className={`flex items-center justify-center bg-slate-100 text-slate-400 ${className}`}><ImageOff className="size-4" /></div>
}

const roundUp = (n: number, to: number) => Math.max(to, Math.ceil(n / to) * to)

export function PropertyExplorer({ properties, publicView }: { properties: Property[]; publicView: boolean }) {
  const max = useMemo(() => ({
    price: roundUp(Math.max(0, ...properties.map(p => p.price)), 1e6),
    area: roundUp(Math.max(0, ...properties.map(p => p.area_sqft)), 100),
  }), [properties])
  const topAmenities = useMemo(() => {
    const count = new Map<string, number>()
    properties.forEach(p => p.amenities.forEach(a => count.set(a, (count.get(a) ?? 0) + 1)))
    return [...count].sort((a, b) => b[1] - a[1]).map(([a]) => a)
  }, [properties])

  const blank: Filters = { q: '', category: 'all', beds: [], price: [0, max.price], area: [0, max.area], amenities: [], ready: false, showSold: false }
  const [f, setF] = useState<Filters>(blank)
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setF(s => ({ ...s, [k]: v }))
  // A slider still at the old top must follow the top up when bigger listings arrive.
  useEffect(() => setF(s => ({ ...s, price: [s.price[0], max.price], area: [s.area[0], max.area] })), [max.price, max.area])

  const [moreAmenities, setMoreAmenities] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [view, setView] = useState<LngLatBounds | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)

  const matches = useMemo(() => applyFilters(properties, f, max, publicView), [properties, f, max, publicView])
  const onMap = useMemo(() => matches.filter(pinned), [matches])
  const inView = view ? onMap.filter(p => view.contains([p.lng, p.lat])) : onMap
  const selected = onMap.find(p => p.id === selectedId) ?? null
  const unpinned = publicView ? [] : properties.filter(p => !pinned(p))
  const active = JSON.stringify(f) !== JSON.stringify(blank)

  const filters = (
    <div className="space-y-5">
      <SearchBox value={f.q} onChange={v => set('q', v)} placeholder="Search project, locality, BHK" label="Search properties" className="block" />
      <Group title="Type">
        <div className="flex flex-wrap gap-1.5">
          {(['all', ...CATEGORIES] as const).map(c => (
            <button key={c} type="button" onClick={() => set('category', c)} className={chip(f.category === c)}>{c === 'all' ? 'All' : CATEGORY_LABEL[c]}</button>
          ))}
        </div>
      </Group>
      <Group title="BHK">
        <div className="flex gap-1.5">
          {BEDS.map(n => (
            <button key={n} type="button" aria-pressed={f.beds.includes(n)} onClick={() => set('beds', f.beds.includes(n) ? f.beds.filter(b => b !== n) : [...f.beds, n])} className={`${chip(f.beds.includes(n))} min-w-9`}>{n === 5 ? '5+' : n}</button>
          ))}
        </div>
      </Group>
      <DualRange label="Budget" value={f.price} max={max.price} step={max.price / 200} format={inr} onChange={r => set('price', r)} />
      <DualRange label="Size (sq ft)" value={f.area} max={max.area} step={Math.max(10, Math.round(max.area / 200))} format={n => Math.round(n).toLocaleString('en-IN')} onChange={r => set('area', r)} />
      {topAmenities.length > 0 && (
        <Group title="Amenities">
          <div className="flex flex-wrap gap-1.5">
            {(moreAmenities ? topAmenities : topAmenities.slice(0, 8)).map(a => (
              <button key={a} type="button" aria-pressed={f.amenities.includes(a)} onClick={() => set('amenities', f.amenities.includes(a) ? f.amenities.filter(x => x !== a) : [...f.amenities, a])} className={chip(f.amenities.includes(a))}>{a}</button>
            ))}
            {topAmenities.length > 8 && <button type="button" onClick={() => setMoreAmenities(v => !v)} className="px-1 text-xs font-medium text-blue-600 hover:text-blue-700">{moreAmenities ? 'Less' : `More (${topAmenities.length - 8})`}</button>}
          </div>
        </Group>
      )}
      <div className="space-y-2 text-sm text-slate-700">
        <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={f.ready} onChange={e => set('ready', e.target.checked)} className="size-4 rounded accent-blue-600" /> Ready to move</label>
        {!publicView && <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={f.showSold} onChange={e => set('showSold', e.target.checked)} className="size-4 rounded accent-blue-600" /> Include sold & off market</label>}
      </div>
      {active && <button type="button" onClick={() => setF(blank)} className="text-xs font-medium text-blue-600 hover:text-blue-700 hover:underline">Clear all filters</button>}
    </div>
  )

  return (
    <div className="flex h-full flex-col overflow-hidden bg-white text-slate-700 md:flex-row">
      <aside className={`${panelOpen ? 'max-h-[60%]' : 'max-h-14'} shrink-0 overflow-y-auto border-b border-slate-200 md:max-h-none md:w-80 md:border-r md:border-b-0`}>
        <button type="button" onClick={() => setPanelOpen(o => !o)} aria-expanded={panelOpen} className="flex w-full items-center gap-2 px-4 py-4 text-sm font-medium text-slate-900 md:hidden">
          Filters {active && <span className="rounded bg-blue-50 px-1.5 text-[11px] font-medium text-blue-700">On</span>}
          <span className="ml-auto text-xs text-slate-500">{panelOpen ? 'Hide' : 'Show'}</span>
        </button>
        <div className={`${panelOpen ? 'block' : 'hidden'} space-y-5 px-4 pb-6 md:block md:pt-4`}>
          {filters}
          <div className="border-t border-slate-100 pt-4">
            <p className="mb-2 text-xs text-slate-500"><strong className="text-base font-semibold text-slate-900 tabular-nums">{inView.length}</strong> in view · {onMap.length} match{onMap.length === 1 ? '' : 'es'}</p>
            <ul className="space-y-1">
              {inView.slice(0, 100).map(p => (
                <li key={p.id}>
                  <button type="button" onClick={() => setSelectedId(p.id)} className={`flex w-full items-center gap-3 rounded-lg p-1.5 text-left transition-colors ${p.id === selectedId ? 'bg-blue-50 ring-1 ring-blue-200' : 'hover:bg-slate-50'}`}>
                    <Thumb p={p} className="size-11 shrink-0 rounded-md" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-slate-900">{p.title}</span>
                      <span className="block truncate text-xs text-slate-500">{[askingPrice(p.price), propertyFacts({ ...p, area_sqft: 0 })].filter(Boolean).join(' · ')}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {!onMap.length && <p className="text-xs text-slate-400">No listings match. Loosen a filter.</p>}
          </div>
          {unpinned.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <p className="flex items-center gap-1.5 font-medium text-slate-700"><MapPinOff className="size-3.5" /> {unpinned.length} listing{unpinned.length === 1 ? ' has' : 's have'} no map pin</p>
              <ul className="mt-1.5 space-y-1">
                {unpinned.slice(0, 6).map(p => <li key={p.id}><Link to={`/properties/${p.id}`} className="text-blue-600 hover:text-blue-700 hover:underline">{p.title}</Link></li>)}
              </ul>
              {unpinned.length > 6 && <p className="mt-1 text-slate-400">and {unpinned.length - 6} more</p>}
            </div>
          )}
        </div>
      </aside>

      <div className="relative min-h-0 flex-1">
        <MapCanvas items={onMap} selected={selected} onSelect={setSelectedId} onView={setView} />
        {selected && (
          <div className="absolute bottom-4 left-4 w-[min(20rem,calc(100%-2rem))] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-pop">
            <button type="button" onClick={() => setSelectedId(null)} aria-label="Close" className="absolute top-2 right-2 z-10 rounded-full bg-white/90 p-1 text-slate-600 shadow-soft hover:bg-white hover:text-slate-900"><X className="size-3.5" /></button>
            <Thumb p={selected} className="aspect-[16/9] w-full" />
            <div className="space-y-1.5 p-3.5">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="truncate text-sm font-semibold text-slate-900">{selected.title}</h3>
                <span className="shrink-0 text-sm font-semibold text-slate-900 tabular-nums">{askingPrice(selected.price)}</span>
              </div>
              <p className="truncate text-xs text-slate-500">{propertyFacts(selected)}</p>
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Badge tone={PROPERTY_STATUS_TONE[selected.status]}>{PROPERTY_STATUS_LABEL[selected.status]}</Badge>
                {CATEGORY_LABEL[selected.category]}
              </div>
              <PropertyLink p={selected} publicView={publicView} className={`${buttonCls('primary')} mt-2 w-full`}>
                {publicView ? <>View property <ExternalLink className="size-3.5" /></> : 'Open listing'}
              </PropertyLink>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ───────────────────────────── pages ─────────────────────────────

const embedCode = () => `<iframe src="${location.origin}/map?embed=1" width="100%" height="680" style="border:0;border-radius:12px" loading="lazy" title="Property map"></iframe>`

export function PropertyMapPage() {
  const { data } = useProperties()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(embedCode()) } catch { prompt('Copy this embed code:', embedCode()); return }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  if (!data) return <Loading />
  return (
    <>
      <PageHeader
        back={{ to: '/properties', label: 'Properties' }}
        title="Property map"
        subtitle="Every listing with a pin. The public map shows only listings marked Public."
        actions={<>
          <Button variant="secondary" onClick={copy}>{copied ? <Check className="size-4 text-emerald-600" /> : <Code2 className="size-4 text-slate-500" />} {copied ? 'Copied' : 'Copy embed code'}</Button>
          <a href="/map" target="_blank" rel="noreferrer" className={buttonCls('secondary')}><ExternalLink className="size-4 text-slate-500" /> Public map</a>
        </>}
      />
      <div className="h-[calc(100dvh-12rem)] min-h-[560px] overflow-hidden rounded-xl ring-1 ring-slate-200">
        <PropertyExplorer properties={data} publicView={false} />
      </div>
    </>
  )
}

/** /map: public listings only. ?embed=1 drops the header for an <iframe> on the client's site. */
export function PublicMapPage() {
  const { data } = useProperties()
  const [params] = useSearchParams()
  const embed = params.has('embed')
  // RLS already narrows an anon visitor to public rows; this keeps a signed-in staff member's view honest too.
  const listings = useMemo(() => data?.filter(p => p.is_public) ?? null, [data])
  return (
    <div className="flex h-dvh flex-col bg-white">
      {!embed && (
        <header className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <Brand />
          <span className="flex items-center gap-1.5 text-sm font-medium text-slate-600"><MapIcon className="size-4" /> Find a home on the map</span>
        </header>
      )}
      <div className="min-h-0 flex-1">{listings ? <PropertyExplorer properties={listings} publicView /> : <Loading />}</div>
    </div>
  )
}

// ───────────────────────────── pin picker (property form) ─────────────────────────────

export function PinPicker({ value, onChange }: { value: { lat: number; lng: number } | null; onChange: (v: { lat: number; lng: number }) => void }) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MapLibre | null>(null)
  const marker = useRef<Marker | null>(null)
  const change = useRef(onChange)
  change.current = onChange
  const [satellite, setSatellite] = useSatellite(map)

  useEffect(() => {
    const m = new MapLibre({ container: el.current!, style: BROWSE, center: value ? [value.lng, value.lat] : DEFAULT_CENTER, zoom: value ? 15 : 11, attributionControl: { compact: true } })
    m.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    m.on('click', e => change.current({ lat: +e.lngLat.lat.toFixed(6), lng: +e.lngLat.lng.toFixed(6) }))
    map.current = m
    return () => { m.remove(); map.current = null; marker.current = null }
  }, [])

  // Follow the value (map click, drag, or a pasted link): one marker, created on first pin.
  useEffect(() => {
    const m = map.current
    if (!m) return
    if (!value) { marker.current?.remove(); marker.current = null; return }
    if (!marker.current) {
      marker.current = new Marker({ draggable: true, color: '#2563eb' }).setLngLat([value.lng, value.lat]).addTo(m)
      marker.current.on('dragend', () => { const p = marker.current!.getLngLat(); change.current({ lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6) }) })
    } else marker.current.setLngLat([value.lng, value.lat])
    if (!m.getBounds().contains([value.lng, value.lat])) m.easeTo({ center: [value.lng, value.lat], zoom: Math.max(m.getZoom(), 15) })
  }, [value?.lat, value?.lng])

  return (
    <div className="relative h-72 overflow-hidden rounded-lg ring-1 ring-slate-200">
      <div ref={el} className="size-full" />
      <SatelliteToggle on={satellite} onChange={setSatellite} />
    </div>
  )
}
