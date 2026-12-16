import { asc } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { TeacherViewSchema, type TeacherView } from '@sce/contracts';

import * as schema from '../../db/schema.js';

type Database = NodePgDatabase<typeof schema>;

/**
 * The seeded personas ordered by id ascending (§14, T44). Read-only: no insert,
 * update or delete path exists. Each row is parsed by TeacherViewSchema at this
 * read boundary so a corrupt register_by_age or extra key fails here rather
 * than reaching a client unchecked.
 */
export async function listTeachers(db: Database): Promise<TeacherView[]> {
  const rows = await db.select().from(schema.teachers).orderBy(asc(schema.teachers.id));

  return rows.map((row) =>
    TeacherViewSchema.parse({
      id: row.id,
      displayName: row.displayName,
      archetype: row.archetype,
      voiceId: row.voiceId,
      registerByAge: row.registerByAge,
      style: row.style,
      avatarRef: row.avatarRef,
    }),
  );
}
