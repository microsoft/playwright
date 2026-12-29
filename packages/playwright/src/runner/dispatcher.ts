/**
 * Copyright Microsoft Corporation. All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { isUtf8 } from 'buffer';

import colors from 'colors/safe';
import { ManualPromise } from '@isomorphic/manualPromise';
import { eventsHelper } from '@utils/eventsHelper';

import { addSuggestedRebaseline } from './rebase';
import { WorkerHost } from './workerHost';
import { ipc, test as testNs } from '../common';
import { computeRetries } from '../common/retries';
import { addLocationAndSnippetToError } from '../reporters/internalReporter';
import { serializeError } from '../util';

import type { RegisteredListener } from '@utils/eventsHelper';
import type { ProcessExitData } from './processHost';
import type { TestRun } from './tasks';
import type { TestGroup } from './testGroups';
import type { config as commonConfig } from '../common';
import type { TestError, TestResult, TestStep } from '../../types/testReporter';

export type Env = Record<string, string | undefined>;

// Test groups that run together, in workers with the same parameters.
// Workers are not shared between batches: a worker hash must not be present in two batches.
export type Batch = {
  testGroups: TestGroup[];
  project: commonConfig.FullProjectInternal;
  env: Env;
  pauseAtEnd: boolean;
  workerLimit: number | undefined;
  // The batch keeps running after maxFailures.
  ignoreMaxFailures: boolean;
};

type BatchRun = Batch & {
  // The number of jobs of this batch that are queued or running.
  unfinishedJobCount: number;
  // The number of workers of this batch that have not exited yet.
  workerCount: number;
  // Resolves when the batch has no more jobs and all its workers have exited.
  finished: ManualPromise<void>;
  producedEnv: Env;
  hasWorkerErrors: boolean;
};

type Job = TestGroup & { batch: BatchRun };

const exclusiveLock = '-exclusive-';

export class Dispatcher {
  // Worker slot is claimed when it has jobDispatcher assigned.
  private _workerSlots: { worker?: WorkerHost, jobDispatcher?: JobDispatcher }[] = [];
  private _queue: Job[] = [];
  private _queuedOrRunningHashCount = new Map<string, number>();
  private _isStopped = false;

  private _testRun: TestRun;

  constructor(testRun: TestRun) {
    this._testRun = testRun;
    for (let i = 0; i < testRun.config.config.workers; i++)
      this._workerSlots.push({});
  }

  private _heldLocks(): Set<string> {
    const heldLocks = new Set<string>();
    for (const slot of this._workerSlots) {
      for (const lock of slot.jobDispatcher?.job.locks || [])
        heldLocks.add(lock);
    }
    return heldLocks;
  }

  private _findFirstJobToRun() {
    const heldLocks = this._heldLocks();
    // Nothing else runs while an exclusive job is running.
    if (heldLocks.has(exclusiveLock))
      return -1;
    const hasRunningJobs = this._workerSlots.some(w => !!w.jobDispatcher);
    // Always pick the first job that can be run while respecting the batch worker limit.
    for (let index = 0; index < this._queue.length; index++) {
      const job = this._queue[index];
      // Exclusive jobs only run one at a time, after all other jobs have finished.
      if (hasRunningJobs && job.locks.includes(exclusiveLock))
        continue;
      if (job.locks.some(lock => heldLocks.has(lock)))
        continue;
      if (!job.batch.workerLimit)
        return index;
      const runningJobsOfSameBatch = this._workerSlots.filter(w => w.jobDispatcher?.job.batch === job.batch).length;
      if (runningJobsOfSameBatch < job.batch.workerLimit)
        return index;
    }
    return -1;
  }

  private _scheduleJobs() {
    // Finishing a job releases its locks, which may unblock multiple queued jobs.
    while (this._scheduleJob()) {}
  }

  private _scheduleJob(): boolean {
    // NOTE: keep this method synchronous for easier reasoning.

    // 0. No more running jobs after stop, no scheduling without a free worker.
    if (this._isStopped || !this._workerSlots.some(w => !w.jobDispatcher))
      return false;

    // 1. Find a job to run.
    const jobIndex = this._findFirstJobToRun();
    if (jobIndex === -1)
      return false;
    const job = this._queue[jobIndex];

    // 2. Find a worker with the same hash, or just some free worker.
    let workerIndex = this._workerSlots.findIndex(w => !w.jobDispatcher && w.worker && w.worker.hash() === job.workerHash && !w.worker.didSendStop());
    if (workerIndex === -1)
      workerIndex = this._workerSlots.findIndex(w => !w.jobDispatcher);
    if (workerIndex === -1) {
      // No workers available, bail out.
      return false;
    }

    // 3. Claim both the job and the worker slot.
    this._queue.splice(jobIndex, 1);
    const jobDispatcher = new JobDispatcher(job, this._testRun, () => this._stopAfterMaxFailures());
    this._workerSlots[workerIndex].jobDispatcher = jobDispatcher;

    // 4. Run the job. This is the only async operation.
    void this._runJobInWorker(workerIndex, jobDispatcher).then(() => {

      // 5. Release the worker slot.
      this._workerSlots[workerIndex].jobDispatcher = undefined;

      // 6. Check whether the batch is done and schedule other jobs.
      this._onJobFinishedOrRemoved(job);
      this._scheduleJobs();
    });
    return true;
  }

  private async _runJobInWorker(index: number, jobDispatcher: JobDispatcher) {
    const job = jobDispatcher.job;

    // 0. Perhaps skip the whole job?
    if (jobDispatcher.skipWholeJob())
      return;

    let worker = this._workerSlots[index].worker;

    // 1. Restart the worker if it has the wrong hash or is being stopped already.
    if (worker && (worker.hash() !== job.workerHash || worker.didSendStop())) {
      await worker.stop();
      worker = undefined;
      if (this._isBatchStopped(job.batch)) // Check stopped signal after async hop.
        return;
    }

    // 2. Start the worker if it is down.
    let startError;
    if (!worker) {
      worker = this._createWorker(job, index, ipc.serializeConfig(this._testRun.config, true));
      this._workerSlots[index].worker = worker;
      worker.on('exit', () => this._workerSlots[index].worker = undefined);
      startError = await worker.start();
      if (this._isBatchStopped(job.batch)) // Check stopped signal after async hop.
        return;
    }

    // 3. Finally, run some tests in the worker! Or fail all of them because of startup error...
    if (startError)
      jobDispatcher.onExit(startError);
    else
      jobDispatcher.runInWorker(worker);
    const result = await jobDispatcher.jobResult;

    // 4. When worker encounters error, we stop it and create a new one.
    if (result.didFail)
      void worker.stop(true /* didFail */);

    // 5. Possibly queue new jobs with leftover tests and/or retries.
    if (!this._isBatchStopped(job.batch)) {
      if (result.remainingJob) {
        this._queue.unshift(result.remainingJob);
        this._onJobQueued(result.remainingJob);
      }
      if (result.deferredRetriesJob) {
        this._queue.push(result.deferredRetriesJob);
        this._onJobQueued(result.deferredRetriesJob);
      }
    }
  }

  private _stopRedundantWorkers(hash: string) {
    // Do not keep more workers alive than there are jobs for them.
    const slots = this._workerSlots.filter(slot => slot.worker?.hash() === hash && !slot.worker.didSendStop());
    let redundantCount = slots.length - this._queuedOrRunningHashCount.get(hash)!;
    for (const slot of slots) {
      if (redundantCount <= 0)
        break;
      if (slot.jobDispatcher?.job.workerHash === hash)
        continue;
      void slot.worker!.stop();
      redundantCount--;
    }
  }

  private _updateCounterForWorkerHash(hash: string, delta: number) {
    this._queuedOrRunningHashCount.set(hash, delta + (this._queuedOrRunningHashCount.get(hash) || 0));
  }

  private _isBatchStopped(batch: BatchRun) {
    return this._isStopped || (!batch.ignoreMaxFailures && this._testRun.hasReachedMaxFailures());
  }

  private _onJobQueued(job: Job) {
    this._updateCounterForWorkerHash(job.workerHash, +1);
    job.batch.unfinishedJobCount++;
  }

  private _onJobFinishedOrRemoved(job: Job) {
    this._updateCounterForWorkerHash(job.workerHash, -1);
    this._stopRedundantWorkers(job.workerHash);
    job.batch.unfinishedJobCount--;
    this._checkBatchFinished(job.batch);
  }

  private _checkBatchFinished(batch: BatchRun) {
    // The batch finishes after all its workers exit. At this point worker fixtures
    // are torn down and environment variables are collected.
    if (!batch.unfinishedJobCount && !batch.workerCount)
      batch.finished.resolve();
  }

  private _removeJobsOfStoppedBatches() {
    this._queue = this._queue.filter(job => {
      if (!this._isBatchStopped(job.batch))
        return true;
      this._onJobFinishedOrRemoved(job);
      return false;
    });
  }

  private _stopAfterMaxFailures() {
    // Only batches that ignore maxFailures keep running.
    this._removeJobsOfStoppedBatches();
    for (const { worker, jobDispatcher } of this._workerSlots) {
      if (worker && jobDispatcher && this._isBatchStopped(jobDispatcher.job.batch))
        void worker.stop();
    }
  }

  // Runs the test groups of a batch. Any number of batches can run at the same time,
  // and they share the worker slots. Resolves when the batch has no more jobs and all its workers have exited.
  async run(batch: Batch): Promise<{ producedEnv: Env, hasWorkerErrors: boolean }> {
    const batchRun: BatchRun = { ...batch, unfinishedJobCount: 0, workerCount: 0, finished: new ManualPromise<void>(), producedEnv: {}, hasWorkerErrors: false };
    if (!batch.testGroups.length || this._isBatchStopped(batchRun))
      return batchRun;
    for (const testGroup of batch.testGroups) {
      const job: Job = { ...testGroup, batch: batchRun };
      this._queue.push(job);
      this._onJobQueued(job);
    }
    this._scheduleJobs();
    await batchRun.finished;
    return batchRun;
  }

  _createWorker(job: Job, parallelIndex: number, loaderData: ipc.SerializedConfig) {
    const batch = job.batch;
    const project = batch.project;
    const worker = new WorkerHost(job, {
      parallelIndex,
      config: loaderData,
      projectId: project.id,
      extraEnv: batch.env,
      outputDir: project.project.outputDir,
      pauseOnError: !!this._testRun.options.pauseOnError,
      pauseAtEnd: batch.pauseAtEnd,
    });
    batch.workerCount++;
    const handleOutput = (params: ipc.TestOutputPayload) => {
      const chunk = chunkFromParams(params);
      if (worker.didFail()) {
        // Note: we keep reading stdio from workers that are currently stopping after failure,
        // to debug teardown issues. However, we avoid spoiling the test result from
        // the next retry.
        return { chunk };
      }
      const currentlyRunning = this._workerSlots[parallelIndex].jobDispatcher?.currentlyRunning();
      if (!currentlyRunning)
        return { chunk };
      return { chunk, test: currentlyRunning.test, result: currentlyRunning.result };
    };
    worker.on('stdOut', (params: ipc.TestOutputPayload) => {
      const { chunk, test, result } = handleOutput(params);
      result?.stdout.push(chunk);
      this._testRun.reporter.onStdOut?.(chunk, test, result);
    });
    worker.on('stdErr', (params: ipc.TestOutputPayload) => {
      const { chunk, test, result } = handleOutput(params);
      result?.stderr.push(chunk);
      this._testRun.reporter.onStdErr?.(chunk, test, result);
    });
    worker.on('teardownErrors', (params: ipc.TeardownErrorsPayload) => {
      this._testRun.hasWorkerErrors = true;
      batch.hasWorkerErrors = true;
      const workerInfo = {
        config: this._testRun.config.config,
        project: project.project,
        workerIndex: worker.workerIndex,
        parallelIndex: worker.parallelIndex,
      };
      for (const error of params.fatalErrors)
        this._testRun.reporter.onError?.(error, workerInfo);
    });
    worker.on('processError', (error: TestError) => {
      this._testRun.hasWorkerErrors = true;
      batch.hasWorkerErrors = true;
      this._testRun.reporter.onError?.(error);
    });
    worker.on('exit', () => {
      batch.producedEnv = { ...batch.producedEnv, ...worker.producedEnv() };
      batch.workerCount--;
      this._checkBatchFinished(batch);
    });
    return worker;
  }

  async stop() {
    if (this._isStopped)
      return;
    this._isStopped = true;
    // Batches finish when they have no more jobs.
    this._removeJobsOfStoppedBatches();
    await Promise.all(this._workerSlots.map(({ worker }) => worker?.stop()));
  }
}

