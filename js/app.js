// ============================================================
// app.js — Application entry point & UI controller
// ============================================================
// Wires up DOM elements to the state store and the feature modules
// (auth, rooms, participants, chat, webrtc). This is the only file
// that touches the DOM directly.
// ============================================================

import { state, setState, subscribe, resetRoomState } from './state.js';
import { ensureSession } from './auth.js';
import {
  createRoom,
  joinRoom,
  validateDisplayName,
  validateRoomName,
  validateRoomCode,
  removeParticipantRow,
  heartbeat,
} from './rooms.js';
import { subscribeParticipants, unsubscribeParticipants, setParticipantCallbacks } from './participants.js';
import { subscribeMessages, unsubscribeMessages, sendMessage } from './chat.js';
import {
  subscribeSignaling,
  unsubscribeSignaling,
  getOrCreatePeerConnection,
  closePeerConnection,
  closeAllPeerConnections,
  toggleCamera,
  toggleMic,
  startScreenShare,
  stopScreenShare,
  stopAllLocalMedia,
  setWebrtcCallbacks,
} from './webrtc.js';
import { PRESENCE_HEARTBEAT_MS } from './config.js';

// ------------------------------------------------------------------
// DOM references
// ------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

const pages = {
  home: $('page-home'),
  create: $('page-create'),
  join: $('page-join'),
  watch: $('page-watch'),
};

let heartbeatInterval = null;
let lastRenderedMessageCount = 0;

// ------------------------------------------------------------------
// Toasts
// ------------------------------------------------------------------

function showToast(message, type = 'error') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

// ------------------------------------------------------------------
// Page navigation
// ------------------------------------------------------------------

function goToPage(pageKey) {
  setState({ currentPage: pageKey });
}

function renderPage() {
  Object.entries(pages).forEach(([key, el]) => {
    el.classList.toggle('active', key === state.currentPage);
  });
}

// ------------------------------------------------------------------
// Home page
// ------------------------------------------------------------------

$('btn-go-create').addEventListener('click', () => goToPage('create'));
$('btn-go-join').addEventListener('click', () => goToPage('join'));
$('btn-back-from-create').addEventListener('click', () => goToPage('home'));
$('btn-back-from-join').addEventListener('click', () => goToPage('home'));

// ------------------------------------------------------------------
// Create Room form
// ------------------------------------------------------------------

$('form-create-room').addEventListener('submit', async (e) => {
  e.preventDefault();
  const roomNameInput = $('input-create-room-name');
  const nameInput = $('input-create-your-name');

  $('error-create-room-name').textContent = '';
  $('error-create-your-name').textContent = '';
  $('error-create-room-general').textContent = '';

  const roomNameErr = validateRoomName(roomNameInput.value);
  const nameErr = validateDisplayName(nameInput.value);
  if (roomNameErr) $('error-create-room-name').textContent = roomNameErr;
  if (nameErr) $('error-create-your-name').textContent = nameErr;
  if (roomNameErr || nameErr) return;

  setSubmitLoading('btn-submit-create', true);
  try {
    await createRoom(roomNameInput.value, nameInput.value);
    roomNameInput.value = '';
    nameInput.value = '';
    await enterWatchRoom();
  } catch (err) {
    $('error-create-room-general').textContent = state.errors.createRoom || 'Something went wrong.';
  } finally {
    setSubmitLoading('btn-submit-create', false);
  }
});

// ------------------------------------------------------------------
// Join Room form
// ------------------------------------------------------------------

$('form-join-room').addEventListener('submit', async (e) => {
  e.preventDefault();
  const codeInput = $('input-join-room-code');
  const nameInput = $('input-join-your-name');

  $('error-join-room-code').textContent = '';
  $('error-join-your-name').textContent = '';
  $('error-join-room-general').textContent = '';

  const codeErr = validateRoomCode(codeInput.value);
  const nameErr = validateDisplayName(nameInput.value);
  if (codeErr) $('error-join-room-code').textContent = codeErr;
  if (nameErr) $('error-join-your-name').textContent = nameErr;
  if (codeErr || nameErr) return;

  setSubmitLoading('btn-submit-join', true);
  try {
    const room = await joinRoom(codeInput.value, nameInput.value);
    if (!room) {
      $('error-join-room-general').textContent = state.errors.joinRoom || 'Room not found.';
      return;
    }
    codeInput.value = '';
    nameInput.value = '';
    await enterWatchRoom();
  } catch (err) {
    $('error-join-room-general').textContent = state.errors.joinRoom || 'Something went wrong.';
  } finally {
    setSubmitLoading('btn-submit-join', false);
  }
});

