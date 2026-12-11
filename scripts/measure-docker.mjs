import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const evidenceDir = path.join(root, 'docs', 'evidence', 'phase-11-docker-experiment');
await mkdir(evidenceDir, { recursive: true });

const variants = [
  {
    id: 'B0',
    label: 'Single-stage API image baseline',
    dockerfile: path.join(root, 'infra', 'docker', 'experiments', 'api-b0-single-stage.Dockerfile'),
    tag: 'freshbridge-api-b0:phase11',
  },
  {
    id: 'B1',
    label: 'Multi-stage API build',
    dockerfile: path.join(root, 'infra', 'docker', 'experiments', 'api-b1-multistage.Dockerfile'),
    tag: 'freshbridge-api-b1:phase11',
  },
  {
    id: 'B2',
    label: 'Multi-stage + dependency cache/layer optimization',
    dockerfile: path.join(root, 'infra', 'docker', 'experiments', 'api-b2-multistage-cache.Dockerfile'),
    tag: 'freshbridge-api-b2:phase11',
  },
];

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    ...options,
  });
}

const commit = run('git', ['rev-parse', 'HEAD']).trim();
const architecture = run('docker', [
  'version',
  '--format',
  '{{.Server.Os}}/{{.Server.Arch}}',
]).trim();
const dockerVersion = run('docker', ['version', '--format', '{{.Server.Version}}']).trim();
const buildxVersion = (() => {
  try {
    return run('docker', ['buildx', 'version']).trim();
  } catch {
    return 'unavailable';
  }
})();
// Cross-platform SHA-256 of the lockfile (works on Linux and Windows).
const lockfileSha256 = createHash('sha256')
  .update(await readFile(path.join(root, 'package-lock.json')))
  .digest('hex');

const results = [];

for (const variant of variants) {
  const containerName = `freshbridge-phase11-${variant.id.toLowerCase()}`;

  console.log(`Building ${variant.id}: ${variant.label}`);

  try {
    run('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
  } catch {
    // No existing container is expected on a clean run.
  }

  const coldStart = process.hrtime.bigint();
  const coldOutput = run('docker', [
    'build',
    '--no-cache',
    '-t',
    variant.tag,
    '-f',
    variant.dockerfile,
    root,
  ]);
  const coldDurationMs = Number(process.hrtime.bigint() - coldStart) / 1_000_000;

  const warmStart = process.hrtime.bigint();
  const warmOutput = run('docker', [
    'build',
    '-t',
    variant.tag,
    '-f',
    variant.dockerfile,
    root,
  ]);
  const warmDurationMs = Number(process.hrtime.bigint() - warmStart) / 1_000_000;

  const sizeBytes = Number(
    run('docker', ['image', 'inspect', '-f', '{{.Size}}', variant.tag]).trim(),
  );
  const configuredUser = run('docker', [
    'image',
    'inspect',
    '-f',
    '{{.Config.User}}',
    variant.tag,
  ]).trim();

  let uid = 'unknown';
  let gid = 'unknown';
  try {
    const idOutput = run('docker', [
      'run',
      '--rm',
      '--entrypoint',
      'sh',
      variant.tag,
      '-c',
      'id -u; id -g',
    ]).trim();
    const [uidLine, gidLine] = idOutput.split(/\r?\n/);
    uid = uidLine ?? 'unknown';
    gid = gidLine ?? 'unknown';
  } catch {
    uid = 'unavailable';
    gid = 'unavailable';
  }

  let health = 'unknown';
  try {
    run('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
    // The image sets NODE_ENV=production, which requires mounted JWT key files
    // that a standalone smoke-test container does not have. /health/live does
    // not touch the database or JWT keys, so run the smoke test in test mode,
    // which generates an ephemeral in-memory keypair instead of crashing.
    run(
      'docker',
      ['run', '-d', '--rm', '--name', containerName, '-e', 'NODE_ENV=test', variant.tag],
      { stdio: 'ignore' },
    );

    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const status = run('docker', [
        'inspect',
        '-f',
        '{{.State.Health.Status}}',
        containerName,
      ]).trim();
      health = status;
      if (status === 'healthy' || status === 'unhealthy') {
        break;
      }
    }
  } catch {
    health = 'unavailable';
  } finally {
    try {
      run('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
    } catch {
      // The container may already have exited because --rm was used.
    }
  }

  const result = {
    id: variant.id,
    label: variant.label,
    dockerfile: path.relative(root, variant.dockerfile),
    tag: variant.tag,
    coldDurationMs,
    warmDurationMs,
    sizeBytes,
    sizeMiB: sizeBytes / (1024 * 1024),
    configuredUser,
    uid,
    gid,
    health,
  };

  results.push(result);

  await writeFile(
    path.join(evidenceDir, `${variant.id}-cold-build.log`),
    coldOutput,
    'utf8',
  );
  await writeFile(
    path.join(evidenceDir, `${variant.id}-warm-build.log`),
    warmOutput,
    'utf8',
  );
}

const metadata = {
  commit,
  architecture,
  dockerVersion,
  buildxVersion,
  lockfileSha256,
  cacheProtocol: 'BuildKit default cache; cold build uses --no-cache',
};

const report = {
  metadata,
  results,
};

await writeFile(
  path.join(evidenceDir, 'summary.json'),
  JSON.stringify(report, null, 2),
  'utf8',
);

const tableRows = results
  .map((result) => {
    const coldSeconds = (result.coldDurationMs / 1000).toFixed(2);
    const warmSeconds = (result.warmDurationMs / 1000).toFixed(2);
    const sizeMiB = result.sizeMiB.toFixed(2);
    return `| ${result.id} | ${result.label} | ${result.dockerfile} | ${coldSeconds}s | ${warmSeconds}s | ${sizeMiB} MiB | ${result.uid}:${result.gid} | ${result.health} |`;
  })
  .join('\n');

const markdown = `# Phase 11 — Docker measured experiment

**Commit:** \`${commit}\`  
**Architecture:** \`${architecture}\`  
**Docker version:** \`${dockerVersion}\`  
**Buildx version:** \`${buildxVersion}\`  
**Lockfile SHA-256:** \`${lockfileSha256}\`  
**Cache protocol:** BuildKit default cache; cold builds use \`--no-cache\`.

| Variant | Description | Dockerfile | Cold build | Warm build | Image size | UID:GID | Health |
|---|---|---|---:|---:|---:|---|---|
${tableRows}

## Raw outputs

- \`B0-cold-build.log\`
- \`B0-warm-build.log\`
- \`B1-cold-build.log\`
- \`B1-warm-build.log\`
- \`B2-cold-build.log\`
- \`B2-warm-build.log\`
- \`summary.json\`
`;

await writeFile(
  path.join(evidenceDir, 'README.md'),
  markdown,
  'utf8',
);

console.log('Docker experiment complete.');
console.log(`Evidence saved to: ${path.relative(root, evidenceDir)}`);


