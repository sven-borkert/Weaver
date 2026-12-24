import * as mammoth from "mammoth";
import { describe, expect, it } from "vitest";
import { docxFixture } from "../fixtures";
import { parseDocx } from "./docx";

describe("parseDocx", () => {
  it("ignores a style map that the uploaded file brings along", async () => {
    const styled = await mammoth.embedStyleMap(
      { buffer: docxFixture({ paragraphs: ["Plain text"] }) },
      "p => h1:fresh",
    );

    const outcome = await parseDocx(styled.toBuffer());

    expect(outcome).toMatchObject({ markdown: "Plain text\n" });
  });

  it("converts headings, paragraphs, and tables to Markdown", async () => {
    const outcome = await parseDocx(
      docxFixture({
        heading: "Quarterly report",
        paragraphs: ["First paragraph.", "Second paragraph."],
        table: [
          ["Region", "Revenue"],
          ["North", "12"],
        ],
      }),
    );
    expect(outcome).toMatchObject({
      markdown:
        "# Quarterly report\n\nFirst paragraph.\n\nSecond paragraph.\n\n| Region | Revenue |\n| --- | --- |\n| North | 12 |\n",
      tables: [],
      warnings: [],
    });
  });

  it("imports a table inside a table cell once", async () => {
    const outcome = await parseDocx(
      docxFixture({
        table: [
          ["Server", "Ports"],
          [
            "web_01",
            {
              text: "Open:",
              table: [
                ["80", "http"],
                ["443", "https"],
              ],
            },
          ],
        ],
      }),
    );
    expect(outcome).toMatchObject({
      markdown:
        "| Server | Ports |\n| --- | --- |\n| web\\_01 | Open:<br><br>80 \\| http<br>443 \\| https |\n",
    });
  });

  it("links the whole of a mail address in a cell", async () => {
    const outcome = await parseDocx(
      docxFixture({ table: [["Contact"], ["user_name@example.org"]] }),
    );
    expect(outcome).toMatchObject({
      markdown:
        "| Contact |\n| --- |\n| [user\\_name@example.org](mailto:user_name@example.org) |\n",
    });
  });

  it("warns about dropped embedded images", async () => {
    const outcome = await parseDocx(
      docxFixture({ paragraphs: ["Text"], images: 2 }),
    );
    expect(outcome).toMatchObject({
      markdown: "Text\n",
      warnings: ["2 embedded images were not imported"],
    });
  });

  it("fails an unreadable or empty document", async () => {
    expect(await parseDocx(Buffer.from("not a zip"))).toMatchObject({
      failureKind: "parser",
    });
    expect(await parseDocx(docxFixture({}))).toMatchObject({
      failureKind: "validation",
      message: "the document contains no text",
    });
  });
});
