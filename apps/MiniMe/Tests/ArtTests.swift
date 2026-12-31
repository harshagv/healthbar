import AppKit
import SwiftUI
import Testing
@testable import MiniMe

/// The pixel art and the menu-bar ring. Everything is drawn into memory, never
/// into a window.
@MainActor
@Suite("Art")
struct ArtTests {

    private let sprites = SpriteLibrary.shared

    // MARK: The bundle

    @Test("every sprite frame is in the app's resource bundle")
    func everyFrameLoads() {
        #expect(sprites.isLoaded)
        #expect(sprites.walk.count == 8)
        #expect(sprites.entrance.count == 3)
        #expect(sprites.wave.count == 4)
        #expect(sprites.cheer.count == 2)
        let singles = [sprites.idle, sprites.glassesOn, sprites.glassesOff, sprites.neutral, sprites.smile,
                       sprites.wink, sprites.serious, sprites.thinking, sprites.surprised, sprites.shades]
        #expect(singles.compactMap { $0 }.count == singles.count)
    }

    @Test("frames of one animation share a canvas, so his feet stay planted")
    func oneCanvasPerAnimation() {
        for frames in [sprites.walk, sprites.entrance, sprites.cheer] {
            #expect(Set(frames.map { "\($0.size)" }).count == 1)
        }
    }

    // MARK: The figure

