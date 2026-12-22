import { View, div } from "gpui-kit";
import { props, settings, shared, setShared } from "herdr";

/** An empty block that reports its long side, so the floating editor can fit the area it covers. */
export default class EditorRoom extends View {
  render() {
    const side = props()?.side === "height" ? "height" : "width";
    return div().id("room").size_full().on_size_change((size) => {
      const px = Math.floor(size[side] / settings().zoom), key = `editor.room.${side}`;
      if (px > 0 && shared(key) !== px) setShared(key, px);
    });
  }
}
