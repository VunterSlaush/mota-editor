import type {
  AgentMode,
  AutoCompactPolicy,
  PermissionPolicy,
} from "../entities/agentSettings";
import type { CommandConfig } from "../entities/commandConfig";
import type { CommandSequence } from "../entities/commandSequence";
import type { McpServerConfig, ProjectMcpOverrides } from "../entities/mcpServer";
import type { ProviderId } from "../entities/provider";
import type { ProvisionEntry, WorktreeSettings } from "../entities/worktree";

/**
 * Ports layer — persistence and OS-interaction boundaries.
 * Owned by the core; implemented at the edges.
 */

/** Snapshot of the workspace that survives restarts. */
export interface PersistedProject {
  readonly id: string;
  readonly path: string;
  readonly provider: ProviderId;
  readonly mode?: AgentMode;
  readonly permission?: PermissionPolicy;
  readonly model?: string;
  readonly effort?: string;
  /** The name the user gave this tab, if any. */
  readonly label?: string;
  /**
   * Grouping colour id. A plain string, not `TabColorId`: this comes out
   * of a file, so whether it still names a colour is decided by the guard
   * at restore rather than asserted by the type.
   */
  readonly color?: string;
  readonly verbose?: boolean;
  readonly providerSessions: Readonly<Partial<Record<ProviderId, string>>>;
  /**
   * The transcript this tab's chat was writing to. Restored so that a
   * conversation the agent is STILL in keeps appending to its own
   * history entry instead of starting one per app run.
   */
  readonly historySessionId?: string;
  /** Per-project MCP on/off overrides, by server id. */
  readonly mcpOverrides?: ProjectMcpOverrides;
  /** This project's own worktree heavy-folder list; absent follows the default. */
  readonly provisioningOverride?: readonly ProvisionEntry[];
  /** Main-checkout path when this project is a linked git worktree. */
  readonly worktreeOf?: string;
  /**
   * The subtask scope, when this tab is one. Plain strings, not
   * `SubtaskScope`: it comes out of a file, so the guard at restore
   * decides what it still means — and fails closed to read-only.
   */
  readonly subtask?: {
    readonly access: string;
    readonly boundaries?: readonly string[];
  };
  /** This project's named boundary areas; unusable entries are dropped
   *  at restore rather than trusted by the type. */
  readonly boundaryPresets?: readonly {
    readonly id: string;
    readonly name: string;
    readonly boundaries: readonly string[];
  }[];
}

/**
 * App-wide preferences as written to disk. Every field is optional: a
 * workspace file written by an older build must still load.
 */
export interface PersistedSettings {
  readonly defaultProvider?: ProviderId;
  readonly defaultMode?: AgentMode;
  readonly defaultPermission?: PermissionPolicy;
  readonly defaultModel?: Readonly<Partial<Record<ProviderId, string>>>;
  readonly defaultEffort?: Readonly<Partial<Record<ProviderId, string>>>;
  readonly commandConfigs?: Readonly<Record<string, CommandConfig>>;
  /** Validated at restore rather than trusted: a hand-edited or older
   *  row that cannot run would sit in the palette doing nothing. */
  readonly commandSequences?: readonly CommandSequence[];
  readonly mcpServers?: readonly McpServerConfig[];
  readonly autoCompactThreshold?: number;
  readonly autoCompact?: AutoCompactPolicy;
  readonly theme?: string;
  readonly zoomLevel?: number;
  /** Partial too: a field added after this file was written is defaulted. */
  readonly worktrees?: Partial<WorktreeSettings>;
  readonly terminalShell?: string;
  readonly terminalFontSize?: number;
  readonly terminalSuggestions?: boolean;
  readonly remoteControl?: boolean;
  readonly alertChannel?: string;
  /** Absent in a file from before folders were asked about (ADR-0033). */
  readonly trustedFolders?: readonly string[];
}

export interface PersistedWorkspace {
  readonly projects: readonly PersistedProject[];
  readonly activeTabId: string | null;
  readonly settings?: PersistedSettings;
}

/** A workspace as it could be read. */
export interface LoadedWorkspace extends PersistedWorkspace {
  /** A sentence for the user, when it is not the one last saved. */
  readonly trouble?: string;
}

export interface WorkspaceStore {
  /** Null on the very first launch. */
  load(): Promise<LoadedWorkspace | null>;
  save(workspace: PersistedWorkspace): Promise<void>;
}

export interface FolderPicker {
  /** Returns the chosen folder path, or null if the user cancelled. */
  pickFolder(): Promise<string | null>;
}

export interface TrustPrompt {
  /** Whether the user vouches for what is in this folder (ADR-0033). */
  ask(path: string): Promise<boolean>;
}

export interface FilePicker {
  /** Returns the chosen file paths; empty if the user cancelled. */
  pickFiles(): Promise<string[]>;
}

export interface PastedImageStore {
  /**
   * Persist image bytes pasted into the composer and return the saved
   * file's full path. Attachments travel as paths everywhere (chips,
   * queue, transcript, agent prompt), so a paste becomes a file first.
   */
  saveImage(bytes: Uint8Array, mimeType: string): Promise<string>;
}
