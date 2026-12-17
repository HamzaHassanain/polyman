/**
 * @fileoverview Command execution engine with timeout, memory limits, and process management.
 * Thin wrapper over `execa` that adds the bits execa does not handle for a competitive-programming judge:
 *   - Memory limits via `ulimit -v` (Linux) and `-Xmx` (Java). Not enforced on macOS or Windows.
 *   - Cross-platform process-tree kill on TLE (`taskkill /T /F` on Windows, process groups on Unix).
 *   - MLE detection from exit codes (137, SIGABRT) and stderr patterns (`bad_alloc`, `OutOfMemory`, ...).
 *   - Callback-style completion (`onSuccess` / `onError` / `onTimeout` / `onMemoryExceeded`).
 */

import { spawnSync } from 'child_process';
import os from 'os';
import execa from 'execa';
import { fmt } from './formatter';
import { EXIT_CANCELLED, EXIT_TERMINATED } from './errors';
import { quoteShellArgument } from './helpers/shell';

/**
 * Result of a command execution containing output and status information.
 *
 * @interface ExecutionResult
 * @property {string} stdout - Standard output from the process
 * @property {string} stderr - Standard error from the process
 * @property {number} exitCode - Process exit code (0 = success)
 * @property {boolean} success - Whether execution was successful
 * @property {boolean} [timedOut] - Whether process exceeded time limit
 * @property {boolean} [memoryExceeded] - Whether process exceeded memory limit
 */
export interface ExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  success: boolean;
  timedOut?: boolean;
  memoryExceeded?: boolean;
  /** Interactive peer was forcibly killed after the other process failed. */
  terminatedByPeer?: boolean;
}

/**
 * Options for configuring command execution behavior.
 *
 * @interface ExecutionOptions
 * @property {number} timeout - Maximum execution time in milliseconds
 * @property {number} [memoryLimitMB] - Memory limit in megabytes (optional)
 * @property {string} [cwd] - Working directory for execution (optional)
 * @property {Function} [onSuccess] - Callback on successful execution
 * @property {Function} [onError] - Callback on execution error
 * @property {Function} [onTimeout] - Callback on timeout
 * @property {Function} [onMemoryExceeded] - Callback on memory limit exceeded
 * @property {boolean} [silent] - Suppress console output if true
 */
export interface ExecutionOptions {
  timeout: number;
  memoryLimitMB?: number;
  cwd?: string;
  onSuccess?: (result: ExecutionResult) => void;
  onError?: (result: ExecutionResult) => void;
  onTimeout?: (result: ExecutionResult) => void;
  onMemoryExceeded?: (result: ExecutionResult) => void;
  silent?: boolean;
}

export interface InteractiveExecutionResult {
  solution: ExecutionResult;
  judge: ExecutionResult;
  timedOut: boolean;
  stoppedBy?: 'solution' | 'judge';
}

const TIMEOUT_EXIT_CODE = 124;
const OOM_KILL_EXIT_CODE = 137;
/** A shell reports a process killed by signal N as exit code 128 + N. */
const SIGNAL_EXIT_CODE_BASE = 128;
const KILL_GRACE_PERIOD_MS = 100;
const WINDOWS_HANDLE_RELEASE_DELAY_MS = 150;

/**
 * Command executor for running external programs with resource constraints.
 * Manages process lifecycle, timeout enforcement, memory limits, and cleanup.
 * Supports cross-platform execution (Unix/Windows) with platform-specific tree-kill.
 *
 * @class CommandExecutor
 * @example
 * import { executor } from './executor';
 *
 * const result = await executor.execute('./solution', {
 *   timeout: 2000,
 *   memoryLimitMB: 256,
 *   silent: false
 * });
 */
export class CommandExecutor {
  private tempFiles: string[] = [];
  private activeProcesses: Set<execa.ExecaChildProcess> = new Set();
  private warnedMacMemoryLimit = false;

