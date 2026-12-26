import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewBoundMsg } from "./webview/protocol.ts";
import {
  UI_ROUTING,
  cacheExtensionUiStateInto,
  createSessionEventDispatcher,
  createSessionExtUiCache,
  type SessionEventSink,
} from "./ui-routing.ts";

function makeSink(active: boolean, shown: string | undefined = active ? "s1" : undefined) {
  const posts: ViewBoundMsg[] = [];
  const postedTo: Array<[string, ViewBoundMsg["kind"]]> = [];
  const postedToShown: ViewBoundMsg[] = [];
  const warns: string[] = [];
  const cache = createSessionExtUiCache();
  const state: { shown: string | undefined; origin: string | undefined } = {
    shown,
    origin: undefined,
  };
  const sink: SessionEventSink = {
    cache,
    resolveOriginSurface: () => state.origin,
    postToShown: (m) => postedToShown.push(m),
    resolveShownSurface: () => state.shown,
    displays: () => true,
    postTo: (surfaceId, m) => {
      posts.push(m);
      postedTo.push([surfaceId, m.kind]);
    },
    warn: (t) => warns.push(t),
  };
  return { sink, posts, postedTo, postedToShown, warns, cache, state };
}

describe("ui-routing — origin-face (inject_text)", () => {
  it("posts inject_text to the origin surface when it shows the session, resolving it again for each message", () => {
    const { sink, postedTo, warns, state } = makeSink(true, "s1");
    state.origin = "o1";
    const dispatch = createSessionEventDispatcher(sink);

    dispatch({ kind: "inject_text", text: "first" });
    state.origin = "o2";
    dispatch({ kind: "inject_text", text: "second" });

    expect(postedTo).toEqual([
      ["o1", "inject_text"],
      ["o2", "inject_text"],
    ]);
    expect(warns).toEqual([]);
  });

  it("posts inject_text to the surface showing the session when there is no origin surface", () => {
    const { sink, postedTo, warns } = makeSink(false, "s2");
    const dispatch = createSessionEventDispatcher(sink);

    dispatch({ kind: "inject_text", text: "handoff prompt" });

    expect(postedTo).toEqual([["s2", "inject_text"]]);
    expect(warns).toEqual([]);
  });

  it("drops inject_text with one warn when no surface shows the session", () => {
    const { sink, posts, warns } = makeSink(false);
    const dispatch = createSessionEventDispatcher(sink);

    dispatch({ kind: "inject_text", text: "a" });
    dispatch({ kind: "inject_text", text: "b" });

    expect(posts).toEqual([]);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("inject_text");
  });

  it("does not cache inject_text (transient, not session state)", () => {
    const { sink, cache } = makeSink(true);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "inject_text", text: "x" });
    expect(cache).toEqual(createSessionExtUiCache());
  });
});

describe("ui-routing — session-state", () => {
  it("active: goes to the shown faces (postToShown) and caches", () => {
    const { sink, posts, postedToShown, cache } = makeSink(true);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_status", key: "k", text: "hello" });
    expect(postedToShown).toEqual([{ kind: "ext_status", key: "k", text: "hello" }]);
    expect(posts).toEqual([]);
    expect(cache.extStatus.get("k")).toBe("hello");
  });

  it("inactive: still goes to the shown faces, caches, and does not warn", () => {
    const { sink, posts, postedToShown, warns, cache } = makeSink(false);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_status", key: "k", text: "hello" });
    expect(postedToShown).toEqual([{ kind: "ext_status", key: "k", text: "hello" }]);
    expect(posts).toEqual([]);
    expect(warns).toEqual([]);
    expect(cache.extStatus.get("k")).toBe("hello");
  });
});

