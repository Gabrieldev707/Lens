import { track } from './telemetry'

/** Voice lifecycle telemetry (spec §59 events, §55 metrics). Fire-and-forget. */
let recordingStartedAt = 0

export function emitVoice(name: 'voice.recording_started' | 'voice.recording_stopped'): void {
  if (name === 'voice.recording_started') {
    recordingStartedAt = performance.now()
    return
  }
  const durationMs = Math.max(0, performance.now() - recordingStartedAt)
  track('voice.recording', { durationMs })
}
