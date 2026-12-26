/**
 * Minimal ambient declaration for `proper-lockfile` 4.1.2: the synchronous lock that
 * settings-file-write.ts uses and the asynchronous lock that claude-agent-sdk/store.ts uses.
 * Declared here instead of adding `@types/proper-lockfile`, which the lockfile does not contain
 * and would need a registry fetch.
 */
declare module "proper-lockfile" {
  interface LockSyncOptions {
    realpath?: boolean;
    stale?: number;
    update?: number;
    lockfilePath?: string;
  }

  interface LockOptions extends LockSyncOptions {
    retries?:
      | number
      | {
          retries?: number;
          factor?: number;
          minTimeout?: number;
          maxTimeout?: number;
          randomize?: boolean;
        };
    onCompromised?: (error: Error) => void;
  }

  function lockSync(file: string, options?: LockSyncOptions): () => void;

  function lock(file: string, options?: LockOptions): Promise<() => Promise<void>>;

  const lockfile: {
    lockSync: typeof lockSync;
    lock: typeof lock;
  };

  export default lockfile;
}
