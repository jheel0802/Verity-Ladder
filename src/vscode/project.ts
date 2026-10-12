import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { cleanNotes, configFromProfile, LEVEL_TEXT, NOTES_TEMPLATE, TierConfig, withLevels } from '../core';
import { ConfigManager, workspaceRoot } from './setup';
import { tierLabel } from './tasks';

// Per project: settings live in .verity.json (only what the person changed), notes in .verity/context.md.

export function notesFile(): string | undefined {
  const root = workspaceRoot();
  if (!root) return undefined;
  const current = path.join(root, '.verity', 'context.md');
  const legacy = path.join(root, '.triage', 'context.md'); // notes written before the rename
  return !fs.existsSync(current) && fs.existsSync(legacy) ? legacy : current;
}

let notesCache: { file: string; mtime: number; text: string } | undefined;

/** The project notes to send with requests (re-read when the file changes). */
export function readProjectNotes(): string {
  const f = notesFile();
  if (!f) return '';
  try {
    const mtime = fs.statSync(f).mtimeMs;
    if (notesCache?.file === f && notesCache.mtime === mtime) return notesCache.text;
    const text = cleanNotes(fs.readFileSync(f, 'utf8'));
    notesCache = { file: f, mtime, text };
    return text;
  } catch {
    return '';
  }
}

export async function openNotes() {
  const f = notesFile();
  if (!f) return vscode.window.showWarningMessage('Verity Ladder: open a project folder first.');
  if (!fs.existsSync(f)) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, NOTES_TEMPLATE);
  }
  await vscode.window.showTextDocument(vscode.Uri.file(f));
}

function readFileConfig(p: string): Record<string, any> {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return {};
  }
}

/** Change a few fields of .verity.json, keeping everything else (and creating it with only these fields). */
function updateFileConfig(p: string, change: (c: Record<string, any>) => void) {
  const c = fs.existsSync(p) ? readFileConfig(p) : {};
  change(c);
  fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n');
}

/** Test commands that would work here, from what is in the project. */
function suggestTestCommands(root: string): { lang: string; cmd: string; why: string }[] {
  const out: { lang: string; cmd: string; why: string }[] = [];
  for (const sub of ['', 'backend', 'server', 'api']) {
    for (const v of ['venv', '.venv', 'env']) {
      const py = path.join(root, sub, v, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
      if (fs.existsSync(py)) {
        const rel = path.join(v, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
        out.push({ lang: 'python', cmd: `${sub ? `cd ${sub} && ` : ''}${rel} -m pytest \${file} -q`, why: `pytest with ${path.join(sub, v)}` });
      }
    }
  }
  if (!out.some((o) => o.lang === 'python')) out.push({ lang: 'python', cmd: 'python -m pytest ${file} -q', why: 'pytest with the python on your PATH' });
  for (const sub of ['', 'frontend', 'web', 'client', 'app']) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, sub, 'package.json'), 'utf8'));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const cd = sub ? `cd ${sub} && ` : '';
      if (deps.vitest) out.push({ lang: 'javascript', cmd: `${cd}npx vitest run \${file}`, why: `vitest in ${sub || 'the root'}` });
      else if (deps.jest) out.push({ lang: 'javascript', cmd: `${cd}npx jest \${file}`, why: `jest in ${sub || 'the root'}` });
    } catch {
      /* no package.json there */
    }
  }
  return out;
}

/** Every tier this project could use, before its own choices (skipped models, no paid). */
async function availableTiers(configs: ConfigManager, file: Record<string, any>): Promise<TierConfig[]> {
  const profile = await configs.profile();
  const base = Array.isArray(file.tiers) ? (file.tiers as TierConfig[]).filter((t) => t.enabled !== false) : configFromProfile(profile).tiers;
  return withLevels(base, profile).filter((t) => t.provider !== 'builtin');
}

