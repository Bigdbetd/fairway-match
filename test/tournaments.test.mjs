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

test('tournament recruitment protects applicants, atomically fills teams and grants private chat only to approved members', async t => {
  let base = process.env.FAIRWAY_TEST_URL;
  let db;
  if (!base) {
    db = new PGlite();
    t.after(() => db.close());
    await initializeAccounts(db);
    await initializeMatches(db);
    await initializeProfiles(db);
    await initializeDuos(db);
    await initializeChallenges(db);
    await initializeTournaments(db);
    await initializeTournaments(db);
    await initializeChat(db);
    await initializeChat(db);
    const server = createApp(db).listen(0,'127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server,'listening');
    base = 'http://127.0.0.1:' + server.address().port;
  }
  const run = Date.now();
  const city = 'Tournamentville ' + run + ', AL';
  const post = (path,body,cookie='') => fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',cookie},body:JSON.stringify(body)});
  const get = (path,cookie='') => fetch(base+path,{headers:{cookie}});
  async function player(displayName,discoverable=true) {
    const credentials = {email:displayName+'-tournament-'+run+'@example.com',password:'test-only-passphrase'};
    const created = await post('/api/accounts',{...credentials,displayName});
    assert.equal(created.status,201);
    const {account} = await created.json();
    const signed = await post('/api/sessions',credentials);
    assert.equal(signed.status,200);
    const cookie = signed.headers.get('set-cookie').split(';')[0];
    assert.equal((await post('/api/profile',{city,skill:'intermediate',availability:'Weekends',discoverable},cookie)).status,200);
    return {id:account.id,cookie,displayName};
  }
  const host=await player('Host'), a=await player('ApplicantA',false), b=await player('ApplicantB'), c=await player('ApplicantC'), outsider=await player('Stranger');
  const details={title:'Spring Charity Scramble',course:'Lake Club',city,eventTime:new Date(Date.now()+86400000).toISOString(),
    format:'scramble',preferredSkill:'intermediate',capacity:2,notes:'<b>Friendly team</b>'};
  const create = (input=details) => post('/api/tournaments',input,host.cookie);
  const mine = async who => (await(await get('/api/tournaments',who.cookie)).json()).tournaments;
  const opening = async (who,id) => (await mine(who)).find(x=>x.id===id);
  const discover = async (who,filters={city}) => (await(await get('/api/tournaments/discover?'+new URLSearchParams(filters),who.cookie)).json()).tournaments;
  const act=(who,id,action,applicantId) => post('/api/tournaments/'+id+'/action',
    applicantId===undefined ? {action} : {action,applicantId},who.cookie);
  assert.equal((await get('/api/tournaments')).status,401);
  assert.equal((await post('/api/tournaments',details)).status,401);
  for (const invalid of [{capacity:5},{capacity:1},{eventTime:'2000-01-01T12:00:00Z'},
    {eventTime:'2031-02-30T12:00:00Z'},{eventTime:'2031-01-01T12:00'},{format:'bogus'},{preferredSkill:'pro'},{notes:'a'.repeat(501)},{stake:10}]) {
    assert.equal((await create({...details,...invalid})).status,400,JSON.stringify(invalid));
  }
  const made=await create();
  assert.equal(made.status,201);
  const id=(await made.json()).tournament.id;
  const chat='/api/tournaments/'+id+'/chat';
  assert.equal((await opening(host,id)).role,'host');
  assert.equal((await opening(host,id)).status,'open');
  assert.equal((await opening(host,id)).playerCount,1);
  assert.equal((await discover(host)).length,0);
  assert.equal((await discover(a,{city:'not a match'})).length,0);
  assert.equal((await discover(a,{city,format:'best-ball'})).length,0);
  assert.equal((await discover(a,{city,skill:'beginner'})).length,0);
  const found=await discover(a,{city:city.toLowerCase(),format:'scramble',skill:'intermediate'});
  assert.equal(found.length,1);
  assert.equal(found[0].id,id);
  assert.equal(found[0].notes,details.notes);
  assert.equal(found[0].hostName,'Host');
  assert.ok(!('applicants' in found[0]) && !('members' in found[0]) && !('email' in found[0]));
  assert.equal((await get('/api/tournaments/discover?skill=bogus',a.cookie)).status,400);
  assert.equal((await act(host,id,'request')).status,409);
  assert.equal((await act(outsider,id,'accept',a.id)).status,409);
  assert.equal((await act(outsider,id,'cancel')).status,409);
  assert.equal((await act(a,id,'request',b.id)).status,400);
  assert.equal((await get(chat,a.cookie)).status,404);
  assert.equal((await post(chat,{body:'Team only'},host.cookie)).status,201);

  for(const who of [a,b,c]) assert.equal((await act(who,id,'request')).status,200);
  assert.equal((await act(a,id,'request')).status,409);
  assert.equal((await opening(a,id)).role,'pending');
  assert.deepEqual((await opening(a,id)).applicants,[]);
  assert.deepEqual((await opening(a,id)).members,[]);
  assert.equal((await mine(outsider)).length,0);
  assert.equal((await discover(a)).length,0);
  assert.equal((await get(chat,a.cookie)).status,404);
  assert.equal((await post(chat,{body:'Not approved'},a.cookie)).status,404);
  const pending=(await opening(host,id)).applicants;
  assert.equal(pending.length,3);
  assert.equal(pending.find(x=>x.id===a.id).skill,null); // opted-out profile stays private
  assert.equal(pending.find(x=>x.id===b.id).skill,'intermediate');
  assert.equal((await act(c,id,'withdraw')).status,200);
  assert.equal((await opening(c,id)).role,'closed');
  assert.equal((await act(c,id,'request')).status,409);
  assert.equal((await act(host,id,'accept',c.id)).status,409);

  // Two simultaneous approvals of different applicants for one remaining seat.
  const approvals=await Promise.all([act(host,id,'accept',a.id),act(host,id,'accept',b.id)]);
  assert.deepEqual(approvals.map(r=>r.status).sort(),[200,409]);
  const winner=approvals[0].status===200?a:b, other=winner===a?b:a;
  const full=await opening(host,id);
  assert.equal(full.playerCount,2);
  assert.equal(full.status,'full');
  assert.equal(full.members.length,1);
  assert.equal(full.members[0].id,winner.id);
  assert.equal((await opening(winner,id)).role,'member');
  assert.equal((await opening(other,id)).role,'pending');
  assert.equal((await discover(outsider)).length,0);
  assert.equal((await act(outsider,id,'request')).status,409);
  assert.equal((await act(host,id,'accept',other.id)).status,409);
  assert.equal((await get(chat,other.cookie)).status,404);
  assert.equal((await get(chat,outsider.cookie)).status,404);
  const authorized=await(await get(chat,winner.cookie)).json();
  assert.equal(authorized.messages[0].body,'Team only');
  const messageId=authorized.messages[0].id;
  assert.equal((await post(chat+'/'+messageId+'/report',{reason:'spam'},winner.cookie)).status,201);
  assert.equal((await post(chat+'/'+messageId+'/report',{reason:'spam'},outsider.cookie)).status,409);
  assert.equal((await post(chat,{body:'See you at the tournament'},winner.cookie)).status,201);
  assert.equal((await act(winner,id,'leave')).status,200);
  assert.equal((await get(chat,winner.cookie)).status,404);
  assert.equal((await post(chat,{body:'No longer a member'},winner.cookie)).status,404);
  assert.equal((await opening(host,id)).status,'open');
  assert.equal((await discover(outsider)).length,1);
  const duplicate=await Promise.all([act(host,id,'accept',other.id),act(host,id,'accept',other.id)]);
  assert.deepEqual(duplicate.map(r=>r.status).sort(),[200,409]);
  assert.equal((await opening(host,id)).playerCount,2);
  assert.equal((await get(chat,other.cookie)).status,200);
  assert.equal((await act(host,id,'cancel')).status,200);
  assert.equal((await opening(other,id)).status,'cancelled');
  assert.equal((await(await get(chat,other.cookie)).json()).canSend,false);
  assert.equal((await post(chat,{body:'Closed chat'},other.cookie)).status,409);
  assert.equal((await act(other,id,'leave')).status,409);
  assert.equal((await discover(outsider)).length,0);

  const second=(await(await create({...details,title:'Another event',capacity:4,preferredSkill:'any'})).json()).tournament.id;
  assert.equal((await discover(outsider,{city,skill:'advanced'})).length,1);
  assert.equal((await act(a,second,'request')).status,200);
  assert.equal((await act(host,second,'decline',a.id)).status,200);
  assert.equal((await opening(a,second)).role,'closed');
  assert.equal((await get('/api/tournaments/'+second+'/chat',a.cookie)).status,404);
  if(db) {
    await db.query("UPDATE tournament_openings SET event_time=CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id=$1",[second]);
    assert.equal((await opening(host,second)).status,'past');
    assert.equal((await discover(outsider)).length,0);
    assert.equal((await act(b,second,'request')).status,409);
    assert.equal((await(await get('/api/tournaments/'+second+'/chat',host.cookie)).json()).canSend,false);
  }
});
