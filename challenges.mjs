// Participant-only, non-cash 2v2 scheduling.
import { initializeResults, eligibleResult, resultProjection } from './results.mjs';
const maxId = 2147483647;
const isId = (value) => Number.isInteger(value) && value > 0 && value <= maxId;
export const challengeFormats = ['scramble', 'best-ball', 'match-play', 'stroke-play'];

export async function initializeChallenges(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS duo_challenges (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      challenger_duo_id integer NOT NULL REFERENCES golf_duos(id) ON DELETE CASCADE,
      opponent_duo_id integer NOT NULL REFERENCES golf_duos(id) ON DELETE CASCADE,
      proposed_by integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      course text NOT NULL CHECK (char_length(course) BETWEEN 2 AND 100),
      city text NOT NULL CHECK (char_length(city) BETWEEN 2 AND 80),
      tee_time timestamptz NOT NULL,
      format text NOT NULL CHECK (format IN ('scramble', 'best-ball', 'match-play', 'stroke-play')),
      participants integer[] NOT NULL CHECK (cardinality(participants) = 4),
      confirmed_by integer[] NOT NULL,
      status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'confirmed', 'declined', 'cancelled')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (challenger_duo_id <> opponent_duo_id),
      CHECK (cardinality(confirmed_by) BETWEEN 1 AND 4),
      CHECK (confirmed_by <@ participants),
      CHECK (proposed_by = ANY(confirmed_by)),
      CHECK (status <> 'confirmed' OR cardinality(confirmed_by) = 4)
    )
  `);
  // Reciprocal proposals for the exact same two duos and tee time cannot both
  // be open. Different dates are allowed for rematches.
  await db.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS duo_challenges_open_slot
      ON duo_challenges (LEAST(challenger_duo_id, opponent_duo_id),
        GREATEST(challenger_duo_id, opponent_duo_id), tee_time)
      WHERE status IN ('pending', 'confirmed')
  `);
  await db.query('CREATE INDEX IF NOT EXISTS duo_challenges_challenger ON duo_challenges (challenger_duo_id)');
  await db.query('CREATE INDEX IF NOT EXISTS duo_challenges_opponent ON duo_challenges (opponent_duo_id)');
  await db.query('CREATE INDEX IF NOT EXISTS duo_challenges_participants ON duo_challenges USING GIN (participants)');
  await initializeResults(db);
}

const fields = 'id, status, cardinality(confirmed_by) AS "confirmationCount"';
const allowed = new Set(['challengerDuoId', 'opponentDuoId', 'course', 'city', 'teeTime', 'format']);

export async function proposeChallenge(db, accountId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !allowed.has(key))) {
    throw new TypeError('Send only team, location, tee time, and format details');
  }
  const { challengerDuoId, opponentDuoId, format } = input;
  const course = typeof input.course === 'string' ? input.course.trim() : '';
  const city = typeof input.city === 'string' ? input.city.trim() : '';
  const teeTime = typeof input.teeTime === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(input.teeTime)
    ? Date.parse(input.teeTime) : NaN;
  if (!isId(challengerDuoId) || !isId(opponentDuoId) || challengerDuoId === opponentDuoId ||
      !challengeFormats.includes(format) || course.length < 2 || course.length > 100 ||
      city.length < 2 || city.length > 80 || course.includes('\0') || city.includes('\0') ||
      !Number.isFinite(teeTime) || teeTime <= Date.now()) {
    throw new TypeError('Choose two different teams, a course, city, future tee time and format');
  }
  // Snapshot exactly four distinct golfers from two active teams, ensure the
  // proposer belongs to the challenging team, and respect both teams' opt-ins.
  // The proposal itself counts as the proposer's explicit confirmation.
  const { rows } = await db.query(`
    INSERT INTO duo_challenges
      (challenger_duo_id, opponent_duo_id, proposed_by, course, city, tee_time,
       format, participants, confirmed_by)
    SELECT a.id, b.id, $1, $4, $5, $6, $7,
      ARRAY[a.inviter_id, a.invitee_id, b.inviter_id, b.invitee_id], ARRAY[$1]::integer[]
    FROM golf_duos a
    JOIN golf_duos b ON b.id = $3
    JOIN golfer_profiles pa ON pa.account_id = a.inviter_id
    JOIN golfer_profiles pb ON pb.account_id = a.invitee_id
    JOIN golfer_profiles pc ON pc.account_id = b.inviter_id
    JOIN golfer_profiles pd ON pd.account_id = b.invitee_id
    WHERE a.id = $2 AND a.status = 'active' AND b.status = 'active'
      AND $1 IN (a.inviter_id, a.invitee_id)
      AND NOT (ARRAY[a.inviter_id, a.invitee_id] && ARRAY[b.inviter_id, b.invitee_id])
      AND pa.discoverable AND pb.discoverable AND pc.discoverable AND pd.discoverable
      AND contact_allowed(ARRAY[a.inviter_id,a.invitee_id,b.inviter_id,b.invitee_id])
      AND $6 > CURRENT_TIMESTAMP
    ON CONFLICT DO NOTHING
    RETURNING ${fields}
  `, [accountId, challengerDuoId, opponentDuoId, course, city, new Date(teeTime), format]);
  return rows[0];
}

