use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use url::Url;

fn shared_tls_connector() -> Result<Arc<native_tls::TlsConnector>, String> {
    static TLS: OnceLock<Result<Arc<native_tls::TlsConnector>, String>> = OnceLock::new();
    TLS.get_or_init(|| {
        native_tls::TlsConnector::new()
            .map(Arc::new)
            .map_err(|e| format!("Failed to initialize system TLS connector: {e}"))
    })
    .clone()
}

const DEFAULT_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_REDIRECTS: usize = 5;
const DEFAULT_MAX_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize, Default)]
pub struct DesktopHttpFetchOpts {
    pub method: Option<String>,
    pub headers: Option<HashMap<String, String>>,
    #[serde(rename = "timeoutMs")]
    pub timeout_ms: Option<u64>,
    #[serde(rename = "maxBytes")]
    pub max_bytes: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DesktopHttpFetchWireResult {
    pub status: u16,
    #[serde(rename = "finalUrl")]
    pub final_url: String,
    pub headers: HashMap<String, String>,
    #[serde(rename = "bodyBase64")]
    pub body_base64: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DesktopAiHttpReq {
    pub url: String,
    pub method: String,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    #[serde(rename = "timeoutMs")]
    pub timeout_ms: u64,
    pub stream: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DesktopAiHttpRes {
    pub status: u16,
    pub body: String,
    #[serde(rename = "contentType")]
    pub content_type: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DesktopAiChunkEvent {
    #[serde(rename = "requestId")]
    pub request_id: String,
    #[serde(rename = "chunkText")]
    pub chunk_text: String,
    pub status: u16,
    #[serde(rename = "contentType")]
    pub content_type: String,
}

fn is_non_public_ipv4(ip: Ipv4Addr) -> bool {
    let oct = ip.octets();
    ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
        || ip.is_documentation()
        || oct[0] == 0
        || (oct[0] == 100 && (oct[1] & 0b1100_0000) == 64) // 100.64.0.0/10 CGNAT
        || (oct[0] == 192 && oct[1] == 0 && oct[2] == 0)
        || (oct[0] == 192 && oct[1] == 88 && oct[2] == 99)
        || (oct[0] == 198 && (oct[1] == 18 || oct[1] == 19))
        || oct[0] >= 240
}

fn is_non_public_ipv6(ip: Ipv6Addr) -> bool {
    if ip.is_unspecified() || ip.is_loopback() || ip.is_multicast() {
        return true;
    }
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_non_public_ipv4(v4);
    }
    let segs = ip.segments();
    // Unique local fc00::/7, link-local fe80::/10, site-local fec0::/10, doc 2001:db8::/32
    if (segs[0] & 0xfe00) == 0xfc00
        || (segs[0] & 0xffc0) == 0xfe80
        || (segs[0] & 0xffc0) == 0xfec0
        || (segs[0] == 0x2001 && segs[1] == 0x0db8)
        || (segs[0] == 0x0064 && segs[1] == 0xff9b)
        || (segs[0] == 0x0100 && segs[1] == 0)
        || segs[0] == 0x2002
    {
        return true;
    }
    false
}

pub fn is_non_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_non_public_ipv4(v4),
        IpAddr::V6(v6) => is_non_public_ipv6(v6),
    }
}

pub fn validate_public_url(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw).map_err(|_| "Invalid URL".to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Unsafe URL protocol not allowed".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Credentials in URL not allowed".to_string());
    }
    if let Some(port) = parsed.port() {
        if !matches!(port, 80 | 443 | 8080 | 8443) {
            return Err("Non-standard port not allowed".to_string());
        }
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Missing URL hostname".to_string())?
        .trim_matches(|c| c == '[' || c == ']')
        .trim_end_matches('.')
        .to_lowercase();

    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".lan")
    {
        return Err("Unsafe local hostname not allowed".to_string());
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_non_public_ip(ip) {
            return Err("Unsafe non-public IP address not allowed".to_string());
        }
    }
    Ok(parsed)
}

pub fn resolve_and_assert_public_host(hostname: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
    let clean = hostname
        .trim_matches(|c| c == '[' || c == ']')
        .split('%')
        .next()
        .unwrap_or("")
        .trim()
        .trim_end_matches('.')
        .to_lowercase();

    if clean.is_empty()
        || clean == "localhost"
        || clean.ends_with(".localhost")
        || clean.ends_with(".local")
        || clean.ends_with(".internal")
        || clean.ends_with(".lan")
    {
        return Err("Unsafe local hostname not allowed".to_string());
    }

    if let Ok(ip) = clean.parse::<IpAddr>() {
        if is_non_public_ip(ip) {
            return Err("Unsafe non-public IP address not allowed".to_string());
        }
        return Ok(vec![SocketAddr::new(ip, port)]);
    }

    let lookup_target = format!("{clean}:{port}");
    let addrs: Vec<SocketAddr> = lookup_target
        .to_socket_addrs()
        .map_err(|e| format!("DNS resolution failed: {e}"))?
        .collect();

    if addrs.is_empty() {
        return Err("DNS returned zero addresses".to_string());
    }
    for addr in &addrs {
        if is_non_public_ip(addr.ip()) {
            return Err(format!(
                "Unsafe host resolves to non-public address ({})",
                addr.ip()
            ));
        }
    }
    Ok(addrs)
}

