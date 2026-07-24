// ============================================================
// participants.js — Realtime participant list for the current room
// ============================================================

import { supabase } from './supabase-client.js';
import { state, setState } from './state.js';
import { PRESENCE_STALE_MS } from './config.js';

let staleSweepInterval = null;
let onParticipantJoined = null;
let onParticipantLeft = null;

/**
 * Registers callbacks fired when a *new* participant appears or an
 * *existing* participant disappears. Used by webrtc.js to know when
 * to create/tear down peer connections.
 */
export function setParticipantCallbacks({ joined, left }) {
  onParticipantJoined = joined || null;
  onParticipantLeft = left || null;
}

/** Loads the current participant list once, then subscribes to changes. */
export async function subscribeParticipants(roomId) {
  const { data, error } = await supabase
    .from('participants')
    .select('*')
    .eq('room_id', roomId)
    .order('joined_at', { ascending: true });

  if (error) {
    console.error('[participants] Failed to load participant list:', error);
  } else {
    setState({ participants: dedupeByUserId(data || []) });
  }

  const channel = supabase
    .channel(`participants:${roomId}`)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'participants', filter: `room_id=eq.${roomId}` },
      (payload) => {
        const row = payload.new;
        const already = state.participants.some((p) => p.user_id === row.user_id);
        if (already) return;
        const updated = dedupeByUserId([...state.participants, row]);
        setState({ participants: updated });
        if (row.user_id !== state.userId && onParticipantJoined) onParticipantJoined(row);
      }
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'participants', filter: `room_id=eq.${roomId}` },
      (payload) => {
        const row = payload.new;
        const updated = state.participants.map((p) => (p.id === row.id ? row : p));
        setState({ participants: updated });
      }
    )
    .on(
      'postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'participants', filter: `room_id=eq.${roomId}` },
      (payload) => {
        const row = payload.old;
        const wasPresent = state.participants.some((p) => p.user_id === row.user_id);
        const updated = state.participants.filter((p) => p.user_id !== row.user_id);
        setState({ participants: updated });
        if (wasPresent && row.user_id !== state.userId && onParticipantLeft) onParticipantLeft(row);
      }
    )
    .subscribe();

  setState({ channels: { ...state.channels, participants: channel } });

  // Periodically drop participants who haven't updated last_seen_at
  // in a while (covers users who closed the tab without a clean
  // "leave" — e.g. laptop lid closed, browser crash).
  staleSweepInterval = setInterval(() => {
    const now = Date.now();
    const fresh = state.participants.filter((p) => {
      if (p.user_id === state.userId) return true; // never drop self locally
      const lastSeen = p.last_seen_at ? new Date(p.last_seen_at).getTime() : 0;
      return now - lastSeen < PRESENCE_STALE_MS;
    });
    if (fresh.length !== state.participants.length) {
      const dropped = state.participants.filter((p) => !fresh.includes(p));
      setState({ participants: fresh });
      dropped.forEach((row) => onParticipantLeft && onParticipantLeft(row));
    }
  }, PRESENCE_STALE_MS);

  return channel;
}

function dedupeByUserId(rows) {
  const seen = new Map();
  for (const row of rows) seen.set(row.user_id, row);
  return Array.from(seen.values());
}

/** Cleans up the realtime subscription and stale-sweep timer. */
export function unsubscribeParticipants() {
  if (state.channels.participants) {
    supabase.removeChannel(state.channels.participants);
  }
  if (staleSweepInterval) {
    clearInterval(staleSweepInterval);
    staleSweepInterval = null;
  }
  onParticipantJoined = null;
  onParticipantLeft = null;
}