class JobDispatcher {
  jobResult = new ManualPromise<{ remainingJob?: Job, deferredRetriesJob?: Job, didFail: boolean }>();

  readonly job: Job;
  private _testRun: TestRun;
  private _onMaxFailuresReached: () => void;
  private _listeners: RegisteredListener[] = [];
  private _failedTests = new Set<testNs.TestCase>();
  private _lastTestErrors: TestError[] = [];
  private _failedWithNonRetriableError = new Set<testNs.TestCase|testNs.Suite>();
  private _remainingByTestId = new Map<string, testNs.TestCase>();
  private _dataByTestId = new Map<string, { test: testNs.TestCase, result: TestResult, steps: Map<string, TestStep> }>();
  private _parallelIndex = 0;
  private _workerIndex = 0;
  private _currentlyRunning: { test: testNs.TestCase, result: TestResult } | undefined;

  constructor(job: Job, testRun: TestRun, onMaxFailuresReached: () => void) {
    this.job = job;
    this._testRun = testRun;
    this._onMaxFailuresReached = onMaxFailuresReached;
    this._remainingByTestId = new Map(this.job.tests.map(e => [e.id, e]));
  }

  private _isStoppedByMaxFailures() {
    return !this.job.batch.ignoreMaxFailures && this._testRun.hasReachedMaxFailures();
  }

