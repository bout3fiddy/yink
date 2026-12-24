//! Exercise the peer's actual transport settings with a virtual clock. No sockets or sleeps.
use super::{settings, wire, Result};
use bytes::BytesMut;
use rtc::data_channel::{RTCDataChannelInit, RTCDataChannelState};
use rtc::peer_connection::event::RTCPeerConnectionEvent;
use rtc::peer_connection::message::RTCMessage;
use rtc::peer_connection::state::RTCPeerConnectionState;
use rtc::peer_connection::transport::RTCIceCandidateInit;
use rtc::peer_connection::{RTCPeerConnection, RTCPeerConnectionBuilder};
use rtc::sansio::Protocol;
use rtc::shared::{TaggedBytesMut, TransportContext};
use rtc::stun::attributes::{
    ATTR_ICE_CONTROLLING, ATTR_PRIORITY, ATTR_USERNAME, ATTR_USE_CANDIDATE,
};
use rtc::stun::fingerprint::FINGERPRINT;
use rtc::stun::integrity::MessageIntegrity;
use rtc::stun::message::{Message, Setter, TransactionId, BINDING_REQUEST, BINDING_SUCCESS};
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
    fn negotiated() -> Result<Self> {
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
        Ok(Self {
            now,
            ids,
            mac,
            phone,
            received: Vec::new(),
        })
    }

    fn open() -> Result<Self> {
        let mut link = Self::negotiated()?;
        link.advance(500)?;
        for peer in [&mut link.mac, &mut link.phone] {
            for id in link.ids {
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

// The answer is made before the page knows its own places: nothing crosses until it does. The
// Mac's next try must follow soon after, or every phone at home waits for it.
#[test]
fn a_page_slow_to_find_itself_is_met_soon_after() -> Result<()> {
    let mut link = Link::negotiated()?;
    for _ in 0..60 {
        link.now += Duration::from_millis(1);
        for peer in [&mut link.mac, &mut link.phone] {
            if peer.poll_timeout().is_some_and(|time| time <= link.now) {
                peer.handle_timeout(link.now)?;
            }
            while peer.poll_write().is_some() {}
        }
    }
    link.advance(110)?;
    for id in link.ids {
        let lane = link.phone.data_channel(id).unwrap();
        assert_eq!(lane.ready_state(), RTCDataChannelState::Open);
    }
    Ok(())
}

// Told to stop, the Mac says so on the wire: the phone need not wait to miss it.
#[test]
fn a_mac_that_closes_tells_the_phone() -> Result<()> {
    let mut link = Link::open()?;
    link.mac.close()?;
    link.advance(20)?;
    for id in link.ids {
        let open = link
            .phone
            .data_channel(id)
            .is_some_and(|lane| lane.ready_state() == RTCDataChannelState::Open);
        assert!(!open);
    }
    Ok(())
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

fn check(name: &str, password: Option<&str>) -> Result<Message> {
    signed_check(name, password, false)
}

fn signed_check(name: &str, password: Option<&str>, nominate: bool) -> Result<Message> {
    let mut request = Message::new();
    request.build(&[Box::new(BINDING_REQUEST), Box::new(TransactionId::new())])?;
    if nominate {
        request.add(ATTR_USE_CANDIDATE, &[]);
    }
    request.add(ATTR_USERNAME, name.as_bytes());
    request.add(ATTR_PRIORITY, &100u32.to_be_bytes());
    request.add(ATTR_ICE_CONTROLLING, &42u64.to_be_bytes());
    if let Some(password) = password {
        sign(&mut request, password)?;
    }
    FINGERPRINT.add_to(&mut request)?;
    Ok(request)
}

fn sign(message: &mut Message, password: &str) -> Result<()> {
    let provider = rtc::crypto::default_provider()?;
    MessageIntegrity::new_short_term_integrity_with_provider(
        password.to_owned(),
        provider.crypto(),
    )
    .add_to(message)?;
    Ok(())
}

#[test]
fn only_an_authenticated_check_from_a_new_address_gets_an_answer() -> Result<()> {
    check_new_address(Link::negotiated()?)?;
    check_new_address(Link::open()?)
}

fn check_new_address(mut link: Link) -> Result<()> {
    let ice = link.mac.sctp().unwrap().transport().ice_transport();
    let known = ice.get_remote_candidates().len();
    let local = ice.get_local_parameters().unwrap();
    let remote = ice.get_remote_parameters().unwrap();
    let name = format!("{}:{}", local.username_fragment, remote.username_fragment);
    let password = Some(local.password.as_str());
    let route = TransportContext {
        local_addr: "127.0.0.1:5001".parse()?,
        peer_addr: "127.0.0.1:5002".parse()?,
        ..Default::default()
    };
    let packet = |msg: &Message| TaggedBytesMut {
        now: link.now,
        transport: route,
        message: BytesMut::from(msg.raw.as_slice()),
    };
    for bad in [
        check(&name, None)?,
        check(&name, Some("other"))?,
        check("different:meeting", password)?,
    ] {
        link.mac.handle_read(packet(&bad))?;
        assert!(link.mac.poll_write().is_none());
        let ice = link.mac.sctp().unwrap().transport().ice_transport();
        assert_eq!(ice.get_remote_candidates().len(), known);
    }
    // The same route must work for the paired phone. Otherwise silence proves nothing.
    let valid = check(&name, password)?;
    link.mac.handle_read(packet(&valid))?;
    let reply = link.mac.poll_write().expect("missing STUN response");
    assert_eq!(reply.transport.peer_addr, route.peer_addr);
    let mut response = Message::new();
    response.unmarshal_binary(&reply.message)?;
    assert_eq!(response.typ, BINDING_SUCCESS);
    assert_eq!(response.transaction_id, valid.transaction_id);
    Ok(())
}

// The phone's address on its other network, as its checks reach the Mac.
struct Phone {
    name: String,
    mac_password: String,
    phone_password: String,
}

impl Phone {
    fn of(link: &Link) -> Self {
        let ice = link.mac.sctp().unwrap().transport().ice_transport();
        let local = ice.get_local_parameters().unwrap();
        let remote = ice.get_remote_parameters().unwrap();
        Self {
            name: format!("{}:{}", local.username_fragment, remote.username_fragment),
            mac_password: local.password.clone(),
            phone_password: remote.password.clone(),
        }
    }

    // One check from this port, and the phone's answer to any check the Mac sends back to it.
    fn check(&self, link: &mut Link, port: u16, password: &str, nominate: bool) -> Result<()> {
        let request = signed_check(&self.name, Some(password), nominate)?;
        self.said(link, port, &request)?;
        while let Some(packet) = link.mac.poll_write() {
            let mut asked = Message::new();
            if packet.transport.peer_addr.port() != port
                || asked.unmarshal_binary(&packet.message).is_err()
                || asked.typ != BINDING_REQUEST
            {
                continue;
            }
            let mut answer = Message::new();
            answer.build(&[Box::new(BINDING_SUCCESS), Box::new(asked.transaction_id)])?;
            sign(&mut answer, &self.phone_password)?;
            FINGERPRINT.add_to(&mut answer)?;
            self.said(link, port, &answer)?;
        }
        Ok(())
    }

    fn said(&self, link: &mut Link, port: u16, message: &Message) -> Result<()> {
        link.mac.handle_read(TaggedBytesMut {
            now: link.now,
            transport: TransportContext {
                local_addr: "127.0.0.1:5001".parse()?,
                peer_addr: format!("127.0.0.1:{port}").parse()?,
                ..Default::default()
            },
            message: BytesMut::from(message.raw.as_slice()),
        })?;
        Ok(())
    }
}

// Where the board's own bytes go now, on each of its two channels.
fn assert_sends_to(link: &mut Link, port: u16) -> Result<()> {
    for id in link.ids {
        link.send(id, b"board")?;
        let sent = std::iter::from_fn(|| link.mac.poll_write())
            .find(|packet| packet.message[0] == 23)
            .expect("missing DTLS application data");
        assert_eq!(sent.transport.peer_addr.port(), port);
    }
    Ok(())
}

// A phone leaves Wi-Fi for cellular, or IPv6 for IPv4, with the board open: it nominates the
// new path and stops answering on the old one. The Mac once kept to the first path for good,
// so the board looked open and heard nothing until the phone gave up 40 seconds later.
#[test]
fn the_mac_follows_the_path_the_phone_nominates() -> Result<()> {
    let mut link = Link::open()?;
    let phone = Phone::of(&link);
    let password = phone.mac_password.clone();
    let (first, second) = (5000, 5002);
    assert_sends_to(&mut link, first)?;

    // Neither a check that nominates nothing nor a nomination by someone else moves the line.
    phone.check(&mut link, second, &password, false)?;
    assert_sends_to(&mut link, first)?;
    phone.check(&mut link, second, "other", true)?;
    assert_sends_to(&mut link, first)?;

    phone.check(&mut link, second, &password, true)?;
    assert_sends_to(&mut link, second)?;

    // The old path stays silent for longer than a path is held without an answer.
    for _ in 0..40 {
        link.now += Duration::from_secs(1);
        link.mac.handle_timeout(link.now)?;
        phone.check(&mut link, second, &password, true)?;
        while let Some(event) = link.mac.poll_event() {
            let lost = matches!(
                event,
                RTCPeerConnectionEvent::OnConnectionStateChangeEvent(
                    RTCPeerConnectionState::Disconnected | RTCPeerConnectionState::Failed
                )
            );
            assert!(!lost, "the Mac gave up a line the phone was using");
        }
    }
    assert_sends_to(&mut link, second)?;

    // Home again.
    phone.check(&mut link, first, &password, true)?;
    assert_sends_to(&mut link, first)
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