  /**
   * Execute a shell command with timeout and memory limits.
   * Automatically kills the process tree if it exceeds time or memory constraints.
   *
   * @param {string} command - Shell command to execute
   * @param {ExecutionOptions} options - Execution configuration
   * @returns {Promise<ExecutionResult>} Execution result with stdout, stderr, and status
   *
   * @throws {Error} If command fails and no `onError` callback is provided
   * @throws {Error} If timeout occurs and no `onTimeout` callback is provided
   * @throws {Error} If memory limit exceeded and no `onMemoryExceeded` callback is provided
   */
  async execute(
    command: string,
    options: ExecutionOptions
  ): Promise<ExecutionResult> {
    const wrappedCommand = this.applyMemoryLimit(
      command,
      options.memoryLimitMB
    );
    const platformCommand = this.normalizeCommandForPlatform(wrappedCommand);

    const execaOptions: execa.Options = {
      shell: true,
      detached: process.platform !== 'win32',
      reject: false,
      stripFinalNewline: false,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    };
    const subprocess = execa(platformCommand, execaOptions);
    this.activeProcesses.add(subprocess);

    let didTimeout = false;
    const timeoutId = setTimeout(() => {
      didTimeout = true;
      if (subprocess.pid !== undefined) {
        this.killProcessTree(subprocess.pid);
      }
      // Backup: ensure the direct child dies even if the tree-kill path missed it.
      try {
        subprocess.kill('SIGKILL', {
          forceKillAfterTimeout: KILL_GRACE_PERIOD_MS,
        });
      } catch {
        // Already terminated.
      }
    }, options.timeout);

    let raw: execa.ExecaReturnValue | execa.ExecaError;
    try {
      raw = await subprocess;
    } catch (err) {
      // With `reject: false` execa should not throw for runtime failures, but
      // defensive: surface anything that slips through as a spawn-style error.
      clearTimeout(timeoutId);
      this.activeProcesses.delete(subprocess);
      return this.finalizeSpawnError(
        err instanceof Error ? err : new Error(String(err)),
        options
      );
    }

    clearTimeout(timeoutId);
    this.activeProcesses.delete(subprocess);

    if (process.platform === 'win32') {
      // Give Windows a moment to release file handles before callers (e.g. checker)
      // try to read redirected output files.
      await delay(WINDOWS_HANDLE_RELEASE_DELAY_MS);
    }

    const stdout = typeof raw.stdout === 'string' ? raw.stdout : '';
    const stderr = typeof raw.stderr === 'string' ? raw.stderr : '';
    const signal = (raw.signal ?? null) as NodeJS.Signals | null;
    // A process killed by a signal has no exit code in execa. Report it the way
    // a shell does (128 + signal number) so a crash looks the same on every
    // platform, and keep it out of the spawn-error path below.
    const killedBySignal = raw.exitCode === undefined && signal !== null;
    const exitCode = killedBySignal
      ? SIGNAL_EXIT_CODE_BASE + (os.constants.signals[signal] ?? 0)
      : (raw.exitCode ?? 1);

    if (didTimeout) {
      return this.finalizeTimeout(stdout, options);
    }

    // Spawn failure (ENOENT, EACCES, ...). execa marks `failed: true` and leaves
    // `exitCode` undefined; the human-readable reason lives on `shortMessage`.
    if (raw.failed && raw.exitCode === undefined && !killedBySignal) {
      const errLike = raw as execa.ExecaError;
      return this.finalizeSpawnError(
        new Error(errLike.shortMessage || errLike.message || stderr),
        options
      );
    }

    const result: ExecutionResult = {
      stdout,
      stderr,
      exitCode,
      success: false,
      timedOut: false,
      memoryExceeded: false,
    };

    if (this.isMemoryError(exitCode, signal, stderr)) {
      return this.finalizeMemoryError(result, exitCode, signal, options);
    }

    if (exitCode === 0 && !raw.failed) {
      return this.finalizeSuccess(result, options);
    }
    return this.finalizeError(result, options);
  }

