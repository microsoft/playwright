#!/usr/bin/env node
/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// The two mechanical steps of the playwright-test-triage skill. SKILL.md describes the whole flow.
//
//   node triage.mjs collect --out <dir> [--days 14] [--top 20] [--db <file>]
//     Reads the test results database and writes <dir>/data.json: the trend of failed and flaky
//     jobs per workflow and day, and the tests that failed most often, with their evidence.
//
//   node triage.mjs render --data <dir>/data.json --triage <dir>/triage.json --out <file.html>
//     Writes the page from data.json and from the verdicts that the agent wrote to triage.json.

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseArgs } from 'util';

const SKILL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(SKILL_DIR, '../../..');
const REPOSITORY = 'microsoft/playwright';

// Only these runs measure the health of the tree. A pull request run also fails because of the
// change under review.
const SCOPE_SQL = `event IN ('push', 'schedule') AND head_branch = 'main'`;
const SCOPE_TEXT = 'push and schedule runs on main';

// Workflows that are not triaged test by test.
const EXCLUDED_WORKFLOWS = [
  { pattern: /bidi/i, reason: 'expected failures are tracked in tests/bidi/expectations' },
];
// A workflow needs runs on this many days of the window, and this many jobs, to get a chart.
const MIN_DAYS_FOR_CHART = 5;
const MIN_JOBS_FOR_CHART = 100;
// A job with this many failed tests is one incident, not many flaky tests.
const INCIDENT_FAILED_TESTS = 10;
const ERROR_SAMPLE_LENGTH = 1800;

// Which Playwright config a project of a workflow runs with, to read its retries. The first
// match wins. Add an entry when a workflow gets a new test suite.
const RETRY_CONFIGS = [
  { config: 'tests/bidi/playwright.config.ts', match: row => /bidi/i.test(row.workflow_name) },
  { config: 'tests/mcp/playwright.config.ts', match: row => /mcp/i.test(row.workflow_name) },
  { config: 'tests/extension/playwright.config.ts', match: row => /extension/i.test(row.workflow_name) },
  { config: 'tests/webview/playwright.config.ts', match: row => /webview/i.test(row.workflow_name) },
  { config: 'packages/html-reporter/playwright.config.ts', match: row => row.bot_name === 'web-components-html-reporter' },
  { config: 'packages/web/playwright.config.ts', match: row => row.bot_name === 'web-components-web' },
  { config: 'tests/android/playwright.config.ts', match: row => row.project_name.startsWith('android-') },
  { config: 'tests/electron/playwright.config.ts', match: row => row.project_name.startsWith('electron-') },
  { config: 'tests/installation/playwright.config.ts', match: row => row.project_name === 'installation tests' },
  { config: 'tests/playwright-test/playwright.config.ts', match: row => row.project_name === 'playwright-test' || row.project_name === 'image_tools' },
  { config: 'tests/library/playwright.config.ts', match: row => /-(library|page)$/.test(row.project_name) },
];

const usage = `Usage:
  node triage.mjs collect --out <dir> [--days 14] [--top 20] [--db <file>]
  node triage.mjs render --data <data.json> --triage <triage.json> --out <file.html> [--run-url <url>]
`;

// ---------------------------------------------------------------------------------------------
// collect
// ---------------------------------------------------------------------------------------------

