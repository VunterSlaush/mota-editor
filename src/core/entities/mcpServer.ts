import type { ProviderId } from "./provider";

/**
 * Entities layer — an MCP server the workbench hands to an agent.
 *
 * ACP passes these when a session is created, so the agent gains the
 * server's tools for that conversation. The protocol offers no way to
 * READ BACK what the vendor CLI already loaded from its own config, so
 * this list is what Mota injects — never a full picture of the agent's
 * tools.
 */
export interface McpServerConfig {
  readonly id: string;
  /** Name the agent will show the tools under. */
  readonly name: string;
  /** How the agent reaches it. Absent means stdio, which is all there
   *  was when the earliest saved servers were written. */
  readonly transport?: McpTransport;
  // — stdio: a program the agent starts —
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  // — http: a server already running somewhere —
  readonly url?: string;
  /** Values may name environment variables as `${NAME}`, filled in when
   *  the agent starts, so a token need not be saved with the settings. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Providers this server is switched on for. */
  readonly enabledFor: readonly ProviderId[];
}

export type McpTransport = "stdio" | "http";

/**
 * The same server as the AGENT needs it: the id and the per-provider
 * toggles are the workbench's bookkeeping and mean nothing over ACP.
 */
export type McpServerSpec = StdioServerSpec | HttpServerSpec;

export interface StdioServerSpec {
  readonly type: "stdio";
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export interface HttpServerSpec {
  readonly type: "http";
  readonly name: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** What to hand over for a server, by how it is reached. */
export function serverSpec(server: McpServerConfig): McpServerSpec {
  const { name, command, args, env, url = "", headers = {} } = server;
  return server.transport === "http"
    ? { type: "http", name, url: url.trim(), headers }
    : { type: "stdio", name, command, args, env };
}

/**
 * Which servers a project overrides, by server id.
 *
 * Absent means "follow the provider toggle" — the common case, and the
 * reason this is a sparse map rather than a full list. A server is a
 * fixed tax on every request of every session it is enabled for, so one
 * needed in a single repo should not be paid for in the other six.
 */
export type ProjectMcpOverrides = Readonly<Record<string, boolean>>;

export function isEnabledFor(server: McpServerConfig, provider: ProviderId): boolean {
  return server.enabledFor.includes(provider);
}

/** The provider toggle, unless this project overrode it. */
export function isEnabledForProject(
  server: McpServerConfig,
  provider: ProviderId,
  overrides: ProjectMcpOverrides | undefined,
): boolean {
  return overrides?.[server.id] ?? isEnabledFor(server, provider);
}

/**
 * The servers to hand a provider's agent, stripped to what the agent
 * needs. Unrunnable rows are dropped here rather than at the boundary:
 * a half-typed server is a draft, not a tool.
 */
export function serversForProvider(
  servers: readonly McpServerConfig[],
  provider: ProviderId,
  overrides?: ProjectMcpOverrides,
): McpServerSpec[] {
  return servers
    .filter(
      (server) => isEnabledForProject(server, provider, overrides) && isRunnable(server),
    )
    .map(serverSpec);
}

/** A server with one provider switched on or off. */
export function withProviderToggled(
  server: McpServerConfig,
  provider: ProviderId,
  enabled: boolean,
): McpServerConfig {
  const without = server.enabledFor.filter((p) => p !== provider);
  return { ...server, enabledFor: enabled ? [...without, provider] : without };
}

/** Blank rows would reach the agent as a server it cannot launch. */
export function isRunnable(server: McpServerConfig): boolean {
  if (server.name.trim().length === 0) return false;
  return server.transport === "http"
    ? /^https?:\/\/[^/]/i.test((server.url ?? "").trim())
    : server.command.trim().length > 0;
}

/** Headers as typed, one `Name: value` to a line. A line still being
 *  typed has no colon yet and is simply not a header so far. */
export function parseHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    const name = line.slice(0, colon).trim();
    if (colon > 0 && name) headers[name] = line.slice(colon + 1).trim();
  }
  return headers;
}

export function formatHeaders(headers: Readonly<Record<string, string>>): string {
  return Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");
}

/** The headers that hold a secret in the open: named like one, and not
 *  read from the environment. Worth a word, since settings are a plain
 *  file on disk. */
export function exposedSecrets(server: McpServerConfig): string[] {
  return Object.entries(server.headers ?? {})
    .filter(
      ([name, value]) =>
        /auth|token|key|secret|cookie/i.test(name) &&
        value !== "" &&
        !value.includes("${"),
    )
    .map(([name]) => name);
}
