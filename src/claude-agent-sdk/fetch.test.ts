import { afterEach, describe, expect, it } from "vitest";
import {
  checkRegistry,
  DEFAULT_SDK_REGISTRY,
  fetchSdkTarball,
  sdkTarballUrl,
  SdkFetchError,
  type FetchLike,
  type SdkFetchErrorKind,
} from "./fetch.ts";
import {
  pinFor,
  serve,
  startRegistry,
  TARBALL_PATH,
  type RegistryFixture,
} from "./registry-fixture.ts";

const servers: RegistryFixture[] = [];

async function registry(handler: Parameters<typeof startRegistry>[0]): Promise<RegistryFixture> {
  const started = await startRegistry(handler);
  servers.push(started);
  return started;
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function failureKind(promise: Promise<unknown>): Promise<SdkFetchErrorKind | string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof SdkFetchError ? error.kind : `other:${String(error)}`;
  }
  return "resolved";
}

const payload = Buffer.from(Array.from({ length: 5000 }, (_unused, index) => (index * 31) % 251));
const pin = pinFor(payload);

function stub(response: () => Response): FetchLike {
  return async () => response();
}

function withUrl(response: Response, url: string): Response {
  Object.defineProperty(response, "url", { value: url });
  return response;
}

describe("registry settings", () => {
  it("builds the tarball URL the registry serves", () => {
    expect(sdkTarballUrl(DEFAULT_SDK_REGISTRY, pin)).toBe(
      "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-1.2.3.tgz",
    );
    expect(sdkTarballUrl("https://mirror.example/npm///", pin)).toBe(
      "https://mirror.example/npm/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-1.2.3.tgz",
    );
  });

  it.each(["https://registry.npmjs.org", "https://mirror.example:8443/npm/"])(
    "accepts %s",
    (value) => {
      expect(checkRegistry(value).loopback).toBe(false);
    },
  );

  it.each([
    "http://127.0.0.1:4873",
    "http://localhost:4873/",
    "http://[::1]:4873",
    "https://127.0.0.1",
  ])("accepts the loopback registry %s", (value) => {
    expect(checkRegistry(value).loopback).toBe(true);
  });

  it.each([
    "http://registry.npmjs.org",
    "http://example.com",
    "http://127.0.0.1.example.com",
    "ftp://registry.npmjs.org",
    "file:///tmp/registry",
    "not a url",
    "",
    "https://user:pass@registry.npmjs.org",
    "https://registry.npmjs.org/?x=1",
    "https://registry.npmjs.org/#frag",
  ])("rejects %s", (value) => {
    expect(() => checkRegistry(value)).toThrowError(SdkFetchError);
    try {
      checkRegistry(value);
    } catch (error) {
      expect((error as SdkFetchError).kind).toBe("registry");
    }
  });
});

