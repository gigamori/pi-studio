// origin-context.ts — which face a piece of work started from.
//
// ChatCore.handleCommand runs every command inside this context. The value follows the work that
// command starts, however far it runs: an awaited call, a timer, an agent run. A host reads it where
// the work reaches a screen of its own (a notification, a question) to answer on the face that asked.

import { AsyncLocalStorage } from "node:async_hooks";
import type { SurfaceId } from "../webview/protocol.ts";

/** Who sent a command over a Restricted access connection, as fixed when the connection opened. */
export interface OriginMember {
  /** The member's id, as the front said. */
  readonly user: string;
  /** The connection's id, a random value the server gave it. */
  readonly connectionId: string;
}

export interface OriginContext {
  /** The face that sent the command. */
  readonly surfaceId: SurfaceId;
  /**
   * The session that face showed when the command started. A face that later shows another
   * session is no longer where the work belongs.
   */
  readonly sessionId: string | undefined;
  /**
   * The face was a browser page when the command began. It stays true after the page has gone,
   * when the face can no longer be looked up to tell what it was.
   */
  readonly fromBrowser?: boolean;
  readonly composer?: boolean;
  /**
   * The composer's id of the send (`composer_dispatch`), when the command came through the
   * composer: a refusal that names it lets the page restore what was sent.
   */
  readonly composerRequestId?: string;
  /** The member behind the face, in Restricted access only. */
  readonly member?: OriginMember;
}

const storage = new AsyncLocalStorage<OriginContext>();

/** Run `run` with `origin` as the origin of everything it starts. */
export function runWithOrigin<T>(origin: OriginContext, run: () => T): T {
  return storage.run(origin, run);
}

/** The origin of the work running now, or undefined when it did not start from a face's command. */
export function currentOrigin(): OriginContext | undefined {
  return storage.getStore();
}
