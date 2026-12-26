// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAttachment } from "@gigamori/pi-web-ui";

const workerHandlerAtImport = typeof (
  globalThis as { pdfjsWorker?: { WorkerMessageHandler?: unknown } }
).pdfjsWorker?.WorkerMessageHandler;

afterEach(() => vi.restoreAllMocks());

function pdfWithPages(texts: readonly string[]): Uint8Array<ArrayBuffer> {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const kids: string[] = [];
  for (const text of texts) {
    const stream = `BT /F1 12 Tf 10 20 Td (${text}) Tj ET`;
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const contents = objects.length;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 50] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contents} 0 R >>`,
    );
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${texts.length} >>`;
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

const pdfWithText = (text: string) => pdfWithPages([text]);

function silenceConsole(): void {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
}

describe("a PDF attachment with text", () => {
  it("has PDF.js's main-thread worker set as soon as the package is imported", () => {
    expect(
      workerHandlerAtImport,
      "importing the package must set globalThis.pdfjsWorker: under Node, PDF.js loads its worker file by itself and the PDF is still read, but a browser bundle has no worker file to load",
    ).toBe("function");
  });

  it("is read on the page without a worker file, and its text becomes the attachment's text", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const bytes = pdfWithText("Hello from the attached PDF");
    const file = new File([bytes], "hello.pdf", { type: "application/pdf" });

    const attachment = await loadAttachment(file);

    expect(attachment).toMatchObject({
      type: "document",
      fileName: "hello.pdf",
      mimeType: "application/pdf",
      size: bytes.length,
    });
    expect(attachment.storeOnly).toBeUndefined();
    expect(attachment.extractedText).toBe(
      '<pdf filename="hello.pdf">\n<page number="1">\nHello from the attached PDF\n</page>\n</pdf>',
    );
  });

  it("is read the same way when unsupported files are accepted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const file = new File([pdfWithText("Text of an accepted PDF")], "accepted.pdf", {
      type: "application/pdf",
    });

    const attachment = await loadAttachment(file, undefined, { acceptUnsupported: true });

    expect(attachment.storeOnly).toBeUndefined();
    expect(attachment.extractedText).toContain("Text of an accepted PDF");
  });

  it("has the text of every page, in page order", async () => {
    silenceConsole();
    const texts = ["Text of page one", "Text of page two", "Text of page three"];

    const attachment = await loadAttachment(pdfWithPages(texts).buffer, "three.pdf");

    expect(attachment.extractedText).toBe(
      `<pdf filename="three.pdf">${texts.map((text, index) => `\n<page number="${index + 1}">\n${text}\n</page>`).join("")}\n</pdf>`,
    );
  });

  it("lets another task run while it reads the pages", async () => {
    silenceConsole();
    const order: string[] = [];
    const otherTask = new Promise<void>((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        order.push("other task");
        port1.close();
        resolve();
      };
      port2.postMessage(undefined);
    });

    await loadAttachment(pdfWithPages(["One", "Two", "Three"]).buffer, "tasks.pdf");
    order.push("pdf read");
    await otherTask;

    expect(
      order,
      "PDF.js runs on the main thread, so reading must give the event loop a turn between pages: a page that read every page in one go could not paint or take input until the end",
    ).toEqual(["other task", "pdf read"]);
  });
});
