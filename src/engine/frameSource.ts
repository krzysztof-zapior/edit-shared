// Frame-accurate video for one clip: packets are read from the original file
// and decoded on the GPU (WebCodecs) a little ahead of the playhead, so the
// compositor can always take exactly the frame for the current time instead of
// whatever a <video> element happens to show.
import { decoderConfig, keyframeBefore, readPackets, type VideoIndex } from "./videoIndex";

/** Packets read from disk and queued per step. */
const BATCH = 24;
/**
 * Frames kept decoded at most. Hardware decoders have few output buffers and
 * stop when the app holds too many frames, so this stays small.
 */
const MAX_FRAMES = 12;
/**
 * Packets the decoder may hold at once (given to it, frames not back yet). A hardware decoder
 * stops by itself when its few output buffers are all in use; a software one (WebKit's) decodes
 * everything it is given at once, so this is what keeps it from flooding the buffer. It also has
 * to exceed what a decoder keeps before returning anything (reordering, frame threads).
 */
const MAX_IN_FLIGHT = 16;
/** Above this many decoded frames the newest are thrown away. Feeding stops well before, so with MAX_IN_FLIGHT it is never reached. */
const HARD_CAP = MAX_FRAMES - 4 + MAX_IN_FLIGHT;

/** Diagnostics: decoded frames thrown away because the buffer was full, and export frames that had to be decoded again. */
export const frameStats = { droppedByCap: 0, redecoded: 0, lastStall: "" };

/** Timestamps (µs) this close are the same frame (decoders may round them). */
const SAME_FRAME = 500;
/** Packets in the decoder's own queue before feeding pauses. */
const MAX_PENDING = 4;
/** Jumping further ahead than this restarts from a keyframe instead of decoding through. */
const SKIP_AHEAD = 1.5;

const US = 1e6;
/**
 * Timestamps match within this (µs): containers such as MKV store whole milliseconds,
 * so a frame at n/60 s may be stamped up to 0.5 ms later than its exact time.
 */
const EPS = 1000;
/** Reverse playback decodes this many seconds (times the speed) per step into small copies. */
const REV_SPAN = 1.5;
/** …and starts on the next step when this close to the start of what it has. */
const REV_PREFETCH = 1;
/** Longest edge of the reverse-playback copies (they only feed the preview). */
const REV_EDGE = 720;

/**
 * A copy of a decoded frame that owns its own pixels. createImageBitmap(frame) only
 * wraps the decoder's buffer, so holding such "copies" stalls the hardware decoder
 * just like holding frames; drawing into a canvas makes an independent GPU copy.
 */
const copyCanvases = new Map<string, OffscreenCanvas>();
export function copyFrame(frame: VideoFrame, width = frame.displayWidth, height = frame.displayHeight): ImageBitmap {
  const key = `${width}x${height}`;
  let canvas = copyCanvases.get(key);
  if (!canvas) {
    canvas = new OffscreenCanvas(width, height);
    copyCanvases.set(key, canvas);
  }
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(frame, 0, 0, width, height);
  return canvas.transferToImageBitmap();
}

export class FrameSource {
  private decoder: VideoDecoder | null = null;
  /** Decoded frames, ascending by timestamp (µs). */
  private frames: VideoFrame[] = [];
  /** Next packet (decode order) to feed. */
  private next = 0;
  /**
   * Packets given to the decoder and frames it has returned since the last restart: the
   * difference is what can still arrive.
   */
  private fed = 0;
  private got = 0;
  /** Wakes the pump when a frame comes back. */
  private wakePump: (() => void) | null = null;
  /** Bumped on every restart; work from older generations is dropped. */
  private gen = 0;
  private pumping = false;
  private repump = false;
  /** Time (s) frames are wanted from, and how far beyond it (s). */
  private from = 0;
  private ahead = 0;
  /** Frames earlier than this (µs) are not wanted after a seek. */
  private dropBefore = -Infinity;
  /** Packet indices ordered by presentation time. */
  private readonly order: number[];
  private readonly keys: Set<number>;
  /** Every packet has been decoded and flushed: no later frame will come. */
  private ended = false;
  /** Decoding failed: callers fall back to the <video> element. */
  failed = false;
  /** Copy of the last frame handed out, shown while a seek decodes (instead of nothing). */
  private held: VideoFrame | null = null;
  /** Frames kept before the one shown (paused: instant steps backwards). */
  private behind = 0;
  /**
   * Those frames, as copies: holding decoder frames would use up the hardware
   * decoder's few output buffers and stall it. Ascending by timestamp (µs).
   */
  private back: { ts: number; bmp: ImageBitmap }[] = [];
  /** Reverse playback: small copies of the stretch before the playhead, ascending by timestamp (µs). */
  private rev: { ts: number; bmp: ImageBitmap }[] = [];
  private revBusy = false;
  private revGen = 0;

