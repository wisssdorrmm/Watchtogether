// ============================================================
// state.js — Centralized application state
// ============================================================
// Every important piece of mutable app state lives here, in one
// place, instead of being scattered across files. Other modules
// import `state` to read values and call `setState()` /
// `subscribe()` to update or react to changes.
// ============================================================

const listeners = new Set();

export const state = {
  // Navigation
  currentPage: 'home', // 'home' | 'create' | 'join' | 'watch'

  // Auth / identity
  supabaseUser: null,   // full Supabase user object
  userId: null,         // supabaseUser.id — used everywhere as identity
  displayName: '',      // name the user typed in when creating/joining

  // Current room
  roomId: null,
  roomCode: null,
  roomName: null,

  // Room data
  participants: [],     // [{ id, room_id, user_id, name, joined_at, last_seen_at }]
  messages: [],         // [{ id, room_id, user_id, sender_name, message, created_at }]

  // Media
  localStream: null,        // camera/mic MediaStream
  screenStream: null,       // screen-share MediaStream
  cameraOn: false,
  micOn: false,
  screenSharing: false,
  remoteStreams: {},        // { [peerUserId]: MediaStream }

  // WebRTC
  peerConnections: {},       // { [peerUserId]: RTCPeerConnection }
  makingOffer: {},            // { [peerUserId]: bool } — glare protection
  processedSignalIds: new Set(), // avoid double-processing signaling rows

  // Realtime subscription handles (so we can clean them up)
  channels: {
    participants: null,
    messages: null,
    signaling: null,
  },

  // UI overlays
  overlays: {
    chatOpen: false,
    settingsOpen: false,
    leaveConfirmOpen: false,
    inviteOpen: false,
  },

  // Async / error states
  loading: {
    auth: false,
    createRoom: false,
    joinRoom: false,
  },
  errors: {
    auth: null,
    createRoom: null,
    joinRoom: null,
    camera: null,
    mic: null,
    screenShare: null,
    chat: null,
  },

  // Pre-fill (from invite link) for the Join Room form
  prefillRoomCode: null,
};

/**
 * Shallow-merge a patch into state, then notify all subscribers.
 * Nested objects (participants, errors, overlays, etc.) should be
 * passed as a fresh object/array if you want listeners to see the
 * change reflected consistently.
 */
export function setState(patch) {
  Object.assign(state, patch);
  listeners.forEach((fn) => fn(state));
}

/** Subscribe to any state change. Returns an unsubscribe function. */
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Reset everything related to "being in a room" (used on leave). */
export function resetRoomState() {
  setState({
    roomId: null,
    roomCode: null,
    roomName: null,
    participants: [],
    messages: [],
    localStream: null,
    screenStream: null,
    cameraOn: false,
    micOn: false,
    screenSharing: false,
    remoteStreams: {},
    peerConnections: {},
    makingOffer: {},
    processedSignalIds: new Set(),
    channels: { participants: null, messages: null, signaling: null },
    overlays: {
      chatOpen: false,
      settingsOpen: false,
      leaveConfirmOpen: false,
      inviteOpen: false,
    },
  });
}