async function collect(options) {
  if (!options.out)
    throw new Error('collect needs --out <dir>');
  const days = Number(options.days);
  const top = Number(options.top);
  if (!fs.existsSync(options.db))
    throw new Error(`No database at ${options.db}. Get it as the playwright-test-results skill says.`);

  const { DuckDBInstance } = await import('@duckdb/node-api');
  const connection = await (await DuckDBInstance.create(options.db, { access_mode: 'READ_ONLY' })).connect();
  const query = async (sql, params) => (await connection.runAndReadAll(sql, params)).getRowObjectsJson();
  const excluded = sqlList(await excludedWorkflowNames(query));

  // One row per test in a job: the verdict after the retries. `flaky` passed only on a retry.
  await query(`
    CREATE TEMP TABLE outcomes AS
    SELECT workflow_name, run_id, run_attempt, bot_name, project_name, file, test_title,
           any_value(run_started_at) AS started,
           any_value(head_sha) AS sha,
           arg_max(line, retry) AS line,
           CASE WHEN arg_max(status, retry) IN ('failed', 'timedOut') THEN 'failed'
                WHEN arg_max(status, retry) = 'passed' AND bool_or(status IN ('failed', 'timedOut')) THEN 'flaky'
                WHEN arg_max(status, retry) = 'passed' THEN 'passed'
                ELSE 'other' END AS outcome
    FROM test_results
    WHERE ${SCOPE_SQL} AND expected_status = 'passed'
    GROUP BY ALL`);
  await query(`DELETE FROM outcomes WHERE outcome = 'other'`);

  const [range] = await query(`SELECT max(started)::DATE::VARCHAR AS last, min(started)::DATE::VARCHAR AS first FROM outcomes`);
  if (!range.last)
    throw new Error('The database has no runs on main.');
  const to = range.last;
  const from = addDays(to, -(days - 1));
  const window = `started::DATE BETWEEN '${from}' AND '${to}'`;
  const dayList = [];
  for (let day = from; day <= to; day = addDays(day, 1))
    dayList.push(day);

  // The trend: jobs per workflow and day. A job is one bot in one run attempt.
  const jobRows = await query(`
    WITH jobs AS (
      SELECT workflow_name, run_id, run_attempt, bot_name, any_value(started)::DATE::VARCHAR AS day, any_value(sha) AS sha,
             count(*) FILTER (WHERE outcome = 'failed') AS failed,
             count(*) FILTER (WHERE outcome = 'flaky') AS flaky
      FROM outcomes WHERE ${window} GROUP BY ALL)
    SELECT workflow_name, day,
           count(*)::INT AS jobs,
           count(DISTINCT run_id)::INT AS runs,
           (count(*) FILTER (WHERE failed > 0))::INT AS failed,
           (count(*) FILTER (WHERE failed = 0 AND flaky > 0))::INT AS flaky
    FROM jobs GROUP BY ALL ORDER BY workflow_name, day`);
  const botCounts = await query(`SELECT workflow_name, count(DISTINCT bot_name)::INT AS bots FROM outcomes WHERE ${window} GROUP BY ALL`);
  // The same trend for tests. A test is one file and title, on all the bots together. It failed
  // on a day when it failed in at least one job. It is flaky when it failed in no job and passed
  // only on a retry in at least one.
  const testSql = (group, filter) => `
    WITH per_test AS (
      SELECT ${group} started::DATE::VARCHAR AS day, file, test_title,
             bool_or(outcome = 'failed') AS failed, bool_or(outcome = 'flaky') AS flaky
      FROM outcomes WHERE ${window} ${filter} GROUP BY ALL)
    SELECT ${group} day, count(*)::INT AS tests,
           (count(*) FILTER (WHERE failed))::INT AS failed_tests,
           (count(*) FILTER (WHERE NOT failed AND flaky))::INT AS flaky_tests
    FROM per_test GROUP BY ALL`;
  const testRows = await query(testSql('workflow_name,', ''));
  const allTestRows = await query(testSql('', `AND workflow_name NOT IN (${excluded})`));
  const retryRows = await query(`
    SELECT workflow_name, bot_name, project_name, max(retry)::INT AS seen
    FROM test_results WHERE ${SCOPE_SQL} AND run_started_at::DATE BETWEEN '${from}' AND '${to}' GROUP BY ALL`);
  const testCounts = row => ({ tests: row?.tests ?? 0, failedTests: row?.failed_tests ?? 0, flakyTests: row?.flaky_tests ?? 0 });
  const workflows = [];
  for (const name of [...new Set(jobRows.map(row => row.workflow_name))]) {
    const rows = jobRows.filter(row => row.workflow_name === name);
    const exclusion = EXCLUDED_WORKFLOWS.find(e => e.pattern.test(name));
    const workflow = {
      name,
      bots: botCounts.find(row => row.workflow_name === name).bots,
      jobs: sum(rows, 'jobs'),
      charted: !exclusion && rows.length >= MIN_DAYS_FOR_CHART && sum(rows, 'jobs') >= MIN_JOBS_FOR_CHART,
      triaged: !exclusion,
      note: exclusion ? exclusion.reason
        : rows.length < MIN_DAYS_FOR_CHART ? `runs on ${rows.length} of ${days} days only`
          : sum(rows, 'jobs') < MIN_JOBS_FOR_CHART ? `${sum(rows, 'jobs')} jobs only` : undefined,
      retries: retriesOf(retryRows.filter(row => row.workflow_name === name)),
      days: dayList.map(day => {
        const row = rows.find(r => r.day === day);
        return { day, runs: row?.runs ?? 0, jobs: row?.jobs ?? 0, failed: row?.failed ?? 0, flaky: row?.flaky ?? 0, ...testCounts(testRows.find(r => r.workflow_name === name && r.day === day)) };
      }),
    };
    workflows.push(workflow);
  }
  workflows.sort((a, b) => b.jobs - a.jobs);
  // All workflows together. Jobs add up; tests do not, because workflows run the same tests.
  const triagedWorkflows = workflows.filter(workflow => workflow.triaged);
  const all = {
    workflows: triagedWorkflows.length,
    days: dayList.map((day, i) => {
      const parts = triagedWorkflows.map(workflow => workflow.days[i]);
      return { day, runs: sum(parts, 'runs'), jobs: sum(parts, 'jobs'), failed: sum(parts, 'failed'), flaky: sum(parts, 'flaky'), ...testCounts(allTestRows.find(r => r.day === day)) };
    }),
  };

  // The trend lists every workflow. The rest of the data is without the excluded ones.
  await query(`DELETE FROM outcomes WHERE workflow_name IN (${excluded})`);

  const incidents = await query(`
    SELECT any_value(started)::DATE::VARCHAR AS day, workflow_name AS workflow, bot_name AS bot, run_id, run_attempt, any_value(sha) AS sha,
           (count(*) FILTER (WHERE outcome = 'failed'))::INT AS failed
    FROM outcomes WHERE ${window}
    GROUP BY workflow_name, bot_name, run_id, run_attempt
    HAVING failed >= ${INCIDENT_FAILED_TESTS} ORDER BY day`);

  // The ranking: tests by the number of jobs where they failed or were flaky.
  await query(`
    CREATE TEMP TABLE ranked AS
    WITH counts AS (
      SELECT file, test_title,
             (count(*) FILTER (WHERE outcome = 'failed'))::INT AS failed,
             (count(*) FILTER (WHERE outcome = 'flaky'))::INT AS flaky,
             count(*)::INT AS total
      FROM outcomes WHERE ${window}
      GROUP BY file, test_title)
    SELECT *, row_number() OVER (ORDER BY failed + flaky DESC, failed DESC, file, test_title)::INT AS rank
    FROM counts WHERE failed + flaky > 0`);
  const ranking = await query(`SELECT * FROM ranked ORDER BY rank`);
  await query(`CREATE TEMP TABLE top AS SELECT file, test_title, rank FROM ranked WHERE rank <= ${top}`);

  const perDay = await query(`
    SELECT rank, started::DATE::VARCHAR AS day,
           (count(*) FILTER (WHERE outcome = 'failed'))::INT AS failed,
           (count(*) FILTER (WHERE outcome = 'flaky'))::INT AS flaky,
           count(*)::INT AS total
    FROM outcomes JOIN top USING (file, test_title) WHERE ${window} GROUP BY ALL`);
  const perBot = await query(`
    SELECT rank, workflow_name AS workflow, bot_name AS bot, project_name AS project,
           (count(*) FILTER (WHERE outcome = 'failed'))::INT AS failed,
           (count(*) FILTER (WHERE outcome = 'flaky'))::INT AS flaky,
           count(*)::INT AS total,
           arg_max(line, started) AS line
    FROM outcomes JOIN top USING (file, test_title) WHERE ${window}
    GROUP BY ALL ORDER BY rank, failed + flaky DESC, bot`);
  // The history looks at the whole database, not only at the window.
  const history = await query(`
    SELECT rank,
           min(started)::DATE::VARCHAR AS first_run,
           (min(started) FILTER (WHERE outcome <> 'passed'))::DATE::VARCHAR AS first_problem,
           arg_min(sha, started) FILTER (WHERE outcome <> 'passed') AS first_problem_sha,
           arg_min(run_id, started) FILTER (WHERE outcome <> 'passed') AS first_problem_run,
           (max(started) FILTER (WHERE outcome <> 'passed'))::DATE::VARCHAR AS last_problem,
           arg_max(sha, started) FILTER (WHERE outcome <> 'passed') AS last_problem_sha
    FROM outcomes JOIN top USING (file, test_title) GROUP BY ALL`);
  // Jobs after the last problem, on the bots that had a problem: passed, or skipped. A skipped test
  // is not in `outcomes`, because it is expected to be skipped. The count tells a skip from a fix.
  await query(`
    CREATE TEMP TABLE problems AS
    SELECT rank, bot_name, project_name, max(max(started)) OVER (PARTITION BY rank) AS last_at
    FROM outcomes JOIN top USING (file, test_title) WHERE outcome <> 'passed' GROUP BY rank, bot_name, project_name`);
  const cleanSince = await query(`
    SELECT rank, count(*)::INT AS jobs
    FROM outcomes JOIN top USING (file, test_title) JOIN problems USING (rank, bot_name, project_name)
    WHERE started > last_at GROUP BY rank`);
  const skippedSince = await query(`
    SELECT rank, count(DISTINCT (run_id, run_attempt, bot_name))::INT AS jobs
    FROM test_results JOIN top USING (file, test_title) JOIN problems USING (rank, bot_name, project_name)
    WHERE ${SCOPE_SQL} AND status = 'skipped' AND run_started_at > last_at AND workflow_name NOT IN (${excluded}) GROUP BY rank`);
  // The days with a problem before the window, to tell one old flake from a long history.
  const earlier = await query(`
    SELECT rank, started::DATE::VARCHAR AS day,
           (count(*) FILTER (WHERE outcome = 'failed'))::INT AS failed,
           (count(*) FILTER (WHERE outcome = 'flaky'))::INT AS flaky,
           count(*)::INT AS total
    FROM outcomes JOIN top USING (file, test_title) WHERE started::DATE < '${from}'
    GROUP BY ALL HAVING failed + flaky > 0 ORDER BY day`);
  // The same tests in pull request runs: more bots, such as the roll bots, and more jobs. They are
  // evidence only, because a pull request also fails for its own change.
  const pullRequests = await query(`
    WITH jobs AS (
      SELECT rank, bot_name, project_name, run_id, run_attempt,
             CASE WHEN arg_max(status, retry) IN ('failed', 'timedOut') THEN 'failed'
                  WHEN arg_max(status, retry) = 'passed' AND bool_or(status IN ('failed', 'timedOut')) THEN 'flaky'
                  WHEN arg_max(status, retry) = 'passed' THEN 'passed'
                  ELSE 'other' END AS outcome
      FROM test_results JOIN top USING (file, test_title)
      WHERE event = 'pull_request' AND expected_status = 'passed' AND run_started_at::DATE BETWEEN '${from}' AND '${to}'
        AND workflow_name NOT IN (${excluded})
      GROUP BY ALL)
    SELECT rank, bot_name AS bot, project_name AS project,
           (count(*) FILTER (WHERE outcome = 'failed'))::INT AS failed,
           (count(*) FILTER (WHERE outcome = 'flaky'))::INT AS flaky,
           (count(*) FILTER (WHERE outcome <> 'other'))::INT AS total
    FROM jobs GROUP BY ALL ORDER BY rank, failed + flaky DESC, bot`);
  const attempts = await query(`
    SELECT rank, bot_name AS bot, project_name AS project, run_id, run_attempt, retry, status,
           run_started_at::DATE::VARCHAR AS day, error_message
    FROM test_results JOIN top USING (file, test_title)
    WHERE ${SCOPE_SQL} AND expected_status = 'passed' AND status IN ('failed', 'timedOut')
      AND run_started_at::DATE BETWEEN '${from}' AND '${to}' AND workflow_name NOT IN (${excluded})
    ORDER BY run_started_at DESC`);

  const tests = ranking.filter(row => row.rank <= top).map(row => {
    const bots = perBot.filter(r => r.rank === row.rank);
    const affected = bots.filter(bot => bot.failed + bot.flaky > 0);
    const past = history.find(r => r.rank === row.rank);
    const location = resolveFile(row.file, bots[0]?.project);
    return {
      id: `${row.file} › ${row.test_title}`,
      rank: row.rank,
      file: location,
      line: Number(affected[0]?.line ?? bots[0]?.line ?? 0),
      title: row.test_title,
      failed: row.failed,
      flaky: row.flaky,
      total: row.total,
      days: dayList.map(day => {
        const r = perDay.find(d => d.rank === row.rank && d.day === day);
        return { day, failed: r?.failed ?? 0, flaky: r?.flaky ?? 0, total: r?.total ?? 0 };
      }),
      affectedBots: affected.map(({ workflow, bot, project, failed, flaky, total }) => ({ workflow, bot: bot || workflow, project, failed, flaky, total })),
      cleanBots: bots.filter(bot => bot.failed + bot.flaky === 0).map(({ workflow, bot, project, total }) => ({ bot: bot || workflow, project, total })),
      pullRequestRuns: pullRequestRuns(pullRequests.filter(r => r.rank === row.rank)),
      history: {
        databaseStarts: range.first,
        // Empty when the test is as old as the database: its real first run is not known.
        firstRun: past.first_run > addDays(range.first, 1) ? past.first_run : '',
        firstProblem: past.first_problem,
        firstProblemCommit: past.first_problem_sha,
        firstProblemRun: runUrl(past.first_problem_run, 1),
        lastProblem: past.last_problem,
        lastProblemCommit: past.last_problem_sha,
        problemDaysBeforeWindow: earlier.filter(r => r.rank === row.rank).map(({ day, failed, flaky, total }) => ({ day, failed, flaky, total })),
        passedJobsSince: cleanSince.find(r => r.rank === row.rank)?.jobs ?? 0,
        skippedJobsSince: skippedSince.find(r => r.rank === row.rank)?.jobs ?? 0,
      },
      errors: clusterErrors(attempts.filter(a => a.rank === row.rank)),
    };
  });

  const data = {
    generatedAt: new Date().toISOString(),
    repository: REPOSITORY,
    commit: git(['rev-parse', 'HEAD']),
    scope: SCOPE_TEXT,
    window: { from, to, days },
    all,
    workflows,
    totals: {
      testsWithProblems: ranking.length,
      affectedJobs: sum(ranking, 'failed') + sum(ranking, 'flaky'),
      failedJobs: sum(ranking, 'failed'),
      flakyJobs: sum(ranking, 'flaky'),
    },
    tests,
    rest: ranking.filter(row => row.rank > top).slice(0, 30).map(row => ({ id: `${row.file} › ${row.test_title}`, rank: row.rank, failed: row.failed, flaky: row.flaky, total: row.total })),
    incidents: incidents.map(i => ({ day: i.day, workflow: i.workflow, bot: i.bot || i.workflow, failed: i.failed, commit: i.sha, run: runUrl(i.run_id, i.run_attempt) })),
  };
  fs.mkdirSync(options.out, { recursive: true });
  const file = path.join(options.out, 'data.json');
  fs.writeFileSync(file, JSON.stringify(data, null, 2));

  console.log(`Window ${from} .. ${to}, ${SCOPE_TEXT}`);
  for (const workflow of workflows) {
    const failed = sum(workflow.days, 'failed'), flaky = sum(workflow.days, 'flaky');
    console.log(`  ${workflow.name}: ${workflow.jobs} jobs, ${percent(failed, workflow.jobs)} failed, ${percent(flaky, workflow.jobs)} flaky${workflow.note ? ` (${workflow.note})` : ''}`);
    console.log(`    retries: ${workflow.retries.map(r => `${r.project} ${r.configured ?? '?'}${r.seen > (r.configured ?? r.seen) ? ` (seen ${r.seen})` : ''}`).join(', ')}`);
  }
  console.log(`${data.totals.testsWithProblems} tests failed or were flaky in ${data.totals.affectedJobs} test runs. The top ${tests.length}:`);
  for (const test of tests)
    console.log(`  ${String(test.rank).padStart(2)}. ${String(test.failed).padStart(4)} failed ${String(test.flaky).padStart(4)} flaky  ${test.id}  [${test.affectedBots.length} bots, last ${test.history.lastProblem}]`);
  console.log(`Wrote ${file}`);
}

