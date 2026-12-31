cask "upright" do
  version "0.1.3"
  sha256 "2de71ec4b18910e06afa0e4a635bff7f7f21166be4242a0bc7737eaf8ecf2678"   # auto-set by scripts/update-cask.sh

  url "https://github.com/harshagv/healthbar/releases/download/v#{version}/Upright.zip"
  name "Upright"
  desc "Menu-bar app that nudges you to sit up straight using AirPods motion sensors"
  homepage "https://github.com/harshagv/healthbar"

  depends_on arch: :arm64     # CI builds for Apple Silicon only
  depends_on macos: :sonoma   # macOS 14+ (symbol form means "this version or newer")

  app "Upright.app"

  uninstall quit: "com.upright.app"

  caveats <<~EOS
    Upright is a menu-bar agent (no Dock icon) and is ad-hoc signed (no Apple
    Developer ID). If macOS reports it "cannot be opened because the developer
    cannot be verified" or that it is "damaged", clear the quarantine flag once:

      xattr -dr com.apple.quarantine "#{appdir}/Upright.app"

    Then open Upright from Launchpad/Spotlight; it appears in the menu bar.
    Real posture detection needs AirPods Pro/3/Max or Beats Fit Pro.
  EOS

  zap trash: [
    "~/Library/Preferences/com.upright.app.plist",
  ]
end
