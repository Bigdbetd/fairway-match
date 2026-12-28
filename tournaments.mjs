// One row owns the entire recruitment lifecycle. Conditional row updates serialize
// competing approvals, withdrawals and departures without overfilling a team.
import { skillLevels } from './profiles.mjs';
export const tournamentFormats = ['scramble', 'best-ball', 'stroke-play', 'match-play', 'other'];
const isId = v => Number.isInteger(v) && v > 0 && v <= 2147483647;
const isText = (v,min,max) => typeof v === 'string' && v.trim().length >= min &&
  v.trim().length <= max && !v.includes('\0');

export async function initializeTournaments(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS tournament_openings (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      owner_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      title text NOT NULL,
      course text NOT NULL,
      city text NOT NULL,
      event_time timestamptz NOT NULL,
      format text NOT NULL CHECK (format IN ('scramble','best-ball','stroke-play','match-play','other')),
      preferred_skill text NOT NULL CHECK (preferred_skill IN ('any','beginner','intermediate','advanced')),
      capacity integer NOT NULL CHECK (capacity BETWEEN 2 AND 4),
      notes text NOT NULL,
      pending_ids integer[] NOT NULL DEFAULT '{}',
      member_ids integer[] NOT NULL DEFAULT '{}',
      closed_ids integer[] NOT NULL DEFAULT '{}',
      cancelled boolean NOT NULL DEFAULT FALSE,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (cardinality(member_ids) < capacity),
      CHECK (cardinality(pending_ids) <= 50),
      CHECK (NOT (pending_ids && member_ids) AND NOT (closed_ids && pending_ids)
        AND NOT (closed_ids && member_ids)),
      CHECK (NOT owner_id = ANY(pending_ids || member_ids || closed_ids))
    )
  `);
  await db.query('CREATE INDEX IF NOT EXISTS tournament_openings_event ON tournament_openings (event_time, id) WHERE NOT cancelled');
  await db.query('CREATE INDEX IF NOT EXISTS tournament_openings_owner ON tournament_openings (owner_id, event_time)');
}

const details = `
  t.id, t.title, t.course, t.city, t.event_time AS "eventTime",
  t.format, t.preferred_skill AS "preferredSkill", t.capacity, t.notes,
  a.display_name AS "hostName", t.owner_id AS "hostId", cardinality(t.member_ids) + 1 AS "playerCount",
  CASE WHEN t.cancelled THEN 'cancelled' WHEN t.event_time <= CURRENT_TIMESTAMP THEN 'past'
       WHEN cardinality(t.member_ids) + 1 >= t.capacity THEN 'full' ELSE 'open' END AS status
`;
const active = 'NOT t.cancelled AND t.event_time > CURRENT_TIMESTAMP';
const viewMine = `
  ${details},
  NOT contact_allowed(ARRAY[$1,t.owner_id]||t.member_ids) AS "contactRestricted",
  CASE WHEN t.owner_id = $1 THEN 'host' WHEN $1 = ANY(t.member_ids) THEN 'member'
       WHEN $1 = ANY(t.pending_ids) THEN 'pending' ELSE 'closed' END AS role,
  CASE WHEN t.owner_id = $1 THEN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', x.id, 'displayName', x.display_name,
      'skill', CASE WHEN p.discoverable THEN p.skill ELSE NULL END,
      'contactRestricted', NOT contact_allowed(ARRAY[t.owner_id,x.id]||t.member_ids)) ORDER BY x.id)
    FROM accounts x LEFT JOIN golfer_profiles p ON p.account_id = x.id
    WHERE x.id = ANY(t.pending_ids)), '[]'::jsonb) ELSE '[]'::jsonb END AS applicants,
  CASE WHEN t.owner_id = $1 OR $1 = ANY(t.member_ids) THEN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', x.id, 'displayName', x.display_name) ORDER BY x.id)
    FROM accounts x WHERE x.id = ANY(t.member_ids)), '[]'::jsonb) ELSE '[]'::jsonb END AS members
