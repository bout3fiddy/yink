// One input pixel has target units of length. One output pixel takes source units.
// See formal/Png.tla. Both axes use this same transition, including a one-pixel side.
pub struct Axis {
    source: usize,
    target: usize,
    pub read: usize,
    pub written: usize,
    pub held: usize,
}

#[derive(Clone, Copy)]
pub struct Span {
    pub index: usize,
    pub first: u64,
    pub second: u64,
    pub emit: bool,
}

impl Axis {
    pub fn new(source: usize, target: usize) -> Self {
        assert!((1..=source).contains(&target));
        assert!(source <= 8192);
        Self {
            source,
            target,
            read: 0,
            written: 0,
            held: 0,
        }
    }
}

impl Iterator for Axis {
    type Item = Span;

    fn next(&mut self) -> Option<Span> {
        if self.read == self.source {
            assert_eq!(self.written, self.target);
            assert_eq!(self.held, 0);
            return None;
        }
        let index = self.written;
        let need = self.source - self.held;
        let first = need.min(self.target);
        let second = self.target - first;
        let emit = need <= self.target;
        self.read += 1;
        if emit {
            self.written += 1;
            self.held = second;
        } else {
            self.held += first;
        }
        assert_eq!(
            self.read * self.target,
            self.written * self.source + self.held
        );
        assert!(self.held < self.source);
        Some(Span {
            index,
            first: first as u64,
            second: second as u64,
            emit,
        })
    }
}
