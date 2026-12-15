//! Peer policy. Validate the same parsed destinations ICE consumes for offers and trickle.
//! Only the parent selects the mode. Neither an offer nor a candidate names a STUN server.
use super::{wire, Result};
use rtc::ice::candidate::unmarshal_candidate;
use rtc::shared::ifaces::ifaces;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use webrtc::peer_connection::{
    RTCConfiguration, RTCConfigurationBuilder, RTCIceCandidateInit, RTCIceServer,
    RTCSessionDescription,
};

const STUN: &str = "stun:stun.cloudflare.com:3478";
const CANDIDATES_MAX: usize = 32;
const CANDIDATE_BYTES_MAX: usize = 512;
// One host candidate and at most one reflexive candidate per socket.
const ADDRESSES_MAX: usize = CANDIDATES_MAX / 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Network {
    Loopback,
    Host,
    Stun,
}

impl Network {
    pub fn parse(args: &[String]) -> Result<(Self, wire::Mode)> {
        let (args, mode) = match args {
            [rest @ .., frames] if frames == "--frames" => (rest, wire::Mode::Frames),
            _ => (args, wire::Mode::Parts),
        };
        let network = match args {
            [] => Self::Loopback,
            [one] if one == "--loopback" => Self::Loopback,
            [one] if one == "--network" => Self::Host,
            [one, two] if one == "--network" && two == "--stun" => Self::Stun,
            _ => return Err("unsupported transport".into()),
        };
        Ok((network, mode))
    }

    pub fn addresses(self) -> Result<Vec<SocketAddr>> {
        if self == Self::Loopback {
            return Ok(vec![(Ipv4Addr::LOCALHOST, 0).into()]);
        }
        let interfaces = ifaces()?;
        bind(
            interfaces
                .into_iter()
                .filter_map(|item| item.addr.map(|a| a.ip())),
        )
    }

    pub fn configuration(self) -> RTCConfiguration {
        let servers = if self == Self::Stun {
            vec![RTCIceServer {
                urls: vec![STUN.to_owned()],
                ..Default::default()
            }]
        } else {
            vec![]
        };
        RTCConfigurationBuilder::default()
            .with_ice_servers(servers)
            .build()
    }
}

fn bind(ips: impl Iterator<Item = IpAddr>) -> Result<Vec<SocketAddr>> {
    let mut addrs = Vec::new();
    for ip in ips.filter(allowed) {
        let address = SocketAddr::new(ip, 0);
        if !addrs.contains(&address) {
            addrs.push(address);
            if addrs.len() == ADDRESSES_MAX {
                break;
            }
        }
    }
    if addrs.is_empty() {
        return Err("no network address".into());
    }
    Ok(addrs)
}

fn allowed(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            (1..224).contains(&v4.octets()[0]) && !v4.is_loopback() && !v4.is_link_local()
        }
        IpAddr::V6(v6) => {
            !v6.is_multicast() && !v6.is_unicast_link_local() && v6.to_ipv4().is_none()
        }
    }
}

fn destination(value: &str) -> Result<()> {
    if value.len() > CANDIDATE_BYTES_MAX || value.contains(['\n', '\r']) {
        return Err("invalid candidate size".into());
    }
    let place = unmarshal_candidate(value)?;
    if place.port() == 0 || place.component() != 1 {
        return Err("invalid candidate port or component".into());
    }
    let address = place.address();
    if let Some(name) = address.strip_suffix(".local") {
        // Browser privacy aliases are valid but never resolved. The browser sends us
        // its authenticated checks. An mDNS reply cannot redirect an outbound check.
        let valid = |c: u8| c.is_ascii_hexdigit() || c == b'-';
        if (8..=64).contains(&name.len()) && name.bytes().all(valid) {
            return Ok(());
        }
    } else if address.parse::<IpAddr>().as_ref().is_ok_and(allowed) {
        return Ok(());
    }
    Err("invalid candidate address".into())
}

pub fn offer(sdp: String) -> Result<RTCSessionDescription> {
    let offer = RTCSessionDescription::offer(sdp)?;
    let parsed = offer.unmarshal()?;
    let [media] = parsed.media_descriptions.as_slice() else {
        return Err("expected one channel description".into());
    };
    if media.media_name.media != "application" {
        return Err("data channels only".into());
    }
    let places = media.attributes.iter().filter(|a| a.is_ice_candidate());
    for (count, place) in places.enumerate() {
        if count >= CANDIDATES_MAX {
            return Err("too many candidates".into());
        }
        destination(place.value.as_deref().ok_or("missing candidate")?)?;
    }
    Ok(offer)
}

pub fn trickle(bytes: &[u8]) -> Result<RTCIceCandidateInit> {
    let candidate: RTCIceCandidateInit = serde_json::from_slice(bytes)?;
    let value = candidate
        .candidate
        .strip_prefix("candidate:")
        .ok_or("missing prefix")?;
    destination(value)?;
    Ok(candidate)
}

