import path from "node:path";

import type { ArchiveBlob, ArchivePlan } from "./archive";
import { ASSETS_SUFFIX, hasAssetsSegment, isAssetsSegment } from "./images";
import {
  documentFileExtension,
  documentKindFromPath,
  type DocumentKind,
} from "./kinds";

/** Replaces the characters an archive name must not hold; a pull can bring them in. */
export function portableName(name: string): string {
  return name.replace(/[\\:\p{Cc}]/gu, "-");
}

type Children = Map<string, "file" | "folder">;

/** Children of every folder of the plan; the root is "". */
function tree(plan: ArchivePlan): Map<string, Children> {
  const folders = new Map<string, Children>([["", new Map()]]);
  const add = (relPath: string, type: "file" | "folder") => {
    const segments = relPath.split("/");
    let parent = "";
    for (const [index, name] of segments.entries()) {
      const last = index === segments.length - 1;
      folders.get(parent)!.set(name, last ? type : "folder");
      parent = parent ? `${parent}/${name}` : name;
      if ((!last || type === "folder") && !folders.has(parent))
        folders.set(parent, new Map());
    }
  };
  for (const file of plan.files) if (!file.archiveRoot) add(file.path, "file");
  for (const directory of plan.directories) add(directory, "folder");
  return folders;
}

function splitName(
  name: string,
  type: "file" | "folder",
  kind: DocumentKind | null,
): [stem: string, extension: string] {
  let length = 0;
  if (kind) length = documentFileExtension(kind).length;
  else if (type === "folder")
    length = isAssetsSegment(name) ? ASSETS_SUFFIX.length : 0;
  else if (name.lastIndexOf(".") > 0)
    length = name.length - name.lastIndexOf(".");
  return [
    name.slice(0, name.length - length),
    name.slice(name.length - length),
  ];
}

/**
 * New names for the children of one folder: unique without regard to letter
 * case, and a document keeps the name of its assets folder.
 */
function folderNames(children: Children): Map<string, string> {
  const units = [...children].map(([name, type]) => {
    const kind = type === "file" ? documentKindFromPath(name) : null;
    const [stem, extension] = splitName(name, type, kind);
    const assets = `${stem}${ASSETS_SUFFIX}`;
    return {
      name,
      stem,
      extension,
      assets:
        kind === "markdown" && children.get(assets) === "folder"
          ? assets
          : null,
    };
  });
  const paired = new Set(units.flatMap((unit) => unit.assets ?? []));
  // Folder metadata, then names that can stay, keep theirs on a collision.
  const rank = (name: string) =>
    name === ".folder.json" ? 0 : portableName(name) === name ? 1 : 2;
  units.sort(
    (a, b) => rank(a.name) - rank(b.name) || (a.name < b.name ? -1 : 1),
  );
  const taken = new Set<string>();
  // The number to try next: thousands of names can come down to one.
  const next = new Map<string, number>();
  const names = new Map<string, string>();
  for (const unit of units) {
    if (paired.has(unit.name)) continue;
    const base = portableName(unit.stem);
    const extension = portableName(unit.extension);
    const key = `${base}/${extension}/${unit.assets ? 1 : 0}`.toLowerCase();
    for (let n = next.get(key) ?? 1; !names.has(unit.name); n++) {
      next.set(key, n + 1);
      const stem = `${base}${n === 1 ? "" : `-${n}`}`;
      const wanted = [`${stem}${extension}`];
      if (unit.assets) wanted.push(`${stem}${ASSETS_SUFFIX}`);
      if (wanted.some((name) => taken.has(name.toLowerCase()))) continue;
      for (const name of wanted) taken.add(name.toLowerCase());
      names.set(unit.name, wanted[0]!);
      if (unit.assets) names.set(unit.assets, wanted[1]!);
    }
  }
  return names;
}

/** New path of every file and folder of the plan, keyed by the old one. */
function portablePaths(plan: ArchivePlan): Map<string, string> {
  const folders = tree(plan);
  const paths = new Map<string, string>([["", ""]]);
  // A parent is inserted before its children.
  for (const [folder, children] of folders)
    for (const [name, renamed] of folderNames(children)) {
      const join = (parent: string, child: string) =>
        parent ? `${parent}/${child}` : child;
      paths.set(join(folder, name), join(paths.get(folder)!, renamed));
    }
  return paths;
}

/** Link destinations of Markdown links, reference definitions and image tags. */
const DESTINATION_RE =
  /(\]\(\s*|^ {0,3}\[[^\]\n]+\]:[ \t]*|<img\b[^<>\n]*?[ \t]src=")(<[^<>\n]*>|(?<=src=")[^"\n]*|(?:[^\s()<>"]|\([^\s()]*\))+)/gm;

const percentCode = (char: string) =>
  `%${char.charCodeAt(0).toString(16).toUpperCase()}`;

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Points the links of the document at `from` to where their files now are. */
function rewriteLinks(
  text: string,
  from: string,
  to: string,
  paths: Map<string, string>,
): string {
  return text.replace(
    DESTINATION_RE,
    (match: string, lead: string, destination: string) => {
      const bare = destination.replace(/^<|>$/g, "");
      const target = path.posix.join(
        path.posix.dirname(from),
        bare.split("/").map(decodeSegment).join("/"),
      );
      const moved = paths.get(target);
      if (!moved) return match;
      const before = path.posix.relative(path.posix.dirname(from), target);
      const after = path.posix.relative(path.posix.dirname(to), moved);
      if (before === after) return match;
      const encoded = after
        .split("/")
        .map((segment) => encodeURI(segment).replace(/[#?()]/g, percentCode))
        .join("/");
      return `${lead}${encoded}`;
    },
  );
}

/**
 * The plan with names every archive reader accepts. Links to renamed images
 * are rewritten as each Markdown file is read.
 */
export function portableArchivePlan(
  plan: ArchivePlan,
  read: (file: ArchiveBlob) => Promise<Buffer | null>,
): ArchivePlan {
  const paths = portablePaths(plan);
  const renamedAssets = [...paths].some(
    ([from, to]) => from !== to && hasAssetsSegment(from),
  );
  return {
    ...plan,
    directories: plan.directories.map((directory) => paths.get(directory)!),
    files: plan.files.map((file) => {
      if (file.archiveRoot) return file;
      const moved = paths.get(file.path)!;
      if (!renamedAssets || documentKindFromPath(file.path) !== "markdown")
        return { ...file, path: moved };
      return {
        ...file,
        path: moved,
        bytes: undefined,
        load: async () => {
          const bytes = await read(file);
          if (!bytes) return null;
          const text = bytes.toString("utf8");
          const next = rewriteLinks(text, file.path, moved, paths);
          return next === text ? bytes : Buffer.from(next);
        },
      };
    }),
  };
}
