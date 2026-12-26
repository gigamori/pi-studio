import { createRequire } from "node:module";
import path from "node:path";
import { setBedrockProviderLoader } from "@earendil-works/pi-ai/compat";

/** The file the bedrock entry of rolldown.config.ts writes, next to the bundle that loads it. */
export const BEDROCK_BUNDLE_FILE = "bedrock.cjs";

type BedrockLoader = Parameters<typeof setBedrockProviderLoader>[0];
type BedrockModule = Awaited<ReturnType<BedrockLoader>>;

/** Requires `<dir>/bedrock.cjs` and returns the Bedrock implementation it exports. */
export function loadBundledBedrock(dir: string): BedrockModule {
  const file = path.join(dir, BEDROCK_BUNDLE_FILE);
  const loaded = createRequire(file)(file) as { bedrockProviderModule?: BedrockModule };
  if (!loaded.bedrockProviderModule) {
    throw new Error(`${file} does not export bedrockProviderModule`);
  }
  return loaded.bedrockProviderModule;
}

/**
 * Points pi-ai's Bedrock provider at dist/bedrock.cjs. Without a loader, pi-ai imports its Bedrock
 * implementation through a variable specifier resolved against the bundle's own file; in a single
 * CJS bundle that names `bedrock-converse-stream.ts` next to the bundle, which does not exist, so
 * every Bedrock request fails before it is sent. pi-ai's `registerLazyBedrockProvider()` would fix
 * that by inlining the implementation and the AWS SDK into the bundle (it is meant for bundles that
 * split at dynamic imports), and every start would parse them. The file is required on the first
 * Bedrock request, once per process. `dir` is the directory of the bundle this function is inlined
 * into: dist/ of the extension, or of the web host, which places a copy there.
 */
export function registerBundledBedrockProvider(dir: string = __dirname): void {
  setBedrockProviderLoader(async () => loadBundledBedrock(dir));
}
