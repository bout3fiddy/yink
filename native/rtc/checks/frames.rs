//! Offline driver for tests/rtc_frames.ts. No peer, filesystem, credentials or runtime.
#![forbid(unsafe_code)]
#[path = "../src/state.rs"]
pub mod state;
#[path = "../src/wire.rs"]
pub mod wire;

use state::{Event, Lane};
use std::io;
use wire::{Line, Mode};

fn main() -> io::Result<()> {
    let source = match std::env::args().nth(1).as_deref() {
        Some("cut") => Mode::Frames,
        Some("join") => Mode::Parts,
        _ => return Err(io::Error::other("expected cut or join")),
    };
    let mut line = Line::new(Mode::Frames);
    line.open(Lane::Board);
    line.open(Lane::Live);
    let mut input = io::stdin().lock();
    let mut output = io::BufWriter::new(io::stdout().lock());
    loop {
        match wire::read_mode(&mut input, source)? {
            (Event::Stop, _) => return Ok(()),
            (Event::Data(lane), bytes) if source == Mode::Parts => {
                line.receive(&mut output, lane, bytes)?;
            }
            (event @ Event::Data(_), bytes) => {
                for part in line.cut(bytes)? {
                    wire::send(&mut output, event, &part)?;
                }
            }
            _ => return Err(io::Error::other("unexpected control")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;
    use io::{Read, Write};
    use Lane::{Board, Live};

    struct OneByte<'a>(&'a [u8]);

    impl Read for OneByte<'_> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.0.read(&mut buf[..1])
        }
    }

    fn header(tag: u8, size: usize) -> [u8; 5] {
        let [a, b, c, d] = (size as u32).to_be_bytes();
        [tag, a, b, c, d]
    }

    #[test]
    fn exact_pipe_limits() {
        for tag in 0..=u8::MAX {
            for size in [
                0,
                1,
                2,
                4,
                5,
                16_384,
                16_385,
                65_541,
                65_542,
                u32::MAX as usize,
            ] {
                for mode in [Mode::Parts, Mode::Frames] {
                    let allowed = match tag {
                        1 | 2 if mode == Mode::Frames => size == 1 || (5..=65_541).contains(&size),
                        0 | 1 | 2 | 7 => (1..=16_384).contains(&size),
                        5 | 6 | 8 => size == 0,
                        _ => false,
                    };
                    let mut pipe = header(tag, size).to_vec();
                    if allowed {
                        pipe.resize(5 + size, 3);
                    }
                    let actual = wire::read_mode(&mut OneByte(&pipe), mode);
                    if allowed {
                        assert_eq!(actual.unwrap().1.len(), size);
                    } else {
                        // Reject on the header alone before reading or allocating a body.
                        assert_eq!(actual.unwrap_err().kind(), io::ErrorKind::InvalidData);
                    }
                }
            }
        }
    }

    #[test]
    fn only_a_pong_from_the_parent() {
        let framed = Line::new(Mode::Frames);
        for word in 0..=u8::MAX {
            let bytes = [1, 0, 0, 0, 1, word];
            let parsed = wire::read_mode(&mut &bytes[..], Mode::Frames);
            assert_eq!(parsed.is_ok(), word == 3);
            assert_eq!(framed.cut(Bytes::from(vec![word])).is_ok(), word == 3);
        }
    }

    #[test]
    fn malformed_parts_are_never_words() {
        for bad in [
            &[][..],
            &[0],
            &[1],
            &[3],
            &[0, 2],
            &[0, 3],
            &[2, 0],
            &[3, 0],
            &[0, 2, 2, 2, 2],
            &[0; 16_385],
        ] {
            let mut line = Line::new(Mode::Frames);
            line.open(Board);
            let mut output = Vec::new();
            assert!(line
                .receive(&mut output, Board, Bytes::copy_from_slice(bad))
                .is_err());
            assert!(output.is_empty());
        }
    }

    #[test]
    fn tiny_parts_reach_but_never_exceed_one_frame() {
        for size in [65_541, 65_542] {
            let mut line = Line::new(Mode::Frames);
            line.open(Board);
            let mut output = Vec::new();
            for _ in 1..size {
                line.receive(&mut output, Board, Bytes::from_static(&[1, 9]))
                    .unwrap();
            }
            assert!(output.is_empty());
            let sent = line.receive(&mut output, Board, Bytes::from_static(&[0, 9]));
            if size == 65_541 {
                sent.unwrap();
                assert_eq!(&output[..5], &header(1, size));
                assert_eq!(&output[5..], vec![9; size]);
            } else {
                assert!(sent.is_err());
                assert!(output.is_empty());
            }
        }
    }

    #[test]
    fn early_budget_counts_wire_parts() {
        for last in [&[2][..], &[1, 8], &[0, 9, 8, 7, 6, 5]] {
            let mut line = Line::new(Mode::Frames);
            line.open(Live);
            let mut output = Vec::new();
            for _ in 0..32 {
                line.receive(&mut output, Live, Bytes::from_static(&[1, 7]))
                    .unwrap();
            }
            assert!(line
                .receive(&mut output, Live, Bytes::copy_from_slice(last))
                .is_err());
            assert!(output.is_empty());
        }
    }

    #[test]
    fn short_writes_and_broken_pipes() {
        let part = Bytes::from_static(&[0, 4, 3, 2, 1, 0]);
        let expected = [1, 0, 0, 0, 5, 4, 3, 2, 1, 0];
        for capacity in 0..=10 {
            let mut line = Line::new(Mode::Frames);
            line.open(Board);
            let mut bytes = vec![0; capacity];
            let sent = line.receive(&mut &mut bytes[..], Board, part.clone());
            assert_eq!(sent.is_ok(), capacity == 10);
            assert_eq!(bytes, expected[..capacity]);
        }
        for broken in [false, true] {
            let mut line = Line::new(Mode::Frames);
            line.open(Board);
            let mut output = ShortWrites {
                bytes: vec![],
                broken,
            };
            let sent = line.receive(&mut output, Board, part.clone());
            assert_eq!(sent.is_err(), broken);
            assert_eq!(output.bytes, expected);
        }
    }

    struct ShortWrites {
        bytes: Vec<u8>,
        broken: bool,
    }

    impl Write for ShortWrites {
        fn write(&mut self, data: &[u8]) -> io::Result<usize> {
            self.bytes.push(data[0]);
            Ok(1)
        }

        fn flush(&mut self) -> io::Result<()> {
            if self.broken {
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            Ok(())
        }
    }
}
