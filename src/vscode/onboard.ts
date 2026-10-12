import * as vscode from 'vscode';
import { CATALOG, CatalogEntry, Level, LEVEL_RANK, LEVEL_TEXT, modelKey, routeSummary, TierConfig, ToolProfile } from '../core';
import { rateTier } from './rate';
import { ConfigManager, detectProfile, loadProfile, saveProfile, TOOLS_FILE, workspaceRoot } from './setup';
import { tierLabel } from './tasks';

interface SetupDeps {
  secrets: vscode.SecretStorage;
  resolveKey: (n: string) => Promise<string | undefined>;
  configs: ConfigManager;
  log: vscode.OutputChannel;
}

type Item = vscode.QuickPickItem & { action?: () => Promise<'again' | 'done' | 'rate' | void> };

const RATE_AGAIN_AFTER_DAYS = 30;

function ratingText(p: ToolProfile, t: Pick<TierConfig, 'provider' | 'baseUrl' | 'model' | 'paid'>): string {
  const r = p.ratings[modelKey(t)];
  if (t.paid) return 'paid: used only when free models fail';
  if (!r) return 'not rated yet';
  return `rated: ${LEVEL_TEXT[r.level]}${r.model && r.model !== t.model ? ` (${r.model})` : ''}`;
}

/** Ask for a key, store it in VS Code's secret storage. Returns true when one was saved. */
async function addKey(secrets: vscode.SecretStorage, c: CatalogEntry): Promise<boolean> {
  const how = await vscode.window.showQuickPick(
    [
      { label: '$(key) I have a key: paste it', value: 'paste' },
      { label: `$(link-external) Get a ${c.free ? 'free ' : ''}key from ${c.name}`, description: c.signupUrl, value: 'open' },
    ],
    { title: `Verity Ladder: add ${c.name}` },
  );
  if (!how) return false;
  if (how.value === 'open') await vscode.env.openExternal(vscode.Uri.parse(c.signupUrl));
  const value = await vscode.window.showInputBox({
    title: `Verity Ladder: ${c.name} key`,
    prompt: `Paste your ${c.name} API key. It is kept in VS Code's secret storage on this computer, never in a project file.`,
    password: true,
    ignoreFocusOut: true,
  });
  if (!value?.trim()) return false;
  await secrets.store(`verityLadder.${c.key}`, value.trim());
  return true;
}

function items(p: ToolProfile, d: SetupDeps): Item[] {
  const off = new Set(p.off ?? []);
  const toggle = (id: string) => async () => {
    const set = new Set(p.off ?? []);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    p.off = [...set];
    saveProfile(p);
    return 'again' as const;
  };
  const out: Item[] = [
    { label: '$(check-all) Done: rate my free models and finish', description: 'free, about a minute per model', action: async () => 'rate' },
    { label: '$(close) Done, skip rating for now', action: async () => 'done' },
    { label: 'Free', kind: vscode.QuickPickItemKind.Separator },
  ];
  // Local models: free and private, but small ones only manage small fixes.
  if (p.ollama?.running && p.ollama.models.length) {
    const chosen = p.ollama.chosen ?? p.ollama.models[0];
    const tier = { provider: 'openai-compatible' as const, baseUrl: 'http://localhost:11434/v1', model: chosen };
    out.push({
      label: `${off.has('ollama') ? '$(circle-slash)' : '$(check)'} Local: ${chosen} (Ollama)`,
      description: off.has('ollama') ? 'switched off' : ratingText(p, tier),
      detail: p.ollama.models.length > 1 ? `${p.ollama.models.length} models installed; choose to switch model or turn local off` : 'choose to turn local off or on',
      action: async () => {
        const pick = await vscode.window.showQuickPick(
          [
            { label: off.has('ollama') ? 'Turn local models on' : 'Turn local models off', value: '' },
            ...p.ollama!.models.map((m) => ({ label: `Use ${m}`, description: ratingText(p, { ...tier, model: m }), value: m })),
          ],
          { title: 'Verity Ladder: local model' },
        );
        if (!pick) return 'again';
        if (!pick.value) return toggle('ollama')();
        p.ollama!.chosen = pick.value;
        saveProfile(p);
        return 'again';
      },
    });
  } else {
    out.push({
      label: '$(add) Local models (Ollama)',
      description: 'not running; free and private, needs a fairly strong computer for more than small fixes',
      action: async () => {
        await vscode.env.openExternal(vscode.Uri.parse('https://ollama.com/download'));
        return 'again';
      },
    });
  }
  const entry = (c: CatalogEntry): Item => {
    const has = p.keys.includes(c.id);
    if (!has) {
      return {
        label: `$(add) Add ${c.name}`,
        description: c.blurb,
        action: async () => ((await addKey(d.secrets, c)) ? 'again' : 'again'),
      };
    }
    return {
      label: `${off.has(c.id) ? '$(circle-slash)' : '$(check)'} ${c.name}`,
      description: off.has(c.id) ? 'switched off' : ratingText(p, { provider: c.provider, baseUrl: c.baseUrl, model: c.model, paid: !c.free }),
      detail: 'choose to turn it off or on, or replace the key',
      action: async () => {
        const pick = await vscode.window.showQuickPick([off.has(c.id) ? 'Turn on' : 'Turn off', 'Replace the key'], { title: `Verity Ladder: ${c.name}` });
        if (pick === 'Replace the key') await addKey(d.secrets, c);
        else if (pick) return toggle(c.id)();
        return 'again';
      },
    };
  };
  out.push(...CATALOG.filter((c) => c.free).map(entry));
  out.push({ label: 'Paid (used only when free models fail, and you stay in control)', kind: vscode.QuickPickItemKind.Separator });
  out.push(...CATALOG.filter((c) => !c.free).map(entry));
  if (p.claudeCli?.found) {
    out.push({
      label: `${off.has('claude-cli') ? '$(circle-slash)' : '$(check)'} Claude Code`,
      description: off.has('claude-cli') ? 'switched off' : 'found on this computer (uses your Claude plan)',
      action: toggle('claude-cli'),
    });
  }
  if (p.copilot) {
    out.push({ label: '$(info) GitHub Copilot is installed', description: 'not used: Verity Ladder works without a Copilot subscription' });
  }
  return out;
}

