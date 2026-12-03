// Digital zoom for the fullscreen viewer: scales the picture with a CSS transform (no camera PTZ).
// Wheel / trackpad pinch / touch pinch zoom around the pointer, drag pans while zoomed,
// double-tap or double-click toggles 1x <-> 2.5x, and the on-screen +/-/level buttons zoom around the centre.

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const BUTTON_STEP = 1.5;
const DOUBLE_TAP_SCALE = 2.5;
const WHEEL_SPEED = 0.0025;          // ~1.28x per mouse-wheel notch (deltaY 100)
const PINCH_WHEEL_SPEED = 0.01;      // trackpad pinch arrives as ctrl+wheel with small deltas
const DRAG_THRESHOLD_PX = 6;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;

export class ViewerZoom {
  /**
   * @param viewport fixed full-screen element that defines the visible area
   * @param stage element holding the video; it receives the transform
   * @param onChange (scale) => void, called after every change
   */
  constructor(viewport, stage, onChange) {
    this.viewport = viewport;
    this.stage = stage;
    this.onChange = onChange;
    this.scale = 1;
    this.x = 0;
    this.y = 0;
    this.pointers = new Map();
    this.dragged = false;
    this.lastTap = null;

    viewport.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    stage.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    stage.addEventListener('pointermove', (e) => this.onPointerMove(e));
    stage.addEventListener('pointerup', (e) => this.onPointerUp(e));
    stage.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    stage.addEventListener('dblclick', (e) => e.preventDefault()); // double-tap is handled in onPointerUp
    stage.addEventListener('loadedmetadata', () => this.apply(), true); // video size known: re-clamp
    window.addEventListener('resize', () => this.apply());
  }

  get zoomed() { return this.scale > MIN_SCALE; }

  /** True once if the last gesture was a drag/pinch, so the caller can ignore the click it produces. */
  consumeDrag() {
    const dragged = this.dragged;
    this.dragged = false;
    return dragged;
  }

  reset(animate = false) {
    this.setScale(MIN_SCALE, ...this.centre(), animate);
  }

  zoomIn() { this.setScale(this.scale * BUTTON_STEP, ...this.centre(), true); }

  zoomOut() { this.setScale(this.scale / BUTTON_STEP, ...this.centre(), true); }

  centre() {
    return [this.viewport.clientWidth / 2, this.viewport.clientHeight / 2];
  }

  /** Zoom to `next`, keeping the picture point under (px, py) (viewport coordinates) fixed. */
  setScale(next, px, py, animate = false) {
    next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, next));
    if (next < MIN_SCALE * 1.02) next = MIN_SCALE; // snap the last few percent back to fit
    const localX = (px - this.x) / this.scale;
    const localY = (py - this.y) / this.scale;
    this.scale = next;
    this.x = px - localX * next;
    this.y = py - localY * next;
    this.apply(animate);
  }

  /** Clamp the pan so the picture (not its letterbox bars) always covers or is centred in the view. */
  apply(animate = false) {
    const width = this.viewport.clientWidth;
    const height = this.viewport.clientHeight;
    const video = this.stage.querySelector('video');
    let contentW = width;
    let contentH = height;
    if (video?.videoWidth && video.videoHeight) {
      const fit = Math.min(width / video.videoWidth, height / video.videoHeight); // object-fit: contain
      contentW = video.videoWidth * fit;
      contentH = video.videoHeight * fit;
    }
    this.x = clampAxis(this.x, this.scale, width, (width - contentW) / 2, contentW);
    this.y = clampAxis(this.y, this.scale, height, (height - contentH) / 2, contentH);

    this.stage.classList.toggle('zoom-animate', animate);
    this.stage.style.transform = this.zoomed
      ? `translate(${this.x}px, ${this.y}px) scale(${this.scale})`
      : '';
    this.viewport.toggleAttribute('data-zoomed', this.zoomed);
    this.onChange(this.scale);
  }

  onWheel(e) {
    if (this.viewport.hidden || e.target.closest('select')) return;
    e.preventDefault();
    const lineHeight = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.viewport.clientHeight : 1;
    const delta = Math.max(-120, Math.min(120, e.deltaY * lineHeight));
    const factor = Math.exp(-delta * (e.ctrlKey ? PINCH_WHEEL_SPEED : WHEEL_SPEED));
    const [px, py] = this.point(e);
    this.setScale(this.scale * factor, px, py);
  }

  onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.stage.setPointerCapture?.(e.pointerId);
    const [px, py] = this.point(e);
    this.pointers.set(e.pointerId, { x: px, y: py, startX: px, startY: py });
    if (this.pointers.size === 1) this.dragged = false;
  }

  onPointerMove(e) {
    const pointer = this.pointers.get(e.pointerId);
    if (!pointer) return;
    const [px, py] = this.point(e);

    if (this.pointers.size >= 2) {
      // Pinch: scale by the change in finger distance around their midpoint, and pan with the midpoint.
      const [a, b] = [...this.pointers.values()];
      const before = pinchFrame(a, b);
      pointer.x = px;
      pointer.y = py;
      const after = pinchFrame(a, b);
      this.dragged = true;
      this.x += after.mx - before.mx;
      this.y += after.my - before.my;
      this.setScale(this.scale * (after.dist / (before.dist || 1)), after.mx, after.my);
      return;
    }

    const dx = px - pointer.x;
    const dy = py - pointer.y;
    pointer.x = px;
    pointer.y = py;
    if (Math.hypot(px - pointer.startX, py - pointer.startY) > DRAG_THRESHOLD_PX) this.dragged = true;
    if (!this.zoomed || !this.dragged) return;
    this.viewport.setAttribute('data-panning', '');
    this.x += dx;
    this.y += dy;
    this.apply();
  }

  onPointerUp(e) {
    const pointer = this.pointers.get(e.pointerId);
    if (!pointer) return;
    this.pointers.delete(e.pointerId);
    if (this.pointers.size) return;
    this.viewport.removeAttribute('data-panning');
    if (this.dragged || e.type === 'pointercancel') { this.lastTap = null; return; }

    const now = performance.now();
    const last = this.lastTap;
    if (last && now - last.time < DOUBLE_TAP_MS && Math.hypot(pointer.x - last.x, pointer.y - last.y) < DOUBLE_TAP_PX) {
      this.lastTap = null;
      if (this.zoomed) this.reset(true);
      else this.setScale(DOUBLE_TAP_SCALE, pointer.x, pointer.y, true);
    } else {
      this.lastTap = { time: now, x: pointer.x, y: pointer.y };
    }
  }

  point(e) {
    const rect = this.viewport.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }
}

/**
 * Translation for one axis. `offset`/`length` describe the picture inside the unscaled stage.
 * A picture smaller than the view stays centred; a larger one may pan only until its edge meets the view edge.
 */
function clampAxis(pos, scale, size, offset, length) {
  const scaled = scale * length;
  if (scaled <= size) return (size - scaled) / 2 - scale * offset;
  return Math.min(-scale * offset, Math.max(size - scale * (offset + length), pos));
}

function pinchFrame(a, b) {
  return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, dist: Math.hypot(a.x - b.x, a.y - b.y) };
}
