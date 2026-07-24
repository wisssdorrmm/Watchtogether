# WatchTogether

A private, mobile-first virtual watch-party app. Create a room, share the
code, and hang out with camera, mic, chat, and screen sharing — all
peer-to-peer over WebRTC, with Supabase handling accounts, room state,
chat storage, and WebRTC signaling.

This is a **real, functional MVP** — no fake participants, no fake chat,
no fake video. Everything you see is backed by an actual Supabase project
and actual browser media APIs.

---

## 1. Opening the project in VS Code

1. Unzip / copy the `WatchTogether` folder anywhere on your machine.
2. Open VS Code → `File > Open Folder…` → select `WatchTogether`.
3. You should see:

```
WatchTogether/
├── index.html
├── css/
│   └── styles.css
├── js/
│   ├── config.js
│   ├── supabase-client.js
│   ├── state.js
│   ├── auth.js
│   ├── rooms.js
│   ├── participants.js
│   ├── chat.js
│   ├── webrtc.js
│   └── app.js
├── assets/
└── README.md
```

No `npm install` is required. There is no build step. The Supabase
client library is loaded straight from a CDN as an ES module.

---

## 2. Project structure — what each file does

| File | Responsibility |
|---|---|
| `index.html` | All 4 screens (Home, Create Room, Join Room, Watch Room) plus chat/invite/settings/leave overlays. One page, sections shown/hidden by JS. |
| `css/styles.css` | The entire visual design system (dark theme, purple accent) matching the uploaded screens. |
| `js/config.js` | Supabase URL/anon key, STUN server, timing constants. The one file to touch if you ever change Supabase projects. |
| `js/supabase-client.js` | Creates the single shared Supabase client used everywhere. |
| `js/state.js` | Centralized app state (current page, user, room, participants, messages, media, peer connections, overlays) + a tiny pub/sub so the UI re-renders on change. |
| `js/auth.js` | Supabase Anonymous Sign-In, session bootstrapping. |
| `js/rooms.js` | Create room / join room / validation / participant row management / heartbeat. |
| `js/participants.js` | Realtime subscription to the `participants` table; keeps the in-memory participant list in sync across devices; stale-participant cleanup. |
| `js/chat.js` | Realtime subscription to the `messages` table; sending/loading chat. |
| `js/webrtc.js` | Camera, microphone, screen share (via `getUserMedia` / `getDisplayMedia`), and all WebRTC peer-connection + signaling logic. |
| `js/app.js` | The only file that touches the DOM. Wires buttons/forms to the modules above and re-renders the UI whenever state changes. |

---

## 3. How Supabase is connected

`js/config.js` contains your Supabase project URL and **public anon key**:

```js
export const SUPABASE_URL = 'https://cnujzcemzescjdzmbukf.supabase.co';
export const SUPABASE_ANON_KEY = 'eyJ...'; // public anon key only
```

`js/supabase-client.js` creates one shared client from these values:

```js
export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
```

Every other module imports `supabase` from this file — there is exactly
one client instance in the whole app.

The app uses your **existing** tables exactly as defined, with no schema
changes:

- `rooms` (`id`, `room_code`, `room_name`, `created_by`, `created_at`)
- `participants` (`id`, `room_id`, `user_id`, `name`, `joined_at`, `last_seen_at`)
- `messages` (`id`, `room_id`, `user_id`, `sender_name`, `message`, `created_at`)
- `signaling` (`id`, `room_id`, `sender_id`, `receiver_id`, `signal_type`, `signal_data`, `created_at`)

### ⚠️ Row Level Security (RLS) — please check this

If RLS is enabled on these tables (recommended for a public anon key),
make sure there are policies that allow the `anon` role to:

- `rooms`: `INSERT` and `SELECT`
- `participants`: `INSERT`, `SELECT`, `UPDATE`, `DELETE` (delete is needed so users can remove themselves on leave)
- `messages`: `INSERT`, `SELECT`
- `signaling`: `INSERT`, `SELECT` (select only needs to work for the `receiver_id = auth.uid()` row, via Realtime)

Also confirm **Realtime** is turned on (Database → Replication) for
`participants`, `messages`, and `signaling` — the app subscribes to
`postgres_changes` on all three.

