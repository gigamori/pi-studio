// The type of the import the build resolves to pi's llama.cpp extension (see
// scripts/llama-extension-path.cjs and the `pi-llama-extension` plugin in src/build/plugins.ts).
// An ambient declaration is not checked against the file it stands for; llama-host.test.ts checks
// it against the installed coding-agent's own declaration.
declare module "virtual:pi-coding-agent/llama-extension" {
  import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
  const llamaExtension: ExtensionFactory;
  export default llamaExtension;
}
