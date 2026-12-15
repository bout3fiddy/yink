//! Test fixture only. One local WebRTC peer per process. No board files or tokens.
#![forbid(unsafe_code)]
mod state;
mod wire;

use bytes::Bytes;
use state::{Effect, Event, Lane, State};
use std::io::{self, BufWriter};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio::time::timeout;
use webrtc::{
    api::{setting_engine::SettingEngine, APIBuilder},
    data_channel::RTCDataChannel,
    peer_connection::{sdp::session_description::RTCSessionDescription, RTCPeerConnection},
};

const QUEUE_MESSAGES_MAX: usize = 128;
const BUFFER_BYTES_MAX: usize = 8 * 1024 * 1024;
const OPERATION_MAX: Duration = Duration::from_secs(5);
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
type Channel = Arc<RTCDataChannel>;

enum Input {
    Parent(io::Result<(Event, Bytes)>),
    Open(Lane, Channel),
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

    fn attach(&self, channel: Channel) {
        let lane = match channel.label() {
            "board" => Lane::Board,
            "live" => Lane::Live,
            _ => {
                self.failed.send_replace(true);
                return;
            }
        };
        let open = self.clone();
        let weak = Arc::downgrade(&channel);
        channel.on_open(Box::new(move || {
            if let Some(ch) = weak.upgrade() {
                open.post(Input::Open(lane, ch));
            } else {
                open.failed.send_replace(true);
            }
            Box::pin(async {})
        }));
        let close = self.clone();
        channel.on_close(Box::new(move || {
            close.post(Input::Closed(lane));
            Box::pin(async {})
        }));
        let message = self.clone();
        channel.on_message(Box::new(move |part| {
            if part.is_string || part.data.is_empty() || part.data.len() > wire::PART_BYTES_MAX {
                message.failed.send_replace(true);
            } else {
                message.post(Input::Received(lane, part.data));
            }
            Box::pin(async {})
        }));
    }
}

// Read one frame ahead at most when the actor is busy. The process owns the
// blocking stdin thread so a pipe read cannot hold up runtime shutdown.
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

async fn answer(peer: &RTCPeerConnection, body: Bytes) -> Result<Bytes> {
    let offer = RTCSessionDescription::offer(String::from_utf8(body.into())?)?;
    peer.set_remote_description(offer).await?;
    let answer = peer.create_answer(None).await?;
    let mut gather = peer.gathering_complete_promise().await;
    peer.set_local_description(answer).await?;
    // The library closes the notification channel when gathering finishes.
    gather.recv().await;
    let description = peer
        .local_description()
        .await
        .ok_or("no local description")?;
    Ok(Bytes::from(description.sdp))
}

struct Session<'a> {
    state: State,
    channels: [Option<Channel>; 2],
    peer: &'a RTCPeerConnection,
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
            Input::Open(lane, ch) => {
                let event = Event::Open(lane);
                if self.state.step(event) != Effect::Open {
                    return Err("unexpected open".into());
                }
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
                let sdp = answer(self.peer, body).await?;
                wire::send(&mut self.output, event, &sdp)?;
            }
            (Effect::Forward, Event::Data(lane)) => {
                let channel = self.channel(lane)?;
                if channel.buffered_amount().await > BUFFER_BYTES_MAX - body.len() {
                    return Err("channel full".into());
                }
                if channel.send(&body).await? != body.len() {
                    return Err("short data channel write".into());
                }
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

async fn serve(peer: &RTCPeerConnection) -> Result<()> {
    let (tx, mut rx) = mpsc::channel(QUEUE_MESSAGES_MAX);
    let (failed, mut error) = watch::channel(false);
    let inbox = Inbox {
        tx: tx.clone(),
        failed,
    };
    peer.on_data_channel(Box::new(move |ch| {
        inbox.attach(ch);
        Box::pin(async {})
    }));
    std::thread::Builder::new()
        .name("input".into())
        .spawn(move || read_parent(tx))?;
    let mut session = Session {
        state: State::default(),
        channels: [None, None],
        peer,
        output: BufWriter::with_capacity(wire::PART_BYTES_MAX + 5, io::stdout().lock()),
    };
    loop {
        let input = tokio::select! {
            biased;
            _ = error.changed() => return Err("invalid peer input or callback queue full".into()),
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

async fn run() -> Result<()> {
    let mut settings = SettingEngine::default();
    settings.set_include_loopback_candidate(true);
    settings.set_ip_filter(Box::new(|ip| ip.is_loopback() && ip.is_ipv4()));
    let api = APIBuilder::new().with_setting_engine(settings).build();
    let peer = api.new_peer_connection(Default::default()).await?;
    let result = serve(&peer).await;
    timeout(OPERATION_MAX, peer.close()).await??;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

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
