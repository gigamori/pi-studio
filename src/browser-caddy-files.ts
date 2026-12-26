// browser-caddy-files.ts — where the Caddy for Browser Access lives, and the files pi-studio keeps
// there. The extension writes `Caddyfile.generated` (browser-caddyfile.ts) into the Caddy directory
// whenever the settings it copies change, and puts the admin's authentication file
// `restricted-auth.caddy` there only while it is missing. The bundled pi-studio-caddy skill
// (caddy-skill/) has the agent fetch, configure, start and stop Caddy around them. The agent never
// writes the generated file: its routes keep the keys and the front secret away from other programs.
//
// The generated file holds the front secret, so it is written owner-only (0600) on POSIX. Its first
// line records who wrote it: a fingerprint of what it was made from, the editor and the user
// settings file. VS Code and VSCodium share the Caddy directory but not their user settings, so a
// window does not write over a file that another editor or profile made from other settings, unless
// the user asks for it (Create Caddyfile).

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { CADDY_DIR_SETTING } from "./browser-access-config.ts";

/** The setting that moves the Caddy directory away from `<agentDir>/caddy`. */
export { CADDY_DIR_SETTING };

/** The file the extension writes in the Caddy directory. */
export const GENERATED_CADDYFILE_NAME = "Caddyfile.generated";

/** The admin's authentication file of the members' entry, in the Caddy directory. */
export const RESTRICTED_AUTH_FILE_NAME = "restricted-auth.caddy";

/** Who wrote the generated Caddyfile, recorded in its first line. */
export interface CaddyfileWriter {
  /** A fingerprint of what the file was made from (inputsFingerprint). */
  readonly inputs: string;
  /** The editor's name, such as "Visual Studio Code" or "VSCodium". */
  readonly editor: string;
  /** The user settings file of the profile that wrote it. */
  readonly settingsFile: string;
}

const WRITER_PREFIX = "# pi-studio-writer: ";

/** A fingerprint of the generator's inputs; the same inputs give the same text. */
export function inputsFingerprint(inputs: unknown): string {
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}

/** The record in the first line of `content`, or undefined when it has none. */
export function readCaddyfileWriter(content: string): CaddyfileWriter | undefined {
  const first = content.split(/\r?\n/, 1)[0] ?? "";
  if (!first.startsWith(WRITER_PREFIX)) return undefined;
  try {
    const parsed = JSON.parse(first.slice(WRITER_PREFIX.length)) as Record<string, unknown>;
    const { inputs, editor, settingsFile } = parsed;
    if (typeof inputs !== "string" || typeof editor !== "string") return undefined;
    if (typeof settingsFile !== "string") return undefined;
    return { inputs, editor, settingsFile };
  } catch {
    return undefined;
  }
}

/** `content` without its record line. */
function withoutWriter(content: string): string {
  if (!content.startsWith(WRITER_PREFIX)) return content;
  const end = content.indexOf("\n");
  return end === -1 ? "" : content.slice(end + 1);
}

/** The file's text: the record line, then `body`. */
export function withCaddyfileWriter(body: string, writer: CaddyfileWriter): string {
  return `${WRITER_PREFIX}${JSON.stringify(writer)}\n${body}`;
}

/**
 * The Caddy directory: `<agentDir>/caddy` when the setting is empty, else the setting with a
 * leading `~` read as the home directory. A relative path is refused: it would depend on the
 * process's working directory.
 */
export function resolveCaddyDir(
  raw: unknown,
  agentDir: string,
  home: string = homedir(),
): { readonly dir: string } | { readonly error: string } {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text === "") return { dir: path.join(agentDir, "caddy") };
  const expanded =
    text === "~" || text.startsWith("~/") || text.startsWith("~\\")
      ? path.join(home, text.slice(1))
      : text;
  if (!path.isAbsolute(expanded)) {
    return {
      error: `"${CADDY_DIR_SETTING}" must be an absolute path (or start with ~): ${text}`,
    };
  }
  return { dir: path.normalize(expanded) };
}

/**
 * Where Caddy keeps the root certificate of its own CA (`tls internal`), below the `data` directory
 * the skill's wrapper Caddyfile gives it as `storage file_system`. Caddy makes it when it first
 * starts with an https origin. The directory also holds `root.key` and `intermediate.key`.
 */
export const ROOT_CERTIFICATE_RELATIVE_PATH = path.join(
  "data",
  "pki",
  "authorities",
  "local",
  "root.crt",
);

