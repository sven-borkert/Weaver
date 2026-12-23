import { describe, expect, it } from "vitest";
import {
  crossrefTargetKey,
  parseDocumentBody,
} from "@weaver/core/editor/markdown";
import { buildDocumentPrintHtml, escapeHtml } from "./html";

const metadata = {
  createdAt: new Date("2026-01-02T10:00:00.000Z"),
  createdBy: { name: "Ada <Lovelace>" },
  updatedAt: new Date("2026-03-04T11:30:00.000Z"),
  updatedBy: { name: 'Bob "B" Builder' },
};

const id = "6f1f39d4-3f6a-4b7e-9a80-0a4c3a3f1b2c";

function html(
  markdown: string,
  extra: Partial<Parameters<typeof buildDocumentPrintHtml>[0]> = {},
) {
  return buildDocumentPrintHtml({
    title: "Plan & <Roadmap>",
    metadata,
    contentJson: parseDocumentBody(markdown),
    images: new Map(),
    crossrefTitles: new Map(),
    mermaidScript: "",
    mathStyles: "",
    ...extra,
  });
}

describe("buildDocumentPrintHtml", () => {
  it("prints a plot at its default parameters without browser scripts", () => {
    const page = html(
      '```plot\n{"type":"cartesian","expression":"a*x","x":[-3,3],"parameters":{"a":{"min":1,"max":3,"value":2}},"title":"Slope < 3"}\n```',
    );
    expect(page).toContain("data-math-plot");
    expect(page).toContain("<svg");
    expect(page).toContain("Slope &lt; 3");
    expect(page).not.toContain("<script");
    expect(page).not.toContain('type="range"');
  });

  it("prints formulas with the math styles", () => {
    const page = html("Sum $2 \\times 3$\n\n$$\\frac{a}{b}$$\n", {
      mathStyles: ".katex{font-size:1em}",
    });
    expect(page).toContain("×");
    expect(page).toContain("katex-display");
    expect(page).toContain("frac-line");
    expect(page).toContain(".katex{font-size:1em}");
  });

  it("leaves the math styles out of a page without formulas", () => {
    const page = html("It costs $5 and $10.\n", {
      mathStyles: ".katex{font-size:1em}",
    });
    expect(page).not.toContain(".katex{font-size:1em}");
    expect(page).toContain("It costs $5 and $10.");
  });

  it("refuses math styles that would close the style element", () => {
    expect(() =>
      html("$x$\n", { mathStyles: "a{}</style><script>alert(1)</script>" }),
    ).toThrow("math styles contain a closing style tag");
  });

  it("escapes the title, author names and alt text", () => {
    const page = html('![a "quoted" <alt>](missing.png)\n');
    expect(page).toContain("<title>Plan &amp; &lt;Roadmap&gt;</title>");
    expect(page).toContain('<h1 class="title">Plan &amp; &lt;Roadmap&gt;</h1>');
    expect(page).toContain("Ada &lt;Lovelace&gt;");
    expect(page).toContain("Bob &quot;B&quot; Builder");
    expect(page).not.toContain("<alt>");
    expect(page).toContain("Image unavailable: missing.png");
  });

  it("keeps a safe link around a picture, printed or not", () => {
    const link = '<a href="https://ci.example.com/?a=1&amp;b=2">';
    const images = new Map([
      ["a.png", { contentType: "image/png", bytes: new Uint8Array([1]) }],
    ]);
    const target = "https://ci.example.com/?a=1&b=2";
    expect(html(`[![Build](a.png)](${target})\n`, { images })).toContain(
      `${link}<img src="data:image/png;base64,AQ==" alt="Build"></a>`,
    );
    expect(html(`[![Build](b.png)](${target})\n`)).toContain(
      `${link}<div class="image-missing">Image unavailable: b.png</div></a>`,
    );
    expect(html("[![Build](b.png)](javascript:alert)\n")).not.toMatch(
      /<a |javascript:/,
    );
  });

  it("inlines a known image as a data URI", () => {
    const page = html("![Diagram](plan.assets/diagram.png)\n", {
      images: new Map([
        [
          "plan.assets/diagram.png",
          {
            contentType: "image/png",
            bytes: new Uint8Array([137, 80, 78, 71]),
          },
        ],
      ]),
    });
    expect(page).toContain('src="data:image/png;base64,iVBORw=="');
    expect(page).toContain('alt="Diagram"');
  });

  it("prints an image at its stored width", () => {
    const image = {
      contentType: "image/png",
      bytes: new Uint8Array([137, 80, 78, 71]),
    };
    const page = html(
      '<img src="a.png" alt="Wide &quot;A&quot;" width="320">\n\n![Plain](b.png)\n',
      {
        images: new Map([
          ["a.png", image],
          ["b.png", image],
        ]),
      },
    );
    expect(page).toContain(
      '<img src="data:image/png;base64,iVBORw==" alt="Wide &quot;A&quot;" width="320">',
    );
    expect(page).toContain(
      '<img src="data:image/png;base64,iVBORw==" alt="Plain">',
    );
  });

  it("prints the metadata line with UTC dates", () => {
    expect(html("Body.\n")).toContain(
      "Created 2026-01-02 10:00 UTC by Ada &lt;Lovelace&gt; · Updated 2026-03-04 11:30 UTC by Bob &quot;B&quot; Builder",
    );
  });

  it("renders a cross-reference as its current title", () => {
    const page = html(`See [Old label](weaver://document/${id}).\n`, {
      crossrefTitles: new Map([
        [crossrefTargetKey("document", id), "New title"],
      ]),
    });
    expect(page).toContain('<span class="crossref">New title</span>');
  });

  it("prints a deleted cross-reference's label", () => {
    expect(html(`See [Old label](weaver://document/${id}).\n`)).toContain(
      '<span class="crossref">Old label</span>',
    );
  });

  it("wraps Mermaid blocks for the inlined bundle and marks the page ready without one", () => {
    const withBundle = html("```mermaid\ngraph TD; A-->B\n```\n", {
      mermaidScript: "window.__m=1",
    });
    expect(withBundle).toContain(
      '<pre class="mermaid">graph TD; A--&gt;B</pre>',
    );
    const nonce = /script-src 'nonce-([^']+)'/.exec(withBundle)?.[1];
    expect(nonce).toBeTruthy();
    expect(withBundle.split(`<script nonce="${nonce}">`)).toHaveLength(3);
    expect(withBundle).toContain("window.__m=1</script>");
    expect(withBundle).toContain("mermaid.render(");
    expect(withBundle).toContain('securityLevel: "strict"');
    expect(withBundle).toContain(
      'image.src = "data:image/svg+xml;charset=utf-8,"',
    );
    expect(withBundle).not.toContain("innerHTML");
    expect(withBundle).not.toContain('data-weaver-ready="true"');
    const noBlocks = html("Plain.\n", { mermaidScript: "window.__m=1" });
    expect(noBlocks).toContain('data-weaver-ready="true"');
    expect(noBlocks).toContain("script-src 'none'");
    expect(noBlocks).not.toContain("window.__m=1");
    const noBundle = html("```mermaid\ngraph TD; A-->B\n```\n");
    expect(noBundle).toContain('data-weaver-ready="true"');
    expect(noBundle).toContain("<pre><code>graph TD; A--&gt;B</code></pre>");
  });

  it("keeps diagram source as text and grants script execution only to the per-export bundle and runner", () => {
    const source = '```mermaid\ngraph TD; A["</pre><script>1</script>"]\n```\n';
    const page = () => html(source, { mermaidScript: "window.__m=1" });
    const first = page();
    expect(first).toContain("&lt;/pre&gt;&lt;script&gt;1&lt;/script&gt;");
    expect(first).not.toContain("<script>1</script>");
    expect(first).toContain("default-src 'none'");
    expect(first).not.toBe(page());
  });

  it("refuses a Mermaid bundle that would close the script tag", () => {
    expect(() =>
      html("```mermaid\ngraph TD; A-->B\n```\n", {
        mermaidScript: "x</script><script>alert(1)",
      }),
    ).toThrow("closing script tag");
  });

  it("is deterministic for the same input", () => {
    expect(html("Same.\n")).toBe(html("Same.\n"));
  });
});

describe("escapeHtml", () => {
  it("escapes the five characters", () => {
    expect(escapeHtml(`<a href="x">&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;",
    );
  });
});
