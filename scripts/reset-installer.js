// Authorized installer reset. Requires filesystem access to the server, which
// is what makes it an authorized operation. By default the database and
// uploaded files are kept; pass --purge-sqlite to also delete a SQLite database.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { CONFIG_FILE, LOCK_FILE, SECRET_FILE, loadConfig, ROOT_DIR } from '../server/config.js';

const args = new Set(process.argv.slice(2));
const cfg = loadConfig();

if (!fs.existsSync(LOCK_FILE) && !fs.existsSync(CONFIG_FILE)) {
  console.log('RonGPT is not installed. Nothing to reset.');
  process.exit(0);
}

console.log('This will unlock the RonGPT installer by removing:');
console.log(`  ${LOCK_FILE}`);
console.log(`  ${CONFIG_FILE}`);
if (args.has('--purge-sqlite') && cfg?.database?.type === 'sqlite') console.log(`  SQLite database: ${cfg.database.file}`);
console.log('The encryption key is kept so stored provider keys remain readable if you reuse the same database.');

if (!args.has('--yes')) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Type RESET to continue: ');
  rl.close();
  if (answer.trim() !== 'RESET') {
    console.log('Aborted.');
    process.exit(1);
  }
}

fs.rmSync(LOCK_FILE, { force: true });
fs.rmSync(CONFIG_FILE, { force: true });
if (args.has('--purge-sqlite') && cfg?.database?.type === 'sqlite') {
  const file = path.isAbsolute(cfg.database.file) ? cfg.database.file : path.resolve(ROOT_DIR, cfg.database.file);
  for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
}
if (args.has('--new-secret')) fs.rmSync(SECRET_FILE, { force: true });
console.log('Installer unlocked. Restart the server to run the installer again.');
