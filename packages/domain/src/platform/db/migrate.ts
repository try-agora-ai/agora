export type ApplyMigrationsOptions = {
  databaseUrl: string;
  migrationsDir?: string;
};

export async function applyMigrations(_options: ApplyMigrationsOptions): Promise<{ applied: string[] }> {
  return { applied: [] };
}