`;

export async function listMyTournaments(db, accountId) {
  const { rows } = await db.query(`SELECT ${viewMine}
    FROM tournament_openings t JOIN accounts a ON a.id = t.owner_id
    WHERE t.owner_id = $1 OR $1 = ANY(t.pending_ids || t.member_ids || t.closed_ids)
    ORDER BY (NOT t.cancelled AND t.event_time > CURRENT_TIMESTAMP) DESC, t.event_time, t.id LIMIT 100
  `, [accountId]);
  return rows;
}

export async function discoverTournaments(db, accountId, filters) {
  const { city = '', format = '', skill = '' } = filters;
  if (!isText(city,0,80) || (format !== '' && !tournamentFormats.includes(format)) ||
      (skill !== '' && !['any', ...skillLevels].includes(skill))) throw new TypeError('Invalid tournament search filters');
  const { rows } = await db.query(`SELECT ${details}
    FROM tournament_openings t JOIN accounts a ON a.id = t.owner_id
    WHERE ${active} AND cardinality(t.member_ids) + 1 < t.capacity
      AND cardinality(t.pending_ids) < 50 AND cardinality(t.pending_ids || t.closed_ids) < 200
      AND t.owner_id <> $1 AND NOT $1 = ANY(t.pending_ids || t.member_ids || t.closed_ids)
      AND contact_allowed(ARRAY[$1,t.owner_id]||t.member_ids)
      AND ($2 = '' OR strpos(lower(t.city),lower($2)) > 0)
      AND ($3 = '' OR t.format = $3)
      AND ($4 = '' OR t.preferred_skill = $4 OR t.preferred_skill = 'any')
    ORDER BY t.event_time, t.id LIMIT 50
  `, [accountId,city.trim(),format,skill]);
  return rows;
}

export async function createTournament(db, accountId, input) {
  const keys = ['title','course','city','eventTime','format','preferredSkill','capacity','notes'];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !keys.includes(k)) ||
      !isText(input.title,2,100) || !isText(input.course,2,100) || !isText(input.city,2,80) ||
      !isText(input.notes,0,500) || !tournamentFormats.includes(input.format) ||
      !['any', ...skillLevels].includes(input.preferredSkill) || !Number.isInteger(input.capacity) ||
      input.capacity < 2 || input.capacity > 4 || typeof input.eventTime !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(input.eventTime) ||
      !Number.isFinite(Date.parse(input.eventTime)) || Date.parse(input.eventTime) <= Date.now()) {
    throw new TypeError('Enter a tournament, course, city, future time, format, skill preference and 2–4 total players');
  }
  const time = new Date(input.eventTime);
  if (time.toISOString().slice(0,19) !== input.eventTime.slice(0,19)) throw new TypeError('Invalid event date');
  const { rows } = await db.query(`INSERT INTO tournament_openings
    (owner_id,title,course,city,event_time,format,preferred_skill,capacity,notes)
    SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 WHERE $5::timestamptz > CURRENT_TIMESTAMP RETURNING id`,
    [accountId,input.title.trim(),input.course.trim(),input.city.trim(),time.toISOString(),
      input.format,input.preferredSkill,input.capacity,input.notes.trim()]);
  return rows[0] ?? null;
}

// Each transition checks the current row, including capacity and membership.
// PostgreSQL rechecks these predicates after a concurrent row update.
export async function actOnTournament(db, accountId, id, input) {
  const action = input?.action;
  if (!isId(id) || !input || Array.isArray(input) ||
      Object.keys(input).some(k => !['action','applicantId'].includes(k)) ||
      !['request','withdraw','accept','decline','leave','cancel'].includes(action)) {
    throw new TypeError('Invalid tournament action');
  }
  const hostAction = action === 'accept' || action === 'decline';
  if ((hostAction && !isId(input.applicantId)) || (!hostAction && input.applicantId !== undefined)) {
    throw new TypeError('Invalid applicant');
  }
  const target = hostAction ? input.applicantId : accountId;
  const openSeat = 'cardinality(t.member_ids) + 1 < t.capacity';
  const pending = '$3 = ANY(t.pending_ids)';
  const host = 't.owner_id = $2';
  const operations = {
    request: ["pending_ids = array_append(t.pending_ids,$3)", `NOT (${host}) AND NOT $3 = ANY(t.pending_ids || t.member_ids || t.closed_ids)
      AND ${openSeat} AND contact_allowed(ARRAY[$3,t.owner_id]||t.member_ids) AND cardinality(t.pending_ids) < 50 AND cardinality(t.pending_ids || t.closed_ids) < 200`],
    withdraw: ["pending_ids = array_remove(t.pending_ids,$3), closed_ids = array_append(t.closed_ids,$3)", pending],
    accept: ["pending_ids = array_remove(t.pending_ids,$3), member_ids = array_append(t.member_ids,$3)",
      `${host} AND ${pending} AND ${openSeat} AND contact_allowed(ARRAY[$3,t.owner_id]||t.member_ids)`],
    decline: ["pending_ids = array_remove(t.pending_ids,$3), closed_ids = array_append(t.closed_ids,$3)", `${host} AND ${pending}`],
    leave: ["member_ids = array_remove(t.member_ids,$3), closed_ids = array_append(t.closed_ids,$3)", '$3 = ANY(t.member_ids)'],
    cancel: ['cancelled = TRUE', `${host} AND $3 = $2`]
  };
  const [set, condition] = operations[action];
  const { rows } = await db.query(`UPDATE tournament_openings t SET ${set}
    WHERE t.id = $1 AND ${active} AND ${condition} AND ($2::integer > 0) RETURNING t.id`,
    [id,accountId,target]);
  return rows[0] ?? null;
}
