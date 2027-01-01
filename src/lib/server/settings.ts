import { eq } from 'drizzle-orm';
import { db } from './db/client';
import { setting } from './db/schema';

/** A site setting, or undefined when it has never been set. */
export async function getSetting<T>(key: string): Promise<T | undefined> {
	const [row] = await db.select({ value: setting.value }).from(setting).where(eq(setting.key, key));
	return row?.value as T | undefined;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
	await db
		.insert(setting)
		.values({ key, value })
		.onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
}
