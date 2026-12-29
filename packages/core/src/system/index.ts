export { Kernel, DEFAULT_ENV } from './kernel.js';
export type { KernelOptions } from './kernel.js';
export type {
  System,
  Program,
  ProgramContext,
  ProgramIO,
  TerminalPort,
  ProcessOptions,
  ChildHandle,
  HttpRequestData,
  HttpResponseHead,
  HttpResponseData,
  HttpStreamResponse,
  HttpHandler,
  ByteChannel,
  UpgradeHandler,
  ConnectionHandler,
  ThreadInfo,
  StdioChunk,
  ListenRegistration,
} from './types.js';
export { addressInUseError } from './types.js';
export { requestSyncSpawn, runSyncSpawn, completeSlot, awaitSlot, syncSpawnAvailable, syncCapacity, MAX_SYNC_CAPACITY, SYNC_GRACE_MS } from './syncSpawn.js';
export type { SyncSpawnRequest, SyncSpawnOutcome, SyncSpawnOptions, SyncSpawnSupport, SyncSpawnHost, SyncFailureCode, AtomicsLike } from './syncSpawn.js';
export { createIpcEndpoint, createIpcPair } from './ipc.js';
export type { IpcEndpoint } from './ipc.js';
export { PortRegistry, parsePortPath } from './ports.js';
export { pushStream, bytesStream, textResponse, readBody, bufferResponse, headOf, drainBody } from './httpStream.js';
export { requestOverChannel, upgradeOverChannel } from './httpOverChannel.js';
export { createChannelPair, acceptConnection, channelWhenDialled, joinChannels } from './byteChannel.js';
export type { PushStream } from './httpStream.js';
export { connectWebSocket } from './webSocketClient.js';
export type { WebSocketConnection, WebSocketConnectOptions, WebSocketCloseInfo } from './webSocketClient.js';
export { FrameDecoder, Opcode, encodeFrame, encodeClosePayload, decodeClosePayload, webSocketAccept, webSocketKey, WEBSOCKET_GUID, bytesToBase64 } from './webSocketFrames.js';
export type { WebSocketFrame } from './webSocketFrames.js';
export { CookieJar, PortCookieJars, parseSetCookie, defaultCookiePath, cookiePathMatches } from './cookieJar.js';
export type { StoredCookie } from './cookieJar.js';
export type { PortEvent, PortAccessPolicy, PortDecisionEvent, PortRegistryOptions } from './ports.js';
export { WORKSPACE_APPLICATION, WORKSPACE_SERVICE, PLATFORM_APPLICATION, PLATFORM_SERVICE, WORKSPACE_CONTEXT, PLATFORM_CONTEXT, isApplicationId, sameService, ALLOW, deny } from './securityContext.js';
export type { SecurityContext, ShieldReasonCode, ShieldDecision } from './securityContext.js';
export { refuses, isScannableCodePath } from './codeScanner.js';
export type { CodeScanner, CodeScanOrigin, CodeScanSubject, CodeScanVerdict, ScanIncompletePolicy } from './codeScanner.js';
export { runProgram, runArguments, toRuntimeProcess, allocatePid } from './process.js';
export type { RuntimeProcess, RunProgramOptions } from './process.js';
export { ServerEvents } from './serverEvents.js';
export type { ServerAddress, PortChange } from './serverEvents.js';
export { resolveCommand, findExecutable, binDirectories, interpreterFor, commandNotFound, shebangCommand } from './commands.js';
export type { ResolvedCommand } from './commands.js';
export { InputQueue, LineDiscipline, toTerminal } from './terminal.js';
export { SIGNAL_EXIT_CODES, SIGPIPE_STATUS, signalExitCode, BrokenPipeError, isBrokenPipe, brokePipe } from './signals.js';
export { defaultPrograms } from './programs.js';
export { startNode } from '../node/runtime.js';
export type { NodeInstance, NodeOptions } from '../node/runtime.js';
export { nodeProgram, parseNodeArgs } from '../node/program.js';
export { esmToCjs, esmReady } from '../node/esm.js';
export { NODE_VERSION } from '../node/process.js';
export { shellProgram } from '../shell/program.js';
export { Shell } from '../shell/exec.js';
export type { ShellOptions, ShellIO, JobInput, ShellCommand } from '../shell/exec.js';
export { parse as parseShell, ShellSyntaxError } from '../shell/parse.js';
export { LineEditor } from '../shell/lineEditor.js';
export { matchDevServer } from '../shell/devHandoff.js';
// The one path-containment check (rooted file systems, Security Shield file-system views). Belongs in core/src/index.ts; exported here until that file is free.
export { isInsideDir, pathBelow } from '../pathContainment.js';
