// ============================================================
// webrtc.js — Camera / microphone / screen-share / peer connections
// ============================================================
// Media (audio/video/screen) always flows peer-to-peer over WebRTC.
// Supabase is used ONLY to exchange signaling messages (offer,
// answer, ice-candidate) via the `signaling` table + Realtime.
//
// This module implements "perfect negotiation" so that two peers
// can each independently decide to connect (e.g. both react to a
// new participant appearing) without creating duplicate connections
// or getting stuck on offer/answer glare.
// ============================================================

import { supabase } from './supabase-client.js';
import { state, setState } from './state.js';
import { ICE_SERVERS } from './config.js';

// Internal, WebRTC-only bookkeeping that doesn't need to live in the
// global app state (it's not something the UI renders directly).
const ignoreOfferMap = new Map();   // peerUserId -> bool
const politeMap = new Map();        // peerUserId -> bool

let onRemoteStreamsChanged = null;  // callback(peerUserId) => UI re-render hook
let onLocalMediaChanged = null;     // callback() => UI re-render hook

export function setWebrtcCallbacks({ remoteStreamsChanged, localMediaChanged }) {
  onRemoteStreamsChanged = remoteStreamsChanged || null;
  onLocalMediaChanged = localMediaChanged || null;
}

// ------------------------------------------------------------------
// Signaling (Supabase realtime + table)
// ------------------------------------------------------------------

export async function subscribeSignaling(roomId, myUserId) {
  const channel = supabase
    .channel(`signaling:${myUserId}`)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'signaling', filter: `receiver_id=eq.${myUserId}` },
      async (payload) => {
        const row = payload.new;
        if (row.room_id !== roomId) return; // belongs to a different room session
        if (state.processedSignalIds.has(row.id)) return;
        state.processedSignalIds.add(row.id);

        try {
          const data = typeof row.signal_data === 'string' ? JSON.parse(row.signal_data) : row.signal_data;
          await handleSignal(row.sender_id, row.signal_type, data);
        } catch (err) {
          console.error('[webrtc] Failed to handle signal:', err);
        }
      }
    )
    .subscribe();

  setState({ channels: { ...state.channels, signaling: channel } });
  return channel;
}

export function unsubscribeSignaling() {
  if (state.channels.signaling) {
    supabase.removeChannel(state.channels.signaling);
  }
}

async function sendSignal(receiverId, signalType, signalData) {
  const { error } = await supabase.from('signaling').insert({
    room_id: state.roomId,
    sender_id: state.userId,
    receiver_id: receiverId,
    signal_type: signalType,
    signal_data: JSON.stringify(signalData),
  });
  if (error) console.error('[webrtc] Failed to send signal:', error);
}

// ------------------------------------------------------------------
// Peer connection lifecycle
// ------------------------------------------------------------------

/** Creates (or returns the existing) RTCPeerConnection for a peer. */
export function getOrCreatePeerConnection(peerUserId) {
  if (state.peerConnections[peerUserId]) {
    return state.peerConnections[peerUserId];
  }

  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  const polite = state.userId > peerUserId; // arbitrary-but-consistent tie-break
  politeMap.set(peerUserId, polite);
  ignoreOfferMap.set(peerUserId, false);

  // Add whatever local media we already have so a newly-created
  // connection immediately offers our current camera/mic/screen state.
  if (state.localStream) {
    state.localStream.getTracks().forEach((track) => pc.addTrack(track, state.localStream));
  }
  if (state.screenStream) {
    state.screenStream.getTracks().forEach((track) => pc.addTrack(track, state.screenStream));
  }

  pc.onnegotiationneeded = async () => {
    try {
      setState({ makingOffer: { ...state.makingOffer, [peerUserId]: true } });
      await pc.setLocalDescription();
      await sendSignal(peerUserId, 'offer', pc.localDescription);
    } catch (err) {
      console.error('[webrtc] negotiationneeded error:', err);
    } finally {
      setState({ makingOffer: { ...state.makingOffer, [peerUserId]: false } });
    }
  };

  pc.onicecandidate = ({ candidate }) => {
    if (candidate) sendSignal(peerUserId, 'ice-candidate', candidate.toJSON());
  };

  pc.onconnectionstatechange = () => {
    console.log(`[webrtc] connection with ${peerUserId}:`, pc.connectionState);
    if (['failed', 'closed'].includes(pc.connectionState)) {
      closePeerConnection(peerUserId);
    }
  };

  pc.ontrack = (event) => {
    const [remoteStream] = event.streams;
    const existing = state.remoteStreams[peerUserId] || { camera: null, screen: null };

    // Heuristic: a stream carrying more than one track, or a track
    // whose contentHint is "detail"/"text", is treated as a screen
    // share; otherwise treat it as the camera/mic stream. We also
    // tag streams by id prefix on the sending side (see below) to
    // make this reliable.
    const isScreen = remoteStream.id.startsWith('screen-');

    const updated = isScreen
      ? { ...existing, screen: remoteStream }
      : { ...existing, camera: remoteStream };

    setState({ remoteStreams: { ...state.remoteStreams, [peerUserId]: updated } });
    if (onRemoteStreamsChanged) onRemoteStreamsChanged(peerUserId);

    remoteStream.onremovetrack = () => {
      if (onRemoteStreamsChanged) onRemoteStreamsChanged(peerUserId);
    };
  };

  setState({ peerConnections: { ...state.peerConnections, [peerUserId]: pc } });
  return pc;
}

