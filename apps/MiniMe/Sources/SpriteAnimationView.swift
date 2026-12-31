import SwiftUI

/// Plays a frame sequence at a fixed rate.
///
/// `.interpolation(.none)` is the whole point: scaling pixel art with the
/// default smoothing turns crisp edges to mush. The timer only runs while there
/// is a next frame to show, so a character standing still costs nothing.
struct SpriteAnimationView: View {
    let frames: [NSImage]
    var fps: Double = 10
    var loops: Bool = true

    @State private var index = 0

    var body: some View {
        if frames.count > 1 {
            SpriteImageView(image: frames[min(index, frames.count - 1)])
                .onReceive(Timer.publish(every: 1 / fps, on: .main, in: .common).autoconnect()) { _ in
                    let next = index + 1
                    if next >= frames.count {
                        index = loops ? 0 : frames.count - 1
                    } else {
                        index = next
                    }
                }
        } else {
            SpriteImageView(image: frames.first)
        }
    }
}

/// A single still frame, with the same no-smoothing rule.
struct SpriteImageView: View {
    let image: NSImage?

    var body: some View {
        if let image {
            Image(nsImage: image)
                .resizable()
                .interpolation(.none)
                .aspectRatio(contentMode: .fit)
        } else {
            Color.clear
        }
    }
}
