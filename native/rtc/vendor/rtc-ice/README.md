# rtc-ice 0.21.4, with one change

A copy of [rtc-ice](https://crates.io/crates/rtc-ice) 0.21.4 (webrtc-rs/rtc at `1414099b`,
MIT or Apache-2.0), without its tests and example. `../../Cargo.toml` puts it in place of the
published one.

The change is in `src/agent/agent_selector.rs`, marked `Yink:`. When the phone nominates another
path, the Mac now sends on that one. Upstream keeps the first path nominated for as long as the
connection lasts, so a phone that moved from Wi-Fi to cellular, or between IPv4 and IPv6, was
answered on a path it had left: the board looked open and heard nothing for 40 seconds.

`../../src/link.rs` fails without the change (`the_mac_follows_the_path_the_phone_nominates`).
0.21.5 still keeps the first. Drop this copy once a release passes that test without it.
