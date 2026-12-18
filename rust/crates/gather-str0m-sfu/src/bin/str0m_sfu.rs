use gather_str0m_sfu::RoomSfuRouter;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

struct SfuState {
    rooms: HashMap<String, RoomSfuRouter>,
    udp_addr: SocketAddr,
}

fn read_http_request(stream: &mut TcpStream) -> Option<(String, String, String)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut buf = vec![0_u8; 65_536];
    let n = stream.read(&mut buf).ok()?;
    if n == 0 {
        return None;
    }
    let raw = String::from_utf8_lossy(&buf[..n]).to_string();
    let (head, body) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
    let mut lines = head.lines();
    let req_line = lines.next()?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next()?.to_string();
    Some((method, path, body.to_string()))
}

fn write_http_response(stream: &mut TcpStream, status: u16, content_type: &str, body: &str) {
    let reason = match status {
        200 => "OK",
        201 => "Created",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "Internal Server Error",
    };
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
}

fn main() {
    let udp_bind = std::env::var("SFU_UDP_ADDR").unwrap_or_else(|_| "0.0.0.0:3478".to_string());
    let http_bind = std::env::var("SFU_HTTP_ADDR").unwrap_or_else(|_| "127.0.0.1:4100".to_string());
    let socket = UdpSocket::bind(&udp_bind).expect("failed to bind SFU UDP socket");
    let _ = socket.set_nonblocking(true);
    let local_udp = socket.local_addr().expect("UDP local addr");
    let listener = TcpListener::bind(&http_bind).expect("failed to bind SFU HTTP signaling socket");

    let state = Arc::new(Mutex::new(SfuState {
        rooms: HashMap::new(),
        udp_addr: local_udp,
    }));

    println!("[gather-str0m-sfu] UDP={local_udp} HTTP={http_bind}");

    // UDP sans-IO poll thread
    let media_state = Arc::clone(&state);
    let media_socket = socket.try_clone().expect("clone UDP socket");
    thread::spawn(move || {
        let mut rx_buf = vec![0_u8; 65_536];
        loop {
            let now = Instant::now();
            while let Ok((len, src)) = media_socket.recv_from(&mut rx_buf) {
                if let Ok(mut st) = media_state.lock() {
                    let dst = st.udp_addr;
                    for room in st.rooms.values_mut() {
                        room.handle_udp_packet(now, src, dst, &rx_buf[..len]);
                    }
                }
            }
            if let Ok(mut st) = media_state.lock() {
                for room in st.rooms.values_mut() {
                    room.poll_step(&media_socket, now);
                }
            }
            thread::sleep(Duration::from_millis(5));
        }
    });

    // HTTP WHIP / WHEP signaling loop
    for incoming in listener.incoming() {
        let Ok(mut stream) = incoming else { continue };
        let Some((method, path, body)) = read_http_request(&mut stream) else {
            continue;
        };

        if method == "GET" && path == "/health" {
            let rooms_count = state.lock().map(|s| s.rooms.len()).unwrap_or(0);
            let out = serde_json::json!({
                "ok": true,
                "udpAddr": local_udp.to_string(),
                "rooms": rooms_count
            })
            .to_string();
            write_http_response(&mut stream, 200, "application/json", &out);
            continue;
        }

        if method == "POST" && (path.starts_with("/whip/") || path.starts_with("/whep/")) {
            let is_whip = path.starts_with("/whip/");
            let seg = path.split('/').nth(2).unwrap_or("default");
            let room_code = seg.split('?').next().unwrap_or("default").to_string();
            let peer_id = format!("{}-{}", if is_whip { "pub" } else { "sub" }, Instant::now().elapsed().as_nanos());

            let answer = match state.lock() {
                Ok(mut st) => {
                    let addr = st.udp_addr;
                    let room = st
                        .rooms
                        .entry(room_code.clone())
                        .or_insert_with(|| RoomSfuRouter::new(room_code));
                    room.negotiate_sdp_offer(
                        peer_id,
                        if is_whip { "whip" } else { "whep" },
                        &body,
                        addr,
                        2_000,
                    )
                }
                Err(_) => Err("lock poisoned".into()),
            };

            match answer {
                Ok(sdp_ans) => write_http_response(&mut stream, 201, "application/sdp", &sdp_ans),
                Err(err) => write_http_response(&mut stream, 400, "text/plain", &err),
            }
            continue;
        }

        if method == "GET" && path.starts_with("/rooms/") {
            let room_code = path.trim_start_matches("/rooms/");
            let payload = state
                .lock()
                .ok()
                .and_then(|st| st.rooms.get(room_code).map(|r| serde_json::json!({
                    "room": r.room_code,
                    "peers": r.summaries(),
                })));
            match payload {
                Some(j) => write_http_response(&mut stream, 200, "application/json", &j.to_string()),
                None => write_http_response(&mut stream, 404, "application/json", r#"{"error":"room not found"}"#),
            }
            continue;
        }

        write_http_response(&mut stream, 404, "text/plain", "Not found");
    }
}
