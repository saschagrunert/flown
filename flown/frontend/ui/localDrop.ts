/**
 * What a drop on Your flights holds (ui/localFlights.ts): the files, those
 * in the folders dropped among them, and whether an aircraft file of them
 * is kept already.
 */

import { readFileBytes } from "../services/localStore";
import { logError } from "../utils/logger";
import { ACCEPTED, AIRCRAFT_FILE, aircraftNumber } from "./localMessages";

/** What a drop hands over: files, and folders by their entries (dropped) */
export type Dropped = FileList | readonly (File | FileSystemEntry)[];

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

/** The entries of a folder, read in the parts the browser hands out */
async function entriesOf(
  folder: FileSystemDirectoryEntry,
): Promise<FileSystemEntry[]> {
  const reader = folder.createReader();
  const entries: FileSystemEntry[] = [];
  for (;;) {
    const part = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (!part.length) return entries;
    entries.push(...part);
  }
}

/**
 * The files before the folders: an aircraft.json in a folder comes after
 * the one around it, and wins over it (aircraftName)
 */
const foldersLast = (
  a: File | FileSystemEntry,
  b: File | FileSystemEntry,
): number =>
  +!!(a as FileSystemEntry).isDirectory - +!!(b as FileSystemEntry).isDirectory;

/**
 * The files of a drop: those dropped, and those in the folders dropped,
 * however deep, each folder's before those of the folders in it. Of a
 * folder only what the build takes: it holds other files too, which are
 * no mistake of the visitor's, and not its .git, which holds no flights
 * and thousands of objects (the site build leaves it out too,
 * validation.list_kml_files). What could not be read is named in
 * `unreadable`.
 */
export async function filesOf(
  dropped: Dropped,
  unreadable: string[],
): Promise<File[]> {
  const files: File[] = [];
  const walk = async (entry: FileSystemEntry, top: boolean): Promise<void> => {
    try {
      if (entry.isDirectory) {
        if (!top && entry.name === ".git") return;
        const entries = await entriesOf(entry as FileSystemDirectoryEntry);
        for (const inner of entries.sort(foldersLast)) await walk(inner, false);
      } else if (
        top ||
        ACCEPTED.test(entry.name) ||
        entry.name === AIRCRAFT_FILE
      ) {
        files.push(await fileOf(entry as FileSystemFileEntry));
      }
    } catch (error) {
      logError(`Could not read ${entry.name}:`, error);
      unreadable.push(entry.name);
    }
  };
  for (const item of Array.from(dropped).sort(foldersLast)) {
    if ("isDirectory" in item) await walk(item, true);
    else files.push(item);
  }
  return files;
}

/**
 * The aircraft file kept that `file` is, dropped again: of the same bytes,
 * not only of the same size, which one with a model renamed has as well
 */
export async function keptAs(
  file: File,
  names: Iterable<string>,
): Promise<string | undefined> {
  try {
    const text = await file.text();
    for (const name of names) {
      const kept = aircraftNumber(name) && (await readFileBytes(name));
      if (kept && (await kept.text()) === text) return name;
    }
  } catch {
    // Taken for another: one that cannot be read is said so as it is kept
  }
  return undefined;
}