describe("ui-routing — active-only", () => {
  it("active: posts, no warn", () => {
    const { sink, posts, warns } = makeSink(true);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_close", overlayId: "o1" });
    expect(posts).toEqual([{ kind: "ext_custom_close", overlayId: "o1" }]);
    expect(warns).toEqual([]);
  });

  it("no surface shows the session: does not post, warns once", () => {
    const { sink, posts, warns } = makeSink(false);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_close", overlayId: "o1" });
    expect(posts).toEqual([]);
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain("ext_custom_close");
  });

  it("inactive session shown on a surface: posts to that surface, no warn", () => {
    const { sink, postedTo, warns } = makeSink(false, "s2");
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    expect(postedTo).toEqual([["s2", "ext_custom_open"]]);
    expect(warns).toEqual([]);
  });

  it("an overlay's update and close follow the surface its open went to", () => {
    const { sink, postedTo, state } = makeSink(true, "s1");
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    state.shown = "s2";
    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: [] });
    dispatch({ kind: "ext_custom_close", overlayId: "o1" });
    dispatch({ kind: "ext_custom_open", overlayId: "o2", lines: [] });
    expect(postedTo).toEqual([
      ["s1", "ext_custom_open"],
      ["s1", "ext_custom_update"],
      ["s1", "ext_custom_close"],
      ["s2", "ext_custom_open"],
    ]);
  });

  it("a closed overlay releases its surface: a late update resolves the shown surface again", () => {
    const { sink, postedTo, state } = makeSink(true, "s1");
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    dispatch({ kind: "ext_custom_close", overlayId: "o1" });
    state.shown = "s2";
    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: [] });
    expect(postedTo.at(-1)).toEqual(["s2", "ext_custom_update"]);
  });
});