export async function listMyChallenges(db, accountId) {
  const { rows } = await db.query(`
    SELECT c.id, c.course, c.city, c.tee_time AS "teeTime", c.format,
      a.id AS "challengerDuoId", a.name AS "challengerName",
      b.id AS "opponentDuoId", b.name AS "opponentName",
      CASE WHEN c.status IN ('pending', 'confirmed') AND (
        (a.status <> 'active' AND (a.ended_at IS NULL OR a.ended_at <= c.tee_time)) OR
        (b.status <> 'active' AND (b.ended_at IS NULL OR b.ended_at <= c.tee_time))
      ) THEN 'cancelled'
      WHEN c.status = 'pending' AND c.tee_time <= CURRENT_TIMESTAMP THEN 'expired'
      ELSE c.status END AS status,
      c.participants, c.confirmed_by AS "confirmedBy",
      NOT contact_allowed(c.participants) AS "contactRestricted",
      COALESCE((${eligibleResult}), FALSE) AS "canSubmitResult",
      ${resultProjection} AS result,
      ARRAY[p1.display_name, p2.display_name, p3.display_name, p4.display_name] AS names
    FROM duo_challenges c
    JOIN golf_duos a ON a.id = c.challenger_duo_id
    JOIN golf_duos b ON b.id = c.opponent_duo_id
    LEFT JOIN challenge_results r ON r.challenge_id = c.id
    LEFT JOIN accounts submitter ON submitter.id = r.submitted_by
    JOIN accounts p1 ON p1.id = a.inviter_id
    JOIN accounts p2 ON p2.id = a.invitee_id
    JOIN accounts p3 ON p3.id = b.inviter_id
    JOIN accounts p4 ON p4.id = b.invitee_id
    WHERE c.participants @> ARRAY[$1]::integer[]
    ORDER BY CASE WHEN c.status IN ('pending', 'confirmed') AND c.tee_time > CURRENT_TIMESTAMP
      THEN 0 ELSE 1 END,
      CASE WHEN c.status IN ('pending', 'confirmed') AND c.tee_time > CURRENT_TIMESTAMP THEN c.tee_time END ASC,
      c.tee_time DESC, c.id DESC
    LIMIT 100
  `, [accountId]);
  return rows.map(({ participants, confirmedBy, names, ...challenge }) => ({
    ...challenge,
    confirmationCount: confirmedBy.length,
    hasConfirmed: confirmedBy.includes(accountId),
    players: participants.map((id, i) => ({
      id, displayName: names[i],
      team: i < 2 ? 'challenger' : 'opponent',
      confirmed: confirmedBy.includes(id)
    }))
  }));
}

const transitions = {
  confirm: {
    set: "confirmed_by = array_append(c.confirmed_by, $2), status = CASE WHEN cardinality(c.confirmed_by) = 3 THEN 'confirmed' ELSE 'pending' END",
    where: "c.status = 'pending' AND NOT ($2 = ANY(c.confirmed_by)) AND contact_allowed(c.participants)"
  },
  decline: { set: "status = 'declined'", where: "c.status = 'pending' AND NOT ($2 = ANY(c.confirmed_by))" },
  cancel: { set: "status = 'cancelled'", where: "c.status IN ('pending', 'confirmed')" }
};

export async function actOnChallenge(db, accountId, challengeId, action) {
  if (!isId(challengeId) || typeof action !== 'string' || !Object.hasOwn(transitions, action)) {
    throw new TypeError('Invalid challenge or action');
  }
  const { set, where } = transitions[action];
  // The participant and current-state predicates are evaluated atomically on
  // the updated row; four distinct confirmations are necessary to schedule.
  const { rows } = await db.query(`
    UPDATE duo_challenges c SET ${set}
    FROM golf_duos a, golf_duos b
    WHERE c.id = $1 AND $2 = ANY(c.participants) AND c.tee_time > CURRENT_TIMESTAMP
      AND a.id = c.challenger_duo_id AND b.id = c.opponent_duo_id
      AND a.status = 'active' AND b.status = 'active' AND (${where})
    RETURNING c.id, c.status, cardinality(c.confirmed_by) AS "confirmationCount"
  `, [challengeId, accountId]);
  return rows[0];
}