export async function projectSettings(configs: ConfigManager) {
  const root = workspaceRoot();
  const p = configs.configPath();
  if (!root || !p) return vscode.window.showWarningMessage('Verity Ladder: open a project folder first.');
  for (;;) {
    const file = fs.existsSync(p) ? readFileConfig(p) : {};
    const tiers = await availableTiers(configs, file);
    const skip = new Set<string>(file.skipTiers ?? []);
    const used = tiers.filter((t) => !skip.has(t.name) && (file.allowPaid !== false || !t.paid));
    const tc = file.testCommand;
    const tcText = !tc ? 'not set: features and tests cannot be checked' : typeof tc === 'string' ? tc : Object.entries(tc).map(([k, v]) => `${k}: ${v}`).join(' · ');
    const notes = readProjectNotes();
    type Item = vscode.QuickPickItem & { id: string };
    const items: Item[] = [
      { id: 'notes', label: '$(note) Project notes', description: notes ? `${notes.split('\n').length} lines, sent with every request` : 'none yet: conventions, versions, things models get wrong' },
      { id: 'tests', label: '$(beaker) Test command', description: tcText },
      { id: 'models', label: '$(server) Models for this project', description: `${used.map((t) => t.name).join(', ') || 'none'}${used.length < tiers.length ? ` (${tiers.length - used.length} switched off)` : ''}` },
      { id: 'paid', label: '$(credit-card) Paid models', description: file.allowPaid === false ? 'never in this project' : 'allowed when free models fail' },
      { id: 'json', label: '$(json) Open .verity.json', description: 'advanced: every setting by hand' },
      { id: 'done', label: '$(check) Done' },
    ];
    const pick = await vscode.window.showQuickPick(items, { title: `Verity Ladder: settings for ${path.basename(root)}`, ignoreFocusOut: true });
    if (!pick || pick.id === 'done') break;
    if (pick.id === 'notes') {
      await openNotes();
      break;
    }
    if (pick.id === 'json') {
      if (!fs.existsSync(p)) fs.writeFileSync(p, '{}\n');
      await vscode.window.showTextDocument(vscode.Uri.file(p));
      break;
    }
    if (pick.id === 'tests') {
      const sugg = suggestTestCommands(root);
      const lang = await vscode.window.showQuickPick(
        [...new Set(['python', 'javascript', ...sugg.map((s) => s.lang)])].map((l) => ({ label: l, description: typeof tc === 'object' && tc?.[l] ? tc[l] : 'not set' })),
        { title: 'Verity Ladder: test command for which language? (JavaScript covers TypeScript too)' },
      );
      if (!lang) continue;
      const options = [
        ...sugg.filter((s) => s.lang === lang.label).map((s) => ({ label: s.cmd, description: s.why })),
        { label: '$(edit) Type my own…', description: '${file} is replaced by the test file' },
        { label: '$(trash) Remove it', description: '' },
      ];
      const choice = await vscode.window.showQuickPick(options, { title: `Verity Ladder: how are ${lang.label} tests run here?` });
      if (!choice) continue;
      let cmd: string | undefined = choice.label;
      if (choice.label.startsWith('$(edit)')) {
        cmd = await vscode.window.showInputBox({ prompt: 'Test command, run from the project folder. ${file} is replaced by the test file.', value: typeof tc === 'object' ? tc?.[lang.label] ?? '' : '', ignoreFocusOut: true });
        if (!cmd) continue;
      }
      updateFileConfig(p, (c) => {
        const cur = typeof c.testCommand === 'object' && c.testCommand ? c.testCommand : typeof c.testCommand === 'string' ? { python: c.testCommand, javascript: c.testCommand } : {};
        if (choice.label.startsWith('$(trash)')) delete cur[lang.label];
        else cur[lang.label] = cmd;
        c.testCommand = Object.keys(cur).length ? cur : undefined;
      });
    }
    if (pick.id === 'models') {
      const chosen = await vscode.window.showQuickPick(
        tiers.map((t) => ({
          label: t.name,
          description: `${tierLabel(t)}${t.paid ? ', paid' : ', free'}`,
          detail: t.level ? LEVEL_TEXT[t.level] : 'not rated',
          picked: !skip.has(t.name),
        })),
        { title: 'Verity Ladder: models this project may use (cheapest first)', canPickMany: true, ignoreFocusOut: true },
      );
      if (!chosen) continue;
      if (!chosen.length) {
        vscode.window.showWarningMessage('Verity Ladder: keep at least one model.');
        continue;
      }
      const keep = new Set(chosen.map((c) => c.label));
      updateFileConfig(p, (c) => {
        const off = tiers.filter((t) => !keep.has(t.name)).map((t) => t.name);
        c.skipTiers = off.length ? off : undefined;
      });
    }
    if (pick.id === 'paid') {
      updateFileConfig(p, (c) => {
        c.allowPaid = c.allowPaid === false ? undefined : false;
      });
    }
    configs.invalidate();
  }
  configs.invalidate();
}