  private _onTestBegin(params: ipc.TestBeginPayload) {
    const test = this._remainingByTestId.get(params.testId);
    if (!test) {
      // TODO: this should never be the case, report an internal error?
      return;
    }
    const result = test._appendTestResult();
    this._dataByTestId.set(test.id, { test, result, steps: new Map() });
    result.parallelIndex = this._parallelIndex;
    result.workerIndex = this._workerIndex;
    result.startTime = new Date(params.startWallTime);
    this._testRun.reporter.onTestBegin?.(test, result);
    this._currentlyRunning = { test, result };
  }

  private _onTestEnd(params: ipc.TestEndPayload) {
    if (this._isStoppedByMaxFailures()) {
      // Do not show more than one error to avoid confusion, but report
      // as interrupted to indicate that we did actually start the test.
      params.status = 'interrupted';
      params.errors = [];
    }
    const data = this._dataByTestId.get(params.testId);
    if (!data) {
      // TODO: this should never be the case, report an internal error?
      return;
    }
    this._dataByTestId.delete(params.testId);
    this._remainingByTestId.delete(params.testId);
    const { result, test } = data;
    result.duration = params.duration;
    result.errors = params.errors;
    result.error = result.errors[0];
    result.status = params.status;
    result.annotations = params.annotations;
    test.annotations = [...params.annotations]; // last test result wins
    test.expectedStatus = params.expectedStatus;
    test.timeout = params.timeout;
    const isFailure = result.status !== 'skipped' && result.status !== test.expectedStatus;
    if (isFailure)
      this._failedTests.add(test);
    if (params.hasNonRetriableError)
      this._addNonretriableTestAndSerialModeParents(test);
    this._reportTestEnd(test, result);
    this._currentlyRunning = undefined;
  }