  constructor(
    readonly path: string,
    readonly idx: VideoIndex,
    private onFrame: () => void = () => {},
  ) {
    this.order = idx.pts.map((_, i) => i).sort((a, b) => idx.pts[a] - idx.pts[b]);
    this.keys = new Set(idx.keyframes);
  }

  /** Position (in presentation order) of the frame shown at `t`. */
  private orderPos(t: number): number {
    const { pts } = this.idx;
    let lo = 0;
    let hi = this.order.length - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (pts[this.order[mid]] <= t + 1e-6) {
        best = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return best;
  }

  /** Highest timestamp decoded so far (µs), or -Infinity. */
  private get decodedTo() {
    return this.frames.length ? this.frames[this.frames.length - 1].timestamp : -Infinity;
  }

  /**
   * Asks for frames from `t` on, `ahead` seconds deep, keeping `behind` frames before it
   * (for stepping back). Cheap to call every frame: it only restarts the decoder when
   * `t` moved back past what is kept or jumped far forward.
   */
  want(t: number, ahead: number, behind = 0) {
    if (this.failed) return;
    if (this.rev.length || this.revBusy) this.dropReverse();
    this.from = t;
    this.ahead = ahead;
    this.behind = behind;
    const tus = t * US;
    const covered = (this.frames.length > 0 && this.frames[0].timestamp <= tus + EPS) || (this.back.length > 0 && this.back[0].ts <= tus + EPS && this.frames.length > 0);
    const back = !covered && this.decoder && this.frames.length > 0 && this.frames[0].timestamp > tus + EPS;
    let farAhead = this.decodedTo > -Infinity && tus - this.decodedTo > SKIP_AHEAD * US;
    if (farAhead && this.decoder) {
      const pos = this.orderPos(t);
      if (keyframeBefore(this.idx, this.order[pos]) < this.next) {
        // No keyframe to jump to between the decoder and `t`: restarting would decode the same
        // stretch again from further back and, while playing, never arrive. Decode through
        // instead, dropping what is no longer wanted.
        farAhead = false;
        this.dropBefore = Math.max(this.dropBefore, this.idx.pts[this.order[Math.max(0, pos - behind)]] * US - EPS);
      }
    }
    if (!this.decoder || back || farAhead || (!covered && !this.frames.length && !this.pumping && this.next >= this.idx.pts.length)) {
      this.seek(t);
    } else {
      this.trim(tus);
    }
    void this.pump();
  }

  /**
   * The picture to show at `t` (the latest frame not after `t`): a decoded frame, a kept
   * copy from just before, or the last one shown while a seek decodes. Stays owned by the source.
   */
  frameAt(t: number): VideoFrame | ImageBitmap | null {
    const tus = t * US + EPS;
    let found: VideoFrame | null = null;
    for (const f of this.frames) {
      if (f.timestamp <= tus) found = f;
      else break;
    }
    if (!found) {
      let copy: ImageBitmap | null = null;
      for (const b of this.back) {
        if (b.ts <= tus) copy = b.bmp;
        else break;
      }
      return copy ?? this.held;
    }
    if (this.held?.timestamp !== found.timestamp) {
      this.held?.close();
      this.held = found.clone();
    }
    return found;
  }

  /** Starts decoding afresh from the keyframe before `t` (self-tests: as after a lost frame). */
  restart(t: number) {
    this.seek(t);
    void this.pump();
  }

  /** Whether the picture for `t` is decoded (or never will be), so playback can start on it. */
  has(t: number): boolean {
    if (this.failed || this.ended) return true;
    const tus = t * US + EPS;
    return this.frames.length > 0 && (this.frames[0].timestamp <= tus || (this.back.length > 0 && this.back[0].ts <= tus));
  }

  /**
   * For export: exactly the frame the file shows at `t` (by the file's own index), or null
   * until it is decoded. Never a neighbouring frame: if the wanted one was lost while later
   * ones are already here, it is decoded again from the keyframe before it.
   */
  exactFrameAt(t: number): VideoFrame | null {
    // The same 1 ms allowance as frameAt: files that store times in whole milliseconds (MKV from
    // OBS) put a frame up to half a millisecond after the moment it is asked for.
    const target = Math.round(this.idx.pts[this.order[this.orderPos(t + EPS / US)]] * US);
    let later = 0;
    for (const f of this.frames) {
      if (Math.abs(f.timestamp - target) <= SAME_FRAME) return f;
      if (f.timestamp > target) later++;
    }
    // Lost for good: later frames are already here, or the decoder has returned everything.
    if (later >= 2 || this.ended) {
      frameStats.redecoded++;
      this.seek(t);
      void this.pump();
    }
    return null;
  }

  /** Retires frames older than the one shown at `tus`; the last `behind` of them live on as copies. */
  private trim(tus: number) {
    let shown = 0;
    while (shown + 1 < this.frames.length && this.frames[shown + 1].timestamp <= tus + EPS) shown++;
    if (shown <= 0) return;
    const old = this.frames.splice(0, shown);
    // Playing retires frames without copying them: the copies kept from before no longer join up
    // with what is decoded. Left in place they made a later step back look covered (no seek),
    // showing an old picture until the playhead got back to where it had stopped.
    if (!this.behind) this.dropBack();
    const keep = old.slice(Math.max(0, old.length - this.behind));
    for (const fr of old) if (!keep.includes(fr)) fr.close();
    for (const fr of keep) this.keepCopy(fr);
  }

  /** Turns a retired frame into a copy kept for stepping back, then frees it. */
  private keepCopy(frame: VideoFrame) {
    const ts = frame.timestamp;
    if (this.behind > 0 && !this.back.some((b) => b.ts === ts)) {
      try {
        this.back.push({ ts, bmp: copyFrame(frame) });
        this.back.sort((a, b) => a.ts - b.ts);
        while (this.back.length > this.behind) this.back.shift()!.bmp.close();
      } catch {
        // No copy: stepping back to it decodes again.
      }
    }
    frame.close();
  }

  private dropBack() {
    for (const b of this.back) b.bmp.close();
    this.back = [];
  }

  /** Timestamp (µs) of a kept copy or reverse copy, for texture caching. */
  copyStamp(bmp: ImageBitmap): number {
    return this.back.find((b) => b.bmp === bmp)?.ts ?? this.rev.find((r) => r.bmp === bmp)?.ts ?? 0;
  }

  private seek(t: number) {
    this.gen++;
    for (const f of this.frames) f.close();
    this.frames = [];
    this.dropBack();
    this.ended = false;
    this.fed = 0;
    this.got = 0;
    const pos = this.orderPos(t);
    const target = this.order[pos];
    this.next = keyframeBefore(this.idx, target);
    // Frames before the target are dropped, except those kept for stepping back.
    this.dropBefore = this.idx.pts[this.order[Math.max(0, pos - this.behind)]] * US - EPS;
    try {
      this.decoder?.close();
    } catch {
      // Already closed after an error.
    }
    const gen = this.gen;
    this.decoder = new VideoDecoder({
      output: (frame) => this.accept(frame, gen),
      error: () => {
        if (gen === this.gen) this.failed = true;
      },
    });
    const config = decoderConfig(this.idx);
    if (!config) {
      this.failed = true;
      return;
    }
    this.decoder.configure(config);
  }

  private accept(frame: VideoFrame, gen: number) {
    if (gen !== this.gen) {
      frame.close();
      return;
    }
    this.got++;
    this.wakePump?.();
    if (frame.timestamp < this.dropBefore) {
      frame.close();
      this.onFrame();
      return;
    }
    // Output is in presentation order; insert defensively anyway.
    let i = this.frames.length;
    while (i > 0 && this.frames[i - 1].timestamp > frame.timestamp) i--;
    this.frames.splice(i, 0, frame);
    // Never hold more than the cap: drop the oldest beyond what is shown now.
    this.trim(this.from * US);
    while (this.frames.length > HARD_CAP) {
      this.frames.pop()!.close();
      frameStats.droppedByCap++;
    }
    this.onFrame();
  }

  /** Feeds packets until enough frames are decoded ahead of `from`. */
  private async pump() {
    if (this.pumping) {
      this.repump = true;
      return;
    }
    this.pumping = true;
    try {
      const { idx } = this;
      for (;;) {
        const gen = this.gen;
        const dec = this.decoder;
        if (!dec || this.failed || dec.state !== "configured") break;
        const enough = this.decodedTo >= (this.from + this.ahead) * US || this.frames.length >= MAX_FRAMES - 4;
        if (enough) break;
        if (this.next >= idx.pts.length) {
          if (this.ended) break;
          // End of file: the decoder still holds reordered frames.
          await dec.flush().catch(() => {});
          if (gen === this.gen) this.ended = true;
          break;
        }
        // Never more frames on their way than the buffer has room for: one that arrives to a
        // full buffer is thrown away and is not decoded again, leaving a hole in the picture.
        const inFlight = this.fed - this.got;
        if (inFlight >= MAX_IN_FLIGHT || dec.decodeQueueSize >= MAX_PENDING) {
          // A decoder closed by a seek never dequeues again: wait briefly, then look again.
          await new Promise<void>((r) => {
            const done = () => {
              clearTimeout(timer);
              this.wakePump = null;
              r();
            };
            const timer = setTimeout(done, 30);
            this.wakePump = done;
            dec.addEventListener("dequeue", done, { once: true });
          });
          continue;
        }
        const from = this.next;
        const to = Math.min(idx.pts.length, from + Math.min(BATCH, MAX_IN_FLIGHT - inFlight));
        const packets = await readPackets(this.path, idx, from, to);
        if (gen !== this.gen || dec.state !== "configured") continue;
        packets.forEach((data, j) =>
          dec.decode(new EncodedVideoChunk({ type: this.keys.has(from + j) ? "key" : "delta", timestamp: Math.round(idx.pts[from + j] * US), data })),
        );
        this.fed += packets.length;
        this.next = to;
      }
    } catch {
      this.failed = true;
    } finally {
      this.pumping = false;
      if (this.repump) {
        this.repump = false;
        void this.pump();
      }
    }
  }

  /** State summary for diagnostics. */
  debug(): string {
    const ms = (us: number) => (us / 1000).toFixed(1);
    return `fed=${this.fed} got=${this.got} ended=${this.ended} packets=${this.idx.pts.length} from=${(this.from * 1000).toFixed(1)} frames=[${this.frames.map((f) => ms(f.timestamp)).join(",")}] back=[${this.back.map((b) => ms(b.ts)).join(",")}] next=${this.next} pumping=${this.pumping} dropBefore=${ms(this.dropBefore)} decoder=${this.decoder?.state} queue=${this.decoder?.decodeQueueSize}`;
  }

  // ---------- reverse playback ----------

  /**
   * Playing backwards from `t` at `speed` (> 0): keeps small copies of the stretch
   * before `t`, decoding the next stretch back before it is needed.
   */
  wantReverse(t: number, speed: number) {
    if (this.failed) return;
    const tus = t * US;
    // What has been played (later than t) is not needed again.
    while (this.rev.length > 1 && this.rev[this.rev.length - 2].ts > tus + EPS) this.rev.pop()!.bmp.close();
    const first = this.rev.length ? this.rev[0].ts : Infinity;
    const covered = first <= tus + EPS;
    const span = REV_SPAN * Math.min(2, Math.max(1, speed));
    if (!covered) {
      if (!this.revBusy || this.revTarget < tus - 40000 || this.revTarget > tus + span * US) {
        this.dropReverse();
        void this.decodeBack(Math.max(0, t - span), t + 1e-3);
      }
    } else if (!this.revBusy && first > 0 && tus - first < REV_PREFETCH * speed * US) {
      void this.decodeBack(Math.max(0, first / US - span), first / US - 1e-4);
    }
  }

  /** Copy to show at `t` while playing backwards, or null if not decoded yet. */
  reverseFrameAt(t: number): ImageBitmap | null {
    const tus = t * US + EPS;
    let found: ImageBitmap | null = null;
    for (const r of this.rev) {
      if (r.ts <= tus) found = r.bmp;
      else break;
    }
    return found;
  }

  private revTarget = 0;

  private dropReverse() {
    this.revGen++;
    for (const r of this.rev) r.bmp.close();
    this.rev = [];
    this.revBusy = false;
  }

  /** Decodes frames shown in [a, b) on a separate decoder into small copies. */
  private async decodeBack(a: number, b: number) {
    const gen = ++this.revGen;
    this.revBusy = true;
    this.revTarget = b * US;
    const { idx } = this;
    const p0 = this.orderPos(a);
    const p1 = this.orderPos(b);
    let last = 0;
    for (let p = p0; p <= p1; p++) last = Math.max(last, this.order[p]);
    const start = keyframeBefore(idx, this.order[p0]);
    const scale = Math.min(1, REV_EDGE / Math.max(idx.width, idx.height));
    const size = { resizeWidth: Math.max(2, Math.round(idx.width * scale)), resizeHeight: Math.max(2, Math.round(idx.height * scale)) };
    const got: { ts: number; bmp: ImageBitmap }[] = [];
    const config = decoderConfig(idx);
    if (!config) return;
    const dec = new VideoDecoder({
      output: (frame) => {
        const ts = frame.timestamp;
        if (gen === this.revGen && ts >= a * US - EPS && ts < b * US - EPS) {
          try {
            got.push({ ts, bmp: copyFrame(frame, size.resizeWidth, size.resizeHeight) });
          } catch {
            // Skipped frame: the previous one stays up a little longer.
          }
        }
        frame.close();
      },
      error: () => {},
    });
    try {
      dec.configure(config);
      for (let i = start; i <= last && gen === this.revGen; ) {
        if (dec.decodeQueueSize >= MAX_PENDING) {
          await new Promise((r) => setTimeout(r, 2));
          continue;
        }
        const to = Math.min(last + 1, i + BATCH);
        const packets = await readPackets(this.path, idx, i, to);
        if (gen !== this.revGen) break;
        packets.forEach((data, j) =>
          dec.decode(new EncodedVideoChunk({ type: this.keys.has(i + j) ? "key" : "delta", timestamp: Math.round(idx.pts[i + j] * US), data })),
        );
        i = to;
      }
      if (gen === this.revGen) await dec.flush();
    } catch {
      // A failed stretch is retried on the next call.
    } finally {
      try {
        dec.close();
      } catch {
        // Already closed.
      }
    }
    if (gen !== this.revGen) {
      for (const g of got) g.bmp.close();
      return;
    }
    // Merge, keeping timestamps unique and ascending.
    const have = new Set(this.rev.map((r) => r.ts));
    for (const g of got) {
      if (have.has(g.ts)) g.bmp.close();
      else this.rev.push(g);
    }
    this.rev.sort((x, y) => x.ts - y.ts);
    this.revBusy = false;
    this.onFrame();
  }

  /** Frees the decoder and every frame. */
  close() {
    this.dropReverse();
    this.dropBack();
    this.held?.close();
    this.held = null;
    this.gen++;
    for (const f of this.frames) f.close();
    this.frames = [];
    try {
      this.decoder?.close();
    } catch {
      // Already closed.
    }
    this.decoder = null;
  }
}
