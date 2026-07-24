// ============================================================
// rooms.js — Create / join / leave rooms
// ============================================================

import { supabase } from './supabase-client.js';
import { state, setState } from './state.js';
import { ROOM_CODE_LENGTH } from './config.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I ambiguity

function generateRoomCode(length = ROOM_CODE_LENGTH) {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

export function validateDisplayName(name) {
  const trimmed = (name || '').trim();
  if (trimmed.length < 1) return 'Please enter your name.';
  if (trimmed.length > 40) return 'Name must be 40 characters or fewer.';
  return null;
}

export function validateRoomName(name) {
  const trimmed = (name || '').trim();
  if (trimmed.length < 1) return 'Please enter a room name.';
  if (trimmed.length > 60) return 'Room name must be 60 characters or fewer.';
  return null;
}

export function validateRoomCode(code) {
  const trimmed = (code || '').trim();
  if (trimmed.length < 4) return 'Please enter a valid room code.';
  return null;
}

/**
 * Creates a new room, inserts the creator as the first participant,
 * and updates app state to reflect the newly-joined room.
 */
export async function createRoom(roomName, displayName) {
  if (!state.userId) throw new Error('No authenticated user yet.');

  setState({ loading: { ...state.loading, createRoom: true }, errors: { ...state.errors, createRoom: null } });

  try {
    // Try a handful of times in case of a rare room_code collision.
    let room = null;
    let lastError = null;

    for (let attempt = 0; attempt < 5 && !room; attempt++) {
      const code = generateRoomCode();
      const { data, error } = await supabase
        .from('rooms')
        .insert({
          room_code: code,
          room_name: roomName.trim(),
          created_by: state.userId,
        })
        .select()
        .single();

      if (!error) {
        room = data;
        break;
      }
      lastError = error;
      // 23505 = unique_violation in Postgres — retry with a new code.
      if (error.code !== '23505') break;
    }

    if (!room) throw lastError || new Error('Could not create room.');

    await addParticipant(room.id, state.userId, displayName.trim());

    setState({
      roomId: room.id,
      roomCode: room.room_code,
      roomName: room.room_name,
      displayName: displayName.trim(),
      currentPage: 'watch',
      loading: { ...state.loading, createRoom: false },
    });

    return room;
  } catch (err) {
    console.error('[rooms] createRoom failed:', err);
    setState({
      loading: { ...state.loading, createRoom: false },
      errors: { ...state.errors, createRoom: 'Could not create the room. Please try again.' },
    });
    throw err;
  }
}

/**
 * Looks up a room by its short code, and joins the current user
 * to it as a participant.
 */
export async function joinRoom(roomCode, displayName) {
  if (!state.userId) throw new Error('No authenticated user yet.');

  setState({ loading: { ...state.loading, joinRoom: true }, errors: { ...state.errors, joinRoom: null } });

  try {
    const normalizedCode = roomCode.trim().toUpperCase();

    const { data: room, error } = await supabase
      .from('rooms')
      .select('*')
      .eq('room_code', normalizedCode)
      .maybeSingle();

    if (error) throw error;
    if (!room) {
      setState({
        loading: { ...state.loading, joinRoom: false },
        errors: { ...state.errors, joinRoom: 'Room not found. Double-check the code and try again.' },
      });
      return null;
    }

    await addParticipant(room.id, state.userId, displayName.trim());

    setState({
      roomId: room.id,
      roomCode: room.room_code,
      roomName: room.room_name,
      displayName: displayName.trim(),
      currentPage: 'watch',
      loading: { ...state.loading, joinRoom: false },
    });

    return room;
  } catch (err) {
    console.error('[rooms] joinRoom failed:', err);
    setState({
      loading: { ...state.loading, joinRoom: false },
      errors: { ...state.errors, joinRoom: 'Something went wrong joining the room. Please try again.' },
    });
    throw err;
  }
}

/**
 * Inserts (or reuses) a participants row for this user in this room.
 * Guards against duplicate rows if the user is already present
 * (e.g. refreshing the page while still "in" the room).
 */
async function addParticipant(roomId, userId, name) {
  const { data: existing, error: existingErr } = await supabase
    .from('participants')
    .select('id')
    .eq('room_id', roomId)
    .eq('user_id', userId)
    .maybeSingle();

  if (existingErr) throw existingErr;

  if (existing) {
    const { error: updateErr } = await supabase
      .from('participants')
      .update({ name, last_seen_at: new Date().toISOString() })
      .eq('id', existing.id);
    if (updateErr) throw updateErr;
    return existing.id;
  }

  const { data: inserted, error: insertErr } = await supabase
    .from('participants')
    .insert({
      room_id: roomId,
      user_id: userId,
      name,
      last_seen_at: new Date().toISOString(),
    })
    .select()
    .single();

  if (insertErr) throw insertErr;
  return inserted.id;
}

/** Removes this user's participant row from the given room. */
export async function removeParticipantRow(roomId, userId) {
  if (!roomId || !userId) return;
  const { error } = await supabase
    .from('participants')
    .delete()
    .eq('room_id', roomId)
    .eq('user_id', userId);
  if (error) console.warn('[rooms] Failed to remove participant row:', error);
}

/** Updates last_seen_at — called periodically while in a room. */
export async function heartbeat(roomId, userId) {
  if (!roomId || !userId) return;
  const { error } = await supabase
    .from('participants')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('room_id', roomId)
    .eq('user_id', userId);
  if (error) console.warn('[rooms] heartbeat failed:', error);
}
