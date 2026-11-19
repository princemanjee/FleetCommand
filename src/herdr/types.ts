// Generated from src/herdr/schema.json by scripts/generate-herdr.ts; do not edit by hand.
// Snapshot: herdr-core 0.1.21 (OpenRPC 1.3.2), protocol generation 1, 32 methods.
// Rerun 'bun run generate:herdr' after updating the snapshot.
/// The protocol generation this client speaks; the core reports its own in the `hello` result,
/// which the client refuses when it is another (see `checkGeneration` in client.ts).
export const PROTOCOL_GENERATION: number = 1;
export interface AttachResult {
  /** The entire attach path accepts AUTOMATIC_INPUT (kind 6). Absent means use DATA. */
  automatic_input: boolean;
  /** Stream channel: first paint, then live bytes. Send keys as DATA on it; RESIZE, FOCUS, FACTS, CREDIT and CLOSE frames control it. */
  channel: number;
  /** True only when the entire path sends RESIZE before replacement paints. False or absent means the observer must track size changes separately. */
  resize_notifications: boolean;
  terminal: Terminal;
}
export type Children = "any" | "all";
export interface CoreInfo {
  /** Permanent random id, reset only when state is wiped. */
  id: string;
  /** Display name, the hostname by default. */
  name: string;
}
/** What a viewer's own terminal looks like, reported by the client. */
export interface Display {
  /** Default background as `#rrggbb`. */
  bg?: string | null;
  /** Cell size in pixels: `[width, height]`. */
  cell?: [number, number] | null;
  /** Cursor color as `#rrggbb`. */
  cursor?: string | null;
  /** Default foreground as `#rrggbb`. */
  fg?: string | null;
}
export interface DocGetResult {
  value: unknown;
  /** Zero when never written. Deletions retain their version. */
  version: number;
}
export interface DocSetResult {
  version: number;
}
export interface Edit {
  new: string;
  /** Exact text, found exactly once in the file as it was. */
  old: string;
}
export interface ExecResult {
  /** Its exit code; null when a signal ended it. */
  code?: number | null;
  /** How long it ran, in milliseconds. */
  ms: number;
  /** The signal that ended it (Unix). */
  signal?: number | null;
  /** What it wrote, base64: the first 1 MB. */
  stderr: string;
  /** What it wrote, base64: the first 8 MB. */
  stdout: string;
  /** It ran out of time and was ended: the output is what came so far. */
  timed_out: boolean;
  /** It wrote more than was kept (it still ran to its end). */
  truncated: boolean;
}
export interface FileReadResult {
  /** The first and last line given (last < first: none). */
  first: number;
  last: number;
  /** Lines in the file. */
  lines: number;
  /** The lines as they are in the file, line ends kept. */
  text: string;
}
export interface FileResult {
  bytes: number;
  /** The file written, absolute. */
  path: string;
}
export interface FirstMessage {
  /** Why it was not sent. */
  reason?: string | null;
  sent: boolean;
  /** Whether the agent started working on it (see terminal.send). */
  started?: boolean | null;
  /** The turn when it went in (see terminal.send). */
  turn?: number | null;
}
export interface Foreground {
  argv: string[];
  /** Its working directory now (resolved by the OS). */
  cwd: string;
  /** Its name as the OS has it (`node`, `vim`, `sh`). */
  name: string;
  /** The foreground process group's leader. */
  pid: number;
}
export interface HelloResult {
  core: CoreInfo;
  features: string[];
  framed: boolean;
  generation: number;
  /** True: systemd lingering is enabled; false: programs stop at last logout. Null: unsupported, not applicable or unknown. */
  keeps_running_after_logout?: boolean | null;
  /** OS login inherited by this core. Absent when unavailable or unsupported. */
  login_session?: LoginSession | null;
  /** Account for the administrator's loginctl enable-linger command. */
  logout_linger_user?: string | null;
  methods: string[];
  version: string;
}
export interface HolderInfo {
  /** Same build as the core: takes new terminals. Others drain. */
  current: boolean;
  instance: string;
  pid: number;
  /** Live terminals it runs. */
  terminals: number;
}
export type IdleOrWorking = "idle" | "working";
export interface InitialSize {
  /** Initial terminal width in columns (at least 1). */
  cols: number;
  /** Initial terminal height in rows (at least 1). */
  rows: number;
}
export interface InterruptResult {
  /** The key sent: esc for programs that report status, else ctrl+c. */
  key: string;
  /** stopped (left working, or a shell got its prompt back), exited, still_working (no change in time), or unknown (it doesn't report status). */
  outcome: string;
}
export interface KeysResult {
  status?: string | null;
  turn: number;
}
export interface ListResult {
  /** Finished terminals left out (see `all`). */
  hidden_finished: number;
  /** Machines added here and their lines: one that is not connected is listed here, not waited on. */
  machines: MachineView[];
  /** This machine's terminals, then each connected machine's (`machine/t7`). */
  terminals: Terminal[];
}
/** The OS login a process inherited, rather than text restored from its environment. */
export interface LoginSession {
  /** Unknown provenance never triggers automatic replacement. */
  gui?: boolean | null;
  id: number;
  user: number;
}
export interface Machine {
  /** What that core calls itself (its hostname). */
  host: string;
  /** The other core's permanent id. */
  id: string;
  /** Last observed systemd logout protection; null for old or unsupported cores. */
  keeps_running_after_logout?: boolean | null;
  /** Remote account for loginctl enable-linger, when applicable. */
  logout_linger_user?: string | null;
  /** What this core calls it: `rohan` in `rohan/t7`. */
  name: string;
  /** The hc session there (null: its default). */
  session?: string | null;
  /** How it is reached: an ssh target, or (`via`) a command. */
  target: string;
  /** Short-lived (a sandbox for a task): clients may show it apart from the machines that stay. hc treats it like any other. */
  temporary?: boolean;
  /** Its hc version when last seen. */
  version: string;
  /** `target` is a command that runs a shell line there, given as its last argument, like ssh (a provider's own CLI, ssh with its options). */
  via?: boolean;
}
export interface MachineListResult {
  machines: MachineView[];
}
/** A machine as `machine ls` and `ls` show it: its profile and its line now. */
export interface MachineView {
  /** What that core calls itself (its hostname). */
  host: string;
  /** The other core's permanent id. */
  id: string;
  /** Last observed systemd logout protection; null for old or unsupported cores. */
  keeps_running_after_logout?: boolean | null;
  /** Remote account for loginctl enable-linger, when applicable. */
  logout_linger_user?: string | null;
  /** What this core calls it: `rohan` in `rohan/t7`. */
  name: string;
  /** The hc session there (null: its default). */
  session?: string | null;
  /** Since when it is not connected (ms since the epoch). */
  since_ms?: number | null;
  /** connecting, connected, needs_login or unreachable. */
  state: string;
  /** How it is reached: an ssh target, or (`via`) a command. */
  target: string;
  /** Short-lived (a sandbox for a task): clients may show it apart from the machines that stay. hc treats it like any other. */
  temporary?: boolean;
  /** Its hc version when last seen. */
  version: string;
  /** `target` is a command that runs a shell line there, given as its last argument, like ssh (a provider's own CLI, ssh with its options). */
  via?: boolean;
  why?: string | null;
}
export interface PutResult {
  bytes: number;
  /** Where it landed, as the terminal's machine sees it. */
  path: string;
}
export interface ReadResult {
  /** False when part of what was asked for may be missing. */
  complete: boolean;
  /** "screen", "history", or "stitched" (a full-screen app, read by scrolling it). */
  how: string;
  text: string;
  /** Why only the screen: "working", "blocked" or "error" (a full-screen app is not scrolled in these states). */
  why?: string | null;
}
export interface RemoveResult {
  removed: string;
}
export interface RunResult {
  /** `t7`: this terminal forever on this core. */
  address: string;
  argv: string[];
  cols: number;
  created_ms: number;
  cwd: string;
  die_with_parent?: boolean;
  exit_code?: number | null;
  finished_ms?: number | null;
  /** Template runs: whether the first message went in. */
  first_message?: FirstMessage | null;
  /** What runs in it right now and where (null once it has finished). */
  foreground?: Foreground | null;
  /** Which terminal the program believes it runs in (TERM_PROGRAM and version), fixed at start; XTVERSION answers with it. */
  identity?: string;
  /** Replace a lost program with this machine’s shell, in place. Exit with a code and kill remain final. */
  keep?: boolean;
  labels: Record<string, string>;
  name?: string | null;
  /** Its parent gets notes about it (see `--no-notify`). */
  notify?: boolean;
  /** With `wait`: its text then, like `terminal.read` (the screen, plus history unless it is a full-screen app). */
  output?: string | null;
  /** The terminal that started it (`t3`), set once at start. */
  parent?: string | null;
  paste_gap_ms?: number | null;
  pid?: number | null;
  /** Why its program ended or is pending (`spawn_pending` means its initial spawn timed out, but the holder may still be starting it): exited, killed, server_stop, host_shutdown (Windows is ending the session, including logout), signaled (a kept program died by signal without an exit code), holder_lost (its holder died), stopped_by_restart (nothing ran it any more after a restart). */
  reason?: string | null;
  /** Other 7501 records by id (programs reporting on several things). */
  records?: Record<string, Status>;
  /** Whether the program ever sent a 7501 report. */
  reported?: boolean;
  /** Removed right after it exits (once a waiting parent has the exit code). */
  rm?: boolean;
  rows: number;
  /** "exact", or "inexact" after a core crash (older history may be missing). */
  screen: string;
  signal?: number | null;
  /** "live" or "finished". */
  state: string;
  /** The program's own word for what it's doing (OSC 7501 root record); null if it never said, or after it exited. */
  status?: Status | null;
  /** When that word last changed, ms since the epoch; null if it never said. */
  status_ms?: number | null;
  stop?: string | null;
  /** Template overrides: the key that submits a message, the stop key, the pause between paste and submit. */
  submit?: string | null;
  /** The template that started it. */
  template?: string | null;
  title?: string;
  /** Goes up each time the status leaves `working`. */
  turn?: number;
  /** With `wait`: how the wait ended (exit, a status, or timeout: still running). */
  wait?: WaitResult | null;
}
export interface SendResult {
  /** Whether it went `working` within a few seconds; null when it doesn't report status, so nobody can tell. */
  started?: boolean | null;
  /** The program's status word when the text went in (null: it never said). */
  status?: string | null;
  /** The turn when the text went in. */
  turn: number;
  /** With `wait`: how that turn ended. */
  wait?: WaitResult | null;
}
/** One 7501 record. Words are the program's own; nothing is translated. */
export interface Status {
  app?: string;
  /** permission, question or auth (blocked only, when the program said). */
  kind?: string | null;
  msg?: string;
  /** 0..100 (working or blocked, when the program said). */
  progress?: number | null;
  /** idle, working, done, blocked or error. */
  state: string;
  title?: string;
}
export interface StatusResult {
  core: CoreInfo;
  finished: number;
  /** The holder new terminals go to. */
  holder?: HolderInfo | null;
  /** Every holder: after an update, older ones run their terminals to the end. */
  holders: HolderInfo[];
  /** The package manager this hc came from (homebrew, nix, mise, or system package manager): it updates hc, `hc update` won't. Null for a replaceable plain install. */
  installed_by?: string | null;
  /** True: systemd lingering is enabled; false: programs stop at last logout. Null: unsupported, not applicable or unknown. Checked on every request. */
  keeps_running_after_logout?: boolean | null;
  live: number;
  /** Account for the administrator's loginctl enable-linger command. */
  logout_linger_user?: string | null;
  pid: number;
  uptime_ms: number;
  version: string;
}
export interface StopResult {
  stopped: boolean;
}
export interface SubscribeResult {
  /** Framed mode: the channel events arrive on (JSON lines, with credit). Plain mode: none; this connection now carries only notifications. */
  channel?: number | null;
  /** Events after this sequence follow. After a `missed` snapshot, ignore events whose seq is not above the snapshot's. */
  seq: number;
  /** Matching terminals here and on connected machines (`machine/t7`). */
  terminals: Terminal[];
}
export interface TemplateInfo {
  command: string;
  description: string;
  /** Set when the file can't be used. */
  error?: string | null;
  name: string;
}
export interface TemplatesResult {
  templates: TemplateInfo[];
}
export interface Terminal {
  /** `t7`: this terminal forever on this core. */
  address: string;
  argv: string[];
  cols: number;
  created_ms: number;
  cwd: string;
  die_with_parent?: boolean;
  exit_code?: number | null;
  finished_ms?: number | null;
  /** A template first message that was not sent; retained for later inspection. */
  first_message?: FirstMessage | null;
  /** What runs in it right now and where (null once it has finished). */
  foreground?: Foreground | null;
  /** Which terminal the program believes it runs in (TERM_PROGRAM and version), fixed at start; XTVERSION answers with it. */
  identity?: string;
  /** Replace a lost program with this machine’s shell, in place. Exit with a code and kill remain final. */
  keep?: boolean;
  labels: Record<string, string>;
  name?: string | null;
  /** Its parent gets notes about it (see `--no-notify`). */
  notify?: boolean;
  /** The terminal that started it (`t3`), set once at start. */
  parent?: string | null;
  paste_gap_ms?: number | null;
  pid?: number | null;
  /** Why its program ended or is pending (`spawn_pending` means its initial spawn timed out, but the holder may still be starting it): exited, killed, server_stop, host_shutdown (Windows is ending the session, including logout), signaled (a kept program died by signal without an exit code), holder_lost (its holder died), stopped_by_restart (nothing ran it any more after a restart). */
  reason?: string | null;
  /** Other 7501 records by id (programs reporting on several things). */
  records?: Record<string, Status>;
  /** Whether the program ever sent a 7501 report. */
  reported?: boolean;
  /** Removed right after it exits (once a waiting parent has the exit code). */
  rm?: boolean;
  rows: number;
  /** "exact", or "inexact" after a core crash (older history may be missing). */
  screen: string;
  signal?: number | null;
  /** "live" or "finished". */
  state: string;
  /** The program's own word for what it's doing (OSC 7501 root record); null if it never said, or after it exited. */
  status?: Status | null;
  /** When that word last changed, ms since the epoch; null if it never said. */
  status_ms?: number | null;
  stop?: string | null;
  /** Template overrides: the key that submits a message, the stop key, the pause between paste and submit. */
  submit?: string | null;
  /** The template that started it. */
  template?: string | null;
  title?: string;
  /** Goes up each time the status leaves `working`. */
  turn?: number;
}
export interface WaitResult {
  /** With `children`: one result per child it reports on. */
  children: WaitResult[];
  /** False on timeout: a check-in, the terminal is still running. */
  ended: boolean;
  exit_code?: number | null;
  /** With a message: the sender's address (the text is already in your input); null when a person sent it. */
  from?: string | null;
  /** status, exit (including program loss in a kept terminal), output, timeout, or not_started (after a send: it did not start working; a plain wait still follows that send's turn); with `children`: children; message (someone messaged the waiter, any wait); for each child in `children`: status, exit, or running (still working). */
  reason: string;
  signal?: number | null;
  /** The exact word the program reported (current word on timeout or output). */
  status?: string | null;
  terminal: string;
  turn: number;
}
/** Handshake: protocol generation, core identity, methods and features. `framed: true` switches the connection to framed mode. */
export interface HelloRequest {
  /** What that core calls this one (`rohan`), so news about `t7` reaches it as `rohan/t7`. */
  calls_you?: string | null;
  /** Another core dialing in: who it is. Its terminals may then be parents of terminals here, and hear from them. */
  core?: CoreInfo | null;
  /** Features supported by a core dialing in, including relaying size notifications. */
  features?: string[];
  /** Switch this connection to framed mode after the reply. */
  framed?: boolean;
  /** Protocol generation the caller speaks. */
  generation?: number | null;
}
/** This core's identity, version, pid, uptime, holder and terminal counts. */
export type ServerStatusRequest = Record<string, never>;
/** Stop the core and its programs. Kept terminals remain pending and get new shells when the core next starts. */
export type ServerStopRequest = Record<string, never>;
/** Planned restart (e.g. after an update): screens are saved, programs keep running, the next core adopts them. */
export interface ServerRestartRequest {
  /** Replacement environment for the next core; requires PATH. Omit to preserve this core's environment. Normal startup filtering applies; session paths and service bookkeeping still belong to the next launcher. */
  environment?: Record<string, string> | null;
}
/** Start a program in a new terminal; or, when argv[0] names a template, start its command and send its body plus the rest of argv as the first message once the agent is ready. Returns once it runs (and the first message is sent or not). */
export interface TerminalRunRequest {
  /** Program and arguments, or a template name and its task. With neither argv nor line: that machine's own shell. */
  argv?: string[];
  /** Who is calling (`HC_TERMINAL_ID` inside a terminal). */
  caller?: string | null;
  /** Working directory (default: where hc runs; through the API, the core's; with --on, that machine's home). */
  cwd?: string | null;
  /** Ignored: children end with their parent unless `outlive_parent`. */
  die_with_parent?: boolean;
  /** The caller's colors and cell size, answering the program's display queries from its start. Omitted: Ghostty's defaults until a viewer attaches. */
  display?: Display | null;
  /** Override the core's environment and terminal identity. Omit terminal identity variables to use the core's defaults. */
  env?: Record<string, string>;
  /** Replace lost programs with a shell in place, never re-run the original command. */
  keep?: boolean;
  /** Labels, key=value (repeatable). */
  labels?: Record<string, string>;
  /** A shell line instead of argv, run by that machine's shell (`sh -c`; Windows `%COMSPEC% /d /s /c`). The CLI sends one string with spaces or shell signs as a line. */
  line?: string | null;
  /** Name, unique among live terminals: 1-32 of a-z 0-9 - _ . */
  name?: string | null;
  /** Don't type notes about it into its parent. */
  no_notify?: boolean;
  /** No parent, even when started from a terminal. */
  no_parent?: boolean;
  /** Run it on another machine (see `hc machine ls`); its address is `machine/t7`. */
  on?: string | null;
  /** Keep it running when its parent's program ends (by default it ends too). */
  outlive_parent?: boolean;
  /** Parent terminal (default: the terminal it is started from). */
  parent?: string | null;
  /** Remove it right after it exits (once a waiting parent has the exit code). */
  rm?: boolean;
  /** Initial size before the program starts. Omitted: the configured headless size (default 200 columns by 120 rows). Later viewers resize normally. */
  size?: InitialSize | null;
  /** Seconds before a wait checks in, leaving it running (default: config `wait_timeout`, else 180). */
  timeout?: number | null;
  /** Then wait until it is not working, like `terminal.wait`, and return its output (the CLI waits unless --bg). */
  wait?: boolean;
}
/** Templates by name and description, so you can pick a role without knowing its command. */
export type TemplatesListRequest = Record<string, never>;
/** Live terminals (all with `all`), optionally filtered by labels. */
export interface TerminalListRequest {
  /** Include finished terminals. */
  all?: boolean;
  /** Only terminals carrying all of these labels (repeatable). */
  labels?: Record<string, string>;
}
/** One terminal's facts, live or finished. */
export interface TerminalGetRequest {
  /** Who is calling; a parent looking at its child has seen its news. */
  caller?: string | null;
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
}
/** End the program: hangup, then terminate, then kill. Returns the observed result. */
export interface TerminalKillRequest {
  /** Who is calling; a parent looking at its child has seen its news. */
  caller?: string | null;
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
}
/** Remove a finished terminal. */
export interface TerminalRmRequest {
  /** Who is calling; a parent looking at its child has seen its news. */
  caller?: string | null;
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
}
/** Set whether a live terminal restarts as a shell after loss, including death by signal without an exit code. Exit with a code and explicit kill close it. Recovery runs on every OS after a grace delay, except while the core stops/restarts or Windows reports session shutdown. Streams end on loss; reattach after restarted. */
export interface TerminalKeepRequest {
  /** Keep this live terminal after loss. Existing streams end with the loss reason; reattach after `restarted`. */
  keep: boolean;
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
}
/** Set or remove labels (free-form `key=value`, never interpreted). */
export interface TerminalLabelRequest {
  /** Labels to set, key=value; `key=` removes one. */
  labels: Record<string, string>;
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
}
/** The screen plus `lines` of history as text, live or finished. */
export interface TerminalReadRequest {
  caller?: string | null;
  /** Lines of history above the screen. */
  lines?: number;
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
}
/** Open a raw stream to a live terminal on this framed connection (see `hello` with `framed`). Loss ends the stream even when kept; reattach after the restarted event. */
export interface TerminalAttachRequest {
  /** Who is calling (`HC_TERMINAL_ID` inside a terminal): never itself. */
  caller?: string | null;
  /** The viewer's size in cells. */
  cols: number;
  /** The viewer's own colors and cell size, used to answer display queries. */
  display?: Display;
  /** Scrollback lines to show first (main screen only). */
  history?: number;
  /** Watch only: never type or resize. */
  observe?: boolean;
  /** Observer understands core-to-viewer RESIZE before replacement paints. */
  resize_notifications?: boolean;
  /** Back after a dropped line: sets the size only once active again. */
  resumed?: boolean;
  rows: number;
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
}
/** Paste text and press Enter after a person sends or clears their draft (at most 60 s since their last key), otherwise after ~3 s of quiet. Keys pressed during delivery are held, then delivered. Refuses a blocked program unless `force`. */
export interface TerminalSendRequest {
  /** Who is sending (`HC_TERMINAL_ID`, else the calling process's parent), so a bare wait from the same caller waits for this send's turn. */
  caller?: string | null;
  /** Type even if the program is blocked (it may answer its dialog). */
  force?: boolean;
  /** Only type if the status is exactly this. */
  if?: IdleOrWorking | null;
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
  /** Pasted, then submitted with Enter. */
  text: string;
  /** With wait: seconds before it checks in (default: config, else 180). */
  timeout?: number | null;
  /** Then wait for the turn this send started. */
  wait?: boolean;
}
/** Wait until the program is not working (any word but working, or it exited/was lost); already not working returns at once. A program that never reported status is working until it exits. After a send from the same caller, waits for the turn that send started. A message to the caller also ends it: ended false, reason message, from = sender. A timeout is a check-in: ended false, current status. */
export interface TerminalWaitRequest {
  /** See `terminal.send`. */
  caller?: string | null;
  /** Wait on children instead: all = until none is working, any = next news or a message to you.  `all`: until none of the children is working (one that hasn't reported yet counts as working). `any`: the parent's unseen news (a turn ended, it blocked, it hit an error, it exited), else the next child to stop working; for the parent itself, also a message typed into it while it worked (reason `message`). A child with a sent launch task counts as working until its turn advances past delivery, or it reports done, blocked, error, or exits. Startup idle does not complete that task in either mode. Without a launch task, idle still counts as stopped. */
  children?: Children | null;
  /** For programs, not agents: end when output printed after the wait started contains this text (plain text, escape sequences stripped). Blocked, error or exit end it too. */
  output?: string | null;
  /** The terminal; with `children`, whose children (default: the caller). */
  terminal?: string | null;
  /** Seconds before it checks in (default: config `wait_timeout`, else 180). */
  timeout?: number | null;
}
/** Press named keys, encoded for the program's current keyboard modes, after ~3 s of quiet. Does not wait for an unsent draft. */
export interface TerminalKeysRequest {
  caller?: string | null;
  /** Key names: enter, esc, tab, up, ctrl+c, alt+x, f5, a, ... */
  keys: string[];
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
}
/** Press the stop key (esc if it reports status, else ctrl+c), then report what was observed. Never escalates. */
export interface TerminalInterruptRequest {
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
  /** Seconds to watch for an effect (default 10). */
  timeout?: number | null;
}
/** Write bytes to a file beside a live terminal, on its machine, for its program to read (a pasted image). Lands in a folder of its own, removed with the terminal; the name is kept (a suffix when taken). Types nothing: paste the path yourself. */
export interface TerminalPutRequest {
  /** Its bytes, base64; at most 8 MB raw. */
  data: string;
  /** The file's name, kept so `.png` stays `.png` (CLI: the local file to send). */
  name: string;
  /** The terminal: `t7`, a name, or `machine/t7`. */
  terminal: string;
}
/** Run one program here or on a machine (`on`) without a terminal; return its exit code and exactly what it wrote (base64). `argv` runs as given, `line` in that machine's shell. Everything it started ends with it: at its exit, at `timeout` (default 60 s), or when the caller goes away. A nonzero exit or a timeout is a result, not an error. */
export interface MachineExecRequest {
  /** Program and arguments, run as given (no shell). */
  argv?: string[];
  /** Working directory (default: where hc runs; through the API, the core's; with --on, that machine's home). */
  cwd?: string | null;
  /** Set on top of the core's environment, key=value (repeatable). */
  env?: Record<string, string>;
  /** Bytes for its stdin, base64, at most 8 MB raw (without: stdin is closed). */
  input?: string | null;
  /** A shell line instead of argv, run by that machine's shell (`sh -c`; Windows `%COMSPEC% /d /s /c`). The CLI sends one string with spaces or shell signs as a line. */
  line?: string | null;
  /** Run it on another machine (see `hc machine ls`). */
  on?: string | null;
  /** Seconds before it and everything it started are ended (default 60, at most 600). */
  timeout?: number | null;
}
/** Read a text file here or on a machine (`on`): lines from `offset`, at most `limit` and 8 MB, and how many it has. */
export interface FileReadRequest {
  /** Where a relative path starts (default: where hc runs; through the API, the core's; with --on, that machine's home). */
  cwd?: string | null;
  /** At most this many lines (default: all, up to 8 MB). */
  limit?: number | null;
  /** The first line to give, from 1. */
  offset?: number | null;
  /** On another machine (see `hc machine ls`). */
  on?: string | null;
  /** The file: absolute, or from `cwd`. */
  path: string;
}
/** Write a file here or on a machine (`on`), making missing folders. Swapped in whole: a reader sees old or new, never half. An existing file keeps its mode; a symlink is followed. */
export interface FileWriteRequest {
  /** Where a relative path starts (default: where hc runs; through the API, the core's; with --on, that machine's home). */
  cwd?: string | null;
  /** Its new content, base64, at most 8 MB raw (CLI: what is piped in). */
  data: string;
  /** On another machine (see `hc machine ls`). */
  on?: string | null;
  /** The file: absolute, or from `cwd`. */
  path: string;
}
/** Edit a text file here or on a machine (`on`): each `old` must be found exactly once in the file as it was, edits must not overlap; all are made or none. Written like file.write. */
export interface FileEditRequest {
  /** Where a relative path starts (default: where hc runs; through the API, the core's; with --on, that machine's home). */
  cwd?: string | null;
  /** Replacements, all made or none (CLI: --old/--new pairs). */
  edits: Edit[];
  /** On another machine (see `hc machine ls`). */
  on?: string | null;
  /** The file: absolute, or from `cwd`. */
  path: string;
}
/** Read an opaque JSON document and its version (zero when never written). Optional on selects another machine. */
export interface DocGetRequest {
  /** Document name, using the terminal name rules. */
  name: string;
  /** Another machine; omitted for this core. */
  on?: string | null;
}
/** Write an opaque JSON document (at most 1 MiB) if its version still matches. Null deletes the value but retains its version. Persists atomically and emits a doc event. */
export interface DocSetRequest {
  name: string;
  on?: string | null;
  /** Any JSON value, at most 1 MiB when serialized; null deletes it. */
  value: unknown;
  /** Current version from doc.get; zero for a name never written. */
  version: number;
}
/** Snapshot of matching terminals, then every fact change in order (created, lost, restarted, keep, finished, removed, status, turn, title, labels, size, doc) as `event` notifications, `heartbeat` every 15 s, and `missed` + fresh snapshot for a subscriber that fell behind. */
export interface EventsSubscribeRequest {
  /** Only children of this terminal. */
  children_of?: string | null;
  /** Only terminals carrying all of these labels (repeatable). */
  labels?: Record<string, string>;
  /** Only this terminal. */
  terminal?: string | null;
}
/** Add another machine: dial it over ssh, check that hc answers there, and keep it under a name. */
export interface MachineAddRequest {
  /** What to call it here (default: the target's host). */
  name?: string | null;
  /** The hc session on that machine (default: its default). */
  session?: string | null;
  /** How ssh reaches it: `vps`, `can@10.0.0.7`, `can@10.0.0.7:2222`, a Host from ~/.ssh/config. */
  target?: string | null;
  /** Mark it short-lived (a sandbox for a task), so clients can show it apart from machines that stay. hc treats it like any other; remove it with `hc machine rm`. */
  temporary?: boolean;
  /** Reach it with this command instead of ssh: it is given a shell line to run there as its last argument, like ssh (`ssh -p 2222 -i key user@ip`, `fly ssh console -a app --pty=false -C`). It must pass bytes both ways untouched and ask nothing. Needs --name. On Windows, a program and its arguments (CommandLineToArgvW split, no shell), with the remote line appended as one argument, no console window; Unix stays an sh line. WSL: --via 'wsl.exe -d Ubuntu -e sh -c' --name wsl. */
  via?: string | null;
}
/** The machines this core has added. */
export type MachineListRequest = Record<string, never>;
/** Dial a machine now instead of at its next retry (after a login), and report its line. */
export interface MachineConnectRequest {
  /** The machine's name. */
  machine: string;
}
/** Give a machine a new name here. Only this core's name for it changes. */
export interface MachineRenameRequest {
  /** The machine's name now. */
  machine: string;
  /** Its new name. Addresses with the old one stop working. */
  new_name: string;
}
/** Forget a machine. Its terminals keep running there. */
export interface MachineRmRequest {
  /** The machine's name. */
  machine: string;
}
/** The whole API as an OpenRPC document: every method with its params, result and errors in JSON Schema. */
export type RpcDiscoverRequest = Record<string, never>;
export type ServerStatusResult = StatusResult;
export type ServerStopResult = StopResult;
export type ServerRestartResult = StopResult;
export type TerminalRunResult = RunResult;
export type TemplatesListResult = TemplatesResult;
export type TerminalListResult = ListResult;
export type TerminalGetResult = Terminal;
export type TerminalKillResult = Terminal;
export type TerminalRmResult = RemoveResult;
export type TerminalKeepResult = Terminal;
export type TerminalLabelResult = Terminal;
export type TerminalReadResult = ReadResult;
export type TerminalAttachResult = AttachResult;
export type TerminalSendResult = SendResult;
export type TerminalWaitResult = WaitResult;
export type TerminalKeysResult = KeysResult;
export type TerminalInterruptResult = InterruptResult;
export type TerminalPutResult = PutResult;
export type MachineExecResult = ExecResult;
export type FileWriteResult = FileResult;
export type FileEditResult = FileResult;
export type EventsSubscribeResult = SubscribeResult;
export type MachineAddResult = Machine;
export type MachineConnectResult = MachineView;
export type MachineRenameResult = Machine;
export type MachineRmResult = RemoveResult;
export type RpcDiscoverResult = unknown; // external $ref in the schema: https://meta.open-rpc.org/
/// The JSON-RPC method names this client knows, from the snapshot's method list.
export const HC_METHOD_NAMES = [
  "hello",
  "server.status",
  "server.stop",
  "server.restart",
  "terminal.run",
  "templates.list",
  "terminal.list",
  "terminal.get",
  "terminal.kill",
  "terminal.rm",
  "terminal.keep",
  "terminal.label",
  "terminal.read",
  "terminal.attach",
  "terminal.send",
  "terminal.wait",
  "terminal.keys",
  "terminal.interrupt",
  "terminal.put",
  "machine.exec",
  "file.read",
  "file.write",
  "file.edit",
  "doc.get",
  "doc.set",
  "events.subscribe",
  "machine.add",
  "machine.list",
  "machine.connect",
  "machine.rename",
  "machine.rm",
  "rpc.discover",
] as const;

