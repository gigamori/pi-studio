// Renders the pi-studio-caddy skill's SKILL.md and places it where `resources_discover` can point
// pi at it. Like pi-studio-env (env-skill/skill-md.ts), the file is generated at runtime: it embeds
// the absolute paths of the Caddy directory and the generated Caddyfile, and the settings that file
// was made from. The skill has the agent fetch (with the user's approval), configure, start, restart
// and stop Caddy, never through its admin API (the wrapper turns it off); the routes themselves come only from the generated file (browser-caddyfile.ts).
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { CaddyEntry } from "../browser-caddyfile.ts";

export const CADDY_SKILL_NAME = "pi-studio-caddy";

/** The tool (caddy-skill/extension.ts) that shows Caddy's root certificate in the file manager. */
export const CADDY_ROOT_CERTIFICATE_TOOL = "caddy_root_certificate";

/** The palette command that does the same (package.json). */
const REVEAL_COMMAND_TITLE = "Pi: Browser Access: Reveal Caddy Root Certificate";

/** Shown in every session's system prompt while the skill is offered. No `: ` (YAML plain scalar). */
export const CADDY_SKILL_DESCRIPTION =
  "Fetch (only with the user's approval), configure, start, restart and stop the Caddy reverse proxy that serves Pi Studio's Browser Access to other devices, both the admin's entry (Power access) and the members' entry (Restricted access), around the Caddyfile Pi Studio generates. Use when the user wants to reach Browser Access from another device through Caddy (the admin's Power access, the members' Restricted access, or both), or asks to set up, start, restart or stop that Caddy. Also use when the user asks for Caddy's root certificate (also called the server certificate or the CA certificate) to put on a device, or runs this skill with the argument cert (it shows the certificate in the file manager).";

export interface CaddySkillMdOptions {
  /** The Caddy directory. */
  readonly caddyDir: string;
  /** The generated Caddyfile in it, written by the extension. */
  readonly generatedFile: string;
  /** The members' sign-in file in it: the admin's, imported by the members' entry. */
  readonly authFile: string;
  /** The admin's entry (Power access); undefined or without origins: absent. */
  readonly power?: CaddyEntry;
  /** The members' entry (Restricted access); undefined or without origins: absent. */
  readonly restricted?: CaddyEntry;
  readonly platform: NodeJS.Platform;
}

const forward = (p: string): string => p.replace(/\\/g, "/");

function describeEntry(
  label: string,
  originsKey: string,
  rangeKey: string,
  entry: CaddyEntry,
): string {
  const origins = entry.origins.map((origin) => `\`${origin}\``).join(", ");
  const lastPort = entry.portBase + entry.portCount - 1;
  return `- ${label}: origins ${origins} (\`${originsKey}\`); ports ${entry.portBase} to ${lastPort} (\`${rangeKey}\`)`;
}

export function renderCaddySkillMd(options: CaddySkillMdOptions): string {
  const dir = forward(options.caddyDir);
  const exe = options.platform === "win32" ? "caddy.exe" : "caddy";
  const binary = `${dir}/${exe}`;
  const wrapper = `${dir}/Caddyfile`;
  const generated = forward(options.generatedFile);
  const pidfile = `${dir}/caddy.pid`;
  const log = `${dir}/caddy.log`;
  const startOut = `${dir}/start.out`;
  const data = `${dir}/data`;
  const auth = forward(options.authFile);
  const power = options.power && options.power.origins.length > 0 ? options.power : undefined;
  const restricted =
    options.restricted && options.restricted.origins.length > 0 ? options.restricted : undefined;
  const entryLines = [
    power &&
      describeEntry(
        "Power access (the admin's entry)",
        "pi.browserAccess.power.origins",
        "pi.browserAccess.power.portRange",
        power,
      ),
    restricted &&
      describeEntry(
        "Restricted access (the members' entry)",
        "pi.browserAccess.restricted.origins",
        "pi.browserAccess.restricted.portRange",
        restricted,
      ),
  ].filter((line): line is string => line !== undefined);
  const stopByPid =
    options.platform === "win32"
      ? "`taskkill //T //F //PID <pid>` (Git Bash; `taskkill /T /F /PID <pid>` elsewhere)"
      : "`kill <pid>`";
  const pidAlive =
    options.platform === "win32"
      ? '`tasklist //FI "PID eq <pid>"` lists it as caddy.exe'
      : "`ps -p <pid> -o comm=` prints caddy";
  const adapters =
    options.platform === "win32"
      ? "`ipconfig`, or `Get-NetIPAddress -AddressFamily IPv4` in PowerShell"
      : "`ip -4 addr` (Linux) or `ifconfig` (macOS)";
  return `---
name: ${CADDY_SKILL_NAME}
description: ${CADDY_SKILL_DESCRIPTION}
---

# pi-studio-caddy

Pi Studio's Browser Access serves each VS Code window's chat on a local port. To reach it from
another device (a phone over a VPN, another PC on the LAN), Caddy serves those ports at the origins
of two entries: the admin's entry (Power access, \`pi.browserAccess.power.origins\`) and the
members' entry (Restricted access, \`pi.browserAccess.restricted.origins\`). Pi Studio writes the
routes into the generated Caddyfile and keeps it in step with the settings. This skill has you do
the rest: fetch Caddy when it is missing (only with the user's approval), write the wrapper
Caddyfile, validate, start, restart and stop Caddy, and report how to connect. Caddy's admin API
is off: you never use it.

## Where things are

- Caddy directory: \`${dir}\` (shared by every VS Code profile; the setting
  \`pi.browserAccess.caddyDir\` moves it)
- Generated Caddyfile (written by Pi Studio): \`${generated}\`
${
  restricted
    ? `- Members' sign-in file (the admin's): \`${auth}\`
`
    : ""
}- Wrapper Caddyfile (yours to write): \`${wrapper}\`
- Caddy executable placed by this skill: \`${binary}\`
- pidfile: \`${pidfile}\`; Caddy's log: \`${log}\`; the output of \`caddy start\`: \`${startOut}\`
- Caddy's storage (its own CA and certificates): \`${data}\`

The generated Caddyfile was made from these settings. An entry without origins is absent and is
not served:

${entryLines.length > 0 ? entryLines.join("\n") : "- No entry has an origin: there is nothing for Caddy to serve."}

If the file on disk says otherwise in its head, or is missing, ask the user to run **Pi: Browser
Access: Create Caddyfile**, which writes it again. Never write or edit the generated Caddyfile
yourself: its routes are what keep the keys in the URLs and the members' identity away from other
programs on this PC.
${
  restricted
    ? `
