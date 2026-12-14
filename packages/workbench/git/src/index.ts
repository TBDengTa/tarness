export {
  GitFailure,
  runGit,
  resolveRepositoryRoot,
  type GitOutput,
  type GitRunOptions,
} from './git.js'

export {
  addWorktree,
  commit,
  discardPaths,
  listBranches,
  listWorktrees,
  readDiff,
  readLog,
  readStatus,
  removeWorktree,
  stagePaths,
  unstagePaths,
  type BranchInfo,
  type ChangeState,
  type CommitOptions,
  type FileDiff,
  type LogEntry,
  type StatusEntry,
  type StatusReport,
  type WorktreeAddOptions,
  type WorktreeInfo,
} from './ops.js'

export {
  destination,
  parseWorktreeList,
  RemoteFailure,
  shellQuote,
  sshArgv,
  worktreeAddArgv,
  worktreeListArgv,
  worktreeRemoveArgv,
  type RemoteTarget,
  type RemoteWorktree,
  type RemoteWorktreeAddOptions,
} from './remote.js'
export {
  RemoteWorktreeFailure,
  RemoteWorktrees,
  failureDetail,
  findWorktree,
  resolveRemotePath,
  type RemoteCommandResult,
  type RemoteCommandRunner,
  type RemoteWorktreeFailureKind,
} from './remote-worktree.js'
export {
  parseRemoteList,
  parseSshRemote,
  resolveRemoteTarget,
  type GitRemoteEntry,
  type ResolvedRemoteTarget,
} from './remote-url.js'
