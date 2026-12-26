// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installExternalLinkClick,
  MAX_EXTERNAL_URL_LENGTH,
  openableExternalUrl,
  resolveExternalLinkClick,
} from "./external-url.ts";

describe("openableExternalUrl", () => {
  it("returns an http or https URL unchanged", () => {
    expect(openableExternalUrl("https://example.test/a?b=c#d")).toBe(
      "https://example.test/a?b=c#d",
    );
    expect(openableExternalUrl("http://127.0.0.1:3000/cb")).toBe("http://127.0.0.1:3000/cb");
  });

  it.each([
    "javascript:alert(1)",
    "file:///etc/passwd",
    "command:foo",
    "vscode://x",
    "ftp://example.test",
    "//example.test",
    "example.test",
    "",
    "https://example.test/a\nb",
    "https://example.test/a\u0000b",
    "https://example.test/a\u0085b",
  ])("refuses %j", (raw) => {
    expect(openableExternalUrl(raw)).toBeUndefined();
  });

  it("refuses a value that is not a string", () => {
    expect(openableExternalUrl(undefined)).toBeUndefined();
    expect(openableExternalUrl(null)).toBeUndefined();
    expect(openableExternalUrl(7)).toBeUndefined();
  });

  it("refuses a URL over the length limit and takes one at the limit", () => {
    const prefix = "https://example.test/";
    expect(openableExternalUrl(prefix + "a".repeat(MAX_EXTERNAL_URL_LENGTH))).toBeUndefined();
    expect(
      openableExternalUrl(prefix + "a".repeat(MAX_EXTERNAL_URL_LENGTH - prefix.length)),
    ).toBeDefined();
  });
});

describe("resolveExternalLinkClick", () => {
  function link(attrs: Record<string, string>, text = "link"): HTMLElement {
    const a = document.createElement("a");
    for (const [name, value] of Object.entries(attrs)) a.setAttribute(name, value);
    const inner = document.createElement("span");
    inner.textContent = text;
    a.appendChild(inner);
    document.body.appendChild(a);
    return inner;
  }

  afterEach(() => document.body.replaceChildren());

  it("resolves a click anywhere inside a link to its target", () => {
    expect(resolveExternalLinkClick(link({ "data-href": "https://example.test/x" }))).toBe(
      "https://example.test/x",
    );
  });

  it("resolves nothing for an element outside a link or without a target", () => {
    const plain = document.createElement("div");
    document.body.appendChild(plain);
    expect(resolveExternalLinkClick(plain)).toBeNull();
    expect(resolveExternalLinkClick(link({ href: "https://example.test" }))).toBeNull();
    expect(resolveExternalLinkClick(null)).toBeNull();
  });

  it("resolves nothing when the target is not one the host would open", () => {
    expect(resolveExternalLinkClick(link({ "data-href": "javascript:alert(1)" }))).toBeNull();
    expect(resolveExternalLinkClick(link({ "data-href": "file:///etc/passwd" }))).toBeNull();
  });
});

describe("installExternalLinkClick", () => {
  afterEach(() => document.body.replaceChildren());

  function click(el: Element): MouseEvent {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event;
  }

  it("posts open_external for a click on a link and stops the click", () => {
    const post = vi.fn();
    installExternalLinkClick(document, post);
    const a = document.createElement("a");
    a.setAttribute("data-href", "https://example.test/login");
    document.body.appendChild(a);

    const event = click(a);

    expect(post).toHaveBeenCalledWith({ kind: "open_external", url: "https://example.test/login" });
    expect(event.defaultPrevented).toBe(true);
  });

  it("posts nothing for a click elsewhere or on a link with a refused target", () => {
    const post = vi.fn();
    installExternalLinkClick(document, post);
    const div = document.createElement("div");
    const bad = document.createElement("a");
    bad.setAttribute("data-href", "javascript:alert(1)");
    document.body.append(div, bad);

    const event = click(div);
    click(bad);

    expect(post).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});
