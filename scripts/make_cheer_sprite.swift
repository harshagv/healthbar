import AppKit
import CoreGraphics

// Builds full-body "arms up" cheer frames for MiniMe.
//
// The sheet's wave row is drawn larger than the walk/idle rows and is cropped
// at the thigh, so using it as a standing pose renders a legless character.
// This composites the two: the wave frame, scaled so that he measures the same
// from his hair to the hem of his jacket as he does in idle, and idle's own
// legs from the hem down. The join is a hard cut right under the jacket, where
// there is an edge anyway. Lower down, across the thighs, it always showed: the
// two figures don't stand equally wide.
//
// Run:  swift scripts/make_cheer_sprite.swift "$PWD" [scale] [dx] [dy]
//   scale  wave→idle size ratio      (default 0.875)
//   dx     horizontal nudge, px      (default 0)
//   dy     vertical nudge, px        (default 0)

guard CommandLine.arguments.count > 1 else {
    fatalError("usage: swift scripts/make_cheer_sprite.swift <repo-root> [scale] [dx] [dy]")
}
let root = CommandLine.arguments[1]
let scale = CommandLine.arguments.count > 2 ? Double(CommandLine.arguments[2])! : 0.875
let dx = CommandLine.arguments.count > 3 ? Int(CommandLine.arguments[3])! : 0
let dy = CommandLine.arguments.count > 4 ? Int(CommandLine.arguments[4])! : 0

let spritesDir = "\(root)/apps/MiniMe/Sources/Sprites"

struct Bitmap {
    var w: Int, h: Int, px: [UInt8]

    static func load(_ path: String) -> Bitmap? {
        guard let img = NSImage(contentsOfFile: path),
              let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let w = cg.width, h = cg.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        guard let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8,
                                  bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        return Bitmap(w: w, h: h, px: px)
    }

    @inline(__always) func alpha(_ x: Int, _ y: Int) -> Int {
        guard x >= 0, y >= 0, x < w, y < h else { return 0 }
        return Int(px[(y * w + x) * 4 + 3])
    }

    /// Nearest-neighbour only — pixel art must never be resampled smoothly.
    func scaled(by s: Double) -> Bitmap {
        let nw = max(1, Int((Double(w) * s).rounded()))
        let nh = max(1, Int((Double(h) * s).rounded()))
        var out = [UInt8](repeating: 0, count: nw * nh * 4)
        for y in 0..<nh {
            let sy = min(h - 1, Int(Double(y) / s))
            for x in 0..<nw {
                let sx = min(w - 1, Int(Double(x) / s))
                let si = (sy * w + sx) * 4, di = (y * nw + x) * 4
                out[di] = px[si]; out[di + 1] = px[si + 1]
                out[di + 2] = px[si + 2]; out[di + 3] = px[si + 3]
            }
        }
        return Bitmap(w: nw, h: nh, px: out)
    }

    /// Opaque and not the near-black shared by his outline and the sheet's
    /// backdrop: certainly part of a drawing.
    func isColoured(_ x: Int, _ y: Int) -> Bool {
        let i = (y * w + x) * 4
        return alpha(x, y) > 200 && max(px[i], px[i + 1], px[i + 2]) > 16
    }

    func isSkin(_ x: Int, _ y: Int) -> Bool {
        let i = (y * w + x) * 4
        return alpha(x, y) > 200 && Int(px[i]) > 100 && Int(px[i]) > Int(px[i + 2]) + 50
    }

    /// Splits the pixels that pass `test` into connected patches.
    func patches(where test: (Int, Int) -> Bool) -> [[Int]] {
        var seen = [Bool](repeating: false, count: w * h)
        var found: [[Int]] = []
        for start in 0..<(w * h) where !seen[start] && test(start % w, start / w) {
            seen[start] = true
            var patch = [start], next = 0
            while next < patch.count {
                let x = patch[next] % w, y = patch[next] / w
                next += 1
                for (nx, ny) in [(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)]
                where nx >= 0 && ny >= 0 && nx < w && ny < h && !seen[ny * w + nx] && test(nx, ny) {
                    seen[ny * w + nx] = true
                    patch.append(ny * w + nx)
                }
            }
            found.append(patch)
        }
        return found
    }

    /// Clears what the sheet's background removal left in the wave cells: black
    /// behind the raised arm, and in one of them the cell's caption, sitting on
    /// his fingertips. All of it is further from him than his outline is thick.
    /// So are the middles of his pupils, but those are tiny.
    mutating func clearLeftovers() {
        let outline = 2, tiny = 60
        var near = [Bool](repeating: false, count: w * h)
        for i in patches(where: isColoured).filter({ $0.count > 150 }).joined() {
            for y in max(0, i / w - outline)...min(h - 1, i / w + outline) {
                for x in max(0, i % w - outline)...min(w - 1, i % w + outline) { near[y * w + x] = true }
            }
        }
        for patch in patches(where: { !near[$1 * w + $0] }) where patch.count > tiny {
            for i in patch { for c in 0..<4 { px[i * 4 + c] = 0 } }
        }
    }

