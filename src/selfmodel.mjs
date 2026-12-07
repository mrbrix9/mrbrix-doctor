// Self-model generator. Playbook §5.8.3, Build Discipline #20.
//
// "Generated at build from the code, never hand-maintained. A hand-written self-model is
// a lie with a timestamp."
//
// So this file is strict about which half is which:
//
//   DERIVED    read from the repository. Cannot be wrong without the repo being wrong.
//   DECLARED   read from doctor.config.json `self`. Editorial, and impossible to derive:
//              what a property is FOR, and what it is deliberately NOT authoritative on.
//
// Anything neither derived nor declared is emitted as "undeclared" rather than guessed.
// A guess here is exactly the fabrication the portfolio's loudest rule forbids.

import { readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync, statSync, realpathSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';

const IGNORE = new Set(['node_modules', '.next', '.git', 'dist', 'build', '.vercel', 'coverage', '.turbo', 'out']);

function readJson(p) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

function walkDirs(dir, out = [], depth = 0) {
  if (depth > 10) return out;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.') || IGNORE.has(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) { out.push(full); walkDirs(full, out, depth + 1); }
  }
  return out;
}

const BROWSER_HALF = /['"]@mrbrix\/sense\/(client|sensing)['"]/;
// A copy of the package's dist/sensing.js, as a no-build site keeps one (Vera, 2026-12-07: MotoTerra).
const SENSING_COPY = /^export function startSensing\s*\(/m;
const SOURCE = /\.(m?[jt]sx?|cjs)$/;

/** Does this property's own source (not node_modules, not build output) import the browser half? */
function mountsBrowserHalf(root) {
  for (const dir of [root, ...walkDirs(root)]) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isFile() || !SOURCE.test(e.name)) continue;
      let text;
      try { text = readFileSync(join(dir, e.name), 'utf8'); } catch { continue; /* unreadable: not evidence */ }
      if (BROWSER_HALF.test(text) || SENSING_COPY.test(text)) return true;
    }
  }
  return false;
}

/** Find the app-router root, whichever layout this property uses. */
function appRoot(root) {
  for (const c of ['src/app', 'app']) if (existsSync(join(root, c))) return join(root, c);
  return null;
}

/** Every route handler that exists on disk. Used to FALSIFY claims, never to publish a list. */
function routesOnDisk(root) {
  const paths = new Set();
  const app = appRoot(root);
  if (app) {
    for (const d of walkDirs(app)) {
      if (!['route.ts', 'route.js', 'route.tsx'].some(f => existsSync(join(d, f)))) continue;
      paths.add('/' + relative(app, d).split('/').filter(s => !(s.startsWith('(') && s.endsWith(')'))).join('/'));
    }
  }
  const apiDir = join(root, 'api'); // static hosts keep functions here, not in the app router
  if (existsSync(apiDir)) {
    const walk = d => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('_') || e.name.startsWith('.')) continue;
        const full = join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(ts|js|mjs)$/.test(e.name)) paths.add('/api/' + relative(apiDir, full).replace(/\.(ts|js|mjs)$/, ''));
      }
    };
    walk(apiDir);
  }
  return paths;
}

/**
 * Capabilities are DECLARED, and derivation is used only to refute them.
 *
 * Two reasons this is not a filesystem dump. First, §5.8.4 capabilities are the
 * AGENT-facing surface, and an app's internal routes are not that; publishing them at a
 * public well-known URL is information disclosure with no upside. Second, Discipline
 * #21(a) says assert only what traces to a source, so every declared capability is
 * checked against the code and the build fails if it does not exist. A property cannot
 * advertise a capability it does not have.
 */
function resolveCapabilities(root, declared) {
  const onDisk = routesOnDisk(root);
  const caps = [];
  const phantom = [];
  const malformed = [];
  for (const c of declared ?? []) {
    // A capability is an object: { path, tier, description }. Anything else used to be
    // published as { path: undefined, description: null }, so the sentence a property
    // declared was dropped without a word (4grand and visdx, found 2026-11-06). Refuse it.
    if (c === null || typeof c !== 'object' || Array.isArray(c)) {
      malformed.push(`${JSON.stringify(c)} is not an object; write { "path": "/api/...", "tier": "...", "description": "..." }`);
      continue;
    }
    if (typeof c.path !== 'string' || !c.path.startsWith('/')) {
      malformed.push(`${JSON.stringify(c.path ?? null)} is not a route path; a capability is something an agent can call, so it has one`);
      continue;
    }
    if (typeof c.description !== 'string' || !c.description.trim()) {
      malformed.push(`${c.path} has no description; an agent reading this file cannot tell what it does`);
      continue;
    }
    if (!onDisk.has(c.path)) phantom.push(c.path);
    // An access tier nobody declared is "undeclared", never assumed public (the header rule).
    caps.push({ path: c.path, tier: c.tier ?? 'undeclared', description: c.description });
  }
  return { caps: caps.sort((a, b) => a.path.localeCompare(b.path)), phantom, malformed };
}

