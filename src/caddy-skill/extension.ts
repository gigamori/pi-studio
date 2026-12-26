// Offers the pi-studio-caddy skill (skill-md.ts) through `resources_discover`, which pi fires when a
// session starts and on /reload, and the tool `caddy_root_certificate` the skill's `cert` part calls.
// The VS Code extension adds both to the main session only (ChatPanelProvider.hostExtensionFactories):
// the Caddy they manage serves the extension's Open in Browser, so the separate web host never
// offers them.
//
// The tool exists so that the model never builds an OS command to open the file manager (a
// shell's argument conversion can break `explorer /select,...`, and each OS has its own form): the
// extension shows the file with VS Code's `revealFileInOS`, and the tool tells the model what
// happened. The tool is registered only while there is a setup, like the skill, and a /reload
// decides again.
import type { AgentToolResult, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { CaddySetup, RootCertificateResult } from "../browser-chat.ts";
import { ROOT_CERTIFICATE_USE_NOTE, rootCertificateMissingText } from "../browser-caddy-files.ts";
import { CADDY_ROOT_CERTIFICATE_TOOL, CADDY_SKILL_NAME, ensureCaddySkill } from "./skill-md.ts";

export interface CaddySkillExtensionOptions {
  /** The setup the skill is made from, read at each discovery; undefined: the skill is not offered. */
  readonly setup: () => CaddySetup | undefined;
  /** Shows the root certificate in the file manager of this PC; what the tool reports. */
  readonly revealRootCertificate: () => Promise<RootCertificateResult>;
  /** Directory the generated SKILL.md is written under (the extension's global storage). */
  readonly rootDir: string;
  /** Not used any more; the skill no longer depends on where the agent directory is. */
  readonly agentDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly log?: (message: string) => void;
}

const TOOL_DESCRIPTION =
  "Show Caddy's root certificate (root.crt, the one a device has to trust for the https origins of Browser Access) in the file manager of this PC, where Caddy keeps it. Nothing is copied or sent: the user takes the file from there. Takes no arguments. Reports whether it was shown, or that Caddy has not made the certificate yet (Caddy makes it when it first starts with an https origin).";

/** What the model reads for each outcome; the missing one says what to ask, and when not to start. */
function textFor(result: RootCertificateResult): string {
  switch (result.kind) {
    case "found":
      return `Showed ${result.file} in the file manager on this PC (not on the user's device: nothing reached it, even when the user asked from a browser page). ${ROOT_CERTIFICATE_USE_NOTE} A device needs the root certificate, not the certificate of the site: Caddy renews that one every few hours, and a device that trusts the root trusts every renewal.`;
    case "missing":
      return `${rootCertificateMissingText(result.file)} Ask the user whether to start Caddy now (follow the Steps of the skill ${CADDY_SKILL_NAME}). Only when they say yes, start it, then call this tool again. When they do not say yes, do not start Caddy.`;
    case "failed":
      return `Could not show Caddy's root certificate ${result.file}: ${result.reason}`;
    case "refused":
      return result.message;
  }
}

export function createCaddySkillExtension(options: CaddySkillExtensionOptions): ExtensionFactory {
  return (pi) => {
    if (options.setup()) {
      pi.registerTool({
        name: CADDY_ROOT_CERTIFICATE_TOOL,
        label: "Caddy root certificate",
        description: TOOL_DESCRIPTION,
        parameters: Type.Object({}),
        async execute(): Promise<AgentToolResult<{ kind: RootCertificateResult["kind"] }>> {
          const result = await options.revealRootCertificate();
          return {
            content: [{ type: "text", text: textFor(result) }],
            details: { kind: result.kind },
            isError: result.kind === "failed" || result.kind === "refused",
          };
        },
      });
    }
    // The skill is in the system prompt only while Open in Browser has a proxy origin to serve.
    pi.on("resources_discover", () => {
      const setup = options.setup();
      if (!setup) return {};
      const placed = ensureCaddySkill({
        rootDir: options.rootDir,
        caddyDir: setup.dir,
        generatedFile: setup.generatedFile,
        authFile: setup.authFile,
        power: setup.power,
        restricted: setup.restricted,
        platform: options.platform ?? process.platform,
      });
      if (placed.ok) return { skillPaths: [placed.dir] };
      (options.log ?? console.warn)(`[pi-studio-caddy] skill not offered: ${placed.reason}`);
      return {};
    });
  };
}