function pullRequestRuns(rows) {
  return {
    failed: sum(rows, 'failed'),
    flaky: sum(rows, 'flaky'),
    total: sum(rows, 'total'),
    affectedBots: rows.filter(row => row.failed + row.flaky > 0).map(({ bot, project, failed, flaky, total }) => ({ bot, project, failed, flaky, total })),
  };
}

// The retries of each project of a workflow: from its Playwright config, and the most that the
// results show. The results alone are not enough: a retry shows only when a test fails.
function retriesOf(rows) {
  const projects = new Map();
  for (const row of rows) {
    const config = RETRY_CONFIGS.find(entry => entry.match(row))?.config;
    const key = `${row.project_name}|${config}`;
    const entry = projects.get(key) || { project: row.project_name, config, configured: config ? configuredRetries(config) : undefined, seen: 0 };
    entry.seen = Math.max(entry.seen, row.seen);
    projects.set(key, entry);
  }
  const entries = [...projects.values()];
  // Two suites of one workflow can have a project with the same name, such as "chromium".
  for (const entry of entries) {
    if (entry.config && entries.filter(other => other.project === entry.project).length > 1)
      entry.label = `${entry.project} (${path.posix.dirname(entry.config)})`;
  }
  return entries.map(({ label, ...entry }) => ({ ...entry, project: label ?? entry.project }))
      .sort((a, b) => (b.configured ?? -1) - (a.configured ?? -1) || a.project.localeCompare(b.project));
}

// The value of `retries` on CI, for example `retries: process.env.CI ? 3 : 0`. No line means 0.
function configuredRetries(config) {
  const file = path.join(REPO_DIR, config);
  if (!fs.existsSync(file))
    return undefined;
  const match = fs.readFileSync(file, 'utf8').match(/^\s*retries:\s*(?:process\.env\.CI\s*\?\s*(\d+)\s*:\s*\d+|(\d+))/m);
  return match ? Number(match[1] ?? match[2]) : 0;
}

async function excludedWorkflowNames(query) {
  const rows = await query(`SELECT DISTINCT workflow_name FROM test_results`);
  return rows.map(row => row.workflow_name).filter(name => EXCLUDED_WORKFLOWS.some(e => e.pattern.test(name)));
}

function sqlList(values) {
  return ['', ...values].map(value => `'${value.replace(/'/g, `''`)}'`).join(', ');
}

