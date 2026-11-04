# Snap Vanish

Snap your fingers on camera and dissolve into dust. Your mic mutes, the room
behind you stays. Snap again and the dust flies back.

Works on **Google Meet** and **Microsoft Teams** on the web. See
[Zoom](#zoom) below.

---

## Install

1. Download `snap-vanish-<version>.zip` from the
   [Releases page](../../releases), or from the **Artifacts** section of any
   [Actions run](../../actions) if you want the latest build.
2. Unzip it.
3. Open `chrome://extensions`.
4. Turn on **Developer mode** (top-right toggle).
5. Click **Load unpacked** and choose the unzipped `snap-vanish-<version>`
   folder — the one containing `manifest.json`.
6. Join a Meet or Teams call and allow camera access as usual.

The first few seconds of a call are spent quietly learning your room. The
popup shows how much of it is known.

### Building it yourself

```bash
./scripts/fetch-vendor.sh    # downloads MediaPipe (~30MB) into src/vendor/
```

Then **Load unpacked** this folder directly. The download is a one-off; after
that the extension is fully offline.

---

## Using it

| | |
|---|---|
| **Snap** | Thumb and middle finger together, then flick. Vanish or reappear. |
| **Shortcut** | `Cmd/Ctrl + Shift + Y` — same thing, no camera needed |
| **Popup** | On/off, **Snap now**, sensitivity, dust duration and direction |
| **Capture empty room** | Step out of frame, click it. Gives the cleanest result. |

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

Inference is therefore asynchronous and the mask trails by one frame — about
33ms at 30fps, invisible in practice, and it keeps segmentation off the main
thread.

**The empty room.** The brief asked for AI to paint in the background.
Generative inpainting good enough to fool anyone is hundreds of megabytes and
seconds per frame, and this has to hold 30fps alongside a video call. So Snap
Vanish *remembers* your room instead of *imagining* it: every frame, pixels the
segmenter marks as background are blended into a persistent plate. Within a few
seconds of normal movement that plate is a genuine, sharp photograph of the
room. Pixels you never moved away from get filled from their neighbours.

The result is a real empty room rather than a blurred silhouette or a plausible
hallucination — and it's your actual room, so it matches the lighting.

**The snap.** A snap has a specific two-beat shape: thumb and middle fingertip
pressed together, then the middle finger whipping off toward the palm within
about 200ms. Requiring both beats is what stops typing and waving from firing
it. Distances are measured relative to hand size, so it behaves the same near
or far from the lens. The mic is used only to *confirm* — a sharp 2–8kHz
transient within ~250ms of the gesture. Sound alone never triggers anything; a
closing door would do it.

**Privacy.** No network calls at runtime. The models ship inside the zip, video
and audio stay in the tab, and nothing is written to disk.

---

## Limits worth knowing

**Zoom.** <a name="zoom"></a>Meet and Teams request the camera through
`getUserMedia`, which is what makes the swap possible. Zoom's web client runs a
largely obfuscated WASM pipeline that often bypasses that path. The matcher is
included and it may work, but treat Zoom as unsupported.

**The mute button's appearance.** Vanishing sets `enabled = false` on your
audio track, so the meeting genuinely receives silence — that part is reliable.
But the app's own mic button doesn't know, so it may keep showing you as live.
Snap Vanish also fires the app's mute hotkey to keep the UI honest, which is
best-effort: apps that check `isTrusted` on key events will ignore it. Turn it
off in the popup if it fights you.

**Moving the camera.** The plate assumes a fixed camera. Bump the laptop and
the remembered room no longer lines up — step out of frame and hit **Capture
empty room**, or just wait for it to relearn.

**Without the models.** If `src/vendor/` is empty the extension still loads: the
shortcut and **Snap now** work, and the person mask falls back to differencing
against a captured plate. Gesture detection needs the models.

---

## Layout

```
manifest.json
src/
  page/shim.js        MAIN world — intercepts getUserMedia, owns the output canvas
  content.js          isolated world — the capture → segment → composite loop
  lib/
    settings.js       defaults, storage sync, sensitivity → thresholds
    plate.js          the learned empty room
    dust.js           dissolve front + particle system
    snap.js           two-beat snap gesture state machine
    audio.js          2–8kHz transient detector (confirmation only)
  popup/              on/off, Snap now, sensitivity, duration, direction
  sw.js               keyboard shortcut routing, toolbar badge
  vendor/             MediaPipe — fetched, never committed
scripts/fetch-vendor.sh
.github/workflows/package.yml
```

## Licence

MIT
