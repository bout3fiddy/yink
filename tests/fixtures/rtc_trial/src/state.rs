//! The only owner of peer and lane admission. See formal/Rtc.tla.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lane {
    Board,
    Live,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
enum Status {
    #[default]
    Waiting,
    Open,
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
enum Phase {
    #[default]
    New,
    Active,
    Done,
}

#[derive(Clone, Copy, Debug)]
pub enum Event {
    Offer,
    Ice,
    Open(Lane),
    Data(Lane),
    Close(Lane),
    Callback(Lane),
    Stop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    Answer,
    Ice,
    Open,
    Forward,
    Close,
    Ignore,
    Stop,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct State {
    phase: Phase,
    lanes: [Status; 2],
}

impl State {
    pub fn step(&mut self, event: Event) -> Effect {
        let active = self.phase == Phase::Active;
        match event {
            Event::Offer if self.phase == Phase::New => {
                self.phase = Phase::Active;
                Effect::Answer
            }
            Event::Ice if active => Effect::Ice,
            Event::Open(lane) if active && self.lanes[lane as usize] == Status::Waiting => {
                self.lanes[lane as usize] = Status::Open;
                Effect::Open
            }
            Event::Data(lane) if active && self.lanes[lane as usize] == Status::Open => {
                Effect::Forward
            }
            Event::Callback(lane) if active && self.lanes[lane as usize] == Status::Closed => {
                Effect::Ignore
            }
            Event::Close(lane) | Event::Callback(lane)
                if active && self.lanes[lane as usize] == Status::Open =>
            {
                self.lanes[lane as usize] = Status::Closed;
                Effect::Close
            }
            _ => {
                self.phase = Phase::Done;
                Effect::Stop
            }
        }
    }

    #[cfg(rtc_model)]
    pub fn snapshot(self) -> String {
        format!("{:?} {:?} {:?}", self.phase, self.lanes[0], self.lanes[1])
    }
}

#[cfg(test)]
mod tests {
    use super::{Effect, Event::*, Lane::*, State};

    #[test]
    fn both_open_orders_and_independent_close() {
        for (one, other) in [(Live, Board), (Board, Live)] {
            let mut s = State::default();
            assert_eq!(s.step(Offer), Effect::Answer);
            assert_eq!(s.step(Ice), Effect::Ice);
            for lane in [one, other] {
                assert_eq!(s.step(Open(lane)), Effect::Open);
                assert_eq!(s.step(Data(lane)), Effect::Forward);
            }
            assert_eq!(s.step(Close(one)), Effect::Close);
            assert_eq!(s.step(Data(other)), Effect::Forward);
            assert_eq!(s.step(Open(one)), Effect::Stop);
            assert_eq!(s.step(Data(other)), Effect::Stop);
        }
    }

    #[test]
    fn every_rejected_event_is_terminal() {
        let mut states = vec![State::default()];
        let mut i = 0;
        while i < states.len() {
            for event in [
                Offer,
                Ice,
                Open(Board),
                Open(Live),
                Data(Board),
                Data(Live),
                Callback(Board),
                Callback(Live),
                Close(Board),
                Close(Live),
                Stop,
            ] {
                let mut next = states[i];
                let effect = next.step(event);
                if effect == Effect::Stop {
                    for late in [Offer, Ice, Open(Live), Data(Board), Close(Live), Stop] {
                        assert_eq!(next.step(late), Effect::Stop);
                    }
                }
                if !states.contains(&next) {
                    states.push(next);
                    assert!(states.len() <= 19);
                }
            }
            i += 1;
        }
        assert_eq!(states.len(), 19);
    }
}

#[test]
fn local_close_followed_by_its_callback_leaves_the_other_lane_alive() {
    use Event::*;
    use Lane::*;
    for (first, other) in [(Live, Board), (Board, Live)] {
        let mut state = State::default();
        for action in [Offer, Open(first), Open(other), Close(first)] {
            assert_ne!(state.step(action), Effect::Stop);
        }
        assert_eq!(state.step(Callback(first)), Effect::Ignore);
        assert_eq!(state.step(Data(other)), Effect::Forward);
    }
}
