---
name: playwright-test-triage
description: Triage the failing and flaky tests of the CI bots - chart the share of failed and flaky jobs per workflow over the last two weeks, find the cause of the tests that fail most often, recommend a skip, a test fix, an issue or "uncertain" for each of them, write the results as one HTML page, open a PR with the skips and the fixes, and file issues for the product defects. Use when asked to triage the bots, to find or fix flaky and failing tests on CI, or for a report of the CI health over time.
user-invocable: true
---

# Triage failing and flaky tests on the bots

`/playwright-test-triage [days] [report only]`

The result is one HTML page, `test-triage.html`, one PR, and issues:

- **The page** shows the share of failed and flaky jobs and tests per workflow and day, the
  retries of each workflow, and one card for each problem: the tests, the bots, the error, the
  cause, and a recommendation.
- **The PR** has the skips and the test fixes that the page recommends, and links to the page.
- **The issues** report the product defects that the tests found.

`days` is the length of the window, 14 when it is not given. With `report only`, stop after the
page (step 4): change no test, open no PR and file no issue.

Work in a directory outside the checkout, `<work>` below: the scratchpad, or `$SCRATCH_DIR` in a run
of the Playwright bot. The mechanical steps are in [triage.mjs](triage.mjs) of this skill: `collect`
reads the database, and `render` writes the page from [template.html](template.html).

## 1. Collect

Get the newest snapshot of the test results database, as the
[playwright-test-results](../playwright-test-results/SKILL.md) skill says. One `download` is enough;
the snapshot is at most a few hours old, and each `update` costs API requests.

```bash
GITHUB_TOKEN=$(gh auth token) node utils/test-results-db/cli.ts download
node .claude/skills/playwright-test-triage/triage.mjs collect --out <work> [--days 14] [--top 20]
```

In a run of the Playwright bot, `gh` has no login, so `download` has no token. Get the file
another way: find the newest `test-results-db` artifact of `microsoft/playwright` that is not
expired, get its download URL with the GitHub MCP tools, download the zip, and unzip it to
`utils/test-results-db/test-results.duckdb`. The list of the artifacts needs no token:
`curl -s "https://api.github.com/repos/microsoft/playwright/actions/artifacts?name=test-results-db&per_page=5"`.
The zip is more than 1 GB. When you cannot get the database, stop: write no page from old or
partial data, and say in the summary what failed.

`collect` prints the ranking and writes `<work>/data.json`. It counts only push and schedule runs
on `main`, because a pull request run also fails for the change under review. Definitions:

- A **job** is one bot in one run attempt. A job **failed** when at least one test failed after
  its retries. A job is **flaky** when no test failed, and at least one test passed only on a retry.
- A test is identified by its file and title, on all bots and projects together. Its `failed` and
  `flaky` numbers count jobs. The ranking is by `failed + flaky`.
- The trend also counts tests for each day: a test **failed** on a day when it failed in at least
  one job of the day, and it is **flaky** when it failed in no job and passed only on a retry in at
  least one. `all` has the days of all workflows together; `workflows` has the days of each one.
- `retries` of a workflow has the retries of each of its projects: `configured` comes from the
  Playwright config of the project, and `seen` is the highest retry in the results. A project
  with 0 retries has no flaky tests: each flake counts as failed. Remember this when you compare
  workflows, and when a test fails "sometimes" on such a project. When a workflow gets a new test
  suite, add its config to `RETRY_CONFIGS` in `triage.mjs`.
- `tests` has the top tests with the evidence: `days`, `affectedBots`, `cleanBots`, `errors`
  (the failed attempts grouped by the kind of the error, with the newest full message and its
  run), `pullRequestRuns` and `history`. `pullRequestRuns` counts the same test in pull request
  runs, which have more bots, for example the Chromium roll bots. It is evidence only: a pull
  request also fails for its own change. The history looks at the whole database, not only at
  the window: the first and the last problem, the days with a problem before the window, and the
  number of jobs on the affected bots that passed or skipped the test after the last problem.
- `incidents` are jobs with 10 or more failed tests. Such a job is one event with one cause, such
  as a crashed browser or a broken machine. Do not triage its tests one by one.