describe("ui-routing — overlaysPinnedTo", () => {
  it("lists the overlays pinned to a surface: empty before an open, the opened id after, nothing for another surface", () => {
    const { sink } = makeSink(true, "s1");
    const dispatch = createSessionEventDispatcher(sink);
    expect(dispatch.overlaysPinnedTo("s1")).toEqual([]);

    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    expect(dispatch.overlaysPinnedTo("s1")).toEqual(["o1"]);
    expect(dispatch.overlaysPinnedTo("s2")).toEqual([]);
  });

  it("keeps each overlay under the surface its own open went to", () => {
    const { sink, state } = makeSink(true, "s1");
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    state.shown = "s2";
    dispatch({ kind: "ext_custom_open", overlayId: "o2", lines: [] });

    expect(dispatch.overlaysPinnedTo("s1")).toEqual(["o1"]);
    expect(dispatch.overlaysPinnedTo("s2")).toEqual(["o2"]);
  });

  it("is a pure lookup: asking does not release the pin, and the close still goes to the pinned surface", () => {
    const { sink, postedTo, state } = makeSink(true, "s1");
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    state.shown = "s2";

    expect(dispatch.overlaysPinnedTo("s1")).toEqual(["o1"]);
    expect(dispatch.overlaysPinnedTo("s1")).toEqual(["o1"]);
    dispatch({ kind: "ext_custom_close", overlayId: "o1" });

    expect(postedTo.at(-1)).toEqual(["s1", "ext_custom_close"]);
  });

  it("no longer lists an overlay after its close", () => {
    const { sink } = makeSink(true, "s1");
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    dispatch({ kind: "ext_custom_close", overlayId: "o1" });

    expect(dispatch.overlaysPinnedTo("s1")).toEqual([]);
  });

  it("pins nothing for an open that no surface received", () => {
    const { sink } = makeSink(false);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    expect(dispatch.overlaysPinnedTo("s1")).toEqual([]);
  });

  it("is per dispatcher: another session's pins are not listed", () => {
    const a = makeSink(true, "s1");
    const b = makeSink(true, "s1");
    const dispatchA = createSessionEventDispatcher(a.sink);
    const dispatchB = createSessionEventDispatcher(b.sink);
    dispatchA({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    expect(dispatchA.overlaysPinnedTo("s1")).toEqual(["o1"]);
    expect(dispatchB.overlaysPinnedTo("s1")).toEqual([]);
  });
});

describe("ui-routing — warn dedup (M1)", () => {
  it("same kind on the same dispatcher warns only once", () => {
    const { sink, warns } = makeSink(false);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_update", overlayId: "o", lines: ["a"] });
    dispatch({ kind: "ext_custom_update", overlayId: "o", lines: ["b"] });
    dispatch({ kind: "ext_custom_update", overlayId: "o", lines: ["c"] });
    expect(warns.length).toBe(1);
  });

  it("different kinds warn once each", () => {
    const { sink, warns } = makeSink(false);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_update", overlayId: "o", lines: ["a"] });
    dispatch({ kind: "ext_custom_close", overlayId: "o" });
    expect(warns.length).toBe(2);
  });

  it("a separate dispatcher (different session) warns again for the same kind", () => {
    const a = makeSink(false);
    const b = makeSink(false);
    const dispatchA = createSessionEventDispatcher(a.sink);
    const dispatchB = createSessionEventDispatcher(b.sink);
    dispatchA({ kind: "ext_custom_close", overlayId: "o" });
    dispatchB({ kind: "ext_custom_close", overlayId: "o" });
    expect(a.warns.length).toBe(1);
    expect(b.warns.length).toBe(1);
  });
});

describe("ui-routing — cache mapping regression", () => {
  it("ext_status set then delete", () => {
    const cache = createSessionExtUiCache();
    cacheExtensionUiStateInto({ kind: "ext_status", key: "k", text: "v" }, cache);
    expect(cache.extStatus.get("k")).toBe("v");
    cacheExtensionUiStateInto({ kind: "ext_status", key: "k", text: undefined }, cache);
    expect(cache.extStatus.has("k")).toBe(false);
  });

  it("ext_widget set then delete", () => {
    const cache = createSessionExtUiCache();
    cacheExtensionUiStateInto({ kind: "ext_widget", key: "w", lines: ["a", "b"] }, cache);
    expect(cache.extWidgets.get("w")).toEqual({ lines: ["a", "b"] });
    cacheExtensionUiStateInto({ kind: "ext_widget", key: "w", lines: undefined }, cache);
    expect(cache.extWidgets.has("w")).toBe(false);
  });

  it("ext_widget keeps the placement it was set with and replaces it on the next set", () => {
    const cache = createSessionExtUiCache();
    cacheExtensionUiStateInto(
      { kind: "ext_widget", key: "w", lines: ["a"], placement: "belowEditor" },
      cache,
    );
    expect(cache.extWidgets.get("w")).toEqual({ lines: ["a"], placement: "belowEditor" });
    cacheExtensionUiStateInto({ kind: "ext_widget", key: "w", lines: ["b"] }, cache);
    expect(cache.extWidgets.get("w")).toEqual({ lines: ["b"] });
  });

  it("scalar session-state fields", () => {
    const cache = createSessionExtUiCache();
    cacheExtensionUiStateInto({ kind: "ext_working_message", message: "busy" }, cache);
    cacheExtensionUiStateInto({ kind: "ext_header", lines: ["h"] }, cache);
    cacheExtensionUiStateInto({ kind: "ext_footer", lines: ["f"] }, cache);
    cacheExtensionUiStateInto({ kind: "ext_editor_component", lines: ["e"] }, cache);
    expect(cache.extWorkingMessage).toBe("busy");
    expect(cache.extHeader).toEqual(["h"]);
    expect(cache.extFooter).toEqual(["f"]);
    expect(cache.extEditorComponent).toEqual(["e"]);
  });

  it("non-session-state kind does not touch the cache", () => {
    const cache = createSessionExtUiCache();
    cacheExtensionUiStateInto({ kind: "inject_text", text: "x" }, cache);
    cacheExtensionUiStateInto({ kind: "tabs", tabs: [], activeTabId: "" }, cache);
    expect(cache).toEqual(createSessionExtUiCache());
  });
});

describe("ui-routing — table sanity", () => {
  it("every routing class is one of the three known values", () => {
    const allowed = new Set(["session-state", "origin-face", "active-only"]);
    for (const cls of Object.values(UI_ROUTING)) {
      expect(allowed.has(cls)).toBe(true);
    }
  });

  it("inject_text is the only origin-face kind", () => {
    const originFace = Object.entries(UI_ROUTING)
      .filter(([, cls]) => cls === "origin-face")
      .map(([k]) => k);
    expect(originFace).toEqual(["inject_text"]);
  });
});

describe("ui-routing — session-state goes to every face that shows the session", () => {
  it.each([
    { kind: "ext_status", key: "k", text: "t" },
    { kind: "ext_working_message", message: "working" },
    { kind: "ext_widget", key: "w", lines: ["x"] },
    { kind: "ext_header", lines: ["h"] },
    { kind: "ext_footer", lines: ["f"] },
    { kind: "ext_editor_component", lines: ["e"] },
  ] as ViewBoundMsg[])(
    "sends a session-state message of kind $kind to the shown faces, active or not",
    (msg) => {
      const inactive = makeSink(false);
      createSessionEventDispatcher(inactive.sink)(msg);
      const active = makeSink(true);
      createSessionEventDispatcher(active.sink)(msg);

      expect(inactive.postedToShown).toEqual([msg]);
      expect(inactive.posts).toEqual([]);
      expect(active.postedToShown).toEqual([msg]);
      expect(active.posts).toEqual([]);
    },
  );

  it("does not send them a message meant for a single face", () => {
    const { sink, posts, postedToShown } = makeSink(true);
    const dispatch = createSessionEventDispatcher(sink);

    dispatch({ kind: "inject_text", text: "handoff prompt" });
    dispatch({ kind: "notice", text: "hello" });

    expect(postedToShown).toEqual([]);
    expect(posts.map((m) => m.kind)).toEqual(["inject_text", "notice"]);
  });

  it("a session no face shows still hands the message to postToShown, without a warn", () => {
    const { sink, postedToShown, warns } = makeSink(false);

    createSessionEventDispatcher(sink)({ kind: "ext_status", key: "k", text: "t" });

    expect(postedToShown).toHaveLength(1);
    expect(warns).toEqual([]);
  });
});

interface OverlayHolding {
  claimOverlay(overlayId: string, surfaceId: string): boolean;
  releaseOverlaysOn(surfaceId: string): string[];
  isHeld(overlayId: string): boolean;
}

function holding(dispatch: object): Partial<OverlayHolding> {
  return dispatch as unknown as Partial<OverlayHolding>;
}

function makeHoldingSink(shown: string, visible: string[]) {
  const base = makeSink(true, shown);
  const visibleOn = new Set(visible);
  const sink = { ...base.sink, displays: (surfaceId: string) => visibleOn.has(surfaceId) };
  return { ...base, sink, visibleOn };
}

describe("ui-routing — an overlay whose surface shows another session", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends an update to the surface its overlay is pinned to while that surface shows the session", () => {
    const { sink, postedTo } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);

    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: [] });

    expect(postedTo).toEqual([
      ["s1", "ext_custom_open"],
      ["s1", "ext_custom_update"],
    ]);
  });

  it("holds an update instead of sending it once the pinned surface shows another session, without a warn", () => {
    const { sink, postedTo, warns, visibleOn } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    visibleOn.delete("s1");
    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: ["later"] });

    expect(postedTo).toEqual([["s1", "ext_custom_open"]]);
    expect(warns).toEqual([]);
  });

  it("says once that it holds the overlay, however many updates it holds", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { sink, visibleOn } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    visibleOn.delete("s1");
    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: ["a"] });
    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: ["b"] });
    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: ["c"] });

    const said = log.mock.calls.filter((args) => args.join(" ").includes("holding overlay o1"));
    expect(said).toHaveLength(1);
  });

  it("sends the next update once the pinned surface shows the session again", () => {
    const { sink, postedTo, visibleOn } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    visibleOn.delete("s1");
    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: ["held"] });

    visibleOn.add("s1");
    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: ["shown"] });

    expect(postedTo).toEqual([
      ["s1", "ext_custom_open"],
      ["s1", "ext_custom_update"],
    ]);
  });

  it("still sends the close to the pinned surface that shows another session", () => {
    const { sink, postedTo, visibleOn } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    visibleOn.delete("s1");
    dispatch({ kind: "ext_custom_close", overlayId: "o1" });

    expect(postedTo.at(-1)).toEqual(["s1", "ext_custom_close"]);
    expect(dispatch.overlaysPinnedTo("s1")).toEqual([]);
  });

  it("sends the open of a pinned overlay to its surface, not to the surface chosen now", () => {
    const { sink, postedTo, state } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    state.shown = "s2";
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: ["again"] });

    expect(postedTo).toEqual([
      ["s1", "ext_custom_open"],
      ["s1", "ext_custom_open"],
    ]);
  });
});

