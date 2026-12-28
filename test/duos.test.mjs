import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { initializeAccounts } from '../accounts.mjs';
import { initializeMatches } from '../matches.mjs';
import { initializeProfiles } from '../profiles.mjs';
import { initializeDuos } from '../duos.mjs';
import { createApp } from '../app.mjs';

test('duo invitations, membership permissions, and opt-in discovery', async (t) => {
  let base = process.env.FAIRWAY_TEST_URL;
  if (!base) {
    const db = new PGlite();
    t.after(() => db.close());
    await initializeAccounts(db);
    await initializeMatches(db);
    await initializeProfiles(db);
    await initializeDuos(db);
    // Repeat initialization to verify upgrades can safely restart.
    await initializeDuos(db);
    const server = createApp(db).listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  }
  const run = Date.now();
  const city = `Duo Test City ${run}`;
  const post = (route, data, cookie = '') => fetch(base + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify(data)
  });
  const get = (route, cookie = '') => fetch(base + route, { headers: { cookie } });
  async function golfer(displayName, discoverable = true) {
    const credentials = { email: `${displayName}-duo-${run}@example.com`, password: 'test-only-passphrase' };
    const registration = await post('/api/accounts', { ...credentials, displayName });
    assert.equal(registration.status, 201);
    const { account } = await registration.json();
    const signedIn = await post('/api/sessions', credentials);
    assert.equal(signedIn.status, 200);
    const cookie = signedIn.headers.get('set-cookie').split(';')[0];
    const profile = { city, skill: 'intermediate', availability: 'Weekends', discoverable };
    assert.equal((await post('/api/profile', profile, cookie)).status, 200);
    return { id: account.id, cookie, profile };
  }
  const a = await golfer('Alex');
  const b = await golfer('Blair');
  const c = await golfer('Casey');
  const d = await golfer('Dylan');
  const privatePlayer = await golfer('Private', false);
  const discover = (user, query = city) =>
    get('/api/duos/discover?city=' + encodeURIComponent(query), user.cookie).then(r => r.json());
  const mine = (user) => get('/api/duos', user.cookie).then(r => r.json());
  const invite = (user, partner, name = 'The Green Team') =>
    post('/api/duos/invite', { inviteeId: partner.id, name }, user.cookie);
  const action = (user, duoId, value) =>
    post(`/api/duos/${duoId}/action`, { action: value }, user.cookie);

  assert.equal((await get('/api/duos')).status, 401);
  assert.equal((await get('/api/duos/discover')).status, 401);
  assert.equal((await post('/api/duos/invite', { inviteeId: b.id, name: 'Team' })).status, 401);
  assert.deepEqual(await mine(a), { duos: [] });

  const { golfers } = await (await get('/api/golfers?city=' + encodeURIComponent(city), a.cookie)).json();
  assert.equal(golfers.find(g => g.displayName === 'Blair')?.id, b.id);
  assert.equal(golfers.some(g => g.id === privatePlayer.id), false);
  assert.equal((await invite(a, a)).status, 400);
  assert.equal((await invite(a, b, 'x')).status, 400);
  assert.equal((await invite(a, privatePlayer)).status, 409);
  assert.equal((await invite(a, { id: -1 })).status, 400);

  const [first, reverse] = await Promise.all([invite(a, b), invite(b, a)]);
  assert.deepEqual([first.status, reverse.status].sort(), [201, 409]);
  const sender = first.status === 201 ? a : b;
  const recipient = sender === a ? b : a;
  const other = sender === a ? 'Blair' : 'Alex';
  const { duo } = await (first.status === 201 ? first : reverse).json();
  assert.equal(duo.status, 'pending');
  assert.deepEqual(await mine(sender), {
    duos: [{ id: duo.id, name: 'The Green Team', status: 'pending', invitedByMe: true, partnerName: other, partnerId: recipient.id, contactRestricted: false }]
  });
  assert.equal((await mine(recipient)).duos[0].invitedByMe, false);
  assert.deepEqual(await mine(c), { duos: [] });
  assert.deepEqual(await discover(c), { duos: [] });
  assert.equal((await action(sender, duo.id, 'accept')).status, 409);
  assert.equal((await action(c, duo.id, 'accept')).status, 409);
  assert.equal((await action(recipient, duo.id, 'withdraw')).status, 409);
  assert.equal((await action(recipient, duo.id, 'bogus')).status, 400);
  assert.equal((await action(recipient, duo.id, 'accept')).status, 200);
  assert.equal((await action(recipient, duo.id, 'accept')).status, 409);
  assert.equal((await action(sender, duo.id, 'withdraw')).status, 409);
  assert.equal((await invite(a, b)).status, 409);

  const second = await invite(c, d, 'Second Team');
  assert.equal(second.status, 201);
  const secondDuo = (await second.json()).duo;
  assert.equal((await action(d, secondDuo.id, 'accept')).status, 200);
  const visible = await discover(c);
  assert.equal(visible.duos.length, 1);
  assert.equal(visible.duos[0].id, duo.id);
  assert.equal(visible.duos[0].name, 'The Green Team');
  assert.deepEqual([visible.duos[0].firstName, visible.duos[0].secondName].sort(), ['Alex', 'Blair']);
  assert.ok(!JSON.stringify(visible).includes('@example.com'));
  assert.deepEqual(await discover(a, 'Another City'), { duos: [] });
  assert.equal((await get('/api/duos/discover?city=a&city=b', c.cookie)).status, 400);

  // A duo disappears from search if either member revokes discovery consent,
  // but both members retain access to their own team.
  assert.equal((await post('/api/profile', { ...a.profile, discoverable: false }, a.cookie)).status, 200);
  assert.deepEqual(await discover(c), { duos: [] });
  assert.equal((await mine(b)).duos[0].status, 'active');
  assert.equal((await action(c, duo.id, 'end')).status, 409);
  assert.equal((await action(b, duo.id, 'end')).status, 200);
  assert.equal((await mine(a)).duos[0].status, 'ended');
  assert.equal((await post('/api/profile', a.profile, a.cookie)).status, 200);
  const retry = await invite(a, b);
  assert.equal(retry.status, 201);
  const retryId = (await retry.json()).duo.id;
  assert.equal((await action(b, retryId, 'decline')).status, 200);
  assert.equal((await action(b, retryId, 'accept')).status, 409);
  const retry2 = await invite(a, b);
  assert.equal(retry2.status, 201);
  assert.equal((await action(a, (await retry2.json()).duo.id, 'withdraw')).status, 200);
});