- The BiDi workflows are left out: `tests/bidi/expectations` tracks their failures.

## 2. Triage

Go through `tests` from the top. Find the cause of each one before you choose a verdict. Give the
top of the list the most time: it is most of the failed jobs. The tests are independent of each
other. When you can start helper agents, give each agent a group of related tests (the same file,
the same bot or the same error), this section and section 3, and the entries of its tests.

For each test:

1. **Where.** Compare `affectedBots` with `cleanBots`. Find what the affected bots have in common
   and the clean ones do not: the browser, the channel (`chrome`, `msedge`), the operating system,
   the architecture, the Node.js version, or the mode (`tracing-*`, `frozen-time-*`, `headed`,
   `android`, `electron`, `mcp-*`). The workflow files in `.github/workflows/` say what each bot
   sets, for example `PW_CLOCK=frozen` or `PWTEST_TRACE=1`.
2. **What.** Read `errors`. A timeout, an assertion with a wrong value and a crash point to
   different causes. Several clusters can mean several problems in one test.
3. **When.** Read `days` and `history`. A first problem later than the first run means a change
   broke the test: list the commits between the last good run and `firstProblemCommit` with
   `git log`. A first problem in the first run means that the test was added broken on those
   bots. An empty `firstRun` means that the test is older than the database, which keeps about
   four weeks: then a first problem at `databaseStarts` says nothing. `problemDaysBeforeWindow`
   tells one old flake from a long history. A last problem some days ago means that a commit
   changed the outcome: many `passedJobsSince` is a fix, many `skippedJobsSince` is a skip. Find
   that commit. `firstProblemCommit` is where the problem showed first, not always its cause:
   when no commit of the range explains it, look outside the repository. A bot that installs the
   `latest` version of a tool, such as Bun or a browser channel, breaks without a commit; the job
   logs of the last good run and of the first bad run name the versions. The database ends some
   hours ago: when the fix is newer than its last run, check the runs of the fix commit with
   `gh api "repos/microsoft/playwright/actions/runs?head_sha=<sha>"`, and say in the evidence
   that the database has no passed job yet.
4. **The test.** Read the test, its fixtures and its `skip`, `fixme` and `slow` calls. Read
   `git log -5 -- <file>` and the code under test.
5. **Known or not.** Search the issues and PRs for the test title and for the error:
   `gh search issues --repo microsoft/playwright "<words>"`.
6. **More evidence, when you need it.** The playwright-test-results skill tells how to query the
   database (for example the same test in pull request runs, or the duration of the failed
   attempts) and how to get the blob report of a recent run, which has the trace.
7. **Reproduce**, when this machine matches the affected bots:
   `npm run ctest <file>:<line> -- --repeat-each=30 -x --output=<work>/test-results` (`ftest`,
   `wtest` for the other browsers). The own output directory keeps parallel runs apart.
   Set what the bot sets. A flake of a few percent needs some hundred runs to show. A test that
   does not fail here is not evidence that it is good: many flakes need the machine of the bot.

Give several tests one item when they have one cause, for example three screenshot tests that
all fail on the same bot with the same error. A test is in one item only. When one test has two
problems, the item is about the one with more jobs: name the other one in `cause` and `evidence`,
with its numbers, and say what is still open.

### The verdicts