describe("ui-routing — releasing the overlays pinned to a surface", () => {
  it("returns the ids pinned to that surface and keeps those pinned to another", () => {
    const { sink, state } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    state.shown = "s2";
    dispatch({ kind: "ext_custom_open", overlayId: "o2", lines: [] });

    const released = holding(dispatch).releaseOverlaysOn?.("s1");

    expect(released).toEqual(["o1"]);
    expect(dispatch.overlaysPinnedTo("s2")).toEqual(["o2"]);
  });

  it("lists a released overlay under no surface", () => {
    const { sink, state } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    state.shown = "s2";
    dispatch({ kind: "ext_custom_open", overlayId: "o2", lines: [] });

    holding(dispatch).releaseOverlaysOn?.("s1");

    expect(dispatch.overlaysPinnedTo("s1")).toEqual([]);
    expect(dispatch.overlaysPinnedTo("s2")).toEqual(["o2"]);
    expect(dispatch.overlaysPinnedTo("null")).toEqual([]);
  });

  it("sends nothing for a released overlay: neither its update nor its open", () => {
    const { sink, postedTo } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    holding(dispatch).releaseOverlaysOn?.("s1");

    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: ["a"] });
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: ["b"] });

    expect(postedTo).toEqual([["s1", "ext_custom_open"]]);
  });

  it("sends no close for a released overlay, and treats its id as unknown afterwards", () => {
    const { sink, postedTo, state } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    holding(dispatch).releaseOverlaysOn?.("s1");

    dispatch({ kind: "ext_custom_close", overlayId: "o1" });
    const heldAfterClose = holding(dispatch).isHeld?.("o1");
    state.shown = "s2";
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    expect(postedTo).toEqual([
      ["s1", "ext_custom_open"],
      ["s2", "ext_custom_open"],
    ]);
    expect(heldAfterClose).toBe(false);
  });
});

