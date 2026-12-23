import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Mermaid } from "mermaid";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseDocumentBody } from "@weaver/core/editor/markdown";
import { buildDocumentPrintHtml } from "./html";

// Real Mermaid in real Chromium; skipped where no browser is installed.
const executablePath =
  process.env.WEAVER_CHROMIUM_PATH ?? chromium.executablePath();

/** A4 minus the 20 mm margins, in CSS pixels. */
const PAGE_WIDTH = 642;

const chain = Array.from({ length: 14 }, (_, i) => `N${i}[Step ${i}]`);
const diagrams = {
  breaks: 'flowchart TD\n  A["first<br/>second"] --> B[done]',
  spaces: 'flowchart TD\n  A["first&nbsp;second"] --> B[done]',
  sequence: "sequenceDiagram\n  Alice->>Bob: Hello<br/>again",
  small: "flowchart TD\n  A --> B",
  entity: "erDiagram\n  CUSTOMER ||--o{ ORDER : places",
  wide: `flowchart LR\n  ${chain.join(" --> ")}`,
};

type Drawn = {
  natural: [number, number];
  shown: [number, number];
  viewBox: [number, number];
};

const script = async (entry: { file: string } | { contents: string }) => {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const result = await build({
    ...("file" in entry
      ? { entryPoints: [`${root}${entry.file}`] }
      : {
          stdin: {
            contents: entry.contents,
            resolveDir: root,
            loader: "ts" as const,
          },
        }),
    bundle: true,
    minify: true,
    format: "iife",
    write: false,
  });
  return result.outputFiles[0]!.text;
};

function measure(page: Page, selector: string): Promise<Drawn> {
  return page.$eval(selector, async (node) => {
    const image = node as HTMLImageElement;
    await image.decode();
    const svg = new DOMParser().parseFromString(
      decodeURIComponent(image.src.slice(image.src.indexOf(",") + 1)),
      "image/svg+xml",
    ).documentElement;
    const [, , width, height] = svg
      .getAttribute("viewBox")!
      .split(/[\s,]+/)
      .map(Number);
    const box = image.getBoundingClientRect();
    return {
      natural: [image.naturalWidth, image.naturalHeight],
      shown: [box.width, box.height],
      viewBox: [width!, height!],
    } satisfies Drawn;
  });
}

function expectNaturalSize({ natural, shown, viewBox }: Drawn) {
  for (const axis of [0, 1] as const) {
    expect(Math.abs(natural[axis] - viewBox[axis])).toBeLessThanOrEqual(1);
    expect(Math.abs(shown[axis] - viewBox[axis])).toBeLessThanOrEqual(1);
  }
}

describe.skipIf(!existsSync(executablePath))("Mermaid diagrams", () => {
  let browser: Browser;
  let mermaidScript: string;
  let pageScript: string;

  beforeAll(async () => {
    [mermaidScript, pageScript] = await Promise.all([
      script({ file: "mermaid-browser.ts" }),
      script({
        contents:
          'import { standaloneSvg } from "./src/lib/editor/mermaid-svg"; Object.assign(globalThis, { standaloneSvg });',
      }),
    ]);
    browser = await chromium.launch({ executablePath });
  }, 60_000);
  afterAll(() => browser?.close());

  async function withPage<T>(run: (page: Page) => Promise<T>): Promise<T> {
    const page = await browser.newPage({
      viewport: { width: PAGE_WIDTH, height: 900 },
    });
    try {
      return await run(page);
    } finally {
      await page.close();
    }
  }

  const inPage = (source: string) =>
    withPage(async (page) => {
      await page.setContent(
        "<style>body{margin:0}img{max-width:100%;height:auto}</style>",
      );
      await page.addScriptTag({ content: mermaidScript });
      await page.addScriptTag({ content: pageScript });
      await page.evaluate(async (diagram) => {
        const { mermaid, standaloneSvg } = globalThis as unknown as {
          mermaid: Mermaid;
          standaloneSvg: (svg: string) => string;
        };
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
        const { svg } = await mermaid.render("diagram", diagram);
        const image = new Image();
        image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(standaloneSvg(svg))}`;
        document.body.replaceChildren(image);
      }, source);
      return measure(page, "img");
    });

  const inPdf = (source: string) =>
    withPage(async (page) => {
      await page.setContent(
        buildDocumentPrintHtml({
          title: "Diagrams",
          metadata: {
            createdAt: new Date(0),
            createdBy: null,
            updatedAt: new Date(0),
            updatedBy: null,
          },
          contentJson: parseDocumentBody(`\`\`\`mermaid\n${source}\n\`\`\`\n`),
          images: new Map(),
          crossrefTitles: new Map(),
          mermaidScript,
          mathStyles: "",
        }),
      );
      await page.waitForSelector("html[data-weaver-ready]", {
        state: "attached",
      });
      expect(await page.locator("pre code").count()).toBe(0);
      return measure(page, "pre.mermaid img");
    });

  describe.each([
    ["in the page", inPage],
    ["in the PDF", inPdf],
  ])("%s", (_, draw) => {
    it.each(["breaks", "spaces"] as const)(
      "draws a flowchart with HTML in a label (%s)",
      async (name) => {
        expectNaturalSize(await draw(diagrams[name]));
      },
    );

    it.each(["sequence", "small", "entity"] as const)(
      "keeps the natural size of a small diagram (%s)",
      async (name) => {
        const drawn = await draw(diagrams[name]);
        expect(drawn.viewBox[0]).toBeLessThan(PAGE_WIDTH);
        expectNaturalSize(drawn);
      },
    );

    it("limits a wide diagram to the page width", async () => {
      const { natural, shown, viewBox } = await draw(diagrams.wide);
      expect(viewBox[0]).toBeGreaterThan(PAGE_WIDTH);
      expect(Math.abs(natural[0] - viewBox[0])).toBeLessThanOrEqual(1);
      expect(Math.abs(shown[0] - PAGE_WIDTH)).toBeLessThanOrEqual(1);
    });
  });

  it("leaves a diagram without a usable viewBox as it is sized", async () => {
    const results = await withPage(async (page) => {
      await page.addScriptTag({ content: pageScript });
      return page.evaluate(() => {
        const { standaloneSvg } = globalThis as unknown as {
          standaloneSvg: (svg: string) => string;
        };
        return [
          '<svg width="100%"></svg>',
          '<svg width="100%" viewBox="0 0 none 10"></svg>',
          '<svg width="100%" viewBox="0 0 0 10"></svg>',
          "not a diagram",
        ].map(standaloneSvg);
      });
    });
    for (const result of results.slice(0, 3)) {
      expect(result).toContain('width="100%"');
      expect(result).not.toContain("height=");
    }
    expect(results[3]).toBe("not a diagram");
  });
});