codeInputAutoUppercase();
function codeInputAutoUppercase() {
  const codeInput = $('input-join-room-code');
  codeInput.addEventListener('input', () => {
    const cursor = codeInput.selectionStart;
    codeInput.value = codeInput.value.toUpperCase();
    codeInput.setSelectionRange(cursor, cursor);
  });
}

function setSubmitLoading(btnId, loading) {
  const btn = $(btnId);
  btn.disabled = loading;
  btn.querySelector('.btn-spinner').hidden = !loading;
  btn.querySelector('.btn-label').style.opacity = loading ? '0.5' : '1';
}

// ------------------------------------------------------------------
// Entering the watch room: subscribe to everything for this room
// ------------------------------------------------------------------

async function enterWatchRoom() {
  goToPage('watch');

  setParticipantCallbacks({
    joined: (row) => {
      showToast(`${row.name} joined the room`, 'success');
      getOrCreatePeerConnection(row.user_id);
    },
    left: (row) => {
      showToast(`${row.name} left the room`);
      closePeerConnection(row.user_id);
    },
  });

  setWebrtcCallbacks({
    remoteStreamsChanged: () => renderParticipants(),
    localMediaChanged: () => {
      renderParticipants();
      renderToolbar();
    },
  });

  await subscribeParticipants(state.roomId);
  await subscribeMessages(state.roomId);
  await subscribeSignaling(state.roomId, state.userId);

  // Proactively connect to everyone already in the room. (Peers who
  // joined before us will connect to us when they see our INSERT
  // event; perfect-negotiation in webrtc.js resolves any glare.)
  state.participants
    .filter((p) => p.user_id !== state.userId)
    .forEach((p) => getOrCreatePeerConnection(p.user_id));

  heartbeatInterval = setInterval(() => {
    heartbeat(state.roomId, state.userId);
  }, PRESENCE_HEARTBEAT_MS);

  updateInviteLink();
  renderWatchHeader();
  renderParticipants();
  renderChat();
  renderToolbar();
}

async function leaveWatchRoom() {
  await removeParticipantRow(state.roomId, state.userId);

  unsubscribeParticipants();
  unsubscribeMessages();
  unsubscribeSignaling();
  closeAllPeerConnections();
  stopAllLocalMedia();

  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }

  $('video-local-screen-preview').srcObject = null;
  $('video-remote-screen').srcObject = null;
  lastRenderedMessageCount = 0;

  resetRoomState();
  goToPage('home');
}

// ------------------------------------------------------------------
// Watch room: header / meta
// ------------------------------------------------------------------

function renderWatchHeader() {
  $('display-room-code').textContent = state.roomCode || '------';
  $('display-participant-count').textContent = state.participants.length;
  $('settings-display-name').textContent = state.displayName || '—';
  $('settings-room-name').textContent = state.roomName || '—';
  $('settings-room-code').textContent = state.roomCode || '—';
}

$('btn-copy-room-code').addEventListener('click', () => copyText(state.roomCode, 'Room code copied!'));

// ------------------------------------------------------------------
// Watch room: participants + screen share tiles
// ------------------------------------------------------------------

function initials(name) {
  return (name || '?').trim().slice(0, 1).toUpperCase();
}