  private _addNonretriableTestAndSerialModeParents(test: testNs.TestCase) {
    this._failedWithNonRetriableError.add(test);
    for (let parent: testNs.Suite | undefined = test.parent; parent; parent = parent.parent) {
      if (parent._parallelMode === 'serial')
        this._failedWithNonRetriableError.add(parent);
    }
  }

  private _onStepBegin(params: ipc.StepBeginPayload) {
    const data = this._dataByTestId.get(params.testId);
    if (!data) {
      // The test has finished, but steps are still coming. Just ignore them.
      return;
    }
    const { result, steps, test } = data;
    const parentStep = params.parentStepId ? steps.get(params.parentStepId) : undefined;
    const step: TestStep = {
      title: params.title,
      subtitle: params.subtitle,
      titlePath: () => {
        const parentPath = parentStep?.titlePath() || [];
        return [...parentPath, params.title];
      },
      parent: parentStep,
      category: params.category,
      params: params.params,
      startTime: new Date(params.wallTime),
      duration: -1,
      steps: [],
      attachments: [],
      annotations: [],
      location: params.location,
    };
    steps.set(params.stepId, step);
    (parentStep || result).steps.push(step);
    this._testRun.reporter.onStepBegin?.(test, result, step);
  }

  private _onStepEnd(params: ipc.StepEndPayload) {
    const data = this._dataByTestId.get(params.testId);
    if (!data) {
      // The test has finished, but steps are still coming. Just ignore them.
      return;
    }
    const { result, steps, test } = data;
    const step = steps.get(params.stepId);
    if (!step) {
      this._testRun.reporter.onStdErr?.('Internal error: step end without step begin: ' + params.stepId, test, result);
      return;
    }
    step.duration = params.wallTime - step.startTime.getTime();
    if (params.error)
      step.error = params.error;
    if (params.suggestedRebaseline)
      addSuggestedRebaseline(step.location!, params.suggestedRebaseline);
    step.annotations = params.annotations;
    steps.delete(params.stepId);
    this._testRun.reporter.onStepEnd?.(test, result, step);
  }

