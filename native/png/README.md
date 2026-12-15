# Large PNG copies

The board owns the PNG container, checksums, colour profile, queue and cache. For
non-interlaced 8-bit RGB and RGBA without tRNS, the copy thread can send the compressed
scanlines to one short-lived Rust process. Below 262,144 source pixels the thread skips
process startup. Other formats, missing programs, errors, a five-second timeout and
malformed replies use the TypeScript implementation. Only complete copies up to 8 MiB
can enter the cache. The original picture stays untouched.

The five decimal arguments are width, height, channel count, target width and input
length in bytes. Standard input holds exactly that many concatenated IDAT bytes, up
to 8 MiB. The child checks the dimensions before allocating, at most 8,192 per side and
33,554,432 pixels. It requires exactly one filter byte and a full row per scanline
after inflation. Output is `YPG1`, one byte for the output channel count, two big-endian
32-bit integers for length and CRC32, then the compressed output, also at most 8 MiB.
The checksum covers the channel byte followed by the compressed data. A nonzero exit
invalidates the entire reply.

## Check by hand

From the repository root, with Rust and Bun installed, run the focused checks.
The property, mutation and benchmark commands are manual.

```sh
(cd native/png && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings)
cargo test --locked --manifest-path native/png/Cargo.toml
cargo build --release --locked --manifest-path native/png/Cargo.toml
bun test src/server/png_scale.test.ts src/server/pictures.test.ts
SEED=71 CASES=256 bun native/png/check.ts
sh native/png/mutate.sh
sh native/png/probe.sh
ROUNDS=9 bun native/png/bench.ts ts,rust
ROUNDS=9 bun native/png/bench.ts rust,ts
```

[Png](../../formal/Png.tla) checks the area weights used on both axes. The Rust tests
independently intersect input and output rectangles. The generated cases require Rust
replies, then compare decoded RGBA, opacity and colour chunks with TypeScript. The
mutation script runs five broken variants inside a temporary directory. The bundled
probe checks the worker, cache and fallback in Bun and Node.

Each benchmark process times one cold worker request and then the median of warm cache
misses, including worker dispatch, process launch, pipes, filtering and compression.
Different keys force a fresh copy. The small fixture runs in TypeScript in both modes.
The benchmark checks decoded pixels across modes and compares the large native copies
with a direct Rust response outside the timer. Compression can change the encoded bytes.
Times are milliseconds on the host and exclude HTTP, browser decoding and painting.
