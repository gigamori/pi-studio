/**
 * The model search predicate shared by the model picker and the settings panel's per-model
 * thinking list: a lower-cased query matches when it is a substring of the model id, of the
 * provider name, or of the model's name or label when the caller passes them (the picker does, as
 * pi's `/model` searches them; the thinking list's rows carry neither). Callers lower-case the
 * query (OverlayList does before it calls `matchText`).
 */
export function modelMatchesQuery(
  model: { id: string; provider: string; name?: string; label?: string },
  lowerQuery: string,
): boolean {
  return [model.id, model.provider, model.name, model.label].some(
    (text) => text !== undefined && text.toLowerCase().includes(lowerQuery),
  );
}
