import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { parseCLI, type TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    runDir: string;
    counters: string;
  }
}

const reports = resolve('../coverage');
const profile = 'backend.coverprofile';
const html = 'backend.html';
const summary = 'summary.md';

function go(...args: string[]) {
  return execFileSync('go', args, {
    cwd: '../backend',
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

export default function setup(project: TestProject) {
  if (process.argv[2] === 'list') return;
  const { filter, options } = parseCLI(['vitest', ...process.argv.slice(2)]);
  const dir = mkdtempSync(join(tmpdir(), 'indexmesh-e2e-'));
  const suite = project.vitest.config.mode === 'browser' ? 'browser' : 'api';
  // Use Vitest's parsed selectors; reporter, worker and shuffle options don't narrow the suite.
  const { testNamePattern, tagsFilter, shard, changed, related, watch } = project.vitest.config;
  const full =
    project.vitest.config.mode !== 'review' &&
    !(
      filter.length ||
      options.exclude?.length ||
      options.lastFailed ||
      testNamePattern ||
      tagsFilter?.length ||
      shard ||
      changed ||
      related?.length ||
      watch
    );
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  const counters = full
    ? resolve(process.env.INDEXMESH_COVERAGE_DIR || join(reports, suite))
    : join(dir, 'counters');
  try {
    if (full) {
      mkdirSync(reports, { recursive: true });
      for (const file of [profile, html, summary]) rmSync(join(reports, file), { force: true });
    }
    mkdirSync(counters, { recursive: true });
    for (const name of readdirSync(counters))
      if (/^cov(meta|counters)\./.test(name)) rmSync(join(counters, name));
    go(
      'build',
      '-cover',
      '-covermode=atomic',
      '-coverpkg=./...',
      '-o',
      join(dir, 'indexmesh'),
      './cmd/indexmesh',
    );
    if (suite === 'api') go('build', '-o', join(dir, 'peer'), './testdata/peer');
    execFileSync(
      'openssl',
      [
        'req',
        '-new',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
        '-keyout',
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
      ],
      { stdio: 'ignore' },
    );
    project.provide('runDir', dir);
    project.provide('counters', counters);
  } catch (error) {
    cleanup();
    throw error;
  }
  return () => {
    try {
      if (!full) console.log('Filtered run: full backend coverage report unchanged.');
      if (full || readdirSync(counters).length) report(counters, full ? counters : dir, full);
      if (full) {
        const meta = readdirSync(counters).find((f) => f.startsWith('covmeta.'));
        const dirs = [
          counters,
          ...['api', 'browser']
            .map((n) => join(reports, n))
            .filter((d) => d !== counters && meta && existsSync(join(d, meta))),
        ];
        report(dirs.join(','), reports, true);
      }
    } finally {
      cleanup();
    }
  };
}

function report(counters: string, out: string, full: boolean) {
  const file = join(out, profile);
  go('tool', 'covdata', 'textfmt', `-i=${counters}`, `-o=${file}`);
  const counts = new Map(
    go('list', './...')
      .trim()
      .split('\n')
      .map((name) => [name, { hit: 0, total: 0 }]),
  );
  const overall = { hit: 0, total: 0 };
  for (const line of readFileSync(file, 'utf8').trim().split('\n').slice(1)) {
    const [location, statements, executions] = line.split(' ');
    const pkg = counts.get(posix.dirname(location));
    if (!pkg || !/^\d+$/.test(statements) || !/^\d+$/.test(executions)) {
      throw new Error(`Unexpected backend coverage block: ${line}`);
    }
    for (const count of [pkg, overall]) {
      count.total += Number(statements);
      if (executions !== '0') count.hit += Number(statements);
    }
  }
  counts.set('Overall', overall);
  let text =
    '### Backend end-to-end coverage\n\n| Package | Statements covered | Coverage |\n|---|---:|---:|\n';
  for (const [name, { hit, total }] of counts) {
    if (!total) throw new Error(`Missing coverage for ${name}`);
    text += `| ${name} | ${hit} / ${total} | ${((100 * hit) / total).toFixed(1)}% |\n`;
  }
  console.log(text);
  if (!full) return;
  writeFileSync(join(out, summary), text);
  go('tool', 'cover', `-html=${file}`, `-o=${join(out, html)}`);
}
