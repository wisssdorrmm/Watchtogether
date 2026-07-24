// ============================================================
// auth.js — Supabase Anonymous Sign-In
// ============================================================

import { supabase } from './supabase-client.js';
import { state, setState } from './state.js';

/**
 * Ensures the browser has a valid Supabase session.
 * If one already exists (persisted from a previous visit), reuse it.
 * Otherwise, create a brand-new anonymous session.
 *
 * Returns the Supabase user object, or throws on unrecoverable error.
 */
export async function ensureSession() {
  setState({ loading: { ...state.loading, auth: true }, errors: { ...state.errors, auth: null } });

  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;

    if (sessionData?.session?.user) {
      setState({
        supabaseUser: sessionData.session.user,
        userId: sessionData.session.user.id,
        loading: { ...state.loading, auth: false },
      });
      return sessionData.session.user;
    }

    // No existing session — create an anonymous one.
    const { data: signInData, error: signInError } = await supabase.auth.signInAnonymously();
    if (signInError) throw signInError;

    setState({
      supabaseUser: signInData.user,
      userId: signInData.user.id,
      loading: { ...state.loading, auth: false },
    });
    return signInData.user;
  } catch (err) {
    console.error('[auth] Failed to establish Supabase session:', err);
    setState({
      loading: { ...state.loading, auth: false },
      errors: { ...state.errors, auth: 'Could not connect. Please check your connection and try again.' },
    });
    throw err;
  }
}