export type RootCertificateLocation =
  /** The certificate is there, a regular file. */
  | { readonly kind: "found"; readonly file: string }
  /** Nothing is at the place Caddy would have put it. */
  | { readonly kind: "missing"; readonly file: string }
  | { readonly kind: "failed"; readonly file: string; readonly reason: string };

/**
 * Look for Caddy's root certificate under the Caddy directory `dir`. Only the one place is looked
 * at, and the file is not read.
 */
export function locateRootCertificate(dir: string): RootCertificateLocation {
  const file = path.join(dir, ROOT_CERTIFICATE_RELATIVE_PATH);
  try {
    if (statSync(file).isFile()) return { kind: "found", file };
    return { kind: "failed", file, reason: "it is not a regular file" };
  } catch (err) {
    // ENOTDIR: a parent is a file (Windows reports that as ENOENT), so Caddy has made nothing there.
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing", file };
    return { kind: "failed", file, reason: (err as Error).message };
  }
}

/**
 * What to tell the person who now sees the root certificate in the file manager. The folder also
 * holds `root.key` and `intermediate.key`, which are shown beside it, so the words about them stay.
 */
export const ROOT_CERTIFICATE_USE_NOTE =
  "Put only root.crt on a device (on iOS, install it as a profile, then turn it on under Settings > General > About > Certificate Trust Settings). Never hand root.key or intermediate.key, in the same folder, to anyone or any device: whoever has them can impersonate any site to a device that trusts the root.";

/** Why there is no root certificate to show yet, and where it appears. */
export function rootCertificateMissingText(file: string): string {
  return `${file} does not exist yet: Caddy makes it when it first starts with an https origin. If your own Caddyfile uses another storage, the certificate is under that storage at pki/authorities/local/root.crt.`;
}

export type GeneratedCaddyfileWrite =
  | { readonly kind: "created"; readonly file: string }
  | { readonly kind: "updated"; readonly file: string }
  | { readonly kind: "unchanged"; readonly file: string }
  /** Not written: another editor or profile made the file there from other settings. */
  | { readonly kind: "held"; readonly file: string; readonly writer: CaddyfileWriter }
  | { readonly kind: "failed"; readonly file: string; readonly reason: string };

/**
 * Write `body` with the record of `writer` as the generated Caddyfile under `dir` when the body
 * differs from what is there, through an owner-only temporary file and a rename, so a Caddy reading
 * it at the same moment never sees half a file. Unless `force`, a file whose record says another
 * editor or settings file wrote it from other inputs is left as it is ("held").
 */
export function writeGeneratedCaddyfile(
  dir: string,
  body: string,
  writer: CaddyfileWriter,
  options: { readonly force?: boolean } = {},
): GeneratedCaddyfileWrite {
  const file = path.join(dir, GENERATED_CADDYFILE_NAME);
  try {
    const existed = existsSync(file);
    if (existed) {
      const current = readFileSync(file, "utf-8");
      if (withoutWriter(current) === body) return { kind: "unchanged", file };
      const other = readCaddyfileWriter(current);
      if (
        !options.force &&
        other !== undefined &&
        other.inputs !== writer.inputs &&
        (other.editor !== writer.editor || other.settingsFile !== writer.settingsFile)
      ) {
        return { kind: "held", file, writer: other };
      }
    }
    mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      rmSync(tmp, { force: true });
      writeFileSync(tmp, withCaddyfileWriter(body, writer), { encoding: "utf-8", mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
    return { kind: existed ? "updated" : "created", file };
  } catch (err) {
    return { kind: "failed", file, reason: (err as Error).message };
  }
}

export type AuthFilePlacement =
  | { readonly kind: "created"; readonly file: string }
  | { readonly kind: "exists"; readonly file: string }
  | { readonly kind: "failed"; readonly file: string; readonly reason: string };

/**
 * Put `template` as the admin's authentication file under `dir` only while there is none
 * (exclusively, owner-only on POSIX). A file that is there, empty or not, is never written.
 */
export function ensureAuthFile(dir: string, template: string): AuthFilePlacement {
  const file = path.join(dir, RESTRICTED_AUTH_FILE_NAME);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, template, { encoding: "utf-8", mode: 0o600, flag: "wx" });
    return { kind: "created", file };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return { kind: "exists", file };
    return { kind: "failed", file, reason: (err as Error).message };
  }
}
