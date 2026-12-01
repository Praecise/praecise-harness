/**
 * What an app reads from the platform it runs on. Nothing here changes how it runs
 * anywhere else: every value is an environment variable that is simply absent.
 *
 *   PRAECISE_PLATFORM          `cloud` when Praecise Cloud hosts the app.
 *   PRAECISE_STATE_DIR         a directory that outlives a release: runs, threads, blobs, cursors.
 *   DATABASE_URL               the project's database; a store with no address of its own uses it.
 *   PRAECISE_SILO, _TOKEN      the silo code mode runs in (already read, see "Code mode").
 *   PRAECISE_PLATFORM_SECRET   the secret the platform signs its requests with.
 */
export interface Platform {
  cloud: boolean;
  stateDir?: string;
  databaseUrl?: string;
  secret?: string;
}

export function platformOf(env: Record<string, string | undefined> = process.env): Platform {
  const cloud = env.PRAECISE_PLATFORM?.trim().toLowerCase() === "cloud";
  if (!cloud) return { cloud: false };
  const pick = (k: string) => env[k]?.trim() || undefined;
  return { cloud, stateDir: pick("PRAECISE_STATE_DIR"), databaseUrl: pick("DATABASE_URL"), secret: pick("PRAECISE_PLATFORM_SECRET") };
}
