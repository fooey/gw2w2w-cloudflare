#!/usr/bin/env node
/**
 * Pretty-prints `cf observability tail` output, which is newline-delimited JSON.
 *
 * Used by the root tail scripts:
 *   cf observability tail --worker <name> | node scripts/tail-pretty.mjs
 *
 * Every event shares the same `$metadata` / `$workers` layout, in one of two kinds:
 *   - `cf-worker-event`: one summary per invocation (request, cron, Durable Object alarm) with
 *     its outcome and timings.
 *   - `cf-worker`: a console line. `console.log` sets no level; `console.info/warn/error` do.
 *
 * Events arrive out of order — a request's console lines usually land before its summary — so
 * each event prints as its own line, tagged with a short request ID to tie them together, rather
 * than being buffered and grouped. Lines that aren't JSON pass through unchanged.
 *
 * Colour follows `util.styleText`: off when stdout isn't a terminal or NO_COLOR is set, forced on
 * by FORCE_COLOR (which `concurrently` sets for the combined `pnpm tail`).
 */

import { createInterface } from 'node:readline';
import { styleText } from 'node:util';

const LEVEL_STYLES = { error: 'red', warn: 'yellow', info: 'cyan', debug: 'gray' };
const OUTCOME_STYLES = { canceled: 'yellow' }; // anything else that isn't `ok` is a failure

function formatTime(ms) {
  const date = new Date(ms);
  return `${date.toTimeString().slice(0, 8)}.${String(date.getMilliseconds()).padStart(3, '0')}`;
}

function statusStyle(status) {
  if (status >= 500) return 'red';
  if (status >= 400) return 'yellow';
  if (status >= 300) return 'cyan';
  return 'green';
}

function indentContinuation(text, indent) {
  return text.replaceAll('\n', `\n${' '.repeat(indent)}`);
}

function invocationSubject(metadata, workers) {
  switch (workers.eventType) {
    case 'fetch': {
      return metadata.message; // "GET https://host/path"
    }
    case 'scheduled': {
      return `cron ${metadata.message}`;
    }
    case 'alarm': {
      return `alarm ${workers.entrypoint ?? ''}`;
    }
    default: {
      return `${workers.eventType} ${metadata.message ?? ''}`;
    }
  }
}

function invocationResult(metadata, workers) {
  if (workers.outcome !== 'ok') return styleText(OUTCOME_STYLES[workers.outcome] ?? 'red', workers.outcome);
  if (metadata.statusCode === undefined) return styleText('green', 'ok');
  return styleText(statusStyle(metadata.statusCode), String(metadata.statusCode));
}

function formatInvocation(metadata, workers) {
  const subject = invocationSubject(metadata, workers);
  const result = invocationResult(metadata, workers);
  const timing = styleText('dim', `${workers.wallTimeMs}ms cpu ${workers.cpuTimeMs}ms`);
  return `${styleText('bold', subject.trim())} ${result} ${timing}`;
}

function formatConsole(metadata, prefixWidth) {
  const level = metadata.level ?? 'log';
  const label = level.padStart(5);
  const message = indentContinuation(metadata.message ?? '', prefixWidth + 6);
  // Errors repeat the stack in both fields; only print `error` when it adds something.
  const error =
    metadata.error !== undefined && metadata.error !== metadata.message
      ? `\n${' '.repeat(prefixWidth + 6)}${indentContinuation(metadata.error, prefixWidth + 6)}`
      : '';
  const style = LEVEL_STYLES[level];
  return `${style === undefined ? label : styleText(style, label)} ${message}${error}`;
}

function formatEvent(event) {
  const { $metadata: metadata = {}, $workers: workers = {} } = event;
  const prefix = `${formatTime(event.timestamp)} ${(metadata.requestId ?? '').slice(0, 6).padEnd(6)}`;
  const body =
    metadata.type === 'cf-worker-event' ? formatInvocation(metadata, workers) : formatConsole(metadata, prefix.length);
  const truncated = workers.truncated === true ? styleText('dim', ' (truncated)') : '';
  return `${styleText('dim', prefix)} ${body}${truncated}`;
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (line.trim() === '') continue;
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    console.info(line);
    continue;
  }
  console.info(formatEvent(event));
}
