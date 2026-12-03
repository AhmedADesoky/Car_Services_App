/**
 * Export_Plate_Training.ts - consented pilot plate photos -> a folder the Kaggle / Colab notebook reads as KUWAIT_REAL_DIR:
 *
 *   <out>/images/<CODE>-<NUMBER>__<sample id>.jpg      the label (what the worker confirmed) is in the file name
 *   <out>/index.csv                                     image,key,station,ran_on,predicted
 *
 * Only stations whose consent is ON at export time are exported; photos that were never uploaded are skipped.
 * Exported rows get exported_at so the next run only adds new photos. Usage (from Backend/):
 *   npx ts-node Database/Scripts/Export_Plate_Training.ts <out folder> [--all]
 * Upload the folder as a PRIVATE Kaggle dataset / Colab Drive folder. Never commit it (plate photos are personal data).
 */
import 'dotenv/config';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { loadConfig } from '../../src/Common/Config/App_Config';
import { Storage_Service } from '../../src/Common/Storage/Storage_Service';
import { migrationConfig } from './Db_Env';

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error('usage: Export_Plate_Training.ts <out folder> [--all]');
  const all = process.argv.includes('--all');
  const storage = new Storage_Service(loadConfig());
  const db = new Client(migrationConfig());
  await db.connect();
  try {
    mkdirSync(join(out, 'images'), { recursive: true });
    const index = join(out, 'index.csv');
    if (!existsSync(index)) writeFileSync(index, 'image,key,station,ran_on,predicted\n');
    const { rows } = await db.query<{ id: string; tenant_id: string; plate_key: string; predicted: string | null; ran_on: string; storage_path: string; station_code: string }>(
      `SELECT s.id, s.tenant_id, s.plate_key, s.predicted, s.ran_on, s.storage_path, t.station_code
         FROM app.plate_training_samples s
         JOIN app.ai_consents c ON c.tenant_id = s.tenant_id AND c.plate_training
         JOIN app.tenants t ON t.id = s.tenant_id
        WHERE ($1 OR s.exported_at IS NULL) ORDER BY s.created_at`, [all]);
    let saved = 0; let missing = 0;
    for (const r of rows) {
      const url = await storage.signDownload(r.storage_path, 120);
      const res = url ? await fetch(url) : null;
      if (!res || !res.ok) { missing++; continue; }
      const name = `${r.plate_key}__${r.id}.jpg`;
      writeFileSync(join(out, 'images', name), Buffer.from(await res.arrayBuffer()));
      appendFileSync(index, `${name},${r.plate_key},${r.station_code},${r.ran_on},${r.predicted ?? ''}\n`);
      await db.query(`UPDATE app.plate_training_samples SET exported_at = now() WHERE id = $1`, [r.id]);
      saved++;
    }
    console.log(`exported ${saved} photos to ${out} (${missing} announced but never uploaded)`);
  } finally {
    await db.end();
  }
}

main().catch((error) => { console.error(error.message); process.exit(1); });
