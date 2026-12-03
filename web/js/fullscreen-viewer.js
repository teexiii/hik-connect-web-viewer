// Fullscreen viewer: live view plus refresh, snapshot and clip recording.
import { getJson, postJson, saveFile } from './api-client.js';
import { LiveTile, STATUS_LABEL } from './live-tile.js';
import { ViewerZoom } from './viewer-zoom.js';

const CLIP_POLL_MS = 2000;
const CHROME_HIDE_MS = 4000;

export class FullscreenViewer {
  constructor(root, onClose) {
    this.root = root;
    this.onClose = onClose;
    this.tile = null;
    this.camera = null;
    this.q = (sel) => root.querySelector(sel);
    this.q('.back').addEventListener('click', () => this.close());
    this.q('.refresh').addEventListener('click', () => this.refresh());
    this.q('.snapshot').addEventListener('click', () => this.snapshot());
    this.q('.clip').addEventListener('click', () => this.clip());
    this.q(':scope > .retry').addEventListener('click', () => this.tile?.retry());
    this.q('.live').addEventListener('click', () => {
      if (!this.zoom.consumeDrag()) this.toggleChrome(); // a pan or pinch is not a tap
    });
    this.q('.viewer-bottom').addEventListener('click', () => this.showChrome());

    // Desktop: moving the mouse brings the controls back; leaving the window hides them at once.
    root.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' && !root.hasAttribute('data-panning')) this.showChrome();
    });
    root.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') this.hideChrome();
    });

    this.zoom = new ViewerZoom(root, this.q('.live'), (scale) => this.renderZoom(scale));
    this.q('.zoom-in').addEventListener('click', () => this.zoom.zoomIn());
    this.q('.zoom-out').addEventListener('click', () => this.zoom.zoomOut());
    this.q('.zoom-level').addEventListener('click', () => this.zoom.reset(true));
    root.addEventListener('wheel', () => this.showChrome(), { passive: true });
    document.addEventListener('keydown', (e) => this.onKey(e));
  }

  /** Keyboard zoom: + / - / 0 while the viewer is open. */
  onKey(e) {
    if (this.root.hidden || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, select')) return;
    const action = { '+': 'zoomIn', '=': 'zoomIn', '-': 'zoomOut', '0': 'reset' }[e.key];
    if (!action) return;
    e.preventDefault();
    this.zoom[action](true);
    this.showChrome();
  }

  renderZoom(scale) {
    const level = this.q('.zoom-level');
    level.textContent = `${scale < 10 ? scale.toFixed(1) : Math.round(scale)}×`;
    level.disabled = scale <= 1;
    this.q('.zoom-out').disabled = scale <= 1;
    this.q('.zoom-in').disabled = scale >= 8;
  }

  open(camera) {
    this.camera = camera;
    this.q('.viewer-top .title').textContent = camera.name;
    this.q('.live').replaceChildren();
    delete this.root.dataset.state;
    this.setStatus('connecting');
    this.root.hidden = false;
    this.zoom.reset();
    this.tile = new LiveTile(this.q('.live'), camera, (state) => this.setStatus(state));
    this.tile.start();
  }

  close() {
    this.tile?.stop();
    this.tile = null;
    clearTimeout(this.chromeTimer);
    this.zoom.reset();
    this.root.hidden = true;
    this.toast('');
    this.onClose();
  }

  setStatus(state) {
    if (state === this.root.dataset.state) return; // the watchdog repeats 'live' every second
    const label = state === 'live' ? 'LIVE' : (STATUS_LABEL[state] ?? state);
    this.q('.viewer-top .status').textContent = label;
    this.q('.veil-text').textContent = STATUS_LABEL[state] ?? '';
    this.root.dataset.state = state;
    this.q(':scope > .retry').hidden = state !== 'failed';
    this.showChrome();
  }

  /** Overlay controls fade out after a few seconds of live video; a tap on the picture brings them back. */
  showChrome() {
    clearTimeout(this.chromeTimer);
    this.root.dataset.chrome = 'on';
    if (this.root.dataset.state !== 'live') return;
    this.chromeTimer = setTimeout(() => { this.root.dataset.chrome = 'off'; }, CHROME_HIDE_MS);
  }

  hideChrome() {
    clearTimeout(this.chromeTimer);
    this.root.dataset.chrome = 'off';
  }

  toggleChrome() {
    if (this.root.dataset.chrome === 'off') this.showChrome();
    else this.hideChrome();
  }

  toast(text) {
    this.q('.toast').textContent = text;
    if (text) this.showChrome();
  }

  async refresh() {
    try {
      await postJson(`/api/streams/${encodeURIComponent(this.camera.id)}/reconnect`);
    } catch { /* ingest not running yet: the player reconnect below starts it */ }
    this.tile?.refresh();
  }

  async snapshot() {
    try {
      await saveFile(`/api/cameras/${encodeURIComponent(this.camera.id)}/snapshot`, 'snapshot.jpg');
      this.toast('Đã lưu ảnh');
    } catch (err) {
      this.toast(`Không chụp được ảnh (${err.message})`);
    }
  }

  async clip() {
    const seconds = Number(this.q('.clip-seconds').value);
    const button = this.q('.clip');
    button.disabled = true;
    try {
      const { job_id: jobId } = await postJson(
        `/api/cameras/${encodeURIComponent(this.camera.id)}/clip`, { seconds });
      this.toast(`Đang ghi ${seconds} giây…`);
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, CLIP_POLL_MS));
        const job = await getJson(`/api/clips/${jobId}`);
        if (job.status === 'done') break;
        if (job.status === 'failed') throw new Error('ghi thất bại');
      }
      await saveFile(`/api/clips/${jobId}/download`, 'clip.mp4');
      this.toast('Đã lưu clip');
    } catch (err) {
      this.toast(`Không ghi được clip (${err.message})`);
    } finally {
      button.disabled = false;
    }
  }
}
