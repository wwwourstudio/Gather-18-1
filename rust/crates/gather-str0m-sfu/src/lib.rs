use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{SocketAddr, UdpSocket};
use std::time::Instant;
use str0m::change::SdpOffer;
use str0m::channel::{ChannelData, ChannelId};
use str0m::media::{Direction, KeyframeRequestKind, MediaData, MediaKind, Mid};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, Input, Output, Rtc};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SimulcastRid {
    Low,
    Mid,
    High,
}

impl SimulcastRid {
    pub fn as_rid_str(self) -> &'static str {
        match self {
            SimulcastRid::Low => "l",
            SimulcastRid::Mid => "m",
            SimulcastRid::High => "h",
        }
    }

    pub fn from_rid_str(s: &str) -> Option<Self> {
        match s {
            "l" | "low" => Some(SimulcastRid::Low),
            "m" | "mid" => Some(SimulcastRid::Mid),
            "h" | "high" => Some(SimulcastRid::High),
            _ => None,
        }
    }

    /// Chooses the highest simulcast layer that fits the subscriber downlink estimate (kbps).
    pub fn for_downlink_kbps(kbps: u32) -> Self {
        if kbps >= 1_400 {
            SimulcastRid::High
        } else if kbps >= 450 {
            SimulcastRid::Mid
        } else {
            SimulcastRid::Low
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CtrlPacket {
    pub sender_id: String,
    pub room: String,
    pub payload_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerSessionSummary {
    pub peer_id: String,
    pub role: String,
    pub target_rid: SimulcastRid,
    pub downlink_kbps: u32,
    pub connected: bool,
    pub media_count: usize,
    pub packets_forwarded: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SfuTickStats {
    pub transmitted_packets: usize,
    pub relayed_media_packets: usize,
    pub relayed_ctrl_packets: usize,
    pub keyframe_requests: usize,
}

pub struct SfuPeer {
    pub summary: PeerSessionSummary,
    pub rtc: Rtc,
    pub mids: Vec<(Mid, MediaKind)>,
    pub ctrl_channel: Option<ChannelId>,
    pub pending_keyframe_pli: bool,
}

pub struct RoomSfuRouter {
    pub room_code: String,
    peers: HashMap<String, SfuPeer>,
    ctrl_relay_log: Vec<CtrlPacket>,
}

impl RoomSfuRouter {
    pub fn new(room_code: impl Into<String>) -> Self {
        Self {
            room_code: room_code.into(),
            peers: HashMap::new(),
            ctrl_relay_log: Vec::new(),
        }
    }

    /// Registers a peer with a fresh sans-IO str0m `Rtc` instance (also supports optional ICE host addr).
    pub fn add_peer(&mut self, peer_id: impl Into<String>, role: impl Into<String>, downlink_kbps: u32) {
        let pid = peer_id.into();
        let rtc = Rtc::new(Instant::now());
        let summary = PeerSessionSummary {
            peer_id: pid.clone(),
            role: role.into(),
            target_rid: SimulcastRid::for_downlink_kbps(downlink_kbps),
            downlink_kbps,
            connected: false,
            media_count: 0,
            packets_forwarded: 0,
        };
        self.peers.insert(
            pid,
            SfuPeer {
                summary,
                rtc,
                mids: Vec::new(),
                ctrl_channel: None,
                pending_keyframe_pli: false,
            },
        );
    }

    /// Accepts a WHIP publisher or WHEP viewer SDP Offer and produces a real DTLS/ICE SdpAnswer string.
    pub fn negotiate_sdp_offer(
        &mut self,
        peer_id: impl Into<String>,
        role: impl Into<String>,
        offer_sdp: &str,
        host_udp_addr: SocketAddr,
        downlink_kbps: u32,
    ) -> Result<String, String> {
        let pid = peer_id.into();
        let offer = SdpOffer::from_sdp_string(offer_sdp)
            .map_err(|e| format!("invalid SDP offer: {e}"))?;

        let mut rtc = Rtc::new(Instant::now());
        let candidate = Candidate::host(host_udp_addr, "udp")
            .map_err(|e| format!("invalid ICE host candidate: {e}"))?;
        rtc.add_local_candidate(candidate);

        let answer = rtc
            .sdp_api()
            .accept_offer(offer)
            .map_err(|e| format!("failed to accept SDP offer: {e}"))?;

        let summary = PeerSessionSummary {
            peer_id: pid.clone(),
            role: role.into(),
            target_rid: SimulcastRid::for_downlink_kbps(downlink_kbps),
            downlink_kbps,
            connected: false,
            media_count: 0,
            packets_forwarded: 0,
        };

        self.peers.insert(
            pid,
            SfuPeer {
                summary,
                rtc,
                mids: Vec::new(),
                ctrl_channel: None,
                pending_keyframe_pli: false,
            },
        );

        Ok(answer.to_sdp_string())
    }

    pub fn remove_peer(&mut self, peer_id: &str) -> bool {
        self.peers.remove(peer_id).is_some()
    }

    pub fn update_downlink_kbps(&mut self, peer_id: &str, kbps: u32) -> Option<SimulcastRid> {
        let peer = self.peers.get_mut(peer_id)?;
        let prev = peer.summary.target_rid;
        let rid = SimulcastRid::for_downlink_kbps(kbps);
        peer.summary.downlink_kbps = kbps;
        peer.summary.target_rid = rid;
        if rid != prev {
            peer.pending_keyframe_pli = true;
        }
        Some(rid)
    }

    /// Computes fanout targets for unreliable `'ctrl'` DataChannel packets without echoing back to sender.
    pub fn ctrl_fanout_targets(&self, sender_id: &str) -> Vec<String> {
        let mut ids: Vec<String> = self
            .peers
            .keys()
            .filter(|id| id.as_str() != sender_id)
            .cloned()
            .collect();
        ids.sort();
        ids
    }

    pub fn peer_count(&self) -> usize {
        self.peers.len()
    }

    pub fn summaries(&self) -> Vec<PeerSessionSummary> {
        let mut list: Vec<PeerSessionSummary> = self.peers.values().map(|p| p.summary.clone()).collect();
        list.sort_by(|a, b| a.peer_id.cmp(&b.peer_id));
        list
    }

    /// Feeds one inbound UDP packet into matching peer Rtc instances.
    pub fn handle_udp_packet(
        &mut self,
        now: Instant,
        source: SocketAddr,
        destination: SocketAddr,
        bytes: &[u8],
    ) {
        let Ok(recv) = Receive::new(Protocol::Udp, source, destination, bytes) else {
            return;
        };
        for peer in self.peers.values_mut() {
            if peer.rtc.accepts(&recv) {
                let _ = peer.rtc.handle_input(Input::Receive(now, recv));
                break;
            }
        }
    }

    /// Advances sans-IO timeouts, transmits pending STUN/DTLS/SRTP packets, relays media by RID, and fans out 'ctrl' DataChannel packets.
    pub fn poll_step(&mut self, socket: &UdpSocket, now: Instant) -> SfuTickStats {
        let mut stats = SfuTickStats::default();
        let peer_ids: Vec<String> = self.peers.keys().cloned().collect();
        let mut queued_media: Vec<(String, MediaData)> = Vec::new();
        let mut queued_ctrl: Vec<(String, Vec<u8>)> = Vec::new();
        let mut pli_needed = false;

        for pid in &peer_ids {
            let Some(peer) = self.peers.get_mut(pid) else {
                continue;
            };
            let _ = peer.rtc.handle_input(Input::Timeout(now));
            if peer.pending_keyframe_pli {
                peer.pending_keyframe_pli = false;
                pli_needed = true;
            }

            loop {
                match peer.rtc.poll_output() {
                    Ok(Output::Transmit(tx)) => {
                        if socket.send_to(&tx.contents, tx.destination).is_ok() {
                            stats.transmitted_packets += 1;
                        }
                    }
                    Ok(Output::Timeout(_next_at)) => break,
                    Ok(Output::Event(ev)) => match ev {
                        Event::Connected => {
                            peer.summary.connected = true;
                        }
                        Event::MediaAdded(added) => {
                            peer.mids.push((added.mid, added.kind));
                            peer.summary.media_count = peer.mids.len();
                        }
                        Event::MediaData(md) => {
                            queued_media.push((pid.clone(), md));
                        }
                        Event::ChannelOpen(cid, label) => {
                            if label == "ctrl" {
                                peer.ctrl_channel = Some(cid);
                            }
                        }
                        Event::ChannelData(ChannelData { id, data, .. }) => {
                            if peer.ctrl_channel == Some(id) || peer.ctrl_channel.is_none() {
                                queued_ctrl.push((pid.clone(), data));
                            }
                        }
                        _ => {}
                    },
                    Err(_) => break,
                }
            }
        }

        // Request keyframes from WHIP publishers if a subscriber switched simulcast layers.
        if pli_needed {
            for peer in self.peers.values_mut() {
                if peer.summary.role != "whip" {
                    continue;
                }
                let video_mids: Vec<Mid> = peer
                    .mids
                    .iter()
                    .filter(|(_, k)| *k == MediaKind::Video)
                    .map(|(m, _)| *m)
                    .collect();
                for mid in video_mids {
                    if let Some(mut writer) = peer.rtc.writer(mid) {
                        if writer.request_keyframe(None, KeyframeRequestKind::Pli).is_ok() {
                            stats.keyframe_requests += 1;
                        }
                    }
                }
            }
        }

        // Relay publisher RTP/media frames to WHEP subscribers matching target simulcast RID.
        for (sender_id, md) in queued_media {
            let incoming_rid = md.rid.as_ref().and_then(|r| SimulcastRid::from_rid_str(r));
            let kind = if md.params.spec().codec.is_video() {
                MediaKind::Video
            } else {
                MediaKind::Audio
            };

            for (target_id, target) in self.peers.iter_mut() {
                if target_id == &sender_id || !target.summary.connected {
                    continue;
                }
                if let Some(rid) = incoming_rid {
                    if kind == MediaKind::Video && rid != target.summary.target_rid {
                        continue;
                    }
                }
                let Some((dst_mid, _)) = target.mids.iter().find(|(_, k)| *k == kind).copied() else {
                    continue;
                };
                if let Some(mut writer) = target.rtc.writer(dst_mid) {
                    let pt = writer.payload_params().next().map(|p| p.pt());
                    if let Some(pt) = pt {
                        if writer.write(pt, md.network_time, md.time, md.data.as_slice()).is_ok() {
                            target.summary.packets_forwarded += 1;
                            stats.relayed_media_packets += 1;
                        }
                    }
                }
            }
        }

        // Fan out unreliable 'ctrl' DataChannel packets across room peers (excluding sender).
        for (sender_id, payload) in queued_ctrl {
            let text = String::from_utf8_lossy(&payload).to_string();
            self.ctrl_relay_log.push(CtrlPacket {
                sender_id: sender_id.clone(),
                room: self.room_code.clone(),
                payload_json: text,
            });
            if self.ctrl_relay_log.len() > 64 {
                self.ctrl_relay_log.remove(0);
            }
            for target_id in self.ctrl_fanout_targets(&sender_id) {
                if let Some(peer) = self.peers.get_mut(&target_id) {
                    if let Some(cid) = peer.ctrl_channel {
                        if let Some(mut ch) = peer.rtc.channel(cid) {
                            if ch.write(false, &payload).is_ok() {
                                stats.relayed_ctrl_packets += 1;
                            }
                        }
                    }
                }
            }
        }

        stats
    }

    /// Ensures every media transceiver added has at least one direction initialized (utility for diagnostics).
    pub fn has_publisher(&self) -> bool {
        self.peers.values().any(|p| p.summary.role == "whip" && p.summary.connected)
    }

    pub fn active_directions(&self) -> Vec<(String, Direction)> {
        let mut out = Vec::new();
        for (id, p) in &self.peers {
            let dir = if p.summary.role == "whip" {
                Direction::RecvOnly
            } else {
                Direction::SendOnly
            };
            out.push((id.clone(), dir));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simulcast_layer_selection() {
        assert_eq!(SimulcastRid::for_downlink_kbps(250).as_rid_str(), "l");
        assert_eq!(SimulcastRid::for_downlink_kbps(700).as_rid_str(), "m");
        assert_eq!(SimulcastRid::for_downlink_kbps(2_000).as_rid_str(), "h");
    }

    #[test]
    fn ctrl_fanout_excludes_sender() {
        let mut room = RoomSfuRouter::new("demo-room");
        room.add_peer("host", "whip", 2_500);
        room.add_peer("v1", "whep", 1_600);
        room.add_peer("v2", "whep", 350);
        assert_eq!(room.peer_count(), 3);
        assert_eq!(room.ctrl_fanout_targets("host"), vec!["v1", "v2"]);
        assert_eq!(room.update_downlink_kbps("v1", 500), Some(SimulcastRid::Mid));
    }

    #[test]
    fn rejects_malformed_sdp_offer_cleanly() {
        let mut room = RoomSfuRouter::new("sdp-check");
        let addr: SocketAddr = "127.0.0.1:3478".parse().unwrap();
        let err = room
            .negotiate_sdp_offer("bad-peer", "whip", "not-an-sdp", addr, 1500)
            .unwrap_err();
        assert!(err.contains("invalid SDP offer"));
    }
}