    @Test("he stands on his own two feet, not cut off at the thigh")
    func standsFullBodied() throws {
        let idle = try #require(sprites.idle)
        let standing = CharacterOverlayController().standingFrames
        #expect(standing == [idle])
        for frame in standing { #expect(Figure(frame).endsInShoes) }
        // The wave frames are the trap: a close-up that stops at the thigh.
        // They also show that the check above can tell the difference.
        for frame in sprites.wave { #expect(!Figure(frame).endsInShoes) }
    }

    @Test("he cheers on his own two feet as well")
    func cheersFullBodied() {
        let cheering = CharacterOverlayController().cheerFrames
        #expect(cheering == sprites.cheer)
        for frame in cheering { #expect(Figure(frame).endsInShoes) }
    }

    @Test("he cheers in one piece, from his raised hand down to his shoes")
    func cheersInOnePiece() {
        for (index, frame) in sprites.cheer.enumerated() {
            let figure = Figure(frame)
            #expect(figure.emptyRowsInside == [], "cheer \(index) is cut through at these rows")
            #expect(figure.shareOfSideCutOff < 0.05,
                    "cheer \(index) runs off the side of its canvas for \(figure.shareOfSideCutOff) of his height")
        }
    }

    @Test("he raises his hand from where he stands: same height, same feet on the same spot")
    func cheersWhereHeStands() throws {
        let idle = Pixels(try #require(sprites.idle))
        for frame in sprites.cheer.map({ Pixels($0) }) {
            // Drawn to a set height and centred, so this is what keeps him in place.
            #expect(frame.height == idle.height)
            let extra = (frame.width - idle.width) / 2
            #expect(frame.width == idle.width + extra * 2)
            // From the knees down; higher up his other hand hangs in front.
            for y in (idle.height * 82 / 100)..<idle.height {
                #expect(frame.row(y, from: extra, count: idle.width) == idle.row(y), "row \(y)")
            }
        }
    }

    @Test("his cheer is him and nothing else: no scrap of the art sheet comes along")
    func cheerHasNoScraps() {
        for (index, frame) in sprites.cheer.enumerated() {
            #expect(Pixels(frame).looseParts == 0, "cheer \(index)")
            // His skin, hair, jacket, shirt, jeans and off-white shoes: nothing
            // of his is white this high up but his eyes and his smile.
            #expect(Pixels(frame).whiteBesideHisHead == 0, "cheer \(index)")
        }
    }

    @Test("the bubble does not cover his raised hand")
    func handClearOfTheBubble() throws {
        // A short one is too narrow to reach his hand.
        let line = try #require(Persona.bank[.goalHit]?.max { $0.count < $1.count })
        func fingertips(bubble: Bool) throws -> Int? {
            let view = CharacterOverlayView(message: line, actions: [], frames: Array(sprites.cheer.prefix(1)),
                                            facingLeft: true, loops: true, showBubble: bubble,
                                            size: CGSize(width: 560, height: 430), celebrating: true, still: true)
            return Pixels(try #require(ImageRenderer(content: view).cgImage)).firstRow { r, g, b in
                r > 120 && r > g && Int(r) * 10 > Int(b) * 17
            }
        }
        let whole = try #require(try fingertips(bubble: false))
        #expect(try fingertips(bubble: true) == whole)
    }

    @Test("the fireworks are in colour")
    func fireworksInColour() throws {
        let show = FireworksView().frame(width: 560, height: 430)
        Thread.sleep(forTimeInterval: 0.6)      // For the first of them to go off.
        let sky = Pixels(try #require(ImageRenderer(content: show).cgImage))
        #expect(sky.firstRow { _, _, _ in true } != nil)
        #expect(sky.firstRow { r, g, b in max(r, g, b) - min(r, g, b) > 60 } != nil)
    }

    @Test("he stands and walks in one piece")
    func otherFramesInOnePiece() throws {
        let idle = try #require(sprites.idle)
        for frame in [idle] + sprites.walk {
            let figure = Figure(frame)
            #expect(figure.emptyRowsInside == [])
            #expect(figure.shareOfSideCutOff < 0.05)
        }
    }

    @Test("his speech bubble opens above his head and never moves him")
    func bubbleLeavesHimStanding() throws {
        func draw(bubble: Bool) throws -> Pixels {
            let view = CharacterOverlayView(message: "Drink.", actions: [], frames: [try #require(sprites.idle)],
                                            facingLeft: true, loops: false, showBubble: bubble,
                                            size: CGSize(width: 560, height: 430))
            return Pixels(try #require(ImageRenderer(content: view).cgImage))
        }
        let silent = try draw(bubble: false), speaking = try draw(bubble: true)
        // All 190 of him show, down to his shoes at the bottom edge of the panel,
        // which rests on the Dock.
        let height = silent.height
        let him = try #require(silent.inkRows)
        #expect(him.lowerBound - (height - 190) <= 4 && height - him.upperBound <= 4, "\(him) of \(height)")
        // The bubble, shadow and all, stays clear of the lowest 140 and shows up
        // somewhere above his head.
        #expect(((height - 140)..<height).allSatisfy { silent.row($0) == speaking.row($0) })
        #expect((0..<(height - 190)).contains { silent.row($0) != speaking.row($0) }, "no bubble was drawn")
    }

    // MARK: The menu-bar ring

    @Test("the ring in the menu bar fills as the day's water does")
    func ringFills() {
        let ink = [0, 0.25, 0.5, 0.75, 1].map { Pixels(StatusGlyph.ring(progress: $0), scale: 4).solidCount }
        #expect(ink[0] == 0)
        #expect(zip(ink, ink.dropFirst()).allSatisfy { $0 < $1 }, "\(ink)")
    }

    @Test("the ring is a template image, so macOS tints it for light and dark menu bars")
    func ringIsTemplate() {
        #expect(StatusGlyph.ring(progress: 0.5).isTemplate)
    }
}

/// An image, redrawn into memory so its pixels can be looked at.
@MainActor
private struct Pixels {
    let width: Int, height: Int
    private let rgba: [UInt8]

    init(_ image: NSImage, scale: Int = 1) {
        let rep = image.representations.first
        // A bitmap has a pixel size; the ring is drawn by a handler and has none.
        let isBitmap = (rep?.pixelsWide ?? 0) > 0
        self.init(width: isBitmap ? rep!.pixelsWide : Int(image.size.width) * scale,
                  height: isBitmap ? rep!.pixelsHigh : Int(image.size.height) * scale) { image.draw(in: $0) }
    }

    init(_ image: CGImage) {
        self.init(width: image.width, height: image.height) {
            NSGraphicsContext.current?.cgContext.draw(image, in: $0)
        }
    }

    private init(width: Int, height: Int, drawing: (NSRect) -> Void) {
        (self.width, self.height) = (width, height)
        let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        drawing(NSRect(x: 0, y: 0, width: width, height: height))
        NSGraphicsContext.restoreGraphicsState()
        rgba = Array(UnsafeRawBufferPointer(start: context.data, count: width * height * 4))
    }

    /// The topmost row with a solid pixel whose colour passes.
    func firstRow(where passes: (_ r: UInt8, _ g: UInt8, _ b: UInt8) -> Bool) -> Int? {
        (0..<height).first { y in
            let row = Array(row(y))
            return stride(from: 0, to: row.count, by: 4).contains {
                row[$0 + 3] > 128 && passes(row[$0], row[$0 + 1], row[$0 + 2])
            }
        }
    }

    /// Row 0 is the top of the picture.
    func alpha(_ x: Int, _ y: Int) -> UInt8 { rgba[(y * width + x) * 4 + 3] }

    func isPale(_ x: Int, _ y: Int) -> Bool {
        let i = (y * width + x) * 4
        return min(rgba[i], rgba[i + 1], rgba[i + 2]) > 140
    }

    func row(_ y: Int) -> ArraySlice<UInt8> { rgba[(y * width * 4)..<((y + 1) * width * 4)] }

    func row(_ y: Int, from x: Int, count: Int) -> ArraySlice<UInt8> {
        rgba[((y * width + x) * 4)..<((y * width + x + count) * 4)]
    }

    /// Solid specks not joined to the figure.
    var looseParts: Int {
        var seen = Set<Int>(), parts = 0
        for start in 0..<(width * height) where alpha(start % width, start / width) > 128 && !seen.contains(start) {
            parts += 1
            seen.insert(start)
            var queue = [start]
            while let i = queue.popLast() {
                for y in max(0, i / width - 1)...min(height - 1, i / width + 1) {
                    for x in max(0, i % width - 1)...min(width - 1, i % width + 1)
                    where alpha(x, y) > 128 && seen.insert(y * width + x).inserted { queue.append(y * width + x) }
                }
            }
        }
        return max(0, parts - 1)
    }

    /// White pixels in the third to the left of his head, top quarter: where the
    /// art sheet had a caption.
    var whiteBesideHisHead: Int {
        (0..<(height / 4)).reduce(0) { count, y in
            count + (0..<(width / 3)).filter { alpha($0, y) > 128 && isPale($0, y) }.count
        }
    }

    /// From the top of his hair to the soles of his shoes.
    var inkRows: ClosedRange<Int>? {
        let rows = (0..<height).filter { y in (0..<width).contains { alpha($0, y) > 128 } }
        return rows.first.map { $0...rows.last! }
    }

    /// The ring's faint track is a third opaque; its filled arc is solid.
    var solidCount: Int {
        rgba.indices.filter { $0 % 4 == 3 && rgba[$0] > 200 }.count
    }
}

/// What can be told about a sprite from its outline.
@MainActor
private struct Figure {
    private let pixels: Pixels
    private let widths: [Int]
    private let body: ClosedRange<Int>

    init(_ image: NSImage) {
        pixels = Pixels(image)
        widths = (0..<pixels.height).map { [pixels] y in
            (0..<pixels.width).filter { pixels.alpha($0, y) > 128 }.count
        }
        // An empty picture is a body of one empty row, which no check passes.
        body = (widths.firstIndex { $0 > 0 } ?? 0)...(widths.lastIndex { $0 > 0 } ?? 0)
    }

    /// He wears white trainers and blue jeans, so a figure that reaches the
    /// floor ends in pale pixels and one cut off at the thigh ends in denim.
    var endsInShoes: Bool {
        let rows = (body.upperBound - body.count / 20)...body.upperBound
        var pale = 0, all = 0
        for y in rows {
            for x in 0..<pixels.width where pixels.alpha(x, y) > 128 {
                all += 1
                if pixels.isPale(x, y) { pale += 1 }
            }
        }
        return Double(pale) > 0.25 * Double(max(all, 1))
    }

    /// Rows you could see the desktop through between his head and his feet.
    var emptyRowsInside: [Int] { body.filter { widths[$0] == 0 } }

    /// How much of his height touches the canvas edge, where a limb was cropped.
    var shareOfSideCutOff: Double {
        let left = body.filter { pixels.alpha(0, $0) > 128 }.count
        let right = body.filter { pixels.alpha(pixels.width - 1, $0) > 128 }.count
        return Double(max(left, right)) / Double(body.count)
    }
}
