export interface PeerPresence {
  peerId: string
  name: string
  color: string
  activeTab: 'watchdog' | 'war-room' | 'strategies'
  focusedIncidentId: string | null
  typingIncidentId: string | null
  cursor: { x: number; y: number; board: string } | null
  joinedAt: number
}

export type ClientWsMessage =
  | {
      type: 'join'
      peerId: string
      name: string
      color: string
      activeTab: PeerPresence['activeTab']
    }
  | {
      type: 'presence'
      activeTab?: PeerPresence['activeTab']
      focusedIncidentId?: string | null
      typingIncidentId?: string | null
      name?: string
    }
  | {
      type: 'cursor'
      cursor: { x: number; y: number; board: string } | null
    }

export type ServerWsMessage =
  | { type: 'presence:snapshot'; peers: PeerPresence[] }
  | { type: 'cursor:update'; peerId: string; name: string; color: string; cursor: PeerPresence['cursor'] }
  | { type: 'market:ticks'; ticks: Record<string, unknown> }
  | {
      type: 'watchdog:event'
      event: {
        type: 'incident_opened' | 'monitor_recovered'
        monitorId: string
        monitorName: string
        message: string
        ts: number
      }
    }

class WarRoomHub {
  private peersBySocketId = new Map<string, PeerPresence>()

  upsertPeer(socketId: string, peer: PeerPresence) {
    this.peersBySocketId.set(socketId, peer)
  }

  updatePeer(socketId: string, patch: Partial<PeerPresence>): PeerPresence | null {
    const existing = this.peersBySocketId.get(socketId)
    if (!existing) return null
    const updated: PeerPresence = { ...existing, ...patch }
    this.peersBySocketId.set(socketId, updated)
    return updated
  }

  removePeer(socketId: string) {
    this.peersBySocketId.delete(socketId)
  }

  getPeer(socketId: string): PeerPresence | undefined {
    return this.peersBySocketId.get(socketId)
  }

  getPeers(): PeerPresence[] {
    return Array.from(this.peersBySocketId.values())
  }
}

export const warRoomHub = new WarRoomHub()