// Groups the failed attempts of a test by the kind of the error.
function clusterErrors(attempts) {
  const clusters = new Map();
  for (const attempt of attempts) {
    const message = (attempt.error_message || '(no error message)').trim();
    const lines = message.split('\n').map(line => line.trim()).filter(Boolean);
    // The first line without its numbers, plus the expected and the received value. Small numbers
    // stay: "Received: 0" and "Received: 1" can be two problems. Long ones are times and sizes.
    const values = lines.filter(line => /^(Expected|Received)\b/.test(line)).slice(0, 2).map(line => line.replace(/\d{4,}/g, '<n>').slice(0, 80));
    const signature = [(lines[0] || '').replace(/0x[0-9a-f]+/gi, '<hex>').replace(/\d+(\.\d+)?/g, '<n>').slice(0, 200), ...values].join(' | ');
    let cluster = clusters.get(signature);
    if (!cluster) {
      // The attempts are sorted from the newest, so the sample is the newest one.
      cluster = { signature, attempts: 0, bots: new Set(), status: attempt.status, sample: message.slice(0, ERROR_SAMPLE_LENGTH), sampleBot: attempt.bot, sampleDay: attempt.day, sampleRun: runUrl(attempt.run_id, attempt.run_attempt) };
      clusters.set(signature, cluster);
    }
    cluster.attempts++;
    cluster.bots.add(attempt.bot);
  }
  return [...clusters.values()].sort((a, b) => b.attempts - a.attempts).slice(0, 4).map(cluster => ({ ...cluster, bots: [...cluster.bots].sort() }));
}

// The database has the path relative to the test directory of the project.
function resolveFile(file, project) {
  const roots = project === 'playwright-test' || project === 'image_tools' ? ['tests/playwright-test']
    : project === 'installation tests' ? ['tests/installation'] : ['tests'];
  for (const root of [...roots, 'tests', 'tests/playwright-test', 'tests/installation', 'packages/html-reporter/src', 'packages/web/src']) {
    const candidate = path.posix.normalize(`${root}/${file}`);
    if (fs.existsSync(path.join(REPO_DIR, candidate)))
      return candidate;
  }
  const found = git(['ls-files', `*/${path.posix.basename(file)}`]).split('\n').filter(Boolean);
  return found.length === 1 ? found[0] : file;
}

function runUrl(runId, attempt) {
  return runId ? `https://github.com/${REPOSITORY}/actions/runs/${runId}/attempts/${attempt}` : undefined;
}

function git(args) {
  return execFileSync('git', args, { cwd: REPO_DIR, encoding: 'utf8' }).trim();
}

function addDays(day, count) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

function sum(rows, key) {
  return rows.reduce((total, row) => total + Number(row[key]), 0);
}

// The tests need two decimals: their share is far below 1%.
function percent(part, whole, fine) {
  if (!whole)
    return 'n/a';
  const value = 100 * part / whole;
  if (value === 0)
    return '0%';
  if (fine)
    return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)}%`;
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)}%`;
}

// ---------------------------------------------------------------------------------------------
// render
// ---------------------------------------------------------------------------------------------

const VERDICTS = {
  skip: { label: 'Skip', hint: 'cannot pass in that configuration' },
  fix: { label: 'Fix the test', hint: 'the test is wrong' },
  issue: { label: 'File an issue', hint: 'the product is wrong' },
  uncertain: { label: 'Uncertain', hint: 'the evidence does not decide' },
  resolved: { label: 'Resolved on main', hint: 'a commit fixed or skipped it' },
};
const CONFIDENCES = ['high', 'medium', 'low'];

function render(options) {
  if (!options.data || !options.triage || !options.out)
    throw new Error('render needs --data, --triage and --out');
  const data = JSON.parse(fs.readFileSync(options.data, 'utf8'));
  const triage = JSON.parse(fs.readFileSync(options.triage, 'utf8'));
  const testsById = new Map([...data.tests, ...data.rest].map(test => [test.id, test]));

  const seen = new Set();
  const items = triage.items.map((item, index) => {
    const label = `Item ${index + 1} ("${item.title}")`;
    if (item.issue && !item.issue.url && !(item.issue.repo && item.issue.title))
      throw new Error(`${label}: the issue needs "url", or "repo" and "title".`);
    if (!VERDICTS[item.verdict])
      throw new Error(`${label}: unknown verdict "${item.verdict}". Use one of ${Object.keys(VERDICTS).join(', ')}.`);
    if (!CONFIDENCES.includes(item.confidence))
      throw new Error(`${label}: unknown confidence "${item.confidence}". Use one of ${CONFIDENCES.join(', ')}.`);
    if (!item.tests?.length)
      throw new Error(`${label}: no tests.`);
    const tests = item.tests.map(id => {
      if (!testsById.has(id))
        throw new Error(`${label}: the test "${id}" is not in data.json.`);
      if (seen.has(id))
        throw new Error(`${label}: the test "${id}" is in two items.`);
      seen.add(id);
      return testsById.get(id);
    });
    return { ...item, tests, failed: sum(tests, 'failed'), flaky: sum(tests, 'flaky') };
  });
  // The open items come first. The resolved ones need no action: they go to the end of the list.
  items.sort((a, b) => (a.verdict === 'resolved') - (b.verdict === 'resolved'));
  items.forEach((item, index) => item.no = index + 1);
  const untriaged = [...data.tests.filter(test => !seen.has(test.id)), ...data.rest.filter(test => !seen.has(test.id))];

  const from = formatDay(data.window.from), to = formatDay(data.window.to, true);
  const title = `Playwright test triage, ${from} to ${to}`;
  const content = [
    renderHeader(data, triage, options, from, to),
    renderTrend(data),
    renderSummary(data, items),
    renderItems(data, items),
    renderRest(data, untriaged),
    renderMethod(data),
  ].join('\n');
  const template = fs.readFileSync(path.join(SKILL_DIR, 'template.html'), 'utf8');
  fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
  fs.writeFileSync(options.out, template.replace('{{TITLE}}', () => esc(title)).replace('{{CONTENT}}', () => content));
  console.log(`Wrote ${options.out}: ${items.length} items for ${seen.size} tests, ${untriaged.length} tests in the "not triaged" table.`);
}

function renderHeader(data, triage, options, from, to) {
  const commitUrl = `https://github.com/${data.repository}/commit/${data.commit}`;
  return `
<h1>Playwright test triage</h1>
<p class="lede">Failing and flaky tests on the CI bots, ${from} to ${to}.</p>
<div class="meta">
  <span>Scope: ${esc(data.scope)}</span>
  <span>Checkout: <a href="${commitUrl}"><code>${data.commit.slice(0, 9)}</code></a></span>
  <span>Generated: ${data.generatedAt.slice(0, 10)}</span>
  ${options['run-url'] ? `<span><a href="${esc(options['run-url'])}">Agent run</a></span>` : ''}
</div>
${triage.summary ? `<div class="note">${inline(triage.summary)}</div>` : ''}`;
}

// ---- trend ----------------------------------------------------------------------------------