  private _onAttach(params: ipc.AttachmentPayload) {
    const data = this._dataByTestId.get(params.testId)!;
    if (!data) {
      // The test has finished, but attachments are still coming. Just ignore them.
      return;
    }
    const attachment = {
      name: params.name,
      path: params.path,
      contentType: params.contentType,
      body: params.body !== undefined ? Buffer.from(params.body, 'base64') : undefined
    };
    data.result.attachments.push(attachment);
    if (params.stepId) {
      const step = data.steps.get(params.stepId);
      if (step)
        step.attachments.push(attachment);
      else
        this._testRun.reporter.onStdErr?.('Internal error: step id not found: ' + params.stepId);
    }
  }

  private _failTestWithErrors(test: testNs.TestCase, errors: TestError[], retryErrors = errors) {
    const runData = this._dataByTestId.get(test.id);
    // There might be a single test that has started but has not finished yet.
    let result: TestResult;
    if (runData) {
      result = runData.result;
    } else {
      result = test._appendTestResult();
      this._testRun.reporter.onTestBegin?.(test, result);
    }
    result.errors = [...errors];
    result.error = result.errors[0];
    result.status = errors.length ? 'failed' : 'skipped';
    this._reportTestEnd(test, result, retryErrors);
    this._failedTests.add(test);
  }

  private _massSkipTestsFromRemaining(testIds: Set<string>, errors: TestError[]) {
    // Match each test's retry conditions against the shared failure, even when
    // the worker already reported it on the test that ran beforeAll.
    const retryErrors = errors.length ? errors : this._lastTestErrors;
    for (const test of this._remainingByTestId.values()) {
      if (!testIds.has(test.id))
        continue;
      if (!this._isStoppedByMaxFailures()) {
        this._failTestWithErrors(test, errors, retryErrors);
        errors = []; // Only report errors for the first test.
      }
      this._remainingByTestId.delete(test.id);
    }
    if (errors.length) {
      // We had fatal errors after all tests have passed - most likely in some teardown.
      // Let's just fail the test run.
      this._testRun.hasWorkerErrors = true;
      this.job.batch.hasWorkerErrors = true;
      for (const error of errors)
        this._testRun.reporter.onError?.(error);
    }
  }

