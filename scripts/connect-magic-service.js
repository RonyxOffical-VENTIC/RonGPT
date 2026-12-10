// Connects the Magic Service provider to an installed RonGPT database.
// Usage: MAGIC_SERVICE_API_KEY=mi_... node scripts/connect-magic-service.js
// (stop the server first if the database is SQLite and busy)
import { loadConfig, getMasterKey } from '../server/config.js';
import { decryptSecret } from '../server/lib/crypto.js';
import { createDatabase, setDb } from '../server/db/index.js';
import { runMigrations } from '../server/db/migrate.js';
import { connectMagicService } from '../server/ai/magic.js';

const key = process.env.MAGIC_SERVICE_API_KEY || process.argv[2];
const cfg = loadConfig();
if (!cfg) {
  console.error('RonGPT is not installed yet. Run the installer first.');
  process.exit(1);
}
if (!key) {
  console.error('Set MAGIC_SERVICE_API_KEY or pass the key as the first argument.');
  process.exit(1);
}
getMasterKey();
const dbCfg = { ...cfg.database };
if (dbCfg.password_enc) dbCfg.password = decryptSecret(dbCfg.password_enc);
const database = await createDatabase(dbCfg);
setDb(database);
await runMigrations(database, () => {});
const r = await connectMagicService(key);
console.log(`Magic Service connected: ${r.models} models.`);
process.exit(0);