function renderTrend(data) {
  const charted = data.workflows.filter(workflow => workflow.charted);
  const panels = [
    { name: 'All workflows', sub: `${data.all.workflows} workflows, ${format(sum(data.all.days, 'jobs'))} jobs`, days: data.all.days },
    ...charted.map(workflow => ({ name: workflow.name, sub: `${workflow.bots} bots, ${format(workflow.jobs)} jobs`, days: workflow.days, retries: workflow.retries })),
  ];
  // The top of the axis and the step of its ticks, in percent. All charts of one kind share it.
  const scales = [[0.5, 0.1], [1, 0.25], [2, 0.5], [3, 1], [5, 1], [10, 2], [20, 5], [30, 10], [40, 10], [50, 10], [60, 20], [80, 20], [100, 25]];
  for (const kind of Object.values(KINDS)) {
    const peak = Math.max(...panels.flatMap(panel => panel.days.map(day => day[kind.total] ? 100 * (day[kind.failed] + day[kind.flaky]) / day[kind.total] : 0)));
    kind.scale = scales.find(([max]) => max >= peak) ?? [100, 25];
  }

  const all = panels[0];
  const jobs = halves(all.days, KINDS.jobs), tests = halves(all.days, KINDS.tests);
  const perDay = key => `<span>about ${average(tests.now[key] / tests.now.days)} of ${average(tests.now.total / tests.now.days)} tests a day</span>`;
  const tiles = [
    tile('Failed jobs', percent(jobs.now.failed, jobs.now.total), delta(jobs, 'failed', false)),
    tile('Flaky jobs', percent(jobs.now.flaky, jobs.now.total), delta(jobs, 'flaky', false)),
    tile('Failed tests', percent(tests.now.failed, tests.now.total, true), `${delta(tests, 'failed', true)}<br>${perDay('failed')}`),
    tile('Flaky tests', percent(tests.now.flaky, tests.now.total, true), `${delta(tests, 'flaky', true)}<br>${perDay('flaky')}`),
  ];
  const notCharted = data.workflows.filter(workflow => !workflow.charted);
  const withRetries = data.workflows.filter(workflow => workflow.triaged && workflow.retries?.length);

  const table = kind => `<div class="tablewrap"><table>
    <thead><tr><th>Day</th>${panels.map(panel => `<th class="n">${esc(panel.name)}<br>${kind.noun}</th><th class="n">failed</th><th class="n">flaky</th>`).join('')}</tr></thead>
    <tbody>
${all.days.map((day, i) => `      <tr><td class="nowrap">${formatDay(day.day)}</td>${panels.map(panel => {
    const d = panel.days[i];
    const total = d[kind.total];
    return `<td class="n">${format(total)}</td><td class="n">${total ? `${d[kind.failed]} (${percent(d[kind.failed], total, kind.fine)})` : ''}</td><td class="n">${total ? `${d[kind.flaky]} (${percent(d[kind.flaky], total, kind.fine)})` : ''}</td>`;
  }).join('')}</tr>`).join('\n')}
    </tbody>
  </table></div>`;

  return `
<h2 id="trend">Failed and flaky jobs and tests</h2>
<p class="lede">Each workflow has two charts: the share of its jobs and the share of its tests, for each day (UTC). A job is one bot in one run. A test is one file and title, on all the bots of the workflow together. Charts of the same kind have the same scale.</p>
<div class="tiles">${tiles.join('')}</div>
<p class="small" style="margin-bottom:16px">All workflows, the last 7 days against the 7 days before. The numbers for tests are the average of the days.</p>
<div class="legend">
  <span><i class="swatch failed"></i>Failed. Job: a test failed after its retries. Test: it failed in at least one job of the day.</span>
  <span><i class="swatch flaky"></i>Flaky. Job: no test failed, a test passed only on a retry. Test: it failed in no job, and passed only on a retry in at least one.</span>
</div>
<div class="panels">
${panels.map(panel => renderPanel(panel)).join('\n')}
</div>
${notCharted.length ? `<p class="small" style="margin-top:10px">No chart: ${notCharted.map(w => `${esc(w.name)} (${esc(w.note || `${w.jobs} jobs`)})`).join('; ')}.</p>` : ''}
<details>
  <summary>Data tables</summary>
  <p class="small">Jobs</p>
  ${table(KINDS.jobs)}
  <p class="small" style="margin-top:14px">Tests</p>
  ${table(KINDS.tests)}
</details>
${withRetries.length ? `<details>
  <summary>Retries by workflow and project</summary>
  <p class="small" style="max-width:90ch">The number of retries comes from the Playwright config of the project on CI. "Most seen" is the highest retry in the results of the window: it is higher than the config when a test file sets its own retries. A test without retries cannot be flaky: each of its flakes counts as failed.</p>
  <div class="tablewrap"><table>
    <thead><tr><th>Workflow</th><th>Project</th><th class="n">Retries</th><th class="n">Most seen</th><th>Config</th></tr></thead>
    <tbody>
${withRetries.flatMap(workflow => workflow.retries.map(r => `      <tr><td>${esc(workflow.name)}</td><td>${esc(r.project)}</td><td class="n">${r.configured ?? ''}</td><td class="n">${r.seen}</td><td>${r.config ? `<code>${esc(r.config)}</code>` : 'not known'}</td></tr>`)).join('\n')}
    </tbody>
  </table></div>
</details>` : ''}`;
}

// The two kinds of charts, and the keys of a day that each one reads.
const KINDS = {
  jobs: { noun: 'jobs', total: 'jobs', failed: 'failed', flaky: 'flaky', fine: false },
  tests: { noun: 'tests', total: 'tests', failed: 'failedTests', flaky: 'flakyTests', fine: true },
};

// The totals of the last 7 days, and of the 7 days before when the window has them.
function halves(days, kind) {
  const total = part => ({
    total: sum(part, kind.total),
    failed: sum(part, kind.failed),
    flaky: sum(part, kind.flaky),
    days: Math.max(1, part.filter(day => day[kind.total]).length),
  });
  return { now: total(days.slice(-7)), before: days.length >= 14 ? total(days.slice(-14, -7)) : undefined };
}

function delta(recent, key, fine) {
  if (!recent.before?.total || !recent.now.total)
    return '';
  const now = recent.now[key] / recent.now.total, before = recent.before[key] / recent.before.total;
  const direction = Math.abs(now - before) < (fine ? 0.0002 : 0.002) ? 'same' : now < before ? 'good' : 'bad';
  const word = { same: 'the same as', good: '&#9660; down from', bad: '&#9650; up from' }[direction];
  return `<span class="${direction}">${word}</span> ${percent(recent.before[key], recent.before.total, fine)}`;
}

function tile(label, value, deltaHtml) {
  return `<div class="tile"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="delta">${deltaHtml || '&nbsp;'}</div></div>`;
}

function renderPanel(panel) {
  const box = kind => {
    const recent = halves(panel.days, kind).now;
    const perDay = count => average(count / recent.days);
    const counts = kind === KINDS.jobs
      ? `${format(recent.failed)} failed and ${format(recent.flaky)} flaky of ${format(recent.total)} jobs, last 7 days`
      : `about ${perDay(recent.failed)} failed and ${perDay(recent.flaky)} flaky of ${perDay(recent.total)} tests a day, last 7 days`;
    return `<div class="chartbox">
    <div class="now">
      <span class="kind">${kind === KINDS.jobs ? 'Jobs' : 'Tests'}</span>
      <span><i class="swatch failed"></i><b>${percent(recent.failed, recent.total, kind.fine)}</b> failed</span>
      <span><i class="swatch flaky"></i><b>${percent(recent.flaky, recent.total, kind.fine)}</b> flaky</span>
    </div>
    <div class="counts">${counts}</div>
    ${renderChart(panel, kind)}
  </div>`;
  };
  return `<figure class="panel">
  <figcaption><h3>${esc(panel.name)}</h3><span class="sub">${esc(panel.sub)}</span>${panel.retries?.length ? `<span class="sub">${esc(retriesText(panel.retries))}</span>` : ''}</figcaption>
  <div class="charts">
  ${box(KINDS.jobs)}
  ${box(KINDS.tests)}
  </div>
</figure>`;
}

// "Retries: 3 for chromium-*, firefox-*; 1 for android-*".
function retriesText(retries) {
  const groups = new Map();
  for (const entry of retries) {
    const key = entry.configured ?? `at least ${entry.seen}`;
    groups.set(key, [...(groups.get(key) || []), entry.project]);
  }
  const own = retries.filter(entry => entry.configured !== undefined && entry.seen > entry.configured);
  const ownText = own.length ? `. Some files of ${collapseProjects(own.map(entry => entry.project))} set their own, up to ${Math.max(...own.map(entry => entry.seen))}` : '';
  if (groups.size === 1)
    return `Retries: ${[...groups.keys()][0]}${ownText}${[...groups.keys()][0] === 0 && !own.length ? '. A flake counts as failed' : ''}`;
  return `Retries: ${[...groups].map(([count, projects]) => `${count} for ${collapseProjects(projects)}`).join('; ')}${ownText}`;
}

