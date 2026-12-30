/** One of a project's files. */
export interface ProjectFile {
  readonly projectPath: string;
  /** Project-relative with forward slashes, as `walk` lists it. A path the
   *  agent gave in full works too, as long as it is inside the project. */
  readonly path: string;
}

/** What is in a file, and a mark that changes when that does. */
export interface ProjectText {
  readonly text: string;
  readonly version: string;
}

/**
 * Port — the files in a folder, on the disk itself.
 *
 * The listing is the disk's for a repository and a plain folder alike. Git
 * could answer it, and once did, but it answers with `.gitignore` applied:
 * no `.env`, nothing under `dist/`, and no way to ask again. The disk knows
 * what is actually there.
 */
export interface ProjectFiles {
  /**
   * Every file under `projectPath`, as project-relative paths with forward
   * slashes. Heavy folders nobody browses (`node_modules`, build output)
   * are skipped, and a folder that cannot be read is simply empty: an
   * unreadable directory is a normal state, not an error.
   */
  walk(projectPath: string): Promise<string[]>;
  /** Null when the file is not text, or too long to be read as such.
   *  Rejects, saying why, when it cannot be read at all. */
  readText(file: ProjectFile): Promise<ProjectText | null>;
  /**
   * Resolves with the version now on the disk. `replacing` is the version
   * this is meant to take the place of: when the disk has another one by
   * now nothing is written, and the answer is null. Null as `replacing`
   * takes the place of anything.
   */
  writeText(
    file: ProjectFile,
    text: string,
    replacing: string | null,
  ): Promise<string | null>;
}
