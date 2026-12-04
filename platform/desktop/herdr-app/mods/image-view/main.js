import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, theme, closeOverlay, checking } from "herdr";
import { load, renderSvg, clamp } from "./image.js";

const ZOOM_MIN = 0.02, ZOOM_MAX = 64, STEP = 1.15;
const SVG_DENSITY = 2, SVG_MIN = 256, SVG_MAX = 8192;
const HEADER = 30, PAD = 40, MIN_W = 420, MIN_H = 260, MAX_SHARE = 0.85, MARGIN = 16;

const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export default class ImageView extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.pic = null;
    this.error = null;
    this.box = null;
    this.full = null;
    this.dim = null;
    this.zoom = p.zoom ?? null;
    this.pan = { x: 0, y: 0 };
    this.drag = null;
    this.resize = null;
    this.svgs = new Map();
    this.pending = new Set();
    if (!p.path || checking()) return;
    cx.spawn(async (cx) => {
      try { this.pic = await load(p.path); } catch (e) { this.error = String(e.message ?? e); }
      this.fitPanel();
      cx.notify();
    });
  }

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  maxPanel() {
    const f = this.full ?? { width: 1600, height: 900 };
    return { w: Math.max(MIN_W, f.width - 2 * MARGIN), h: Math.max(MIN_H, f.height - 2 * MARGIN) };
  }

  fitPanel() {
    if (!this.full || this.userSized || (!this.pic && !this.error)) return;
    const f = this.full, p = this.pic;
    const capW = Math.round(f.width * MAX_SHARE), capH = Math.round(f.height * MAX_SHARE);
    this.dim = {
      w: Math.round(clamp((p?.width || 0) + PAD, MIN_W, capW)),
      h: Math.round(clamp((p?.height || 0) + PAD + HEADER, MIN_H, capH)),
    };
  }

  moved(e, cx) {
    if (this.resize) {
      const r = this.resize, m = this.maxPanel();
      this.dim = {
        w: Math.round(clamp(r.w + 2 * (e.position.x - r.x), MIN_W, m.w)),
        h: Math.round(clamp(r.h + 2 * (e.position.y - r.y), MIN_H, m.h)),
      };
      cx.notify();
    } else if (this.drag) {
      this.pan = { x: this.drag.px + e.position.x - this.drag.x, y: this.drag.py + e.position.y - this.drag.y };
      cx.notify();
    }
  }

  natural() {
    const p = this.pic, b = this.box;
    return { w: p?.width ?? Math.max(40, (b?.width ?? 400) - 32), h: p?.height ?? Math.max(40, (b?.height ?? 300) - 32) };
  }

  fitScale() {
    const { w, h } = this.natural();
    const b = this.box;
    if (!b) return 1;
    return Math.min(1, (b.width - 32) / w, (b.height - 32) / h);
  }

  scale() {
    return this.zoom ?? this.fitScale();
  }

  reset(zoom) {
    this.zoom = zoom;
    this.pan = { x: 0, y: 0 };
  }

  zoomAt(factor, local) {
    const s = this.scale();
    const next = clamp(s * factor, ZOOM_MIN, ZOOM_MAX);
    if (next === s) return;
    const b = this.box;
    const c = local && b ? { x: local.x - b.width / 2, y: local.y - b.height / 2 } : { x: 0, y: 0 };
    this.pan = { x: c.x - ((c.x - this.pan.x) * next) / s, y: c.y - ((c.y - this.pan.y) * next) / s };
    this.zoom = next;
  }

  svgSource(dispMax, cx) {
    const want = clamp(2 ** Math.ceil(Math.log2(dispMax * SVG_DENSITY)), SVG_MIN, SVG_MAX);
    if (!this.svgs.has(want) && !this.pending.has(want)) {
      this.pending.add(want);
      const color = theme().foreground;
      cx.spawn(async (cx) => {
        try { this.svgs.set(want, await renderSvg(this.pic, want, color)); } catch (e) { this.error = String(e.message ?? e); }
        this.pending.delete(want);
        cx.notify();
      });
    }
    if (this.svgs.has(want)) return this.svgs.get(want);
    const have = [...this.svgs.keys()].sort((a, b) => a - b);
    const best = have.find((k) => k >= want) ?? have[have.length - 1];
    return best ? this.svgs.get(best) : null;
  }

  body(t, cx) {
    const note = (text, color) => div().p(16).text_size(13).text_color(color).child(text);
    if (this.error) return note(this.error, t.ansi1);
    const p = this.pic, b = this.box;
    if (!p || !b) return note("Loading…", t.dim);
    const { w, h } = this.natural();
    const s = this.scale();
    const dw = Math.max(1, Math.round(w * s)), dh = Math.max(1, Math.round(h * s));
    const src = p.svg ? this.svgSource(Math.max(dw, dh), cx) : p.rel;
    if (!src) return note("Loading…", t.dim);
    return image(src).absolute()
      .left(Math.round(b.width / 2 + this.pan.x - dw / 2))
      .top(Math.round(b.height / 2 + this.pan.y - dh / 2))
      .w(dw).h(dh);
  }

  button(t, id, label, onClick) {
    return div().id(id).flex_none().px(6).rounded(5).cursor_pointer().text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(label);
  }

  render(cx) {
    const t = theme();
    const path = props()?.path ?? "";
    const p = this.pic;
    const info = p ? [p.width && `${p.width} × ${p.height}`, size(p.bytes)].filter(Boolean).join(" · ") : "";
    const pct = `${Math.round(this.scale() * 100)}%`;
    const backdrop = div()
      .id("image-view")
      .relative()
      .size_full()
      .on_size_change((s, cx) => {
        const f = this.full;
        if (f && Math.abs(f.width - s.width) <= 2 && Math.abs(f.height - s.height) <= 2) return;
        this.full = s;
        this.fitPanel();
        if (this.dim) {
          const m = this.maxPanel();
          this.dim = { w: Math.min(this.dim.w, m.w), h: Math.min(this.dim.h, m.h) };
        }
        cx.notify();
      })
      .when(Boolean(this.resize), (el) => el.cursor_nwse_resize())
      .when(Boolean(this.drag), (el) => el.cursor_grabbing())
      .on_mouse_down("left", () => { if (!this.resize && !this.drag) this.close(); })
      .on_mouse_move((e, cx) => this.moved(e, cx))
      .on_window_mouse_up("left", (_e, cx) => {
        if (!this.resize && !this.drag) return;
        this.resize = null;
        this.drag = null;
        cx.notify();
      });
    if (!this.full || !this.dim) return backdrop;
    const d = this.dim;
    return backdrop.child(v_flex()
      .id("panel")
      .absolute()
      .left(Math.round((this.full.width - d.w) / 2))
      .top(Math.round((this.full.height - d.h) / 2))
      .w(d.w)
      .h(d.h)
      .bg(t.background)
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .shadow_lg()
      .overflow_hidden()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().h(30).flex_none().px(12).gap(10).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(path))
        .child(div().flex_none().text_color(t.dim).child(info))
        .child(div().flex_none().w(44).text_color(t.dim).child(pct))
        .child(this.button(t, "fit", "Fit", (_e, cx) => { this.reset(null); cx.notify(); }))
        .child(this.button(t, "actual", "1:1", (_e, cx) => { this.reset(1); cx.notify(); }))
        .child(this.button(t, "close", "✕", () => this.close())))
      .child(div().id("stage").relative().flex_1().min_h(0).overflow_hidden()
        .when(Boolean(this.drag), (el) => el.cursor_grabbing())
        .when(!this.drag, (el) => el.cursor_grab())
        .on_size_change((s, cx) => {
          const b = this.box;
          if (!b || Math.abs(b.width - s.width) > 2 || Math.abs(b.height - s.height) > 2) { this.box = s; cx.notify(); }
        })
        .on_scroll_wheel((e, cx) => {
          const steps = e.delta_lines ? e.delta_lines.y : e.delta.y / 40;
          if (!steps) return;
          this.zoomAt(STEP ** steps, e.local_position ?? null);
          cx.notify();
        })
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          if (e.click_count >= 2) { this.reset(null); this.drag = null; cx.notify(); return; }
          this.drag = { x: e.position.x, y: e.position.y, px: this.pan.x, py: this.pan.y };
          cx.notify();
        })
        .child(this.body(t, cx)))
      .child(div().id("grip").absolute().right(0).bottom(0).w(18).h(18).cursor_nwse_resize()
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.resize = { x: e.position.x, y: e.position.y, w: d.w, h: d.h };
          this.userSized = true;
          cx.notify();
        })
        .child(div().absolute().right(4).bottom(4).w(8).h(8).border_r(2).border_b(2).border_color(this.resize ? t.accent : t.muted))));
  }
}