  /** Runs an interactor and contestant with real, backpressured bidirectional pipes. */
  async executeInteractive(
    solutionCommand: string,
    judgeCommand: string,
    options: ExecutionOptions & {
      judgeAccepted?: (result: ExecutionResult) => boolean;
    }
  ): Promise<InteractiveExecutionResult> {
    const exitOrder: ('solution' | 'judge')[] = [];
    const streamEndOrder: ('solution' | 'judge')[] = [];
    const acceptedExits = new Map<'solution' | 'judge', boolean>();
    // Streams are piped between the peers, so stdout is never buffered (an
    // exchange may be arbitrarily long); only a bounded stderr is kept.
    const stderrOf = { solution: '', judge: '' };
    const start = (
      command: string,
      side: 'solution' | 'judge',
      memoryLimitMB?: number
    ) => {
      const child = execa(
        this.normalizeCommandForPlatform(
          this.applyMemoryLimit(command, memoryLimitMB)
        ),
        {
          shell: true,
          detached: process.platform !== 'win32',
          reject: false,
          stripFinalNewline: false,
          buffer: false,
          ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
        }
      );
      child.stderr?.on('data', (chunk: Buffer | string) => {
        if (stderrOf[side].length < 1024 * 1024)
          stderrOf[side] += String(chunk);
      });
      // Execa promises settle after stream draining, which may reverse the
      // observable completion order. Protocol causality follows stream EOF and native exit notifications.
      void child.once('exit', () => exitOrder.push(side));
      // Record EOF before pipe() forwards it to the peer. A peer can exit on
      // that EOF before Node delivers the originating process's exit event.
      child.stdout?.once('end', () => streamEndOrder.push(side));
      this.activeProcesses.add(child);
      // An early verdict can close the peer's input while a write is pending.
      child.stdin?.on('error', () => {});
      return child;
    };
    const solution = start(solutionCommand, 'solution', options.memoryLimitMB);
    const judge = start(judgeCommand, 'judge', 1024);
    solution.stdout?.pipe(judge.stdin!);
    judge.stdout?.pipe(solution.stdin!);
    let timedOut = false;
    let stoppedBy: 'solution' | 'judge' | undefined;
    const peerStops = new Set<'solution' | 'judge'>();
    const stop = (child: execa.ExecaChildProcess): boolean => {
      if (child.exitCode !== null || child.signalCode !== null) return false;
      if (child.pid !== undefined) this.killProcessTree(child.pid);
      try {
        child.kill('SIGKILL');
      } catch {
        /* Already closed. */
      }
      return true;
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      stop(solution);
      stop(judge);
    }, options.timeout);
    const collect = async (
      child: execa.ExecaChildProcess,
      side: 'solution' | 'judge'
    ): Promise<ExecutionResult> => {
      let raw: execa.ExecaReturnValue | execa.ExecaError;
      try {
        raw = await child;
      } catch (error) {
        if (stoppedBy === undefined && !timedOut) stoppedBy = side;
        const peer = side === 'solution' ? 'judge' : 'solution';
        if (stop(side === 'solution' ? judge : solution)) peerStops.add(peer);
        return {
          stdout: '',
          stderr: String(error),
          exitCode: 127,
          success: false,
        };
      }
      const signal = (raw.signal ?? null) as NodeJS.Signals | null;
      const exitCode =
        raw.exitCode ?? 128 + (signal ? os.constants.signals[signal] : 0);
      const success = !raw.failed && exitCode === 0;
      const result: ExecutionResult = {
        stdout: '',
        stderr: stderrOf[side],
        exitCode,
        success,
        timedOut,
        memoryExceeded:
          !timedOut && this.isMemoryError(exitCode, signal, stderrOf[side]),
        terminatedByPeer: peerStops.has(side) && signal === 'SIGKILL',
      };
      const accepted =
        side === 'judge'
          ? (options.judgeAccepted?.(result) ?? success)
          : success;
      acceptedExits.set(side, accepted);
      if (!accepted && stoppedBy === undefined && !timedOut) {
        stoppedBy = side;
        const peer = side === 'solution' ? 'judge' : 'solution';
        if (stop(side === 'solution' ? judge : solution)) peerStops.add(peer);
      }
      return result;
    };
    try {
      const [solutionResult, judgeResult] = await Promise.all([
        collect(solution, 'solution'),
        collect(judge, 'judge'),
      ]);
      if (!timedOut) {
        const firstFailure = [...streamEndOrder, ...exitOrder].find(
          side =>
            acceptedExits.get(side) === false &&
            !(side === 'solution' ? solutionResult : judgeResult)
              .terminatedByPeer
        );
        if (firstFailure) stoppedBy = firstFailure;
      }
      return {
        solution: solutionResult,
        judge: judgeResult,
        timedOut,
        ...(stoppedBy ? { stoppedBy } : {}),
      };
    } finally {
      clearTimeout(timeout);
      stop(solution);
      stop(judge);
      this.activeProcesses.delete(solution);
      this.activeProcesses.delete(judge);
    }
  }

  /**
   * Applies memory limit to a command using platform-specific methods.
   * For Java programs, uses `-Xmx` flag. On Linux, wraps in a `ulimit -v` subshell.
   * Windows and macOS memory limits are not enforced (`ulimit -v` fails on macOS);
   * on macOS a warning is printed once per executor, even for silent calls.
   */
  private applyMemoryLimit(command: string, memoryLimitMB?: number): string {
    if (!memoryLimitMB) return command;

    const isJava = command.trim().startsWith('java ');

    if (process.platform === 'win32') {
      // @Todo: Windows memory limit enforcement can be added here
      return command;
    }

    if (isJava) {
      return command.replace(/^java\s+/, `java -Xmx${memoryLimitMB}m `);
    }

    if (process.platform === 'darwin') {
      if (!this.warnedMacMemoryLimit) {
        this.warnedMacMemoryLimit = true;
        fmt.warning(
          `${fmt.warningIcon()} Memory limits are not enforced on macOS`
        );
      }
      return command;
    }

    const memoryLimitKB = memoryLimitMB * 1024;
    return `(ulimit -v ${memoryLimitKB}; ${command})`;
  }

  /**
   * Normalizes command syntax for the current platform.
   * On Windows, converts `./foo` to `.\foo` and forward slashes in the executable
   * path to backslashes to avoid `ERROR_PATH_NOT_FOUND (3)` from cmd.exe.
   * Leaves arguments and redirections intact.
   */
  private normalizeCommandForPlatform(command: string): string {
    if (process.platform !== 'win32') return command;

    const match = command.match(/^(?:"([^"]+)"|([^\s<>|]+))(.*)$/);
    if (!match) return command;

    const executable = (match[1] ?? match[2] ?? '').trim();
    const rest = match[3] ?? '';

    let normalizedExec = executable;
    if (executable.startsWith('./')) {
      normalizedExec = '.\\' + executable.slice(2);
    }
    if (/\//.test(normalizedExec)) {
      normalizedExec = normalizedExec.replace(/\//g, '\\');
    }

    const wasQuoted = !!match[1];
    const finalExec = wasQuoted ? `"${normalizedExec}"` : normalizedExec;
    return `${finalExec}${rest}`;
  }

  /**
   * Finalizes a timed-out execution: emits the warning, populates the result,
   * and routes to the onTimeout callback or throws.
   */
  private async finalizeTimeout(
    stdout: string,
    options: ExecutionOptions
  ): Promise<ExecutionResult> {
    const result: ExecutionResult = {
      stdout,
      stderr: `Command timed out after ${options.timeout}ms`,
      exitCode: TIMEOUT_EXIT_CODE,
      success: false,
      timedOut: true,
      memoryExceeded: false,
    };

    if (!options.silent) {
      fmt.warning(
        `${fmt.warningIcon()} Process killed after ${options.timeout}ms timeout`
      );
    }

    if (process.platform === 'win32') {
      // Same Windows file-handle race as the success path.
      await delay(WINDOWS_HANDLE_RELEASE_DELAY_MS);
    }

    if (options.onTimeout) {
      await this.cleanup();
      options.onTimeout(result);
      return result;
    }
    throw new Error(`Process killed after ${options.timeout}ms timeout`);
  }

  /**
   * Detects if a process failed due to memory issues.
   * Checks both exit codes (137, SIGABRT) and error messages in stderr.
   */
  private isMemoryError(
    code: number | null,
    signal: NodeJS.Signals | null,
    stderr: string
  ): boolean {
    const hasMemoryExitCode =
      code === OOM_KILL_EXIT_CODE || signal === 'SIGABRT';

    const hasMemoryErrorMessage =
      stderr.includes('OutOfMemory') ||
      stderr.includes('bad_alloc') ||
      stderr.includes('OOM') ||
      stderr.includes('MemoryError');

    return hasMemoryExitCode || hasMemoryErrorMessage;
  }

  /**
   * Finalizes a memory-limit-exceeded execution.
   */
  private finalizeMemoryError(
    result: ExecutionResult,
    code: number,
    signal: NodeJS.Signals | null,
    options: ExecutionOptions
  ): ExecutionResult {
    result.memoryExceeded = true;
    result.success = false;

    if (!options.silent) {
      fmt.warning(
        `${fmt.warningIcon()} Process terminated: memory limit exceeded - Exit code: ${code}, Signal: ${signal}`
      );
    }

    if (options.onMemoryExceeded) {
      options.onMemoryExceeded(result);
      return result;
    }
    throw new Error('Memory limit exceeded');
  }

  /**
   * Finalizes a successful execution (exit code 0).
   */
  private finalizeSuccess(
    result: ExecutionResult,
    options: ExecutionOptions
  ): ExecutionResult {
    result.success = true;

    if (!options.silent && result.stdout) {
      fmt.dim(result.stdout.trim());
    }

    if (options.onSuccess) {
      options.onSuccess(result);
    }
    return result;
  }

  /**
   * Finalizes a failed execution (non-zero exit code).
   */
  private finalizeError(
    result: ExecutionResult,
    options: ExecutionOptions
  ): ExecutionResult {
    result.success = false;

    if (!options.silent && result.stderr) {
      fmt.error(`${fmt.cross()} ${result.stderr.trim()}`);
    }

    if (options.onError) {
      options.onError(result);
      return result;
    }
    throw new Error(
      `Command failed with exit code ${result.exitCode}\n${result.stderr}`
    );
  }

  /**
   * Finalizes a spawn-time failure (ENOENT, EACCES, ...).
   */
  private finalizeSpawnError(
    err: Error,
    options: ExecutionOptions
  ): ExecutionResult {
    const result: ExecutionResult = {
      stdout: '',
      stderr: err.message,
      exitCode: 1,
      success: false,
      timedOut: false,
      memoryExceeded: false,
    };

    if (!options.silent) {
      fmt.error(`${fmt.cross()} ${err.message}`);
    }

    if (options.onError) {
      options.onError(result);
      return result;
    }
    throw err;
  }

  /**
   * Kills a process and its entire child process tree.
   * Uses `taskkill /T /F` on Windows, process-group SIGKILL on Unix.
   * Falls back to single-process kill if the group call fails.
   */
  private killProcessTree(pid: number) {
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', pid.toString(), '/T', '/F'], {
          shell: true,
          stdio: 'ignore',
        });
      } else {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          process.kill(pid, 'SIGKILL');
        }
      }
    } catch (error: unknown) {
      if ((error as { code?: string }).code !== 'ESRCH') {
        fmt.log(error instanceof Error ? error.message : String(error));
      }
      // Process already terminated
    }
  }

  /**
   * Execute a command with input/output file redirection.
   * Wraps the execute method with shell `<` / `>` redirections.
   */
  async executeWithRedirect(
    command: string,
    options: ExecutionOptions,
    inputFile?: string,
    outputFile?: string
  ): Promise<ExecutionResult> {
    const redirectedCommand = this.buildRedirectedCommand(
      command,
      inputFile,
      outputFile
    );
    return this.execute(redirectedCommand, options);
  }

  /**
   * Builds a shell command with input/output redirection.
   * Quotes paths to survive spaces and normalizes them for the current platform.
   */
  private buildRedirectedCommand(
    command: string,
    inputFile?: string,
    outputFile?: string
  ): string {
    let result = command;
    const normalizePathForPlatform = (p: string) => {
      if (process.platform !== 'win32') return p;
      let q = p;
      if (q.startsWith('./')) q = '.\\' + q.slice(2);
      if (q.startsWith('../')) q = '..\\' + q.slice(3);
      q = q.replace(/\//g, '\\');
      return q;
    };

    if (inputFile) {
      const inPath = normalizePathForPlatform(inputFile);
      result = `${result} < ${quoteShellArgument(inPath)}`;
    }
    if (outputFile) {
      const outPath = normalizePathForPlatform(outputFile);
      result = `${result} > ${quoteShellArgument(outPath)}`;
    }
    return result;
  }

  /**
   * Register a temporary file for tracking.
   */
  registerTempFile(filePath: string) {
    this.tempFiles.push(filePath);
  }

  /**
   * Clean up all active processes and clear temp file registry.
   * On Windows, waits briefly for file handles to be released.
   */
  async cleanup(): Promise<void> {
    if (process.platform === 'win32' && this.activeProcesses.size > 0) {
      await delay(WINDOWS_HANDLE_RELEASE_DELAY_MS);
    }

    this.killAllActiveProcesses();
    this.activeProcesses.clear();
    this.tempFiles = [];
  }

  private killAllActiveProcesses() {
    for (const child of this.activeProcesses) {
      if (child.pid !== undefined) {
        try {
          this.killProcessTree(child.pid);
          child.kill('SIGKILL');
        } catch {
          // Process already dead
        }
      }
    }
  }

  /**
   * Get a copy of the registered temporary files list.
   */
  getTempFiles(): string[] {
    return [...this.tempFiles];
  }
}

