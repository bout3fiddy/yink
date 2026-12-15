//! Replay an admitted history against the actual joiner. Rtc owns channel lifetime.
#![forbid(unsafe_code)]
#[path = "../tests/fixtures/rtc_trial/src/join.rs"]
mod join;
#[path = "../tests/fixtures/rtc_trial/src/state.rs"]
pub mod state;

use join::{Joining, Taken};
use state::Lane::{self, Board, Live};
use std::io::{self, BufRead};

fn step(joining: &mut Joining, action: &str) -> (&'static str, usize) {
    let (name, lane) = match action.split_once('(') {
        Some((name, "1)")) => (name, Board),
        Some((name, "2)")) => (name, Live),
        None => (action, Live),
        _ => panic!("unmapped lane {action}"),
    };
    let part = match name {
        "Open" => {
            joining.open(Board);
            return ("Open", 0);
        }
        "Close" => {
            joining.close(lane);
            return ("Clear", 0);
        }
        "More" => &[1; 16_384][..],
        "Final" => &[0; 10],
        "Long" => &[0; 11],
        "Short" => &[0, 2],
        "Ping" => &[2],
        "Stop" => &[3],
        _ => panic!("unmapped action {action}"),
    };
    match joining.take(lane, part) {
        Some(Taken::Ping) => ("Ping", 1),
        Some(Taken::Hold) => ("Hold", 0),
        Some(Taken::Frame(frame)) => ("Frame", frame.len()),
        None => ("Stop", 0),
    }
}

fn main() -> io::Result<()> {
    for line in io::stdin().lock().lines() {
        let mut joining = Joining::new();
        let mut outcome = ("None", 0);
        for action in line?.split_whitespace() {
            if outcome.0 == "Stop" {
                assert_eq!(action, "Stopped");
            } else {
                outcome = step(&mut joining, action);
            }
        }
        let [board, live, early] = joining.snapshot();
        println!("{board} {live} {early} {} {}", outcome.0, outcome.1);
    }
    Ok(())
}