export type HcMethodName = (typeof HC_METHOD_NAMES)[number];

/** One method of the API this client speaks. */
export interface HcMethodMeta {
  /** The JSON-RPC method name. */
  name: HcMethodName;
  /** The param names a request must carry. */
  required: string[];
  /** The stable error kinds (`data.kind`) the core can answer this method with. */
  errorKinds: string[];
}

export const HC_METHODS: readonly HcMethodMeta[] = [
  { name: "hello" as HcMethodName, required: [], errorKinds: ["unsupported_generation"] },
  { name: "server.status" as HcMethodName, required: [], errorKinds: [] },
  { name: "server.stop" as HcMethodName, required: [], errorKinds: [] },
  { name: "server.restart" as HcMethodName, required: [], errorKinds: ["invalid_params"] },
  { name: "terminal.run" as HcMethodName, required: [], errorKinds: ["invalid_params", "name_taken", "spawn_failed", "unavailable", "invalid_template", "not_found", "machine_unknown", "config"] },
  { name: "templates.list" as HcMethodName, required: [], errorKinds: [] },
  { name: "terminal.list" as HcMethodName, required: [], errorKinds: [] },
  { name: "terminal.get" as HcMethodName, required: ["terminal"], errorKinds: ["not_found", "machine_unknown"] },
  { name: "terminal.kill" as HcMethodName, required: ["terminal"], errorKinds: ["not_found", "machine_unknown"] },
  { name: "terminal.rm" as HcMethodName, required: ["terminal"], errorKinds: ["not_found", "machine_unknown", "live"] },
  { name: "terminal.keep" as HcMethodName, required: ["keep", "terminal"], errorKinds: ["not_found", "invalid_params"] },
  { name: "terminal.label" as HcMethodName, required: ["labels", "terminal"], errorKinds: ["not_found", "machine_unknown", "invalid_params"] },
  { name: "terminal.read" as HcMethodName, required: ["terminal"], errorKinds: ["not_found", "machine_unknown"] },
  { name: "terminal.attach" as HcMethodName, required: ["cols", "rows", "terminal"], errorKinds: ["not_found", "machine_unknown", "finished", "unavailable", "needs_framed"] },
  { name: "terminal.send" as HcMethodName, required: ["terminal", "text"], errorKinds: ["not_found", "machine_unknown", "finished", "unavailable", "blocked", "status_mismatch", "invalid_params", "config", "cancelled"] },
  { name: "terminal.wait" as HcMethodName, required: [], errorKinds: ["not_found", "machine_unknown", "invalid_params", "needs_target", "config"] },
  { name: "terminal.keys" as HcMethodName, required: ["keys", "terminal"], errorKinds: ["not_found", "machine_unknown", "finished", "unavailable", "invalid_params"] },
  { name: "terminal.interrupt" as HcMethodName, required: ["terminal"], errorKinds: ["not_found", "machine_unknown", "finished", "unavailable", "invalid_params"] },
  { name: "terminal.put" as HcMethodName, required: ["data", "name", "terminal"], errorKinds: ["not_found", "machine_unknown", "finished", "invalid_params"] },
  { name: "machine.exec" as HcMethodName, required: [], errorKinds: ["invalid_params", "spawn_failed", "machine_unknown", "unavailable", "needs_update"] },
  { name: "file.read" as HcMethodName, required: ["path"], errorKinds: ["invalid_params", "not_found", "not_text", "io", "machine_unknown", "unavailable", "needs_update"] },
  { name: "file.write" as HcMethodName, required: ["data", "path"], errorKinds: ["invalid_params", "io", "machine_unknown", "unavailable", "needs_update"] },
  { name: "file.edit" as HcMethodName, required: ["edits", "path"], errorKinds: ["invalid_params", "edit_failed", "not_found", "not_text", "io", "machine_unknown", "unavailable", "needs_update"] },
  { name: "doc.get" as HcMethodName, required: ["name"], errorKinds: ["invalid_params", "machine_unknown", "unavailable", "needs_update"] },
  { name: "doc.set" as HcMethodName, required: ["name", "value", "version"], errorKinds: ["invalid_params", "conflict", "internal", "machine_unknown", "unavailable", "needs_update"] },
  { name: "events.subscribe" as HcMethodName, required: [], errorKinds: ["not_found", "machine_unknown"] },
  { name: "machine.add" as HcMethodName, required: [], errorKinds: ["invalid_params", "name_taken", "already_added", "unreachable", "hc_missing", "incompatible"] },
  { name: "machine.list" as HcMethodName, required: [], errorKinds: [] },
  { name: "machine.connect" as HcMethodName, required: ["machine"], errorKinds: ["machine_unknown"] },
  { name: "machine.rename" as HcMethodName, required: ["machine", "new_name"], errorKinds: ["invalid_params", "name_taken", "machine_unknown"] },
  { name: "machine.rm" as HcMethodName, required: ["machine"], errorKinds: ["machine_unknown"] },
  { name: "rpc.discover" as HcMethodName, required: [], errorKinds: [] },
];
/** The request type of each method. */
export interface HcMethodRequest {
  hello: HelloRequest;
  "server.status": ServerStatusRequest;
  "server.stop": ServerStopRequest;
  "server.restart": ServerRestartRequest;
  "terminal.run": TerminalRunRequest;
  "templates.list": TemplatesListRequest;
  "terminal.list": TerminalListRequest;
  "terminal.get": TerminalGetRequest;
  "terminal.kill": TerminalKillRequest;
  "terminal.rm": TerminalRmRequest;
  "terminal.keep": TerminalKeepRequest;
  "terminal.label": TerminalLabelRequest;
  "terminal.read": TerminalReadRequest;
  "terminal.attach": TerminalAttachRequest;
  "terminal.send": TerminalSendRequest;
  "terminal.wait": TerminalWaitRequest;
  "terminal.keys": TerminalKeysRequest;
  "terminal.interrupt": TerminalInterruptRequest;
  "terminal.put": TerminalPutRequest;
  "machine.exec": MachineExecRequest;
  "file.read": FileReadRequest;
  "file.write": FileWriteRequest;
  "file.edit": FileEditRequest;
  "doc.get": DocGetRequest;
  "doc.set": DocSetRequest;
  "events.subscribe": EventsSubscribeRequest;
  "machine.add": MachineAddRequest;
  "machine.list": MachineListRequest;
  "machine.connect": MachineConnectRequest;
  "machine.rename": MachineRenameRequest;
  "machine.rm": MachineRmRequest;
  "rpc.discover": RpcDiscoverRequest;
}

