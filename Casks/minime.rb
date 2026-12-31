cask "minime" do
  version "0.1.3"
  sha256 "ad06e967bb8dfc1eb560677143a5f34dc1d78486e73981cf6c30f5ac6455553d"   # auto-set by scripts/update-cask.sh MiniMe

  # MiniMe's own releases are tagged minime-v<version>; a bare v<version> tag
  # releases every app together, MiniMe included. update-cask.sh puts the one that
  # has this version here.
  url "https://github.com/harshagv/healthbar/releases/download/minime-v#{version}/MiniMe.zip"
  name "MiniMe"
  desc "Menu-bar hydration tracker and eye-break reminder fronted by a pixel-art character"
  homepage "https://github.com/harshagv/healthbar"

  depends_on arch: :arm64     # CI builds for Apple Silicon only
  depends_on macos: :sonoma   # macOS 14+ (symbol form means "this version or newer")

  app "MiniMe.app"

  uninstall quit: "com.minime.app"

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