If something isn't working, this is the first place to check — a
missing RLS policy will fail silently in the network tab with a 401/403,
and the app will show a generic error toast.

### How anonymous authentication works

On first load, `auth.js` calls `supabase.auth.getSession()`. If no
session exists yet, it calls `supabase.auth.signInAnonymously()`, which
creates a real (but account-less) Supabase user and a persisted session
in the browser. That user's UUID (`state.userId`) is used everywhere as
the person's identity — as `created_by` on rooms, `user_id` on
participants/messages, and as the WebRTC peer ID for signaling.

The session persists in the browser (via `localStorage`, handled
internally by supabase-js), so refreshing the page keeps the same
identity. A different browser / device / incognito window gets its own
anonymous identity — which is exactly what you want for testing
multi-device rooms.

---

## 4. Running the app locally

Because `index.html` loads JavaScript as ES modules (`<script
type="module">`) and fetches a module from a CDN, **you must serve the
folder over HTTP** — opening `index.html` directly via `file://` will
not work (browsers block ES module imports from the filesystem).

Pick whichever of these you already have:

**Option A — VS Code "Live Server" extension**
1. Install the "Live Server" extension.
2. Right-click `index.html` → "Open with Live Server".

**Option B — Python (built into macOS/Linux, easy on Windows too)**
```bash
cd WatchTogether
python3 -m http.server 5500
```
Then open `http://localhost:5500` in your browser.

**Option C — Node**
```bash
cd WatchTogether
npx serve .
```

Any static file server works — the app makes no server-side assumptions.

---

## 5. Creating a room

1. Open the app → tap **Create Room**.
2. Enter a room name and your display name.
3. Tap **Create Room**. This:
   - Ensures you have an anonymous Supabase session.
   - Generates a short, unique room code (e.g. `X7K2QP`).
   - Inserts a row into `rooms`.
   - Inserts you into `participants`.
   - Takes you to the Watch Room.
4. Your room code is shown at the top of the Watch Room, and via the
   **Invite** tile / gear icon → Invite.

---

## 6. Joining a room

1. Open the app → tap **Join Room**.
2. Enter the room code you were given, and your display name.
3. Tap **Join Room**. If the code doesn't match any room, you'll see a
   clear "Room not found" error instead of getting stuck.
4. On success, you're added to `participants` and taken into the Watch
   Room, where you'll appear for everyone else in real time.

Opening an invite link (e.g. `http://localhost:5500/?room=X7K2QP`)
pre-fills the room code on the Join Room screen automatically.

---

## 7. Testing with two different devices

1. Start your local server (see §4) and find your computer's local
   network IP address (e.g. `192.168.1.42`) — on macOS: `ipconfig
   getifaddr en0`; on Windows: `ipconfig`.
2. On your **first** device (e.g. laptop), open
   `http://localhost:5500` and create a room.
3. On a **second** device (e.g. phone) connected to the **same Wi-Fi**,
   open `http://<your-computer-ip>:5500` and join using the room code.
4. You should see the second participant appear in the first device's
   participant list within a second or two (Supabase Realtime), and
   vice versa.
5. Turn on camera/mic on one device and confirm the video/audio shows
   up on the other device once the peer connection finishes
   negotiating (usually 1–3 seconds).

> Most browsers require a **secure context** (`https://` or
> `localhost`) to grant camera/microphone/screen-share permissions. If
> you test across two physical devices over plain `http://<lan-ip>`,
> Chrome and Safari on the *second* device may block media permissions.
> Two easy fixes: use a tool like `ngrok`/`localtunnel` to get an HTTPS
> URL, or test with two browser windows/profiles on the same machine
> (both hit `localhost`, which counts as secure).

---

## 8. Testing camera and microphone

1. In the Watch Room, tap the **Camera** button in the bottom toolbar.
2. Your browser will prompt for camera permission the first time —
   allow it. Your own video preview appears in your participant tile.
3. Tap **Camera** again to turn it off — this fully stops the camera
   hardware track (the camera indicator light should turn off).
4. Tap **Mic** to enable your microphone (again, first time prompts for
   permission). Tap again to mute — this disables the audio track
   without releasing the hardware, so unmuting is instant.
5. If you deny permission, you'll see a toast explaining that camera/mic
   access was denied — the button state won't get stuck "on".

---

