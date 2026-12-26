import { describe, expect, it, vi } from "vitest";
import { ModelPicker, type ModelPickerHost } from "./model-picker.ts";

function pickerWith(modelRegistry: unknown) {
  const ensureSession = vi.fn(async () => {});
  const host = { ensureSession, modelRegistry } as unknown as ModelPickerHost;
  return { picker: new ModelPicker(host), ensureSession };
}

describe("ModelPicker.getSettingsClassifiers", () => {
  it("builds the services first and lists the classifiers the registry gives with the current credentials", async () => {
    const listed = [{ provider: "local-decider", id: "m", api: "typesafe-system-one" }];
    const getAvailableOfType = vi.fn(async () => listed);
    const { picker, ensureSession } = pickerWith({ getAvailableOfType });
    expect(await picker.getSettingsClassifiers()).toEqual(listed);
    expect(getAvailableOfType).toHaveBeenCalledWith("classifier");
    expect(ensureSession).toHaveBeenCalledTimes(1);
  });

  it("lists none while there is no registry", async () => {
    const { picker } = pickerWith(undefined);
    expect(await picker.getSettingsClassifiers()).toEqual([]);
  });
});
