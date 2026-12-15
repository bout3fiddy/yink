//! Test fixture only. One local WebRTC peer per process. No board files or tokens.
#![forbid(unsafe_code)]
#[cfg(test)]
mod link;
mod state;
mod wire;

use bytes::{Bytes, BytesMut};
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
        PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCIceGatheringState,
        RTCSessionDescription, SettingEngine, SettingEngineBuilder,
    },
};

const QUEUE_MESSAGES_MAX: usize = 128;
const BUFFER_BYTES_MAX: usize = 8 * 1024 * 1024;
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
fn read_parent(tx: mpsc::Sender<Input>) {
    let mut pipe = io::stdin().lock();
    loop {
        let next = wire::read(&mut pipe);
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
    let offer = RTCSessionDescription::offer(String::from_utf8(body.into())?)?;
    peer.set_remote_description(offer).await?;
    let answer = peer.create_answer(None).await?;
    peer.set_local_description(answer).await?;
    gather.wait_for(|done| *done).await?;
    let description = peer
        .local_description()
        .await
        .ok_or("no local description")?;
    Ok(Bytes::from(description.sdp))
}

struct Session<'a> {
    state: State,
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

    async fn dispatch(&mut self, input: Input) -> Result<bool> {
        let (event, body) = match input {
            Input::Parent(frame) => frame?,
            Input::Open(ch) => {
                let lane = match ch.label().await?.as_str() {
                    "board" => Lane::Board,
                    "live" => Lane::Live,
                    _ => return Err("unexpected label".into()),
                };
                if !matches!(ch.poll().await, Some(DataChannelEvent::OnOpen)) {
                    return Err("expected open".into());
                }
                let event = Event::Open(lane);
                if self.state.step(event) != Effect::Open {
                    return Err("unexpected open".into());
                }
                self.readers
                    .spawn(read_channel(self.inbox.clone(), lane, ch.clone()));
                self.channels[lane as usize] = Some(ch);
                wire::send(&mut self.output, event, &[])?;
                return Ok(true);
            }
            Input::Received(lane, bytes) => {
                let event = Event::Data(lane);
                if self.state.step(event) != Effect::Forward {
                    return Err("unexpected message".into());
                }
                wire::send(&mut self.output, event, &bytes)?;
                return Ok(true);
            }
            Input::Closed(lane) => (Event::Callback(lane), Bytes::new()),
        };
        match (self.state.step(event), event) {
            (Effect::Answer, _) => {
                let sdp = answer(self.peer, &mut self.gather, body).await?;
                wire::send(&mut self.output, event, &sdp)?;
            }
            (Effect::Forward, Event::Data(lane)) => {
                let channel = self.channel(lane)?;
                channel.try_send(BytesMut::from(body)).await?;
            }
            (Effect::Ice, _) => {
                self.peer
                    .add_ice_candidate(serde_json::from_slice(&body)?)
                    .await?;
            }
            (Effect::Close, Event::Close(lane) | Event::Callback(lane)) => {
                if matches!(event, Event::Close(_)) {
                    self.channel(lane)?.close().await?;
                }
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
        if !timeout(OPERATION_MAX, session.dispatch(input)).await?? {
            return Ok(());
        }
    }
}

#[tokio::main(worker_threads = 2)]
async fn main() -> std::process::ExitCode {
    // Third-party parse errors can include the entire source line.
    if run().await.is_err() {
        eprintln!("RTC trial failed");
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}

fn settings() -> SettingEngine {
    SettingEngineBuilder::new()
        // Browsers allocate either even or odd stream numbers for our two channels.
        .with_sctp_max_inbound_streams(4)
        // Keep live edits moving through a picture backlog. A missing final datagram
        // has no later sequence gap to report, so also probe for tail loss.
        .with_sctp_weighted_fair_queueing(true)
        .with_sctp_rack_tlp(true)
        .build()
}

async fn run() -> Result<()> {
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
        .with_setting_engine(settings())
        .with_handler(Arc::new(handler))
        .with_udp_addrs(vec!["127.0.0.1:0"])
        // try_send accounts for the incoming body under the channel lock. The pipe
        // rejects any single message larger than a part, including on an empty lane.
        .with_data_channel_send_buffer_limit(BUFFER_BYTES_MAX);
    let peer = timeout(OPERATION_MAX, builder.build()).await??;
    std::thread::Builder::new()
        .name("input".into())
        .spawn(move || read_parent(tx))?;
    let session = Session {
        state: State::default(),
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
