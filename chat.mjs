// Private text chats for accepted duos, challenges and recruited tournament teams.
const maxId = 2147483647;
const isId = value => Number.isInteger(value) && value > 0 && value <= maxId;
const pageSize = 50;
const reports = new Set(['harassment', 'spam', 'unsafe', 'other']);

export async function initializeChat(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      duo_id integer REFERENCES golf_duos(id) ON DELETE CASCADE,
      challenge_id integer REFERENCES duo_challenges(id) ON DELETE CASCADE,
      sender_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK ((duo_id IS NULL) <> (challenge_id IS NULL))
    )
  `);
  // Upgrade the existing two-destination schema while preserving its messages.
  await db.query(`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS tournament_id integer
    REFERENCES tournament_openings(id) ON DELETE CASCADE`);
  await db.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'chat_messages'::regclass
          AND conname = 'chat_messages_one_destination') THEN
        ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_check;
        ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_one_destination
          CHECK (num_nonnulls(duo_id, challenge_id, tournament_id) = 1);
      END IF;
    END $$`);
  await db.query('CREATE INDEX IF NOT EXISTS chat_messages_tournament ON chat_messages (tournament_id, id DESC)');
  await db.query('CREATE INDEX IF NOT EXISTS chat_messages_duo ON chat_messages (duo_id, id DESC)');
  await db.query('CREATE INDEX IF NOT EXISTS chat_messages_challenge ON chat_messages (challenge_id, id DESC)');
  await db.query(`
    CREATE TABLE IF NOT EXISTS chat_rate_limits (
      account_id integer PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      window_started timestamptz NOT NULL,
      message_count integer NOT NULL CHECK (message_count BETWEEN 1 AND 20)
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS chat_message_reports (
      message_id integer NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      reporter_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      reason text NOT NULL CHECK (reason IN ('harassment','spam','unsafe','other')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (message_id, reporter_id)
    )
  `);
  await db.query(`
    INSERT INTO safety_reports(kind,target_id,reported_account_id,reporter_id,reason,evidence,created_at)
    SELECT 'message',m.id,m.sender_id,r.reporter_id,r.reason,
      jsonb_build_object('body',m.body,'duoId',m.duo_id,'challengeId',m.challenge_id,'tournamentId',m.tournament_id),
      r.created_at
    FROM chat_message_reports r JOIN chat_messages m ON m.id=r.message_id
    WHERE m.sender_id<>r.reporter_id ON CONFLICT DO NOTHING
  `);

}

const destinations = {
  duo: {
    column: 'duo_id',
    access: `
      SELECT d.id, (d.status = 'active' AND contact_allowed(ARRAY[d.inviter_id,d.invitee_id])) AS can_send
      FROM golf_duos d
      WHERE d.id = $1 AND $2 IN (d.inviter_id, d.invitee_id)
        AND d.status IN ('active', 'ended')
    `
  },
  tournament: {
    column: 'tournament_id',
    access: `
      SELECT t.id, (NOT t.cancelled AND t.event_time > CURRENT_TIMESTAMP AND contact_allowed(ARRAY[t.owner_id]||t.member_ids)) AS can_send
      FROM tournament_openings t
      WHERE t.id = $1 AND (t.owner_id = $2 OR $2 = ANY(t.member_ids))
      FOR SHARE
    `
  },
  challenge: {
    column: 'challenge_id',
    access: `
      SELECT c.id,
        (a.status = 'active' AND b.status = 'active' AND contact_allowed(c.participants)
          AND (c.status = 'confirmed' OR
               (c.status = 'pending' AND c.tee_time > CURRENT_TIMESTAMP))) AS can_send
      FROM duo_challenges c
      JOIN golf_duos a ON a.id = c.challenger_duo_id
      JOIN golf_duos b ON b.id = c.opponent_duo_id
      WHERE c.id = $1 AND $2 = ANY(c.participants)
    `
  }
};

function target(kind, chatId) {
  if (!Object.hasOwn(destinations, kind) || !isId(chatId)) {
    throw new TypeError('Invalid chat');
  }
  return destinations[kind];
}

