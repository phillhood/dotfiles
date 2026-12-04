import { openOverlay } from "herdr";

export async function handleLink({ link }) {
  if (!link.path) return "pass";
  openOverlay({ mod: "image-view", kind: "dialog", frame: "none", width: 0.999, height: 0.999, props: { path: link.path } });
  return "handled";
}
