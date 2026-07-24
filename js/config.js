// ============================================================
// config.js — Central configuration for WatchTogether
// ============================================================
// This is the ONLY file you should need to touch if you ever
// change Supabase projects.
// ============================================================

export const SUPABASE_URL = 'https://cnujzcemzescjdzmbukf.supabase.co';

// Public anon key — safe to expose in frontend code.
// Never put a service_role key or DB password in the frontend.
export const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNudWp6Y2VtemVzY2pkem1idWtmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ4OTY3MzMsImV4cCI6MjEwMDQ3MjczM30.75kAqrdkU5hi4R4UY0ABX_rAYd1UuJabeKVVeoVumcQ';

// STUN server used for WebRTC NAT traversal.
// (No TURN server configured — peer-to-peer connections may fail
// on some restrictive corporate/mobile networks. See README.)
export const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
];

// How often (ms) a participant "pings" the room to prove they're
// still active. Used to detect/clean up stale participants.
export const PRESENCE_HEARTBEAT_MS = 15000;

// How long (ms) without a heartbeat before we consider a
// participant stale (only used for the client-side stale sweep).
export const PRESENCE_STALE_MS = 45000;

// Length of generated room codes, e.g. "ABC123".
export const ROOM_CODE_LENGTH = 6;