struct PinnedResolver {
    addrs: Vec<SocketAddr>,
}

impl ureq::Resolver for PinnedResolver {
    fn resolve(&self, _netloc: &str) -> std::io::Result<Vec<SocketAddr>> {
        Ok(self.addrs.clone())
    }
}

pub fn fetch_public_url_safe(
    raw_url: &str,
    opts: DesktopHttpFetchOpts,
) -> Result<DesktopHttpFetchWireResult, String> {
    let mut current_url = validate_public_url(raw_url)?;
    let timeout_ms = opts.timeout_ms.unwrap_or(15000).clamp(1000, 45000);
    let max_bytes = opts
        .max_bytes
        .unwrap_or(DEFAULT_MAX_BYTES)
        .clamp(1024, 16 * 1024 * 1024);
    let method = match opts.method.as_deref() {
        Some("HEAD") => "HEAD",
        _ => "GET",
    };

    let mut req_headers = opts.headers.unwrap_or_default();
    if !req_headers
        .keys()
        .any(|k| k.eq_ignore_ascii_case("user-agent"))
    {
        req_headers.insert("User-Agent".to_string(), DEFAULT_UA.to_string());
    }

    for hop in 0..=MAX_REDIRECTS {
        let port = current_url.port_or_known_default().unwrap_or(443);
        let host = current_url
            .host_str()
            .ok_or_else(|| "Missing hostname".to_string())?;
        let pinned_addrs = resolve_and_assert_public_host(host, port)?;

        let agent = ureq::AgentBuilder::new()
            .tls_connector(shared_tls_connector()?)
            .redirects(0)
            .timeout_connect(Duration::from_millis(timeout_ms.min(8000)))
            .timeout(Duration::from_millis(timeout_ms))
            .resolver(PinnedResolver {
                addrs: pinned_addrs,
            })
            .build();

        let mut request = agent.request(method, current_url.as_str());
        for (k, v) in &req_headers {
            request = request.set(k, v);
        }

        let response = match request.call() {
            Ok(resp) => resp,
            Err(ureq::Error::Status(_code, resp)) => resp,
            Err(ureq::Error::Transport(tr)) => {
                return Err(format!("HTTP transport failed: {tr}"));
            }
        };

        let status = response.status();
        let mut resp_headers = HashMap::new();
        for name in response.headers_names() {
            if let Some(val) = response.header(&name) {
                resp_headers.insert(name.to_lowercase(), val.to_string());
            }
        }

        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc) = resp_headers.get("location").cloned() {
                if hop == MAX_REDIRECTS {
                    return Err("Too many HTTP redirects".to_string());
                }
                let next_url = current_url
                    .join(&loc)
                    .map_err(|_| "Invalid redirect Location URL".to_string())?;
                let validated_next = validate_public_url(next_url.as_str())?;

                // Strip sensitive headers across cross-origin redirects
                if validated_next.origin() != current_url.origin() {
                    req_headers.retain(|k, _| {
                        !k.eq_ignore_ascii_case("cookie")
                            && !k.eq_ignore_ascii_case("authorization")
                            && !k.eq_ignore_ascii_case("referer")
                    });
                }
                current_url = validated_next;
                continue;
            }
        }

        let mut buf = Vec::new();
        if method != "HEAD" {
            let mut reader = response.into_reader().take(max_bytes as u64);
            let _ = reader.read_to_end(&mut buf);
        }

        return Ok(DesktopHttpFetchWireResult {
            status,
            final_url: current_url.to_string(),
            headers: resp_headers,
            body_base64: base64::engine::general_purpose::STANDARD.encode(&buf),
        });
    }

    Err("Redirect limit exceeded".to_string())
}