// chromium-library and chromium-page become chromium-*.
function collapseProjects(projects) {
  const prefix = project => project.includes('-') ? project.slice(0, project.lastIndexOf('-')) : undefined;
  const result = [];
  for (const project of projects) {
    const shared = prefix(project) && projects.filter(other => prefix(other) === prefix(project)).length > 1;
    const name = shared ? `${prefix(project)}-*` : project;
    if (!result.includes(name))
      result.push(name);
  }
  return result.join(', ');
}

// Stacked columns: failed at the baseline, flaky above it, with a 2px gap.
function renderChart(panel, kind) {
  const [scale, tick] = kind.scale;
  const width = 460, height = 170, left = 40, right = 6, top = 8, bottom = 24;
  const plotW = width - left - right, plotH = height - top - bottom;
  const band = plotW / panel.days.length;
  const barW = Math.min(20, band - 8);
  const y = value => top + plotH - plotH * value / scale;
  const parts = [];
  for (let step = 0; step * tick <= scale + 1e-9; step++) {
    const value = step * tick;
    parts.push(`<line class="${value ? 'grid' : 'base'}" x1="${left}" x2="${width - right}" y1="${round(y(value))}" y2="${round(y(value))}"/>`);
    parts.push(`<text x="${left - 6}" y="${round(y(value) + 4)}" text-anchor="end">${Number(value.toFixed(2))}%</text>`);
  }
  panel.days.forEach((day, i) => {
    const x = left + band * i + (band - barW) / 2;
    const date = new Date(`${day.day}T00:00:00Z`);
    if (i % 2 === 0 || panel.days.length <= 8) {
      const label = i === 0 || date.getUTCDate() <= 2 ? `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}` : String(date.getUTCDate());
      parts.push(`<text x="${round(x + barW / 2)}" y="${height - 7}" text-anchor="middle">${label}</text>`);
    }
    const total = day[kind.total], failed = day[kind.failed], flaky = day[kind.flaky];
    let tip = `${WEEKDAYS[date.getUTCDay()]} ${formatDay(day.day)}|No runs on main`;
    if (!total) {
      parts.push(`<rect class="norun" x="${round(x + barW / 2 - 1.5)}" y="${round(y(0) - 4.5)}" width="3" height="3" rx="1.5"/>`);
    } else {
      const failedH = failed ? Math.max(2, plotH * (100 * failed / total) / scale) : 0;
      const flakyH = flaky ? Math.max(2, plotH * (100 * flaky / total) / scale) : 0;
      const gap = failedH && flakyH ? 2 : 0;
      if (failedH)
        parts.push(column('bar-failed', x, y(0) - failedH, barW, failedH, !flakyH));
      if (flakyH)
        parts.push(column('bar-flaky', x, y(0) - failedH - gap - flakyH, barW, flakyH, true));
      const head = kind === KINDS.jobs ? `${format(total)} jobs in ${day.runs} runs` : `${format(total)} tests in ${day.runs} runs`;
      tip = `${WEEKDAYS[date.getUTCDay()]} ${formatDay(day.day)}|${head}|Failed: ${failed} of ${format(total)} (${percent(failed, total, kind.fine)})|Flaky: ${flaky} of ${format(total)} (${percent(flaky, total, kind.fine)})`;
    }
    parts.push(`<rect class="hit" x="${round(left + band * i)}" y="${top}" width="${round(band)}" height="${plotH}" data-tip="${esc(tip)}"><title>${esc(tip.replace(/\|/g, '\n'))}</title></rect>`);
  });
  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(`${panel.name}: share of failed and flaky ${kind.noun} per day. The data tables below the charts have the numbers.`)}">${parts.join('')}</svg>`;
}

// A column with a rounded data end and a square end at the baseline side.
function column(className, x, y, w, h, rounded) {
  const r = rounded ? Math.min(4, h, w / 2) : 0;
  const d = `M${round(x)},${round(y + h)}V${round(y + r)}${r ? `Q${round(x)},${round(y)} ${round(x + r)},${round(y)}` : ''}H${round(x + w - r)}${r ? `Q${round(x + w)},${round(y)} ${round(x + w)},${round(y + r)}` : ''}V${round(y + h)}Z`;
  return `<path class="${className}" d="${d}"/>`;
}

// One small column per day: when the test had problems. The height is relative to its worst day.
function renderStrip(days) {
  const cell = 7, height = 18, width = days.length * cell;
  const peak = Math.max(1, ...days.map(day => day.failed + day.flaky));
  const parts = days.map((day, i) => {
    const x = i * cell;
    const tip = `${formatDay(day.day)}|${day.total ? `${day.failed} failed, ${day.flaky} flaky of ${day.total} jobs` : 'Did not run'}`;
    let marks = '';
    if (!day.total) {
      marks = '';
    } else if (!(day.failed + day.flaky)) {
      marks = `<rect class="norun" x="${x + 1}" y="${height - 2}" width="${cell - 2}" height="1.5"/>`;
    } else {
      const failedH = day.failed ? Math.max(2, (height - 2) * day.failed / peak) : 0;
      const flakyH = day.flaky ? Math.max(2, (height - 2) * day.flaky / peak) : 0;
      if (failedH)
        marks += `<rect class="bar-failed" x="${x + 1}" y="${round(height - failedH)}" width="${cell - 2}" height="${round(failedH)}" rx="1"/>`;
      if (flakyH)
        marks += `<rect class="bar-flaky" x="${x + 1}" y="${round(Math.max(0, height - failedH - flakyH - (failedH ? 1 : 0)))}" width="${cell - 2}" height="${round(flakyH)}" rx="1"/>`;
    }
    return `${marks}<rect class="hit" x="${x}" y="0" width="${cell}" height="${height}" data-tip="${esc(tip)}"><title>${esc(tip.replace(/\|/g, '\n'))}</title></rect>`;
  });
  return `<svg class="strip" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Problems per day">${parts.join('')}</svg>`;
}

// ---- triage ---------------------------------------------------------------------------------

function renderSummary(data, items) {
  const open = items.filter(item => item.verdict !== 'resolved');
  const resolved = items.filter(item => item.verdict === 'resolved');
  const jobs = group => sum(group, 'failed') + sum(group, 'flaky');
  const testCount = group => sum(group.map(item => ({ n: item.tests.length })), 'n');
  const tiles = Object.entries(VERDICTS).filter(([verdict]) => verdict !== 'resolved').map(([verdict, info]) => {
    const group = items.filter(item => item.verdict === verdict);
    const count = testCount(group);
    return `<div class="tile"><div class="label"><span class="badge v-${verdict}">${info.label}</span></div><div class="value">${group.length} <span class="small">${group.length === 1 ? 'item' : 'items'}</span></div><div class="delta">${count} ${count === 1 ? 'test' : 'tests'}, ${format(sum(group, 'failed'))} failed and ${format(sum(group, 'flaky'))} flaky jobs</div></div>`;
  });
  const resolvedText = resolved.length
    ? ` ${testCount(resolved)} of them are already <a href="#resolved">resolved on main</a> (${percent(jobs(resolved), data.totals.affectedJobs)} of the total): they are at the end of the list. The table has the other ${testCount(open)}, in ${open.length} items (${percent(jobs(open), data.totals.affectedJobs)}).`
    : ` The table has them in ${open.length} items.`;
  return `
<h2 id="triage">Triage</h2>
<p class="lede">${data.totals.testsWithProblems} tests failed or were flaky at least once in the ${data.window.days} days, ${format(data.totals.affectedJobs)} times in total. The ${testCount(items)} tests with the most failed and flaky jobs are ${percent(jobs(items), data.totals.affectedJobs)} of that.${resolvedText} The numbers count jobs, on all bots together.</p>
<div class="verdicts">${tiles.join('')}</div>
${renderItemTable(data, open)}`;
}

