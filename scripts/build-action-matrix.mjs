#!/usr/bin/env node
/**
 * Writes docs/references/mcp-action-matrix.md: which agent tools and actions the local daemon and a hosted server
 * offer, and what differs on the hosted one, rendered from the definitions in code
 * (packages/host/src/node/action-matrix.ts). packages/host/test/action-matrix.test.ts fails when the file is stale.
 *
 *   node scripts/build-action-matrix.mjs           write the file when it changed
 *   node scripts/build-action-matrix.mjs --check   exit 1 when the file is stale, write nothing
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTION_MATRIX_FILE, renderActionMatrix } from '../packages/host/src/node/action-matrix.ts';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const file = join(repo, ACTION_MATRIX_FILE);
const text = renderActionMatrix();
const current = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null;

if (process.argv.includes('--check')) {
  if (current !== text) {
    console.error(`${ACTION_MATRIX_FILE} is stale: run node scripts/build-action-matrix.mjs`);
    process.exit(1);
  }
  console.log(`${ACTION_MATRIX_FILE} is current`);
} else if (current === text) {
  console.log(`${ACTION_MATRIX_FILE} is current`);
} else {
  writeFileSync(file, text);
  console.log(`wrote ${ACTION_MATRIX_FILE}`);
}
