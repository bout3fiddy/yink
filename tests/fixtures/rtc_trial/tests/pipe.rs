//! Exercise the real child boundary, including failed input and clean EOF.
use std::io::Write;
use std::process::{Command, Stdio};

fn accepts(bytes: &[u8]) -> bool {
    let mut child = Command::new(env!("CARGO_BIN_EXE_yink-rtc-trial"))
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(bytes).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(!String::from_utf8_lossy(&output.stderr).contains("panicked"));
    assert!(!String::from_utf8_lossy(&output.stderr).contains("private-marker"));
    output.status.success()
}

#[test]
fn empty_or_explicit_stop() {
    assert!(accepts(&[]));
    assert!(accepts(&[8, 0, 0, 0, 0]));
}

#[test]
fn control_frames_cannot_smuggle_payloads() {
    for tag in [8, 5, 6] {
        assert!(!accepts(&[tag, 0, 0, 0, 1, 42]), "{tag}");
    }
}

#[test]
fn no_lane_before_offer() {
    for tag in [5, 6, 1, 2, 3, 4] {
        assert!(!accepts(&[tag, 0, 0, 0, 0]), "{tag}");
    }
}

#[test]
fn bad_frames_fail_closed() {
    for input in [
        &[0, 0, 0, 0, 1, 255][..],
        &[8, 0, 0, 0],
        &[7, 0, 0, 0, 1],
        &[0, 0, 0, 64, 1],
        &[9, 0, 0, 0, 0],
    ] {
        assert!(!accepts(input));
    }
}

#[test]
fn errors_cannot_log_the_offer() {
    let bad = b"v=0\r\no=private-marker\r\n";
    let mut bytes = vec![0];
    bytes.extend_from_slice(&(bad.len() as u32).to_be_bytes());
    bytes.extend_from_slice(bad);
    assert!(!accepts(&bytes));
}