/** Rate the free tiers this project would use that have no recent rating. */
async function rateFree(d: SetupDeps, p: ToolProfile, tiers: TierConfig[], force: boolean) {
  const stale = (t: TierConfig) => {
    const r = p.ratings[modelKey(t)];
    return !r || force || Date.now() - Date.parse(r.ratedAt) > RATE_AGAIN_AFTER_DAYS * 86_400_000;
  };
  const todo = tiers.filter((t) => t.provider !== 'builtin' && !t.paid && stale(t));
  if (!todo.length) return;
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Verity Ladder: rating your free models (3 small coding tasks each)', cancellable: true },
    async (progress, token) => {
      for (const t of todo) {
        if (token.isCancellationRequested) break;
        d.log.appendLine(`rating ${t.name}: ${tierLabel(t)}`);
        const r = await rateTier(t, d.resolveKey, workspaceRoot() ?? process.cwd(), (m) => progress.report({ message: m }), () => token.isCancellationRequested);
        if (token.isCancellationRequested && !r.results.length) break;
        for (const x of r.results) d.log.appendLine(`  ${x.level} task: ${x.ok ? 'PASS' : 'FAIL'} ${x.detail}`);
        d.log.appendLine(`  => ${LEVEL_TEXT[r.level]} (${r.seconds} s)`);
        p.ratings[modelKey(t)] = r;
        saveProfile(p);
      }
    },
  );
}

/**
 * The setup: look at this computer, show what was found, let the person add free keys or switch things off,
 * rate the free models, then say what will be used for each kind of request.
 */
export async function runSetup(d: SetupDeps, opts: { forceRating?: boolean } = {}) {
  d.log.appendLine(`--- ${new Date().toLocaleTimeString()} setup ---`);
  let p = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Verity Ladder: looking for AI tools on this computer…' },
    () => detectProfile(d.resolveKey),
  );
  saveProfile(p);
  for (;;) {
    const list = items(p, d);
    const pick = await vscode.window.showQuickPick(list, {
      title: 'Verity Ladder: your AI tools',
      placeHolder: 'Add free models to keep more work free. Choose an item to change it.',
      ignoreFocusOut: true,
    });
    if (!pick) return;
    const r = await pick.action?.();
    if (r === 'done' || r === 'rate') {
      d.configs.invalidate();
      if (r === 'rate') {
        const { config } = await d.configs.load();
        await rateFree(d, p, config.tiers, !!opts.forceRating);
      }
      break;
    }
    // Something changed (a key, a switch): look again so the list is current.
    p = await detectProfile(d.resolveKey, loadProfile() ?? p);
    saveProfile(p);
    d.configs.invalidate();
  }
  d.configs.invalidate();
  await showSummary(d);
}

/** What will be used for each kind of request, and a nudge when nothing free can do the bigger jobs. */
export async function showSummary(d: SetupDeps) {
  const { config, fromFile } = await d.configs.load();
  const p = loadProfile();
  const rows = routeSummary(config.tiers);
  d.log.appendLine(`Tools file: ${TOOLS_FILE}${fromFile ? ' (this project also has its own .verity.json, which sets the tiers)' : ''}`);
  for (const t of config.tiers.filter((x) => x.provider !== 'builtin')) {
    d.log.appendLine(`  ${t.name}: ${tierLabel(t)}${t.paid ? ', paid' : ', free'}${t.level ? `, ${LEVEL_TEXT[t.level]}` : ', not rated'}`);
  }
  for (const r of rows) d.log.appendLine(`  ${r.type}: starts with ${r.first ?? 'nothing available'}`);
  d.log.show(true);

  const free = config.tiers.filter((t) => t.provider !== 'builtin' && !t.paid);
  const freeFeature = free.some((t) => t.level && LEVEL_RANK[t.level as Level] >= LEVEL_RANK.feature);
  const line = rows.map((r) => `${r.type}: ${r.first ?? 'none'}`).join(' · ');
  if (!free.length || !freeFeature) {
    const groq = CATALOG.find((c) => c.id === 'groq')!;
    const has = p?.keys.includes('groq');
    const choice = await vscode.window.showWarningMessage(
      !free.length
        ? 'Verity Ladder: no free models yet, so every request would use a paid model. Groq is free and takes about a minute to set up.'
        : `Verity Ladder: none of your free models can build whole features yet, so features would use a paid model. ${has ? 'Try another free provider.' : 'Groq is free and its gpt-oss-120b built features in our tests.'}`,
      { detail: line },
      has ? 'Add another free model' : 'Add Groq (free)',
      'Later',
    );
    if (choice === 'Add Groq (free)' && (await addKey(d.secrets, groq))) {
      await runSetupAfterKey(d);
    } else if (choice === 'Add another free model') {
      await runSetup(d);
    }
    return;
  }
  vscode.window.showInformationMessage(`Verity Ladder is set up. ${line}`, 'Details').then((c) => c && d.log.show());
}

async function runSetupAfterKey(d: SetupDeps) {
  const p = await detectProfile(d.resolveKey);
  saveProfile(p);
  d.configs.invalidate();
  const { config } = await d.configs.load();
  await rateFree(d, p, config.tiers, false);
  d.configs.invalidate();
  await showSummary(d);
}
