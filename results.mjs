// Non-cash, participant-confirmed 2v2 scores and derived records.
// A result is immutable after all four golfers confirm the same revision.
const isId = n => Number.isInteger(n) && n >= 1 && n <= 2147483647;
const reasons = ['score-mismatch','not-played','wrong-format','other'];

export async function initializeResults(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS challenge_results (
      challenge_id integer PRIMARY KEY REFERENCES duo_challenges(id) ON DELETE CASCADE,
      revision integer NOT NULL CHECK (revision > 0),
      holes integer NOT NULL CHECK (holes IN (9,18)),
      challenger_score integer NOT NULL CHECK (challenger_score BETWEEN 0 AND 500),
      opponent_score integer NOT NULL CHECK (opponent_score BETWEEN 0 AND 500),
      score_kind text NOT NULL CHECK (score_kind IN ('strokes','holes-won')),
      submitted_by integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      approved_by integer[] NOT NULL CHECK (cardinality(approved_by) BETWEEN 1 AND 4),
      status text NOT NULL CHECK (status IN ('pending','disputed','verified')),
      dispute_reason text CHECK (dispute_reason IN ('score-mismatch','not-played','wrong-format','other')),
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      verified_at timestamptz,
      CHECK (submitted_by = ANY(approved_by)),
      CHECK ((status = 'verified') = (cardinality(approved_by) = 4)),
      CHECK ((status = 'verified') = (verified_at IS NOT NULL)),
      CHECK ((status = 'disputed') = (dispute_reason IS NOT NULL)),
      CHECK ((score_kind = 'strokes' AND challenger_score >= holes AND opponent_score >= holes)
        OR (score_kind = 'holes-won' AND challenger_score + opponent_score <= holes))
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS challenge_result_events (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      challenge_id integer NOT NULL REFERENCES challenge_results(challenge_id) ON DELETE CASCADE,
      actor_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      action text NOT NULL CHECK (action IN ('submit','confirm','dispute')),
      snapshot jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await db.query('CREATE INDEX IF NOT EXISTS result_events_challenge ON challenge_result_events (challenge_id, id)');
  await db.query("CREATE INDEX IF NOT EXISTS results_verified ON challenge_results (challenge_id) WHERE status = 'verified'");
}

// A team that ended after tee time can retain and verify its past results.
// All four golfers must have scheduled the match before it started.
export const eligibleResult = `c.status = 'confirmed' AND c.tee_time <= CURRENT_TIMESTAMP
  AND (a.status = 'active' OR a.ended_at > c.tee_time)
  AND (b.status = 'active' OR b.ended_at > c.tee_time)`;

export const resultProjection = `CASE WHEN r.challenge_id IS NULL THEN NULL ELSE jsonb_build_object(
  'revision', r.revision, 'holes', r.holes, 'challengerScore', r.challenger_score,
  'opponentScore', r.opponent_score, 'scoreKind', r.score_kind, 'status', r.status,
  'submittedBy', submitter.display_name, 'disputeReason', r.dispute_reason,
  'approvalCount', cardinality(r.approved_by), 'hasApproved', $1 = ANY(r.approved_by),
  'verifiedAt', r.verified_at,
  'winner', CASE WHEN r.challenger_score = r.opponent_score THEN 'tie'
    WHEN (r.score_kind = 'strokes' AND r.challenger_score < r.opponent_score)
      OR (r.score_kind = 'holes-won' AND r.challenger_score > r.opponent_score)
      THEN 'challenger' ELSE 'opponent' END
) END`;

function objectWith(input, keys) {
  return input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).every(key => keys.includes(key));
}

async function recordEvent(db, sql, params, action, actorParameter) {
  const {rows} = await db.query(`
    WITH changed AS (${sql}), logged AS (
      INSERT INTO challenge_result_events (challenge_id, actor_id, action, snapshot)
      SELECT challenge_id, ${actorParameter}, '${action}', to_jsonb(changed) FROM changed
      RETURNING challenge_id
    )
    SELECT changed.challenge_id AS id, changed.revision, changed.status,
      cardinality(changed.approved_by) AS "approvalCount"
    FROM changed JOIN logged USING (challenge_id)
  `, params);
  return rows[0] ?? null;
}

export async function submitResult(db, accountId, challengeId, input) {
  const keys = ['holes','challengerScore','opponentScore','expectedRevision'];
  if (!isId(challengeId) || !objectWith(input,keys) || ![9,18].includes(input.holes) ||
      !Number.isInteger(input.expectedRevision) || input.expectedRevision < 0 || input.expectedRevision >= 2147483647 ||
      ![input.challengerScore,input.opponentScore].every(n => Number.isInteger(n) && n >= 0 && n <= 500)) {
    throw new TypeError('Enter two valid whole-number team scores, 9 or 18 holes, and the current result revision');
  }
  // The scoring convention is determined by the scheduled match, not the client.
  // Invalid scores (e.g. 19 holes won in an 18-hole match) are rejected.
  const { rows } = await db.query(`SELECT c.format FROM duo_challenges c
    JOIN golf_duos a ON a.id = c.challenger_duo_id JOIN golf_duos b ON b.id = c.opponent_duo_id
    WHERE c.id = $1 AND $2 = ANY(c.participants) AND ${eligibleResult}`, [challengeId, accountId]);
  if (!rows.length) return null;
  const kind = rows[0].format === 'match-play' ? 'holes-won' : 'strokes';
  if (kind === 'holes-won' ? input.challengerScore + input.opponentScore > input.holes :
      Math.min(input.challengerScore,input.opponentScore) < input.holes) {
    throw new TypeError(kind === 'holes-won' ? 'Combined holes won cannot exceed the round length' :
      'Each gross team stroke total must be at least the number of holes played');
  }
  return recordEvent(db,`
    INSERT INTO challenge_results (challenge_id, revision, holes, challenger_score, opponent_score,
      score_kind, submitted_by, approved_by, status)
    SELECT c.id, $6::integer + 1, $3, $4, $5, $7, $2, ARRAY[$2]::integer[], 'pending'
    FROM duo_challenges c
    JOIN golf_duos a ON a.id = c.challenger_duo_id JOIN golf_duos b ON b.id = c.opponent_duo_id
    WHERE c.id = $1 AND $2 = ANY(c.participants) AND ${eligibleResult}
      AND ($6 = 0 OR EXISTS (SELECT 1 FROM challenge_results old
        WHERE old.challenge_id = c.id AND old.revision = $6 AND old.status = 'disputed'))
    ON CONFLICT (challenge_id) DO UPDATE SET revision = EXCLUDED.revision, holes = EXCLUDED.holes,
      challenger_score = EXCLUDED.challenger_score, opponent_score = EXCLUDED.opponent_score,
      score_kind = EXCLUDED.score_kind, submitted_by = EXCLUDED.submitted_by,
      approved_by = EXCLUDED.approved_by, status = 'pending', dispute_reason = NULL,
      updated_at = CURRENT_TIMESTAMP, verified_at = NULL
    WHERE challenge_results.status = 'disputed' AND challenge_results.revision = $6
    RETURNING *
  `,[challengeId,accountId,input.holes,input.challengerScore,input.opponentScore,input.expectedRevision,kind],
  'submit','$2');
}

export async function actOnResult(db, accountId, challengeId, input) {
  if (!isId(challengeId) || !objectWith(input,['action','revision','reason']) || !isId(input.revision) ||
      !['confirm','dispute'].includes(input.action) ||
      (input.action === 'dispute' ? !reasons.includes(input.reason) : input.reason !== undefined)) {
    throw new TypeError('Choose a valid result action, current revision and dispute reason if applicable');
  }
  const confirming = input.action === 'confirm';
  const set = confirming ? `
    approved_by = array_append(r.approved_by,$2),
    status = CASE WHEN cardinality(r.approved_by) = 3 THEN 'verified' ELSE 'pending' END,
    verified_at = CASE WHEN cardinality(r.approved_by) = 3 THEN CURRENT_TIMESTAMP ELSE NULL END
  ` : "status = 'disputed', dispute_reason = $4";
  const params = [challengeId,accountId,input.revision];
  if (!confirming) params.push(input.reason);
  return recordEvent(db,`
    UPDATE challenge_results r SET ${set}, updated_at = CURRENT_TIMESTAMP
    FROM duo_challenges c, golf_duos a, golf_duos b
    WHERE r.challenge_id = $1 AND r.revision = $3 AND r.status = 'pending'
      AND c.id = r.challenge_id AND $2 = ANY(c.participants)
      AND a.id = c.challenger_duo_id AND b.id = c.opponent_duo_id AND ${eligibleResult}
      ${confirming ? 'AND NOT ($2 = ANY(r.approved_by))' : ''}
    RETURNING r.*
  `,params,input.action,'$2');
}

// Build records from verified results rather than incrementing counters. Each
// challenge is counted once per team and once per snapshot participant.
const outcomeRows = `
  WITH games AS (
    SELECT c.challenger_duo_id, c.opponent_duo_id, c.participants,
      CASE WHEN r.challenger_score = r.opponent_score THEN 0
        WHEN (r.score_kind = 'strokes' AND r.challenger_score < r.opponent_score)
          OR (r.score_kind = 'holes-won' AND r.challenger_score > r.opponent_score)
        THEN 1 ELSE -1 END AS outcome
    FROM challenge_results r JOIN duo_challenges c ON c.id = r.challenge_id
    WHERE r.status = 'verified'
  ), team_games AS (
    SELECT challenger_duo_id AS id, outcome FROM games
    UNION ALL SELECT opponent_duo_id, -outcome FROM games
  ), player_games AS (
    SELECT participants[1] AS id, outcome FROM games
    UNION ALL SELECT participants[2], outcome FROM games
    UNION ALL SELECT participants[3], -outcome FROM games
    UNION ALL SELECT participants[4], -outcome FROM games
  ), team_stats AS (
    SELECT id, count(*)::integer AS played, count(*) FILTER (WHERE outcome=1)::integer AS wins,
      count(*) FILTER (WHERE outcome=-1)::integer AS losses, count(*) FILTER (WHERE outcome=0)::integer AS ties,
      sum(CASE outcome WHEN 1 THEN 3 WHEN 0 THEN 1 ELSE 0 END)::integer AS points
    FROM team_games GROUP BY id
  ), player_stats AS (
    SELECT id, count(*)::integer AS played, count(*) FILTER (WHERE outcome=1)::integer AS wins,
      count(*) FILTER (WHERE outcome=-1)::integer AS losses, count(*) FILTER (WHERE outcome=0)::integer AS ties,
      sum(CASE outcome WHEN 1 THEN 3 WHEN 0 THEN 1 ELSE 0 END)::integer AS points
    FROM player_games GROUP BY id
  )
`;
const zero = {played:0,wins:0,losses:0,ties:0,points:0};
const statFields = 's.played, s.wins, s.losses, s.ties, s.points';
const nullableStats = Object.keys(zero).map(k => 'COALESCE(s.'+k+',0) AS '+k).join(', ');

export async function getMyRecords(db, accountId) {
  const [personal,teams] = await Promise.all([
    db.query(`${outcomeRows} SELECT ${statFields} FROM player_stats s WHERE s.id = $1`,[accountId]),
    db.query(`${outcomeRows} SELECT d.id, d.name, d.status, ${nullableStats}
      FROM golf_duos d LEFT JOIN team_stats s ON s.id = d.id
      WHERE $1 IN (d.inviter_id,d.invitee_id) AND d.status IN ('active','ended')
      ORDER BY (d.status = 'active') DESC, d.created_at DESC, d.id DESC LIMIT 100`,[accountId])
  ]);
  return {player:personal.rows[0] ?? {...zero},teams:teams.rows};
}

export async function getLeaderboards(db, accountId, filters) {
  const city = filters.city ?? '';
  if (typeof city !== 'string' || city.length > 80 || city.includes('\0')) {
    throw new TypeError('Enter a valid city or leave it blank for nationwide rankings');
  }
  const [players,teams] = await Promise.all([
    db.query(`${outcomeRows}, ranked AS (
      SELECT a.display_name AS "displayName", p.city, s.id, ${statFields},
        rank() OVER (ORDER BY s.points DESC, s.wins DESC)::integer AS rank
      FROM player_stats s JOIN accounts a ON a.id = s.id
      JOIN golfer_profiles p ON p.account_id = s.id
      WHERE p.discoverable AND contact_allowed(ARRAY[$2,s.id]) AND ($1 = '' OR strpos(lower(p.city),lower($1)) > 0)
    ) SELECT rank,"displayName",city,played,wins,losses,ties,points FROM ranked
      ORDER BY rank, lower("displayName"), id LIMIT 50`,[city.trim(),accountId]),
    db.query(`${outcomeRows}, ranked AS (
      SELECT d.name, p.city AS "firstCity", q.city AS "secondCity", s.id, ${statFields},
        rank() OVER (ORDER BY s.points DESC, s.wins DESC)::integer AS rank
      FROM team_stats s JOIN golf_duos d ON d.id = s.id
      JOIN golfer_profiles p ON p.account_id = d.inviter_id
      JOIN golfer_profiles q ON q.account_id = d.invitee_id
      WHERE d.status = 'active' AND p.discoverable AND q.discoverable
        AND contact_allowed(ARRAY[$2,d.inviter_id,d.invitee_id])
        AND ($1 = '' OR strpos(lower(p.city),lower($1)) > 0 OR strpos(lower(q.city),lower($1)) > 0)
    ) SELECT rank,name,"firstCity","secondCity",played,wins,losses,ties,points FROM ranked
      ORDER BY rank,lower(name),id LIMIT 50`,[city.trim(),accountId])
  ]);
  return {players:players.rows,teams:teams.rows};
}