function renderParticipants() {
  const scroll = $('participants-scroll');
  const inviteTile = $('tile-invite');

  // Remove all tiles except the invite tile, then rebuild.
  Array.from(scroll.querySelectorAll('.participant-tile:not(.invite-tile)')).forEach((el) => el.remove());

  state.participants.forEach((p) => {
    const isSelf = p.user_id === state.userId;
    const tile = document.createElement('div');
    tile.className = 'participant-tile';

    let videoEl = null;
    if (isSelf && state.localStream && state.localStream.getVideoTracks().length) {
      videoEl = document.createElement('video');
      videoEl.autoplay = true;
      videoEl.playsInline = true;
      videoEl.muted = true;
      videoEl.srcObject = state.localStream;
    } else if (!isSelf) {
      const remote = state.remoteStreams[p.user_id];
      if (remote && remote.camera && remote.camera.getVideoTracks().length) {
        videoEl = document.createElement('video');
        videoEl.autoplay = true;
        videoEl.playsInline = true;
        videoEl.srcObject = remote.camera;
      }
    }

    if (videoEl) tile.appendChild(videoEl);
    else {
      const avatar = document.createElement('div');
      avatar.className = 'participant-avatar';
      avatar.textContent = initials(p.name);
      tile.appendChild(avatar);
    }

    const nameEl = document.createElement('div');
    nameEl.className = 'tile-name';
    nameEl.textContent = isSelf ? `${p.name} (You)` : p.name;
    tile.appendChild(nameEl);

    const statusRow = document.createElement('div');
    statusRow.className = 'tile-status-row';
    const micIsOn = isSelf ? state.micOn : true; // remote mute state isn't tracked separately; assume live if audio track exists
    const micIcon = document.createElement('span');
    micIcon.className = `tile-status-icon${!micIsOn ? ' muted' : ''}`;
    micIcon.textContent = micIsOn ? '🎙️' : '🔇';
    statusRow.appendChild(micIcon);
    tile.appendChild(statusRow);

    scroll.insertBefore(tile, inviteTile);
  });

  renderScreenShareArea();
}

function renderScreenShareArea() {
  const emptyState = $('screen-share-empty');
  const localVideo = $('video-local-screen-preview');
  const remoteVideo = $('video-remote-screen');
  const stopBtn = $('btn-stop-share-screen');

  // Local share takes priority in the preview if we're the one sharing.
  if (state.screenSharing && state.screenStream) {
    emptyState.hidden = true;
    remoteVideo.hidden = true;
    remoteVideo.srcObject = null;
    localVideo.hidden = false;
    localVideo.srcObject = state.screenStream;
    stopBtn.hidden = false;
    return;
  }

  stopBtn.hidden = true;
  localVideo.hidden = true;
  localVideo.srcObject = null;

  // Otherwise, look for any remote peer currently sharing their screen.
  const sharingEntry = Object.entries(state.remoteStreams).find(([, streams]) => streams.screen);
  if (sharingEntry) {
    const [, streams] = sharingEntry;
    emptyState.hidden = true;
    remoteVideo.hidden = false;
    remoteVideo.srcObject = streams.screen;
  } else {
    emptyState.hidden = false;
    remoteVideo.hidden = true;
    remoteVideo.srcObject = null;
  }
}

$('btn-share-screen').addEventListener('click', async () => {
  await startScreenShare();
  if (state.errors.screenShare) showToast(state.errors.screenShare);
});
$('btn-stop-share-screen').addEventListener('click', () => stopScreenShare());
$('btn-toggle-share').addEventListener('click', async () => {
  if (state.screenSharing) stopScreenShare();
  else {
    await startScreenShare();
    if (state.errors.screenShare) showToast(state.errors.screenShare);
  }
});

// ------------------------------------------------------------------
// Watch room: toolbar (mic / camera / share / chat / leave)
// ------------------------------------------------------------------

function renderToolbar() {
  const micBtn = $('btn-toggle-mic');
  const camBtn = $('btn-toggle-camera');
  const shareBtn = $('btn-toggle-share');

  micBtn.setAttribute('aria-pressed', String(state.micOn));
  camBtn.setAttribute('aria-pressed', String(state.cameraOn));
  shareBtn.classList.toggle('active', state.screenSharing);

  $('icon-mic').textContent = state.micOn ? '🎙️' : '🔇';
  $('icon-camera').textContent = state.cameraOn ? '📷' : '🚫';

  micBtn.classList.toggle('muted-state', !state.micOn);

  const badge = $('chat-badge');
  const unread = Math.max(0, state.messages.length - lastRenderedMessageCount);
  if (!state.overlays.chatOpen && unread > 0) {
    badge.hidden = false;
    badge.textContent = unread > 9 ? '9+' : String(unread);
  } else {
    badge.hidden = true;
  }
}

