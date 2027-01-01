# Snap Vanish

Snap your fingers on camera and dissolve into dust. Your mic mutes, the room
behind you stays. Snap again and the dust flies back.

Works on **Google Meet** and **Microsoft Teams** on the web. See
[Zoom](#zoom) below.

---

## Install

1. Download `snap-vanish-<version>.zip` from the
   [Releases page](https://github.com/harshagv/healthbar/releases), or from the
   **Artifacts** section of any
   [Actions run](https://github.com/harshagv/healthbar/actions) if you want the
   latest build. Downloads from Actions need a GitHub login.
2. Unzip it.
3. Open `chrome://extensions`.
4. Turn on **Developer mode** (top-right toggle).
5. Click **Load unpacked** and choose the unzipped `snap-vanish-<version>`
   folder — the one containing `manifest.json`.
6. Join a Meet or Teams call and allow camera access as usual.

Your room is learned quietly during the call, but only the parts that can be
seen: lean to both sides, or roll your chair aside, to show what is behind you,
or use **Capture empty room**. The popup shows how far it is; at 100% you can
vanish.

After an update, reload meeting tabs that are still open. Until then the call
goes on with your plain camera. If you were gone at that moment you stay gone,
through the reload as well, and a snap brings you back.

### Building it yourself

```bash
./scripts/fetch-vendor.sh    # downloads MediaPipe (~18MB) into src/vendor/
```

Then **Load unpacked** this folder directly. The download is a one-off; after
that the extension is fully offline. The versions it fetched are noted in
`src/vendor/VERSION`.

### Releasing

Bump `version` in `manifest.json` first, then tag that commit
`snap-vanish-v<that version>`. CI refuses a tag that doesn't match the manifest.

---

## Using it

| | |
|---|---|
| **Snap** | Thumb and middle finger together, then flick. Vanish or reappear. |
| **Shortcut** | `Cmd/Ctrl + Shift + Y` — same thing without the gesture, also from another tab. The camera must have been on once in the call. A `!` on the toolbar button means it didn't work; the popup says why. |
| **Popup** | On/off, **Snap now**, sensitivity, dust duration and direction |
| **Capture empty room** | Click it, then step out of frame: you have 5 seconds. Gives the cleanest result. |

**Gone is gone, until you come back** or close the tab. Reloading the page, a
crash or joining another meeting in the same tab doesn't bring you back: the new
page gets neither camera nor microphone before it knows that you are gone. The
others then see your room as it was when you vanished. The toolbar button says
`OFF` all the while. Once back, the room has to be learned again before you can
vanish the next time.

Vanishing is refused while the room behind you isn't known yet, and the popup
says what to do about it. Capturing is refused while somebody is in the picture,
and while you are gone.

**Switched off** in the popup, the extension steps aside: you come back if you
were gone, the camera goes straight through, the models stop, its microphone
is released, and snaps and the shortcut do nothing.

Settings belong to this computer. What you change on another one has no effect
here, least of all on a call you are gone from.

---

## How it works

**The stream swap.** A tiny script in the page's own world intercepts
`getUserMedia` and hands the meeting a canvas instead of the camera. The
compositing runs in the extension's isolated world, where the extension's CSP
applies rather than Meet's.

**Three realms, for a reason.** MediaPipe cannot run in a content script at
all. It loads its WASM glue with a `<script>` tag, which always executes in the
*page's* realm, then checks `self.ModuleFactory` to confirm it registered — and
in an isolated world those are different globals, so the check fails with
`ModuleFactory not set.` every time, no matter how the files are hosted.

So the models run in a **classic Worker built from a blob**. The bundle, WASM
and models are handed over as same-origin blob URLs and `ArrayBuffer`s, so
nothing crosses an origin — Meet's `script-src` allows `blob:`, which is what
makes the route viable. The worker is classic rather than a module worker on
purpose: module workers have no `importScripts`.

That alone isn't enough, though. In a worker MediaPipe loads its glue with
`importScripts`, which is a **Trusted Types sink** — and a blob worker inherits
the creating document's CSP, where Meet sets `require-trusted-types-for
'script'`. Passing a plain string URL is refused.

The way through is that MediaPipe guards the call:

```js
if (e && await Wo(e), !self.ModuleFactory) throw Error("ModuleFactory not set.")
```

With a falsy `wasmLoaderPath` it never calls `importScripts` and only checks
that `ModuleFactory` exists. So `vision_wasm_internal.js` is concatenated onto
the front of the worker source before the blob is made: the glue runs as part
of the worker's own top-level script, its `var ModuleFactory` becomes
`self.ModuleFactory`, and no script sink is touched. The `.wasm` binary is
still found because MediaPipe's own `locateFile` returns our `wasmBinaryPath`
for anything ending in `.wasm`.

Inference is therefore asynchronous, which keeps segmentation off the main
thread. The room is only ever learned from the very frame a mask was computed
from. Paired with a later frame, it would let the edge of a moving person into
the room.

**The empty room.** The brief asked for AI to paint in the background.
Generative inpainting good enough to fool anyone is hundreds of megabytes and
seconds per frame, and this has to hold 30fps alongside a video call. So Snap
Vanish *remembers* your room instead of *imagining* it: every frame, pixels the
segmenter marks as background are blended into a persistent plate. Once you have
leaned to both sides far enough to uncover what is behind you, that plate is a
genuine, sharp photograph of the room. Small gaps get filled from their
neighbours; while more than 15% of what is behind you is missing, vanishing is
refused.

The result is a real empty room rather than a blurred silhouette or a plausible
hallucination — and it's your actual room, so it matches the lighting.

**The snap.** A snap has a specific two-beat shape: thumb and middle fingertip
pressed together, then the middle finger whipping off toward the palm within
about a quarter of a second (a bit more or less with the sensitivity).
Requiring both beats is what stops typing and waving from firing it. Distances
are measured relative to hand size, so it behaves the same near or far from the
lens. The mic is used only to *confirm* — a sharp 2–8kHz transient within
~250ms of the gesture, before or after. Sound alone never triggers anything; a
closing door would do it.

**Privacy.** No network calls at runtime. The models ship inside the zip, video
and audio stay in the tab, and nothing but your settings is written to disk.
While you are gone, Chrome's memory holds one picture of your empty room, for
the case that the page is reloaded. It is dropped when you come back, close the
tab or quit Chrome.

---

## Limits worth knowing

**Zoom.** <a name="zoom"></a>Meet and Teams request the camera through
`getUserMedia`, which is what makes the swap possible. Zoom's web client runs a
largely obfuscated WASM pipeline that often bypasses that path. The matcher is
included and it may work, but treat Zoom as unsupported.

**The mute button's appearance.** Vanishing sets `enabled = false` on every
microphone track the meeting has, copies and later ones included, so it
genuinely receives silence — that part is reliable. Whatever you or the app do
to the mute button meanwhile applies once you are back: if you were muted, you
stay muted. But the app's own mic button doesn't know, so it keeps showing you
as live while you are gone.

**Also press the app's mute key**, off unless you tick it in the popup, makes the
button follow: if you were on air, Snap Vanish fires the app's mute hotkey half a
second after you vanished, and again when you are back. That key is a toggle. Use
the app's button at about the same moment and the two cancel out, so check your
mic when you are back. The key is fired only once the app has been seen
switching the microphone itself, which means after you have used its mute button
once in the call. An app that mutes in some other way is left alone, and one
that checks `isTrusted` on key events ignores it.

**Moving the camera.** The plate assumes a fixed camera. Bump the laptop and
the remembered room no longer lines up — hit **Capture empty room** and step out
of frame, or just wait for it to relearn.

**Another camera.** Each camera has a room of its own. Switch to one whose room
isn't known while you are gone, and the others get the last known room, or black,
until you come back.

**Without the models.** If `src/vendor/` is empty the extension still loads: the
shortcut and **Snap now** work, and the person mask falls back to differencing
against a captured plate. Nothing can check then that you have left the picture
when the room is captured. Gesture detection needs the models.

---

## Layout

```
manifest.json
src/
  page/shim.js        MAIN world — intercepts getUserMedia, owns the output canvas
  content.js          isolated world — the capture → segment → composite loop
  lib/
    settings.js       defaults, storage, sensitivity → thresholds
    plate.js          the learned empty room
    dust.js           dissolve front + particle system
    snap.js           two-beat snap gesture state machine
    audio.js          2–8kHz transient detector (confirmation only)
  popup/              on/off, Snap now, sensitivity, duration, direction
  sw.js               keyboard shortcut routing, toolbar badge, who is gone in which tab
  vendor/             MediaPipe — fetched, never committed
scripts/fetch-vendor.sh
.github/workflows/extensions.yml     (at the root of the repo)
```

## Licence

MIT
