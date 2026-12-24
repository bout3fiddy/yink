//! One admitted WebRTC meeting per process. No board files or tokens.
#![forbid(unsafe_code)]
mod checks;
#[cfg(test)]
mod link;
mod network;
mod state;
mod wire;

use bytes::Bytes;
#[cfg(test)]
use bytes::BytesMut;
use network::Network;
use rtc::ice::mdns::MulticastDnsMode;
use rtc::peer_connection::configuration::setting_engine::SctpMaxMessageSize;
use state::{Effect, Event, Lane, State};
use std::io::{self, BufWriter};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinSet;
use tokio::time::timeout;
use webrtc::{
    data_channel::{DataChannel, DataChannelEvent, RTCDataChannelMessage},
    peer_connection::{
        PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCIceCandidateType,
        RTCIceGatheringState, RTCPeerConnectionIceEvent, RTCPeerConnectionState, SettingEngine,
        SettingEngineBuilder,
    },
};

const QUEUE_MESSAGES_MAX: usize = 128;
const BUFFER_BYTES_MAX: usize = 8 * 1024 * 1024;
// How often the paths to a page are tried while none is chosen. The page often finds its own
// places a moment after our first try, and nothing is secured until the next: the library's
// 200 ms was most of a phone's wait at home. The tries last 1.4 s in all, as they did.
const CHECK_EVERY: Duration = Duration::from_millis(50);
const CHECKS_MAX: u16 = 28;
// Match direct.ts: a slow STUN lookup yields the host candidates, then rests.
const GATHER_MAX: Duration = Duration::from_secs(2);
const OPERATION_MAX: Duration = Duration::from_secs(5);
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
type Channel = Arc<dyn DataChannel>;

enum Input {
    Parent(io::Result<(Event, Bytes)>),
    Open(Channel),
    Received(Lane, Bytes),
    Closed(Lane),
}

#[derive(Clone)]
struct Inbox {
    tx: mpsc::Sender<Input>,
    failed: watch::Sender<bool>,
}

impl Inbox {
    // A callback must never block the peer's own receiver waiting for capacity.
    fn post(&self, input: Input) {
        if self.tx.try_send(input).is_err() {
            self.failed.send_replace(true);
        }
    }
}

struct Handler {
    inbox: Inbox,
    gathered: watch::Sender<bool>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            self.gathered.send_replace(true);
        }
    }

    async fn on_ice_candidate(&self, event: RTCPeerConnectionIceEvent) {
        // The router can map a port as soon as the first IPv4 reflexive address
        // is known. A quiet second interface must not hold that answer back.
        let place = event.candidate;
        if place.typ == RTCIceCandidateType::Srflx
            && place.address.parse::<std::net::Ipv4Addr>().is_ok()
        {
            self.gathered.send_replace(true);
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        // A phone can recover from Disconnected. Only the transport's final states
        // retire the meeting, even if its data channel never reports a close.
        if matches!(
            state,
            RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed
        ) {
            self.inbox.failed.send_replace(true);
        }
    }

    async fn on_data_channel(&self, channel: Channel) {
        self.inbox.post(Input::Open(channel));
    }
}

fn received(lane: Lane, msg: RTCDataChannelMessage) -> Result<Input> {
    if msg.is_string || msg.data.is_empty() || msg.data.len() > wire::PART_BYTES_MAX {
        return Err("invalid data".into());
    }
    Ok(Input::Received(lane, msg.data.freeze()))
}

async fn read_channel(inbox: Inbox, lane: Lane, channel: Channel) -> Result<()> {
    while let Some(event) = channel.poll().await {
        match event {
            DataChannelEvent::OnMessage(msg) => inbox.post(received(lane, msg)?),
            DataChannelEvent::OnClose => {
                inbox.post(Input::Closed(lane));
                return Ok(());
            }
            DataChannelEvent::OnClosing
            | DataChannelEvent::OnBufferedAmountLow
            | DataChannelEvent::OnBufferedAmountHigh => {}
            _ => return Err("bad channel".into()),
        }
    }
    Err("channel lost".into())
}

// A full inbox leaves at most one more frame in this thread. The process owns
// the blocking stdin thread so a pipe read cannot hold up runtime shutdown.
fn read_parent(tx: mpsc::Sender<Input>, mode: wire::Mode) {
    let mut pipe = io::stdin().lock();
    loop {
        let next = wire::read_mode(&mut pipe, mode);
        let done = matches!(next, Err(_) | Ok((Event::Stop, _)));
        if tx.blocking_send(Input::Parent(next)).is_err() || done {
            return;
        }
    }
}

