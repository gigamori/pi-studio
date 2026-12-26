// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { html, render } from "lit";
import {
  AttachmentOverlay,
  ToolMessage,
  getToolResultImages,
  registerToolRenderer,
} from "@gigamori/pi-web-ui";
import { cacheToolPreRendered, clearToolCaches, registerRenderers } from "./renderers.ts";

const CALL_ID = "img-1";

const png = (data: string) => ({ type: "image", mimeType: "image/png", data });
const text = (value: string) => ({ type: "text", text: value });

function toolResult(tool: string, content: unknown[], extra: Record<string, unknown> = {}) {
  return {
    role: "toolResult",
    toolCallId: CALL_ID,
    toolName: tool,
    content,
    isError: false,
    timestamp: 1,
    ...extra,
  };
}

describe("images in a tool result card", () => {
  let host: HTMLElement;

  async function draw(tool: string, result: unknown): Promise<HTMLElement> {
    render(
      html`<tool-message
        .toolCall=${{ type: "toolCall", id: CALL_ID, name: tool, arguments: { script: "return 1" } }}
        .result=${result}
      ></tool-message>`,
      host,
    );
    const card = host.querySelector("tool-message") as ToolMessage;
    await card.updateComplete;
    const images = host.querySelector("tool-result-images") as
      | (HTMLElement & { updateComplete: Promise<boolean> })
      | null;
    await images?.updateComplete;
    return host;
  }

  const imgs = () => [
    ...host.querySelectorAll<HTMLImageElement>("[data-pi-tool-images] img.pi-tool-image"),
  ];

  beforeEach(() => {
    registerRenderers();
    clearToolCaches();
    host = document.createElement("div");
    document.body.append(host);
  });

  afterEach(() => {
    render(html``, host);
    host.remove();
    document.querySelectorAll("attachment-overlay").forEach((el) => el.remove());
    vi.restoreAllMocks();
  });

  it("shows the images of a codemode result in content order, as data URLs", async () => {
    await draw(
      "codemode",
      toolResult("codemode", [
        text("head"),
        png("AAAA"),
        text("middle"),
        { type: "image", mimeType: "image/jpeg", data: "BBBB" },
      ]),
    );

    const shown = imgs();
    expect(shown.length, "two image blocks produce two <img>").toBe(2);
    expect(shown[0]?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect(shown[1]?.getAttribute("src")).toBe("data:image/jpeg;base64,BBBB");
    expect(shown[0]?.getAttribute("alt")).toBe("Image 1 of 2 (image/png)");
    expect(shown[0]?.getAttribute("decoding")).toBe("async");
    expect(shown[0]?.getAttribute("loading")).toBe("lazy");
  });

  it("shows them under the host's pre-rendered codemode card", async () => {
    cacheToolPreRendered({
      kind: "tool_done",
      callId: CALL_ID,
      tool: "codemode",
      preRenderedCall: ["CALL"],
      preRenderedResult: ["OUT"],
    });

    await draw("codemode", toolResult("codemode", [text("out"), png("AAAA")]));

    const console = host.querySelector("linked-console-block") as { content?: string } | null;
    expect(console?.content, "the pre-rendered card is the card that is shown").toBe("CALL\n\nOUT");
    expect(imgs().length).toBe(1);
  });

  it("puts the images under the card's time line", async () => {
    await draw(
      "codemode",
      toolResult("codemode", [text("out"), png("AAAA")], { durationMs: 6142 }),
    );

    const line = host.querySelector("[data-tool-duration]");
    const box = host.querySelector("[data-pi-tool-images]");
    expect(line, "the time line is drawn").not.toBeNull();
    expect(box, "the image box is drawn").not.toBeNull();
    expect(
      (line!.compareDocumentPosition(box!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      "the image box follows the time line in document order",
    ).toBe(true);
  });

  it("shows the images of a tool whose name is not codemode", async () => {
    await draw(
      "read",
      toolResult("read", [text("Read image file photo.png [image/png]"), png("AAAA")]),
    );

    expect(imgs().length).toBe(1);
  });

  it("shows the images of a failed result", async () => {
    await draw("codemode", toolResult("codemode", [text("boom"), png("AAAA")], { isError: true }));

    expect(imgs().length).toBe(1);
  });

  it("draws no <img> for svg, a non-image mime type (including Object.prototype keys), an empty data field or a non-string data field", async () => {
    await draw(
      "codemode",
      toolResult("codemode", [
        { type: "image", mimeType: "image/svg+xml", data: "AAAA" },
        { type: "image", mimeType: "text/plain", data: "AAAA" },
        { type: "image", mimeType: "toString", data: "AAAA" },
        { type: "image", mimeType: "constructor", data: "AAAA" },
        { type: "image", mimeType: "__proto__", data: "AAAA" },
        { type: "image", mimeType: "image/png", data: "" },
        { type: "image", mimeType: "image/png", data: 12 },
        { type: "image", data: "AAAA" },
      ]),
    );

    expect(host.querySelector("tool-result-images"), "no image block qualifies").toBeNull();
    expect(host.querySelectorAll("img").length).toBe(0);
  });

  it("draws no image box for a result without images", async () => {
    await draw("codemode", toolResult("codemode", [text("out")]));

    expect(host.querySelector("tool-result-images")).toBeNull();
    expect(host.querySelector("[data-pi-tool-images]")).toBeNull();
  });

  it("draws no image box for an aborted call", async () => {
    render(
      html`<tool-message
        .toolCall=${{ type: "toolCall", id: CALL_ID, name: "codemode", arguments: {} }}
        .result=${toolResult("codemode", [png("AAAA")])}
        .aborted=${true}
      ></tool-message>`,
      host,
    );
    await (host.querySelector("tool-message") as ToolMessage).updateComplete;

    expect(
      host.querySelector("tool-result-images"),
      "an aborted card ignores the result",
    ).toBeNull();
  });

  it("leaves a card that draws its own frame alone", async () => {
    registerToolRenderer("customframe", {
      render: () => ({
        content: html`
          <div id="own-frame">own</div>
        `,
        isCustom: true,
      }),
    });

    await draw("customframe", toolResult("customframe", [png("AAAA")]));

    expect(host.querySelector("#own-frame")).not.toBeNull();
    expect(host.querySelector("tool-result-images")).toBeNull();
  });

  it("replaces an image that fails to load with a one-line note and keeps the others", async () => {
    await draw("codemode", toolResult("codemode", [png("AAAA"), png("BBBB")]));

    const first = imgs()[0]!;
    first.dispatchEvent(new Event("error"));
    await (
      host.querySelector("tool-result-images") as HTMLElement & { updateComplete: Promise<boolean> }
    ).updateComplete;

    expect(imgs().length, "only the failed image is replaced").toBe(1);
    expect(imgs()[0]?.getAttribute("src")).toBe("data:image/png;base64,BBBB");
    expect(host.querySelector("[data-pi-tool-images]")?.textContent).toContain(
      "Image could not be shown (image/png)",
    );
  });

  it("opens the full-size overlay with the image data when an image is clicked", async () => {
    const open = vi.spyOn(AttachmentOverlay, "open").mockImplementation(() => {});
    await draw("codemode", toolResult("codemode", [png("AAAA"), png("QUJDRA==")]));

    imgs()[1]!.click();

    expect(open).toHaveBeenCalledTimes(1);
    const attachment = open.mock.calls[0]![0];
    expect(attachment.type).toBe("image");
    expect(attachment.mimeType).toBe("image/png");
    expect(attachment.content).toBe("QUJDRA==");
    expect(attachment.fileName).toBe("image-2.png");
    expect(attachment.size, "the byte count of the decoded base64 'ABCD'").toBe(4);
  });
});

describe("getToolResultImages", () => {
  it("returns the qualifying blocks themselves, in order", () => {
    const a = png("AAAA");
    const b = { type: "image", mimeType: "image/webp", data: "BBBB" };

    expect(getToolResultImages({ content: [text("x"), a, b] } as never)).toEqual([a, b]);
  });

  it("returns an empty list when there is no result or no content array", () => {
    expect(getToolResultImages(undefined)).toEqual([]);
    expect(getToolResultImages({ content: "x" } as never)).toEqual([]);
    expect(getToolResultImages({} as never)).toEqual([]);
  });
});