async function handleSignal(senderId, signalType, data) {
  const pc = getOrCreatePeerConnection(senderId);
  const polite = politeMap.get(senderId);

  if (signalType === 'offer' || signalType === 'answer') {
    const description = data;
    const isMakingOffer = !!state.makingOffer[senderId];
    const offerCollision = description.type === 'offer' && (isMakingOffer || pc.signalingState !== 'stable');

    const ignoreOffer = !polite && offerCollision;
    ignoreOfferMap.set(senderId, ignoreOffer);
    if (ignoreOffer) return;

    await pc.setRemoteDescription(description);
    if (description.type === 'offer') {
      await pc.setLocalDescription();
      await sendSignal(senderId, 'answer', pc.localDescription);
    }
  } else if (signalType === 'ice-candidate') {
    try {
      await pc.addIceCandidate(data);
    } catch (err) {
      if (!ignoreOfferMap.get(senderId)) {
        console.error('[webrtc] Failed to add ICE candidate:', err);
      }
    }
  }
}

/** Closes and forgets the peer connection for a given peer. */
export function closePeerConnection(peerUserId) {
  const pc = state.peerConnections[peerUserId];
  if (pc) {
    pc.onnegotiationneeded = null;
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    pc.close();
  }
  const peers = { ...state.peerConnections };
  delete peers[peerUserId];
  const remotes = { ...state.remoteStreams };
  delete remotes[peerUserId];
  ignoreOfferMap.delete(peerUserId);
  politeMap.delete(peerUserId);
  setState({ peerConnections: peers, remoteStreams: remotes });
  if (onRemoteStreamsChanged) onRemoteStreamsChanged(peerUserId);
}

/** Closes every peer connection (used when leaving a room). */
export function closeAllPeerConnections() {
  Object.keys(state.peerConnections).forEach(closePeerConnection);
}

// ------------------------------------------------------------------
// Local media: camera + microphone
// ------------------------------------------------------------------

function ensureLocalStreamObject() {
  if (!state.localStream) {
    setState({ localStream: new MediaStream() });
  }
  return state.localStream;
}

function replaceTrackForAllPeers(kind, newTrackOrNull) {
  Object.values(state.peerConnections).forEach((pc) => {
    const sender = pc.getSenders().find((s) => s.track && s.track.kind === kind);
    if (sender) sender.replaceTrack(newTrackOrNull);
  });
}

/** Turns the camera on. Requests permission if needed. */
export async function enableCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    const videoTrack = stream.getVideoTracks()[0];
    const localStream = ensureLocalStreamObject();

    // Remove any previous (stopped) video track before adding the new one.
    localStream.getVideoTracks().forEach((t) => localStream.removeTrack(t));
    localStream.addTrack(videoTrack);

    // For each peer: reuse an existing (empty) video sender if one
    // exists — e.g. left over from a previous "camera off" — otherwise
    // add a brand-new video track/sender.
    Object.values(state.peerConnections).forEach((pc) => {
      const videoSender = pc.getSenders().find((s) => s.track === null || (s.track && s.track.kind === 'video'));
      if (videoSender) {
        videoSender.replaceTrack(videoTrack);
      } else {
        pc.addTrack(videoTrack, localStream);
      }
    });

    setState({ cameraOn: true, errors: { ...state.errors, camera: null } });
    if (onLocalMediaChanged) onLocalMediaChanged();
  } catch (err) {
    console.error('[webrtc] Camera permission/error:', err);
    setState({
      cameraOn: false,
      errors: { ...state.errors, camera: 'Camera access was denied or unavailable. Check your browser permissions.' },
    });
  }
}

