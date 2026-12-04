#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const usage = `Usage:
  node scripts/record-codex-task-run.mjs --transcript FILE --turn-id ID --dry-run
  node scripts/record-codex-task-run.mjs --transcript FILE --turn-id ID \\
    --server EXE --library DIR --task-path PATH --section-id ID --item-id ID`;

const counters = [
  "total_tokens",
  "input_tokens",
  "cached_input_tokens",
  "cache_write_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
];

function readCounters(usage) {
  if (!Number.isSafeInteger(usage.total_tokens)) {
    throw new Error("Missing or invalid cumulative total_tokens.");
  }
  const snapshot = {};
  for (const field of counters) {
    const value = usage[field];
    if (value == null) continue;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Invalid cumulative ${field}.`);
    }
    snapshot[field] = value;
  }
  return snapshot;
}

function usageDelta(before, after) {
  const delta = {};
  for (const field of counters) {
    if (before[field] === undefined || after[field] === undefined) continue;
    if (after[field] < before[field]) {
      throw new Error(`Cumulative ${field} decreased during the selected turn.`);
    }
    delta[field] = after[field] - before[field];
  }
  return delta;
}

async function readTurn(transcript, turnId) {
  const source = createReadStream(transcript, { encoding: "utf8" });
  const lines = createInterface({ input: source, crlfDelay: Infinity });
  let lineNumber = 0;
  let hasSessionHeader = false;
  let earlierTurn = false;
  let latestUsage;
  let selected;

  try {
    for await (const line of lines) {
      lineNumber += 1;
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        throw new Error(`Invalid journal JSON at line ${lineNumber}.`);
      }
      if (lineNumber === 1 && event?.type === "session_meta" && event.payload?.id) {
        hasSessionHeader = true;
      }

      const payload = event?.payload;
      if (event?.type === "turn_context") {
        if (selected && payload?.turn_id === turnId && typeof payload.model === "string") {
          selected.model = payload.model.trim() || undefined;
        }
        continue;
      }
      if (event?.type !== "event_msg" || !payload) continue;

      switch (payload.type) {
        case "task_started": {
          if (selected) throw new Error("A new turn started before the selected turn completed.");
          if (payload.turn_id === turnId) {
            const before = latestUsage ?? (!earlierTurn && hasSessionHeader
              ? Object.fromEntries(counters.map((field) => [field, 0]))
              : undefined);
            if (!before) throw new Error("Missing cumulative baseline before the selected turn.");
            selected = { before };
          } else {
            earlierTurn = true;
          }
          break;
        }
        case "token_count": {
          const usage = payload.info?.total_token_usage;
          if (usage == null) break;
          latestUsage = readCounters(usage);
          if (selected) selected.after = latestUsage;
          break;
        }
        case "turn_aborted":
        case "task_complete": {
          if (!selected) break;
          if (payload.type !== "task_complete" || payload.turn_id !== turnId) {
            throw new Error("The selected turn has no matching completion event.");
          }
          if (!selected.after) throw new Error("The selected turn has no token usage sample.");
          const duration = payload.duration_ms;
          return {
            ...usageDelta(selected.before, selected.after),
            ...(selected.model && { model: selected.model }),
            ...(Number.isSafeInteger(duration) && duration >= 0
              ? { duration_seconds: Math.round(duration / 1000) }
              : {}),
          };
        }
      }
    }
  } finally {
    lines.close();
    source.destroy();
  }
  throw new Error("No completed Codex turn found for the requested turn ID.");
}

async function record(server, library, request) {
  const child = spawn(server, ["mcp", "--library", library], {
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 15_000,
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();
  let processError;
  const onError = (error) => {
    processError = error;
    lines.close();
  };
  child.on("error", onError);
  child.stdin.on("error", onError);

  let id = 0;
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

  async function call(method, params) {
    const requestId = ++id;
    send({ id: requestId, method, params });
    for (;;) {
      const reply = await replies.next();
      if (reply.done) throw processError ?? new Error(`Selarite stopped or timed out during ${method}.`);
      const message = JSON.parse(reply.value);
      if (message.id !== requestId) continue;
      if (message.error) throw new Error(message.error.message);
      return message.result;
    }
  }

  async function callTool(name, args) {
    const response = await call("tools/call", { name, arguments: args });
    const content = response?.content?.find((part) => part.type === "text")?.text;
    if (response?.isError) throw new Error(content ?? `${name} failed.`);
    if (!content) throw new Error(`${name} returned no task document.`);
    const document = JSON.parse(content);
    if (document?.error) throw new Error(document.error);
    if (typeof document?.revision !== "string" || !document.revision) {
      throw new Error(`${name} returned no revision.`);
    }
    return document.revision;
  }

  try {
    await call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "selarite-codex-recorder", version: "1" },
    });
    send({ method: "notifications/initialized" });
    const revision = await callTool("read_task", { task_path: request.task_path });
    return await callTool("record_task_run", { ...request, expected_revision: revision });
  } finally {
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      transcript: { type: "string" },
      "turn-id": { type: "string" },
      server: { type: "string" },
      library: { type: "string" },
      "task-path": { type: "string" },
      "section-id": { type: "string" },
      "item-id": { type: "string" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }

  const turnId = values["turn-id"]?.trim();
  const required = values["dry-run"] ? [] : ["server", "library", "task-path", "section-id", "item-id"];
  if (!values.transcript || !turnId || required.some((name) => !values[name]?.trim())) {
    throw new Error(usage);
  }

  const request = {
    run_id: `codex-${turnId}`,
    ...(await readTurn(values.transcript, turnId)),
    task_path: values["task-path"],
    section_id: values["section-id"],
    item_id: values["item-id"],
  };
  if (values["dry-run"]) {
    console.log(JSON.stringify(request, null, 2));
    return;
  }

  const revision = await record(values.server, values.library, request);
  console.log(JSON.stringify({ ...request, revision }, null, 2));
}

try {
  await main();
} catch (error) {
  console.error(`Codex usage: ${error.message}`);
  process.exitCode = 1;
}
