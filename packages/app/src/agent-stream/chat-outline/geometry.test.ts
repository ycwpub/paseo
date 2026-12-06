import { describe, expect, it } from "vitest";
import {
  CHAT_OUTLINE_GUTTER_INSET,
  CHAT_OUTLINE_MIN_PANEL_WIDTH,
  CHAT_OUTLINE_RAIL_LEFT,
  CHAT_OUTLINE_RAIL_WIDTH,
} from "./geometry";
import {
  CHAT_OUTLINE_MIN_PANEL_WIDTH as RAIL_MIN_PANEL_WIDTH,
  CHAT_OUTLINE_RAIL_LEFT as RAIL_LEFT,
  CHAT_OUTLINE_RAIL_WIDTH as RAIL_WIDTH,
} from "./layout";

describe("chat outline pane geometry", () => {
  it("keeps navigation available in a 1200px desktop window with a 320px sidebar", () => {
    const paneWidth = 1200 - 320;
    expect(paneWidth >= CHAT_OUTLINE_MIN_PANEL_WIDTH).toBe(true);
  });

  it("uses the rail's existing 640px boundary for the enclosing pane", () => {
    expect(CHAT_OUTLINE_MIN_PANEL_WIDTH).toBe(RAIL_MIN_PANEL_WIDTH);
    expect(640 >= CHAT_OUTLINE_MIN_PANEL_WIDTH).toBe(true);
    expect(639 >= CHAT_OUTLINE_MIN_PANEL_WIDTH).toBe(false);
  });

  it("reserves the same fixed rail footprint as the overlay", () => {
    expect(CHAT_OUTLINE_RAIL_LEFT).toBe(RAIL_LEFT);
    expect(CHAT_OUTLINE_RAIL_WIDTH).toBe(RAIL_WIDTH);
    expect(CHAT_OUTLINE_GUTTER_INSET).toBe(RAIL_LEFT + RAIL_WIDTH);
  });
});
