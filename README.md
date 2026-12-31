<div align="center">

<img src="docs/icon.png" width="110" alt="Upright" />

# Healthbar

**Fix your posture while you work — using the motion sensors in your AirPods.**

[![macOS](https://img.shields.io/badge/macOS-14%2B-black?logo=apple&logoColor=white)](https://www.apple.com/macos/)
[![Swift](https://img.shields.io/badge/Swift-5.9-orange?logo=swift&logoColor=white)](https://swift.org)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

</div>

Upright sits in your menu bar, reads your AirPods' head-motion sensors, and
nudges you the moment your neck starts to slouch toward the screen.

## Install

Homebrew (downloads a prebuilt app — nothing to compile):

```bash
brew install --cask harshagv/tap/upright
```

Then launch **Upright** from Launchpad/Spotlight; it lives in the menu bar.

From source (requires macOS 14+ and the Xcode Command Line Tools —
`xcode-select --install`; a full Xcode install is not required):

```bash
git clone https://github.com/harshagv/healthbar.git
cd healthbar && make run
```

## First run

1. Open Upright and allow notifications when macOS asks.
2. Connect your AirPods (Pro, 3rd gen, Max, or Beats Fit Pro).
3. Click the menu-bar icon → **Start monitoring**, then allow the Motion prompt.
4. Sit up straight, then click **Calibrate**.
5. Slouch and you'll get a nudge.

## Features

- Reads head pitch via Apple's Core Motion — no extra hardware.
- One-tap calibration of your upright posture baseline.
- Nudges via in-ear sound, an optional spoken cue, and a macOS notification.
- Live stats and a 7-day history chart.
- Tunable sensitivity, hold time, cooldown, and alert sound.
- Start at login. Fully local — nothing leaves your Mac.

## Settings

| Setting | Description |
| --- | --- |
| Sensitivity | How far your head must drop before it counts as slouching |
| Hold before alert | How long you must slouch before being nudged |
| Alert cooldown | Minimum gap between nudges |
| Alert sound | Pick the system sound (with preview) |
| Sound / Spoken / Notification | Toggle each cue on or off |
| Reverse detection | Flip if alerts fire when you sit up instead of slouch |
| Start at login | Launch Upright automatically |

## How it works

Modern AirPods expose a 9-axis IMU through `CMHeadphoneMotionManager` — the data
behind Spatial Audio head tracking. Upright streams your head pitch, captures
an upright posture baseline when you calibrate, filters the signal, and flags a slouch
when your head stays dropped past your threshold for a few seconds. Sit back up and
there is no nudge. Take the AirPods out and it starts afresh when they are back,
from the same baseline. There's no API to buzz AirPods, so the nudge is an in-ear
sound/voice cue.

## Compatibility

macOS 14+ on Apple Silicon. AirPods Pro (1st/2nd gen), AirPods (3rd gen),
AirPods Max, or Beats Fit Pro.

## Releasing & publishing to Homebrew

Upright and MiniMe are distributed as **Homebrew Casks** — prebuilt apps that a GitHub
Actions workflow compiles and attaches to each release, so end users never need
Xcode or the Command Line Tools. Two GitHub repos are involved:

- **`harshagv/healthbar`** — this repo (app source, the release workflow at
  [`.github/workflows/release.yml`](.github/workflows/release.yml), and
  reference copies of the casks in [`Casks/`](Casks)).
  Pushing a `v*` tag builds **every app under `apps/`** and attaches a
  `<App>.zip` and a `<App>.dmg` for each to the one release, so
  [the releases page](https://github.com/harshagv/healthbar/releases) carries
  installable bundles for Upright and MiniMe alike. Tag a single app with
  `<app>-v<version>` (e.g. `minime-v0.1.0`) to release just that one.
- **`harshagv/homebrew-tap`** — the tap that actually serves the cask.
  `brew install --cask harshagv/tap/upright` expands to *"clone repo
  `harshagv/homebrew-tap`, install `Casks/upright.rb`"* — Homebrew reads that
  repo over the network, **not** the copy in this one.

### One-time tap setup

Create the tap repo and seed it with the casks:

```bash
gh repo create harshagv/homebrew-tap --public -d "Homebrew tap for Upright" --clone
cd homebrew-tap
mkdir -p Casks
cp ~/Documents/healthbar/Casks/*.rb Casks/
git add Casks && git commit -m "Add casks" && git push -u origin main
```

### Cutting a release

1. Put `[release]` in the message of the last commit you push to `main`:

   ```bash
   git commit -m "Keep the nudge quiet after sitting up [release]"   # or [release:minor], [release:major]
   git push
   ```

   The **Build & Release** workflow raises each app's version from its latest
   release, builds it, tags it, **creates the GitHub release** with the zip and dmg
   attached, and commits the new versions to `Info.plist`. There is nothing to bump
   by hand.

   For one app, or without a commit: **Actions → Build & Release → Run workflow**
   from `main`, with *publish* ticked. To pick the version yourself, push a tag:
   `v0.2.0` releases every app as 0.2.0, `minime-v0.2.0` only MiniMe.

2. Wait for the workflow to finish, then sync the casks. The helper script finds the
   newest published version, downloads its zip, computes the `sha256`, rewrites the
   cask, commits it here and in the tap, and pushes both:

   ```bash
   TAP_DIR=~/Documents/homebrew-tap scripts/update-cask.sh           # Upright
   TAP_DIR=~/Documents/homebrew-tap scripts/update-cask.sh MiniMe
   ```

   (Run it without `TAP_DIR` to update only the local cask. To pin a version other
   than the newest: `scripts/update-cask.sh Upright 0.1.1`.)

3. Check what people will get. The first command downloads the zip and compares its
   checksum without installing anything:

   ```bash
   brew update && brew fetch --cask harshagv/tap/upright
   brew audit --cask harshagv/tap/upright
   brew upgrade --cask harshagv/tap/upright      # or: brew install --cask …
   ```

### Fixing a bad release

Release the next version. Don't delete a version and cut it again: the cask pins the
checksum of that very zip, no two builds give the same one, and people who have the
bad build would never be offered the good one. The workflow refuses to replace a zip
that is already published.

To take a bad release down until the next one is ready, delete it but leave its tag,
so that the number is not used again. Then point the cask back at the newest release
that is left:

```bash
gh release delete v0.1.2 --yes
TAP_DIR=~/Documents/homebrew-tap scripts/update-cask.sh
```

If it was a `v*` release of every app, update each cask, and release the next version
with a `v*` tag as well. Nothing else says that MiniMe had got that far, so
`[release]` would take it back to a lower number.

> The build is **ad-hoc signed** (no Apple Developer ID), so on first launch
> macOS Gatekeeper may warn the app is unverified. The cask's caveats show the
> one-time `xattr -dr com.apple.quarantine` fix. For a warning-free install,
> sign with a Developer ID and notarize in the workflow.

## Contributing

PRs welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © harshagv