const delay = (ms: number) =>
  new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Singleton instance of CommandExecutor.
 * @constant
 * @type {CommandExecutor}
 */
export const executor = new CommandExecutor();

/**
 * Register signal handlers to ensure child processes are cleaned up
 * when the parent process is terminated (e.g., via Ctrl+C).
 *
 * It keeps its own `process.exit` (with `node-version-check.ts`, the only
 * ones outside `cli.ts`): a signal does not come through an action, so
 * nothing could catch a thrown error.
 * SIGINT exits with {@link EXIT_CANCELLED} and SIGTERM with
 * {@link EXIT_TERMINATED}.
 */
const setupProcessCleanup = () => {
  let isCleaningUp = false;

  const cleanupAndExit = async (signal: string) => {
    if (isCleaningUp) return;
    isCleaningUp = true;

    try {
      await executor.cleanup();
    } catch {
      // Ignore cleanup errors during exit
    }

    process.exit(
      signal === 'SIGINT'
        ? EXIT_CANCELLED
        : signal === 'SIGTERM'
          ? EXIT_TERMINATED
          : 1
    );
  };

  process.on('SIGINT', () => {
    void cleanupAndExit('SIGINT');
  });

  process.on('SIGTERM', () => {
    void cleanupAndExit('SIGTERM');
  });

  process.on('uncaughtException', err => {
    fmt.error(`Uncaught exception: ${err.stack ?? err.message}`);
    void cleanupAndExit('uncaughtException');
  });

  process.on('unhandledRejection', reason => {
    const detail =
      reason instanceof Error
        ? (reason.stack ?? reason.message)
        : String(reason);
    fmt.error(`Unhandled rejection: ${detail}`);
    void cleanupAndExit('unhandledRejection');
  });
};

setupProcessCleanup();
