import { createClerkClient } from "@clerk/backend";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";

// The users table row is normally created by the Clerk webhook. If that row is missing
// (for example the webhook was never set up), create it from Clerk the first time the
// user needs it, so features that look up the row work.
const knownIds = new Map<string, string>();

export async function ensureUserRow(clerkId: string): Promise<string | null> {
  const cached = knownIds.get(clerkId);
  if (cached) return cached;

  const existing = await db.select({ id: users.id }).from(users).where(eq(users.clerkId, clerkId)).limit(1);
  if (existing[0]) {
    knownIds.set(clerkId, existing[0].id);
    return existing[0].id;
  }

  if (!process.env.CLERK_SECRET_KEY) return null;
  const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
  const clerkUser = await clerk.users.getUser(clerkId);
  const email = clerkUser.primaryEmailAddress?.emailAddress || `${clerkId}@unknown.invalid`;
  const displayName = [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ") || null;

  const [row] = await db
    .insert(users)
    .values({ clerkId, email, displayName })
    .onConflictDoNothing({ target: users.clerkId })
    .returning({ id: users.id });
  const id = row?.id ?? (await db.select({ id: users.id }).from(users).where(eq(users.clerkId, clerkId)).limit(1))[0]?.id;
  if (id) knownIds.set(clerkId, id);
  return id ?? null;
}

// Same shape the routes already expect from a select on users: [] when there is no signed-in user.
export async function userRowsFor(clerkId: string): Promise<{ id: string }[]> {
  if (!clerkId || clerkId === "anonymous") return [];
  const id = await ensureUserRow(clerkId);
  return id ? [{ id }] : [];
}
