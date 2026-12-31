# Contributing to Upright

Thanks for your interest in improving Upright! This project reads AirPods
motion sensors on macOS to help people fix their posture. Contributions of all
kinds are welcome — code, bug reports, docs, and ideas.

## Ways to contribute

- **Report bugs** — open an issue with your macOS version, AirPods model, and
  clear steps to reproduce.
- **Suggest features** — open an issue describing the use case.
- **Send pull requests** — fixes, features, docs, or tests.

## Development setup

**Requirements**

- macOS 14 or later
- Xcode (or a Swift 5.9+ toolchain) — check with `swift --version`
- Compatible AirPods for real testing: AirPods Pro (1st/2nd gen), AirPods
  (3rd gen), AirPods Max, or Beats Fit Pro
- For the tests: Node 22 or later, and Google Chrome for the browser ones

**Build & run**

```bash
make run        # build the .app bundle and launch it (quit a running copy first)
./build.sh      # build only → .build/.../Upright.app
make install    # copy to /Applications
make test       # every test suite; scripts/test.sh swift|js|tooling|e2e runs one
make clean      # remove .build
```

These build Upright; add `APP=MiniMe` to `make` for the other app.

The app must run as a signed `.app` bundle. `build.sh` handles ad-hoc signing for
local development; the notes at the top of it say why the `headphone-motion`
entitlement must stay out of that.

## Project layout

This repo holds more than one menu-bar app. Each lives under `apps/<Name>/` with
the same shape, and everything shared sits at the root.

```
apps/Upright/
  Sources/
    UprightApp.swift             # @main, hands over to AppDelegate
    AppDelegate.swift            # menu-bar icon and the panel under it
    AppState.swift               # view-model: wires motion → analysis → alerts
    HeadphoneMotionService.swift # CMHeadphoneMotionManager wrapper
    UprightAnalyzer.swift        # baseline, filtering, slouch detection
    AlertManager.swift           # sound + voice + notification
    AudioDeviceMonitor.swift     # CoreAudio output-device (AirPods) detection
    HistoryStore.swift           # persistent per-day posture history
    MenuContentView.swift        # SwiftUI menu UI (status, stats, history, settings)
  Resources/Info.plist           # bundle id, LSUIElement, NSMotionUsageDescription
  Resources/AppIcon.icns
  Tests/                         # Swift Testing suite
  Upright.entitlements           # headphone-motion — Developer ID builds ONLY

apps/MiniMe/
  Sources/                       # hydration + eye-break assistant
  Sources/Sprites/               # generated pixel-art frames (SwiftPM resource)
  Resources/Info.plist
  Tests/
  Art/source_adobe.png           # master sprite sheet, processed not shipped

Package.swift                    # one executable target per app
build.sh / Makefile              # assemble + sign any app: ./build.sh release <App>
scripts/slice_sprites.swift      # regenerates apps/MiniMe/Sources/Sprites/
scripts/update-cask.sh           # syncs an app's cask to a published release
scripts/test.sh                  # runs the test suites
scripts/tests/                   # tests for CI, packaging and the casks
```

Adding an app means creating `apps/<Name>/` with that layout and adding a target
plus product to `Package.swift`. `build.sh`, the `Makefile` and CI are all
generic over the app name and need no changes.

Upright is distributed as a Homebrew **cask** of a prebuilt app built by
[`.github/workflows/release.yml`](.github/workflows/release.yml). The cask lives
in the shared tap repo
[`harshagv/homebrew-tap`](https://github.com/harshagv/homebrew-tap)
(`Casks/upright.rb`); a reference copy is in `Casks/upright.rb` here. See the
README's "Releasing" section for the flow.

Keep responsibilities separated: motion I/O in `HeadphoneMotionService`,
detection logic in `UprightAnalyzer`, user-facing alerts in `AlertManager`, and
glue/state in `AppState`. UI stays in `MenuContentView`.

## Coding guidelines

- **Style** — match the surrounding code: descriptive names, small focused
  types, value types where reasonable. Follow standard Swift API naming.
- **Comments** — explain *why*, not *what*. Don't comment obvious code.
- **Concurrency** — UI and `@Published` mutations happen on the main thread.
  Motion callbacks already arrive on the main queue; keep it that way.
- **No new dependencies** without discussion — the app is intentionally
  dependency-free (Apple frameworks only).
- **Settings** that should persist go through `AppState` (UserDefaults-backed).

## Pull request process

1. Fork the repo and create a branch off `main`:
   `git checkout -b feature/short-description`.
2. Make your change in a focused commit (or a few logical commits).
3. **Test on real hardware** when touching detection or motion code:
   connect AirPods → Start → Calibrate → slouch → confirm the alert fires, and
   that recovery clears it. Note your test setup in the PR.
4. Make sure it builds cleanly and the tests pass:
   `make clean && make build && make build APP=MiniMe && make test`.
5. Open a PR against `main` describing **what** changed, **why**, and **how you
   tested it**. Link any related issue.

## Commit messages

Use clear, imperative messages, e.g.:

```
Add per-device calibration profiles
Fix slouch detection sign on AirPods Max
```

## Reporting security or privacy issues

Upright processes motion data **locally only** — nothing leaves the device.
If you find a privacy or security concern, please contact the maintainer
directly rather than opening a public issue.

## License

By contributing, you agree that your contributions will be licensed under the
project's [MIT License](LICENSE).