/** The result type of each method. */
export interface HcMethodResult {
  hello: HelloResult;
  "server.status": ServerStatusResult;
  "server.stop": ServerStopResult;
  "server.restart": ServerRestartResult;
  "terminal.run": TerminalRunResult;
  "templates.list": TemplatesListResult;
  "terminal.list": TerminalListResult;
  "terminal.get": TerminalGetResult;
  "terminal.kill": TerminalKillResult;
  "terminal.rm": TerminalRmResult;
  "terminal.keep": TerminalKeepResult;
  "terminal.label": TerminalLabelResult;
  "terminal.read": TerminalReadResult;
  "terminal.attach": TerminalAttachResult;
  "terminal.send": TerminalSendResult;
  "terminal.wait": TerminalWaitResult;
  "terminal.keys": TerminalKeysResult;
  "terminal.interrupt": TerminalInterruptResult;
  "terminal.put": TerminalPutResult;
  "machine.exec": MachineExecResult;
  "file.read": FileReadResult;
  "file.write": FileWriteResult;
  "file.edit": FileEditResult;
  "doc.get": DocGetResult;
  "doc.set": DocSetResult;
  "events.subscribe": EventsSubscribeResult;
  "machine.add": MachineAddResult;
  "machine.list": MachineListResult;
  "machine.connect": MachineConnectResult;
  "machine.rename": MachineRenameResult;
  "machine.rm": MachineRmResult;
  "rpc.discover": RpcDiscoverResult;
}

