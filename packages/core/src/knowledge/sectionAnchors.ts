import {
  cutWhole,
  withoutClosingHashes,
  withoutEnd,
} from "../documents/textEnds";

export const MAX_DOCUMENT_SECTION_COMPONENT_CHARACTERS = 48;
export const MAX_DOCUMENT_SECTION_ANCHOR_CHARACTERS = 180;
export const MAX_DOCUMENT_SECTION_HEADING_CHARACTERS = 200;

export type DocumentSectionAnchorProjection = {
  lineIndex: number;
  level: number;
  heading: string;
  anchor: string;
};

const headingStartPattern = /^(#{1,6})([ \t]+)/;
const fenceStartPattern = /^ {0,3}(`{3,}|~{3,})/;

const codePoints = (value: string) => Array.from(value);
const bounded = (value: string, maximum: number) =>
  codePoints(value).slice(0, maximum).join("");

/** A heading as sections, search and the index show it. */
export function canonicalHeadingComponent(value: string): string {
  return cutWhole(
    value.normalize("NFKC").replace(/\s+/gu, " ").trim(),
    MAX_DOCUMENT_SECTION_HEADING_CHARACTERS,
  );
}

function headingOf(line: string): { level: number; text: string } | null {
  const [start, hashes, spaces] = headingStartPattern.exec(line) ?? [];
  if (!start || /[\u2028\u2029]/.test(line)) return null;
  const text = withoutClosingHashes(line.slice(start.length), " \t");
  // A single space opens no heading without a text.
  return text || spaces!.length > 1 ? { level: hashes!.length, text } : null;
}

function component(value: string): string {
  return bounded(
    value
      .normalize("NFKC")
      .replace(/\s+/gu, " ")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/gu, ""),
    MAX_DOCUMENT_SECTION_COMPONENT_CHARACTERS,
  ).replace(/-+$/gu, "");
}

export function createDocumentSectionAnchorAllocator(): {
  allocate(path: readonly string[]): string;
} {
  const used = new Set<string>();
  // The number to try next, for each stem and count of digits; the ones below it are taken.
  const next = new Map<string, number>();
  return {
    allocate(path) {
      const joined = path.map(component).filter(Boolean).join("--");
      const rawBase = joined ? `section-${joined}` : "section";
      const base =
        bounded(rawBase, MAX_DOCUMENT_SECTION_ANCHOR_CHARACTERS).replace(
          /-+$/gu,
          "",
        ) || "section";
      let candidate = base;
      for (let digits = 1; used.has(candidate); digits++) {
        const stem = withoutEnd(
          bounded(base, MAX_DOCUMENT_SECTION_ANCHOR_CHARACTERS - 1 - digits),
          "-",
        );
        const key = `${digits} ${stem}`;
        const end = 10 ** digits;
        let ordinal = next.get(key) ?? Math.max(2, end / 10);
        while (ordinal < end && used.has(`${stem}-${ordinal}`)) ordinal++;
        next.set(key, ordinal);
        if (ordinal < end) candidate = `${stem}-${ordinal}`;
      }
      used.add(candidate);
      return candidate;
    },
  };
}

export function projectDocumentSectionAnchors(
  markdown: string,
): DocumentSectionAnchorProjection[] {
  const projections: DocumentSectionAnchorProjection[] = [];
  const headingLevels: string[] = [];
  const anchors = createDocumentSectionAnchorAllocator();
  let fence: { marker: "`" | "~"; length: number } | undefined;

  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  for (const [lineIndex, line] of lines.entries()) {
    if (fence) {
      if (isFenceEnd(line, fence.marker, fence.length)) fence = undefined;
      continue;
    }

    const fenceMatch = fenceStartPattern.exec(line);
    if (fenceMatch) {
      fence = {
        marker: fenceMatch[1]?.[0] as "`" | "~",
        length: fenceMatch[1]?.length ?? 3,
      };
      continue;
    }

    const found = headingOf(line);
    if (!found) continue;

    const { level } = found;
    const heading = canonicalHeadingComponent(found.text);
    headingLevels[level - 1] = heading;
    headingLevels.length = level;
    projections.push({
      lineIndex,
      level,
      heading,
      anchor: anchors.allocate(headingLevels.filter(Boolean)),
    });
  }

  return projections;
}

function isFenceEnd(line: string, marker: "`" | "~", length: number): boolean {
  return new RegExp(`^ {0,3}${marker}{${length},}[ \\t]*$`).test(line);
}
