/* Snap Vanish — settings (isolated world).
 * Classic scripts in one content_scripts entry share a global, so each lib
 * file hangs itself off window.SV rather than using modules. */
(() => {
  'use strict';
  const SV = (globalThis.SV = globalThis.SV || {});

  SV.DEFAULTS = {
    enabled: true,
    /** 0..1. Higher = easier to trigger. Maps to gesture thresholds. */
    sensitivity: 0.5,
    /** How long the dissolve takes, ms. */
    dustDurationMs: 1400,
    /** right | left | up | scatter */
    dustDirection: 'right',
    /** Require a click transient from the mic to confirm the gesture. */
    requireAudioConfirm: true,
    /** Mute the mic as part of vanishing. */
    muteOnVanish: true,
    /**
     * Also send the meeting app's own mute hotkey so its UI agrees. Off, because
     * that key is a toggle: if you press the app's button at about the same
     * moment, the two cancel out, and you come back on air.
     */
    syncAppMuteButton: false,
  };

  /**
   * Kept on this computer, not in chrome.storage.sync. Synced, they changed
   * here as soon as you changed them anywhere else: switching Snap Vanish off on
   * another computer brought you back, on air, in a call you were gone from.
   */
  const AREA = 'local';

  SV.settings = { ...SV.DEFAULTS };

  /** Between pressing "Capture empty room" and the picture: time to step away. */
  SV.CAPTURE_COUNTDOWN_MS = 5000;

  const listeners = new Set();
  SV.onSettingsChange = (fn) => listeners.add(fn);

  function apply(values) {
    Object.assign(SV.settings, values);
    for (const fn of listeners) {
      try { fn(SV.settings); } catch (e) { console.warn('[SnapVanish]', e); }
    }
  }

  SV.loadSettings = async () => {
    try {
      const stored = await chrome.storage[AREA].get(SV.DEFAULTS);
      apply(stored);
    } catch (_) {
      // Storage can be unavailable in a torn-down frame; defaults are fine.
    }
    return SV.settings;
  };

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== AREA) return;
      const next = {};
      // A setting that was removed arrives without a new value.
      for (const [k, v] of Object.entries(changes)) next[k] = v.newValue ?? SV.DEFAULTS[k];
      apply(next);
    });
  }

  /** Sensitivity 0..1 → concrete gesture thresholds. */
  SV.thresholds = () => {
    const s = SV.settings.sensitivity;
    return {
      // Thumb/middle must come this close (relative to hand size) to arm.
      pinch: 0.28 + s * 0.22,
      // How fast the middle finger must snap toward the palm, in hand-widths/s.
      flickSpeed: 7.0 - s * 3.5,
      // Window in which the flick must follow the pinch.
      flickWindowMs: 180 + s * 160,
      // Audio transient must land within this of the visual flick.
      audioWindowMs: 220 + s * 180,
    };
  };
})();
