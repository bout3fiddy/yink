# Tiger Style

Modified from TigerBeetle's [TigerStyle][source] at revision
`a2a3c7064519e08233abe26c54a43fca2f9ad9bc`: condensed to the parts that earn their keep in this
repository. Distributed under the Apache License 2.0; see `TIGER_STYLE_LICENSE`.

[source]: https://github.com/tigerbeetle/tigerbeetle/blob/a2a3c70/docs/TIGER_STYLE.md

Safety first, then performance, then developer experience. These are defaults to reason from, not
rules to satisfy.

- Bound what grows with input or time: queues, collections, retries, timers, payload sizes. Name
  the limit with its unit, and report overload as an outcome instead of waiting or growing.
- Operating errors are expected: bad input, I/O failure, timeouts, conflicts, damaged saved data.
  Validate untrusted input and return an ordinary, actionable error.
- Assertions are for programmer errors. Assert the invariants that matter, never to fill a quota,
  and never catch a failure to carry on.
- State can change across `await`, timers and callbacks. Revalidate after resuming, and leave no
  floating promises.
- Don't keep a second mutable copy of state that can go stale. Derive it.
- Parents own branching and state; helpers compute. Keep functions short enough to hold in mind.
- Pass time and disk in, so server logic stays simulable. Test both sides of a limit, and keep each
  failing simulation seed as a regression.
- Think about latency at design time, and measure where the caller feels it.
- Name things fully, with units last: `latency_ms_max`. Write no code comments.
- Every dependency has a cost. Prefer the platform; pin what you add.

`src/tiger_style.test.ts` enforces the mechanical part: 100-column lines, snake_case file names,
70-line functions, and an average of two `assert` calls per function in `src/server` and
`src/shared`.

## Rust in Yink

Our Rust guidance draws on [NanoCode's Rust notes][nano] and [TigerBeetle][source].
A peer can disappear between any two messages. The board and the other tabs must survive it.

- Give one task the peer and its two channels. Reduce an event to a typed effect before doing
  I/O. Model offer, admission, independent lane closure and shutdown. Test every event again
  after shutdown. The worker that observed a callback cannot grant permission to draw.
- Check both ends of a pipe. Specify byte order and the largest body in bytes. Validate the tag
  and length before allocation, including zero and the exact limit. Exercise short reads,
  partial writes, unexpected EOF and malformed messages through the actual process boundary.
- Bound the queue and the library's buffered bytes separately. Include the incoming part in the
  budget. A full callback queue needs a shutdown signal that cannot wait behind that queue.
  Name the owner of the last pending answer, timer, child and socket when either side leaves.
- Use enums for alternatives and return errors for invalid input, capacity and I/O. Keep
  assertions for impossible internal states. Propagate Results or handle the failure explicitly.
  Keep unsafe code out of the peer. Keep secrets, board contents and addresses out of errors.
- Keep the reducer independent of Tokio, networking and wall time. Check its TLA+ model first,
  including broken variants. Replay the labeled edges against the compiled reducer. Add a
  deterministic boundary test for each escaped class of failure before changing the code.
- Measure time to visible ink and confirmed edits alongside bytes, goodput and total host CPU.
  Compare identical fixtures on both browsers. Include child processes. Measure a queue or
  allocation change before keeping it. A faster transfer can still delay a stroke.
- Use rustfmt, 100 columns and short functions. Clippy checks the 70-line budget. Commit the
  lockfile, pin direct dependencies and run the locked tests. Keep benchmark dependencies out
  of the installer. See [the transport checks](tests/board_latency.md#rust-peer).

[nano]: https://github.com/nanocodexyz/nanocode/blob/2bfd441b2d58add5595c4a2452f63cda9b72dd0b/TIGER_STYLE.md
