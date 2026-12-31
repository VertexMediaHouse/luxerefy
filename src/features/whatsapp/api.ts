// WhatsApp inbox. Read straight from Supabase, not the db.ts mirror: chats carry every message,
// and the mirror loads on every page of the app.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ok } from '../../lib/db'
import { supabase } from '../../lib/supabase'
import { useUser } from '../../lib/session'
import type { ChatMessage } from '../leads/whatsapp'

export type ChatStatus = 'new' | 'converted' | 'dismissed'
export interface WaGroup { id: string; name: string; created_at: string; chats: number }
export interface WaChatRow { id: string; group_id: string; name: string; message_count: number; status: ChatStatus; lead_count: number; created_at: string }
export interface WaChat extends WaChatRow { messages: ChatMessage[]; phones: Record<string, string> }

const LIST = 'id, group_id, name, message_count, status, lead_count, created_at'

export function useWaGroups() {
  return useQuery({
    queryKey: ['wa', 'groups'],
    queryFn: async () => {
      const rows = ok(await supabase.from('wa_groups').select('id, name, created_at, wa_chats(count)').order('created_at'))
      return (rows as unknown as (Omit<WaGroup, 'chats'> & { wa_chats: { count: number }[] })[])
        .map(({ wa_chats, ...g }) => ({ ...g, chats: wa_chats[0]?.count ?? 0 }))
    },
  })
}

export function useWaChats(groupId: string | null) {
  return useQuery({
    queryKey: ['wa', 'chats', groupId],
    enabled: !!groupId,
    queryFn: async () => ok(await supabase.from('wa_chats').select(LIST).eq('group_id', groupId!).order('created_at', { ascending: false })) as WaChatRow[],
  })
}

export function useWaChat(id: string | null) {
  return useQuery({
    queryKey: ['wa', 'chat', id],
    enabled: !!id,
    queryFn: async () => ok(await supabase.from('wa_chats').select('*').eq('id', id!).single()) as WaChat,
  })
}

/** Every write here touches the small wa_* tables only, so refetch them all. */
function useWaMutation<A, R>(fn: (a: A) => Promise<R>) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['wa'] }) })
}

export function useSaveGroup() {
  const user = useUser()
  return useWaMutation(async ({ id, name }: { id?: string; name: string }) => {
    if (!name.trim()) throw new Error('Enter a group name')
    if (id) return ok(await supabase.from('wa_groups').update({ name: name.trim() }).eq('id', id).select().single()) as WaGroup
    return ok(await supabase.from('wa_groups').insert({ name: name.trim(), created_by: user.id }).select().single()) as WaGroup
  })
}

export const useDeleteGroup = () => useWaMutation(async (id: string) => { ok(await supabase.from('wa_groups').delete().eq('id', id)) })

export function useAddChats() {
  const user = useUser()
  return useWaMutation(async (chats: { group_id: string; name: string; messages: ChatMessage[]; phones: Record<string, string> }[]) => {
    // One request per chat: a huge export failing must not drop the others.
    const res = await Promise.allSettled(chats.map(async c =>
      ok(await supabase.from('wa_chats').insert({ ...c, message_count: c.messages.length, created_by: user.id }))))
    const failed = res.flatMap((r, i) => (r.status === 'rejected' ? [`${chats[i].name}: ${(r.reason as Error).message}`] : []))
    return { added: chats.length - failed.length, failed }
  })
}

export const useUpdateChat = () => useWaMutation(async ({ id, ...patch }: { id: string } & Partial<Pick<WaChat, 'status' | 'lead_count' | 'phones' | 'name'>>) => {
  ok(await supabase.from('wa_chats').update(patch).eq('id', id))
})

export const useDeleteChat = () => useWaMutation(async (id: string) => { ok(await supabase.from('wa_chats').delete().eq('id', id)) })
