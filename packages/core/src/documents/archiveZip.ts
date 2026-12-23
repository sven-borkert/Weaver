import { Readable } from "node:stream";
import { promisify } from "node:util";
import { crc32, deflateRaw } from "node:zlib";

import type { ArchiveBlob, ArchivePlan } from "@weaver/core/documents/archive";

const deflate = promisify(deflateRaw);
/** Without ZIP64 the end record counts no further. */
const MAX_ENTRIES = 0xffff;
const UTF8_NAMES = 0x0800;
/** unzip converts the names of entries that were made on MS-DOS. */
const MADE_ON_UNIX = 3 << 8;
const FILE_MODE = 0o100644;
const DIRECTORY_MODE = 0o40755;

function safeArchivePath(path: string): string {
  if (
    /[\\:\p{Cc}]/u.test(path) ||
    path
      .split("/")
      .some((segment) => !segment || segment === "." || segment === "..")
  )
    throw new Error("Unsafe archive path");
  return path;
}

function dosTimestamp(date: Date): { time: number; day: number } {
  return {
    time:
      (date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      (date.getUTCSeconds() >> 1),
    day:
      ((date.getUTCFullYear() - 1980) << 9) |
      ((date.getUTCMonth() + 1) << 5) |
      date.getUTCDate(),
  };
}

/** The fields a local header and its central record share. */
type Entry = {
  name: Buffer;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  offset: number;
  directory: boolean;
};

function record(
  entry: Entry,
  stamp: ReturnType<typeof dosTimestamp>,
  central: boolean,
): Buffer {
  const header = Buffer.alloc(central ? 46 : 30);
  header.writeUInt32LE(central ? 0x02014b50 : 0x04034b50, 0);
  let at = 4;
  const u16 = (value: number) => (at = header.writeUInt16LE(value, at));
  const u32 = (value: number) => (at = header.writeUInt32LE(value, at));
  if (central) u16(MADE_ON_UNIX | 20);
  u16(20);
  u16(UTF8_NAMES);
  u16(entry.method);
  u16(stamp.time);
  u16(stamp.day);
  u32(entry.crc);
  u32(entry.compressedSize);
  u32(entry.size);
  u16(entry.name.length);
  u16(0);
  if (central) {
    u16(0);
    u16(0);
    u16(0);
    u16(entry.directory ? 0x10 : 0);
    u16(entry.directory ? DIRECTORY_MODE : FILE_MODE);
    u32(entry.offset);
  }
  return Buffer.concat([header, entry.name]);
}

/**
 * Streams a ZIP of the plan; each blob is read only when the archive reaches
 * it, and one that is gone by then (null) is left out.
 */
export function createArchiveStream(input: {
  /** Wrapper directory; without one the files sit at the archive root. */
  rootName?: string;
  plan: ArchivePlan;
  date: Date;
  readBlob: (file: ArchiveBlob) => Promise<Buffer | null>;
}): Readable {
  const { plan, date, readBlob } = input;
  const prefix = input.rootName ? `${safeArchivePath(input.rootName)}/` : "";
  // Every name is checked before the first byte is written.
  const directories = plan.directories.map(
    (directory) =>
      `${safeArchivePath(`${prefix}${safeArchivePath(directory)}`)}/`,
  );
  const files = plan.files.map((file) => ({
    file,
    name: safeArchivePath(
      `${file.archiveRoot ? "" : prefix}${safeArchivePath(file.path)}`,
    ),
  }));
  const stamp = dosTimestamp(date);

  async function* archive() {
    const written: Entry[] = [];
    const present = new Set<string>();
    let offset = 0;
    function* add(name: string, data?: { bytes: Buffer; packed: Buffer }) {
      if (written.length >= MAX_ENTRIES)
        throw new Error("Too many archive entries");
      const entry: Entry = {
        name: Buffer.from(name),
        method: data ? 8 : 0,
        crc: data ? crc32(data.bytes) : 0,
        compressedSize: data?.packed.length ?? 0,
        size: data?.bytes.length ?? 0,
        offset,
        directory: !data,
      };
      written.push(entry);
      const header = record(entry, stamp, false);
      offset += header.length + entry.compressedSize;
      yield header;
      if (data) yield data.packed;
    }
    /** The folder entries leading to `name`, each written once. */
    function* folders(name: string) {
      const segments = name.split("/").slice(0, -1);
      for (let length = 1; length <= segments.length; length++) {
        const folder = `${segments.slice(0, length).join("/")}/`;
        if (present.has(folder)) continue;
        present.add(folder);
        yield* add(folder);
      }
    }
    yield* folders(prefix);
    for (const directory of directories) yield* folders(directory);
    for (const { file, name } of files) {
      const bytes = file.bytes ? Buffer.from(file.bytes) : await readBlob(file);
      if (!bytes) continue;
      yield* folders(name);
      yield* add(name, { bytes, packed: await deflate(bytes, { level: 6 }) });
    }
    const centralOffset = offset;
    for (const entry of written) {
      const header = record(entry, stamp, true);
      offset += header.length;
      yield header;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(written.length, 8);
    end.writeUInt16LE(written.length, 10);
    end.writeUInt32LE(offset - centralOffset, 12);
    end.writeUInt32LE(centralOffset, 16);
    yield end;
  }

  return Readable.from(archive(), { objectMode: false });
}
