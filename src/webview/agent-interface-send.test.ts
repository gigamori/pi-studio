// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { AgentInterface, setAppStorage } from "@gigamori/pi-web-ui";

afterEach(() => vi.restoreAllMocks());

it("delegates before the provider lookup and leaves clearing to the optional sender", async () => {
  const get = vi.fn().mockResolvedValue("key");
  setAppStorage({ providerKeys: { get } } as any);
  const prompt = vi.fn();
  const onSendMessage = vi.fn();
  const editor = { value: "hello", attachments: [] };
  const view = {
    session: { state: { model: { provider: "test" }, isStreaming: false }, prompt },
    _messageEditor: editor,
    onSendMessage,
  };
  const pending = AgentInterface.prototype.sendMessage.call(view as any, "hello");
  expect(onSendMessage).toHaveBeenCalledWith("hello", undefined);
  expect(get).not.toHaveBeenCalled();
  expect(prompt).not.toHaveBeenCalled();
  expect(editor.value).toBe("hello");
  await pending;
});

it("keeps the default lookup and prompt when no optional sender is installed", async () => {
  let release!: (value: string) => void;
  const get = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        release = resolve;
      }),
  );
  setAppStorage({ providerKeys: { get } } as any);
  const prompt = vi.fn();
  const onBeforeSend = vi.fn();
  const editor = { value: "hello", attachments: [] };
  const view = {
    session: { state: { model: { provider: "test" }, isStreaming: false }, prompt },
    _messageEditor: editor,
    onBeforeSend,
  };
  const pending = AgentInterface.prototype.sendMessage.call(view as any, "hello");
  expect(onBeforeSend).not.toHaveBeenCalled();
  expect(editor.value).toBe("hello");
  release("key");
  await pending;
  expect(get).toHaveBeenCalledWith("test");
  expect(onBeforeSend).toHaveBeenCalledOnce();
  expect(prompt).toHaveBeenCalledWith("hello");
  expect(editor.value).toBe("");
});
