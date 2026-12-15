//! Browser parts to whole relay frames. See formal/Frames.tla and src/shared/line_parts.ts.
use super::Lane;

pub const PART_BYTES_MAX: usize = 16 * 1024;
pub const WHOLE_BYTES_MIN: usize = 5;
pub const WHOLE_BYTES_MAX: usize = WHOLE_BYTES_MIN + 64 * 1024;
const EARLY_PARTS_MAX: u8 = 32;
const LAST: u8 = 0;
const MORE: u8 = 1;

pub enum Taken<'a> {
    Hold,
    Ping,
    Frame(&'a [u8]),
}

#[derive(Default)]
struct Pending {
    bytes: Vec<u8>,
    held: usize,
}

impl Pending {
    fn take<'a>(&'a mut self, part: &'a [u8]) -> Option<Taken<'a>> {
        if part == [2] {
            return Some(Taken::Ping);
        }
        if !(2..=PART_BYTES_MAX).contains(&part.len()) || !matches!(part[0], LAST | MORE) {
            return None;
        }
        let tail = &part[1..];
        let size = self.held + tail.len();
        let last = part[0] == LAST;
        // A reassembled one-byte frame must never impersonate a line ping.
        if size > WHOLE_BYTES_MAX || (last && size < WHOLE_BYTES_MIN) {
            return None;
        }
        if self.held == 0 && last {
            return Some(Taken::Frame(tail));
        }
        // Keep one bounded scratch buffer per fragmented lane, even for one-byte pieces.
        if self.bytes.is_empty() {
            self.bytes.resize(WHOLE_BYTES_MAX, 0);
        }
        self.bytes[self.held..size].copy_from_slice(tail);
        if last {
            self.held = 0;
            Some(Taken::Frame(&self.bytes[..size]))
        } else {
            self.held = size;
            Some(Taken::Hold)
        }
    }
}

pub struct Joining {
    lanes: [Pending; 2],
    early: Option<u8>,
}

impl Joining {
    pub fn new() -> Self {
        Self {
            lanes: Default::default(),
            early: Some(0),
        }
    }

    pub fn open(&mut self, lane: Lane) {
        if lane == Lane::Board {
            self.early = None;
        }
    }

    pub fn close(&mut self, lane: Lane) {
        self.lanes[lane as usize] = Pending::default();
    }

    // Before the board opens, count the actual Live parts, including pings and fragments.
    // The parent's queue sees only complete frames. State has already admitted this lane.
    pub fn take<'a>(&'a mut self, lane: Lane, part: &'a [u8]) -> Option<Taken<'a>> {
        if self.early == Some(EARLY_PARTS_MAX) {
            return None;
        }
        let taken = self.lanes[lane as usize].take(part)?;
        if let Some(count) = &mut self.early {
            *count += 1;
        }
        Some(taken)
    }

    #[cfg(rtc_model)]
    pub fn snapshot(&self) -> [usize; 3] {
        let early = self.early.unwrap_or(EARLY_PARTS_MAX + 1);
        [self.lanes[0].held, self.lanes[1].held, early as usize]
    }
}
