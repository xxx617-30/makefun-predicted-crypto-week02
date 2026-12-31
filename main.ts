// Sandbox entrypoint for predicted-crypto-week-02 (program/v1, Node 22).
// The grader runs `node /bot/main.ts` offline with no secrets; the only job
// here is to copy the bind-by-receipt file to the output directory.
// Live trading happens outside the sandbox (see src/bot.ts).
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const botDir = process.env.MAKEFUN_BOT_DIR ?? here;
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const source = join(botDir, 'PREDICTED.json');
let payload: string;
try {
  payload = readFileSync(source, 'utf8');
  JSON.parse(payload); // fail loudly on a corrupt bind file, never copy junk
} catch (err) {
  console.error(`PREDICTED.json unreadable at ${source}: ${(err as Error).message}`);
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });
const dest = join(outputDir, 'PREDICTED.json');
// Write fresh content (not copyFileSync) so the output is writable/readable
// (0644) even though the repo mount is read-only 0444 in the grader.
writeFileSync(dest, payload, { encoding: 'utf8', mode: 0o644 });
chmodSync(dest, 0o644);
console.log(`copied PREDICTED.json -> ${dest}`);
