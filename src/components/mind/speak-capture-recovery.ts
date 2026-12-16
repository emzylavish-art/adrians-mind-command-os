type CaptureResult = { ok: true; stream: MediaStream } | { ok: false; error: string };
type CaptureState = { opening: boolean; shutdownUnconfirmed: boolean; pendingStreams: number; pendingTracks: number | null };
type Listener = (state: CaptureState) => void;

/** Browser capture belongs to the device, not to the lifetime of a Speak component. */
export class SpeakCaptureRecovery {
  private opening = false;
  private generation = 0;
  private active: MediaStream | null = null;
  private retained = new Map<MediaStream, Set<MediaStreamTrack> | null>();
  private listeners = new Set<Listener>();

  snapshot(): CaptureState {
    let pendingTracks: number | null = 0;
    for (const tracks of this.retained.values()) {
      if (tracks === null) { pendingTracks = null; break; }
      pendingTracks += tracks.size;
    }
    return { opening: this.opening, shutdownUnconfirmed: this.retained.size > 0, pendingStreams: this.retained.size, pendingTracks };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => { this.listeners.delete(listener); };
  }

  private notify() {
    const state = this.snapshot();
    for (const listener of this.listeners) {
      try { listener(state); } catch { /* A view must not prevent capture cleanup. */ }
    }
  }

  private releaseRetained(): boolean {
    for (const [stream, prior] of this.retained) {
      let tracks = prior;
      if (tracks === null) {
        try { tracks = new Set(stream.getTracks()); }
        catch { continue; }
      }
      for (const track of tracks) {
        try { track.stop(); tracks.delete(track); } catch { /* Retry the failed track later. */ }
      }
      if (tracks.size) this.retained.set(stream, tracks);
      else this.retained.delete(stream);
    }
    this.notify();
    return this.retained.size === 0;
  }

  /** Invalidate unresolved permission and retain any stream whose shutdown fails. */
  stop(): boolean {
    this.generation++;
    if (this.active) {
      this.retained.set(this.active, null);
      this.active = null;
    }
    return this.releaseRetained();
  }

  async open(opener: () => Promise<CaptureResult>): Promise<CaptureResult> {
    if (this.opening || this.active || this.retained.size) return { ok: false, error: "Another capture request or shutdown is still pending." };
    const generation = ++this.generation;
    this.opening = true;
    this.notify();
    try {
      const result = await opener();
      if (!result.ok) return result;
      if (generation !== this.generation) {
        this.retained.set(result.stream, null);
        this.releaseRetained();
        return { ok: false, error: "The camera or screen request was canceled. Check browser indicators." };
      }
      this.active = result.stream;
      return result;
    } catch {
      return { ok: false, error: "The camera or screen could not be opened." };
    } finally {
      this.opening = false;
      this.notify();
    }
  }
}

export const speakCaptureRecovery = new SpeakCaptureRecovery();
