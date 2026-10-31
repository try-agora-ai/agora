//! #621: the vault's defence against SSRF, the same as the API's (packages/domain/src/adapters/mcp/server-address.ts,
//! ADR-0063). The discovery and the registration call addresses the Owner wrote or a server's metadata named, from
//! inside the vault's network: only `https`, never with a user in the address, never to `localhost`, and only to a
//! public address, as written or as its name resolves. The request then goes to the addresses checked, so a name that
//! answers a public address first and a private one after (DNS rebinding) does not reach the second. The allowed hosts
//! (`host:port`) are the ones development and the tests serve over plain HTTP on this machine.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use reqwest::Url;

/// Refused before anything is opened; never says the address, which is the Owner's text.
#[derive(Debug, PartialEq, Eq)]
pub struct Refused;

const BLOCKED_V4: [(Ipv4Addr, u8); 14] = [
    (Ipv4Addr::new(0, 0, 0, 0), 8), // "this network"
    (Ipv4Addr::new(10, 0, 0, 0), 8),
    (Ipv4Addr::new(100, 64, 0, 0), 10), // shared address space (carrier-grade NAT)
    (Ipv4Addr::new(127, 0, 0, 0), 8),
    (Ipv4Addr::new(169, 254, 0, 0), 16), // link-local, the cloud's metadata among them
    (Ipv4Addr::new(172, 16, 0, 0), 12),
    (Ipv4Addr::new(192, 0, 0, 0), 24),
    (Ipv4Addr::new(192, 0, 2, 0), 24),
    (Ipv4Addr::new(192, 168, 0, 0), 16),
    (Ipv4Addr::new(198, 18, 0, 0), 15),
    (Ipv4Addr::new(198, 51, 100, 0), 24),
    (Ipv4Addr::new(203, 0, 113, 0), 24),
    (Ipv4Addr::new(224, 0, 0, 0), 4), // multicast
    (Ipv4Addr::new(240, 0, 0, 0), 4), // reserved, the broadcast address among them
];

const BLOCKED_V6: [(Ipv6Addr, u8); 10] = [
    (Ipv6Addr::UNSPECIFIED, 96), // IPv4-compatible, `::` and `::1` among them: an IPv4 address in the last 32 bits
    (Ipv6Addr::new(0x64, 0xff9b, 0, 0, 0, 0, 0, 0), 96), // NAT64: an IPv4 address behind it
    (Ipv6Addr::new(0x64, 0xff9b, 1, 0, 0, 0, 0, 0), 48), // local-use NAT64 (RFC 8215)
    (Ipv6Addr::new(0x2001, 0, 0, 0, 0, 0, 0, 0), 32), // Teredo: an IPv4 address in it
    (Ipv6Addr::new(0x2002, 0, 0, 0, 0, 0, 0, 0), 16), // 6to4: an IPv4 address in it
    (Ipv6Addr::new(0x100, 0, 0, 0, 0, 0, 0, 0), 64),
    (Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 0), 32),
    (Ipv6Addr::new(0xfc00, 0, 0, 0, 0, 0, 0, 0), 7),  // unique local
    (Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 0), 10), // link-local
    (Ipv6Addr::new(0xff00, 0, 0, 0, 0, 0, 0, 0), 8),  // multicast
];

/// Whether a request from the vault may go to `address`: not of this machine nor of a private network.
pub fn is_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(v4) => !BLOCKED_V4.iter().any(|(network, prefix)| {
            let mask = u32::MAX.checked_shl(32 - u32::from(*prefix)).unwrap_or(0);
            u32::from(v4) & mask == u32::from(*network)
        }),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => is_public(IpAddr::V4(v4)),
            None => !BLOCKED_V6.iter().any(|(network, prefix)| {
                let mask = u128::MAX.checked_shl(128 - u32::from(*prefix)).unwrap_or(0);
                u128::from(v6) & mask == u128::from(*network)
            }),
        },
    }
}

/// The IP address a URL's host writes, IPv6 without its brackets; `None` for a name.
fn ip_of(host: &str) -> Option<IpAddr> {
    host.trim_start_matches('[').trim_end_matches(']').parse().ok()
}

