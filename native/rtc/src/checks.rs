// One helper serves one meeting. Only the first incoming STUN Binding request and first
// outgoing success reach the parent, as single bytes on a separate pipe. These are socket
// observations, not proof of a sender's identity. Never retain addresses or packet data.
use std::{
    future::Future,
    io::{self, IoSliceMut, Write},
    net::{SocketAddr, TcpListener, UdpSocket},
    pin::Pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    task::{Context, Poll},
    time::{Duration, Instant},
};
use webrtc::runtime::{
    AsyncInterval, AsyncTcpListener, AsyncTcpStream, AsyncUdpSocket, JoinHandle, RecvMeta, Runtime,
    Transmit,
};

#[derive(Debug, Default)]
struct Seen {
    request: AtomicBool,
    reply: AtomicBool,
}

fn binding(bytes: &[u8], kind: u8) -> bool {
    bytes.len() >= 20 && bytes[..2] == [kind, 1] && bytes[4..8] == [0x21, 0x12, 0xa4, 0x42]
}

fn observe(flag: &AtomicBool, kind: u8, bytes: &[u8], stride: usize) {
    if flag.load(Ordering::Relaxed) {
        return;
    }
    if bytes.chunks(stride.max(1)).any(|b| binding(b, kind)) && !flag.swap(true, Ordering::Relaxed)
    {
        let _ = io::stderr().write_all(&[kind + 2]);
    }
}

#[derive(Debug)]
struct Socket(Arc<dyn AsyncUdpSocket>, Arc<Seen>);

impl AsyncUdpSocket for Socket {
    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.0.local_addr()
    }
    fn max_gso_segments(&self) -> usize {
        self.0.max_gso_segments()
    }
    fn max_gro_segments(&self) -> usize {
        self.0.max_gro_segments()
    }

    fn poll_send(&self, cx: &mut Context<'_>, tx: &Transmit<'_>) -> Poll<io::Result<usize>> {
        let result = self.0.poll_send(cx, tx);
        if let Poll::Ready(Ok(n)) = result {
            let bytes = &tx.contents[..n.min(tx.contents.len())];
            observe(
                &self.1.reply,
                1,
                bytes,
                tx.segment_size.unwrap_or(bytes.len()),
            );
        }
        result
    }

    fn poll_recv(
        &self,
        cx: &mut Context<'_>,
        bufs: &mut [IoSliceMut<'_>],
        meta: &mut [RecvMeta],
    ) -> Poll<io::Result<usize>> {
        let result = self.0.poll_recv(cx, bufs, meta);
        if let Poll::Ready(Ok(n)) = result {
            if !self.1.request.load(Ordering::Relaxed) {
                for (buf, m) in bufs.iter().zip(meta).take(n) {
                    let bytes = &buf[..m.len.min(buf.len())];
                    observe(
                        &self.1.request,
                        0,
                        bytes,
                        if m.stride == 0 { m.len } else { m.stride },
                    );
                }
            }
        }
        result
    }
}

type Task = Pin<Box<dyn Future<Output = ()> + Send>>;
type Pending<'a, T> = Pin<Box<dyn Future<Output = io::Result<T>> + Send + 'a>>;

#[derive(Debug)]
struct Observed(Arc<dyn Runtime>, Arc<Seen>);

pub fn runtime() -> io::Result<Arc<dyn Runtime>> {
    let inner = webrtc::runtime::default_runtime().ok_or_else(|| io::Error::other("no runtime"))?;
    let _ = io::stderr().write_all(&[1]);
    Ok(Arc::new(Observed(inner, Arc::default())))
}

// Delegate scheduling, networking and socket capabilities unchanged.
impl Runtime for Observed {
    fn wrap_udp_socket(&self, socket: UdpSocket) -> io::Result<Arc<dyn AsyncUdpSocket>> {
        Ok(Arc::new(Socket(
            self.0.wrap_udp_socket(socket)?,
            self.1.clone(),
        )))
    }
    fn spawn(&self, task: Task) -> Box<dyn JoinHandle> {
        self.0.spawn(task)
    }
    fn spawn_reactor(&self, size: usize, task: Task) -> Box<dyn JoinHandle> {
        self.0.spawn_reactor(size, task)
    }
    fn wrap_tcp_listener(&self, socket: TcpListener) -> io::Result<Arc<dyn AsyncTcpListener>> {
        self.0.wrap_tcp_listener(socket)
    }
    fn connect_tcp(&self, addr: SocketAddr) -> Pending<'_, Arc<dyn AsyncTcpStream>> {
        self.0.connect_tcp(addr)
    }
    fn resolve_host<'a>(&'a self, host: &'a str) -> Pending<'a, Vec<SocketAddr>> {
        self.0.resolve_host(host)
    }
    fn now(&self) -> Instant {
        self.0.now()
    }
    fn sleep(&self, duration: Duration) -> Task {
        self.0.sleep(duration)
    }
    fn interval(&self, period: Duration) -> Box<dyn AsyncInterval> {
        self.0.interval(period)
    }
    fn block_on(&self, task: Pin<Box<dyn Future<Output = ()> + '_>>) {
        self.0.block_on(task)
    }
    fn yield_now(&self) -> Task {
        self.0.yield_now()
    }
    fn name(&self) -> &'static str {
        self.0.name()
    }
}

#[test]
fn binding_directions_are_distinct() {
    let mut packet = [0u8; 20];
    packet[1] = 1;
    assert!(!binding(&packet, 0));
    packet[4..8].copy_from_slice(&[0x21, 0x12, 0xa4, 0x42]);
    assert!(binding(&packet, 0));
    assert!(!binding(&packet, 1));
    packet[0] = 1;
    assert!(binding(&packet, 1));
    assert!(!binding(&packet, 0));
    assert!(!binding(&packet[..19], 1));
}
