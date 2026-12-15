//! Both ends use a one-byte kind, four big-endian length bytes and one part.
use super::state::{Event, Lane};
use bytes::Bytes;
use std::io::{self, ErrorKind, Read, Write};

pub const PART_BYTES_MAX: usize = 16 * 1024;
const HEADER_BYTES: usize = 5;

fn invalid() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, "invalid peer frame")
}

pub fn read(reader: &mut impl Read) -> io::Result<(Event, Bytes)> {
    let mut header = [0; HEADER_BYTES];
    if reader.read(&mut header[..1])? == 0 {
        return Ok((Event::Stop, Bytes::new()));
    }
    reader.read_exact(&mut header[1..])?;
    let [kind, a, b, c, d] = header;
    let size = u32::from_be_bytes([a, b, c, d]) as usize;
    if size > PART_BYTES_MAX {
        return Err(invalid());
    }
    let event = match (kind, size) {
        (0, 1..) => Event::Offer,
        (1, 1..) => Event::Data(Lane::Board),
        (2, 1..) => Event::Data(Lane::Live),
        (5, 0) => Event::Close(Lane::Board),
        (6, 0) => Event::Close(Lane::Live),
        (7, 1..) => Event::Ice,
        (8, 0) => Event::Stop,
        _ => return Err(invalid()),
    };
    let mut body = vec![0; size];
    reader.read_exact(&mut body)?;
    Ok((event, body.into()))
}

pub fn send(writer: &mut impl Write, event: Event, data: &[u8]) -> io::Result<()> {
    let tag = match event {
        Event::Offer => 0,
        Event::Data(lane) => 1 + lane as u8,
        Event::Open(lane) => 3 + lane as u8,
        Event::Close(lane) => 5 + lane as u8,
        _ => return Err(invalid()),
    };
    if (tag < 3) == data.is_empty() || data.len() > PART_BYTES_MAX {
        return Err(invalid());
    }
    let mut header = [0; HEADER_BYTES];
    header[0] = tag;
    header[1..].copy_from_slice(&(data.len() as u32).to_be_bytes());
    writer.write_all(&header)?;
    writer.write_all(data)?;
    writer.flush()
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
                let (event, data) = read(&mut Cursor::new(&bytes)).unwrap();
                assert!(matches!(event, Event::Data(id) if id == lane));
                assert_eq!(data, vec![33; size]);
                for cut in 1..bytes.len() {
                    assert!(read(&mut &bytes[..cut]).is_err());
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
        assert!(matches!(read(&mut reader).unwrap().0, Event::Offer));
        assert!(matches!(
            read(&mut reader).unwrap().0,
            Event::Close(Lane::Live)
        ));
        assert!(matches!(read(&mut reader).unwrap().0, Event::Stop));
    }
}
