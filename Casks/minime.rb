cask "minime" do
  version "0.1.2"
  sha256 "9f05395528bd708cbf30a781c11a99d7a1fb735c60b8484932029d929b47422f"   # auto-set by scripts/update-cask.sh MiniMe

  # MiniMe releases are tagged <app>-v<version>, not v<version> — a bare v* tag
  # is routed to Upright alone for backwards compatibility with the old
  # single-app repo. See .github/workflows/release.yml.
  url "https://github.com/harshagv/healthbar/releases/download/minime-v#{version}/MiniMe.zip",
      verified: "github.com/harshagv/healthbar/"
  name "MiniMe"
  desc "Menu-bar hydration tracker and eye-break reminder fronted by a pixel-art character"
  homepage "https://github.com/harshagv/healthbar"

  depends_on arch: :arm64     # CI builds for Apple Silicon only
  depends_on macos: :sonoma   # macOS 14+ (symbol form means "this version or newer")

  app "MiniMe.app"

  caveats <<~EOS
    MiniMe is a menu-bar agent (no Dock icon) and is ad-hoc signed (no Apple
    Developer ID). If macOS reports it "cannot be opened because the developer
    cannot be verified" or that it is "damaged", clear the quarantine flag once:

      xattr -dr com.apple.quarantine "#{appdir}/MiniMe.app"

    Then open MiniMe from Launchpad/Spotlight; it appears in the menu bar.
  EOS

  zap trash: [
    "~/Library/Preferences/com.minime.app.plist",
  ]
end
