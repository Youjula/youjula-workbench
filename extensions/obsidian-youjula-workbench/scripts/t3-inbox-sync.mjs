import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const INBOX_REL_DIR = "Youjula Workbench/对话收件箱";
const MAX_CLI_BYTES = 4 * 1024 * 1024;
const CLI_TIMEOUT_MS = 20_000;
const MAX_MESSAGE_CHARS = 2400;
const UNSAFE_CMD_RE = /[&|<>^%;\r\n"'`$]/;
const UNSAFE_ARG_RE = /[\r\n\0]/;

const BEARER_RE = /\b(Bearer\s+)(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{8,}/gi;
const BASIC_RE = /\b(Basic\s+)(?!\[REDACTED\])[A-Za-z0-9+/=]{8,}/gi;
const COOKIE_RE = /\b(Cookie\s*:\s*)(?!\[REDACTED\])[^\r\n]{4,}/gi;
const PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const TOKEN_PREFIX_RE =
  /(?<![A-Za-z0-9])(sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{20,})/g;
const KV_SECRET_RE =
  /(?<![A-Za-z0-9_])((?:["'])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|token|secret|password)(?:["'])?\s*[:=]\s*)(["']?)(?!\[REDACTED\])([^\s"',;}\]\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]{6,})\2/gi;
const WIN_DRIVE_PATH_RE = /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'`<>|)\]]+/g;

export function sanitizeRunTag(rawRunId) {
  const s = String(rawRunId ?? "");
  const ord = /ordinal:(\d+)/i.exec(s);
  if (ord) return `ord${ord[1]}`;
  const cleaned = s.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 24) || "turn";
}

export function sanitizeReceiptText(rawText, homeDir = os.homedir()) {
  let out = String(rawText ?? "");
  out = out.replace(PRIVATE_KEY_RE, "[REDACTED_PRIVATE_KEY]");
  out = out.replace(BEARER_RE, (_, p) => `${p}[REDACTED]`);
  out = out.replace(BASIC_RE, (_, p) => `${p}[REDACTED]`);
  out = out.replace(COOKIE_RE, (_, p) => `${p}[REDACTED]`);
  out = out.replace(TOKEN_PREFIX_RE, "[REDACTED]");
  out = out.replace(KV_SECRET_RE, (_, p, q) => `${p}${q}[REDACTED]${q}`);
  if (homeDir && homeDir.length >= 4) {
    const escapedWin = homeDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escapedWin, "gi"), "[HOME]");
    const posixHome = homeDir.replaceAll("\\", "/");
    if (posixHome !== homeDir) {
      const escapedPosix = posixHome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(escapedPosix, "gi"), "[HOME]");
    }
  }
  out = out.replace(WIN_DRIVE_PATH_RE, "[LOCAL_PATH]");
  return out;
}

export function resolveSafeInboxDir(vaultDir) {
  const vaultRoot = path.resolve(vaultDir);
  const target = path.resolve(vaultRoot, INBOX_REL_DIR);
  const rel = path.relative(vaultRoot, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw Error(`收件箱目录越界：${target}`);
  }
  return target;
}

export function shouldSyncThread(thread, cursor, sinceMs = 0) {
  if (!thread || typeof thread.threadId !== "string") return { include: false, advanceCursor: false };
  if (thread.parentThreadId !== null && thread.parentThreadId !== undefined) return { include: false, advanceCursor: false };
  if (thread.settled || thread.archived) return { include: false, advanceCursor: false };
  const updatedMs = Date.parse(thread.updatedAt ?? "");
  if (sinceMs > 0 && (!Number.isFinite(updatedMs) || updatedMs < sinceMs)) return { include: false, advanceCursor: false };
  const isWaiting = Boolean(thread.waitingForInput || thread.blockedOnThreadWait);
  const isRunning = thread.status === "running";
  if (isRunning && !isWaiting) return { include: false, advanceCursor: false };
  const prev = cursor[thread.threadId];
  const latestRunId = typeof thread.latestRunId === "string" ? thread.latestRunId : "";
  if (prev && !isWaiting) {
    if (latestRunId && prev.lastRunId === latestRunId) return { include: false, advanceCursor: false };
    if (!latestRunId && prev.updatedAt === thread.updatedAt) return { include: false, advanceCursor: false };
  }
  if (prev && isWaiting && latestRunId && prev.lastWaitingRunId === latestRunId) {
    return { include: false, advanceCursor: false };
  }
  return { include: true, advanceCursor: !isRunning, isWaiting };
}

export function buildReceiptMarkdown({ projectLabel, thread, messages, homeDir = os.homedir() }) {
  const title = sanitizeReceiptText(thread.title || "T3 会话回合", homeDir).replace(/[\r\n]+/g, " ").trim().slice(0, 60);
  const runId = thread.latestRunId || "latest";
  const dateStr = (thread.updatedAt || new Date().toISOString()).slice(0, 10);
  const sourceRef = typeof thread.link === "string" && thread.link.trim() ? thread.link.trim() : `t3:${thread.threadId}`;
  const cleanMsgs = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && typeof m.text === "string" && m.text.trim())
    .slice(-4)
    .map((m) => {
      const role = m.role === "user" ? "用户" : "助手";
      const body = sanitizeReceiptText(m.text.trim(), homeDir).slice(0, MAX_MESSAGE_CHARS);
      return `[${role}] ${body.replace(/\r?\n/g, "\n")}`;
    });
  return [
    `# ${title}`,
    "",
    `- 项目：${sanitizeReceiptText(projectLabel, homeDir)}`,
    `- 来源：${sourceRef}`,
    `- 回执ID：${thread.threadId}:${sanitizeRunTag(runId)}`,
    `- 类别：待审`,
    `- 时间：${dateStr}`,
    "",
    ...cleanMsgs,
    "",
  ].join("\n");
}