describe("ui-routing — isHeld", () => {
  it("is false for an overlay it does not know", () => {
    const { sink } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);

    expect(holding(dispatch).isHeld?.("nope")).toBe(false);
  });

  it("follows what the pinned surface shows", () => {
    const { sink, visibleOn } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    const whileShown = holding(dispatch).isHeld?.("o1");

    visibleOn.delete("s1");
    const whileOtherSession = holding(dispatch).isHeld?.("o1");
    visibleOn.add("s1");
    const shownAgain = holding(dispatch).isHeld?.("o1");

    expect([whileShown, whileOtherSession, shownAgain]).toEqual([false, true, false]);
  });

  it("is true for a released overlay, whatever any surface shows", () => {
    const { sink } = makeHoldingSink("s1", ["s1", "s2"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    holding(dispatch).releaseOverlaysOn?.("s1");

    expect(holding(dispatch).isHeld?.("o1")).toBe(true);
  });
});

describe("ui-routing — claimOverlay", () => {
  it("pins a released overlay to the surface that claims it, and sends its updates there", () => {
    const { sink, postedTo } = makeHoldingSink("s1", ["s2"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });
    holding(dispatch).releaseOverlaysOn?.("s1");

    const claimed = holding(dispatch).claimOverlay?.("o1", "s2");
    dispatch({ kind: "ext_custom_update", overlayId: "o1", lines: ["x"] });

    expect(claimed).toBe(true);
    expect(dispatch.overlaysPinnedTo("s2")).toEqual(["o1"]);
    expect(postedTo.at(-1)).toEqual(["s2", "ext_custom_update"]);
  });

  it("accepts the surface the overlay is pinned to while that surface shows the session", () => {
    const { sink } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    const claimed = holding(dispatch).claimOverlay?.("o1", "s1");

    expect(claimed).toBe(true);
    expect(dispatch.overlaysPinnedTo("s1")).toEqual(["o1"]);
  });

  it("accepts the surface the overlay is pinned to when that surface shows another session", () => {
    const { sink } = makeHoldingSink("s1", []);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    const claimed = holding(dispatch).claimOverlay?.("o1", "s1");

    expect(claimed).toBe(true);
    expect(dispatch.overlaysPinnedTo("s1")).toEqual(["o1"]);
  });

  it("refuses another surface while the pinned surface shows the session, and keeps the pin", () => {
    const { sink } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    const claimed = holding(dispatch).claimOverlay?.("o1", "s2");

    expect(claimed).toBe(false);
    expect(dispatch.overlaysPinnedTo("s1")).toEqual(["o1"]);
    expect(dispatch.overlaysPinnedTo("s2")).toEqual([]);
  });

  it("moves the pin to another surface when the pinned surface shows another session", () => {
    const { sink } = makeHoldingSink("s1", []);
    const dispatch = createSessionEventDispatcher(sink);
    dispatch({ kind: "ext_custom_open", overlayId: "o1", lines: [] });

    const claimed = holding(dispatch).claimOverlay?.("o1", "s2");

    expect(claimed).toBe(true);
    expect(dispatch.overlaysPinnedTo("s1")).toEqual([]);
    expect(dispatch.overlaysPinnedTo("s2")).toEqual(["o1"]);
  });

  it("pins an overlay it does not know to the surface that claims it", () => {
    const { sink } = makeHoldingSink("s1", ["s1"]);
    const dispatch = createSessionEventDispatcher(sink);

    const claimed = holding(dispatch).claimOverlay?.("o9", "s2");

    expect(claimed).toBe(true);
    expect(dispatch.overlaysPinnedTo("s2")).toEqual(["o9"]);
  });
});
