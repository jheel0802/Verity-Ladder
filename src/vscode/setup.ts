import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { CATALOG, configFromProfile, DetectedTools, emptyProfile, parseConfig, parseEnvFile, ToolProfile, LadderConfig, withLevels } from '../core';

export const KEYS_FILE = path.join(os.homedir(), '.verity', 'keys.env');
// Files from before the rename to Verity Ladder (it was called AI Triage). Still read, never written.
const LEGACY_DIR = path.join(os.homedir(), '.triage');
const LEGACY_KEYS_FILE = path.join(LEGACY_DIR, 'keys.env');
const LEGACY_TOOLS_FILE = path.join(LEGACY_DIR, 'tools.json');
/** Project config file names, newest first. */
export const CONFIG_NAMES = ['.verity.json', '.triage.json'];
/** What this computer has: local models, which keys exist (names only), model ratings. Shared by every project. */
export const TOOLS_FILE = path.join(os.homedir(), '.verity', 'tools.json');
export const COMMON_KEYS = CATALOG.map((c) => c.key);

export function loadProfile(): ToolProfile | undefined {
  try {
    // Until setup saves a new one, what the earlier version found and rated is used.
    const file = fs.existsSync(TOOLS_FILE) ? TOOLS_FILE : LEGACY_TOOLS_FILE;
    const p = JSON.parse(fs.readFileSync(file, 'utf8')) as ToolProfile;
    return { ...emptyProfile(), ...p, ratings: p.ratings ?? {}, keys: p.keys ?? [] };
  } catch {
    return undefined;
  }
}

export function saveProfile(p: ToolProfile) {
  fs.mkdirSync(path.dirname(TOOLS_FILE), { recursive: true });
  fs.writeFileSync(TOOLS_FILE, JSON.stringify(p, null, 2) + '\n');
}

/** Look at this computer again; ratings and switched-off choices are kept. */
export async function detectProfile(resolveKey: (n: string) => Promise<string | undefined>, previous = loadProfile()): Promise<ToolProfile> {
  const [ollama, claude] = await Promise.all([detectOllama(), detectClaudeCli()]);
  const keys: string[] = [];
  for (const c of CATALOG) if (await resolveKey(c.key)) keys.push(c.id);
  const copilot = !!(vscode.extensions.getExtension('GitHub.copilot') || vscode.extensions.getExtension('GitHub.copilot-chat'));
  const prev = previous ?? emptyProfile();
  const chosen = prev.ollama?.chosen && ollama?.models.includes(prev.ollama.chosen) ? prev.ollama.chosen : undefined;
  return {
    ...prev,
    detectedAt: new Date().toISOString(),
    ollama: ollama ? { running: true, models: ollama.models, chosen } : { running: false, models: [] },
    claudeCli: { found: !!claude, path: claude && claude !== 'claude' ? claude : undefined },
    copilot,
    keys,
  };
}

export function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function readKeysFile(): Record<string, string> {
  try {
    const read = (f: string) => (fs.existsSync(f) ? parseEnvFile(fs.readFileSync(f, 'utf8')) : {});
    return { ...read(LEGACY_KEYS_FILE), ...read(KEYS_FILE) };
  } catch {
    return {};
  }
}

/** Key values come from VS Code secret storage, then ~/.verity/keys.env, then the environment. Never from .verity.json. */
export function makeKeyResolver(secrets: vscode.SecretStorage) {
  return async (name: string): Promise<string | undefined> =>
    (await secrets.get(`verityLadder.${name}`)) ||
    (await secrets.get(`aiTriage.${name}`)) || // saved before the rename
    readKeysFile()[name] ||
    process.env[name] ||
    undefined;
}

async function detectOllama(): Promise<DetectedTools['ollama']> {
  try {
    const res = await fetch('http://localhost:11434/api/tags', { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return undefined;
    const j: any = await res.json();
    return { models: (j.models ?? []).map((m: any) => m.name as string) };
  } catch {
    return undefined;
  }
}

function runsOk(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(cmd, ['--version'], { timeout: 4000, shell: process.platform === 'win32' }, (err) => resolve(!err));
  });
}

