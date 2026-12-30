import { invoke } from "@tauri-apps/api/core";
import type { SessionStats } from "../../core/entities/insights";
import type {
  ExternalSessionMeta,
  PersistedTranscript,
  SessionKeywords,
  TranscriptMeta,
  TranscriptStore,
} from "../../core/ports/transcriptStore";
import { InTurn } from "./inTurn";

/** Interface adapter — session-history persistence via the Rust backend. */
export class TauriTranscriptStore implements TranscriptStore {
  private readonly saves = new InTurn();

  async save(projectPath: string, transcript: PersistedTranscript): Promise<void> {
    const { id } = transcript;
    const json = JSON.stringify(transcript);
    await this.saves.run(() => invoke("save_session", { projectPath, id, json }));
  }

  async list(projectPath: string): Promise<TranscriptMeta[]> {
    return invoke<TranscriptMeta[]>("list_sessions", { projectPath });
  }

  async keywords(projectPath: string): Promise<SessionKeywords[]> {
    return invoke<SessionKeywords[]>("session_keywords", { projectPath });
  }

  async listExternal(projectPath: string): Promise<ExternalSessionMeta[]> {
    return invoke<ExternalSessionMeta[]>("list_external_sessions", { projectPath });
  }

  async load(projectPath: string, id: string): Promise<PersistedTranscript | null> {
    const raw = await invoke<string | null>("load_session", { projectPath, id });
    if (!raw) return null;
    try {
      return JSON.parse(raw) as PersistedTranscript;
    } catch {
      return null;
    }
  }

  async remove(projectPath: string, id: string): Promise<void> {
    await invoke("delete_session", { projectPath, id });
  }

  async readPlanFile(projectPath: string, path: string): Promise<string | null> {
    return invoke<string | null>("read_plan_file", { projectPath, path });
  }

  async listStats(knownProjects: readonly string[]): Promise<SessionStats[]> {
    return invoke<SessionStats[]>("list_session_stats", {
      knownProjects: [...knownProjects],
    });
  }
}
