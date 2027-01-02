#!/usr/bin/env node
/**
 * The slowest e2e tests of one or more runs, from the report the JSON
 * reporter of playwright.config.ts writes in CI (test-results/e2e-timings.json,
 * in the e2e-timings-* artifacts of every e2e job). A test that creeps up on
 * its timeout shows here before it times out.
 *
 *   node scripts/e2e_durations.js [--limit N | --warn-above PERCENT] <e2e-timings.json>...
 *
 * With --warn-above it prints no list, only a warning of GitHub Actions for
 * every attempt that took more than that share of its timeout.
 *
 * Each attempt of a test is listed with its project, since a test runs in
 * several and a retry is an attempt of its own. No dependencies, so it runs
 * on a downloaded artifact without `npm ci`.
 */
import { readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The parts of Playwright's JSON report read here
 * @typedef {{ duration: number; status: string; retry: number }} Result
 * @typedef {{ projectName: string; timeout: number; results: Result[] }} Test
 * @typedef {{ title: string; file: string; line: number; tests: Test[] }} Spec
 * @typedef {{ title: string; specs?: Spec[]; suites?: Suite[] }} Suite
 * @typedef {{ suites?: Suite[] }} Report
 */

/**
 * @typedef {object} Attempt
 * @property {number} duration In milliseconds
 * @property {number} timeout The test's budget, 0 for none
 * @property {string} status
 * @property {number} retry
 * @property {string} project
 * @property {string} title The describes and the test, joined
 * @property {string} where The spec file and line
 */

const USAGE =
  "usage: node scripts/e2e_durations.js [--limit N | --warn-above PERCENT] <file>...";

/**
 * Every attempt of every test under `suite`, with the titles of the
 * describes it sits in
 * @param {Suite} suite
 * @param {string[]} titles
 * @returns {Attempt[]}
 */
export function attempts(suite, titles) {
  // The file's own suite is titled with the file name, which `where` says
  const path =
    suite.title && !suite.title.endsWith(".ts")
      ? [...titles, suite.title]
      : titles;
  const own = (suite.specs ?? []).flatMap((spec) =>
    spec.tests.flatMap((test) =>
      test.results.map((result) => ({
        duration: result.duration,
        timeout: test.timeout,
        status: result.status,
        retry: result.retry,
        project: test.projectName,
        title: [...path, spec.title].join(" › "),
        where: `${basename(spec.file)}:${spec.line}`,
      })),
    ),
  );
  return [
    ...own,
    ...(suite.suites ?? []).flatMap((child) => attempts(child, path)),
  ];
}

/**
 * @param {number} ms
 * @returns {string}
 */
function seconds(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * The arguments: the files, how many attempts to list, and the share of its
 * timeout in percent above which to warn about an attempt instead; null
 * for --help
 * @param {string[]} args
 * @returns {{ files: string[]; limit: number; warnAbove?: number } | null}
 */
export function parseArgs(args) {
  const files = [];
  let limit = 20;
  let warnAbove;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--limit") {
      limit = Number(args[++i]);
      if (!Number.isInteger(limit) || limit < 1) throw new Error(USAGE);
    } else if (arg === "--warn-above") {
      warnAbove = Number(args[++i]);
      if (!(warnAbove > 0)) throw new Error(USAGE);
    } else if (arg === "-h" || arg === "--help") {
      return null;
    } else if (arg !== undefined) {
      files.push(arg);
    }
  }
  if (files.length === 0) throw new Error(USAGE);
  return warnAbove === undefined
    ? { files, limit }
    : { files, limit, warnAbove };
}

/**
 * Every attempt in the reports
 * @param {Report[]} reports
 * @returns {Attempt[]}
 */
function allAttempts(reports) {
  return reports.flatMap((report) =>
    (report.suites ?? []).flatMap((suite) => attempts(suite, [])),
  );
}

/**
 * The share of its timeout an attempt took, in percent, 0 without one
 * @param {Attempt} attempt
 * @returns {number}
 */
function share(attempt) {
  return attempt.timeout ? (attempt.duration / attempt.timeout) * 100 : 0;
}

/**
 * A warning of GitHub Actions for each attempt that took more than
 * `percent` of its timeout, the closest to it first
 * @param {Report[]} reports
 * @param {number} percent
 * @returns {string[]}
 */
export function timeoutWarnings(reports, percent) {
  return allAttempts(reports)
    .filter((attempt) => share(attempt) > percent)
    .sort((a, b) => share(b) - share(a))
    .map((attempt) => {
      // A line of its own each, in which GitHub reads % as an escape
      const text =
        `${attempt.where} took ${seconds(attempt.duration)} of its ` +
        `${seconds(attempt.timeout)}, ${Math.round(share(attempt))}% ` +
        `(${attempt.status}): [${attempt.project}] ${attempt.title}`;
      return `::warning title=A test close to its timeout::${text.replaceAll("%", "%25")}`;
    });
}

/**
 * The lines the script prints for the reports `files`: the `limit`
 * slowest attempts, then how many there were
 * @param {Report[]} reports
 * @param {number} limit
 * @returns {string[]}
 */
export function slowestAttempts(reports, limit) {
  const all = allAttempts(reports);
  const slowest = all.sort((a, b) => b.duration - a.duration).slice(0, limit);
  const lines = slowest.map((attempt) => {
    // How much of its budget the attempt took, where it had one
    const taken = attempt.timeout
      ? ` ${Math.round(share(attempt))}%`.padStart(5)
      : "     ";
    const retry = attempt.retry ? ` (retry ${attempt.retry})` : "";
    return `${seconds(attempt.duration).padStart(8)}${taken}  ${attempt.status.padEnd(9)} [${attempt.project}] ${attempt.where} ${attempt.title}${retry}`;
  });
  return [...lines, `${all.length} attempts in ${reports.length} file(s)`];
}

/**
 * What the script prints for its arguments
 * @param {string[]} argv
 * @returns {string[]}
 */
export function output(argv) {
  const args = parseArgs(argv);
  if (args === null) return [USAGE];
  /** @type {Report[]} */
  const reports = args.files.map((file) =>
    JSON.parse(readFileSync(file, "utf8")),
  );
  return args.warnAbove === undefined
    ? slowestAttempts(reports, args.limit)
    : timeoutWarnings(reports, args.warnAbove);
}

// Run as a script, not when a test imports it
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  try {
    for (const line of output(process.argv.slice(2))) console.log(line);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