async fn answer(
    peer: &dyn PeerConnection,
    gather: &mut watch::Receiver<bool>,
    body: Bytes,
) -> Result<Bytes> {
    let offer = network::offer(String::from_utf8(body.into())?)?;
    peer.set_remote_description(offer).await?;
    let answer = peer.create_answer(None).await?;
    peer.set_local_description(answer).await?;
    if let Ok(ready) = timeout(GATHER_MAX, gather.wait_for(|done| *done)).await {
        drop(ready?);
    }
    let description = peer
        .local_description()
        .await
        .ok_or("no local description")?;
    Ok(Bytes::from(network::data_answer(&description.sdp)?))
}

struct Session<'a> {
    state: State,
    line: wire::Line,
    channels: [Option<Channel>; 2],
    peer: &'a dyn PeerConnection,
    // State admits each lane once. Dropping the session aborts both readers.
    readers: JoinSet<Result<()>>,
    inbox: Inbox,
    gather: watch::Receiver<bool>,
    output: BufWriter<io::StdoutLock<'a>>,
}

impl Session<'_> {
    fn channel(&self, lane: Lane) -> Result<&Channel> {
        self.channels[lane as usize]
            .as_ref()
            .ok_or_else(|| "missing channel".into())
    }

    async fn open(&mut self, channel: Channel) -> Result<()> {
        let lane = match channel.label().await?.as_str() {
            "board" => Lane::Board,
            "live" => Lane::Live,
            _ => return Err("unexpected label".into()),
        };
        if !channel.ordered().await?
            || channel.max_retransmits().await?.is_some()
            || channel.max_packet_life_time().await?.is_some()
        {
            return Err("expected reliable ordered channel".into());
        }
        if !matches!(channel.poll().await, Some(DataChannelEvent::OnOpen)) {
            return Err("expected open".into());
        }
        let event = Event::Open(lane);
        if self.state.step(event) != Effect::Open {
            return Err("unexpected open".into());
        }
        self.line.open(lane);
        self.readers
            .spawn(read_channel(self.inbox.clone(), lane, channel.clone()));
        self.channels[lane as usize] = Some(channel);
        wire::send(&mut self.output, event, &[])?;
        Ok(())
    }

    async fn dispatch(&mut self, input: Input) -> Result<bool> {
        let (event, body) = match input {
            Input::Parent(frame) => frame?,
            Input::Open(ch) => {
                self.open(ch).await?;
                return Ok(true);
            }
            Input::Received(lane, bytes) => {
                let event = Event::Data(lane);
                if self.state.step(event) != Effect::Forward {
                    return Err("unexpected message".into());
                }
                self.line.receive(&mut self.output, lane, bytes)?;
                return Ok(true);
            }
            Input::Closed(lane) => (Event::Callback(lane), Bytes::new()),
        };
        match (self.state.step(event), event) {
            (Effect::Gather, Event::Offer) => {
                let sdp = answer(self.peer, &mut self.gather, body).await?;
                if self.state.step(Event::Answer) != Effect::Answer {
                    return Err("no pending answer".into());
                }
                wire::send(&mut self.output, event, &sdp)?;
            }
            (Effect::Forward, Event::Data(lane)) => {
                let channel = self.channel(lane)?;
                for part in self.line.cut(body)? {
                    channel.try_send(part).await?;
                }
            }
            (Effect::Ice, _) => {
                // One unsupported candidate need not strand other paths (direct.ts).
                if let Ok(ice) = network::trickle(&body) {
                    let _ = self.peer.add_ice_candidate(ice).await;
                }
            }
            (Effect::Close, Event::Close(lane) | Event::Callback(lane)) => {
                if matches!(event, Event::Close(_)) {
                    self.channel(lane)?.close().await?;
                }
                self.line.close(lane);
                self.channels[lane as usize] = None;
                wire::send(&mut self.output, Event::Close(lane), &[])?;
            }
            (Effect::Ignore, Event::Callback(_)) => {}
            (Effect::Stop, Event::Stop) => return Ok(false),
            _ => return Err("out of order peer frame".into()),
        }
        Ok(true)
    }
}

async fn serve(
    mut session: Session<'_>,
    mut rx: mpsc::Receiver<Input>,
    mut error: watch::Receiver<bool>,
) -> Result<()> {
    loop {
        let input = tokio::select! {
            biased;
            _ = error.changed() => return Err("invalid peer input or callback queue full".into()),
            Some(done) = session.readers.join_next(), if !session.readers.is_empty() => {
                done??;
                continue;
            }
            next = rx.recv() => next.ok_or("peer inbox closed")?,
        };
        tokio::select! {
            biased;
            _ = error.changed() => return Err("peer retired".into()),
            next = timeout(OPERATION_MAX, session.dispatch(input)) => {
                if !next?? {
                    return Ok(());
                }
            }
        }
    }
}

