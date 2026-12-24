type Recorder = { stop: () => Promise<unknown> };
type CaptureResult = { ok: true; stream: MediaStream } | { ok: false; error: string };
type CaptureState = { opening: boolean; active: boolean; pendingStreams: number; pendingTracks: number | null; recorderPending: boolean; recorderUnconfirmed: boolean };
type Listener = (state: CaptureState) => void;

/** The device lifecycle outlives a particular account or Speak view. */
export class TaskCaptureRecovery {
  private opening = false;
  private generation = 0;
  private active: MediaStream | null = null;
  private known = new WeakSet<MediaStream>();
  private retained = new Map<MediaStream, Set<MediaStreamTrack> | null>();
  private recorderPending: Promise<{ ok: boolean; value?: unknown }> | null = null;
  private recorders = new Set<Recorder>();
  private listeners = new Set<Listener>();

  snapshot(): CaptureState {
    let pendingTracks: number | null = 0;
    for (const tracks of this.retained.values()) {
      if (tracks === null) { pendingTracks = null; break; }
      pendingTracks += tracks.size;
    }
    return { opening: this.opening, active: Boolean(this.active), pendingStreams: this.retained.size, pendingTracks, recorderPending: Boolean(this.recorderPending), recorderUnconfirmed: this.recorders.size > 0 && !this.recorderPending };
  }

  blocked(): boolean {
    const state = this.snapshot();
    return state.opening || state.active || state.pendingStreams > 0 || state.recorderPending || state.recorderUnconfirmed;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => { this.listeners.delete(listener); };
  }

  private notify() {
    const state = this.snapshot();
    for (const listener of this.listeners) {
      try { listener(state); } catch { /* An observer cannot interrupt device cleanup. */ }
    }
  }

  cancelPending() {
    if (this.opening) this.generation++;
  }

  private stopTracks() {
    for (const [stream, previous] of this.retained) {
      let tracks = previous;
      if (tracks === null) {
        try { tracks = new Set(stream.getTracks()); }
        catch { continue; }
      }
      for (const track of tracks) {
        try { track.stop(); tracks.delete(track); } catch { /* Keep failed tracks for retry. */ }
      }
      if (tracks.size) this.retained.set(stream, tracks);
      else this.retained.delete(stream);
    }
  }

  async open(opener: () => Promise<MediaStream>): Promise<CaptureResult> {
    if (this.blocked()) return { ok: false, error: "A microphone request or shutdown is still pending." };
    const generation = ++this.generation;
    this.opening = true;
    this.notify();
    try {
      const stream = await opener();
      this.known.add(stream);
      if (generation !== this.generation) {
        this.retained.set(stream, null);
        this.stopTracks();
        return { ok: false, error: "The microphone request was canceled. Check browser indicators." };
      }
      this.active = stream;
      return { ok: true, stream };
    } catch {
      return { ok: false, error: "The microphone could not be opened for recording." };
    } finally {
      this.opening = false;
      this.notify();
    }
  }

  /** Stop every track now, independently of whether the recorder settles. */
  release(stream?: MediaStream | null, recorder?: Recorder): Promise<{ ok: boolean; value?: unknown }> {
    this.cancelPending();
    if (stream && !this.known.has(stream)) { this.known.add(stream); this.retained.set(stream, null); }
    if (this.active && (!stream || stream === this.active)) {
      this.retained.set(this.active, null);
      this.active = null;
    }
    this.stopTracks();
    if (recorder) this.recorders.add(recorder);
    if (this.recorderPending || !this.recorders.size) {
      this.notify();
      return this.recorderPending ?? Promise.resolve({ ok: !this.retained.size && !this.recorders.size });
    }
    const pending = Promise.resolve().then(async () => {
      let value: unknown;
      const attempted = new Set<Recorder>();
      for (const target of this.recorders) {
        if (attempted.has(target)) continue;
        attempted.add(target);
        try { value = await target.stop(); this.recorders.delete(target); }
        catch { /* Keep the recorder for another explicit retry. */ }
      }
      this.recorderPending = null;
      this.notify();
      return { ok: this.retained.size === 0 && this.recorders.size === 0, value };
    });
    this.recorderPending = pending;
    this.notify();
    return pending;
  }

  retry(): Promise<{ ok: boolean; value?: unknown }> { return this.release(); }
}

export const taskCaptureRecovery = new TaskCaptureRecovery();