  private _onDone(params: ipc.DonePayload & { unexpectedExitError?: TestError }) {
    // We won't file remaining if:
    // - there are no remaining
    // - we are here not because something failed
    // - no unrecoverable worker error
    if (!this._remainingByTestId.size && !this._failedTests.size && !params.fatalErrors.length && !params.skipTestsDueToSetupFailure.length && !params.fatalUnknownTestIds && !params.unexpectedExitError && !params.stoppedDueToUnhandledErrorInTestFail) {
      this._finished({ didFail: false });
      return;
    }

    for (const testId of params.fatalUnknownTestIds || []) {
      const test = this._remainingByTestId.get(testId);
      if (test) {
        this._remainingByTestId.delete(testId);
        this._failTestWithErrors(test, [{ message: `Test not found in the worker process. Make sure test title does not change.` }]);
      }
    }

    if (params.fatalErrors.length) {
      // In case of fatal errors, report first remaining test as failing with these errors,
      // and all others as skipped.
      this._massSkipTestsFromRemaining(new Set(this._remainingByTestId.keys()), params.fatalErrors);
    }
    // Handle tests that should be skipped because of the setup failure.
    this._massSkipTestsFromRemaining(new Set(params.skipTestsDueToSetupFailure), []);

    if (params.unexpectedExitError) {
      // When worker exits during a test, we blame the test itself.
      //
      // The most common situation when worker exits while not running a test is:
      //   worker failed to require the test file (at the start) because of an exception in one of imports.
      // In this case, "skip" all remaining tests, to avoid running into the same exception over and over.
      if (this._currentlyRunning)
        this._massSkipTestsFromRemaining(new Set([this._currentlyRunning.test.id]), [params.unexpectedExitError]);
      else
        this._massSkipTestsFromRemaining(new Set(this._remainingByTestId.keys()), [params.unexpectedExitError]);
    }

    const retryCandidates = new Set<testNs.TestCase>();
    const serialSuitesWithFailures = new Map<testNs.Suite, number>();

    for (const failedTest of this._failedTests) {
      if (this._failedWithNonRetriableError.has(failedTest))
        continue;
      retryCandidates.add(failedTest);

      let outermostSerialSuite: testNs.Suite | undefined;
      for (let parent: testNs.Suite | undefined = failedTest.parent; parent; parent = parent.parent) {
        if (parent._parallelMode ===  'serial')
          outermostSerialSuite = parent;
      }
      if (outermostSerialSuite && !this._failedWithNonRetriableError.has(outermostSerialSuite))
        serialSuitesWithFailures.set(outermostSerialSuite, Math.max(serialSuitesWithFailures.get(outermostSerialSuite) ?? 0, failedTest.retries));
    }

    // If we have failed tests that belong to a serial suite,
    // we should skip all future tests from the same serial suite.
    const testsBelongingToSomeSerialSuiteWithFailures = [...this._remainingByTestId.values()].filter(test => {
      let parent: testNs.Suite | undefined = test.parent;
      while (parent && !serialSuitesWithFailures.has(parent))
        parent = parent.parent;
      return !!parent;
    });
    this._massSkipTestsFromRemaining(new Set(testsBelongingToSomeSerialSuiteWithFailures.map(test => test.id)), []);

    for (const [serialSuite, retries] of serialSuitesWithFailures) {
      // Add all tests from failed serial suites for possible retry.
      // These will only be retried together, because they have the same
      // "retries" setting and the same number of previous runs.
      serialSuite.allTests().forEach(test => {
        test.retries = retries;
        retryCandidates.add(test);
      });
    }

    const remaining = [...this._remainingByTestId.values()];
    const deferredRetries: testNs.TestCase[] = [];
    for (const test of retryCandidates) {
      if (test.results.length < test.retries + 1) {
        // Immediate retries run together with the remaining tests, in a single job.
        if (this._testRun.config.retryStrategy === 'immediate')
          remaining.push(test);
        else
          deferredRetries.push(test);
      }
    }

    // This job is over, we will schedule new jobs for the remaining tests and deferred retries.
    const remainingJob = remaining.length ? { ...this.job, tests: remaining } : undefined;
    // Isolated retries run one at a time, after all other jobs have finished.
    const deferredRetriesJob = deferredRetries.length ? {
      ...this.job,
      tests: deferredRetries,
      locks: this._testRun.config.retryStrategy === 'isolated' ? [...new Set([...this.job.locks, exclusiveLock])] : this.job.locks,
    } : undefined;
    this._finished({ didFail: true, remainingJob, deferredRetriesJob });
  }

  onExit(data: ProcessExitData) {
    const unexpectedExitError: TestError | undefined = data.unexpectedly ? {
      message: `Error: worker process exited unexpectedly (code=${data.code}, signal=${data.signal})`
    } : undefined;
    this._onDone({ skipTestsDueToSetupFailure: [], fatalErrors: [], unexpectedExitError });
  }

  private _finished(result: { remainingJob?: Job, deferredRetriesJob?: Job, didFail: boolean }) {
    eventsHelper.removeEventListeners(this._listeners);
    this.jobResult.resolve(result);
  }

