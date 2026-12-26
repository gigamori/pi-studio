import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  CADDY_ROOT_CERTIFICATE_TOOL,
  CADDY_SKILL_DESCRIPTION,
  CADDY_SKILL_NAME,
  ensureCaddySkill,
  renderCaddySkillMd,
  type CaddySkillMdOptions,
} from "./skill-md.ts";

const agentDir = "C:\\Users\\me\\.pi\\agent";

function options(overrides: Partial<CaddySkillMdOptions> = {}): CaddySkillMdOptions {
  return {
    caddyDir: `${agentDir}\\caddy`,
    generatedFile: `${agentDir}\\caddy\\Caddyfile.generated`,
    authFile: `${agentDir}\\caddy\\restricted-auth.caddy`,
    power: {
      origins: ["https://10.8.0.4", "https://pc.example:8443"],
      portBase: 8101,
      portCount: 20,
    },
    restricted: { origins: ["https://10.8.0.4:8444"], portBase: 8201, portCount: 20 },
    platform: "win32",
    ...overrides,
  };
}

describe("the pi-studio-caddy SKILL.md", () => {
  it("starts with frontmatter that names the skill, with a description YAML reads as plain text", () => {
    const md = renderCaddySkillMd(options());

    expect(
      md.startsWith(
        `---\nname: ${CADDY_SKILL_NAME}\ndescription: ${CADDY_SKILL_DESCRIPTION}\n---\n`,
      ),
    ).toBe(true);
    expect(CADDY_SKILL_DESCRIPTION).not.toMatch(/: |#|^[\s'"[{>|*&!%@`]/);
  });

  it("triggers on a request for either entry, under the name Browser Access", () => {
    expect(CADDY_SKILL_DESCRIPTION).toContain("Browser Access");
    expect(CADDY_SKILL_DESCRIPTION).toContain("Power access");
    expect(CADDY_SKILL_DESCRIPTION).toContain("Restricted access");
    expect(CADDY_SKILL_DESCRIPTION).not.toContain("Open in Browser");
  });

  it("is chosen for a request for the root certificate, under the names it is called by", () => {
    expect(CADDY_SKILL_DESCRIPTION).toContain("root certificate");
    expect(CADDY_SKILL_DESCRIPTION).toContain("server certificate");
    expect(CADDY_SKILL_DESCRIPTION).toContain("argument cert");
  });

  it("has a cert part, before the Steps, that calls the tool and starts Caddy only on a yes", () => {
    const md = renderCaddySkillMd(options());
    const part = md.indexOf("## Only the root certificate (`cert`)");
    const steps = md.indexOf("## Steps");

    expect(part).toBeGreaterThan(-1);
    expect(part).toBeLessThan(steps);
    const text = md.slice(part, steps);
    expect(text).toContain(`Call the tool \`${CADDY_ROOT_CERTIFICATE_TOOL}\``);
    expect(text).toContain("none of the Steps");
    expect(text).toContain("Do not open the file manager with a command of your own");
    expect(text).toContain("Never start Caddy without their yes");
    expect(text).toContain("server certificate");
    expect(text).toContain("renews that one every");
  });

  it("tells the user how to show the root certificate again, in the report", () => {
    const md = renderCaddySkillMd(options());

    expect(md).toContain("**Pi: Browser Access: Reveal Caddy Root Certificate**");
    expect(md).toContain("`/skill:pi-studio-caddy cert`");
  });

  it("names the paths with forward slashes, and the settings the generated file was made from", () => {
    const md = renderCaddySkillMd(options());

    for (const name of [
      "Caddyfile.generated",
      "Caddyfile",
      "caddy.exe",
      "caddy.pid",
      "caddy.log",
      "data",
    ]) {
      expect(md).toContain(`\`C:/Users/me/.pi/agent/caddy/${name}\``);
    }
    expect(md).not.toContain("\\.pi\\");
    expect(md).toContain('import "C:/Users/me/.pi/agent/caddy/Caddyfile.generated"');
  });

  it("lists both entries with their origins and ranges, and the sign-in file of the members", () => {
    const md = renderCaddySkillMd(options());

    expect(md).toContain(
      "Power access (the admin's entry): origins `https://10.8.0.4`, `https://pc.example:8443` (`pi.browserAccess.power.origins`); ports 8101 to 8120 (`pi.browserAccess.power.portRange`)",
    );
    expect(md).toContain(
      "Restricted access (the members' entry): origins `https://10.8.0.4:8444` (`pi.browserAccess.restricted.origins`); ports 8201 to 8220 (`pi.browserAccess.restricted.portRange`)",
    );
    expect(md).toContain("`C:/Users/me/.pi/agent/caddy/restricted-auth.caddy`");
    expect(md).toContain("`pi_user` and `pi_workspaces`");
    expect(md).toContain("never from anything the client\nsends");
    expect(md).toContain("lets nobody in");
    expect(md).toContain("Never write\nor edit that file unless the user asks you to");
  });

  it("leaves out an entry without origins, and the sign-in file with the members' entry", () => {
    const powerOnly = renderCaddySkillMd(options({ restricted: undefined }));
    expect(powerOnly).toContain("Power access (the admin's entry)");
    expect(powerOnly).not.toContain("Restricted access (the members' entry)");
    expect(powerOnly).not.toContain("restricted-auth.caddy");
    expect(powerOnly).not.toContain("pi_workspaces");

    const emptyPower = renderCaddySkillMd(
      options({ power: { origins: [], portBase: 8101, portCount: 20 } }),
    );
    expect(emptyPower).not.toContain("Power access (the admin's entry)");
    expect(emptyPower).toContain("Restricted access (the members' entry)");
    expect(emptyPower).toContain("restricted-auth.caddy");
  });

  it("puts admin off first in the wrapper, with the other global options and the import", () => {
    const md = renderCaddySkillMd(options());

    const block = md.match(/\{\n((?:   \t[^\n]*\n|   \t\t[^\n]*\n|   \}\n)+)/);
    expect(block).not.toBeNull();
    const lines = block![1]!.split("\n").map((line) => line.trim());
    expect(lines[0]).toBe("admin off");
    expect(lines).toContain("persist_config off");
    expect(lines).toContain("default_bind <address>");
    expect(lines).toContain("skip_install_trust");
    expect(lines).toContain("auto_https disable_redirects");
    expect(md).toContain('storage file_system "C:/Users/me/.pi/agent/caddy/data"');
    expect(md).toContain('output file "C:/Users/me/.pi/agent/caddy/caddy.log"');
  });

  it("has default_bind take the IPs of both entries, 127.0.0.1 for localhost, and an adapter for names", () => {
    const md = renderCaddySkillMd(options());

    expect(md).toContain("the IP addresses of the origins of both entries");
    expect(md).toContain("When it is `localhost`, use `127.0.0.1`");
    expect(md).toContain("When it\n     is a host name, list this PC's network adapters");
    expect(md).toContain("`ipconfig`");
  });

  it("never uses the admin API, caddy reload or caddy stop", () => {
    const md = renderCaddySkillMd(options());

    expect(md).toContain("Never use Caddy's admin API");
    expect(md).not.toContain("127.0.0.1:2019");
    expect(md).not.toContain("curl");
    expect(md).not.toContain("/config/");
    expect(md.match(/2019/g)).toHaveLength(1);
    expect(md).not.toMatch(/caddy>?"? (reload|stop)\b/);
    expect(md).not.toContain('" reload');
    expect(md).not.toContain('" stop');
  });

  it("has Caddy owned by the pidfile PID alone, and keeps a taken port with its owner", () => {
    const md = renderCaddySkillMd(options());

    expect(md).toContain(
      "it is yours only when the PID in `C:/Users/me/.pi/agent/caddy/caddy.pid` is alive as Caddy",
    );
    expect(md).toContain("stale");
    expect(md).toContain("report the port and the process, and do not stop that\n     process");
  });

  it("starts with the pidfile and a redirected output, stops by PID, and restarts as stop then start", () => {
    const md = renderCaddySkillMd(options());

    expect(md).toContain(
      '`"<caddy>" start --config "C:/Users/me/.pi/agent/caddy/Caddyfile" --adapter caddyfile --pidfile "C:/Users/me/.pi/agent/caddy/caddy.pid" > "C:/Users/me/.pi/agent/caddy/start.out" 2>&1`',
    );
    expect(md).toContain('"Successfully started"');
    expect(md).toContain("stop the PID in `C:/Users/me/.pi/agent/caddy/caddy.pid` with");
    expect(md).toContain("`taskkill //T //F //PID <pid>`");
    expect(md).toContain("Validate (step 4), stop\n     the PID, then start again");
    expect(md).toContain("closes every connection through Caddy");
  });

  it("does not mention allowedPaths, whether the Caddy directory is inside the agent dir or not", () => {
    expect(renderCaddySkillMd(options())).not.toContain("allowedPaths");
    expect(renderCaddySkillMd(options({ caddyDir: "D:\\caddy" }))).not.toContain("allowedPaths");
    expect(renderCaddySkillMd(options({ caddyDir: "D:\\caddy" }))).not.toContain(
      "Workspace Sandbox",
    );
  });

  it("reports the ports, the root certificate, the keys to keep and the Windows firewall prompt", () => {
    const md = renderCaddySkillMd(options());

    expect(md).toContain("Nothing should listen on port 2019 for this Caddy");
    expect(md).toContain("C:/Users/me/.pi/agent/caddy/data/pki/authorities/local/root.crt");
    expect(md).toContain("never to hand `root.key` or `intermediate.key`");
    expect(md).toContain("Windows firewall prompt");
    expect(renderCaddySkillMd(options({ platform: "linux" }))).not.toContain("firewall");
  });

  it("asks for approval before fetching, and keeps the agent off the generated file and the trust store", () => {
    const md = renderCaddySkillMd(options());

    expect(md).toContain("ask the user before fetching anything");
    expect(md).toContain("Never write or edit the generated Caddyfile");
    expect(md).toContain("skip_install_trust");
    expect(md).toContain("Never stop Caddy, or any process, by name");
  });

  it("uses caddy and kill off Windows", () => {
    const md = renderCaddySkillMd(
      options({
        caddyDir: "/home/me/.pi/agent/caddy",
        generatedFile: "/home/me/.pi/agent/caddy/Caddyfile.generated",
        authFile: "/home/me/.pi/agent/caddy/restricted-auth.caddy",
        platform: "linux",
      }),
    );

    expect(md).toContain("`/home/me/.pi/agent/caddy/caddy`");
    expect(md).not.toContain("caddy.exe");
    expect(md).toContain("`kill <pid>`");
    expect(md).not.toContain("taskkill");
  });

  it("says what to do when the file tools are refused in the Caddy directory", () => {
    const md = renderCaddySkillMd(options({ caddyDir: "D:\\caddy" }));

    expect(md).toContain("If your file tools are refused in the Caddy directory");
    expect(md).toContain("so that they write it themselves");
  });
});

describe("placing the pi-studio-caddy SKILL.md", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "caddy-skill-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("writes it under the root, leaves it alone when nothing changed, and rewrites it when the setup changes", () => {
    const first = ensureCaddySkill({ ...options(), rootDir: root });
    expect(first).toEqual({ ok: true, dir: path.join(root, CADDY_SKILL_NAME) });
    const file = path.join(root, CADDY_SKILL_NAME, "SKILL.md");
    const before = fs.statSync(file).mtimeMs;

    ensureCaddySkill({ ...options(), rootDir: root });
    expect(fs.statSync(file).mtimeMs).toBe(before);

    ensureCaddySkill({
      ...options({ power: { origins: ["https://10.8.0.4"], portBase: 9001, portCount: 20 } }),
      rootDir: root,
    });
    expect(fs.readFileSync(file, "utf-8")).toContain("ports 9001 to 9020");
    expect(fs.readdirSync(path.join(root, CADDY_SKILL_NAME))).toEqual(["SKILL.md"]);
  });

  it("says why when it cannot write", () => {
    fs.writeFileSync(path.join(root, CADDY_SKILL_NAME), "a file where the directory should be");

    const result = ensureCaddySkill({ ...options(), rootDir: root });

    expect(result.ok).toBe(false);
  });
});