#[tokio::main(worker_threads = 2)]
async fn main() -> std::process::ExitCode {
    // Third-party parse errors can include the entire source line.
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args == ["--check"] {
        println!("yink-rtc-1");
        return std::process::ExitCode::SUCCESS;
    }
    // A panic in a third-party parser must not print its input or leave a
    // partially live worker behind. The parent owns cleanup on any exit.
    std::panic::set_hook(Box::new(|_| std::process::exit(1)));
    if run(&args).await.is_err() {
        eprintln!("RTC peer failed");
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}

fn settings() -> SettingEngine {
    SettingEngineBuilder::new()
        .with_multicast_dns_mode(MulticastDnsMode::Disabled)
        .with_ice_connection_attempts(Some(CHECK_EVERY), Some(CHECKS_MAX))
        .with_sctp_max_message_size(SctpMaxMessageSize::Bounded(wire::PART_BYTES_MAX as u32))
        // Browsers allocate either even or odd stream numbers for our two channels.
        .with_sctp_max_inbound_streams(4)
        // Keep live edits moving through a picture backlog. A missing final datagram
        // has no later sequence gap to report, so also probe for tail loss.
        .with_sctp_weighted_fair_queueing(true)
        .with_sctp_rack_tlp(true)
        .build()
}

async fn run(args: &[String]) -> Result<()> {
    let (network, mode) = Network::parse(args)?;
    let (tx, rx) = mpsc::channel(QUEUE_MESSAGES_MAX);
    let (failed, error) = watch::channel(false);
    let inbox = Inbox {
        tx: tx.clone(),
        failed,
    };
    let (gathered, gather) = watch::channel(false);
    let handler = Handler {
        inbox: inbox.clone(),
        gathered,
    };
    let builder = PeerConnectionBuilder::new()
        .with_runtime(checks::runtime()?)
        .with_setting_engine(settings())
        .with_handler(Arc::new(handler))
        .with_configuration(network.configuration())
        .with_udp_addrs(network.addresses()?)
        // try_send accounts for the incoming body under the channel lock. The pipe
        // rejects any single message larger than a part, including on an empty lane.
        .with_data_channel_send_buffer_limit(BUFFER_BYTES_MAX);
    let peer = timeout(OPERATION_MAX, builder.build()).await??;
    std::thread::Builder::new()
        .name("input".into())
        .spawn(move || read_parent(tx, mode))?;
    let session = Session {
        state: State::default(),
        line: wire::Line::new(mode),
        channels: [None, None],
        peer: &peer,
        inbox,
        readers: JoinSet::new(),
        gather,
        output: BufWriter::with_capacity(wire::PART_BYTES_MAX + 5, io::stdout().lock()),
    };
    let result = serve(session, rx, error).await;
    timeout(OPERATION_MAX, peer.close()).await??;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_lanes_take_only_nonempty_binary_parts_within_the_pipe_limit() {
        for lane in [Lane::Board, Lane::Live] {
            for size in [0, 1, wire::PART_BYTES_MAX, wire::PART_BYTES_MAX + 1] {
                for is_string in [false, true] {
                    let msg = RTCDataChannelMessage {
                        data: BytesMut::zeroed(size),
                        is_string,
                    };
                    let input = received(lane, msg);
                    let accepted = !is_string && (1..=wire::PART_BYTES_MAX).contains(&size);
                    assert_eq!(input.is_ok(), accepted);
                    if accepted {
                        assert!(matches!(input, Ok(Input::Received(id, data))
                            if id == lane && data.len() == size));
                    }
                }
            }
        }
    }

    #[test]
    fn saturation_signals_shutdown_outside_the_queue() {
        let (tx, mut rx) = mpsc::channel(QUEUE_MESSAGES_MAX);
        let (failed, observer) = watch::channel(false);
        let inbox = Inbox { tx, failed };
        for _ in 0..QUEUE_MESSAGES_MAX {
            inbox.post(Input::Closed(Lane::Live));
        }
        assert!(!*observer.borrow());
        inbox.post(Input::Closed(Lane::Board));
        assert!(*observer.borrow());
        for _ in 0..QUEUE_MESSAGES_MAX {
            assert!(matches!(rx.try_recv(), Ok(Input::Closed(Lane::Live))));
        }
    }
}
