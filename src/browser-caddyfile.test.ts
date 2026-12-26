import { describe, expect, it } from "vitest";
import {
  HIDDEN_FRONT_SECRET,
  authFileTemplate,
  buildCaddyfile,
  hideFrontSecret,
  type CaddyEntry,
  type CaddyRestrictedEntry,
} from "./browser-caddyfile.ts";

const ADMIN_IDENTITY = "pi-studio-open-in-browser";
const MEMBERS_IDENTITY = "pi-studio-restricted-access";
const SECRET = "front-secret-0123456789abcdefghij";
const DROPPED = ["X-Pi-Front", "X-Pi-User", "X-Pi-Workspaces"];

const POWER: CaddyEntry = { origins: ["https://pc.example:8443"], portBase: 8101, portCount: 3 };
const RESTRICTED: CaddyRestrictedEntry = {
  origins: ["https://pc.example:8444"],
  portBase: 8201,
  portCount: 2,
  frontSecret: SECRET,
  frontSecretFile: "/home/user/.pi/agent/web-host/front-secret",
  authFile: "/home/user/.pi/agent/caddy/restricted-auth.caddy",
};

const ADMIN = { base: 8101, count: 3, identity: ADMIN_IDENTITY };
const MEMBERS = { base: 8201, count: 2, identity: MEMBERS_IDENTITY };

interface Expectation {
  base: number;
  count: number;
  identity: string;
}

function sitesOf(text: string): { origin: string; body: string }[] {
  return [...text.matchAll(/^(https?:\/\/\S+) \{\n([\s\S]*?)^\}$/gm)].map((m) => ({
    origin: m[1]!,
    body: m[2]!,
  }));
}

function siteOf(text: string, origin: string): string {
  const site = sitesOf(text).find((s) => s.origin === origin);
  if (!site) throw new Error(`no site for ${origin}`);
  return site.body;
}