## The members' sign-in file

\`${auth}\` is the admin's file. The members' entry imports it, and lets a member in only when it
sets the vars \`pi_user\` and \`pi_workspaces\` from the sign-in, never from anything the client
sends (headers, query, cookies). Pi Studio puts a template there that lets nobody in. Never write
or edit that file unless the user asks you to. When it changed, restart Caddy (step 5).
`
    : ""
}
If your file tools are refused in the Caddy directory, give the user the text of the wrapper
Caddyfile (step 3) so that they write it themselves.

Quote every path in commands and in the wrapper Caddyfile: they may contain spaces. Run Caddy
commands with their output redirected to a file. Do not pipe the output of \`caddy start\`: the Caddy
it leaves running keeps the pipe open and the command never returns.

## Only the root certificate (\`cert\`)

When the text after this skill is \`cert\`, or the user asks only for Caddy's root certificate (also
called the server certificate or the CA certificate), do only this, none of the Steps:

1. Call the tool \`${CADDY_ROOT_CERTIFICATE_TOOL}\`. It shows the certificate in this PC's file
   manager. Do not open the file manager with a command of your own.
2. Tell the user what it says. When it says there is no root certificate yet, ask the user whether
   to start Caddy. Only when they say yes, follow the Steps to start it, then call the tool again.
   Never start Caddy without their yes.

A device needs the root certificate, not the certificate of the site: Caddy renews that one every
few hours, and a device that trusts the root trusts every renewal.

## Steps

1. See where things stand.
   - Which caddy there is: \`${binary}\` (\`"${binary}" version\`), else one on PATH
     (\`caddy version\`). \`<caddy>\` in the commands below stands for the one you found.
   - Whether \`${pidfile}\` exists and its PID is alive as Caddy: ${pidAlive}. A pidfile whose PID
     is not a live Caddy is stale (a failed start can leave one behind): no Caddy of yours runs.
   - Which of the ports of the origins above are already taken (\`netstat -ano\` or \`ss -ltn\`; an
     origin without a port is on 443 for \`https\`, on 80 for \`http\`).
   - Whether the generated Caddyfile exists${restricted ? ", and the members' sign-in file" : ""}.
2. When there is no caddy, ask the user before fetching anything. Say what you would fetch (the
   latest Caddy release for this OS and CPU from the official caddyserver/caddy releases on GitHub)
   and where it goes (\`${binary}\`).
   - Approved: fetch the release archive and the same release's checksums file, check the archive
     against it, and only then put the executable at \`${binary}\`. Tell the user the check shows the
     download is intact, not that it is safe.
   - Not approved: stop. Tell the user where to put a caddy (\`${binary}\`, or anywhere on PATH) and
     where the official downloads are (https://caddyserver.com/download, or the GitHub releases of
     caddyserver/caddy). When they have put it there and run this skill again, start again from 1.
   - A caddy already on PATH or at \`${binary}\` is never replaced or updated: the user may have
     chosen a build with plugins.
3. Write the wrapper Caddyfile \`${wrapper}\` (write it again each time, so it follows the settings):

   \`\`\`
   {
   	admin off
   	persist_config off
   	default_bind <address>
   	skip_install_trust
   	auto_https disable_redirects
   	storage file_system "${data}"
   	log {
   		output file "${log}"
   	}
   }

   import "${generated}"
   \`\`\`

   - \`admin off\` is the first line of the global block: Caddy's admin API is never used.
     \`persist_config off\` keeps Caddy from saving its config (which holds a secret) outside the
     Caddy directory.
   - \`<address>\`: the IP addresses of the origins of both entries, separated by spaces. When the
     host of an origin is an IP address, use it. When it is \`localhost\`, use \`127.0.0.1\`. When it
     is a host name, list this PC's network adapters (${adapters}) and let the user pick the
     address. Bind to every address (\`0.0.0.0\`, \`::\`) only when the user asks for that in so many
     words.
   - Do not add an access log (\`log\` inside a site block): the URLs carry keys in their query.
4. Validate: \`"<caddy>" validate --config "${wrapper}" --adapter caddyfile\`. Do not start or
   restart Caddy while it fails.
5. Start, restart or stop, as the user asked.
   - Whose Caddy it is: it is yours only when the PID in \`${pidfile}\` is alive as Caddy. Caddy's
     admin API is off, so it tells you nothing. When a port of the entries is taken by another
     process (another Caddy included), report the port and the process, and do not stop that
     process.
   - Start (no Caddy of yours running):
     \`"<caddy>" start --config "${wrapper}" --adapter caddyfile --pidfile "${pidfile}" > "${startOut}" 2>&1\`.
     Return code 0 and "Successfully started" in \`${startOut}\` mean the configuration loaded. Read
     \`${startOut}\` and the end of \`${log}\`. When the start fails (the port is taken, the VPN is
     down, the address is gone), say so with the line from the log, and stop: the pidfile may then
     be stale.
   - Stop (your Caddy running): stop the PID in \`${pidfile}\` with ${stopByPid}, and nothing else.
     Caddy's own stop and reload subcommands go through the admin API, which is off: never use
     them. Never stop Caddy, or any process, by name.
   - Restart: do it after the generated Caddyfile${restricted ? ", the members' sign-in file" : ""} or the wrapper
     changed, because a running Caddy keeps the routes it started with. Validate (step 4), stop
     the PID, then start again. Tell the user that this closes every connection through Caddy.
6. Report:
   - the addresses Caddy listens on (\`netstat -ano\` or \`ss -ltn\`): the ports of the origins of
     the entries above, on the chosen addresses. Nothing should listen on port 2019 for this Caddy;
   - the root certificate a device has to trust for \`https\` origins:
     \`${data}/pki/authorities/local/root.crt\` (a certificate, fine to copy to the device), and how to
     trust it there (on iOS, install it as a profile, then turn it on under Settings > General >
     About > Certificate Trust Settings). The user can show it in the file manager at any time with
     **${REVEAL_COMMAND_TITLE}** or with \`/skill:${CADDY_SKILL_NAME} cert\`;
   - never to hand \`root.key\` or \`intermediate.key\` (in the same directory) to anyone or any
     device: whoever has them can impersonate any site to a device that trusts the root${
       options.platform === "win32"
         ? ";\n   - the first start may show a Windows firewall prompt for caddy.exe, which the user answers."
         : "."
     }

## Rules

- Never add Caddy's root certificate to this PC's trust store (no \`caddy trust\`); the wrapper's
  \`skip_install_trust\` keeps Caddy from doing it.
- When the Caddy directory is under a temporary directory, tell the user: it may be emptied, and
  Caddy then makes a new root certificate that every device has to trust again. Suggest moving it
  with \`pi.browserAccess.caddyDir\`.
- Never write or edit the generated Caddyfile; when it looks wrong, ask the user to run
  **Pi: Browser Access: Create Caddyfile**.
- Never use Caddy's admin API.
- Whoever can reach an origin and has a URL with a key can use the agent on this PC. Bind only to
  the addresses the user chose.
`;
}

export type EnsureCaddySkillResult = { ok: true; dir: string } | { ok: false; reason: string };

export interface EnsureCaddySkillOptions extends CaddySkillMdOptions {
  /** Directory that will hold `<CADDY_SKILL_NAME>/SKILL.md`. */
  readonly rootDir: string;
}

/**
 * Writes SKILL.md under `rootDir` when its content changed, through a temporary file and a rename
 * so a session reading it at the same moment never sees half a file.
 */
export function ensureCaddySkill(options: EnsureCaddySkillOptions): EnsureCaddySkillResult {
  const dir = path.join(options.rootDir, CADDY_SKILL_NAME);
  const file = path.join(dir, "SKILL.md");
  const content = renderCaddySkillMd(options);
  try {
    let current: string | undefined;
    try {
      current = readFileSync(file, "utf-8");
    } catch {
      current = undefined;
    }
    if (current !== content) {
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        writeFileSync(tmp, content, "utf-8");
        renameSync(tmp, file);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    return { ok: true, dir };
  } catch (err) {
    return { ok: false, reason: `cannot write ${file}: ${(err as Error).message}` };
  }
}
