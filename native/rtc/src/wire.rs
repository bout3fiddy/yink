//! Pipe frames use a one-byte kind and four big-endian length bytes. Both endpoints
//! select the data unit at startup. Browser messages always use the original parts.
use super::state::{Event, Lane};
use bytes::{Bytes, BytesMut};
use std::io::{self, ErrorKind, Read, Write};

#[path = "join.rs"]
mod join;
pub use join::PART_BYTES_MAX;
use join::{Joining, Taken, WHOLE_BYTES_MAX, WHOLE_BYTES_MIN};

const HEADER_BYTES: usize = 5;
const PIECE_BYTES_MAX: usize = PART_BYTES_MAX - 1;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Parts,
    Frames,
}

fn invalid() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, "invalid peer frame")
}

impl Mode {
    fn data_size(self, size: usize) -> bool {
        match self {
            Self::Frames => size == 1 || (WHOLE_BYTES_MIN..=WHOLE_BYTES_MAX).contains(&size),
            Self::Parts => (1..=PART_BYTES_MAX).contains(&size),
        }
    }

    fn accepts_parent(self, body: &[u8]) -> bool {
        self.data_size(body.len()) && (self == Self::Parts || body.len() > 1 || body == [3])
    }
}

fn allowed(mode: Mode, event: Event, size: usize) -> bool {
    match event {
        Event::Data(_) => mode.data_size(size),
        Event::Offer | Event::Ice => (1..=PART_BYTES_MAX).contains(&size),
        Event::Open(_) | Event::Close(_) | Event::Stop => size == 0,
        _ => false,
    }
}

pub fn read_mode(reader: &mut impl Read, mode: Mode) -> io::Result<(Event, Bytes)> {
    let mut header = [0; HEADER_BYTES];
    if reader.read(&mut header[..1])? == 0 {
        return Ok((Event::Stop, Bytes::new()));
    }
    reader.read_exact(&mut header[1..])?;
    let [kind, a, b, c, d] = header;
    let size = u32::from_be_bytes([a, b, c, d]) as usize;
    let event = match kind {
        0 => Event::Offer,
        1 => Event::Data(Lane::Board),
        2 => Event::Data(Lane::Live),
        5 => Event::Close(Lane::Board),
        6 => Event::Close(Lane::Live),
        7 => Event::Ice,
        8 => Event::Stop,
        _ => return Err(invalid()),
    };
    if !allowed(mode, event, size) {
        return Err(invalid());
    }
    let mut body = vec![0; size];
    reader.read_exact(&mut body)?;
    if matches!(event, Event::Data(_)) && !mode.accepts_parent(&body) {
        return Err(invalid());
    }
    Ok((event, body.into()))
}

pub fn send(writer: &mut impl Write, event: Event, data: &[u8]) -> io::Result<()> {
    emit(writer, Mode::Parts, event, data)
}

fn emit(writer: &mut impl Write, mode: Mode, event: Event, data: &[u8]) -> io::Result<()> {
    let tag = match event {
        Event::Offer => 0,
        Event::Data(lane) => 1 + lane as u8,
        Event::Open(lane) => 3 + lane as u8,
        Event::Close(lane) => 5 + lane as u8,
        _ => return Err(invalid()),
    };
    if !allowed(mode, event, data.len()) {
        return Err(invalid());
    }
    let mut header = [0; HEADER_BYTES];
    header[0] = tag;
    header[1..].copy_from_slice(&(data.len() as u32).to_be_bytes());
    writer.write_all(&header)?;
    writer.write_all(data)?;
    writer.flush()
}

pub struct Line {
    mode: Mode,
    joining: Joining,
}

impl Line {
    pub fn new(mode: Mode) -> Self {
        Self {
            mode,
            joining: Joining::new(),
        }
    }

    pub fn open(&mut self, lane: Lane) {
        self.joining.open(lane);
    }

    pub fn close(&mut self, lane: Lane) {
        self.joining.close(lane);
    }

    pub fn receive(&mut self, writer: &mut impl Write, lane: Lane, part: Bytes) -> io::Result<()> {
        let event = Event::Data(lane);
        if self.mode == Mode::Parts {
            return send(writer, event, &part);
        }
        let body = match self.joining.take(lane, &part).ok_or_else(invalid)? {
            Taken::Hold => return Ok(()),
            Taken::Ping => &[2][..],
            Taken::Frame(frame) => frame,
        };
        emit(writer, self.mode, event, body)
    }

    pub fn cut(&self, body: Bytes) -> io::Result<Parts> {
        if !self.mode.accepts_parent(&body) {
            return Err(invalid());
        }
        Ok(Parts {
            mark: self.mode == Mode::Frames && body.len() > 1,
            body,
        })
    }
}

// One channel send at a time. A failure drops the suffix without sending it.
pub struct Parts {
    mark: bool,
    body: Bytes,
}

impl Iterator for Parts {
    type Item = BytesMut;

    fn next(&mut self) -> Option<Self::Item> {
        if self.body.is_empty() {
            return None;
        }
        if !self.mark {
            return Some(BytesMut::from(std::mem::take(&mut self.body)));
        }
        let size = self.body.len().min(PIECE_BYTES_MAX);
        let mut part = BytesMut::with_capacity(1 + size);
        part.extend_from_slice(&[u8::from(size < self.body.len())]);
        part.extend_from_slice(&self.body.split_to(size));
        Some(part)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use io::Cursor;

    #[test]
    fn exact_bound_and_all_truncated_prefixes() {
        for size in [1, PART_BYTES_MAX - 1, PART_BYTES_MAX, PART_BYTES_MAX + 1] {
            for lane in [Lane::Board, Lane::Live] {
                let mut bytes = vec![];
                let result = send(&mut bytes, Event::Data(lane), &vec![33; size]);
                if size > PART_BYTES_MAX {
                    assert!(result.is_err());
                    assert!(bytes.is_empty());
                    continue;
                }
                result.unwrap();
                let (event, data) = read_mode(&mut Cursor::new(&bytes), Mode::Parts).unwrap();
                assert!(matches!(event, Event::Data(id) if id == lane));
                assert_eq!(data, vec![33; size]);
                for cut in 1..bytes.len() {
                    assert!(read_mode(&mut &bytes[..cut], Mode::Parts).is_err());
                }
            }
        }
    }

    #[test]
    fn consecutive_frames_and_orderly_shutdown() {
        let mut bytes = vec![];
        send(&mut bytes, Event::Offer, b"offer").unwrap();
        send(&mut bytes, Event::Close(Lane::Live), &[]).unwrap();
        let mut reader = bytes.as_slice();
        assert!(matches!(
            read_mode(&mut reader, Mode::Parts).unwrap().0,
            Event::Offer
        ));
        assert!(matches!(
            read_mode(&mut reader, Mode::Parts).unwrap().0,
            Event::Close(Lane::Live)
        ));
        assert!(matches!(
            read_mode(&mut reader, Mode::Parts).unwrap().0,
            Event::Stop
        ));
    }
}