function parseArgs(argv) {
  const out = { limit: 5, messages: 4, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--dry-run") { out.dryRun = true; continue; }
    const v = argv[++i];
    if (v === undefined) throw Error(`参数缺少值：${k}`);
    if (k === "--project") out.project = v;
    else if (k === "--vault") out.vault = v;
    else if (k === "--project-label") out.projectLabel = v;
    else if (k === "--t3-bin") out.t3Bin = v;
    else if (k === "--state") out.state = v;
    else if (k === "--since") out.since = v;
    else if (k === "--limit") out.limit = Math.max(1, Math.min(50, Number.parseInt(v, 10) || 5));
    else if (k === "--messages") out.messages = Math.max(1, Math.min(12, Number.parseInt(v, 10) || 4));
    else throw Error(`未知参数：${k}`);
  }
  if (!out.project || !out.vault || !out.projectLabel) {
    throw Error("必填参数：--project <目录> --vault <库路径> --project-label <项目名>");
  }
  return out;
}

function runT3Json(t3Bin, args) {
  const cmdPath = t3Bin.trim();
  if (!cmdPath || UNSAFE_CMD_RE.test(cmdPath)) throw Error("t3 可执行文件路径无效或含非法字符");
  for (const a of args) if (UNSAFE_ARG_RE.test(a)) throw Error("CLI 参数含非法控制字符");
  const isWin = process.platform === "win32";
  const hasSep = /[\\/]/.test(cmdPath);
  if (hasSep && !existsSync(cmdPath)) throw Error(`未找到 t3 命令：${cmdPath}`);
  const useCmd = isWin && /\.(cmd|bat)$/i.test(cmdPath);
  const bin = useCmd ? "cmd.exe" : cmdPath;
  const fullArgs = useCmd ? ["/d", "/c", cmdPath, ...args] : args;

  return new Promise((resolve, reject) => {
    const child = spawn(bin, fullArgs, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(Error(`t3 命令超时（>${CLI_TIMEOUT_MS / 1000}s）`));
    }, CLI_TIMEOUT_MS);
    child.stdout.on("data", (d) => {
      outBytes += d.byteLength;
      if (outBytes > MAX_CLI_BYTES) {
        if (!settled) { settled = true; clearTimeout(timer); child.kill(); reject(Error("t3 输出超出 4 MB 上限")); }
        return;
      }
      outChunks.push(d);
    });
    child.stderr.on("data", (d) => errChunks.push(d));
    child.on("error", (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const dec = new TextDecoder("utf-8");
      const stdout = dec.decode(Buffer.concat(outChunks));
      const stderr = dec.decode(Buffer.concat(errChunks));
      if (code !== 0) return reject(Error(`t3 退出码 ${code}: ${stderr.trim().slice(0, 200)}`));
      try { resolve(JSON.parse(stdout.trim())); }
      catch { reject(Error(`t3 返回了无效 JSON: ${stdout.trim().slice(0, 200)}`)); }
    });
  });
}