function renderItemTable(data, items) {
  return `<div class="tablewrap"><table>
  <thead><tr><th>#</th><th style="width:40%">Problem</th><th>Where</th><th class="n">Failed</th><th class="n">Flaky</th><th>${data.window.days} days</th><th>Recommendation</th></tr></thead>
  <tbody>
${items.map(item => `    <tr><td class="n">${item.no}</td><td><a href="#item-${item.no}">${inline(item.title)}</a>${item.tests.length > 1 ? ` <span class="small">(${item.tests.length} tests)</span>` : ''}</td><td>${inline(item.where || '')}</td><td class="n">${item.failed}</td><td class="n">${item.flaky}</td><td class="nowrap">${renderStrip(mergeDays(item.tests))}</td><td class="nowrap"><span class="badge v-${item.verdict}">${VERDICTS[item.verdict].label}</span></td></tr>`).join('\n')}
  </tbody>
</table></div>`;
}

function mergeDays(tests) {
  const withDays = tests.filter(test => test.days);
  if (!withDays.length)
    return [];
  return withDays[0].days.map((day, i) => ({
    day: day.day,
    failed: sum(withDays.map(test => test.days[i]), 'failed'),
    flaky: sum(withDays.map(test => test.days[i]), 'flaky'),
    total: sum(withDays.map(test => test.days[i]), 'total'),
  }));
}

function renderItems(data, items) {
  const open = items.filter(item => item.verdict !== 'resolved');
  const resolved = items.filter(item => item.verdict === 'resolved');
  const count = sum(resolved.map(item => ({ n: item.tests.length })), 'n');
  return `
<h2 id="items">Items</h2>
<p class="lede">One card for each problem, in the order of the table.</p>
${open.map(item => renderItem(data, item)).join('\n')}
${resolved.length ? `<details class="group" id="resolved">
  <summary><h2>Resolved on main</h2><span class="small">${resolved.length} ${resolved.length === 1 ? 'item' : 'items'}, ${count} ${count === 1 ? 'test' : 'tests'}, ${format(sum(resolved, 'failed'))} failed and ${format(sum(resolved, 'flaky'))} flaky jobs. No action.</span></summary>
  <p class="lede">A commit on main already fixed these problems or skipped the tests. They are here to explain the numbers of the window.</p>
  ${renderItemTable(data, resolved)}
  <div style="height:16px"></div>
${resolved.map(item => renderItem(data, item)).join('\n')}
</details>` : ''}`;
}

// An open issue that covers the problem, an issue that this run files, or a draft for a person.
function renderIssue(issue) {
  if (issue.url) {
    const number = issue.url.match(/\/issues\/(\d+)/)?.[1];
    return `<div class="issue-draft"><div class="small">Open issue${issue.repo ? ` in <code>${esc(issue.repo)}</code>` : ''}</div><a href="${esc(issue.url)}">${number ? `#${number}` : esc(issue.url)}</a>${issue.title ? ` <strong>${esc(issue.title)}</strong>` : ''}</div>`;
  }
  const search = `https://github.com/${issue.repo}/issues?q=${encodeURIComponent(`is:issue in:title "${issue.title}"`)}`;
  const head = issue.filed
    ? `Issue in <code>${esc(issue.repo)}</code>, filed by this run. <a href="${esc(search)}">Find it by its title</a>`
    : `Issue draft for <code>${esc(issue.repo)}</code>, not filed`;
  return `<div class="issue-draft"><div class="small">${head}</div><strong>${esc(issue.title)}</strong><details><summary>Text of the issue</summary><pre>${esc(issue.body || '')}</pre></details></div>`;
}

function renderItem(data, item) {
  const fields = [];
  fields.push(['Tests', `<ul class="tests">${item.tests.map(test => renderTest(data, test)).join('')}</ul>`]);
  fields.push(['Where', `${item.where ? `<div>${inline(item.where)}</div>` : ''}${renderBots(item.tests)}`]);
  const errors = renderErrors(item.tests);
  if (errors)
    fields.push(['Error', errors]);
  if (item.evidence?.length)
    fields.push(['Evidence', `<ul>${item.evidence.map(entry => `<li>${inline(entry)}</li>`).join('')}</ul>`]);
  let recommendation = `<p>${inline(item.recommendation || '')}</p>`;
  if (item.diff)
    recommendation += renderDiff(item.diff);
  if (item.issue)
    recommendation += renderIssue(item.issue);
  fields.push(['Recommendation', recommendation]);
  if (item.verified)
    fields.push(['Verified', inline(item.verified)]);
  // The cards of the resolved items are in a closed section, and start closed too.
  return `<details class="card" id="item-${item.no}"${item.verdict === 'resolved' ? '' : ' open'}>
  <summary><span class="no">${item.no}</span><h3>${inline(item.title)}</h3><span class="badges"><span class="badge v-${item.verdict}">${VERDICTS[item.verdict].label}</span><span class="badge conf">${item.confidence} confidence</span></span></summary>
  <p class="cause">${inline(item.cause || '')}</p>
  <dl class="field">
${fields.map(([name, html]) => `    <dt>${name}</dt><dd>${html}</dd>`).join('\n')}
  </dl>
</details>`;
}

function renderTest(data, test) {
  const separator = test.id.indexOf(' › ');
  const title = test.title ?? test.id.slice(separator + 3);
  const file = test.file ?? test.id.slice(0, separator);
  const exists = test.file && fs.existsSync(path.join(REPO_DIR, test.file));
  const location = exists
    ? `<a href="https://github.com/${data.repository}/blob/${data.commit}/${test.file}${test.line ? `#L${test.line}` : ''}"><code>${esc(file)}${test.line ? `:${test.line}` : ''}</code></a>`
    : `<code>${esc(file)}</code>`;
  return `<li><div>${location} ${esc(title)}</div><div class="counts"><span>${test.failed} failed, ${test.flaky} flaky of ${format(test.total)} jobs</span>${test.days ? renderStrip(test.days) : ''}${test.history ? `<span>${renderHistory(test.history)}</span>` : ''}</div>${test.pullRequestRuns?.total ? `<div class="counts"><span>In pull request runs, not counted above: ${test.pullRequestRuns.failed} failed, ${test.pullRequestRuns.flaky} flaky of ${format(test.pullRequestRuns.total)} jobs</span></div>` : ''}</li>`;
}

function renderHistory(history) {
  const first = history.firstProblem <= addDays(history.databaseStarts, 1) ? `problems since ${formatDay(history.firstProblem)} or earlier (the start of the database)`
    : history.firstProblem === history.firstRun ? `first problem ${formatDay(history.firstProblem)}, in its first run`
      : `first problem ${formatDay(history.firstProblem)}`;
  const jobs = count => `${count} ${count === 1 ? 'job' : 'jobs'}`;
  const since = [history.passedJobsSince ? `passed in ${jobs(history.passedJobsSince)}` : '', history.skippedJobsSince ? `skipped in ${jobs(history.skippedJobsSince)}` : ''].filter(Boolean).join(' and ');
  return `${first}, last ${formatDay(history.lastProblem)}${since ? `, then ${since} on the same bots` : ''}`;
}

