/**
 * The Google compat flags of a converted `generate-content` model: `thinkingConfig`,
 * `requiresToolCallId` and `supportsStrictMode`. pi's built-in catalog sets them on every Google
 * model; a models.json entry without them falls back to the model id in pi's request code,
 * which misses a Gemini id without a version such as `gemini-helium`.
 *
 * Copy of `applyGoogleFamilyRules` in pi's `packages/ai/catalog/families/google.ts` (MIT,
 * Copyright (c) 2026 Earendil Inc.), pi v1.11.0 `968e938`. That directory is not in pi's
 * published packages, so the rule is a copy; the copy debt is recorded in
 * `_projects/pi-studio-dev/project-notes/procedures/pi-upstream-follow-ledger.md`. The id
 * helpers are not copied: pi exports them as `@earendil-works/pi-ai/api/google-model-id`.
 *
 * Three differences from pi's rule, all because the import has no `thinkingLevelMap` for
 * `generate-content` (the effort values only tell whether the model lists levels):
 * 1. An id with neither `gemini` nor `gemma` gets no flags. pi's rule would write
 *    `requiresToolCallId: false`, which drops tool call ids that pi's id fallback sends for
 *    `claude-*` and `gpt-oss-*`.
 * 2. A Gemini id with a version below 3 is decided by its id alone: its effort values are
 *    ignored, as pi's catalog does for Gemini 2.5.
 * 3. `thinkingLevel` is chosen for a model without a level map only when it lists minimal, low,
 *    medium and high, the levels pi sends when there is no map. Otherwise pi could send a level
 *    that models.dev does not list.
 */

import {
  getGeminiMajorVersion,
  isGemini3OrLaterById,
  usesThinkingLevelById,
} from "@earendil-works/pi-ai/api/google-model-id";
import type { ThinkingLevel } from "@earendil-works/pi-ai";
import type { ModelsDevReasoningOption } from "./normalize.ts";
import { getEffortThinkingLevelMap } from "./reasoning.ts";

/** The Google flags as models.json takes them in a model's `compat`. */
export interface GoogleModelCompat {
  thinkingConfig: "level" | "budget";
  requiresToolCallId: boolean;
  supportsStrictMode: boolean;
}

const LEVELS_WITHOUT_MAP: readonly ThinkingLevel[] = ["minimal", "low", "medium", "high"];

/** The flags for a model id and its models.dev reasoning options, or undefined for none. */
export function googleCompat(
  id: string,
  reasoningOptions: readonly ModelsDevReasoningOption[] | undefined,
): GoogleModelCompat | undefined {
  const lower = id.toLowerCase();
  const isGemini = lower.includes("gemini");
  if (!isGemini && !lower.includes("gemma")) return undefined;

  const major = getGeminiMajorVersion(id);
  const levels =
    major !== undefined && major < 3
      ? undefined
      : getEffortThinkingLevelMap(reasoningOptions ?? []);
  const gemini3OrLater = isGemini3OrLaterById(id) || (levels !== undefined && isGemini);
  const level =
    usesThinkingLevelById(id) ||
    (levels !== undefined && LEVELS_WITHOUT_MAP.every((name) => levels[name] != null));
  return {
    thinkingConfig: level ? "level" : "budget",
    requiresToolCallId: gemini3OrLater,
    supportsStrictMode: gemini3OrLater,
  };
}
