import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const { checkBundleOrder } = createRequire(import.meta.url)(
  "../scripts/check-bundle-order.cjs",
) as {
  checkBundleOrder(source: string): {
    shape: string;
    wrapper?: string;
    values: number;
    declaredLater: number;
  };
};

const declare = (id: string) => `var ${id} = /* @__PURE__ */ __exportAll({ x: () => x });`;

const literal = (indent: string) =>
  [
    `${indent}VIRTUAL_MODULES = {`,
    `${indent}\ttypebox: build_exports,`,
    `${indent}\t"@earendil-works/pi-coding-agent": dist_exports,`,
    `${indent}\t"@mariozechner/pi-coding-agent": dist_exports`,
    `${indent}};`,
  ].join("\n");

const lazyWrapper = [
  "var virtual_modules_exports = /* @__PURE__ */ __exportAll({ VIRTUAL_MODULES: () => VIRTUAL_MODULES });",
  "var VIRTUAL_MODULES;",
  "var init_virtual_modules = __esmMin((() => {",
  "\tinit_dist();",
  literal("\t"),
  "}));",
].join("\n");

const deferredCall =
  "function getVirtualModules() {\n\tvirtualModulesPromise ??= Promise.resolve().then(() => (init_virtual_modules(), virtual_modules_exports)).then((module) => module.VIRTUAL_MODULES);\n\treturn virtualModulesPromise;\n}";

describe("checkBundleOrder", () => {
  it("accepts the lazy literal that only a deferred callback evaluates, even before a declaration", () => {
    const bundle = [
      declare("build_exports"),
      lazyWrapper,
      deferredCall,
      declare("dist_exports"),
    ].join("\n");
    expect(
      checkBundleOrder(bundle),
      "a value declared later is safe when the wrapper only runs after the whole bundle has been evaluated",
    ).toEqual({ shape: "lazy", wrapper: "init_virtual_modules", values: 2, declaredLater: 1 });
  });

  it("accepts a top-level literal that comes after every declaration", () => {
    const bundle = [
      declare("build_exports"),
      declare("dist_exports"),
      literal("").replace("VIRTUAL_MODULES = {", "const VIRTUAL_MODULES = {"),
    ].join("\n");
    expect(checkBundleOrder(bundle)).toEqual({ shape: "top-level", values: 2, declaredLater: 0 });
  });

  it("rejects a top-level literal that runs before a value is declared", () => {
    const bundle = [
      declare("build_exports"),
      literal("").replace("VIRTUAL_MODULES = {", "const VIRTUAL_MODULES = {"),
      declare("dist_exports"),
    ].join("\n");
    expect(() => checkBundleOrder(bundle)).toThrow(
      "runs before dist_exports is declared: those entries would be undefined",
    );
  });

  it("rejects a lazy literal whose wrapper is also called eagerly", () => {
    const bundle = [
      declare("build_exports"),
      lazyWrapper,
      "init_virtual_modules();",
      deferredCall,
      declare("dist_exports"),
    ].join("\n");
    expect(() => checkBundleOrder(bundle)).toThrow(
      "init_virtual_modules has 1 call(s) outside a Promise.resolve().then(...) callback",
    );
  });

  it("rejects a lazy literal whose wrapper is called from another wrapper", () => {
    const bundle = [
      declare("build_exports"),
      lazyWrapper,
      "var init_loader = __esmMin((() => {\n\tinit_virtual_modules();\n}));",
      deferredCall,
      declare("dist_exports"),
    ].join("\n");
    expect(() => checkBundleOrder(bundle)).toThrow(
      "outside a Promise.resolve().then(...) callback",
    );
  });

  it("rejects a wrapper that is never called", () => {
    const bundle = [declare("build_exports"), lazyWrapper, declare("dist_exports")].join("\n");
    expect(() => checkBundleOrder(bundle)).toThrow("init_virtual_modules is never called");
  });

  it("rejects a bundle without the literal", () => {
    expect(() => checkBundleOrder(declare("dist_exports"))).toThrow(
      "expected exactly one VIRTUAL_MODULES assignment, found 0",
    );
  });

  it("rejects a bundle with two literals", () => {
    const bundle = [
      declare("build_exports"),
      declare("dist_exports"),
      lazyWrapper,
      lazyWrapper,
      deferredCall,
    ].join("\n");
    expect(() => checkBundleOrder(bundle)).toThrow(
      "expected exactly one VIRTUAL_MODULES assignment, found 2",
    );
  });

  it("rejects a value without a top-level namespace declaration", () => {
    const bundle = [declare("build_exports"), lazyWrapper, deferredCall].join("\n");
    expect(() => checkBundleOrder(bundle)).toThrow(
      "expected exactly one top-level `var dist_exports = __exportAll(` declaration, found 0",
    );
  });

  it("rejects a value that is not a plain identifier", () => {
    const bundle = [
      declare("build_exports"),
      declare("dist_exports"),
      lazyWrapper.replace("typebox: build_exports,", "typebox: build_exports.default,"),
      deferredCall,
    ].join("\n");
    expect(() => checkBundleOrder(bundle)).toThrow("unexpected VIRTUAL_MODULES entry");
  });

  it("rejects a literal inside a block that is not an __esmMin wrapper", () => {
    const bundle = [
      declare("build_exports"),
      declare("dist_exports"),
      "var VIRTUAL_MODULES;",
      "function populate() {",
      literal("\t"),
      "}",
    ].join("\n");
    expect(() => checkBundleOrder(bundle)).toThrow("not an __esmMin wrapper");
  });
});
