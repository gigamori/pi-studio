import { platform } from "./core/platform.ts";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { PostTarget } from "./chat-host.ts";
import type { HostBridge } from "./host-bridge.ts";
import type { ProjectResolution, SurfaceId } from "./webview/protocol.ts";
import { parseProjectIndex } from "./project-index.ts";
import * as nodePath from "node:path";
import * as nodeFs from "node:fs";

export interface ProjectSelectorHost extends HostBridge {
  readonly taskflowStateDir?: string;
  readProjectIndex?: (file: string, workspace: string) => string | undefined;
  readonly activeSession: AgentSession | undefined;
  inputViaWebView(
    message: string,
    placeholder?: string,
    allowEmpty?: boolean,
    secret?: boolean,
    signal?: AbortSignal,
    owner?: string,
  ): Promise<string | null>;
}

export class ProjectSelector {
  private projectList: string[] = [];
  private readonly states = new Map<string, ProjectResolution>();
  private readonly retired = new Set<string>();
  private revision = 0;

  constructor(private readonly host: ProjectSelectorHost) {}

  resolutionFor(sessionId: string): ProjectResolution {
    return this.states.get(sessionId) ?? this.readState(sessionId);
  }

  register(sessionId: string): void {
    this.retired.delete(sessionId);
    this.readState(sessionId);
  }

  forget(sessionId: string): void {
    this.states.delete(sessionId);
    this.retired.add(sessionId);
  }

  clear(): void {
    for (const id of this.states.keys()) this.retired.add(id);
    this.states.clear();
  }

  applyResolvedProject(sessionId: string, project: string): void {
    if (this.retired.has(sessionId)) return;
    this.store(sessionId, project, "known");
    this.pushProjectList({ to: "sessionIfShown", sessionId }, sessionId);
  }

  async loadProjectIndex(): Promise<void> {
    const ws = platform().workspace.folders()[0]?.fsPath;
    if (!ws) return;
    try {
      const file = nodePath.join(ws, "_projects", "index.md");
      const text = this.host.readProjectIndex
        ? (this.host.readProjectIndex(file, ws) ?? "")
        : Buffer.from(await platform().workspace.readFile(file)).toString("utf-8");
      this.projectList = parseProjectIndex(text).map((r) => r.name);
    } catch {
      this.projectList = [];
    }
  }

  pushProjectList(target: PostTarget, sessionId: string): void {
    this.host.postEvent(target, {
      kind: "project_list",
      projects: this.projectList,
      ...this.resolutionFor(sessionId),
    });
  }

  restoreProjectFromState(sessionId: string, target: PostTarget): void {
    this.retired.delete(sessionId);
    const alreadyFailed = this.states.get(sessionId)?.stateStatus === "error";
    this.readState(sessionId);
    this.pushProjectList(target, sessionId);
    // A failure known before this read was noticed with the history pushed before it.
    if (!alreadyFailed) this.pushUnreadableNotice(target, sessionId);
  }

  /**
   * Tell the face that this session's project could not be read. A notice lives in the message
   * list, which every `history` replaces, so each history push repeats it.
   */
  pushUnreadableNotice(target: PostTarget, sessionId: string): void {
    if (
      this.states.get(sessionId)?.stateStatus === "error" &&
      (platform().config.getConfiguration("pi").get<boolean>("taskflow.enabled") ?? false)
    ) {
      this.host.postEvent(target, {
        kind: "notice",
        text: "Could not confirm this session's project. Choose a project or (none) before retrying.",
      });
    }
  }

  async createInteractive(
    sessionId: string | undefined,
    origin: SurfaceId,
    requestId: string,
  ): Promise<void> {
    if (!sessionId || !this.host.sessionRegistry.has(sessionId)) return;
    const project = await this.host.inputViaWebView(
      "New project name",
      "project-name",
      undefined,
      undefined,
      undefined,
      sessionId,
    );
    if (!this.host.sessionRegistry.has(sessionId)) return;
    if (project && !this.projectList.includes(project)) this.projectList.push(project);
    const target: PostTarget = { to: "surface", surfaceId: origin };
    this.pushProjectList(target, sessionId);
    this.host.postEvent(target, { kind: "project_created", sessionId, requestId, project });
  }

  private store(
    sessionId: string,
    resolvedProject: string | null,
    stateStatus: ProjectResolution["stateStatus"],
  ): ProjectResolution {
    const previous = this.states.get(sessionId);
    if (previous?.resolvedProject === resolvedProject && previous.stateStatus === stateStatus)
      return previous;
    const state = { sessionId, resolvedProject, stateStatus, revision: ++this.revision };
    this.states.set(sessionId, state);
    return state;
  }

  private readState(sessionId: string): ProjectResolution {
    const previous = this.states.get(sessionId);
    const ws = platform().workspace.folders()[0]?.fsPath;
    const sharedDir = this.host.taskflowStateDir;
    const stateDir = sharedDir ?? (ws && nodePath.join(ws, "_projects", "_state"));
    if (!stateDir) return this.store(sessionId, previous?.resolvedProject ?? null, "error");
    if (sharedDir && !/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
      return this.store(sessionId, "", "missing");
    }
    try {
      const path = nodePath.join(stateDir, `${sessionId}.json`);
      const project: unknown = JSON.parse(nodeFs.readFileSync(path, "utf-8"))?.project;
      if (typeof project !== "string") throw new Error("Invalid project state");
      return this.store(sessionId, project, "known");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return this.store(sessionId, "", "missing");
      return this.store(sessionId, previous?.resolvedProject ?? null, "error");
    }
  }
}