pub struct MainAiHttpManager {
    active: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl MainAiHttpManager {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(HashMap::new()),
        }
    }

    pub fn abort(&self, request_id: &str) {
        if let Ok(mut guard) = self.active.lock() {
            if let Some(flag) = guard.remove(request_id) {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn abort_all(&self) {
        if let Ok(mut guard) = self.active.lock() {
            for flag in guard.values() {
                flag.store(true, Ordering::SeqCst);
            }
            guard.clear();
        }
    }

    pub fn execute<F>(
        &self,
        request_id: String,
        req: DesktopAiHttpReq,
        mut on_chunk: F,
    ) -> Result<DesktopAiHttpRes, String>
    where
        F: FnMut(DesktopAiChunkEvent),
    {
        let parsed = Url::parse(&req.url).map_err(|_| "Invalid AI endpoint URL".to_string())?;
        if parsed.scheme() != "https" && parsed.scheme() != "http" {
            return Err("Only HTTP and HTTPS AI endpoints are supported.".to_string());
        }

        let cancel_flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.active.lock() {
            guard.insert(request_id.clone(), cancel_flag.clone());
        }

        let cleanup = || {
            if let Ok(mut guard) = self.active.lock() {
                guard.remove(&request_id);
            }
        };

        let timeout_ms = req.timeout_ms.clamp(2000, 180_000);
        let tls = match shared_tls_connector() {
            Ok(t) => t,
            Err(e) => {
                cleanup();
                return Err(e);
            }
        };
        let agent = ureq::AgentBuilder::new()
            .tls_connector(tls)
            .timeout_connect(Duration::from_millis(timeout_ms.min(15_000)))
            .timeout_read(Duration::from_millis(timeout_ms))
            .build();

        let method = if req.method.eq_ignore_ascii_case("POST") {
            "POST"
        } else {
            "GET"
        };
        let mut builder = agent.request(method, parsed.as_str());
        if let Some(headers) = &req.headers {
            for (k, v) in headers {
                builder = builder.set(k, v);
            }
        }

        let call_res = if let Some(body) = &req.body {
            builder.send_string(body)
        } else {
            builder.call()
        };

        let response = match call_res {
            Ok(resp) => resp,
            Err(ureq::Error::Status(_code, resp)) => resp,
            Err(ureq::Error::Transport(tr)) => {
                cleanup();
                if cancel_flag.load(Ordering::SeqCst) {
                    return Err("AbortError".to_string());
                }
                return Err(format!("AI connection error: {tr}"));
            }
        };

        let status = response.status();
        let content_type = response.header("content-type").unwrap_or("").to_string();
        let is_sse = req.stream.unwrap_or(false)
            && (200..300).contains(&status)
            && content_type.to_lowercase().contains("text/event-stream");

        let mut reader = response.into_reader();
        let mut raw_buf = [0u8; 8192];
        let mut pending_utf8: Vec<u8> = Vec::new();
        let mut full_body = String::new();
        let mut total_bytes: usize = 0;
        let max_limit = if is_sse {
            16 * 1024 * 1024
        } else {
            8 * 1024 * 1024
        };

        loop {
            if cancel_flag.load(Ordering::SeqCst) {
                cleanup();
                return Err("AbortError".to_string());
            }
            let n = match reader.read(&mut raw_buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) => {
                    cleanup();
                    if cancel_flag.load(Ordering::SeqCst) {
                        return Err("AbortError".to_string());
                    }
                    return Err(format!("Stream read error: {e}"));
                }
            };
            total_bytes += n;
            if total_bytes > max_limit {
                cleanup();
                return Err("Response exceeds safety size limit".to_string());
            }

            pending_utf8.extend_from_slice(&raw_buf[..n]);
            let valid_str = match std::str::from_utf8(&pending_utf8) {
                Ok(s) => {
                    let owned = s.to_string();
                    pending_utf8.clear();
                    owned
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if valid_up_to == 0 {
                        if err.error_len().is_some() {
                            let lossy = String::from_utf8_lossy(&pending_utf8).into_owned();
                            pending_utf8.clear();
                            lossy
                        } else {
                            continue;
                        }
                    } else {
                        let owned =
                            String::from_utf8_lossy(&pending_utf8[..valid_up_to]).into_owned();
                        pending_utf8.drain(..valid_up_to);
                        owned
                    }
                }
            };

            if !valid_str.is_empty() {
                if req.stream.unwrap_or(false) && (200..300).contains(&status) {
                    on_chunk(DesktopAiChunkEvent {
                        request_id: request_id.clone(),
                        chunk_text: valid_str.clone(),
                        status,
                        content_type: content_type.clone(),
                    });
                }
                if !is_sse {
                    full_body.push_str(&valid_str);
                }
            }
        }

        if !pending_utf8.is_empty() {
            let tail = String::from_utf8_lossy(&pending_utf8).into_owned();
            if req.stream.unwrap_or(false) && (200..300).contains(&status) {
                on_chunk(DesktopAiChunkEvent {
                    request_id: request_id.clone(),
                    chunk_text: tail.clone(),
                    status,
                    content_type: content_type.clone(),
                });
            }
            if !is_sse {
                full_body.push_str(&tail);
            }
        }

        cleanup();
        Ok(DesktopAiHttpRes {
            status,
            body: if is_sse { String::new() } else { full_body },
            content_type,
        })
    }
}
