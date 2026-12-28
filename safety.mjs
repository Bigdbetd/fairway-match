// Safety roles are explicitly provisioned by a database operator, never by public registration.
// Blocks are directional records but prevent contact in both directions.
export async function initializeSafety(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS account_blocks (
      blocker_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      blocked_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(blocker_id,blocked_id), CHECK(blocker_id <> blocked_id)
    )
  `);
  await db.query('CREATE INDEX IF NOT EXISTS account_blocks_reverse ON account_blocks(blocked_id,blocker_id)');
  await db.query(`CREATE TABLE IF NOT EXISTS moderator_accounts (
    account_id integer PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE
  )`);
  await db.query(`
    CREATE TABLE IF NOT EXISTS safety_reports (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      kind text NOT NULL CHECK(kind IN ('player','tournament','message')),
      target_id integer NOT NULL CHECK(target_id > 0),
      reported_account_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      reporter_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      reason text NOT NULL CHECK(reason IN ('harassment','spam','unsafe','other')),
      evidence jsonb NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','resolved','dismissed')),
      resolution text CHECK(resolution IN ('dismiss','resolve','remove-content','suspend-account','restore-account')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      reviewed_at timestamptz, reviewed_by integer REFERENCES accounts(id) ON DELETE SET NULL,
      UNIQUE(kind,target_id,reporter_id), CHECK(reporter_id <> reported_account_id)
    )
  `);
  await db.query('CREATE INDEX IF NOT EXISTS safety_reports_queue ON safety_reports(status,id DESC)');
  await db.query(`
    CREATE TABLE IF NOT EXISTS account_suspensions (
      account_id integer PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      source_report_id integer NOT NULL REFERENCES safety_reports(id) ON DELETE CASCADE,
      suspended_by integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS safety_removed_content (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      kind text NOT NULL CHECK(kind IN ('message','tournament')),
      target_id integer NOT NULL,
      report_id integer NOT NULL REFERENCES safety_reports(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(kind,target_id)
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS moderation_events (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      report_id integer NOT NULL REFERENCES safety_reports(id) ON DELETE CASCADE,
      moderator_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      action text NOT NULL CHECK(action IN ('dismiss','resolve','remove-content','suspend-account','restore-account')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await db.query(`
    CREATE OR REPLACE FUNCTION contact_allowed(ids integer[]) RETURNS boolean
    LANGUAGE SQL STABLE AS $$
      SELECT NOT EXISTS (SELECT 1 FROM account_blocks b WHERE b.blocker_id = ANY(ids) AND b.blocked_id = ANY(ids))
        AND NOT EXISTS (SELECT 1 FROM account_suspensions s WHERE s.account_id = ANY(ids))
    $$
  `);
}

const isId = n => Number.isInteger(n) && n > 0 && n <= 2147483647;
const validReason = reason => ['harassment','spam','unsafe','other'].includes(reason);
const exact = (input,keys) => input && typeof input === 'object' && !Array.isArray(input) &&
  Object.keys(input).every(k=>keys.includes(k));

export async function getSafety(db,actor) {
  const {rows} = await db.query(`SELECT b.blocked_id AS id,a.display_name AS "displayName"
    FROM account_blocks b JOIN accounts a ON a.id=b.blocked_id WHERE b.blocker_id=$1 ORDER BY b.created_at DESC,b.blocked_id`,[actor]);
  return {blocks:rows,moderator:await isModerator(db,actor)};
}
export async function isModerator(db,actor) {
  const {rows} = await db.query(`SELECT 1 FROM moderator_accounts m
    WHERE m.account_id=$1 AND NOT EXISTS(SELECT 1 FROM account_suspensions s WHERE s.account_id=$1)`,[actor]);
  return Boolean(rows.length);
}

// A private player is eligible for safety actions if they share a previous
// team, challenge, round or tournament with the actor, or were blocked before.
const knownPlayer = `(EXISTS(SELECT 1 FROM golfer_profiles p WHERE p.account_id=a.id AND p.discoverable)
  OR EXISTS(SELECT 1 FROM golf_duos d WHERE $1 IN(d.inviter_id,d.invitee_id) AND a.id IN(d.inviter_id,d.invitee_id))
  OR EXISTS(SELECT 1 FROM duo_challenges c WHERE $1=ANY(c.participants) AND a.id=ANY(c.participants))
  OR EXISTS(SELECT 1 FROM golf_matches m WHERE $1=ANY(m.players) AND a.id=ANY(m.players))
  OR EXISTS(SELECT 1 FROM tournament_openings t
    WHERE (t.owner_id=$1 AND a.id=ANY(t.member_ids||t.pending_ids||t.closed_ids))
      OR (t.owner_id=a.id AND $1=ANY(t.member_ids||t.pending_ids||t.closed_ids))
      OR ($1=ANY(t.member_ids) AND a.id=ANY(t.member_ids)))
  OR EXISTS(SELECT 1 FROM tournament_openings t WHERE t.owner_id=a.id AND NOT t.cancelled
    AND t.event_time>CURRENT_TIMESTAMP AND cardinality(t.member_ids)+1<t.capacity
    AND contact_allowed(ARRAY[$1,t.owner_id]||t.member_ids))
  OR EXISTS(SELECT 1 FROM account_blocks b WHERE b.blocker_id=$1 AND b.blocked_id=a.id))`;

export async function changeBlock(db,actor,input) {
  if (!exact(input,['targetId','action']) || !isId(input.targetId) || input.targetId===actor ||
      !['block','unblock'].includes(input.action)) throw new TypeError('Choose a different golfer and valid block action');
  if (input.action==='unblock') {
    await db.query('DELETE FROM account_blocks WHERE blocker_id=$1 AND blocked_id=$2',[actor,input.targetId]);
    return true;
  }
  const {rows}=await db.query(`
    INSERT INTO account_blocks(blocker_id,blocked_id)
    SELECT $1,a.id FROM accounts a WHERE a.id=$2 AND ${knownPlayer}
    ON CONFLICT (blocker_id,blocked_id) DO UPDATE SET blocked_id=EXCLUDED.blocked_id RETURNING blocked_id
  `,[actor,input.targetId]);
  return Boolean(rows.length);
}

export async function reportSubject(db,actor,input) {
  if (!exact(input,['kind','targetId','reason']) || !['player','tournament'].includes(input.kind) ||
      !isId(input.targetId) || !validReason(input.reason)) throw new TypeError('Choose a valid report target and reason');
  const source=input.kind==='player' ? `
    SELECT a.id AS target_id,a.id AS reported_account_id,
      jsonb_build_object('displayName',a.display_name) AS evidence
    FROM accounts a WHERE a.id=$2 AND a.id<>$1 AND ${knownPlayer}
  ` : `
    SELECT t.id AS target_id,t.owner_id AS reported_account_id,
      jsonb_build_object('title',t.title,'course',t.course,'city',t.city,'notes',t.notes) AS evidence
    FROM tournament_openings t WHERE t.id=$2 AND t.owner_id<>$1 AND (
      $1=ANY(t.pending_ids||t.member_ids||t.closed_ids) OR
      (NOT t.cancelled AND t.event_time>CURRENT_TIMESTAMP AND cardinality(t.member_ids)+1<t.capacity
       AND contact_allowed(ARRAY[$1,t.owner_id]||t.member_ids))
    )
  `;
  const {rows}=await db.query(`
    INSERT INTO safety_reports(kind,target_id,reported_account_id,reporter_id,reason,evidence)
    SELECT $3,target_id,reported_account_id,$1,$4,evidence FROM (${source}) target
    ON CONFLICT DO NOTHING RETURNING id
  `,[actor,input.targetId,input.kind,input.reason]);
  return rows[0] ?? null;
}

export async function listModerationReports(db,actor,filters) {
  const status=filters.status ?? 'pending';
  if (!['pending','resolved','dismissed'].includes(status)) throw new TypeError('Choose a valid report status');
  const {rows}=await db.query(`
    SELECT r.id,r.kind,r.target_id AS "targetId",r.reason,r.evidence,r.status,r.resolution,
      r.created_at AS "createdAt",r.reviewed_at AS "reviewedAt",
      a.display_name AS "reportedName", reporter.display_name AS "reporterName",
      EXISTS(SELECT 1 FROM account_suspensions s WHERE s.account_id=r.reported_account_id) AS suspended,
      EXISTS(SELECT 1 FROM moderator_accounts m WHERE m.account_id=r.reported_account_id) AS "protectedModerator",
      EXISTS(SELECT 1 FROM safety_removed_content h WHERE h.kind=r.kind AND h.target_id=r.target_id) AS removed,
      EXISTS(SELECT 1 FROM account_suspensions s WHERE s.source_report_id=r.id) AS "canRestore"
    FROM safety_reports r JOIN accounts a ON a.id=r.reported_account_id JOIN accounts reporter ON reporter.id=r.reporter_id
    WHERE r.status=$2 AND EXISTS(SELECT 1 FROM moderator_accounts WHERE account_id=$1)
    ORDER BY r.id DESC LIMIT 50
  `,[actor,status]);
  return rows;
}

export async function reviewReport(db,actor,id,input) {
  const action=input?.action;
  if (!isId(id) || !exact(input,['action']) ||
    !['dismiss','resolve','remove-content','suspend-account','restore-account'].includes(action)) {
    throw new TypeError('Choose a valid moderation action');
  }
  const restore=action==='restore-account', suspend=action==='suspend-account', remove=action==='remove-content';
  // Review row, side effects and audit event are one atomic statement.
  // Moderator protection prevents a moderator from suspending another moderator.
  const conditions=restore ? `r.status='resolved' AND r.resolution='suspend-account'
    AND EXISTS(SELECT 1 FROM account_suspensions s WHERE s.source_report_id=r.id)` :
    `r.status='pending' ${remove ? "AND r.kind IN ('message','tournament')" : ''}
     ${suspend ? "AND r.reported_account_id<>$1 AND NOT EXISTS(SELECT 1 FROM moderator_accounts m WHERE m.account_id=r.reported_account_id)" : ''}`;
  const sideEffect=suspend ? `, suspended AS (
    INSERT INTO account_suspensions(account_id,source_report_id,suspended_by)
    SELECT reported_account_id,id,$1 FROM changed ON CONFLICT(account_id) DO NOTHING RETURNING account_id
  ), revoked AS (
    DELETE FROM account_sessions s USING changed c WHERE s.account_id=c.reported_account_id RETURNING s.account_id
  )` : restore ? `, restored AS (
    DELETE FROM account_suspensions s USING changed c WHERE s.source_report_id=c.id RETURNING s.account_id
  )` : remove ? `, removed AS (
    INSERT INTO safety_removed_content(kind,target_id,report_id)
    SELECT kind,target_id,id FROM changed ON CONFLICT(kind,target_id) DO NOTHING RETURNING id
  ), cancelled AS (
    UPDATE tournament_openings t SET cancelled=TRUE,title='Removed listing',course='Removed',city='Removed',notes=''
    FROM changed c WHERE c.kind='tournament' AND t.id=c.target_id RETURNING t.id
  )` : '';
  const {rows}=await db.query(`
    WITH changed AS (
      UPDATE safety_reports r SET status=CASE WHEN $3='dismiss' THEN 'dismissed' ELSE 'resolved' END,
        resolution=$3,reviewed_at=CURRENT_TIMESTAMP,reviewed_by=$1
      WHERE r.id=$2 AND ${conditions} AND EXISTS(SELECT 1 FROM moderator_accounts WHERE account_id=$1)
      RETURNING r.id,r.kind,r.target_id,r.reported_account_id,r.status,r.resolution
    ) ${sideEffect}, audited AS (
      INSERT INTO moderation_events(report_id,moderator_id,action)
      SELECT id,$1,$3 FROM changed RETURNING report_id
    ) SELECT id,status,resolution FROM changed JOIN audited ON report_id=id
  `,[actor,id,action]);
  return rows[0] ?? null;
}