$('btn-toggle-mic').addEventListener('click', async () => {
  await toggleMic();
  if (state.errors.mic) showToast(state.errors.mic);
});
$('btn-toggle-camera').addEventListener('click', async () => {
  await toggleCamera();
  if (state.errors.camera) showToast(state.errors.camera);
});

// ------------------------------------------------------------------
// Chat overlay
// ------------------------------------------------------------------

function setOverlay(name, open) {
  setState({ overlays: { ...state.overlays, [name]: open } });
}

$('btn-toggle-chat').addEventListener('click', () => {
  setOverlay('chatOpen', !state.overlays.chatOpen);
  if (state.overlays.chatOpen) lastRenderedMessageCount = state.messages.length;
});
$('btn-close-chat').addEventListener('click', () => setOverlay('chatOpen', false));
$('chat-backdrop').addEventListener('click', () => setOverlay('chatOpen', false));

$('form-send-chat').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('input-chat-message');
  const text = input.value;
  if (!text.trim()) return;
  input.value = '';
  await sendMessage(state.roomId, state.userId, state.displayName, text);
  if (state.errors.chat) showToast(state.errors.chat);
});

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function renderChat() {
  const container = $('chat-messages');
  container.innerHTML = '';

  if (state.messages.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'chat-empty';
    empty.textContent = 'No messages yet. Say hello 👋';
    container.appendChild(empty);
  } else {
    state.messages.forEach((m) => {
      const isOwn = m.user_id === state.userId;
      const bubble = document.createElement('div');
      bubble.className = `chat-message${isOwn ? ' own' : ''}`;

      const sender = document.createElement('div');
      sender.className = 'msg-sender';
      sender.textContent = isOwn ? 'You' : m.sender_name;
      bubble.appendChild(sender);

      const text = document.createElement('div');
      text.className = 'msg-text';
      text.textContent = m.message;
      bubble.appendChild(text);

      const time = document.createElement('div');
      time.className = 'msg-time';
      time.textContent = formatTime(m.created_at);
      bubble.appendChild(time);

      container.appendChild(bubble);
    });
  }

  container.scrollTop = container.scrollHeight;
  if (state.overlays.chatOpen) lastRenderedMessageCount = state.messages.length;
}

// ------------------------------------------------------------------
// Invite overlay
// ------------------------------------------------------------------

function updateInviteLink() {
  $('invite-code-box').textContent = state.roomCode || '------';
}

function buildInviteLink() {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', state.roomCode || '');
  return url.toString();
}

$('tile-invite').addEventListener('click', () => setOverlay('inviteOpen', true));
$('btn-settings-invite').addEventListener('click', () => {
  setOverlay('settingsOpen', false);
  setOverlay('inviteOpen', true);
});
$('btn-close-invite').addEventListener('click', () => setOverlay('inviteOpen', false));
$('invite-backdrop').addEventListener('click', () => setOverlay('inviteOpen', false));
$('btn-copy-invite-code').addEventListener('click', () => copyText(state.roomCode, 'Room code copied!'));
$('btn-copy-invite-link').addEventListener('click', () => copyText(buildInviteLink(), 'Invite link copied!'));

if (navigator.share) {
  $('btn-native-share').hidden = false;
  $('btn-native-share').addEventListener('click', async () => {
    try {
      await navigator.share({
        title: 'Join my WatchTogether room',
        text: `Join my watch party! Room code: ${state.roomCode}`,
        url: buildInviteLink(),
      });
    } catch {
      // user cancelled — no-op
    }
  });
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg, 'success');
  } catch {
    showToast('Could not copy — please copy it manually.');
  }
}

// ------------------------------------------------------------------
// Settings overlay
// ------------------------------------------------------------------

$('btn-open-settings').addEventListener('click', () => setOverlay('settingsOpen', true));
$('btn-close-settings').addEventListener('click', () => setOverlay('settingsOpen', false));
$('settings-backdrop').addEventListener('click', () => setOverlay('settingsOpen', false));
$('btn-settings-leave').addEventListener('click', () => {
  setOverlay('settingsOpen', false);
  setOverlay('leaveConfirmOpen', true);
});

