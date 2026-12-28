import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { initializeAccounts } from '../accounts.mjs';
import { initializeMatches } from '../matches.mjs';
import { initializeProfiles } from '../profiles.mjs';
import { initializeDuos } from '../duos.mjs';
import { initializeChallenges } from '../challenges.mjs';
import { initializeTournaments } from '../tournaments.mjs';
import { initializeChat } from '../chat.mjs';
import { createApp } from '../app.mjs';

test('private duo and match chats enforce membership, reporting, pagination, and sending limits', async (t) => {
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
    await initializeTournaments(db);
    await initializeChat(db);
    await initializeChat(db);
    const server = createApp(db).listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  }
  const run = Date.now();
  const city = `Chat Test City ${run}`;
  const post = (route,data,cookie='') => fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',cookie},body:JSON.stringify(data)});
  const get = (route,cookie='') => fetch(base+route,{headers:{cookie}});
  async function player(displayName) {
    const credentials={email:`${displayName}-chat-${run}@example.com`,password:'test-only-passphrase'};
    const registration=await post('/api/accounts',{...credentials,displayName});
    assert.equal(registration.status,201);
    const {account}=await registration.json();
    const signedIn=await post('/api/sessions',credentials);
    assert.equal(signedIn.status,200);
    const cookie=signedIn.headers.get('set-cookie').split(';')[0];
    assert.equal((await post('/api/profile',{city,skill:'intermediate',availability:'Weekends',discoverable:true},cookie)).status,200);
    return {id:account.id,cookie};
  }
  async function invite(a,b,name) {
    const r=await post('/api/duos/invite',{inviteeId:b.id,name},a.cookie);
    assert.equal(r.status,201);
    return (await r.json()).duo.id;
  }
  async function accept(b,id) {
    assert.equal((await post(`/api/duos/${id}/action`,{action:'accept'},b.cookie)).status,200);
  }
  async function propose(a,first,second,day=1) {
    const r=await post('/api/challenges',{challengerDuoId:first,opponentDuoId:second,course:'Lake Club',city,
      teeTime:new Date(Date.now()+day*86400000).toISOString(),format:'scramble'},a.cookie);
    assert.equal(r.status,201);
    return (await r.json()).challenge.id;
  }
  const a=await player('Alex');
  const b=await player('Blair');
  const c=await player('Casey');
  const d=await player('Dylan');
  const stranger=await player('Outside');
  const first=await invite(a,b,'Green Team');
  const duoChat=`/api/duos/${first}/chat`;
  const send=(who,route,body)=>post(route,{body},who.cookie);
  assert.equal((await get(duoChat)).status,401);
  assert.equal((await get(duoChat,a.cookie)).status,404);
  assert.equal((await send(a,duoChat,'Do not bypass acceptance')).status,404);
  await accept(b,first);
  assert.deepEqual(await(await get(duoChat,a.cookie)).json(),{canSend:true,messages:[],nextBefore:null});
  assert.equal((await get(duoChat,c.cookie)).status,404);
  assert.equal((await send(c,duoChat,'Outsider')).status,404);
  assert.equal((await send(a,duoChat,'   ')).status,400);
  assert.equal((await send(a,duoChat,'a'.repeat(1001))).status,400);
  assert.equal((await post(duoChat,{body:'hi',senderId:1},a.cookie)).status,400);
  const duoMessage=await send(a,duoChat,'  Ready for Saturday?  ');
  assert.equal(duoMessage.status,201);
  const duoId=(await duoMessage.json()).message.id;
  const duoReceived=(await(await get(duoChat,b.cookie)).json()).messages[0];
  assert.equal(duoReceived.body,'Ready for Saturday?');
  assert.equal(duoReceived.authorName,'Alex');
  assert.equal(duoReceived.mine,false);
  assert.equal((await(await get(duoChat,a.cookie)).json()).messages[0].mine,true);

  const second=await invite(c,d,'Pin Seekers');
  await accept(d,second);
  const challenge=await propose(a,first,second);
  const matchChat=`/api/challenges/${challenge}/chat`;
  assert.equal((await get(matchChat,stranger.cookie)).status,404);
  assert.equal((await send(stranger,matchChat,'No access')).status,404);
  const groupMessage=await send(c,matchChat,'<b>Let’s play</b>');
  assert.equal(groupMessage.status,201);
  const groupId=(await groupMessage.json()).message.id;
  for (const who of [a,b,c,d]) {
    const chat=await(await get(matchChat,who.cookie)).json();
    assert.equal(chat.canSend,true);
    assert.equal(chat.messages.length,1);
    assert.equal(chat.messages[0].body,'<b>Let’s play</b>');
    assert.equal(chat.messages[0].authorName,'Casey');
    assert.equal(chat.messages[0].mine,who===c);
  }
  assert.equal((await(await get(duoChat,b.cookie)).json()).messages.length,1);

  const report=(who,route,id,reason)=>post(`${route}/${id}/report`,{reason},who.cookie);
  assert.equal((await report(stranger,matchChat,groupId,'spam')).status,409);
  assert.equal((await report(c,matchChat,groupId,'spam')).status,409);
  assert.equal((await report(b,matchChat,duoId,'spam')).status,409);
  assert.equal((await report(b,matchChat,groupId,'bad')).status,400);
  assert.equal((await report(b,matchChat,groupId,'spam')).status,201);
  assert.equal((await report(b,matchChat,groupId,'spam')).status,409);
  assert.equal((await(await get(matchChat,b.cookie)).json()).messages[0].reported,true);
  assert.equal((await(await get(matchChat,c.cookie)).json()).messages[0].reported,false);

  // Populate multiple pages while remaining below each account's rate limit.
  for(const who of [a,b,c,d]) {
    for(let i=0;i<15;i++) assert.equal((await send(who,matchChat,`Message ${who.id}-${i}`)).status,201);
  }
  const recent=await(await get(matchChat,b.cookie)).json();
  assert.equal(recent.messages.length,50);
  assert.ok(recent.nextBefore);
  const older=await(await get(matchChat+`?before=${recent.nextBefore}`,b.cookie)).json();
  assert.equal(older.messages.length,11);
  assert.equal(older.nextBefore,null);
  assert.ok(older.messages.at(-1).id<recent.messages[0].id);
  assert.equal(older.messages[0].id,groupId);
  assert.equal((await get(matchChat+'?before=a',b.cookie)).status,400);
  const burst=await Promise.all(Array.from({length:6},(_,i)=>send(a,matchChat,`Burst ${i}`)));
  // Alex has sent one duo message and 15 group messages, leaving four of 20.
  assert.deepEqual(burst.map(r=>r.status).sort(),[201,201,201,201,429,429]);
  assert.ok(burst.filter(r=>r.status===429).every(r=>r.headers.get('retry-after')==='60'));
  assert.equal((await send(a,duoChat,'Limit applies across chats')).status,429);
  if (testDb) {
    await testDb.query("UPDATE chat_rate_limits SET window_started = CURRENT_TIMESTAMP - INTERVAL '2 minutes' WHERE account_id = $1",[a.id]);
    assert.equal((await send(a,duoChat,'Window reset')).status,201);
  }

  assert.equal((await post(`/api/challenges/${challenge}/action`,{action:'cancel'},b.cookie)).status,200);
  assert.equal((await(await get(matchChat,d.cookie)).json()).canSend,false);
  assert.equal((await send(d,matchChat,'Cancelled chat')).status,409);
  const pending=await propose(a,first,second,2);
  if(testDb) {
    await testDb.query("UPDATE duo_challenges SET tee_time = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = $1",[pending]);
    const expiredChat=`/api/challenges/${pending}/chat`;
    assert.equal((await(await get(expiredChat,b.cookie)).json()).canSend,false);
    assert.equal((await send(b,expiredChat,'Expired chat')).status,409);
  }
  assert.equal((await post(`/api/duos/${first}/action`,{action:'end'},b.cookie)).status,200);
  assert.equal((await(await get(duoChat,a.cookie)).json()).canSend,false);
  assert.equal((await send(b,duoChat,'Ended team')).status,409);
  // Reports remain possible for past conversations, while outsiders remain excluded.
  assert.equal((await report(b,duoChat,duoId,'other')).status,201);
  assert.equal((await get(duoChat,stranger.cookie)).status,404);
});
