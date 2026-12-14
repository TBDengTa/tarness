/**
 * `@tarness/ssh` — remote command execution and file transfer for the workbench.
 *
 * The package owns everything between "a user typed a remote command" and "the
 * host has its stdout". It never persists credentials: the connection is the
 * user's own OpenSSH setup. Whether the feature is on at all is a host setting,
 * so nothing here reads or writes configuration.
 *
 * @module @tarness/ssh
 */

export {
  DEFAULT_COPY_TIMEOUT_MS,
  fetchFile,
  putFile,
  type CopyOptions,
  type CopyResult,
} from './copy.js'
export {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  remoteCommandLine,
  runArgv,
  runRemote,
  type RemoteExecutionOptions,
  type RemoteResult,
} from './exec.js'
export {
  SshFailure,
  connectionOptions,
  destination,
  remotePath,
  requireSshEnabled,
  scpArgv,
  shellQuote,
  sshBaseArgv,
  type RemoteTarget,
} from './target.js'