// ------------------------------------------------------------------
// Leave confirmation overlay
// ------------------------------------------------------------------

$('btn-open-leave-confirm').addEventListener('click', () => setOverlay('leaveConfirmOpen', true));
$('btn-cancel-leave').addEventListener('click', () => setOverlay('leaveConfirmOpen', false));
$('leave-backdrop').addEventListener('click', () => setOverlay('leaveConfirmOpen', false));
$('btn-confirm-leave').addEventListener('click', async () => {
  setOverlay('leaveConfirmOpen', false);
  await leaveWatchRoom();
});

// Also handle the browser/tab closing while in a room: best-effort
// synchronous cleanup (not guaranteed to complete, but we try).
window.addEventListener('beforeunload', () => {
  if (state.roomId && state.userId) {
    // Best-effort fire-and-forget delete. Browsers don't guarantee
    // this async call completes before the tab closes, which is why
    // we also run a stale-participant sweep in participants.js as a
    // fallback (covers crashes/force-closes too).
    removeParticipantRow(state.roomId, state.userId);
  }
});

// ------------------------------------------------------------------
// Overlay rendering (single source of truth: state.overlays)
// ------------------------------------------------------------------

function renderOverlays() {
  const map = [
    ['chatOpen', 'chat-backdrop', 'chat-sheet'],
    ['inviteOpen', 'invite-backdrop', 'invite-modal'],
    ['settingsOpen', 'settings-backdrop', 'settings-modal'],
    ['leaveConfirmOpen', 'leave-backdrop', 'leave-modal'],
  ];
  map.forEach(([key, backdropId, panelId]) => {
    const open = !!state.overlays[key];
    $(backdropId).hidden = !open;
    $(panelId).hidden = !open;
  });
}

// ------------------------------------------------------------------
// Global re-render on any state change
// ------------------------------------------------------------------

subscribe(() => {
  renderPage();
  if (state.currentPage === 'watch') {
    renderWatchHeader();
    renderToolbar();
  }
  renderOverlays();
});

let lastRenderedMessagesRef = null;
subscribe(() => {
  // Re-render chat only when the message array reference actually changes.
  if (state.currentPage === 'watch' && state.messages !== lastRenderedMessagesRef) {
    lastRenderedMessagesRef = state.messages;
    renderChat();
  }
});

let lastParticipantsSignature = '';
subscribe(() => {
  // Re-render participant tiles only when something that affects
  // them actually changed — avoids tearing down <video> elements
  // (and the flicker that causes) on unrelated state updates like
  // an incoming chat message or an overlay toggling.
  if (state.currentPage !== 'watch') return;
  const signature = JSON.stringify({
    ids: state.participants.map((p) => p.user_id + p.name),
    remoteKeys: Object.entries(state.remoteStreams).map(
      ([id, s]) => `${id}:${s.camera ? s.camera.id : ''}:${s.screen ? s.screen.id : ''}`
    ),
    hasLocalVideo: !!(state.localStream && state.localStream.getVideoTracks().length),
    cameraOn: state.cameraOn,
    micOn: state.micOn,
    screenSharing: state.screenSharing,
    screenStreamId: state.screenStream ? state.screenStream.id : null,
  });
  if (signature !== lastParticipantsSignature) {
    lastParticipantsSignature = signature;
    renderParticipants();
  }
});

// ------------------------------------------------------------------
// Boot sequence
// ------------------------------------------------------------------

async function boot() {
  try {
    await ensureSession();
  } catch {
    showToast('Could not connect to WatchTogether. Please refresh and try again.');
    return;
  }

  // Handle invite links: /?room=ABC123
  const params = new URLSearchParams(window.location.search);
  const roomFromUrl = params.get('room');
  if (roomFromUrl) {
    $('input-join-room-code').value = roomFromUrl.toUpperCase();
    setState({ prefillRoomCode: roomFromUrl.toUpperCase() });
    goToPage('join');
  }

  renderPage();
  renderOverlays();
}

boot();
