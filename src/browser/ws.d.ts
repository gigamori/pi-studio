// Minimal ambient types for the `ws` package: only the server and client surface the browser
// servers and their tests use (the package ships no types; same practice as proper-lockfile.d.ts).

declare module "ws" {
  import type { IncomingMessage } from "node:http";
  import type { Duplex } from "node:stream";

  export interface ClientOptions {
    headers?: Record<string, string>;
    /** Whether the client answers a ping with a pong by itself (true when not given). */
    autoPong?: boolean;
  }

  export class WebSocket {
    static readonly OPEN: number;
    readonly readyState: number;
    /** The subprotocol the server chose ("" when none was offered). */
    readonly protocol: string;
    /** Bytes passed to `send` that have not yet gone out on the socket. */
    readonly bufferedAmount: number;
    constructor(address: string, options?: ClientOptions);
    constructor(address: string, protocols: string[], options?: ClientOptions);
    send(data: string): void;
    close(code?: number, reason?: string): void;
    ping(): void;
    pong(): void;
    terminate(): void;
    on(event: "message", listener: (data: Buffer, isBinary: boolean) => void): this;
    on(event: "close", listener: (code: number, reason: Buffer) => void): this;
    on(event: "ping", listener: () => void): this;
    on(event: "pong", listener: () => void): this;
    on(event: "open", listener: () => void): this;
    on(event: "error", listener: (error: Error & { code?: string }) => void): this;
    on(event: "unexpected-response", listener: (req: unknown, res: IncomingMessage) => void): this;
  }

  export class WebSocketServer {
    constructor(options: {
      noServer: true;
      maxPayload?: number;
      /** Picks the subprotocol to answer with, from those the client offered. */
      handleProtocols?: (protocols: Set<string>, request: IncomingMessage) => string | false;
    });
    handleUpgrade(
      request: IncomingMessage,
      socket: Duplex,
      head: Buffer,
      callback: (ws: WebSocket) => void,
    ): void;
    close(): void;
  }
}