function headOf(text: string): string {
  const first = text.search(/^https?:\/\/\S+ \{$/m);
  return first === -1 ? text : text.slice(0, first);
}

function routeBlocksOf(site: string): { port: number; block: string }[] {
  return [...site.matchAll(/^(\t+)handle \/p\/(\d+)\/\* \{\n([\s\S]*?)^\1\}$/gm)].map((m) => ({
    port: Number(m[2]),
    block: m[3]!,
  }));
}

function entryOf(site: string): { paths: string[]; block: string | undefined } {
  const matcher = /^\t+@entry path (.+)$/m.exec(site);
  const block = /^(\t+)handle @entry \{\n([\s\S]*?)^\1\}$/m.exec(site);
  return { paths: matcher ? matcher[1]!.split(" ") : [], block: block?.[2] };
}

function healthProblems(block: string, identity: string, label: string): string[] {
  const problems: string[] = [];
  if (!/^\s*health_uri \/\.pi-studio$/m.test(block)) {
    problems.push(`${label}: no health_uri /.pi-studio`);
  }
  if (!block.includes(`health_body ^${identity}$`)) {
    problems.push(`${label}: no health_body for ${identity}`);
  }
  if (!block.includes("Host {http.reverse_proxy.active.target_upstream}")) {
    problems.push(`${label}: no Host header for the check`);
  }
  if (!/^\s*lb_try_duration 5s$/m.test(block)) problems.push(`${label}: no lb_try_duration`);
  return problems;
}

function problemsOf(site: string, want: Expectation): string[] {
  const problems: string[] = [];
  const routes = routeBlocksOf(site);
  const ports = routes.map((r) => r.port);
  for (let port = want.base; port < want.base + want.count; port++) {
    if (!ports.includes(port)) problems.push(`no route for ${port}`);
  }
  for (const { port, block } of routes) {
    if (port < want.base || port >= want.base + want.count) {
      problems.push(`route outside the range: ${port}`);
    }
    const upstreams = [...block.matchAll(/^\s*reverse_proxy (\S+)/gm)].map((m) => m[1]!);
    if (upstreams.join(" ") !== `127.0.0.1:${port}`) {
      problems.push(`/p/${port}/ goes to ${upstreams.join(" ")}`);
    }
    problems.push(...healthProblems(block, want.identity, `/p/${port}/`));
  }
  for (const m of site.matchAll(/reverse_proxy ([^{\n]+)/g)) {
    for (const upstream of m[1]!.trim().split(/\s+/)) {
      if (!/^127\.0\.0\.1:\d+$/.test(upstream)) {
        problems.push(`an upstream taken from the request: ${upstream}`);
      }
    }
  }
  const { block: entry } = entryOf(site);
  if (entry === undefined) {
    problems.push("no entry level route");
  } else {
    const listed = /^\s*reverse_proxy ([^{\n]+?)\s*\{?$/m.exec(entry)?.[1]?.split(/\s+/) ?? [];
    const expected = Array.from({ length: want.count }, (_, i) => `127.0.0.1:${want.base + i}`);
    if (listed.join(" ") !== expected.join(" ")) {
      problems.push(`the entry level goes to ${listed.join(" ")}`);
    }
    if (!/^\s*lb_policy first$/m.test(entry)) problems.push("entry: no lb_policy first");
    problems.push(...healthProblems(entry, want.identity, "entry"));
  }
  if (!/^\t+handle \{\n\t+respond 404\n\t+\}$/m.test(site)) problems.push("no 404 for the rest");
  return problems;
}

describe("the check of a site", () => {
  const bare = (routes: [number, number][]) =>
    routes
      .map(
        ([path, upstream]) =>
          `\thandle /p/${path}/* {\n\t\treverse_proxy 127.0.0.1:${upstream}\n\t}`,
      )
      .join("\n");
  const entry = (upstreams: string) =>
    `\n\t@entry path /\n\thandle @entry {\n\t\treverse_proxy ${upstreams}\n\t}\n`;
  const same = (ports: number[]): [number, number][] => ports.map((p) => [p, p]);

  it("finds an upstream taken from the path of the request", () => {
    const handWritten = [
      "\t@port path_regexp port ^/p/(\\d+)/",
      "\thandle @port {",
      "\t\treverse_proxy 127.0.0.1:{re.port.1}",
      "\t}",
    ].join("\n");

    const problems = problemsOf(handWritten, ADMIN);

    expect(problems.some((p) => p.startsWith("an upstream taken from the request"))).toBe(true);
  });

  it("finds a route and the entry level that are not behind the health check", () => {
    const text =
      bare(same([8101, 8102, 8103])) + entry("127.0.0.1:8101 127.0.0.1:8102 127.0.0.1:8103");

    const problems = problemsOf(text, ADMIN);

    expect(problems).toContain("/p/8101/: no health_uri /.pi-studio");
    expect(problems).toContain(`entry: no health_body for ${ADMIN_IDENTITY}`);
    expect(problems).toContain("entry: no lb_policy first");
  });

  it("finds a route that goes to another port, a missing route, a route outside the range and a short entry level", () => {
    const text =
      bare([
        [8101, 8102],
        [8102, 8102],
        [8104, 8104],
      ]) + entry("127.0.0.1:8101");

    const problems = problemsOf(text, ADMIN);

    expect(problems).toContain("/p/8101/ goes to 127.0.0.1:8102");
    expect(problems).toContain("no route for 8103");
    expect(problems).toContain("route outside the range: 8104");
    expect(problems).toContain("the entry level goes to 127.0.0.1:8101");
  });
});

describe("buildCaddyfile", () => {
  const text = buildCaddyfile({ power: POWER, restricted: RESTRICTED });
  const admin = siteOf(text, POWER.origins[0]!);
  const members = siteOf(text, RESTRICTED.origins[0]!);
  const memberRoutes = [
    ...routeBlocksOf(members).map((r) => r.block),
    entryOf(members).block ?? "",
  ];

  describe("the routes", () => {
    it("send every port of the admin's range to itself, behind the check of a window's chat server", () => {
      expect(problemsOf(admin, ADMIN)).toEqual([]);
      expect(admin).not.toContain(MEMBERS_IDENTITY);
      for (const port of [8100, 8104, 8201]) {
        expect(admin, `a route for ${port}`).not.toContain(`/p/${port}/`);
      }
    });

    it("send every port of the members' range to itself, behind the check of a Restricted access server", () => {
      expect(problemsOf(members, MEMBERS)).toEqual([]);
      expect(members).not.toContain(ADMIN_IDENTITY);
      for (const port of [8200, 8203, 8101]) {
        expect(members, `a route for ${port}`).not.toContain(`/p/${port}/`);
      }
    });

    it("give the admin's entry level the sign-in API next to the page, the icon and the identity path", () => {
      expect(entryOf(admin).paths).toEqual(
        expect.arrayContaining(["/", "/favicon.ico", "/.pi-studio", "/.pi-studio/api/*"]),
      );
    });

    it("give the members' entry level the page and the identity path only", () => {
      expect(entryOf(members).paths).toEqual(["/", "/.pi-studio"]);
    });

    it("take no upstream from the request", () => {
      const upstreams = [...text.matchAll(/reverse_proxy ([^{\n]+)/g)].flatMap((m) =>
        m[1]!.trim().split(/\s+/),
      );

      expect(upstreams.length).toBeGreaterThan(0);
      for (const upstream of upstreams) {
        expect(upstream, "an upstream that is not a fixed local port").toMatch(
          /^127\.0\.0\.1:\d+$/,
        );
      }
      expect(text).not.toMatch(/path_regexp|\{re\.|\{http\.request\./);
    });
  });

  describe("the sites", () => {
    it("are one per origin, with Caddy's own certificate for https only", () => {
      const many = buildCaddyfile({
        power: { ...POWER, origins: ["https://10.8.0.4:8443", "http://pc.example:8080"] },
        restricted: {
          ...RESTRICTED,
          origins: ["https://pc.example:8444", "http://127.0.0.1:8445"],
        },
      });

      const sites = sitesOf(many);

      expect(sites.map((s) => s.origin)).toEqual([
        "https://10.8.0.4:8443",
        "http://pc.example:8080",
        "https://pc.example:8444",
        "http://127.0.0.1:8445",
      ]);
      for (const { origin, body } of sites) {
        if (origin.startsWith("https:")) expect(body, origin).toMatch(/^\ttls internal$/m);
        else expect(body, origin).not.toContain("tls internal");
      }
      expect(many.match(/^\ttls internal$/gm)).toHaveLength(2);
      for (const site of sites.slice(0, 2)) expect(problemsOf(site.body, ADMIN)).toEqual([]);
      for (const site of sites.slice(2)) expect(problemsOf(site.body, MEMBERS)).toEqual([]);
    });

    it.each([
      ["admin's", POWER.origins[0]!],
      ["members'", RESTRICTED.origins[0]!],
    ])(
      "drop what a client sent under the names the chat servers trust, before any route, in the %s site",
      (_label, origin) => {
        const site = siteOf(text, origin);
        const firstRoute = site.indexOf("handle /p/");
        expect(firstRoute).toBeGreaterThan(0);
        for (const name of DROPPED) {
          const at = site.indexOf(`request_header -${name}\n`);
          expect(at, `${name} is dropped`).toBeGreaterThanOrEqual(0);
          expect(at, `${name} is dropped before the routes`).toBeLessThan(firstRoute);
        }
      },
    );

    it("run the members' site in one route block: the drops, then the import, then the 403 guards, then the routes", () => {
      const at = (needle: string): number => {
        const index = members.indexOf(needle);
        expect(index, `${needle} in the members' site`).toBeGreaterThanOrEqual(0);
        return index;
      };
      const opening = at("\troute {");
      const drops = DROPPED.map((name) => at(`request_header -${name}\n`));
      const importAt = at("import ");
      const guards = [
        at('@anonymous vars pi_user ""'),
        at("respond @anonymous 403"),
        at('@unauthorized vars pi_workspaces ""'),
        at("respond @unauthorized 403"),
      ];
      const firstRoute = at("handle /p/");

      expect(opening).toBeLessThan(Math.min(...drops));
      expect(Math.max(...drops)).toBeLessThan(importAt);
      expect(importAt).toBeLessThan(Math.min(...guards));
      expect(Math.max(...guards)).toBeLessThan(firstRoute);
      expect(members.match(/^\s*import /gm)).toHaveLength(1);
    });

    it("give the admin's site no import and no guard", () => {
      expect(admin).not.toMatch(/^\s*import\b/m);
      expect(admin).not.toContain("respond @");
    });
  });

  describe("the front secret and the member", () => {
    it("hold the front secret only in the members' routes, once in each", () => {
      expect(memberRoutes).toHaveLength(RESTRICTED.portCount + 1);
      for (const block of memberRoutes) {
        expect(block.match(/header_up X-Pi-Front /g)).toHaveLength(1);
        expect(block).toContain(`header_up X-Pi-Front "${SECRET}"`);
      }
      expect(members.split(SECRET).length - 1).toBe(memberRoutes.length);
      expect(text.split(SECRET).length - 1).toBe(memberRoutes.length);
      expect(admin).not.toContain(SECRET);
      expect(admin).not.toMatch(/header_up/);
    });

    it("forward the member from the variables the authentication file sets, never from the request", () => {
      for (const block of memberRoutes) {
        expect(block).toContain("header_up X-Pi-User {vars.pi_user}");
        expect(block).toContain("header_up X-Pi-Workspaces {vars.pi_workspaces}");
      }
      expect(members).not.toMatch(/header_up X-Pi-(User|Workspaces) (?!\{vars\.)/);
    });
  });

  describe("the import of the authentication file", () => {
    it("is a glob with a ? for the last character, so a missing file imports nothing", () => {
      expect(members).toContain('import "/home/user/.pi/agent/caddy/restricted-auth.cadd?"');
      expect(members).not.toContain('restricted-auth.caddy"');
    });

    it.each([
      [
        "a Windows path, with forward slashes",
        "C:\\Users\\me\\caddy\\restricted-auth.caddy",
        'import "C:/Users/me/caddy/restricted-auth.cadd?"',
      ],
      [
        "a path with brackets, as it is",
        "/srv/[a]/restricted-auth.caddy",
        'import "/srv/[a]/restricted-auth.caddy"',
      ],
      [
        "a path with a star, as it is",
        "/srv/*/restricted-auth.caddy",
        'import "/srv/*/restricted-auth.caddy"',
      ],
      [
        "a path with a question mark, as it is",
        "/srv/a?b/restricted-auth.caddy",
        'import "/srv/a?b/restricted-auth.caddy"',
      ],
    ])("reads %s", (_label, authFile, expected) => {
      const custom = buildCaddyfile({
        power: undefined,
        restricted: { ...RESTRICTED, authFile },
      });

      expect(siteOf(custom, RESTRICTED.origins[0]!)).toContain(expected);
    });
  });

  describe("an entry that is undefined", () => {
    it("has no site, and the other entry's site is the same", () => {
      const adminOnly = buildCaddyfile({ power: POWER, restricted: undefined });
      const membersOnly = buildCaddyfile({ power: undefined, restricted: RESTRICTED });

      expect(sitesOf(adminOnly).map((s) => s.origin)).toEqual(POWER.origins);
      expect(sitesOf(membersOnly).map((s) => s.origin)).toEqual(RESTRICTED.origins);
      expect(siteOf(adminOnly, POWER.origins[0]!)).toBe(admin);
      expect(siteOf(membersOnly, RESTRICTED.origins[0]!)).toBe(members);
      expect(adminOnly).not.toContain(SECRET);
      expect(adminOnly).not.toMatch(/header_up|^\s*import /m);
      expect(membersOnly).not.toContain("/p/8101/");
    });

    it("leaves a head and no site when both are undefined", () => {
      const none = buildCaddyfile({ power: undefined, restricted: undefined });

      expect(sitesOf(none)).toEqual([]);
      expect(none).toContain("pi.browserAccess.power.origins = (none)");
      expect(none).toContain("pi.browserAccess.restricted.origins = (none)");
    });
  });

  describe("the head", () => {
    const head = headOf(text);

    it("names the settings it copied and the files it points at", () => {
      expect(head).toContain("pi.browserAccess.power.origins = https://pc.example:8443");
      expect(head).toContain("pi.browserAccess.power.portRange = 8101-8103");
      expect(head).toContain("pi.browserAccess.restricted.origins = https://pc.example:8444");
      expect(head).toContain("pi.browserAccess.restricted.portRange = 8201-8202");
      expect(head).toContain(RESTRICTED.frontSecretFile);
      expect(head).toContain(RESTRICTED.authFile);
      expect(head).toContain("pi-studio writes it again as Caddyfile.generated");
      expect(head).toContain("restart it");
    });

    it("names the front secret file with forward slashes and never holds the value", () => {
      const windows = buildCaddyfile({
        power: POWER,
        restricted: { ...RESTRICTED, frontSecretFile: "C:\\agent\\web-host\\front-secret" },
      });

      expect(headOf(windows)).toContain("C:/agent/web-host/front-secret");
      expect(head).not.toContain(SECRET);
      expect(text).toContain(SECRET);
    });

    it("sets neither bind nor an authentication of its own", () => {
      expect(text).not.toMatch(/^\s*(bind|basic_auth)\b/m);
    });
  });
});

describe("hideFrontSecret", () => {
  const text = buildCaddyfile({ power: POWER, restricted: RESTRICTED });

  it("leaves a copy without the secret, with a mark in each place it was", () => {
    const hidden = hideFrontSecret(text, SECRET);

    expect(hidden).not.toContain(SECRET);
    expect(hidden.split(HIDDEN_FRONT_SECRET).length - 1).toBe(RESTRICTED.portCount + 1);
    expect(hidden.replaceAll(HIDDEN_FRONT_SECRET, SECRET)).toBe(text);
    expect(headOf(hidden)).toBe(headOf(text));
  });

  it.each([undefined, ""])("returns the text as it is for the secret %j", (secret) => {
    expect(hideFrontSecret(text, secret)).toBe(text);
  });
});

describe("authFileTemplate", () => {
  const template = authFileTemplate();

  it("has comments only, so it sets neither variable and lets nobody in", () => {
    const live = template
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));

    expect(live).toEqual([]);
    expect(template).not.toMatch(/^\s*vars\b/m);
  });

  it("documents the two variables the members' site needs, and shows how to set them", () => {
    expect(template).toContain("pi_user");
    expect(template).toContain("pi_workspaces");
    expect(template).toContain("# vars pi_user {http.auth.user.id}");
    expect(template).toContain("# basic_auth {");
  });
});