// Upstream advertises both RTP and RTCP for each socket, even for SCTP. A
// data channel uses only component 1. Keep the answer and /more on one budget.
pub fn data_answer(sdp: &str) -> Result<String> {
    let mut answer = String::with_capacity(sdp.len());
    let mut count = 0;
    for line in sdp.split_inclusive('\n') {
        if line.starts_with("a=candidate:") {
            match line.split_ascii_whitespace().nth(1) {
                Some("1") => count += 1,
                Some("2") => continue,
                _ => return Err("invalid local candidate".into()),
            }
        }
        answer.push_str(line);
    }
    if !(1..=CANDIDATES_MAX).contains(&count) {
        return Err("invalid local candidate count".into());
    }
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SDP: &str = concat!(
        "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n",
        "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n",
        "c=IN IP4 0.0.0.0\r\na=mid:0\r\na=sctp-port:5000\r\n",
    );

    #[test]
    fn data_answer_keeps_the_first_component_and_line_endings() {
        let host = "a=candidate:1 1 udp 5 192.0.2.2 42 typ host\r\n";
        let rtcp = "a=candidate:1 2 udp 4 192.0.2.2 42 typ host\r\n";
        let end = "a=end-of-candidates\r\n";
        assert!(data_answer(&format!("{SDP}{rtcp}{end}")).is_err());
        let pair = format!("{host}{rtcp}");
        let full = pair.repeat(CANDIDATES_MAX);
        assert_eq!(
            data_answer(&format!("{SDP}{full}{end}")).unwrap(),
            format!("{SDP}{}{end}", host.repeat(CANDIDATES_MAX))
        );
        assert!(data_answer(&format!("{SDP}{full}{host}")).is_err());
    }

    #[test]
    fn only_a_configured_network_meeting_can_ask_stun() {
        for (args, network) in [
            ("--loopback", Network::Loopback),
            ("--network", Network::Host),
            ("--network --stun", Network::Stun),
        ] {
            for whole in [false, true] {
                let mut args: Vec<_> = args.split_whitespace().map(str::to_owned).collect();
                if whole {
                    args.push("--frames".to_owned());
                }
                let (selected, mode) = Network::parse(&args).unwrap();
                assert_eq!(selected, network);
                assert_eq!(mode == wire::Mode::Frames, whole);
                let config = selected.configuration();
                let servers = config.ice_servers();
                if network == Network::Stun {
                    assert_eq!(servers.len(), 1);
                    assert_eq!(servers[0].urls, vec![STUN]);
                } else {
                    assert!(servers.is_empty());
                }
            }
        }
        for args in [
            "--stun",
            "--loopback --stun",
            "--network turn:fixture",
            "--x",
        ] {
            let args: Vec<_> = args.split_whitespace().map(str::to_owned).collect();
            assert!(Network::parse(&args).is_err());
        }
    }

    #[test]
    fn only_unique_network_addresses_without_link_or_loopback_bind() {
        let skipped = [
            "::",
            "::1",
            "fe90::1",
            "0.0.0.0",
            "127.1.1.1",
            "169.254.0.1",
        ];
        let ips = skipped.iter().map(|ip| ip.parse().unwrap());
        assert!(bind(ips.clone()).is_err());
        let valid = ["10.0.0.3", "fd01::2", "10.0.0.3"];
        let addrs = bind(ips.chain(valid.iter().map(|ip| ip.parse().unwrap()))).unwrap();
        assert_eq!(addrs.len(), 2);
        assert!(addrs.iter().all(|a| a.port() == 0));
        let many = (1..=255).map(|d| IpAddr::V4(Ipv4Addr::new(192, 168, 0, d)));
        assert_eq!(bind(many).unwrap().len(), ADDRESSES_MAX);
        assert_eq!(
            Network::Loopback.addresses().unwrap(),
            vec![SocketAddr::from((Ipv4Addr::LOCALHOST, 0))]
        );
    }

    fn assert_place(address: &str, port: u16, expected: bool) {
        let value = format!("candidate:1 1 UDP 42 {address} {port} typ host");
        let sdp = format!("{SDP}a={value}\r\n");
        assert_eq!(offer(sdp).is_ok(), expected, "offer {value}");
        let bytes = serde_json::json!({ "candidate": value }).to_string();
        assert_eq!(
            trickle(bytes.as_bytes()).is_ok(),
            expected,
            "trickle {value}"
        );
    }

    #[test]
    fn offer_and_trickle_share_admission_on_parsed_addresses() {
        for bad in [
            "0.2.3.4",
            "127.0.0.1",
            "169.254.0.1",
            "224.1.1.1",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:7f00:1",
            "0:0:0:0:0:ffff:7f00:1",
            "::127.0.0.1",
            "fe80::a",
            "febf::a",
            "ff01::a",
            "example.net",
            "foo.local",
            "aabbccdd.local.example",
        ] {
            assert_place(bad, 123, false);
        }
        for good in ["10.0.0.1", "192.168.10.3", "2001:db8::1", "aabb-ccdd.local"] {
            assert_place(good, 0, false);
            assert_place(good, 1, true);
            assert_place(good, u16::MAX, true);
        }
    }

    #[test]
    fn reject_other_media_and_bound_the_number_of_probes() {
        let one = "a=candidate:1 1 udp 5 192.0.2.2 42 typ host\r\n";
        for (count, allowed) in [(0, true), (32, true), (33, false)] {
            assert_eq!(
                offer(format!("{SDP}{}", one.repeat(count))).is_ok(),
                allowed
            );
        }
        assert!(offer(SDP.replace("application", "video")).is_err());
        assert!(offer(format!(
            "{SDP}m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n"
        ))
        .is_err());
    }
}
