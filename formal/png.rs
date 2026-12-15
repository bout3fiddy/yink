#[path = "../native/png/src/axis.rs"]
mod axis;
use std::io::{self, BufRead};

fn main() {
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let nums: Vec<usize> = line.split(' ').map(|s| s.parse().unwrap()).collect();
        let [source, target, read, last, spill] = nums[..] else {
            panic!()
        };
        let mut axis = axis::Axis::new(source, target);
        for _ in 0..read {
            axis.next().unwrap();
        }
        let (first, second) = if let Some(span) = axis.next() {
            assert_eq!(span.index + usize::from(span.emit), axis.written);
            (span.first, span.second)
        } else {
            (last as u64, spill as u64)
        };
        println!(
            "{} {} {} {} {}",
            axis.read, axis.written, axis.held, first, second
        );
    }
}
