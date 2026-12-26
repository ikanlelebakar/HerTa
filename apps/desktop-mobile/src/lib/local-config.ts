/**
 * Device-local config blobs (secrets, caches, UI preferences) live in
 * db.localConfig. They never emit crdt_oplog entries.
 */
import type { HerTaDatabase } from "@herta/database-sync";

export async function readLocalConfig<T>(db: HerTaDatabase, key: string): Promise<T | null> {
  const row = await db.localConfig.get(key);
  if (!row) return null;
  try {
    return JSON.parse(row.valueJson) as T;
  } catch {
    return null;
  }
}

export async function writeLocalConfig(db: HerTaDatabase, key: string, value: unknown): Promise<void> {
  await db.localConfig.upsert({
    key,
    valueJson: JSON.stringify(value),
    updatedAt: new Date().toISOString(),
  });
}
