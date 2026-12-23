import { act, create } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { MermaidRenderer } from "./MermaidRenderer";

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>1</script></svg>';

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}));
vi.mock("mermaid", () => ({
  default: { initialize: vi.fn(), render: async () => ({ svg }) },
}));
// Needs a browser's parser; pdf/diagrams.test.ts runs the real one.
vi.mock("~/lib/editor/mermaid-svg", () => ({
  standaloneSvg: (value: string) => `${value}<!--standalone-->`,
}));

afterEach(() => vi.unstubAllGlobals());

it("displays even active SVG output only through an encoded image URL", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<MermaidRenderer source="graph TD; A-->B;" />);
  });
  await act(async () => vi.dynamicImportSettled());
  const image = renderer.root.findByType("img");
  expect(image.parent?.props).toMatchObject({
    role: "img",
    "aria-label": "Mermaid diagram",
  });
  expect(image.props).toMatchObject({
    alt: "",
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`${svg}<!--standalone-->`)}`,
  });
  expect(renderer.root.findAllByType("svg")).toHaveLength(0);
  expect(JSON.stringify(renderer.toJSON())).not.toContain(
    "dangerouslySetInnerHTML",
  );
  await act(async () => renderer.unmount());
});
