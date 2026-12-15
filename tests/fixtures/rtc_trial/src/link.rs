//! Exercise the peer's actual transport settings with a virtual clock. No sockets or sleeps.
use super::{settings, wire, Result};
use bytes::BytesMut;
use rtc::data_channel::{RTCDataChannelInit, RTCDataChannelState};
use rtc::peer_connection::message::RTCMessage;
use rtc::peer_connection::transport::RTCIceCandidateInit;
use rtc::peer_connection::{RTCPeerConnection, RTCPeerConnectionBuilder};
use rtc::sansio::Protocol;
use std::time::{Duration, Instant};

const BOARD: u16 = 0;
const LIVE: u16 = 2;

fn endpoint(now: Instant, port: u16) -> Result<(RTCPeerConnection, [usize; 2])> {
    let mut peer = RTCPeerConnectionBuilder::new()
        .with_setting_engine(settings())
        .build(now)?;
    peer.add_local_candidate(RTCIceCandidateInit {
        candidate: format!("candidate:1 1 udp 2130706431 127.0.0.1 {port} typ host"),
        ..Default::default()
    })?;
    let mut ids = [0; 2];
    for (slot, (label, id)) in ids.iter_mut().zip([("board", BOARD), ("live", LIVE)]) {
        let options = RTCDataChannelInit {
            negotiated: Some(id),
            ..Default::default()
        };
        *slot = peer.create_data_channel(label, Some(options))?.id();
    }
    Ok((peer, ids))
}

struct Link {
    now: Instant,
    ids: [usize; 2],
    mac: RTCPeerConnection,
    phone: RTCPeerConnection,
    received: Vec<(usize, BytesMut)>,
}

impl Link {
    fn open() -> Result<Self> {
        let now = Instant::now();
        let (mut phone, phone_ids) = endpoint(now, 5000)?;
        let (mut mac, ids) = endpoint(now, 5001)?;
        assert_eq!(ids, phone_ids);
        let offer = phone.create_offer(None)?;
        phone.set_local_description(now, offer.clone())?;
        mac.set_remote_description(now, offer)?;
        let answer = mac.create_answer(None)?;
        mac.set_local_description(now, answer.clone())?;
        phone.set_remote_description(now, answer)?;
        let mut link = Self {
            now,
            ids,
            mac,
            phone,
            received: Vec::new(),
        };
        link.advance(500)?;
        for peer in [&mut link.mac, &mut link.phone] {
            for id in ids {
                let lane = peer.data_channel(id).unwrap();
                assert_eq!(lane.ready_state(), RTCDataChannelState::Open);
            }
        }
        Ok(link)
    }

    fn send(&mut self, id: usize, data: &[u8]) -> Result<()> {
        self.mac
            .data_channel(id)
            .unwrap()
            .send(self.now, data.into())?;
        Ok(())
    }

    fn advance(&mut self, steps: usize) -> Result<()> {
        for _ in 0..steps {
            self.now += Duration::from_millis(1);
            deliver(&mut self.mac, &mut self.phone, self.now)?;
            deliver(&mut self.phone, &mut self.mac, self.now)?;
            while let Some(packet) = self.phone.poll_read() {
                if let RTCMessage::DataChannelMessage(id, msg) = packet.message {
                    self.received.push((id, msg.data));
                }
            }
        }
        Ok(())
    }
}

fn deliver(from: &mut RTCPeerConnection, to: &mut RTCPeerConnection, now: Instant) -> Result<()> {
    if from.poll_timeout().is_some_and(|time| time <= now) {
        from.handle_timeout(now)?;
    }
    while from.poll_event().is_some() {}
    while let Some(mut packet) = from.poll_write() {
        let route = &mut packet.transport;
        std::mem::swap(&mut route.peer_addr, &mut route.local_addr);
        packet.now = now;
        to.handle_read(packet)?;
    }
    Ok(())
}

#[test]
fn losing_the_last_packet_does_not_cost_a_full_retransmission_timeout() -> Result<()> {
    for index in 0..2 {
        let mut link = Link::open()?;
        let id = link.ids[index];
        // A multi-packet transfer gives the sender RTT samples before its last part.
        // A lone initial packet can include the receiver's delayed ACK in that estimate.
        link.send(id, &[1; wire::PART_BYTES_MAX])?;
        link.advance(300)?;
        assert_eq!(link.received.len(), 1);
        assert_eq!(link.mac.data_channel(id).unwrap().outstanding_bytes(), 0);
        link.send(id, b"last")?;
        // Drop the only outgoing datagram. No later message can reveal a sequence gap.
        let lost = link.mac.poll_write().expect("expected the last packet");
        assert_eq!(lost.message[0], 23, "DTLS application data");
        assert!(link.mac.poll_write().is_none());
        link.advance(500)?;
        assert_eq!(
            link.received.len(),
            2,
            "lost tail still missing after 500 ms"
        );
        assert_eq!(link.received[1], (id, BytesMut::from(&b"last"[..])));
        link.advance(1500)?;
        assert_eq!(link.received.len(), 2, "a retransmit duplicated the tail");
    }
    Ok(())
}

#[test]
fn a_live_message_crosses_before_a_backlog_of_picture_parts() -> Result<()> {
    let mut link = Link::open()?;
    let [board, live] = link.ids;
    const PARTS: u8 = 24;
    for index in 0..PARTS {
        link.send(board, &[index; wire::PART_BYTES_MAX])?;
    }
    link.send(live, b"ink")?;
    link.advance(500)?;
    let ink = link
        .received
        .iter()
        .position(|(id, _)| *id == live)
        .unwrap();
    assert!(ink < usize::from(PARTS) / 2, "ink waited for {ink} parts");
    assert_eq!(link.received.remove(ink).1, &b"ink"[..]);
    assert_eq!(link.received.len(), usize::from(PARTS));
    for (index, (id, part)) in link.received.iter().enumerate() {
        assert_eq!(*id, board);
        assert!(part[..] == [index as u8; wire::PART_BYTES_MAX]);
    }
    Ok(())
}