describe("fetchSdkTarball against a registry on loopback", () => {
  it("returns the bytes whose sha512 matches the pin, asking for the tarball path", async () => {
    const server = await registry(serve(payload));
    const result = await fetchSdkTarball(pin, { registry: server.origin });
    expect(Buffer.from(result.bytes).equals(payload)).toBe(true);
    expect(server.hits).toEqual([TARBALL_PATH()]);
    expect(result.url).toBe(`${server.origin}${TARBALL_PATH()}`);
    expect(result.finalUrl).toBe(result.url);
  });

  it("keeps a path prefix of the registry", async () => {
    const server = await registry(serve(payload));
    await fetchSdkTarball(pin, { registry: `${server.origin}/npm/` });
    expect(server.hits).toEqual([`/npm${TARBALL_PATH()}`]);
  });

  it("follows a redirect to another loopback URL and reports where the bytes came from", async () => {
    const server = await registry((req, res) => {
      if (req.url === TARBALL_PATH()) {
        res.writeHead(302, { location: "/cdn/tarball.tgz" });
        res.end();
        return;
      }
      serve(payload)(req, res, 0);
    });
    const result = await fetchSdkTarball(pin, { registry: server.origin });
    expect(result.finalUrl).toBe(`${server.origin}/cdn/tarball.tgz`);
  });

  it("rejects a tarball with one flipped byte", async () => {
    const flipped = Buffer.from(payload);
    flipped[2500] = (flipped[2500] ?? 0) ^ 1;
    const server = await registry(serve(flipped));
    expect(await failureKind(fetchSdkTarball(pin, { registry: server.origin }))).toBe("integrity");
  });

  it("rejects a shorter body that the registry declared correctly", async () => {
    const server = await registry(serve(payload.subarray(0, 2000)));
    expect(await failureKind(fetchSdkTarball(pin, { registry: server.origin }))).toBe("integrity");
  });

  it("rejects a connection cut in the middle of the body", async () => {
    const server = await registry((_req, res) => {
      res.writeHead(200, { "content-length": payload.byteLength });
      res.write(payload.subarray(0, 100));
      setTimeout(() => res.destroy(), 30);
    });
    const kind = await failureKind(fetchSdkTarball(pin, { registry: server.origin }));
    expect(["network", "size"]).toContain(kind);
  });

  it("rejects a chunked body that stops early without the end marker", async () => {
    const server = await registry((_req, res) => {
      res.writeHead(200);
      res.write(payload.subarray(0, 100));
      setTimeout(() => res.destroy(), 30);
    });
    const kind = await failureKind(fetchSdkTarball(pin, { registry: server.origin }));
    expect(["network", "size"]).toContain(kind);
  });

  it("rejects a declared length over the limit without reading the body", async () => {
    const server = await registry((_req, res) => {
      res.writeHead(200, { "content-length": 40 * 1024 * 1024 });
      res.write(Buffer.alloc(10));
    });
    expect(await failureKind(fetchSdkTarball(pin, { registry: server.origin }))).toBe("size");
  });

  it("stops a body without a length once it passes 32 MiB", async () => {
    let sent = 0;
    const server = await registry((_req, res) => {
      res.writeHead(200);
      const chunk = Buffer.alloc(1024 * 1024);
      const timer = setInterval(() => {
        if (res.destroyed || sent > 80) {
          clearInterval(timer);
          return;
        }
        if (res.writableNeedDrain) return;
        sent++;
        res.write(chunk);
      }, 1);
      res.on("close", () => clearInterval(timer));
    });
    expect(await failureKind(fetchSdkTarball(pin, { registry: server.origin }))).toBe("size");
    expect(sent).toBeLessThan(80);
  });

  it("applies the size limit it is given", async () => {
    const server = await registry(serve(payload));
    expect(
      await failureKind(fetchSdkTarball(pin, { registry: server.origin, maxBytes: 4999 })),
    ).toBe("size");
    expect(
      (await fetchSdkTarball(pin, { registry: server.origin, maxBytes: 5000 })).bytes.byteLength,
    ).toBe(5000);
  });

  it.each([404, 500, 301, 206])("rejects status %i", async (status) => {
    const server = await registry((_req, res) => {
      res.writeHead(status);
      res.end(payload);
    });
    expect(await failureKind(fetchSdkTarball(pin, { registry: server.origin }))).toBe("http");
  });

  it("times out when the registry never answers", async () => {
    const server = await registry(() => undefined);
    const started = Date.now();
    expect(
      await failureKind(fetchSdkTarball(pin, { registry: server.origin, timeoutMs: 150 })),
    ).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("times out when the body stalls", async () => {
    const server = await registry((_req, res) => {
      res.writeHead(200, { "content-length": payload.byteLength });
      res.write(payload.subarray(0, 10));
    });
    expect(
      await failureKind(fetchSdkTarball(pin, { registry: server.origin, timeoutMs: 200 })),
    ).toBe("timeout");
  });

  it("stops when the caller aborts", async () => {
    const server = await registry(() => undefined);
    const controller = new AbortController();
    const promise = fetchSdkTarball(pin, { registry: server.origin, signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    expect(await failureKind(promise)).toBe("network");
  });

  it("fails as a network error when nothing listens", async () => {
    const server = await startRegistry(() => undefined);
    const origin = server.origin;
    await server.close();
    expect(await failureKind(fetchSdkTarball(pin, { registry: origin, timeoutMs: 3000 }))).toBe(
      "network",
    );
  });

  it("sends nothing when the registry setting is not allowed", async () => {
    const server = await registry(serve(payload));
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url);
      return new Response(payload);
    };
    expect(
      await failureKind(fetchSdkTarball(pin, { registry: "http://example.com", fetchImpl })),
    ).toBe("registry");
    expect(calls).toEqual([]);
    expect(server.hits).toEqual([]);
  });
});

describe("fetchSdkTarball with a replaced fetch", () => {
  it("asks the default registry for the tarball and accepts a matching body", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url);
      return withUrl(new Response(payload, { status: 200 }), url);
    };
    const result = await fetchSdkTarball(pin, { fetchImpl });
    expect(calls).toEqual([
      "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-1.2.3.tgz",
    ]);
    expect(result.bytes.byteLength).toBe(5000);
  });

  it("passes a timeout signal", async () => {
    let signal: AbortSignal | null | undefined;
    const fetchImpl: FetchLike = async (_url, init) => {
      signal = init?.signal;
      return new Response(payload);
    };
    await fetchSdkTarball(pin, { fetchImpl });
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
  });

  it("rejects a redirect that ended on http", async () => {
    const fetchImpl = stub(() => withUrl(new Response(payload), "http://mirror.example/x.tgz"));
    expect(await failureKind(fetchSdkTarball(pin, { fetchImpl }))).toBe("redirect");
  });

  it("rejects a redirect from an https registry to a loopback http URL", async () => {
    const fetchImpl = stub(() => withUrl(new Response(payload), "http://127.0.0.1:9/x.tgz"));
    expect(await failureKind(fetchSdkTarball(pin, { fetchImpl }))).toBe("redirect");
  });

  it("rejects a redirect from a loopback registry to a remote http URL", async () => {
    const fetchImpl = stub(() => withUrl(new Response(payload), "http://mirror.example/x.tgz"));
    expect(
      await failureKind(fetchSdkTarball(pin, { fetchImpl, registry: "http://127.0.0.1:9" })),
    ).toBe("redirect");
  });

  it("accepts a redirect to another https host", async () => {
    const fetchImpl = stub(() => withUrl(new Response(payload), "https://cdn.example/x.tgz"));
    expect((await fetchSdkTarball(pin, { fetchImpl })).finalUrl).toBe("https://cdn.example/x.tgz");
  });

  it("rejects a final URL that cannot be read", async () => {
    const fetchImpl = stub(() => withUrl(new Response(payload), "::"));
    expect(await failureKind(fetchSdkTarball(pin, { fetchImpl }))).toBe("redirect");
  });

  it("rejects a declared length that differs from the body", async () => {
    const fetchImpl = stub(() => new Response(payload, { headers: { "content-length": "4000" } }));
    expect(await failureKind(fetchSdkTarball(pin, { fetchImpl }))).toBe("size");
  });

  it("does not compare the length of a body the transport decoded", async () => {
    const fetchImpl = stub(
      () =>
        new Response(payload, {
          headers: { "content-length": "1234", "content-encoding": "gzip" },
        }),
    );
    expect((await fetchSdkTarball(pin, { fetchImpl })).bytes.byteLength).toBe(5000);
  });

  it("rejects an empty body as an integrity failure", async () => {
    const fetchImpl = stub(() => new Response(null, { status: 200 }));
    expect(await failureKind(fetchSdkTarball(pin, { fetchImpl }))).toBe("integrity");
  });

  it("reports a thrown fetch as a network error", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
      });
    };
    try {
      await fetchSdkTarball(pin, { fetchImpl });
      expect.unreachable();
    } catch (error) {
      expect((error as SdkFetchError).kind).toBe("network");
      expect((error as SdkFetchError).message).toContain("ECONNREFUSED");
    }
  });
});
