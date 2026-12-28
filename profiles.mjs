export const skillLevels = ['beginner', 'intermediate', 'advanced'];

export async function initializeProfiles(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS golfer_profiles (
      account_id integer PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      city text NOT NULL,
      skill text NOT NULL CHECK (skill IN ('beginner', 'intermediate', 'advanced')),
      availability text NOT NULL,
      discoverable boolean NOT NULL DEFAULT false
    )
  `);
}

export async function getProfile(db, accountId) {
  const result = await db.query(
    'SELECT city, skill, availability, discoverable FROM golfer_profiles WHERE account_id = $1',
    [accountId]
  );
  return result.rows[0] ?? null;
}

export async function saveProfile(db, accountId, input) {
  if (typeof input?.city !== 'string' || typeof input.availability !== 'string' ||
      !skillLevels.includes(input.skill) || typeof input.discoverable !== 'boolean') return;
  const city = input.city.trim();
  const availability = input.availability.trim();
  if (!city || city.length > 80 || availability.length > 120 ||
      city.includes('\0') || availability.includes('\0')) return;

  const result = await db.query(`
    INSERT INTO golfer_profiles (account_id, city, skill, availability, discoverable)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (account_id) DO UPDATE SET
      city = EXCLUDED.city, skill = EXCLUDED.skill,
      availability = EXCLUDED.availability, discoverable = EXCLUDED.discoverable
    RETURNING city, skill, availability, discoverable
  `, [accountId, city, input.skill, availability, input.discoverable]);
  return result.rows[0];
}

export async function findGolfers(db, accountId, filters) {
  const { city = '', skill = '' } = filters;
  if (typeof city !== 'string' || city.length > 80 || city.includes('\0') ||
      (skill !== '' && !skillLevels.includes(skill))) return;
  const result = await db.query(`
    SELECT a.id, a.display_name AS "displayName", p.city, p.skill, p.availability
    FROM golfer_profiles p JOIN accounts a ON a.id = p.account_id
    WHERE p.discoverable AND p.account_id <> $1 AND contact_allowed(ARRAY[$1,p.account_id])
      AND ($2 = '' OR strpos(lower(p.city), lower($2)) > 0)
      AND ($3 = '' OR p.skill = $3)
    ORDER BY lower(p.city), lower(a.display_name), a.id
    LIMIT 50
  `, [accountId, city.trim(), skill]);
  return result.rows;
}