  runInWorker(worker: WorkerHost) {
    this._parallelIndex = worker.parallelIndex;
    this._workerIndex = worker.workerIndex;

    const runPayload: ipc.RunPayload = {
      file: this.job.requireFile,
      entries: this.job.tests.map(test => {
        return { testId: test.id, retry: test.results.length, planAnnotations: test._planAnnotations };
      }),
    };
    worker.runTestGroup(runPayload);

    this._listeners = [
      eventsHelper.addEventListener(worker, 'testBegin', this._onTestBegin.bind(this)),
      eventsHelper.addEventListener(worker, 'testEnd', this._onTestEnd.bind(this)),
      eventsHelper.addEventListener(worker, 'stepBegin', this._onStepBegin.bind(this)),
      eventsHelper.addEventListener(worker, 'stepEnd', this._onStepEnd.bind(this)),
      eventsHelper.addEventListener(worker, 'attach', this._onAttach.bind(this)),
      eventsHelper.addEventListener(worker, 'testPaused', this._onTestPaused.bind(this, worker)),
      eventsHelper.addEventListener(worker, 'done', this._onDone.bind(this)),
      eventsHelper.addEventListener(worker, 'exit', this.onExit.bind(this)),
    ];
  }

  private _onTestPaused(worker: WorkerHost, params: ipc.TestPausedPayload) {
    const data = this._dataByTestId.get(params.testId);
    if (!data)
      return;

    const { test } = data;

    const sendMessage = async (message: { request: any }) => {
      try {
        if (this.jobResult.isDone())
          throw new Error('Test has already stopped');
        const response = await worker.sendCustomMessage({ testId: test.id, request: message.request });
        if (response.error)
          addLocationAndSnippetToError(this._testRun.config.config, response.error);
        return response;
      } catch (e) {
        const error = serializeError(e);
        addLocationAndSnippetToError(this._testRun.config.config, error);
        return { response: undefined, error };
      }
    };

    for (const error of params.errors)
      addLocationAndSnippetToError(this._testRun.config.config, error, test.location.file);
    this._testRun.onTestPaused({ errors: params.errors, sendMessage });
  }

  skipWholeJob(): boolean {
    // If all the tests in a group are skipped, we report them immediately
    // without sending anything to a worker. This avoids creating unnecessary worker processes.
    //
    // However, if there is at least one non-skipped test in a group, we'll send
    // the whole group to the worker process and report tests in the natural order,
    // with skipped tests mixed in-between non-skipped. This makes
    // for a better reporter experience.
    const allTestsSkipped = this.job.tests.every(test => test.expectedStatus === 'skipped');
    if (allTestsSkipped && !this._isStoppedByMaxFailures()) {
      for (const test of this.job.tests) {
        const result = test._appendTestResult();
        this._testRun.reporter.onTestBegin?.(test, result);
        result.status = 'skipped';
        // This must mirror _onTestEnd() above
        result.annotations = [...test.annotations];
        this._reportTestEnd(test, result);
      }
      return true;
    }
    return false;
  }

  currentlyRunning() {
    return this._currentlyRunning;
  }

  private _reportTestEnd(test: testNs.TestCase, result: TestResult, retryErrors = result.errors) {
    this._lastTestErrors = retryErrors;
    if (result.status !== test.expectedStatus)
      test.retries = computeRetries(test._retries, retryErrors);
    this._testRun.reporter.onTestEnd?.(test, result);
    const hadMaxFailures = this._testRun.hasReachedMaxFailures();
    // Test is considered failing after the last retry.
    if (test.outcome() === 'unexpected' && test.results.length > test.retries)
      ++this._testRun.failedTestCount;
    if (!hadMaxFailures && this._testRun.hasReachedMaxFailures()) {
      this._onMaxFailuresReached();
      this._testRun.reporter.onError?.({ message: colors.red(`Testing stopped early after ${this._testRun.config.config.maxFailures} maximum allowed failures.`) });
    }
  }
}

function chunkFromParams(params: ipc.TestOutputPayload): string | Buffer {
  if (typeof params.text === 'string')
    return params.text;
  const buffer = Buffer.from(params.buffer!, 'base64');
  return isUtf8(buffer) ? buffer.toString('utf8') : buffer;
}
