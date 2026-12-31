import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import * as esbuild from "esbuild";
import {
  buildReceiptMarkdown,
  resolveSafeInboxDir,
  runSync,
  sanitizeReceiptText,
  sanitizeRunTag,
  shouldSyncThread,
} from "../scripts/t3-inbox-sync.mjs";

const root = resolve(process.cwd());
let tempDir;
let digestMod;

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "yj-t3-sync-test-"));
  const compiled = join(tempDir, "digest.mjs");
  await esbuild.build({
    entryPoints: [resolve(root, "src/core/shared/domain/cockpitDigest.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: compiled,
  });
  digestMod = await import(pathToFileURL(compiled).href);
});

after(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

test("sanitizeRunTag removes Windows-illegal colons and extracts ordinal cleanly", () => {
  assert.equal(sanitizeRunTag("run:thread:abc-123:ordinal:65"), "ord65");
  assert.equal(sanitizeRunTag("foo:bar/baz?"), "foo-bar-baz");
  assert.equal(sanitizeRunTag(""), "turn");
});

test("sanitizeReceiptText covers redactDigestSecrets patterns plus private keys, Basic, Cookie, and local paths", () => {
  const sample = [
    "Authorization: Bearer abcdefghijklmnop",
    "Basic dXNlcjpwYXNzMTIzNDU=",
    "Cookie: session=supersecretvalue123",
    "api_key=mysecretvalue12345",
    "key=AIzaSyTestFakeKeyValue1234567890",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
    "C:\\Users\\Alice\\secret\\file.txt",
    "D:/Work/Repo/notes.md",
  ].join("\n");
  const out = sanitizeReceiptText(sample, "C:\\Users\\Alice");
  assert.equal(out.includes("abcdefghijklmnop"), false);
  assert.equal(out.includes("dXNlcjpwYXNzMTIzNDU="), false);
  assert.equal(out.includes("supersecretvalue123"), false);
  assert.equal(out.includes("mysecretvalue12345"), false);
  assert.equal(out.includes("AIzaSyTestFakeKeyValue1234567890"), false);
  assert.equal(out.includes("MIIEowIBAAKCAQEA"), false);
  assert.equal(out.includes("C:\\Users\\Alice"), false);
  assert.equal(out.includes("D:/Work/Repo"), false);
  // Consistency with plugin's redactDigestSecrets
  assert.equal(digestMod.redactDigestSecrets("sk-proj-1234567890abcdef"), "[REDACTED]");
  assert.equal(sanitizeReceiptText("sk-proj-1234567890abcdef"), "[REDACTED]");
});

test("shouldSyncThread skips running, subagents, settled, and already-synced runs; keeps waiting without advancing cursor", () => {
  const base = {
    threadId: "t1",
    parentThreadId: null,
    settled: false,
    archived: false,
    status: "completed",
    latestRunId: "run:thread:t1:ordinal:5",
    updatedAt: "2026-12-22T10:00:00.000Z",
    waitingForInput: false,
    blockedOnThreadWait: false,
  };
  assert.deepEqual(shouldSyncThread({ ...base, status: "running" }, {}), { include: false, advanceCursor: false });
  assert.deepEqual(shouldSyncThread({ ...base, parentThreadId: "parent-1" }, {}), { include: false, advanceCursor: false });
  assert.deepEqual(shouldSyncThread({ ...base, settled: true }, {}), { include: false, advanceCursor: false });
  assert.deepEqual(shouldSyncThread({ ...base, archived: true }, {}), { include: false, advanceCursor: false });
  assert.deepEqual(shouldSyncThread(base, { t1: { lastRunId: base.latestRunId } }), { include: false, advanceCursor: false });
  assert.deepEqual(shouldSyncThread({ ...base, status: "running", waitingForInput: true }, {}), {
    include: true,
    advanceCursor: false,
    isWaiting: true,
  });
  assert.deepEqual(shouldSyncThread(base, {}), { include: true, advanceCursor: true, isWaiting: false });
});

test("runSync writes Windows-safe receipts, honors dry-run, deduplicates runs, and validates vault boundary", async () => {
  const vault = join(tempDir, "vault");
  const statePath = join(tempDir, "cursor.json");
  const fakeThread = {
    threadId: "39aadcb9-b01e-4df0-9041-3497ca037bb5",
    title: "验收示例",
    link: "https://app.t3.codes/threads/env/39aadcb9",
    status: "completed",
    latestRunId: "run:thread:39aadcb9:ordinal:65",
    parentThreadId: null,
    settled: false,
    archived: false,
    waitingForInput: false,
    blockedOnThreadWait: false,
    updatedAt: "2026-12-22T12:00:00.000Z",
  };
  const mockCli = async (_bin, args) => {
    if (args[1] === "list") return [fakeThread];
    return {
      thread: fakeThread,
      messages: [{ role: "assistant", runId: fakeThread.latestRunId, text: "已确认保留 sk-proj-1234567890abcdef 测试脱敏。" }],
      error: null,
    };
  };

  // Dry-run must write neither receipt nor cursor
  const dry = await runSync({ project: "P", vault, projectLabel: "示例项目", state: statePath, limit: 5, messages: 4, dryRun: true }, mockCli);
  assert.equal(dry.writtenCount, 1);
  assert.equal(existsSync(statePath), false);
  assert.equal(existsSync(resolveSafeInboxDir(vault)), false);

  // Real write produces Windows-safe filename and redacted content
  const real = await runSync({ project: "P", vault, projectLabel: "示例项目", state: statePath, limit: 5, messages: 4, dryRun: false }, mockCli);
  assert.equal(real.writtenCount, 1);
  const files = readdirSync(resolveSafeInboxDir(vault));
  assert.equal(files.length, 1);
  assert.equal(files[0].includes(":"), false);
  assert.ok(files[0].includes("ord65"));
  const body = readFileSync(path.join(resolveSafeInboxDir(vault), files[0]), "utf8");
  assert.equal(body.includes("sk-proj-1234567890abcdef"), false);
  assert.ok(body.includes("- 类别：待审"));

  // Second run skips already-synced runId
  const second = await runSync({ project: "P", vault, projectLabel: "示例项目", state: statePath, limit: 5, messages: 4, dryRun: false }, mockCli);
  assert.equal(second.writtenCount, 0);

  // Pure receipt format check
  const sampleMd = buildReceiptMarkdown({ projectLabel: "示例", thread: fakeThread, messages: [{ role: "user", text: "确认采用方案 A。" }] });
  assert.ok(sampleMd.includes("- 类别：待审"));
});
