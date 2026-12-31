// Real Supabase Auth. The signed-in user is their `profiles` row, which the on_auth_user_created
// trigger creates on sign-up (the first account becomes the owner).
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'react-router'
import { supabase } from './supabase'
import { db, refresh } from './db'
import { isManager } from './rules'
import { Loading } from '../components/ui'
import type { Profile } from './types'

interface Ctx {
  user: Profile | null
  actualUser: Profile | null
  isImpersonating: boolean
  startImpersonating: (target: Partial<Profile> & { id: string }) => void
  stopImpersonating: () => void
  /** Signed in but no active profile row (deactivated). */
  blocked: boolean
  /** The last load from Supabase failed, so `blocked` may only mean the profile never arrived. */
  loadFailed: boolean
  mustChangePassword: boolean
  changePassword: (newPassword: string) => Promise<string | null>
  signIn: (email: string, password: string) => Promise<string | null>
  signOut: () => void
}
const SessionCtx = createContext<Ctx | null>(null)
const IMPERSONATE_KEY = 'luxerefy_impersonated_user'

export const useProfiles = () =>
  useQuery({ queryKey: ['profiles'], queryFn: () => Promise.resolve(db.profiles), initialData: () => db.profiles })

/** Minimum gap between focus re-pulls. */
const FOCUS_REFRESH_MS = 5 * 60_000

export function SessionProvider({ children }: { children: ReactNode }) {
  const [userId, setUserId] = useState<string | null>(null)
  // Only the id is stored; the profile is looked up fresh, and only a manager may impersonate.
  const [impersonatedId, setImpersonatedId] = useState<string | null>(() => {
    try { return sessionStorage.getItem(IMPERSONATE_KEY) } catch { return null }
  })
  // The mirror has to be filled before the first render: the public pages and stages.ts read `db`
  // synchronously, with no hook to suspend on.
  const [ready, setReady] = useState(false)
  const [profiles, setProfiles] = useState<Profile[]>(db.profiles)
  const [loadFailed, setLoadFailed] = useState(false)
  const qc = useQueryClient()

  useEffect(() => {
    let live = true
    // Syncs overlap (boot check, sign-in, sign-out). The last one started wins, not the last to finish:
    // otherwise a slow load for a revoked session can land after the sign-out and log it back in.
    let gen = 0
    let current: string | null = null
    const sync = async (id: string | null) => {
      const mine = ++gen
      current = id
      // A failed refresh (project unreachable) must not leave the app stuck on a blank screen.
      const failed = await refresh().then(() => false, e => (console.error('Supabase load failed:', e), true))
      if (!live || mine !== gen) return
      setLoadFailed(failed)
      setProfiles([...db.profiles])
      setUserId(id)
      if (!id) clearImpersonation()

      setReady(true)
    }
    supabase.auth.getSession().then(({ data, error }) => {
      if (error) return void supabase.auth.signOut({ scope: 'local' }).catch(() => {}).then(() => sync(null))
      const id = data.session?.user.id ?? null
      void sync(id)
      // getSession() trusts the saved token. Ask the server once whether the session is still alive:
      // a revoked one (signed out elsewhere, password changed, user deleted) must land on the login
      // screen, not half-work with data reads passing and the admin API refusing it.
      // In parallel with the load, not before it (that cost a round trip on every boot): the sign-out
      // fires onAuthStateChange, whose sync(null) starts later and so wins over the load above.
      if (id) void supabase.auth.getUser().then(r => {
        if (r.error?.name === 'AuthSessionMissingError') return supabase.auth.signOut({ scope: 'local' })
      }).catch(() => {})
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      const id = session?.user.id ?? null
      // INITIAL_SESSION is the getSession() check above. TOKEN_REFRESHED, USER_UPDATED and the SIGNED_IN
      // fired on every tab refocus keep the same user: a full re-pull there only doubles other refreshes.
      if (event === 'INITIAL_SESSION' || id === current) return
      if (!id) qc.clear()
      // Deferred: supabase-js runs this callback inside its auth lock, and refresh() queries through it.
      setTimeout(() => void sync(id), 0)
    })
    return () => { live = false; sub.subscription.unsubscribe() }
  }, [qc])

  // Leads arrive from outside this tab (public form, webhooks), so re-pull them when the tab regains focus.
  // Throttled and lead tables only: focus and visibilitychange both fire on every Alt-Tab, and re-pulling
  // every table each time was the bulk of the project's Supabase egress.
  useEffect(() => {
    let last = Date.now()
    const onFocus = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < FOCUS_REFRESH_MS) return
      last = Date.now()
      refresh(['leads', 'contacts', 'lead_activities', 'tasks', 'tickets'])
        .then(() => void qc.invalidateQueries()).catch(() => {})
    }
    document.addEventListener('visibilitychange', onFocus)
    window.addEventListener('focus', onFocus)
    return () => { document.removeEventListener('visibilitychange', onFocus); window.removeEventListener('focus', onFocus) }
  }, [qc])

  const actualUser = profiles.find(p => p.id === userId && p.active) ?? null
  // The database enforces this flag too (my_role() is NULL until the password changes).
  const mustChangePassword = !!actualUser?.must_change_password
  const impersonatedUser = actualUser && isManager(actualUser)
    ? profiles.find(p => p.id === impersonatedId && p.active && p.role === 'sales') ?? null
    : null
  const effectiveUser = impersonatedUser ?? actualUser

  const clearImpersonation = () => {
    setImpersonatedId(null)
    try { sessionStorage.removeItem(IMPERSONATE_KEY) } catch { /* storage blocked */ }
  }

  const startImpersonating = (target: { id: string }) => {
    setImpersonatedId(target.id)
    try { sessionStorage.setItem(IMPERSONATE_KEY, target.id) } catch { /* storage blocked */ }
    void qc.invalidateQueries()
  }

  const stopImpersonating = () => {
    clearImpersonation()
    void qc.invalidateQueries()
  }

  const changePassword = async (newPassword: string) => {
    const { error } = await supabase.auth.updateUser({ password: newPassword })
    if (error) return error.message
    // A trigger on auth.users cleared must_change_password; re-pull so the profile (and RLS data) catch up.
    await refresh().catch(() => {})
    setProfiles([...db.profiles])
    void qc.invalidateQueries()
    return null
  }

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    return error ? error.message : null
  }

  const signOut = () => {
    clearImpersonation()
    // Local only: the default ('global') revokes this account's sessions on every device, which
    // leaves other tabs reading data but refused by the admin API ("Auth session missing!").
    void supabase.auth.signOut({ scope: 'local' })
  }

  if (!ready) return <Loading />

  return (
    <SessionCtx.Provider
      value={{
        user: effectiveUser,
        actualUser,
        isImpersonating: !!impersonatedUser,
        startImpersonating,
        stopImpersonating,
        blocked: !!userId && !actualUser,
        loadFailed,
        mustChangePassword,
        changePassword,
        signIn,
        signOut,
      }}
    >
      {children}
    </SessionCtx.Provider>
  )
}

export const useSession = () => useContext(SessionCtx)!

/** Only valid under <RequireAuth>. */
export const useUser = () => useSession().user!

/** Route prefix of the area the page is rendered in: '/sales' for the sales module, '' for admin. */
export const useBase = () => (useLocation().pathname.startsWith('/sales') ? '/sales' : '')
