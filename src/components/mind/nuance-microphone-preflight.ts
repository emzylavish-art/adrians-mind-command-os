/** Preflight streams belong to the browser device, not to a particular account.
 * Keep failed shutdowns across component remounts so a later call cannot hide them. */
type PreflightState = { opening: boolean; pendingShutdown: boolean; pendingStreams: number; pendingTracks: number | null };
type OpenResult = { ok: true; deviceId: string } | { ok: false; error: string };
type Listener = (state: PreflightState) => void;

export class NuanceMicrophonePreflight {
  private streams = new Map<MediaStream, Set<MediaStreamTrack> | null>();
  private listeners = new Set<Listener>();
  private opening = false;

  snapshot(): PreflightState {
    let pendingTracks: number | null = 0;
    for (const tracks of this.streams.values()) {
      if (tracks === null) { pendingTracks = null; break; }
      pendingTracks += tracks.size;
    }
    return { opening: this.opening, pendingShutdown: this.streams.size > 0, pendingStreams: this.streams.size, pendingTracks };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => { this.listeners.delete(listener); };
  }

  private notify() {
    const state = this.snapshot();
    for (const listener of this.listeners) {
      try { listener(state); } catch { /* One view must not block device cleanup. */ }
    }
  }

  /** Attempt every retained track independently. A throwing enumeration is retained too. */
  release(): boolean {
    for (const [stream, prior] of this.streams) {
      let tracks = prior;
      if (tracks === null) {
        try { tracks = new Set(stream.getTracks()); }
        catch { continue; }
      }
      for (const track of tracks) {
        try { track.stop(); tracks.delete(track); } catch { /* Retain this track for another attempt. */ }
      }
      if (tracks.size) this.streams.set(stream, tracks);
      else this.streams.delete(stream);
    }
    this.notify();
    return this.streams.size === 0;
  }

  async open(devices?: Pick<MediaDevices, "getUserMedia">): Promise<OpenResult> {
    if (this.opening || this.streams.size) return { ok: false, error: "A microphone request or shutdown is still pending. Check browser controls before trying again." };
    if (!devices?.getUserMedia) return { ok: false, error: "This browser cannot open the microphone. The call was not started." };
    this.opening = true;
    this.notify();
    let stream: MediaStream | undefined;
    try {
      stream = await devices.getUserMedia({ audio: true, video: false });
      this.streams.set(stream, null);
      this.notify();
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState === "ended") {
        const stopped = this.release();
        return { ok: false, error: stopped ? "No active microphone track was available. The call was not started." : "Microphone shutdown could not be confirmed. Check browser controls and retry shutdown." };
      }
      const deviceId = track.getSettings().deviceId ?? "";
      return { ok: true, deviceId };
    } catch {
      const stopped = stream ? this.release() : true;
      return { ok: false, error: stopped ? "The microphone could not open. The call was not started." : "Microphone shutdown could not be confirmed. Check browser controls and retry shutdown." };
    } finally {
      this.opening = false;
      this.notify();
    }
  }
}

export const nuanceMicrophonePreflight = new NuanceMicrophonePreflight();
