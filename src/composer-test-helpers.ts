export function boundComposerCommand(provider: any, action: any): any {
  const origin = action.origin;
  const surface = provider.surfaces.get(origin);
  const sessionId = surface ? provider.displayedSessionId(surface) : undefined;
  if (!sessionId)
    throw new Error("The fixture must attach a face to its session before submitting");
  let binding = provider.composerBindings.get(origin);
  if (binding?.sessionId !== sessionId) {
    binding = { sessionId, revision: ++provider.composerRevision };
    provider.composerBindings.set(origin, binding);
  }
  return {
    kind: "composer_dispatch",
    origin,
    context: { sessionId, bindingRevision: binding.revision, requestId: "fixture-submit" },
    action,
  };
}