    /// Horizontal centre of opaque pixels in a row band — used to line the two
    /// sprites up on the body rather than on their differing bounding boxes.
    func centroidX(rows: Range<Int>) -> Int {
        var sum = 0, count = 0
        for y in rows where y >= 0 && y < h {
            for x in 0..<w where alpha(x, y) > 40 { sum += x; count += 1 }
        }
        return count > 0 ? sum / count : w / 2
    }

    /// Copies one pixel over whatever is there, letting that show through a soft
    /// edge. Colours are premultiplied.
    mutating func draw(_ from: Bitmap, _ x: Int, _ y: Int, atX tx: Int, atY ty: Int) {
        let s = (y * from.w + x) * 4, d = (ty * w + tx) * 4
        let through = 255 - Int(from.px[s + 3])
        for c in 0..<4 { px[d + c] = UInt8(min(255, Int(from.px[s + c]) + Int(px[d + c]) * through / 255)) }
    }

    func firstOpaqueRow() -> Int {
        for y in 0..<h {
            for x in 0..<w where alpha(x, y) > 40 { return y }
        }
        return 0
    }

    func write(to path: String) {
        var copy = px
        guard let ctx = CGContext(data: &copy, width: w, height: h, bitsPerComponent: 8,
                                  bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let image = ctx.makeImage() else { return }
        let rep = NSBitmapImageRep(cgImage: image)
        rep.size = NSSize(width: w, height: h)
        try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    }
}

guard let idle = Bitmap.load("\(spritesDir)/idle.png") else {
    fatalError("missing idle.png — run slice_sprites.swift first")
}

print("idle: \(idle.w)x\(idle.h)   scale=\(scale) dx=\(dx) dy=\(dy)")

// Measured from the art: the row where idle's legs come clear of his jacket, and
// the bottom row of the jacket in the two wave frames with the arm raised.
let idleLegs = 184
let frames = [(wave: "wave_01", hem: 224), (wave: "wave_02", hem: 217)]

for (index, frame) in frames.enumerated() {
    guard var wave = Bitmap.load("\(spritesDir)/\(frame.wave).png") else {
        print("  skip \(frame.wave) (missing)"); continue
    }
    wave.clearLeftovers()
    let small = wave.scaled(by: scale)

    // Align on the torso, not the bounding box: the raised arm makes the wave
    // frame's box wider and taller on one side, so box-alignment would shove
    // the body sideways.
    let waveTorso = small.centroidX(rows: (small.h * 55 / 100)..<(small.h * 90 / 100))
    let idleTorso = idle.centroidX(rows: (idle.h * 30 / 100)..<(idle.h * 55 / 100))

    // Head tops line up once the arm is excluded by starting below it.
    let offsetX = idleTorso - waveTorso + dx
    let offsetY = idle.firstOpaqueRow() - small.firstOpaqueRow() + dy

    // Seam: right under the jacket.
    let seam = offsetY + Int((Double(frame.hem + 1) * scale).rounded())

    // The raised arm needs a wider canvas than idle's. The same is added on
    // both sides, so his feet stay exactly where idle's are.
    let pad = max(0, -offsetX, offsetX + small.w - idle.w)
    var out = Bitmap(w: idle.w + pad * 2, h: idle.h,
                     px: [UInt8](repeating: 0, count: (idle.w + pad * 2) * idle.h * 4))

    // Legs from idle. They start above the seam where they can, so that nothing
    // shows through between them and the curve of the jacket.
    for y in min(idleLegs, seam)..<idle.h {
        for x in 0..<idle.w { out.draw(idle, x, y, atX: x + pad, atY: y) }
    }

    // Everything above the seam from the scaled wave, and the hand that hangs
    // down past it, from the edge of his thumb outwards.
    for y in 0..<small.h {
        let row = y + offsetY
        guard row >= 0, row < idle.h else { continue }
        var left = 0
        if row >= seam {
            guard let thumb = (0..<small.w).first(where: { small.isSkin($0, y) }) else { continue }
            left = thumb - 1
        }
        for x in left..<small.w { out.draw(small, x, y, atX: x + offsetX + pad, atY: row) }
    }

    let name = String(format: "cheer_%02d", index)
    out.write(to: "\(spritesDir)/\(name).png")
    print("  \(name).png  \(out.w)x\(out.h)  seam at y=\(seam)  offset=(\(offsetX), \(offsetY))")
}
print("Done.")
