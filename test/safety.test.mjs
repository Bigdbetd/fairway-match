import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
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

test('blocking prevents new contact, reports are private, and provisioned moderators can remove content and suspend/restore accounts',async t=>{
  let base=process.env.FAIRWAY_TEST_URL, db;
  if(!base){
    db=new PGlite(); t.after(()=>db.close());
    for(const init of [initializeAccounts,initializeMatches,initializeProfiles,initializeDuos,initializeChallenges,initializeTournaments,initializeChat]) await init(db);
    const server=createApp(db).listen(0,'127.0.0.1');
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    await once(server,'listening'); base='http://127.0.0.1:'+server.address().port;
  }
  const run=Date.now(), city='Safety City '+run+', AL';
  const post=(path,body,cookie='')=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',cookie},body:JSON.stringify(body)});
  const get=(path,cookie='')=>fetch(base+path,{headers:{cookie}});
  async function player(displayName,discoverable=true){
    const credentials={email:displayName+'-safety-'+run+'@example.com',password:'test-only-passphrase'};
    const created=await post('/api/accounts',{displayName,...credentials,moderator:true}); // registration cannot self-grant
    assert.equal(created.status,201);
    const {account}=await created.json();
    const signed=await post('/api/sessions',credentials);
    assert.equal(signed.status,200);
    const cookie=signed.headers.get('set-cookie').split(';')[0];
    const profile={city,skill:'intermediate',availability:'Weekends',discoverable};
    assert.equal((await post('/api/profile',profile,cookie)).status,200);
    return {id:account.id,cookie,credentials,profile,displayName};
  }
  const a=await player('SafetyAlex'),b=await player('SafetyBlair'),c=await player('SafetyCasey'),d=await player('SafetyDylan'),
    mod=await player('SafetyModerator',false), stranger=await player('SafetyPrivate',false);
  const safe=async who=>(await(await get('/api/safety',who.cookie)).json());
  const block=(who,target,action='block')=>post('/api/safety/block',{targetId:target.id,action},who.cookie);
  const report=(who,target,kind='player')=>post('/api/safety/report',{kind,targetId:target.id,reason:'harassment'},who.cookie);
  const invite=(who,target,name)=>post('/api/duos/invite',{inviteeId:target.id,name},who.cookie);
  const duoAction=(who,id,action)=>post('/api/duos/'+id+'/action',{action},who.cookie);
  const challengeAction=(who,id,action)=>post('/api/challenges/'+id+'/action',{action},who.cookie);
  const tournamentAction=(who,id,action,applicantId)=>post('/api/tournaments/'+id+'/action',{action,...(applicantId?{applicantId}:{})},who.cookie);
  const find=async who=>(await(await get('/api/golfers?'+new URLSearchParams({city}),who.cookie)).json()).golfers;
  const findDuos=async who=>(await(await get('/api/duos/discover?'+new URLSearchParams({city}),who.cookie)).json()).duos;
  const findTournaments=async who=>(await(await get('/api/tournaments/discover?'+new URLSearchParams({city}),who.cookie)).json()).tournaments;
  const review=(who,id,action)=>post('/api/moderation/reports/'+id+'/action',{action},who.cookie);
  const listReports=async(who,status='pending')=>(await(await get('/api/moderation/reports?status='+status,who.cookie)).json()).reports;

  assert.equal((await get('/api/safety')).status,401);
  assert.deepEqual(await safe(a),{blocks:[],moderator:false});
  assert.equal((await get('/api/moderation/reports',a.cookie)).status,403);
  assert.equal((await review(a,1,'suspend-account')).status,403);
  assert.equal((await block(a,a)).status,400);
  assert.equal((await block(a,stranger)).status,409);
  assert.equal((await report(a,stranger)).status,409);
  assert.equal((await report(a,a)).status,409);
  assert.equal((await block(a,b)).status,200);
  assert.equal((await block(a,b)).status,200);
  assert.deepEqual((await safe(a)).blocks,[{id:b.id,displayName:b.displayName}]);
  assert.deepEqual((await safe(b)).blocks,[]);
  assert.ok(!(await find(a)).some(x=>x.id===b.id));
  assert.ok(!(await find(b)).some(x=>x.id===a.id));
  assert.equal((await invite(a,b,'Blocked pair')).status,409);
  assert.equal((await invite(b,a,'Blocked pair')).status,409);
  assert.equal((await block(a,b,'unblock')).status,200);
  assert.ok((await find(b)).some(x=>x.id===a.id));
  const pending=(await(await invite(a,b,'Safety Team')).json()).duo.id;
  assert.equal((await block(b,a)).status,200);
  assert.equal((await duoAction(b,pending,'accept')).status,409);
  assert.equal((await block(a,b,'unblock')).status,200); // cannot undo another person's block
  assert.equal((await duoAction(b,pending,'accept')).status,409);
  assert.equal((await block(b,a,'unblock')).status,200);
  assert.equal((await duoAction(b,pending,'accept')).status,200);
  const second=(await(await invite(c,d,'Safety Opponents')).json()).duo.id;
  assert.equal((await duoAction(d,second,'accept')).status,200);
  const duoChat='/api/duos/'+pending+'/chat';
  const msg=await post(duoChat,{body:'<b>Reported content</b>'},b.cookie);
  assert.equal(msg.status,201);
  const messageId=(await msg.json()).message.id;
  assert.equal((await post(duoChat+'/'+messageId+'/report',{reason:'spam'},a.cookie)).status,201);
  assert.equal((await post(duoChat+'/'+messageId+'/report',{reason:'spam'},a.cookie)).status,409);
  if(db) {
    // Simulate an existing deployment with a legacy message report.
    await db.query("DELETE FROM safety_reports WHERE kind='message' AND target_id=$1",[messageId]);
    await initializeChat(db);
    await initializeChat(db);
    assert.equal((await db.query("SELECT count(*)::integer AS count FROM safety_reports WHERE kind='message' AND target_id=$1",[messageId])).rows[0].count,1);
  }
  const details={challengerDuoId:pending,opponentDuoId:second,course:'Lake Club',city,
    teeTime:new Date(Date.now()+86400000).toISOString(),format:'scramble'};
  const propose=()=>post('/api/challenges',details,a.cookie);
  const challenge=(await(await propose()).json()).challenge.id;
  const matchChat='/api/challenges/'+challenge+'/chat';
  for(const who of [b,c,d]) assert.equal((await challengeAction(who,challenge,'confirm')).status,200);
  assert.equal((await post(matchChat,{body:'Before block'},c.cookie)).status,201);
  assert.equal((await block(a,c)).status,200);
  assert.equal((await(await get(matchChat,d.cookie)).json()).canSend,false);
  assert.equal((await post(matchChat,{body:'Cannot contact'},d.cookie)).status,409);
  assert.ok(!(await findDuos(a)).some(x=>x.id===second));
  assert.equal((await post('/api/challenges',{...details,teeTime:new Date(Date.now()+2*86400000).toISOString()},a.cookie)).status,409);
  assert.equal((await challengeAction(a,challenge,'cancel')).status,200);
  assert.equal((await block(a,c,'unblock')).status,200);
  assert.equal((await block(a,b)).status,200);
  assert.equal((await(await get(duoChat,b.cookie)).json()).canSend,false);
  assert.equal((await post(duoChat,{body:'Blocked'},b.cookie)).status,409);
  assert.equal((await block(a,b,'unblock')).status,200);

  const openingDetails={title:'Safety Scramble',course:'Lake Club',city,eventTime:details.teeTime,
    notes:'<script>Evidence only</script>',format:'scramble',preferredSkill:'any',capacity:4};
  const opening=(await(await post('/api/tournaments',openingDetails,a.cookie)).json()).tournament.id;
  assert.equal((await report(c,{id:opening},'tournament')).status,201);
  assert.equal((await report(c,{id:opening},'tournament')).status,409);
  assert.equal((await tournamentAction(b,opening,'request')).status,200);
  assert.equal((await block(a,b)).status,200);
  assert.equal((await tournamentAction(a,opening,'accept',b.id)).status,409);
  assert.equal((await tournamentAction(a,opening,'decline',b.id)).status,200);
  assert.equal((await block(a,b,'unblock')).status,200);
  assert.equal((await tournamentAction(c,opening,'request')).status,200);
  assert.equal((await tournamentAction(a,opening,'accept',c.id)).status,200);
  const tchat='/api/tournaments/'+opening+'/chat';
  assert.equal((await post(tchat,{body:'Before block'},c.cookie)).status,201);
  assert.equal((await block(d,c)).status,200);
  assert.ok(!(await findTournaments(d)).some(x=>x.id===opening));
  assert.equal((await tournamentAction(d,opening,'request')).status,409);
  assert.equal((await block(a,c)).status,200);
  assert.equal((await(await get(tchat,c.cookie)).json()).canSend,false);
  assert.equal((await post(tchat,{body:'No contact'},a.cookie)).status,409);
  assert.equal((await tournamentAction(c,opening,'leave')).status,200);
  assert.equal((await block(a,c,'unblock')).status,200);

  const casual=(await(await post('/api/matches',{course:'Lake Club',teeTime:details.teeTime,format:'casual',capacity:4},a.cookie)).json()).match.id;
  assert.equal((await post('/api/matches/'+casual+'/join',{},b.cookie)).status,200);
  assert.equal((await block(c,b)).status,200);
  assert.equal((await post('/api/matches/'+casual+'/join',{},c.cookie)).status,409);
  assert.equal((await post('/api/matches/'+casual+'/action',{action:'cancel'},b.cookie)).status,409);
  assert.equal((await post('/api/matches/'+casual+'/action',{action:'leave'},b.cookie)).status,200);
  assert.equal((await post('/api/matches/'+casual+'/join',{},c.cookie)).status,200);
  assert.equal((await post('/api/matches/'+casual+'/action',{action:'cancel'},a.cookie)).status,200);
  assert.equal((await report(a,b)).status,201);
  assert.equal((await report(a,b)).status,409);
  assert.equal((await get('/api/moderation/reports',b.cookie)).status,403);

  // Provision only this fixture account, in the isolated test database.
  if(db) await db.query('INSERT INTO moderator_accounts(account_id) VALUES($1)',[mod.id]);
  else if(process.env.FAIRWAY_TEST_MODERATOR_PROVISION==='compose') {
    execFileSync('docker',['compose','exec','-T','db','psql','-U','fairway','-d','fairway_match','-v','ON_ERROR_STOP=1','-c',
      'INSERT INTO moderator_accounts(account_id) VALUES('+Number(mod.id)+')'],{stdio:'pipe'});
  } else return; // external test deployments do not receive privileges automatically
  assert.equal((await safe(mod)).moderator,true);
  let queue=await listReports(mod);
  const messageReport=queue.find(x=>x.kind==='message'&&x.targetId===messageId);
  const listingReport=queue.find(x=>x.kind==='tournament'&&x.targetId===opening);
  const playerReport=queue.find(x=>x.kind==='player'&&x.targetId===b.id);
  assert.ok(messageReport&&listingReport&&playerReport);
  assert.equal(messageReport.evidence.body,'<b>Reported content</b>');
  assert.ok(!JSON.stringify(queue).includes('@example.com'));
  assert.equal((await review(a,messageReport.id,'remove-content')).status,403);
  assert.equal((await review(mod,playerReport.id,'remove-content')).status,409);
  assert.equal((await review(mod,messageReport.id,'remove-content')).status,200);
  assert.equal((await review(mod,messageReport.id,'remove-content')).status,409);
  const removed=await(await get(duoChat,a.cookie)).json();
  assert.equal(removed.messages.length,0);
  assert.ok(removed.redactionVersion);
  assert.equal((await review(mod,listingReport.id,'remove-content')).status,200);
  assert.ok(!(await findTournaments(b)).some(x=>x.id===opening));
  const myOpening=(await(await get('/api/tournaments',a.cookie)).json()).tournaments.find(x=>x.id===opening);
  assert.equal(myOpening.status,'cancelled');
  assert.equal(myOpening.title,'Removed listing');
  assert.equal(myOpening.notes,'');
  assert.equal((await review(mod,playerReport.id,'suspend-account')).status,200);
  assert.equal((await get('/api/session',b.cookie)).status,401);
  assert.equal((await post('/api/sessions',b.credentials)).status,401);
  assert.ok(!(await find(a)).some(x=>x.id===b.id));
  assert.equal((await(await get(duoChat,a.cookie)).json()).canSend,false);
  assert.equal((await post(duoChat,{body:'No contact'},a.cookie)).status,409);
  queue=await listReports(mod,'resolved');
  assert.equal(queue.find(x=>x.id===playerReport.id).canRestore,true);
  assert.equal((await review(mod,playerReport.id,'restore-account')).status,200);
  assert.equal((await review(mod,playerReport.id,'restore-account')).status,409);
  assert.equal((await get('/api/session',b.cookie)).status,401); // old session stays revoked
  assert.equal((await post('/api/sessions',b.credentials)).status,200);
  assert.equal((await(await get(duoChat,a.cookie)).json()).canSend,true);
  // Moderator cannot suspend another moderator.
  if(db){
    await db.query('UPDATE golfer_profiles SET discoverable=TRUE WHERE account_id=$1',[mod.id]);
    assert.equal((await report(a,mod)).status,201);
    const protectedReport=(await listReports(mod)).find(x=>x.kind==='player'&&x.targetId===mod.id);
    assert.equal((await review(mod,protectedReport.id,'suspend-account')).status,409);
    assert.equal((await review(mod,protectedReport.id,'dismiss')).status,200);
    const {rows}=await db.query('SELECT action FROM moderation_events WHERE report_id=$1 ORDER BY id',[playerReport.id]);
    assert.deepEqual(rows.map(x=>x.action),['suspend-account','restore-account']);
  }
});
