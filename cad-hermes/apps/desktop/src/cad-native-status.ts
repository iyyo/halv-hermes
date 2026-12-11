/** Installed editor diagnostics and authenticated bridge connection status. */
export interface CadCandidate {
  product: string
  version: string
  bits: 32 | 64 | null
  signature: string
  publisherVerified: boolean
}

/** Status fields safe to expose to the drawing panel. */
export interface CadNativeStatus {
  state: 'detected' | 'not_installed' | 'scan_failed' | 'unsupported_platform' | 'bridge_connected' | 'bridge_disconnected'
  candidates: CadCandidate[]
  failure?: 'installation_missing' | 'signature_rejected' | 'version_rejected' | 'architecture_rejected' | 'instance_start_failed' |
    'startup_timeout' | 'pipe_peer_rejected' | 'pipe_handshake_failed' | 'probe_failed' | 'connection_lost' | 'unknown'
}
