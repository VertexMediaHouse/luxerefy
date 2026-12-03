import type { DocFolder, GoalMetric, GoalPeriod, LeadSource, LeadSourceRow, LeadType, PropertyCategory, PropertySegment, PropertyStatus, Role, TaskKind, TicketPriority, TicketStatus, Tone } from './types'

// Lead stages are no longer constants - they are rows a manager can edit. See ./stages.ts.
export type { Tone }

/**
 * Live map of every lead source, in the manager's order. Starts as the built-ins (so node checks and
 * anon pages work), then db.ts refills it from the lead_sources table on every refresh.
 */
export const SOURCE_LABEL: Record<LeadSource, string> = {
  '99acres': '99acres', magic_bricks: 'Magic Bricks', social_media: 'Social media', website: 'Website', property_page: 'Property page', print_ad: 'Print Ad', jbn: 'JBN',
  referral: 'Referral', walk_in: 'Walk-in', sales_form: 'Sales form', other: 'Other',
}
/** Built-in ids are sent by webhooks and forms, so they can be renamed or hidden but never deleted. */
export const BUILTIN_SOURCES = new Set(Object.keys(SOURCE_LABEL))
/** Hidden sources still label old leads and stay filterable; they only leave the new-lead picker. */
export const HIDDEN_SOURCES = new Set<LeadSource>()
export const pickableSources = () => Object.entries(SOURCE_LABEL).filter(([v]) => !HIDDEN_SOURCES.has(v))

/** Called by db.ts after lead_sources loads. Empty (anon, or table not migrated yet) keeps what's there. */
export function syncSources(rows: LeadSourceRow[]) {
  if (!rows.length) return
  for (const k of Object.keys(SOURCE_LABEL)) delete SOURCE_LABEL[k]
  HIDDEN_SOURCES.clear()
  for (const r of [...rows].sort((a, b) => a.position - b.position)) {
    SOURCE_LABEL[r.id] = r.label
    if (!r.active) HIDDEN_SOURCES.add(r.id)
  }
}
export const LEAD_TYPE_LABEL: Record<LeadType, string> = {
  apartment: 'Apartment', bungalow: 'Bungalow', villa: 'Villa', weekend_apartment: 'Weekend Apartment', weekend_villa: 'Weekend Villa',
}
export const LEAD_TYPES: LeadType[] = ['apartment', 'bungalow', 'villa', 'weekend_apartment', 'weekend_villa']
/** The three cuts the dashboard offers. `mine` is derived, not a source — see addedByMe in rules.ts. */
export const LEAD_CUTS = [
  { value: '', label: 'All leads' },
  { value: '99acres', label: '99acres' },
  { value: 'social_media', label: 'Social media' },
  { value: 'mine', label: 'Added by me' },
] as const
export type LeadCut = (typeof LEAD_CUTS)[number]['value']

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', manager: 'Manager', sales: 'Sales Rep' }

export const TASK_PRIORITY_LABEL: Record<string, string> = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' }
export const TASK_PRIORITY_TONE: Record<string, Tone> = { low: 'slate', normal: 'blue', high: 'amber', urgent: 'red' }

export const PROPERTY_STATUS_LABEL: Record<PropertyStatus, string> = { available: 'Available', reserved: 'Reserved', sold: 'Sold', off_market: 'Off market' }
export const PROPERTY_STATUS_TONE: Record<PropertyStatus, Tone> = { available: 'green', reserved: 'amber', sold: 'slate', off_market: 'slate' }

export const SEGMENT_LABEL: Record<PropertySegment, string> = { residential: 'Residential', commercial: 'Commercial' }
export const SEGMENTS: PropertySegment[] = ['residential', 'commercial']
export const CATEGORY_LABEL: Record<PropertyCategory, string> = {
  apartment: 'Apartments', plot: 'Plots', bungalow: 'Bungalows', weekend_villa: 'Weekend villas', weekend_plot: 'Weekend plots',
}
export const CATEGORIES: PropertyCategory[] = ['apartment', 'plot', 'bungalow', 'weekend_villa', 'weekend_plot']

export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = { pending: 'Pending', in_progress: 'In progress', resolved: 'Resolved' }
export const TICKET_STATUS_TONE: Record<TicketStatus, Tone> = { pending: 'amber', in_progress: 'blue', resolved: 'green' }
export const PRIORITY_LABEL: Record<TicketPriority, string> = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' }
export const PRIORITY_TONE: Record<TicketPriority, Tone> = { low: 'slate', normal: 'blue', high: 'amber', urgent: 'red' }

export const TASK_KIND_LABEL: Record<TaskKind, string> = { call: 'Call', text: 'Text', follow_up: 'Follow-up', site_visit: 'Site visit', meeting: 'Meeting', other: 'Other' }
export const TASK_KIND_TONE: Record<TaskKind, Tone> = { call: 'blue', text: 'violet', follow_up: 'blue', site_visit: 'green', meeting: 'violet', other: 'slate' }
/** Kinds that occupy a time slot and so need an end time (calendar + double-booking guard). */
export const TIMED_KINDS: TaskKind[] = ['site_visit', 'meeting']
/** Offered in the lead's "what next" picker, in the order they usually happen. */
export const NEXT_ACTIONS: TaskKind[] = ['call', 'text', 'meeting', 'site_visit']

export const GOAL_PERIOD_LABEL: Record<GoalPeriod, string> = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }
export const GOAL_PERIODS: GoalPeriod[] = ['weekly', 'monthly', 'yearly']
export const GOAL_METRIC_LABEL: Record<GoalMetric, string> = { potential_visits: 'Potential visits', site_visits: 'Site visits done', builder_meetings: 'Potential meetings with builders', revenue: 'Revenue booked' }
export const GOAL_METRICS: GoalMetric[] = ['potential_visits', 'site_visits', 'builder_meetings', 'revenue']

export const DOC_FOLDERS: DocFolder[] = ['Company Brochures', 'General Documents', 'Agreements', 'KYC', 'Other']