/** Turns the camera off and fully stops the hardware track. */
export function disableCamera() {
  if (state.localStream) {
    state.localStream.getVideoTracks().forEach((track) => {
      track.stop();
      state.localStream.removeTrack(track);
    });
  }
  replaceTrackForAllPeers('video', null);
  setState({ cameraOn: false });
  if (onLocalMediaChanged) onLocalMediaChanged();
}

export async function toggleCamera() {
  if (state.cameraOn) {
    disableCamera();
  } else {
    await enableCamera();
  }
}

/** Turns the microphone on (requests permission the first time). */
export async function enableMic() {
  try {
    const localStream = ensureLocalStreamObject();
    let audioTrack = localStream.getAudioTracks()[0];

    if (!audioTrack) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioTrack = stream.getAudioTracks()[0];
      localStream.addTrack(audioTrack);
      Object.values(state.peerConnections).forEach((pc) => {
        const hasAudioSender = pc.getSenders().some((s) => s.track && s.track.kind === 'audio');
        if (!hasAudioSender) pc.addTrack(audioTrack, localStream);
      });
    }

    audioTrack.enabled = true;
    setState({ micOn: true, errors: { ...state.errors, mic: null } });
    if (onLocalMediaChanged) onLocalMediaChanged();
  } catch (err) {
    console.error('[webrtc] Microphone permission/error:', err);
    setState({
      micOn: false,
      errors: { ...state.errors, mic: 'Microphone access was denied or unavailable. Check your browser permissions.' },
    });
  }
}

/** Mutes the microphone (keeps the track alive, just disables it). */
export function disableMic() {
  if (state.localStream) {
    state.localStream.getAudioTracks().forEach((track) => {
      track.enabled = false;
    });
  }
  setState({ micOn: false });
  if (onLocalMediaChanged) onLocalMediaChanged();
}

export async function toggleMic() {
  if (state.micOn) {
    disableMic();
  } else {
    await enableMic();
  }
}

// ------------------------------------------------------------------
// Screen sharing
// ------------------------------------------------------------------

export async function startScreenShare() {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });

    // Tag the stream id so remote peers can distinguish it from the
    // camera stream inside `ontrack` (see the `isScreen` heuristic above).
    const taggedStream = new MediaStream();
    Object.defineProperty(taggedStream, 'id', { value: `screen-${state.userId}`, writable: false });
    stream.getTracks().forEach((t) => taggedStream.addTrack(t));

    setState({ screenStream: taggedStream, screenSharing: true, errors: { ...state.errors, screenShare: null } });

    Object.values(state.peerConnections).forEach((pc) => {
      taggedStream.getTracks().forEach((track) => pc.addTrack(track, taggedStream));
    });

    // If the user stops sharing via the browser's native "Stop
    // sharing" control (rather than our in-app button), react to it.
    const [screenVideoTrack] = taggedStream.getVideoTracks();
    screenVideoTrack.onended = () => stopScreenShare();

    if (onLocalMediaChanged) onLocalMediaChanged();
  } catch (err) {
    // Includes the user cancelling the share-picker dialog.
    console.warn('[webrtc] Screen share not started:', err);
    setState({ screenSharing: false, errors: { ...state.errors, screenShare: null } });
  }
}

export function stopScreenShare() {
  if (state.screenStream) {
    state.screenStream.getTracks().forEach((track) => {
      track.stop();
      Object.values(state.peerConnections).forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track === track);
        if (sender) pc.removeTrack(sender);
      });
    });
  }
  setState({ screenStream: null, screenSharing: false });
  if (onLocalMediaChanged) onLocalMediaChanged();
}

// ------------------------------------------------------------------
// Full cleanup (used on "leave room")
// ------------------------------------------------------------------

export function stopAllLocalMedia() {
  if (state.localStream) {
    state.localStream.getTracks().forEach((t) => t.stop());
  }
  if (state.screenStream) {
    state.screenStream.getTracks().forEach((t) => t.stop());
  }
  setState({ localStream: null, screenStream: null, cameraOn: false, micOn: false, screenSharing: false });
}
