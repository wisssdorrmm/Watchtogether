// ============================================================
// chat.js — Realtime chat for the current room
// ============================================================

import { supabase } from './supabase-client.js';
import { state, setState } from './state.js';

/** Loads existing messages for a room, then subscribes to new ones. */
export async function subscribeMessages(roomId) {
  const { data, error } = await supabase
    .from('messages')
    .select('*')
    .eq('room_id', roomId)
    .order('created_at', { ascending: true });

  if (error) {
    console.error('[chat] Failed to load messages:', error);
    setState({ errors: { ...state.errors, chat: 'Could not load chat history.' } });
  } else {
    setState({ messages: data || [] });
  }

  const channel = supabase
    .channel(`messages:${roomId}`)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'messages', filter: `room_id=eq.${roomId}` },
      (payload) => {
        const row = payload.new;
        if (state.messages.some((m) => m.id === row.id)) return;
        setState({ messages: [...state.messages, row] });
      }
    )
    .subscribe();

  setState({ channels: { ...state.channels, messages: channel } });
  return channel;
}

export function unsubscribeMessages() {
  if (state.channels.messages) {
    supabase.removeChannel(state.channels.messages);
  }
}

/** Sends a chat message. Optimistic UI is intentionally NOT used —
 *  the realtime INSERT event repaints the list, keeping a single
 *  source of truth and avoiding duplicate/ghost messages. */
export async function sendMessage(roomId, userId, senderName, text) {
  const trimmed = (text || '').trim();
  if (!trimmed) return;
  if (trimmed.length > 1000) {
    setState({ errors: { ...state.errors, chat: 'Message is too long (max 1000 characters).' } });
    return;
  }

  const { error } = await supabase.from('messages').insert({
    room_id: roomId,
    user_id: userId,
    sender_name: senderName,
    message: trimmed,
  });

  if (error) {
    console.error('[chat] Failed to send message:', error);
    setState({ errors: { ...state.errors, chat: 'Could not send message. Please try again.' } });
  } else {
    setState({ errors: { ...state.errors, chat: null } });
  }
}
