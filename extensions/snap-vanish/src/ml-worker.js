/*
 * Snap Vanish — MediaPipe worker.
 *
 * Why this file exists at all:
 *
 * MediaPipe Tasks loads its WASM glue by injecting a <script> tag, which
 * always runs in the *page's* JavaScript realm. It then checks
 * `self.ModuleFactory` to confirm the glue registered. Inside a content
 * script's isolated world those are two different globals, so the check always
 * fails with "ModuleFactory not set." — MediaPipe simply cannot initialise
 * there, no matter how the files are hosted.
 *
 * In a worker there is no document, so MediaPipe takes the `importScripts`
 * path instead, which evaluates in this worker's own global. The realm that
 * defines ModuleFactory is then the same one that reads it.
 *
 * This is a CLASSIC worker, deliberately. Module workers have no
 * `importScripts`, which would push MediaPipe back onto the script-tag path
 * and straight into the same failure. Dynamic `import()` still works in a
 * classic worker, which is how the bundle gets loaded below.
 *
 * ...but `importScripts` is a Trusted Types sink, and a blob worker inherits
 * the creating document's CSP. Meet sets `require-trusted-types-for 'script'`,
 * so passing it a plain string URL is refused outright.
 *
 * The way out is that MediaPipe guards the call:
 *
 *     if (e && await Wo(e), !self.ModuleFactory) throw Error("ModuleFactory not set.")
 *
 * With a falsy wasmLoaderPath it never calls importScripts and merely checks
 * that ModuleFactory exists. So the content script concatenates
 * vision_wasm_internal.js onto the front of this file before making the blob:
 * the glue runs as part of this worker's own top-level script, its
 * `var ModuleFactory` becomes `self.ModuleFactory`, and no script sink is ever
 * touched. The .wasm binary is still found because MediaPipe's own
 * `locateFile` returns our wasmBinaryPath for anything ending in .wasm.
 *
 * No 'use strict' here: this file is concatenated after the glue, so the
 * directive would no longer be in prologue position and would do nothing.
 */

let segmenter = null;
let handLandmarker = null;

/**
 * The canvases MediaPipe computes on. It would make its own, but then nobody
 * could ask whether their graphics context is still there: after a crash of the
 * graphics process inference goes on without an error, and every mask is empty.
 */
const canvases = [];
const graphicsLost = () => canvases.some((c) => c.getContext('webgl2')?.isContextLost());

/**
 * MediaPipe *consumes* the factory when it builds a task:
 *
 *     i = await self.ModuleFactory(...), self.ModuleFactory = self.Module = void 0
 *
 * Normally harmless, because it re-runs importScripts for the next task and
 * the glue redefines it. We deliberately skip that loader, so the factory
 * exists exactly once — the second task would fail with "ModuleFactory not
 * set." even though the first started a graph successfully. Keep a reference
 * and put it back before every build.
 */
let moduleFactory = null;

async function build(Task, modelBuffer, extra) {
  // GPU is much faster but unavailable on plenty of setups.
  for (const delegate of ['GPU', 'CPU']) {
    try {
      self.ModuleFactory = moduleFactory;
      const canvas = new OffscreenCanvas(1, 1);
      const task = await Task.createFromOptions(
        // Empty loader path on purpose — see the header. ModuleFactory is
        // already defined by the glue prepended to this file.
        { wasmLoaderPath: '', wasmBinaryPath: self.__svWasmBinary },
        {
          // modelAssetBuffer, not modelAssetPath: the models are handed over
          // as bytes so the worker never has to fetch anything.
          baseOptions: { modelAssetBuffer: new Uint8Array(modelBuffer), delegate },
          runningMode: 'VIDEO',
          canvas,
          ...extra,
        }
      );
      canvases.push(canvas);
      return task;
    } catch (err) {
      if (delegate === 'CPU') throw err;
    }
  }
}

self.onmessage = async (e) => {
  const msg = e.data;

  if (msg.type === 'init') {
    try {
      self.__svWasmBinary = msg.wasmBinaryUrl;

      if (typeof self.ModuleFactory !== 'function') {
        throw new Error('wasm glue did not define ModuleFactory — the loader was not prepended to this worker');
      }
      moduleFactory = self.ModuleFactory;

      // Dynamic import is not a Trusted Types sink, and blob: is allowed by
      // Meet's script-src, so this route stays open.
      const vision = await import(msg.bundleUrl);

      // Each on its own: either is worth having without the other. The segmenter
      // needs WebGL even on the CPU, the hand model does not.
      const problems = [];
      // The first line only: MediaPipe adds a page of source locations to it.
      const failed = (what) => (err) => { problems.push(`${what} (${String(err?.message || err).split('\n')[0]})`); return null; };
      segmenter = await build(vision.ImageSegmenter, msg.segModel, {
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      }).catch(failed('cannot tell you from the room, so vanishing needs a captured one'));
      handLandmarker = await build(vision.HandLandmarker, msg.handModel, {
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5,
      }).catch(failed('no gesture detection'));
      if (!segmenter && !handLandmarker) throw new Error(problems.join('; '));

      self.postMessage({ type: 'ready', masks: !!segmenter, note: problems[0] ?? null });
    } catch (err) {
      self.postMessage({ type: 'error', fatal: true, message: err?.message || String(err) });
    }
    return;
  }

  if (msg.type === 'frame') {
    const { bitmap, ts, wantHands } = msg;
    try {
      let mask = null, maskW = 0, maskH = 0, landmarks = null;

      if (segmenter) {
        const seg = segmenter.segmentForVideo(bitmap, ts);
        const masks = seg.confidenceMasks;
        if (masks && masks.length) {
          const mp = masks[masks.length - 1];   // last channel is the person
          // slice() copies out of WASM memory: the original view is reused by
          // the next inference and would be garbage by the time it lands.
          mask = mp.getAsFloat32Array().slice();
          maskW = mp.width;
          maskH = mp.height;
        }
        seg.close?.();
      }

      if (wantHands && handLandmarker) {
        const hr = handLandmarker.detectForVideo(bitmap, ts);
        landmarks = hr.landmarks;
        hr.close?.();
      }

      if (graphicsLost()) {
        self.postMessage({ type: 'error', fatal: true, message: 'the graphics process has restarted' });
        return;
      }

      bitmap.close();
      self.postMessage(
        { type: 'result', ts, mask, maskW, maskH, landmarks },
        mask ? [mask.buffer] : []
      );
    } catch (err) {
      try { bitmap.close(); } catch (_) {}
      self.postMessage({ type: 'error', fatal: false, message: err?.message || String(err) });
    }
  }
};
