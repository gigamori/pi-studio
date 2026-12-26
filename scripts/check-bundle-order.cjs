/**
 * Post-build guard for 罠 5 (docs/dev/architecture.md): the `VIRTUAL_MODULES` literal in
 * dist/extension.cjs must not be evaluated before the namespace objects it holds exist.
 *
 * pi's extension loader hands `VIRTUAL_MODULES` to jiti as `virtualModules`, so a user
 * extension's `import { x } from "@earendil-works/pi-coding-agent"` reads the value the literal
 * captured. Each value is a namespace object the bundle declares as
 * `var <id> = /* @__PURE__ *\/ __exportAll({...})`. A `var` is hoisted, so if the literal runs
 * before that statement, it captures `undefined` and the extension fails only when a tool runs
 * (`Cannot read properties of undefined`). Nothing else at build or package time sees this.
 *
 * The literal is safe in two shapes, and this script accepts only those:
 *   - top-level: the assignment is a top-level statement, and every value's declaration comes
 *     earlier in the file (top-level statements run in file order);
 *   - lazy: the assignment sits inside a `var init_<name> = __esmMin(...)` wrapper, and
 *     `init_<name>()` is only ever called from a `Promise.resolve().then(...)` callback, which
 *     runs after the whole bundle has been evaluated.
 * Every value must be declared at the top level as `var <id> = /* @__PURE__ *\/ __exportAll(`.
 * Any other shape (no literal, two literals, a value that is not a plain identifier, a wrapper
 * of another kind, an eager call of the wrapper) fails the build: the check cannot prove the
 * order, so it does not pass it.
 *
 * Usage: node scripts/check-bundle-order.cjs [bundle]   (default dist/extension.cjs)
 */
const fs = require("fs");
const path = require("path");

const ASSIGNMENT = /^([ \t]*)(?:(?:var|let|const) )?VIRTUAL_MODULES = \{/gm;
const LAZY_WRAPPER = /^var (init_[\w$]+) = (?:\/\* @__PURE__ \*\/ )?__esmMin\(/gm;
const DEFERRED_CALL = (name) =>
  new RegExp(`Promise\\.resolve\\(\\)\\.then\\(\\(\\) => \\(${escape(name)}\\(\\), `, "g");

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The text between the `{` at `open` and its matching `}` (strings and comments are not expected in the literal). */
function objectBody(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error("[check-bundle-order] VIRTUAL_MODULES literal is not closed");
}

/** The identifiers the literal maps its keys to. Throws on a value that is not a plain identifier. */
function literalValues(body) {
  const values = [];
  for (const raw of body.split(/,\s*\n/)) {
    const entry = raw.trim().replace(/,$/, "");
    if (entry === "") continue;
    const match = /^(?:"[^"]+"|'[^']+'|[\w$]+)\s*:\s*([\w$]+)$/.exec(entry);
    if (!match) {
      throw new Error(`[check-bundle-order] unexpected VIRTUAL_MODULES entry: ${entry}`);
    }
    values.push(match[1]);
  }
  if (values.length === 0) {
    throw new Error("[check-bundle-order] VIRTUAL_MODULES literal has no entries");
  }
  return [...new Set(values)];
}

/** The `__esmMin` wrapper whose body holds `offset`, or undefined when `offset` is at the top level. */
function enclosingLazyWrapper(source, offset) {
  let found;
  for (const match of source.matchAll(LAZY_WRAPPER)) {
    if (match.index > offset) break;
    found = match;
  }
  if (!found) return undefined;
  // The wrapper closes with `}));` at column 0. If one comes between the wrapper and the offset,
  // the offset is outside it.
  const between = source.slice(found.index, offset);
  if (/^\}\)\);?$/m.test(between)) return undefined;
  return { name: found[1], index: found.index };
}

/**
 * Checks the bundle source. Returns a description of the shape it proved safe; throws with the
 * reason when the order cannot be proved.
 */
function checkBundleOrder(source) {
  const assignments = [...source.matchAll(ASSIGNMENT)];
  if (assignments.length !== 1) {
    throw new Error(
      `[check-bundle-order] expected exactly one VIRTUAL_MODULES assignment, found ${assignments.length}`,
    );
  }
  const assignment = assignments[0];
  const open = assignment.index + assignment[0].length - 1;
  const values = literalValues(objectBody(source, open));

  const late = [];
  for (const id of values) {
    const declaration = new RegExp(
      `^var ${escape(id)} = (?:/\\* @__PURE__ \\*/ )?__exportAll\\(`,
      "gm",
    );
    const declarations = [...source.matchAll(declaration)];
    if (declarations.length !== 1) {
      throw new Error(
        `[check-bundle-order] expected exactly one top-level \`var ${id} = __exportAll(\` declaration, found ${declarations.length}`,
      );
    }
    if (declarations[0].index > assignment.index) {
      late.push(id);
    }
  }

  const indent = assignment[1];
  if (indent === "") {
    if (late.length > 0) {
      throw new Error(
        `[check-bundle-order] the top-level VIRTUAL_MODULES literal runs before ${late.join(", ")} ${late.length === 1 ? "is" : "are"} declared: those entries would be undefined (罠 5)`,
      );
    }
    return { shape: "top-level", values: values.length, declaredLater: 0 };
  }

  const wrapper = enclosingLazyWrapper(source, assignment.index);
  if (!wrapper) {
    throw new Error(
      "[check-bundle-order] VIRTUAL_MODULES is assigned inside a block that is not an __esmMin wrapper; the evaluation order cannot be proved",
    );
  }
  const calls = source.match(new RegExp(`\\b${escape(wrapper.name)}\\(\\)`, "g"))?.length ?? 0;
  const deferred = source.match(DEFERRED_CALL(wrapper.name))?.length ?? 0;
  if (calls === 0) {
    throw new Error(`[check-bundle-order] ${wrapper.name} is never called`);
  }
  if (calls !== deferred) {
    throw new Error(
      `[check-bundle-order] ${wrapper.name} has ${calls - deferred} call(s) outside a Promise.resolve().then(...) callback; the VIRTUAL_MODULES literal may run before ${late.length > 0 ? late.join(", ") : "its values"} ${late.length === 1 ? "is" : "are"} declared (罠 5)`,
    );
  }
  return {
    shape: "lazy",
    wrapper: wrapper.name,
    values: values.length,
    declaredLater: late.length,
  };
}

if (require.main === module) {
  const bundle = path.resolve(
    process.argv[2] ?? path.join(__dirname, "..", "dist", "extension.cjs"),
  );
  let result;
  try {
    result = checkBundleOrder(fs.readFileSync(bundle, "utf8"));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  const detail =
    result.shape === "lazy"
      ? `inside ${result.wrapper}, called only from a deferred callback (${result.declaredLater} of ${result.values} values declared later in the file)`
      : `at the top level after all ${result.values} value declarations`;
  console.log(`[check-bundle-order] OK: VIRTUAL_MODULES is evaluated ${detail}`);
}

module.exports = { checkBundleOrder };