function renderBots(tests) {
  const bots = new Map();
  const clean = new Set();
  for (const test of tests) {
    for (const bot of test.affectedBots || []) {
      const key = `${bot.bot}|${bot.project}`;
      const entry = bots.get(key) || { bot: bot.bot, project: bot.project, failed: 0, flaky: 0, total: 0 };
      entry.failed += bot.failed;
      entry.flaky += bot.flaky;
      entry.total += bot.total;
      bots.set(key, entry);
    }
    for (const bot of test.cleanBots || [])
      clean.add(bot.bot);
  }
  for (const entry of bots.values())
    clean.delete(entry.bot);
  const rows = [...bots.values()].sort((a, b) => (b.failed + b.flaky) - (a.failed + a.flaky));
  if (!rows.length)
    return '';
  const shown = rows.slice(0, 6);
  const more = rows.length - shown.length;
  return `<div class="bots">${shown.map(row => `<span class="name">${esc(row.bot)} <small>${esc(row.project)}</small></span><span class="meter" title="${row.failed} failed, ${row.flaky} flaky of ${row.total} jobs">${row.failed ? `<i class="f" style="width:${round(100 * row.failed / row.total)}%"></i>` : ''}${row.flaky ? `<i class="k" style="width:${round(100 * row.flaky / row.total)}%"></i>` : ''}</span><span class="fig">${[row.failed ? `${row.failed} failed` : '', row.flaky ? `${row.flaky} flaky` : ''].filter(Boolean).join(', ')} of ${row.total}</span>`).join('')}</div>
<div class="small" style="margin-top:6px">${more > 0 ? `And ${more} more bots with fewer problems. ` : ''}${clean.size ? `No problem on ${clean.size} other ${clean.size === 1 ? 'bot' : 'bots'}.` : 'No bot ran these tests without a problem.'}</div>`;
}

function renderErrors(tests) {
  const clusters = tests.flatMap(test => (test.errors || []).map(error => ({ ...error, test })));
  if (!clusters.length)
    return '';
  // The same error in several tests of the item is shown once.
  const merged = new Map();
  for (const cluster of clusters) {
    const entry = merged.get(cluster.signature);
    if (entry)
      entry.attempts += cluster.attempts;
    else
      merged.set(cluster.signature, { ...cluster });
  }
  const sorted = [...merged.values()].sort((a, b) => b.attempts - a.attempts);
  const one = cluster => `<pre class="error">${esc(cluster.sample)}</pre><div class="small" style="margin:4px 0 8px">${cluster.attempts} failed attempts with this error. Newest: ${esc(cluster.sampleBot || '')}, ${formatDay(cluster.sampleDay)}${cluster.sampleRun ? `, <a href="${cluster.sampleRun}">run</a>` : ''}.</div>`;
  const [first, ...others] = sorted;
  return one(first) + (others.length ? `<details><summary>${others.length} more ${others.length === 1 ? 'error' : 'errors'}</summary>${others.map(one).join('')}</details>` : '');
}

function renderDiff(diff) {
  const lines = diff.replace(/\n+$/, '').split('\n').map(line => {
    const text = esc(line) || ' ';
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index '))
      return `<span class="hunk">${text}</span>`;
    if (line.startsWith('@@'))
      return `<span class="hunk">${text}</span>`;
    if (line.startsWith('+'))
      return `<span class="add">${text}</span>`;
    if (line.startsWith('-'))
      return `<span class="del">${text}</span>`;
    return text;
  });
  return `<pre class="diff">${lines.join('\n')}</pre>`;
}

function renderRest(data, untriaged) {
  const parts = [];
  if (untriaged.length) {
    parts.push(`
<h2 id="rest">Not triaged</h2>
<p class="lede">The next tests of the ranking. ${data.totals.testsWithProblems} tests had a problem in the window; this table and the items above show ${untriaged.length + data.tests.length - untriaged.filter(test => test.days).length} of them.</p>
<div class="tablewrap"><table>
  <thead><tr><th class="n">Rank</th><th>Test</th><th class="n">Failed</th><th class="n">Flaky</th><th class="n">Jobs</th></tr></thead>
  <tbody>
${untriaged.map(test => `    <tr><td class="n">${test.rank}</td><td>${esc(test.id)}</td><td class="n">${test.failed}</td><td class="n">${test.flaky}</td><td class="n">${format(test.total)}</td></tr>`).join('\n')}
  </tbody>
</table></div>`);
  }
  if (data.incidents.length) {
    parts.push(`
<h2 id="incidents">Jobs with many failed tests</h2>
<p class="lede">A job with 10 or more failed tests is one event with one cause, such as a browser that crashed. Its tests are not triaged one by one.</p>
<div class="tablewrap"><table>
  <thead><tr><th>Day</th><th>Workflow</th><th>Bot</th><th class="n">Failed tests</th><th>Commit</th><th>Run</th></tr></thead>
  <tbody>
${data.incidents.map(incident => `    <tr><td class="nowrap">${formatDay(incident.day)}</td><td>${esc(incident.workflow)}</td><td>${esc(incident.bot)}</td><td class="n">${incident.failed}</td><td><a href="https://github.com/${data.repository}/commit/${incident.commit}"><code>${incident.commit.slice(0, 9)}</code></a></td><td><a href="${incident.run}">run</a></td></tr>`).join('\n')}
  </tbody>
</table></div>`);
  }
  return parts.join('\n');
}

function renderMethod(data) {
  const excluded = data.workflows.filter(workflow => !workflow.triaged);
  return `
<h2 id="method">How to read this page</h2>
<ul class="small" style="max-width:90ch">
  <li>The numbers come from the test results database of the bots, for ${esc(data.scope)}. Pull request runs are not counted, because they also fail for the change under review.</li>
  <li>A job is one bot in one run attempt. A job failed when at least one test failed after its retries. A job is flaky when no test failed and at least one test passed only on a retry. Tests that are expected to fail are not counted.</li>
  <li>A test is one file and title, on all bots and projects together. Its numbers count the jobs where it failed or was flaky.</li>
  <li>A job that did not upload its test results, for example because the machine failed before the tests, is not in the database and not on this page.</li>
  ${excluded.length ? `<li>Left out: ${excluded.map(workflow => `${esc(workflow.name)} (${esc(workflow.note)})`).join('; ')}.</li>` : ''}
  <li>The verdicts: <b>Skip</b>: the test cannot pass in that configuration, and that is not a defect. <b>Fix the test</b>: the product is right and the test is wrong. <b>File an issue</b>: the test is right and the product is wrong. <b>Uncertain</b>: the evidence does not decide. <b>Resolved on main</b>: a commit fixed the problem or skipped the test, no action.</li>
</ul>`;
}

// ---- formatting -----------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatDay(day, withYear) {
  if (!day)
    return '';
  const date = new Date(`${day}T00:00:00Z`);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}${withYear ? ` ${date.getUTCFullYear()}` : ''}`;
}

// An average of counts: one decimal below 10, so that a small number does not show as 0.
function average(value) {
  return value > 0 && value < 10 ? String(Number(value.toFixed(1))) : format(Math.round(value));
}

function format(number) {
  return Number(number).toLocaleString('en-US');
}

function round(number) {
  return Math.round(number * 10) / 10;
}

function esc(text) {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// The text fields of triage.json: `code`, **bold** and [text](url). Everything else is escaped.
function inline(text) {
  const codes = [];
  let html = esc(text).replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  html = html.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
  return html.replace(/\u0000(\d+)\u0000/g, (_, index) => `<code>${codes[Number(index)]}</code>`);
}

// ---------------------------------------------------------------------------------------------

const [command, ...rest] = process.argv.slice(2);
if (command === 'collect') {
  await collect(parseArgs({ args: rest, options: {
    'out': { type: 'string' },
    'days': { type: 'string', default: '14' },
    'top': { type: 'string', default: '20' },
    'db': { type: 'string', default: process.env.TRDB_DB_PATH || path.join(REPO_DIR, 'utils/test-results-db/test-results.duckdb') },
  } }).values);
} else if (command === 'render') {
  render(parseArgs({ args: rest, options: {
    'data': { type: 'string' },
    'triage': { type: 'string' },
    'out': { type: 'string' },
    'run-url': { type: 'string', default: process.env.RUN_URL || '' },
  } }).values);
} else {
  process.stderr.write(usage);
  process.exitCode = 1;
}