const SENSE_PKG = /@mrbrix\/sense|mrbrix-sense/;

/**
 * The workspace packages this app depends on: siblings in the same repository (a monorepo's
 * `packages/*`), resolved the way Node does, from node_modules beside the app and then each
 * parent directory, since a monorepo hoists them to its root.
 *
 * Only a package whose real location is NOT inside a node_modules folder counts: that is a
 * workspace link into this repository. A package installed from npm is someone else's code,
 * and its own dependencies are not this property's. Without this, an app that reaches Prisma
 * and @mrbrix/sense through a shared `@company/db` package was described as depending on
 * neither and as not sensing at all (TrackPass, 2026-11-26), while it was live and sensing.
 */
function workspaceDeps(root, pkg) {
  const out = [];
  for (const name of Object.keys(pkg?.dependencies ?? {})) {
    let dir = root;
    for (let i = 0; i < 10; i++) {
      const candidate = join(dir, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) {
        let real = candidate;
        try { real = realpathSync(candidate); } catch { /* unreadable link: treat as not ours */ }
        if (!real.split(/[\\/]/).includes('node_modules')) {
          const wpkg = readJson(join(real, 'package.json'));
          if (wpkg) out.push({ name, pkg: wpkg });
        }
        break;
      }
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return out;
}

/** DERIVED: what this property depends on, inferred from real package entries only: its own,
 *  and those of the workspace packages it is built from (their runtime dependencies only). */
function deriveDependsOn(pkg, workspace = []) {
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  for (const w of workspace) Object.assign(deps, w.pkg?.dependencies ?? {});
  const map = [
    [/^@prisma\/client$|^prisma$/, 'postgres'],
    [/^@neondatabase\//, 'postgres (neon)'],
    [/^stripe$/, 'payments'],
    [/^twilio$/, 'carrier sms and voice'],
    // The AI SDK (`ai`, `@ai-sdk/*`) is the portfolio standard for calling a model through the
    // gateway, so it counts too; only the direct SDKs did, and MotoTerra dropped out (2026-11-07).
    [/^@anthropic-ai\/sdk$|^openai$|^ai$|^@ai-sdk\//, 'model provider'],
    [/^@vercel\/blob$/, 'object storage'],
    [/identity-sdk|@mrbrix\/identity/, 'mrbrix identity'],
    [SENSE_PKG, 'mrbrix sense'],
    [/ayo-sdk|@mrbrix\/ayo/, 'mrbrix ayo'],
  ];
  const found = new Set();
  for (const name of Object.keys(deps)) for (const [re, label] of map) if (re.test(name)) found.add(label);
  return [...found].sort();
}

/**
 * DERIVED: is this property actually wired to the nervous system, or does it just claim to be.
 *
 *  - The app depends on @mrbrix/sense itself: signal, and reflex and sensation only where it
 *    mounts the browser half: its own source imports `@mrbrix/sense/client` or `/sensing`, or it
 *    keeps its own copy of the package's sensing.js to load with a plain <script> (MotoTerra's
 *    sense/nerve.js, loaded by sense/boot.js). Having the package is not mounting it: love proof.
 *    (2026-12-07) senses its writes on the server and mounts nothing in the browser, and was
 *    described as sensing visitors it never sees.
 *  - It reaches @mrbrix/sense only through a workspace package (a shared database package
 *    that senses its writes): signal, from the server.
 *  - It has its own emitter file: signal.
 *
 * Wired is not the same as switched on. Where a property only senses when a setting is
 * present (Motoverse's SENSE_BRAND: TrackPass has it, Motobot does not), doctor.config.json
 * names it as `sense.switchedOnBy`, and this reads whether it is SET in the build's
 * environment, never its value. Not set: wired, not emitting, and the model says why. That
 * keeps a site that is wired but switched off from claiming it reports.
 */
function deriveSense(root, pkg, workspace = [], senseCfg = {}, env = process.env) {
  const direct = Object.keys(pkg?.dependencies ?? {}).some(n => SENSE_PKG.test(n));
  const through = direct ? null : workspace.find(w => Object.keys(w.pkg?.dependencies ?? {}).some(n => SENSE_PKG.test(n)));
  const hasEmit = ['src/lib/t1/emit.ts', 'lib/t1/emit.ts', 'src/lib/sense', 'lib/sense']
    .some(p => existsSync(join(root, p)));
  const classes = [];
  if (direct) {
    if (mountsBrowserHalf(root)) classes.push('reflex', 'signal', 'sensation');
    else classes.push('signal');
  }
  else if (through || hasEmit) classes.push('signal');
  const via = direct ? '@mrbrix/sense' : through ? `${through.name} (@mrbrix/sense)` : hasEmit ? 'direct emitter' : null;

  const gate = typeof senseCfg?.switchedOnBy === 'string' && senseCfg.switchedOnBy.trim() ? senseCfg.switchedOnBy.trim() : null;
  if (gate && classes.length && !String(env[gate] ?? '').trim()) {
    return { emitting: false, classes: [], via, switched_on_by: gate, note: `wired, but ${gate} was not set when this was built, so nothing is sent` };
  }
  return { emitting: classes.length > 0, classes, via, ...(gate ? { switched_on_by: gate } : {}) };
}

/** DERIVED: which public surfaces exist on disk. */
function deriveSurfaces(root, baseUrl) {
  const app = appRoot(root);
  const has = p => existsSync(join(root, p));
  return {
    public: baseUrl ?? null,
    agent: app && existsSync(join(app, 'api/agent')) ? `${baseUrl ?? ''}/api/agent` : null,
    health: app && existsSync(join(app, 'api/health')) ? `${baseUrl ?? ''}/api/health` : null,
    rehearsal: app && existsSync(join(app, 'api/rehearsal')) ? `${baseUrl ?? ''}/api/rehearsal/run` : null,
  };
}

export function buildSelfModel(root, cfg) {
  const pkg = readJson(join(root, 'package.json'));
  const workspace = workspaceDeps(root, pkg);
  const declared = cfg.self ?? {};
  const missing = ['purpose', 'realm', 'owns', 'authoritative_on', 'not_authoritative_on']
    .filter(k => declared[k] === undefined || (Array.isArray(declared[k]) && declared[k].length === 0));

  const { caps, phantom, malformed } = resolveCapabilities(root, declared.capabilities);

  const model = {
    schema: 'mrbrix.self/1',
    _generated: 'by @mrbrix/doctor from the repository. Do not hand-edit; edit doctor.config.json `self` instead.',
    generated_at: new Date().toISOString(),

    // derived
    property: cfg.property,
    name: declared.name ?? pkg?.name ?? cfg.property,
    surfaces: deriveSurfaces(root, cfg.baseUrl),
    capabilities: caps,
    depends_on: deriveDependsOn(pkg, workspace),
    sense: deriveSense(root, pkg, workspace, cfg.sense),

    // declared
    purpose: declared.purpose ?? null,
    realm: declared.realm ?? null,
    tier: declared.tier ?? null,
    owns: declared.owns ?? [],
    authoritative_on: declared.authoritative_on ?? [],
    not_authoritative_on: declared.not_authoritative_on ?? [],

    // honest about what cannot yet be signed
    attestation: {
      status: 'unsigned',
      reason: 'Identity hybrid signing (Ed25519 + ML-DSA-65, Discipline #8) is not yet available. Portfolio membership is asserted here and not yet cryptographically verifiable.',
    },
  };

  return { model, missing, phantom, malformed };
}

export function writeSelfModel(root, cfg, { strict = true } = {}) {
  const { model, missing, phantom, malformed } = buildSelfModel(root, cfg);
  if (strict && malformed.length) {
    throw new Error(
      `self-model declares capabilities it cannot publish faithfully:\n    ${malformed.join('\n    ')}\n` +
      `Discipline #20 fails the build rather than publish a capability with its meaning removed.`
    );
  }
  if (strict && phantom.length) {
    throw new Error(
      `self-model declares capabilities that do not exist in this repository: ${phantom.join(', ')}.\n` +
      `Discipline #21(a): assert only what traces to a source. Remove them or build them.`
    );
  }
  if (strict && missing.length) {
    throw new Error(
      `self-model cannot be derived: doctor.config.json is missing \`self.${missing.join('`, `self.')}\`.\n` +
      `These are editorial and cannot be read from code. Discipline #20 fails the build rather than guess.\n` +
      `\`not_authoritative_on\` matters most: without it, refuse-and-point (#21b) has nothing to consult.`
    );
  }
  // A Next.js app serves static files from public/ and nowhere else, so the directory
  // has to be created when it is absent rather than falling back to the repo root, where
  // the file would be written, committed, deployed, and never served.
  const isNext = existsSync(join(root, 'next.config.mjs')) || existsSync(join(root, 'next.config.js')) ||
    existsSync(join(root, 'next.config.ts')) || !!(readJson(join(root, 'package.json'))?.dependencies?.next);
  const outDir = (isNext || existsSync(join(root, 'public')))
    ? join(root, 'public', '.well-known')
    : join(root, '.well-known');
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, 'mrbrix-self.json');
  writeFileSync(out, JSON.stringify(model, null, 2) + '\n');
  return { path: out, model };
}
