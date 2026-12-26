// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAttachment } from "@gigamori/pi-web-ui";

afterEach(() => vi.restoreAllMocks());

const ascii = (text: string) => Array.from(text, (ch) => ch.charCodeAt(0));

const unreadable: { name: string; type: string; bytes: number[]; error: RegExp }[] = [
  {
    name: "broken.pdf",
    type: "application/pdf",
    bytes: ascii("%PDF-1.7\nthis is not a pdf body\n%%EOF"),
    error: /Failed to process PDF/,
  },
  {
    name: "locked.xlsx",
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bytes: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...ascii("not a compound file")],
    error: /Failed to process Excel/,
  },
  {
    name: "broken.xlsx",
    type: "",
    bytes: [0x50, 0x4b, 0x03, 0x04, ...ascii("not a zip archive at all")],
    error: /Failed to process Excel/,
  },
  {
    name: "broken.docx",
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    bytes: [0x50, 0x4b, 0x03, 0x04, ...ascii("not a zip archive at all")],
    error: /Failed to process DOCX/,
  },
  {
    name: "broken.pptx",
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    bytes: [0x50, 0x4b, 0x03, 0x04, ...ascii("not a zip archive at all")],
    error: /Failed to process PPTX/,
  },
];

const fileOf = (file: (typeof unreadable)[number]) =>
  new File([new Uint8Array(file.bytes)], file.name, file.type ? { type: file.type } : {});

const base64Of = (bytes: number[]) => btoa(String.fromCharCode(...bytes));

describe("a PDF or Office file whose text cannot be read", () => {
  it.each(unreadable)(
    "keeps $name as a store-only attachment when unsupported files are accepted",
    async (file) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const attachment = await loadAttachment(fileOf(file), undefined, { acceptUnsupported: true });
      expect(attachment).toMatchObject({
        type: "document",
        fileName: file.name,
        size: file.bytes.length,
        content: base64Of(file.bytes),
        storeOnly: true,
      });
      expect(attachment.extractedText).toBeUndefined();
      expect(attachment.preview).toBeUndefined();
    },
  );

  it.each(unreadable)(
    "rejects $name as before when unsupported files are not accepted",
    async (file) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(loadAttachment(fileOf(file))).rejects.toThrow(file.error);
      await expect(
        loadAttachment(fileOf(file), undefined, { acceptUnsupported: false }),
      ).rejects.toThrow(file.error);
    },
  );
});
