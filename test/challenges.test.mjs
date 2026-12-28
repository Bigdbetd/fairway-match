import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { initializeAccounts } from '../accounts.mjs';
import { initializeMatches } from '../matches.mjs';
import { initializeProfiles } from '../profiles.mjs';
import { initializeDuos } from '../duos.mjs';
import { initializeChallenges } from '../challenges.mjs';
import { createApp } from '../app.mjs';

test('four distinct golfers must confirm a non-cash 2v2 challenge', async (t) => {
  let base = process.env.FAIRWAY_TEST_URL;
  let testDb;
  if (!base) {
    const db = testDb = new PGlite();
    t.after(() => db.close());
    await initializeAccounts(db);
    await initializeMatches(db);
    await initializeProfiles(db);
    await initializeDuos(db);
    await initializeChallenges(db);
    await initializeChallenges(db);
    const server = createApp(db).listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  }
  const run = Date.now();
  const city = `Challenge City ${run}`;
  const post = (route, data, cookie = '') => fetch(base + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify(data)
  });
  const get = (route, cookie = '') => fetch(base + route, { headers: { cookie } });
  async function player(displayName) {
    const credentials = { email: `${displayName}-challenge-${run}@example.com`, password: 'test-only-passphrase' };
    const registration = await post('/api/accounts', { ...credentials, displayName });
    assert.equal(registration.status, 201);
    const { account } = await registration.json();
    const signedIn = await post('/api/sessions', credentials);
    assert.equal(signedIn.status, 200);
    const cookie = signedIn.headers.get('set-cookie').split(';')[0];
    const profile = { city, skill: 'intermediate', availability: 'Weekends', discoverable: true };
    assert.equal((await post('/api/profile', profile, cookie)).status, 200);
    return { id: account.id, cookie, profile };
  }
  async function team(sender, recipient, name) {
    const res = await post('/api/duos/invite', { inviteeId: recipient.id, name }, sender.cookie);
    assert.equal(res.status, 201);
    const { duo } = await res.json();
    assert.equal((await post(`/api/duos/${duo.id}/action`, { action: 'accept' }, recipient.cookie)).status, 200);
    return duo.id;
  }
  const a = await player('Alex');
  const b = await player('Blair');
  const c = await player('Casey');
  const d = await player('Dylan');
  const outsider = await player('Outside');
  const first = await team(a, b, 'The Green Team');
  const second = await team(c, d, 'The Pin Seekers');
  const overlap = await team(a, c, 'Shared Player Team');
  const details = {
    challengerDuoId: first, opponentDuoId: second,
    course: 'Lake Club', city, format: 'scramble',
    teeTime: new Date(Date.now() + 86400000).toISOString()
  };
  const propose = (who, input = details) => post('/api/challenges', input, who.cookie);
  const action = (who, id, value) => post(`/api/challenges/${id}/action`, { action: value }, who.cookie);
  const matches = async (who) => (await (await get('/api/challenges', who.cookie)).json()).challenges;
  const getMatch = async (who, id) => (await matches(who)).find(match => match.id === id);

  assert.equal((await get('/api/challenges')).status, 401);
  assert.equal((await post('/api/challenges', details)).status, 401);
  assert.deepEqual(await matches(outsider), []);
  assert.equal((await propose(outsider)).status, 409);
  assert.equal((await propose(c)).status, 409);
  assert.equal((await propose(a, { ...details, opponentDuoId: first })).status, 400);
  assert.equal((await propose(a, { ...details, opponentDuoId: overlap })).status, 409);
  assert.equal((await propose(a, { ...details, format: 'bogus' })).status, 400);
  assert.equal((await propose(a, { ...details, teeTime: '2030-01-01T12:00' })).status, 400);
  assert.equal((await propose(a, { ...details, teeTime: '2000-01-01T12:00:00Z' })).status, 400);
  assert.equal((await propose(a, { ...details, stake: 5 })).status, 400);

  assert.equal((await post('/api/profile', { ...d.profile, discoverable: false }, d.cookie)).status, 200);
  assert.equal((await propose(a)).status, 409);
  assert.equal((await post('/api/profile', d.profile, d.cookie)).status, 200);

  const created = await propose(a);
  assert.equal(created.status, 201);
  const { challenge } = await created.json();
  assert.equal(challenge.status, 'pending');
  assert.equal(challenge.confirmationCount, 1);
  const id = challenge.id;
  assert.equal((await propose(a)).status, 409);
  assert.equal((await propose(c, { ...details, challengerDuoId: second, opponentDuoId: first })).status, 409);
  assert.deepEqual(await matches(outsider), []);
  assert.equal((await action(outsider, id, 'confirm')).status, 409);
  assert.equal((await action(outsider, id, 'cancel')).status, 409);
  assert.equal((await action(a, id, 'confirm')).status, 409);
  assert.equal((await action(a, id, 'decline')).status, 409);
  assert.equal((await action(c, id, 'bogus')).status, 400);
  const visible = await getMatch(b, id);
  assert.equal(visible.challengerName, 'The Green Team');
  assert.equal(visible.opponentName, 'The Pin Seekers');
  assert.equal(visible.course, 'Lake Club');
  assert.equal(visible.city, city);
  assert.equal(visible.format, 'scramble');
  assert.equal(visible.hasConfirmed, false);
  assert.deepEqual(visible.players.map(p => p.displayName), ['Alex', 'Blair', 'Casey', 'Dylan']);
  assert.deepEqual(visible.players.map(p => p.confirmed), [true,false,false,false]);
  assert.ok(!JSON.stringify(visible).includes('@example.com'));
  assert.ok(!Object.hasOwn(visible, 'participants'));

  const duplicateConfirms = await Promise.all([action(b, id, 'confirm'), action(b, id, 'confirm')]);
  assert.deepEqual(duplicateConfirms.map(r => r.status).sort(), [200,409]);
  assert.equal((await getMatch(a, id)).confirmationCount, 2);
  const remaining = await Promise.all([action(c, id, 'confirm'), action(d, id, 'confirm')]);
  assert.deepEqual(remaining.map(r => r.status), [200,200]);
  for (const who of [a,b,c,d]) {
    const match = await getMatch(who, id);
    assert.equal(match.confirmationCount, 4);
    assert.equal(match.status, 'confirmed');
    assert.equal(match.hasConfirmed, true);
    assert.ok(match.players.every(player => player.confirmed));
  }
  assert.equal((await action(a, id, 'confirm')).status, 409);
  assert.equal((await action(d, id, 'cancel')).status, 200);
  assert.equal((await getMatch(a,id)).status, 'cancelled');

  const retry = await propose(a);
  assert.equal(retry.status, 201);
  const declineId = (await retry.json()).challenge.id;
  assert.equal((await action(c, declineId, 'decline')).status, 200);
  assert.equal((await getMatch(a, declineId)).status, 'declined');
  assert.equal((await action(d, declineId, 'confirm')).status, 409);

  const later = await propose(a, { ...details, teeTime: new Date(Date.now()+2*86400000).toISOString() });
  assert.equal(later.status, 201);
  const laterId = (await later.json()).challenge.id;
  if (testDb) {
    const expiring = await propose(a, { ...details, teeTime: new Date(Date.now()+3*86400000).toISOString() });
    assert.equal(expiring.status, 201);
    const expiresId = (await expiring.json()).challenge.id;
    await testDb.query("UPDATE duo_challenges SET tee_time = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = $1", [expiresId]);
    assert.equal((await getMatch(c, expiresId)).status, 'expired');
    assert.equal((await action(b, expiresId, 'confirm')).status, 409);
  }
  // Ending either duo before the tee time invalidates its scheduled challenge.
  assert.equal((await post(`/api/duos/${second}/action`, { action: 'end' }, c.cookie)).status, 200);
  assert.equal((await getMatch(a, laterId)).status, 'cancelled');
  assert.equal((await action(b, laterId, 'confirm')).status, 409);
});