/**
 * VS Code started from the Dock on macOS does not see the shell's PATH, so also look where
 * Claude Code is usually installed. Returns "claude" if it is on the PATH, else a full path.
 */
async function detectClaudeCli(): Promise<string | undefined> {
  if (await runsOk('claude')) return 'claude';
  const home = os.homedir();
  const candidates = [
    path.join(home, '.local', 'bin', 'claude'),
    path.join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ];
  try {
    const nvm = path.join(home, '.nvm', 'versions', 'node');
    for (const v of fs.readdirSync(nvm)) candidates.push(path.join(nvm, v, 'bin', 'claude'));
  } catch {
    /* no nvm */
  }
  for (const c of candidates) if (fs.existsSync(c) && (await runsOk(c))) return c;
  return undefined;
}

export async function detectTools(resolveKey: (n: string) => Promise<string | undefined>): Promise<DetectedTools> {
  const [ollama, claudeFound] = await Promise.all([detectOllama(), detectClaudeCli()]);
  const claudeCli = !!claudeFound;
  const claudePath = claudeFound && claudeFound !== 'claude' ? claudeFound : undefined;
  const keys: string[] = [];
  for (const k of COMMON_KEYS) if (await resolveKey(k)) keys.push(k);
  return { ollama, claudeCli, claudePath, keys };
}

export class ConfigManager {
  private detected?: DetectedTools;
  private cached?: { config: LadderConfig; fromFile: boolean; errors: string[] };
  /** When .verity.json was last read, so edits made outside VS Code are picked up too. */
  private cachedMtime = 0;

  constructor(private resolveKey: (n: string) => Promise<string | undefined>) {
    vscode.workspace.onDidSaveTextDocument((d) => {
      if (CONFIG_NAMES.includes(path.basename(d.fileName))) this.cached = undefined;
    });
  }

  configPath(): string | undefined {
    const root = workspaceRoot();
    if (!root) return undefined;
    // A project set up before the rename keeps working with its .triage.json until it has a .verity.json.
    const existing = CONFIG_NAMES.map((n) => path.join(root, n)).find((f) => fs.existsSync(f));
    return existing ?? path.join(root, CONFIG_NAMES[0]);
  }

  async detect(force = false): Promise<DetectedTools> {
    if (!this.detected || force) this.detected = await detectTools(this.resolveKey);
    return this.detected;
  }

  /** The computer's profile; detected (without rating) and saved the first time it is needed. */
  async profile(): Promise<ToolProfile> {
    const p = loadProfile();
    if (p) return p;
    const fresh = await detectProfile(this.resolveKey);
    saveProfile(fresh);
    return fresh;
  }

  async load(): Promise<{ config: LadderConfig; fromFile: boolean; errors: string[] }> {
    const p = this.configPath();
    const mtimeOf = (f?: string) => {
      try {
        return f ? fs.statSync(f).mtimeMs : 0;
      } catch {
        return 0;
      }
    };
    // Re-read when either the project's .verity.json or this computer's tools.json changed.
    const mtime = mtimeOf(p) * 1e3 + mtimeOf(TOOLS_FILE);
    if (this.cached && mtime === this.cachedMtime) return this.cached;
    const profile = await this.profile();
    this.cachedMtime = mtimeOf(p) * 1e3 + mtimeOf(TOOLS_FILE);
    const fallback = configFromProfile(profile);
    if (p && fs.existsSync(p)) {
      try {
        const r = parseConfig(JSON.parse(fs.readFileSync(p, 'utf8')), fallback);
        r.config.tiers = withLevels(r.config.tiers, profile);
        this.cached = { config: r.config, fromFile: true, errors: r.errors };
      } catch (e) {
        this.cached = { config: fallback, fromFile: false, errors: [`.verity.json is not valid JSON: ${(e as Error).message}`] };
      }
    } else {
      this.cached = { config: fallback, fromFile: false, errors: [] };
    }
    return this.cached;
  }

  invalidate() {
    this.cached = undefined;
  }
}