/// Who may be called, and how.
pub struct Egress {
    allowed_hosts: Vec<String>,
    timeout: Duration,
}

impl Egress {
    pub fn new(allowed_hosts: Vec<String>, timeout: Duration) -> Self {
        Self { allowed_hosts, timeout }
    }

    /// The address when it may be called at all: an allowed host over HTTP or HTTPS, or else `https`, without a user,
    /// not `localhost` (RFC 6761) and, when it is an IP address, a public one.
    pub fn check(&self, raw: &str) -> Result<Url, Refused> {
        let url = Url::parse(raw).map_err(|_| Refused)?;
        if !url.username().is_empty() || url.password().is_some() {
            return Err(Refused);
        }
        if self.is_allowed(&url) {
            return matches!(url.scheme(), "http" | "https").then_some(url).ok_or(Refused);
        }
        let host = url.host_str().ok_or(Refused)?;
        let name = host.trim_end_matches('.').to_ascii_lowercase();
        let local = name == "localhost" || name.ends_with(".localhost");
        let private = ip_of(host).is_some_and(|address| !is_public(address));
        if url.scheme() != "https" || local || private {
            return Err(Refused);
        }
        Ok(url)
    }

    fn is_allowed(&self, url: &Url) -> bool {
        let host = match (url.host_str(), url.port()) {
            (Some(host), Some(port)) => format!("{host}:{port}"),
            (Some(host), None) => host.to_string(),
            _ => return false,
        };
        self.allowed_hosts.contains(&host)
    }

    /// A client for one checked address: its name resolved now, every address it gives public, and the connection
    /// pinned to them. It follows no redirect, which could send it elsewhere, and takes no proxy from the environment.
    pub async fn client_for(&self, url: &Url) -> Result<reqwest::Client, Refused> {
        let builder = reqwest::Client::builder()
            .timeout(self.timeout)
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy();
        let builder = match url.host_str() {
            Some(name) if ip_of(name).is_none() && !self.is_allowed(url) => {
                let port = url.port_or_known_default().ok_or(Refused)?;
                let addresses: Vec<SocketAddr> = tokio::net::lookup_host((name, port))
                    .await
                    .map_err(|_| Refused)?
                    .collect();
                if addresses.is_empty() || !addresses.iter().all(|address| is_public(address.ip())) {
                    return Err(Refused);
                }
                builder.resolve_to_addrs(name, &addresses)
            }
            _ => builder,
        };
        builder.build().map_err(|_| Refused)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // fails if: an address of this machine, of a private network or of the cloud's metadata counts as public, in
    // IPv4, IPv6 or IPv4 mapped in IPv6, or a public one is refused
    #[test]
    fn only_public_addresses_are_public() {
        for (address, public) in [
            ("8.8.8.8", true),
            ("2606:4700::1111", true),
            ("127.0.0.1", false),
            ("10.0.0.1", false),
            ("100.64.0.1", false),
            ("169.254.169.254", false),
            ("172.31.255.255", false),
            ("192.168.1.1", false),
            ("0.0.0.0", false),
            ("255.255.255.255", false),
            ("::1", false),
            ("::", false),
            ("::ffff:169.254.169.254", false),
            ("::ffff:8.8.8.8", true),
            ("fd00::1", false),
            ("fe80::1", false),
            ("64:ff9b::a9fe:a9fe", false),
            ("::a9fe:a9fe", false),
            ("::7f00:1", false),
            ("2002:a9fe:a9fe::1", false),
            ("2002:7f00:1::1", false),
            ("2001:0:4136:e378:8000:63bf:3fff:fdd2", false),
            ("64:ff9b:1::a9fe:a9fe", false),
            ("2001:4860:4860::8888", true),
        ] {
            assert_eq!(is_public(address.parse().unwrap()), public, "{address}");
        }
    }

    // fails if: a name that resolves to an address of this machine is called
    #[tokio::test]
    async fn a_name_resolving_to_a_private_address_is_refused() {
        let egress = Egress::new(Vec::new(), Duration::from_secs(1));
        // RFC 6761 leaves `localhost` out of `check`; resolved, it is still refused.
        let url = Url::parse("https://localhost/mcp").unwrap();

        assert!(egress.client_for(&url).await.is_err());
    }
}