## 9. Testing screen sharing

1. Tap **Share** in the toolbar, or **Share Screen** in the empty
   screen-share area.
2. Your browser shows its native screen/window/tab picker — choose
   what to share.
3. The shared content appears in the main content area for you (a
   local preview) and, via WebRTC, for every other participant.
4. Tap **Stop Sharing** (or use the browser's own "Stop sharing" bar)
   to end it — the empty state returns for everyone.
5. Cancelling the picker dialog is handled gracefully — the app just
   stays in its previous state with no crash or stuck loading spinner.

---

## 10. Browser permissions required

- **Camera** — for the camera toggle.
- **Microphone** — for the mic toggle.
- **Screen/window/tab capture** — for screen sharing.
- **Clipboard write** — for the "Copy room code" / "Copy invite link"
  buttons (falls back to a friendly error toast if unavailable).

All of these are requested only when the corresponding feature is
actually used — never on page load.

---

## 11. How the real-time pieces fit together

- **Participants**: `participants.js` loads the current room's rows
  once, then subscribes to `postgres_changes` (`INSERT` / `UPDATE` /
  `DELETE`) filtered to the room. A periodic heartbeat
  (`last_seen_at`) plus a client-side stale sweep removes participants
  who disappeared without a clean "leave" (closed laptop lid, crashed
  tab, etc.).
- **Chat**: `chat.js` loads message history once, then subscribes to
  new `INSERT`s on `messages`, filtered to the room.
- **WebRTC signaling**: `webrtc.js` subscribes to `INSERT`s on
  `signaling` filtered to rows where `receiver_id` is *you*. Offers,
  answers, and ICE candidates are exchanged this way — actual audio,
  video, and screen-share media never touch Supabase; it's strictly
  peer-to-peer, using the public Google STUN server
  (`stun:stun.l.google.com:19302`) for NAT traversal.
- **"Perfect negotiation"**: because any two participants might try to
  connect to each other at the same moment (e.g. both react to a new
  participant appearing), `webrtc.js` uses the standard
  ["perfect negotiation"](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Perfect_negotiation)
  pattern with a deterministic "polite" peer (based on comparing user
  IDs) to resolve any offer/answer collisions without duplicate
  connections.

---

## 12. Known limitations (by design, for an MVP)

- **No TURN server.** Only a STUN server is configured, per the
  original spec. On very restrictive networks (some corporate
  firewalls, certain mobile carriers) peer-to-peer connections can fail
  to establish. Adding a TURN server (e.g. via Twilio, Cloudflare, or
  `coturn`) to `ICE_SERVERS` in `js/config.js` fixes this — nothing else
  needs to change.
- **Mesh topology.** Every participant connects directly to every
  other participant. This works great for small groups (2–6 people)
  but doesn't scale to large rooms — a proper SFU (e.g. LiveKit,
  mediasoup) would be a future upgrade.
- **Remote mute indicator** shows a simplified state, since the
  `participants` table doesn't store per-user mic/camera state. The
  video feed itself is always accurate (a stopped camera track simply
  stops sending video), but the little mic icon on a remote tile is
  currently cosmetic.
- **Stale-participant cleanup** is time-based (client-side sweep +
  heartbeat) rather than using Supabase's Presence feature, to keep the
  implementation aligned with the fixed table schema.

---

## 13. Troubleshooting

| Symptom | Likely cause |
|---|---|
| Blank page / console error about modules | You opened `index.html` via `file://`. Serve it over HTTP (see §4). |
| "Could not connect" toast on load | Check `SUPABASE_URL`/`SUPABASE_ANON_KEY` in `js/config.js`, and your network connection. |
| Room not found when joining | Double check the code; codes are case-insensitive but must match exactly. |
| Participants don't appear on the other device | Check Realtime is enabled for the `participants` table in Supabase, and check RLS policies (§3). |
| Camera/mic button does nothing | Check the browser's site permissions (address bar padlock) — a previous "block" choice will silently fail future prompts. |
| Video never connects between two devices | Likely a NAT traversal issue — see the TURN server note in §12. Check the browser console for `[webrtc] connection with ...: failed`. |

---

Built with vanilla HTML/CSS/JS + Supabase (Auth, Database, Realtime) +
WebRTC. No frameworks, no build step.
