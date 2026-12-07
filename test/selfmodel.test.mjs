import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildSelfModel, writeSelfModel } from '../src/selfmodel.mjs';

// The self model is published at /.well-known/mrbrix-self.json and read by agents. Two
// silent defaults were found 2026-11-06: a capability written as a plain string was
// published as { path: undefined, description: null } (4grand, visdx), and a capability
// with no declared tier was published as "public". Both lose meaning without a word.

const declared = {
  purpose: 'p', realm: 'mrbrix', owns: ['o'], authoritative_on: ['a'], not_authoritative_on: ['n'],
};

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'selfmodel-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'x', dependencies: { next: '16.0.0' } }));
  mkdirSync(join(root, 'app/api/mcp'), { recursive: true });
  writeFileSync(join(root, 'app/api/mcp/route.ts'), 'export const POST = () => {}');
  return root;
}
const cfg = caps => ({ property: 'x', baseUrl: 'https://x.test', self: { ...declared, capabilities: caps } });

describe('capabilities are published with their meaning, or not at all', () => {
  test('a well-formed capability is published as declared', () => {
    const { model, malformed } = buildSelfModel(repo(), cfg([{ path: '/api/mcp', tier: 'public', description: 'd' }]));
    assert.deepEqual(malformed, []);
    assert.deepEqual(model.capabilities, [{ path: '/api/mcp', tier: 'public', description: 'd' }]);
  });

  test('a capability written as a plain string fails the build instead of losing its sentence', () => {
    const root = repo();
    assert.equal(buildSelfModel(root, cfg(['check_ai_readiness'])).malformed.length, 1);
    assert.throws(() => writeSelfModel(root, cfg(['check_ai_readiness'])), /not an object/);
  });

  test('a capability without a route path or a description is refused', () => {
    const root = repo();
    assert.throws(() => writeSelfModel(root, cfg([{ description: 'd' }])), /not a route path/);
    assert.throws(() => writeSelfModel(root, cfg([{ path: '/api/mcp' }])), /no description/);
  });

  test('an undeclared tier says "undeclared", never "public"', () => {
    const { model } = buildSelfModel(repo(), cfg([{ path: '/api/mcp', description: 'd' }]));
    assert.equal(model.capabilities[0].tier, 'undeclared');
  });

  test('a capability that does not exist in the repository still fails the build', () => {
    assert.throws(() => writeSelfModel(repo(), cfg([{ path: '/api/nope', description: 'd' }])), /do not exist/);
  });

  test('a Next.js property gets the file in public/.well-known, where it is served', () => {
    const root = repo();
    const { path } = writeSelfModel(root, cfg([]));
    assert.equal(path, join(root, 'public/.well-known/mrbrix-self.json'));
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).schema, 'mrbrix.self/1');
  });

  test('a property that calls a model through the AI SDK depends on a model provider', () => {
    const root = repo();
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'x', dependencies: { next: '16.0.0', ai: '6.0.0' } }));
    assert.ok(buildSelfModel(root, cfg([])).model.depends_on.includes('model provider'));
  });
});

