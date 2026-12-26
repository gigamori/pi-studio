// Entry of dist/bedrock.cjs (rolldown.config.ts): pi-ai's Bedrock implementation and the AWS SDK it
// imports, kept out of dist/extension.cjs. ./loader.ts requires this file on the first Bedrock
// request.
export { bedrockProviderModule } from "@earendil-works/pi-ai/bedrock-provider";