function loadCursor(statePath) {
  if (!existsSync(statePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveCursorAtomic(statePath, cursor) {
  mkdirSync(path.dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(cursor, null, 2), "utf8");
  renameSync(tmp, statePath);
}

export async function runSync(opts, runJsonFn = runT3Json) {
  const defaultT3 = path.join(os.homedir(), ".t3", "bin", "t3.cmd");
  const t3Bin = opts.t3Bin || defaultT3;
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const statePath = opts.state || path.resolve(scriptDir, "..", ".local", "t3-inbox-cursor.json");
  const sinceMs = opts.since ? Date.parse(opts.since) : 0;
  if (opts.since && !Number.isFinite(sinceMs)) throw Error(`无效的 --since 时间：${opts.since}`);

  const inboxDir = resolveSafeInboxDir(opts.vault);
  const cursor = loadCursor(statePath);
  const threads = await runJsonFn(t3Bin, ["thread", "list", "--project", opts.project, "--json"]);
  if (!Array.isArray(threads)) throw Error("t3 thread list 未返回数组");

  const written = [];
  const skipped = [];
  const nextCursor = { ...cursor };
  let fetched = 0;

  for (const t of threads) {
    if (fetched >= opts.limit) break;
    const verdict = shouldSyncThread(t, cursor, sinceMs);
    if (!verdict.include) { skipped.push({ threadId: t?.threadId, reason: t?.status || "filtered" }); continue; }
    fetched++;
    const detail = await runJsonFn(t3Bin, ["thread", "show", t.threadId, "--messages", String(opts.messages), "--json"]);
    const threadObj = detail?.thread ?? t;
    const messages = Array.isArray(detail?.messages) ? detail.messages : [];
    const md = buildReceiptMarkdown({ projectLabel: opts.projectLabel, thread: threadObj, messages });
    const shortId = String(t.threadId).replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "thread";
    const runTag = sanitizeRunTag(threadObj.latestRunId || t.latestRunId);
    const dateStr = (threadObj.updatedAt || new Date().toISOString()).slice(0, 10).replace(/[^0-9-]/g, "");
    const fileName = `${dateStr}-${shortId}-${runTag}-回执.md`;
    const filePath = path.join(inboxDir, fileName);

    if (!opts.dryRun) {
      mkdirSync(inboxDir, { recursive: true });
      writeFileSync(filePath, md, "utf8");
      if (verdict.advanceCursor) {
        nextCursor[t.threadId] = { lastRunId: threadObj.latestRunId || t.latestRunId || "", updatedAt: threadObj.updatedAt || t.updatedAt || "" };
      } else if (verdict.isWaiting) {
        nextCursor[t.threadId] = { ...(cursor[t.threadId] ?? {}), lastWaitingRunId: threadObj.latestRunId || t.latestRunId || "" };
      }
    }
    written.push({ fileName, threadId: t.threadId, waiting: Boolean(verdict.isWaiting), dryRun: Boolean(opts.dryRun) });
  }

  if (!opts.dryRun && written.length > 0) saveCursorAtomic(statePath, nextCursor);
  return { status: "PASS", dryRun: Boolean(opts.dryRun), writtenCount: written.length, written, skippedCount: skipped.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runSync(parseArgs(process.argv.slice(2)))
    .then((res) => console.log(JSON.stringify(res, null, 2)))
    .catch((err) => { console.error(err instanceof Error ? err.message : String(err)); process.exit(1); });
}