// TrackPass, 2026-11-26: live and sensing, but its self-model said `emitting: false` and listed
// no database, because it reaches Prisma and @mrbrix/sense only through the monorepo's shared
// `@motoverse/db` package. And Motobot shares that package without being switched on, so
// "follow the package" alone would have made it claim to report. Both cases, on a real layout.
describe('a monorepo app is described by what it is actually built from', () => {
  function monorepo({ appDeps = { next: '16.0.0', '@co/db': '^1.0.0' }, npmSense = false } = {}) {
    const top = mkdtempSync(join(tmpdir(), 'mono-'));
    const app = join(top, 'apps/site');
    mkdirSync(join(top, 'packages/db'), { recursive: true });
    writeFileSync(join(top, 'packages/db/package.json'), JSON.stringify({ name: '@co/db', dependencies: { '@prisma/client': '7.0.0', '@mrbrix/sense': 'file:x.tgz' } }));
    mkdirSync(join(top, 'node_modules/@co'), { recursive: true });
    symlinkSync(join(top, 'packages/db'), join(top, 'node_modules/@co/db'));
    if (npmSense) {
      // A package installed from npm that itself depends on @mrbrix/sense: NOT this property's.
      mkdirSync(join(top, 'node_modules/some-lib'), { recursive: true });
      writeFileSync(join(top, 'node_modules/some-lib/package.json'), JSON.stringify({ name: 'some-lib', dependencies: { '@mrbrix/sense': '1.0.0', '@prisma/client': '7.0.0' } }));
    }
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'site', dependencies: appDeps }));
    return app;
  }
  const sense = (root, senseCfg, env) => buildSelfModel(root, { ...cfg([]), sense: senseCfg }).model;

  test('sensing through a workspace package counts, as server signals', () => {
    const m = sense(monorepo());
    assert.deepEqual(m.sense, { emitting: true, classes: ['signal'], via: '@co/db (@mrbrix/sense)' });
    assert.ok(m.depends_on.includes('postgres'));
    assert.ok(m.depends_on.includes('mrbrix sense'));
  });

  test('an npm package that senses is someone else\'s code, not this property\'s', () => {
    const m = sense(monorepo({ appDeps: { next: '16.0.0', 'some-lib': '1.0.0' }, npmSense: true }));
    assert.equal(m.sense.emitting, false);
    assert.ok(!m.depends_on.includes('postgres'));
  });

  test('wired but not switched on: the setting named in config is not set, so it does not claim to report', () => {
    const saved = process.env.SENSE_BRAND_TEST;
    delete process.env.SENSE_BRAND_TEST;
    const m = sense(monorepo(), { switchedOnBy: 'SENSE_BRAND_TEST' });
    assert.equal(m.sense.emitting, false);
    assert.equal(m.sense.switched_on_by, 'SENSE_BRAND_TEST');
    assert.match(m.sense.note, /not set/);
    process.env.SENSE_BRAND_TEST = 'value-that-must-not-appear-7f3a';
    const on = sense(monorepo(), { switchedOnBy: 'SENSE_BRAND_TEST' });
    assert.equal(on.sense.emitting, true);
    // Whether it is set, never what it is set to.
    assert.ok(!JSON.stringify(on).includes('value-that-must-not-appear-7f3a'));
    if (saved === undefined) delete process.env.SENSE_BRAND_TEST; else process.env.SENSE_BRAND_TEST = saved;
  });

  // love proof., 2026-12-07: @mrbrix/sense of its own, sensing its writes on the server, nothing
  // mounted in the browser. Having the package is not mounting the browser half.
  test('an app with @mrbrix/sense of its own but no browser half: server signals only', () => {
    const app = monorepo({ appDeps: { next: '16.0.0', '@mrbrix/sense': 'file:x.tgz' } });
    mkdirSync(join(app, 'src/lib'), { recursive: true });
    writeFileSync(join(app, 'src/lib/prisma.ts'), 'import { withSense } from "@mrbrix/sense";\n');
    assert.deepEqual(sense(app).sense.classes, ['signal']);
  });

  test('an app that mounts the browser half gets all three classes', () => {
    for (const spec of ['@mrbrix/sense/client', '@mrbrix/sense/sensing']) {
      const app = monorepo({ appDeps: { next: '16.0.0', '@mrbrix/sense': 'file:x.tgz' } });
      mkdirSync(join(app, 'app'), { recursive: true });
      writeFileSync(join(app, 'app/layout.tsx'), `import { SenseProvider } from "${spec}";\n`);
      assert.deepEqual(sense(app).sense.classes, ['reflex', 'signal', 'sensation'], spec);
    }
  });

  // MotoTerra (Vera, 2026-12-07): no build step, so it keeps its own copy of the package's
  // sensing.js (sense/nerve.js) and loads it with a <script>. No import string names the package.
  test('a site that keeps its own copy of sensing.js mounts the browser half', () => {
    const app = monorepo({ appDeps: { '@mrbrix/sense': 'file:x.tgz' } });
    mkdirSync(join(app, 'sense'), { recursive: true });
    writeFileSync(join(app, 'sense/nerve.js'), 'export const FORM_SENT_EVENT = "sense:form-sent";\nexport function startSensing(options) {\n  return () => {};\n}\n');
    writeFileSync(join(app, 'sense/boot.js'), 'import { startSensing } from "./nerve.js";\nstartSensing({ route: location.pathname });\n');
    assert.deepEqual(sense(app).sense.classes, ['reflex', 'signal', 'sensation']);
  });

  test('calling startSensing is not keeping a copy of it', () => {
    const app = monorepo({ appDeps: { '@mrbrix/sense': 'file:x.tgz' } });
    mkdirSync(join(app, 'src'), { recursive: true });
    writeFileSync(join(app, 'src/x.js'), '// see startSensing in the docs\nconst startSensing = () => {};\n');
    assert.deepEqual(sense(app).sense.classes, ['signal']);
  });

  test('the browser half inside node_modules or build output is not this property mounting it', () => {
    const app = monorepo({ appDeps: { next: '16.0.0', '@mrbrix/sense': 'file:x.tgz' } });
    for (const d of ['node_modules/x', '.next/server', 'dist']) {
      mkdirSync(join(app, d), { recursive: true });
      writeFileSync(join(app, d, 'a.js'), 'require("@mrbrix/sense/client");\n');
    }
    assert.deepEqual(sense(app).sense.classes, ['signal']);
  });
});
