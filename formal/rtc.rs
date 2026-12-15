//! Offline adapter. Each line is a shortest history followed by the edge under test.
#![forbid(unsafe_code)]
#[path = "../tests/fixtures/rtc_trial/src/state.rs"]
mod state;

use state::{Event::*, Lane::*, State};
use std::io::{self, BufRead};

fn main() -> io::Result<()> {
    for line in io::stdin().lock().lines() {
        let mut state = State::default();
        for action in line?.split_whitespace() {
            let event = match action {
                "Offer" => Offer,
                "Answer" => Answer,
                "Ice" => Ice,
                "Open(1)" => Open(Board),
                "Open(2)" => Open(Live),
                "Data(1)" => Data(Board),
                "Data(2)" => Data(Live),
                "Callback(1)" => Callback(Board),
                "Callback(2)" => Callback(Live),
                "Close(1)" => Close(Board),
                "Close(2)" => Close(Live),
                "Stop" => Stop,
                _ => panic!("unmapped model action {action}"),
            };
            let effect = state.step(event);
            println!("{} {effect:?}", state.snapshot());
        }
    }
    Ok(())
}
