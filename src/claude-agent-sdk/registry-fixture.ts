// registry-fixture.ts — a registry on 127.0.0.1:0 for the claude-agent-sdk tests.
import * as http from "node:http";
import { type AddressInfo } from "node:net";
import * as crypto from "node:crypto";
import { type SdkPin } from "./pin.ts";

export interface RegistryFixture {
  readonly origin: string;
  readonly hits: string[];
  close(): Promise<void>;
}

export type RegistryHandler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  hit: number,
) => void;

export async function startRegistry(handler: RegistryHandler): Promise<RegistryFixture> {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    handler(req, res, hits.length);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    hits,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export function pinFor(bytes: Uint8Array, version = "1.2.3"): SdkPin {
  return {
    name: "@anthropic-ai/claude-agent-sdk",
    version,
    integrity: `sha512-${crypto.createHash("sha512").update(bytes).digest("base64")}`,
  };
}

export const TARBALL_PATH = (version = "1.2.3"): string =>
  `/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-${version}.tgz`;

export function serve(bytes: Uint8Array): RegistryHandler {
  return (_req, res) => {
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": bytes.byteLength,
    });
    res.end(bytes);
  };
}