export async function listChatMessages(db, kind, chatId, accountId, before = null) {
  const { column, access } = target(kind, chatId);
  if (before !== null && !isId(before)) throw new TypeError('Invalid message cursor');
  const { rows } = await db.query(`
    WITH membership AS (${access})
    SELECT membership.can_send, m.id, m."authorName", m."authorId", m.body, m."createdAt", m.mine, m.reported,
      COALESCE((SELECT max(h.id) FROM safety_removed_content h JOIN chat_messages hidden ON hidden.id=h.target_id
        WHERE h.kind='message' AND hidden.${column}=membership.id),0) AS "redactionVersion"
    FROM membership LEFT JOIN LATERAL (
      SELECT messages.id, a.display_name AS "authorName", messages.sender_id AS "authorId", messages.body,
        messages.created_at AS "createdAt", messages.sender_id = $2 AS mine,
        EXISTS (SELECT 1 FROM chat_message_reports r
                WHERE r.message_id = messages.id AND r.reporter_id = $2) AS reported
      FROM chat_messages messages JOIN accounts a ON a.id = messages.sender_id
      WHERE messages.${column} = membership.id AND ($3::integer IS NULL OR messages.id < $3)
        AND NOT EXISTS(SELECT 1 FROM safety_removed_content h WHERE h.kind='message' AND h.target_id=messages.id)
      ORDER BY messages.id DESC LIMIT ${pageSize + 1}
    ) m ON TRUE
    ORDER BY m.id DESC
  `, [chatId, accountId, before]);
  if (!rows.length) return null;
  const messages = rows.filter(row => row.id !== null).map(({can_send, redactionVersion, ...message}) => message);
  const page = messages.slice(0, pageSize);
  return {
    canSend: rows[0].can_send,
    ...(rows[0].redactionVersion ? {redactionVersion:rows[0].redactionVersion} : {}),
    messages: page.reverse(),
    nextBefore: messages.length > pageSize ? page[0].id : null
  };
}

export async function sendChatMessage(db, kind, chatId, accountId, input) {
  const { column, access } = target(kind, chatId);
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => key !== 'body') || typeof input.body !== 'string') {
    throw new TypeError('Send a text message');
  }
  const body = input.body.trim();
  if (!body || body.length > 1000 || body.includes('\0')) {
    throw new TypeError('Enter a message of 1–1000 characters');
  }
  // Membership, a per-account fixed-window rate limit, and message insertion
  // are part of one statement. Concurrent requests cannot each bypass the cap.
  const { rows } = await db.query(`
    WITH membership AS (${access}),
    claim AS (
      INSERT INTO chat_rate_limits (account_id, window_started, message_count)
      SELECT $2, CURRENT_TIMESTAMP, 1 FROM membership WHERE can_send
      ON CONFLICT (account_id) DO UPDATE SET
        message_count = CASE WHEN chat_rate_limits.window_started <= CURRENT_TIMESTAMP - INTERVAL '1 minute'
          THEN 1 ELSE chat_rate_limits.message_count + 1 END,
        window_started = CASE WHEN chat_rate_limits.window_started <= CURRENT_TIMESTAMP - INTERVAL '1 minute'
          THEN CURRENT_TIMESTAMP ELSE chat_rate_limits.window_started END
      WHERE chat_rate_limits.window_started <= CURRENT_TIMESTAMP - INTERVAL '1 minute'
        OR chat_rate_limits.message_count < 20
      RETURNING account_id
    ),
    inserted AS (
      INSERT INTO chat_messages (${column}, sender_id, body)
      SELECT $1, $2, $3 FROM claim
      RETURNING id, body, created_at
    )
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM membership) THEN 'unavailable'
      WHEN NOT EXISTS (SELECT 1 FROM membership WHERE can_send) THEN 'closed'
      WHEN NOT EXISTS (SELECT 1 FROM claim) THEN 'limited' ELSE 'sent' END AS status,
      i.id, i.body, i.created_at AS "createdAt"
    FROM (SELECT 1) AS seed LEFT JOIN inserted i ON TRUE
  `, [chatId, accountId, body]);
  const result = rows[0];
  return result.status === 'sent' ?
    { status: 'sent', message: { id: result.id, body: result.body, createdAt: result.createdAt } } :
    { status: result.status };
}

export async function reportChatMessage(db, kind, chatId, accountId, messageId, input) {
  const { column, access } = target(kind, chatId);
  const reason = input?.reason;
  if (!isId(messageId) || typeof reason !== 'string' || !reports.has(reason)) {
    throw new TypeError('Choose a valid report reason');
  }
  const { rows } = await db.query(`
    WITH membership AS (${access}), recorded AS (
      INSERT INTO chat_message_reports (message_id, reporter_id, reason)
      SELECT m.id, $2, $4
      FROM chat_messages m JOIN membership ON membership.id = m.${column}
      WHERE m.id = $3 AND m.sender_id <> $2
        AND NOT EXISTS(SELECT 1 FROM safety_removed_content h WHERE h.kind='message' AND h.target_id=m.id)
      ON CONFLICT DO NOTHING RETURNING message_id,reporter_id,reason
    )
    INSERT INTO safety_reports(kind,target_id,reported_account_id,reporter_id,reason,evidence)
    SELECT 'message',m.id,m.sender_id,r.reporter_id,r.reason,
      jsonb_build_object('body',m.body,'duoId',m.duo_id,'challengeId',m.challenge_id,'tournamentId',m.tournament_id)
    FROM recorded r JOIN chat_messages m ON m.id=r.message_id
    ON CONFLICT DO NOTHING RETURNING id
  `, [chatId, accountId, messageId, reason]);
  return Boolean(rows.length);
}
