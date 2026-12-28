const maxId = 2147483647;
const isId = (value) => Number.isInteger(value) && value > 0 && value <= maxId;

export async function initializeDuos(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS golf_duos (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      inviter_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      invitee_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 60),
      status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'active', 'declined', 'withdrawn', 'ended')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ended_at timestamptz,
      CHECK (inviter_id <> invitee_id)
    )
  `);
  // Add the end timestamp for instances that already have the first duo schema.
  await db.query('ALTER TABLE golf_duos ADD COLUMN IF NOT EXISTS ended_at timestamptz');
  // Prevent duplicate or reciprocal open invitations for the same pair,
  // including concurrent requests. A golfer may play on multiple distinct duos.
  await db.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS golf_duos_open_pair
      ON golf_duos (LEAST(inviter_id, invitee_id), GREATEST(inviter_id, invitee_id))
      WHERE status IN ('pending', 'active')
  `);
  await db.query('CREATE INDEX IF NOT EXISTS golf_duos_inviter ON golf_duos (inviter_id)');
  await db.query('CREATE INDEX IF NOT EXISTS golf_duos_invitee ON golf_duos (invitee_id)');
}

export async function inviteDuo(db, accountId, input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  const inviteeId = input?.inviteeId;
  if (!isId(inviteeId) || inviteeId === accountId ||
      name.length < 2 || name.length > 60 || name.includes('\0')) {
    throw new TypeError('Choose a different golfer and a team name of 2–60 characters');
  }
  // Only explicitly discoverable golfers are eligible for new invitations.
  const { rows } = await db.query(`
    INSERT INTO golf_duos (inviter_id, invitee_id, name)
    SELECT $1, $2, $3
    WHERE EXISTS (
      SELECT 1 FROM golfer_profiles WHERE account_id = $2 AND discoverable AND contact_allowed(ARRAY[$1,$2])
    )
    ON CONFLICT DO NOTHING
    RETURNING id, name, status
  `, [accountId, inviteeId, name]);
  return rows[0];
}

export async function listMyDuos(db, accountId) {
  const { rows } = await db.query(`
    SELECT d.id, d.name, d.status, d.inviter_id = $1 AS "invitedByMe",
      CASE WHEN d.inviter_id = $1 THEN d.invitee_id ELSE d.inviter_id END AS "partnerId",
      NOT contact_allowed(ARRAY[d.inviter_id,d.invitee_id]) AS "contactRestricted",
      CASE WHEN d.inviter_id = $1 THEN invitee.display_name
        ELSE inviter.display_name END AS "partnerName"
    FROM golf_duos d
    JOIN accounts inviter ON inviter.id = d.inviter_id
    JOIN accounts invitee ON invitee.id = d.invitee_id
    WHERE $1 IN (d.inviter_id, d.invitee_id)
    ORDER BY CASE WHEN d.status IN ('pending', 'active') THEN 0 ELSE 1 END,
      d.created_at DESC, d.id DESC
    LIMIT 100
  `, [accountId]);
  return rows;
}

const transitions = {
  accept: ["active", "status = 'pending' AND invitee_id = $2 AND contact_allowed(ARRAY[inviter_id,invitee_id])"],
  decline: ["declined", "status = 'pending' AND invitee_id = $2"],
  withdraw: ["withdrawn", "status = 'pending' AND inviter_id = $2"],
  end: ["ended", "status = 'active' AND $2 IN (inviter_id, invitee_id)"]
};

export async function changeDuo(db, accountId, duoId, action) {
  if (!isId(duoId) || typeof action !== 'string' || !Object.hasOwn(transitions, action)) {
    throw new TypeError('Invalid duo or action');
  }
  const [status, condition] = transitions[action];
  // Authorize the actor and compare the current status in the same update.
  // Only the intended recipient can accept or decline a pending invitation.
  const { rows } = await db.query(`
    UPDATE golf_duos SET status = $3,
      ended_at = CASE WHEN $3 = 'ended' THEN CURRENT_TIMESTAMP ELSE ended_at END
    WHERE id = $1 AND ${condition}
    RETURNING id, name, status
  `, [duoId, accountId, status]);
  return rows[0];
}

export async function findDuos(db, accountId, filters) {
  const city = filters.city ?? '';
  if (typeof city !== 'string' || city.length > 80 || city.includes('\0')) {
    throw new TypeError('Invalid duo search city');
  }
  const { rows } = await db.query(`
    SELECT d.id, d.name,
      a.display_name AS "firstName", pa.city AS "firstCity", pa.skill AS "firstSkill",
      b.display_name AS "secondName", pb.city AS "secondCity", pb.skill AS "secondSkill"
    FROM golf_duos d
    JOIN accounts a ON a.id = d.inviter_id
    JOIN accounts b ON b.id = d.invitee_id
    JOIN golfer_profiles pa ON pa.account_id = a.id
    JOIN golfer_profiles pb ON pb.account_id = b.id
    WHERE d.status = 'active' AND pa.discoverable AND pb.discoverable
      AND contact_allowed(ARRAY[$1,d.inviter_id,d.invitee_id])
      AND $1 NOT IN (d.inviter_id, d.invitee_id)
      AND ($2 = '' OR strpos(lower(pa.city), lower($2)) > 0
        OR strpos(lower(pb.city), lower($2)) > 0)
    ORDER BY lower(d.name), d.id
    LIMIT 50
  `, [accountId, city.trim()]);
  return rows;
}
