import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { memberships, organizations } from "../db/schema.js";

// Plans are stored on organizations (billing upgrades the organization the user belongs to).
// A user is Pro if any organization they belong to is on the pro plan.
export async function isProUser(userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: organizations.id })
    .from(memberships)
    .innerJoin(organizations, eq(memberships.organizationId, organizations.id))
    .where(and(eq(memberships.userId, userId), eq(organizations.plan, "pro")))
    .limit(1);
  return rows.length > 0;
}