| Verdict | When | The change |
|---|---|---|
| `skip` | The test cannot pass in that configuration, and the reason is not a defect of Playwright: the browser or the platform does not have the feature, or the mode of the bot changes what the test measures. Also when [Best practices](#best-practices) say to skip there. | `test.skip(<condition>, '<reason>')` at the start of the test. Make the condition as narrow as the evidence: do not skip a browser when only one platform fails. |
| `fix` | The product is right and the test is wrong: it has a race, it depends on timing or on order, it keeps state between runs, or it expects a value that can differ. | A change of the test that removes the cause. A longer timeout or a retry is a fix only when the cause is a slow bot. |
| `issue` | The test is right and the product is wrong, in Playwright or in a browser. | No test change. Write the issue draft. A Playwright defect goes to `microsoft/playwright`; a Firefox, WebKit or Chromium defect goes where "Browser bugs" in `AGENTS.md` says. A problem that shows only with a branded channel (Chrome, Edge) goes to `microsoft/playwright` until somebody finds its cause. Name the suspect commit when a change broke the test. |
| `uncertain` | The evidence does not decide between the causes. | None. Say what you checked, what you ruled out, and what evidence can decide. |
| `resolved` | The problem stopped, because a commit on `main` fixed it or skipped the test. | None. Name the commit, say if it is a fix or a skip, and give the number of jobs that passed or skipped the test since. A skip that hides a product defect is not resolved: the verdict is `issue`. |

Rules:

- Do not hide a defect. When a test fails because the product is wrong, the verdict is `issue`,
  also when a skip makes the bots green faster. The only exceptions are in
  [Best practices](#best-practices).
- Do not guess. When two causes fit and you cannot tell them apart, the verdict is `uncertain`.
  A wrong skip removes coverage and a wrong fix wastes a review.
- `confidence` is `high` when you reproduced the problem or the evidence leaves one cause,
  `medium` when one cause is likely, and `low` otherwise. A `low` skip or fix is `uncertain`.

### Best practices

Decisions of the maintainers for cases that come back. They win over the general rules above.
Still find the cause and write it into the item: the best practice decides the verdict, not the
amount of work.

- **Android: skip, more often than not.** When a test has a problem only on the `android` bot,
  skip it there with `it.skip(isAndroid, '<reason>')`. This is also the verdict when the cause is
  a small product defect that shows only on Android. For example, snapshot boxes inside an iframe
  that are 1px off on the emulator are not worth a fix. Fix the test only when the fix is obvious,
  for example a listener that the test must remove. Do not file an issue for such a problem.

## 3. Write triage.json

Write `<work>/triage.json`. Each item names its tests by the `id` of `data.json`.

```json
{
  "summary": "One or two sentences for the top of the page: the state of the bots and the main causes.",
  "items": [
    {
      "tests": ["page/page-evaluate.spec.ts › EV-139 should transfer Float16Array"],
      "title": "Float16Array is not defined in the Android WebView",
      "verdict": "skip",
      "confidence": "high",
      "where": "android",
      "cause": "Two or three sentences: what goes wrong and why.",
      "evidence": [
        "One fact in each entry, with the numbers: fails in 77 of 77 jobs on `android`, passes on all 28 other bots.",
        "A link is markdown: added in [#45012](https://github.com/microsoft/playwright/pull/45012)."
      ],
      "recommendation": "One or two sentences: what to do.",
      "diff": "A unified diff of the proposed change, for skip and fix.",
      "issue": { "repo": "microsoft/playwright", "title": "[Bug]: ...", "body": "Markdown of the issue, for the issue verdict.", "url": "", "filed": false },
      "verified": "How you verified the change, or why you could not. Empty before step 5."
    }
  ]
}
```

In `issue`, `url` is an open issue that already covers the problem, and `filed` says that this
run files the draft (step 6). Leave both out for a draft that a person must file.

Keep `title` under 80 characters and `where` to a few words, such as `webkit on Windows` or
`frozen clock bot`: both go into the summary table, and the card has the list of the bots. The text
fields take `` `code` ``, `**bold**` and `[text](url)`. Order the items by their failed and
flaky jobs, the most first; `render` keeps the order, and moves the `resolved` items into a closed
section at the end of the list. State only what you checked.

## 4. Render the page

```bash
node .claude/skills/playwright-test-triage/triage.mjs render \
  --data <work>/data.json --triage <work>/triage.json --out <page>
```

`<page>` is `$OUTPUT_DIR/test-triage.html` in a run of the Playwright bot, and
`<work>/test-triage.html` otherwise. The page is one file without links to scripts, styles or
fonts, so that it opens from an artifact. `render` fails when an item names a test that is not in
`data.json`, or has an unknown verdict.

Open the page and look at it before you go on: two charts and the retries for each workflow, one
card for each open item, the resolved items in the closed section at the end, no raw HTML from an
error message. Do not edit the page by hand: change `triage.json` and render again.

With `report only`, stop here and report (step 7).

## 5. Make the PR

The PR has the changes of the `skip` and `fix` items with `high` or `medium` confidence. It has no
change for the other verdicts.

1. Look for an open PR of an earlier triage: `test: triage failing and flaky tests on the bots`
   in the title. Do not repeat a change that it already has. Name the PR in the `recommendation`
   of the item, and leave the change out of your PR. When nothing is left, open no PR.
2. Branch from `main`: `test-triage-<yyyy-mm-dd>`.
3. Apply each change. Follow "Test Scope" in `AGENTS.md`. Keep each change to the tests of the
   item, or to the test that causes their problem, for example one that leaves a listener behind.
4. Verify each change where this machine can run the test: `npm run ctest <file>:<line>`, and
   `-- --repeat-each=30` for a fix of a flaky test. Write the result to `verified` of the item:
   what you ran and what passed, or that the configuration (for example Android) is not
   available here. Drop a change that does not hold, and set its item to `uncertain`.
5. Render the page again, so that it shows the final diffs and `verified`.
6. `npm run build`, then `npm run flint`.
7. Commit: `test: triage failing and flaky tests on the bots`. The commit body lists the items,
   one line for each: the verdict, the test and the reason.
8. The PR description, short:

   ```markdown
   ## Summary
   - Skips <n> tests where they cannot pass: <the tests, with the configuration>
   - Fixes <n> flaky tests: <the tests>
   - Not in this PR: <n> product defects and <n> uncertain tests, see the report

   Report: <link to the page>
   ```

`AGENTS.md` rules stay: commit locally, and push or open the PR only when the user says so. In a
run of the Playwright bot, `work.md` of the bot says how to hand over the patch and the PR text.

### The link to the page

- In a run of the Playwright bot, the workflow uploads `$OUTPUT_DIR` as the artifact `agent` of the
  run. The link in the PR description is `$RUN_URL#artifacts`, with the text
  `test-triage.html in the artifacts of the agent run`.
- In a local session, publish the page with the Artifact tool when it is available and give that
  link. If not, give the path of the file, and put no link into the PR description.

## 6. File the issues

An `issue` item with `high` or `medium` confidence gets an issue. An item with `low` confidence
keeps its draft on the page.

1. **Look for an open issue first.** Search the repo of the issue for the title of the test and
   for the error. When an open issue covers the problem, file nothing: set `issue.url` of the item
   to it, and the page links to it. Add a comment there only when you have a new fact, such as
   the cause.
2. **Choose the repo**, as "Browser bugs" in `AGENTS.md` says. A defect of Playwright goes to
   `microsoft/playwright`. A Firefox bug goes to `microsoft/playwright-browsers`, with the label
   `browser-firefox`. A WebKit bug goes to `microsoft/playwright-webkit`. Never file a Chromium
   bug: write the report for a person with the playwright-chromium-report skill, and keep it on
   the page.
3. **Write the issue.** The title names what is wrong in the product, not that a test fails. The
   body has: what is wrong and where; the file and the full title of the test, word for word, so
   that the search of the next run finds the issue; a short repro, the test itself when it is
   short; the numbers from the evidence, such as `flaky in 12 of 127 jobs on chrome-macos-latest`; the cause,
   when you found it; the link to the page, as in step 5.
4. **File it**, set `issue.filed` of the item to `true`, and render the page again.

In a run of the Playwright bot, file with the `issue` call. The bot makes **one** `issue` call in
a run, and refuses all the calls of the run, the PR too, when the file has two. So file only the
item with the most failed and flaky jobs that has no open issue. The drafts of the other items
stay on the page, and the next runs file them, one in each run.

In a local session, file with `gh issue create` only after the user says so, as for the push of
the PR. Show the drafts first.

Do not file an issue for a `skip`, `fix`, `uncertain` or `resolved` item, or where
[Best practices](#best-practices) say to skip.

## 7. Report

Tell the user, in a few lines: the link or the path of the page; the window; the share of failed
and flaky jobs now and its direction; the number of items for each verdict; the PR and the issues
of this run; the two or three items that need a decision of a person. Do not repeat the page.

## The scheduled run

[agent-test-triage.yml](../../../.github/workflows/agent-test-triage.yml) starts the Playwright bot
with this skill on Monday, Wednesday and Friday. Change the task text there when the steps of this
skill change what the bot must leave behind.
