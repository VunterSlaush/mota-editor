import { invoke } from "@tauri-apps/api/core";
import type {
  ProjectFile,
  ProjectFiles,
  ProjectText,
} from "../../core/ports/projectFiles";

/** Interface adapter — the project's disk behind the Rust backend. */
export class TauriProjectFiles implements ProjectFiles {
  async walk(projectPath: string): Promise<string[]> {
    return invoke<string[]>("list_folder_files", { projectPath });
  }

  async readText({ projectPath, path }: ProjectFile): Promise<ProjectText | null> {
    return invoke<ProjectText | null>("read_project_text", { projectPath, path });
  }

  async writeText(
    { projectPath, path }: ProjectFile,
    text: string,
    replacing: string | null,
  ): Promise<string | null> {
    return invoke<string | null>("write_project_text", {
      projectPath,
      path,
      text,
      replacing,
    });
  }
}
