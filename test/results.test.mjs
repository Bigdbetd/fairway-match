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

test('only all-four verified score revisions count once toward player and duo rankings', async t => {
  let base=process.env.FAIRWAY_TEST_URL;
  let db;
  if(!base) {
    db=new PGlite();
    t.after(()=>db.close());
    await initializeAccounts(db); await initializeMatches(db); await initializeProfiles(db);
    await initializeDuos(db); await initializeChallenges(db); await initializeChallenges(db);
    const server=createApp(db).listen(0,'127.0.0.1');
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    await once(server,'listening'); base='http://127.0.0.1:'+server.address().port;
  }
  const run=Date.now();
  const city='Rankingville '+run+', AL';
  const post=(path,body,cookie='')=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',cookie},body:JSON.stringify(body)});
  const get=(path,cookie='')=>fetch(base+path,{headers:{cookie}});
  async function player(displayName) {
    const credentials={email:displayName+'-result-'+run+'@example.com',password:'test-only-passphrase'};
    const created=await post('/api/accounts',{...credentials,displayName});
    assert.equal(created.status,201);
    const {account}=await created.json();
    const signed=await post('/api/sessions',credentials);
    assert.equal(signed.status,200);
    const cookie=signed.headers.get('set-cookie').split(';')[0];
    const profile={city,skill:'intermediate',availability:'Weekends',discoverable:true};
    assert.equal((await post('/api/profile',profile,cookie)).status,200);
    return {id:account.id,cookie,profile,displayName};
  }
  const a=await player('RankAlex'),b=await player('RankBlair'),c=await player('RankCasey'),d=await player('RankDylan'), outsider=await player('RankOutside');
  async function duo(a,b,name) {
    const res=await post('/api/duos/invite',{inviteeId:b.id,name},a.cookie);
    assert.equal(res.status,201);
    const {duo}=await res.json();
    assert.equal((await post('/api/duos/'+duo.id+'/action',{action:'accept'},b.cookie)).status,200);
    return duo.id;
  }
  const first=await duo(a,b,'Ranking Green Team'), second=await duo(c,d,'Ranking Pin Seekers');
  const action=(who,id,action)=>post('/api/challenges/'+id+'/action',{action},who.cookie);
  async function propose(format,tee,confirm=true) {
    const response=await post('/api/challenges',{challengerDuoId:first,opponentDuoId:second,
      course:'Lake Club',city,teeTime:new Date(tee).toISOString(),format},a.cookie);
    assert.equal(response.status,201);
    const id=(await response.json()).challenge.id;
    if(confirm) {
      for(const who of [b,c,d]) assert.equal((await action(who,id,'confirm')).status,200);
    }
    return id;
  }
  const tee=Date.now()+(db?60000:20000);
  const one=await propose('scramble',tee), two=await propose('match-play',tee+1000),
    three=await propose('best-ball',tee+2000), pending=await propose('scramble',tee+3000,false),
    cancelled=await propose('stroke-play',tee+4000), future=await propose('stroke-play',Date.now()+86400000);
  assert.equal((await action(a,cancelled,'cancel')).status,200);

  const score={holes:18,challengerScore:72,opponentScore:75,expectedRevision:0};
  const submit=(who,id,input=score)=>post('/api/challenges/'+id+'/result',input,who.cookie);
  const resultAction=(who,id,action,revision,reason)=>post('/api/challenges/'+id+'/result/action',
    {action,revision,...(reason?{reason}:{})},who.cookie);
  const list=async who=>(await(await get('/api/challenges',who.cookie)).json()).challenges;
  const match=async(who,id)=>(await list(who)).find(x=>x.id===id);
  const records=async who=>(await(await get('/api/records',who.cookie)).json());
  const leaderboard=async(who,location=city)=>(await(await get('/api/leaderboards?'+new URLSearchParams({city:location}),who.cookie)).json());
  const zero={played:0,wins:0,losses:0,ties:0,points:0};
  assert.equal((await get('/api/records')).status,401);
  assert.equal((await get('/api/leaderboards')).status,401);
  assert.deepEqual((await records(a)).player,zero);
  assert.equal((await records(a)).teams[0].played,0);
  assert.deepEqual(await leaderboard(a),{players:[],teams:[]});
  assert.equal((await submit(a,future)).status,409);
  assert.equal((await match(a,one)).canSubmitResult,false);
  if(db) {
    for(const [i,id] of [one,two,three,pending,cancelled].entries())
      await db.query("UPDATE duo_challenges SET tee_time=CURRENT_TIMESTAMP - ($2::integer * INTERVAL '1 minute') WHERE id=$1",[id,i+1]);
  } else {
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,tee+4500-Date.now())));
  }
  assert.equal((await match(a,one)).canSubmitResult,true);
  assert.equal((await submit(a,pending)).status,409);
  assert.equal((await submit(a,cancelled)).status,409);
  assert.equal((await submit(outsider,one)).status,409);
  assert.equal((await resultAction(outsider,one,'confirm',1)).status,409);
  assert.equal((await post('/api/challenges/'+one+'/result',score)).status,401);
  for(const invalid of [{holes:12},{challengerScore:2},{opponentScore:501},{challengerScore:72.5},{stake:10},{expectedRevision:-1},{winner:'challenger'}]){
    assert.equal((await submit(a,one,{...score,...invalid})).status,400,JSON.stringify(invalid));
  }
  assert.equal((await submit(a,two,{...score,challengerScore:12,opponentScore:8})).status,400);
  assert.equal((await submit(a,one,{...score,expectedRevision:2})).status,409);
  const concurrent=await Promise.all([submit(a,one),submit(b,one)]);
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[201,409]);
  const original=concurrent[0].status===201?a:b;
  const mate=original===a?b:a;
  let result=(await match(original,one)).result;
  assert.equal(result.revision,1);
  assert.equal(result.status,'pending');
  assert.equal(result.approvalCount,1);
  assert.equal(result.hasApproved,true);
  assert.equal(result.submittedBy,original.displayName);
  assert.equal((await match(mate,one)).result.hasApproved,false);
  assert.equal((await match(outsider,one)),undefined);
  assert.equal((await resultAction(original,one,'confirm',1)).status,409);
  assert.equal((await resultAction(c,one,'dispute',1,'invalid')).status,400);
  assert.equal((await resultAction(mate,one,'confirm',1)).status,200);
  assert.deepEqual((await records(a)).player,zero);
  assert.equal((await resultAction(c,one,'dispute',1,'score-mismatch')).status,200);
  assert.equal((await match(a,one)).result.disputeReason,'score-mismatch');
  assert.equal((await resultAction(d,one,'confirm',1)).status,409);
  assert.equal((await submit(a,one)).status,409);
  assert.deepEqual(await leaderboard(a),{players:[],teams:[]});
  const revision={...score,challengerScore:70,opponentScore:73,expectedRevision:1};
  assert.equal((await submit(c,one,revision)).status,201);
  assert.equal((await submit(a,one,revision)).status,409);
  result=(await match(c,one)).result;
  assert.equal(result.revision,2);
  assert.equal(result.challengerScore,70);
  assert.equal(result.approvalCount,1);
  assert.equal((await resultAction(a,one,'confirm',1)).status,409);
  const approvals=await Promise.all([a,b,d].map(who=>resultAction(who,one,'confirm',2)));
  assert.deepEqual(approvals.map(r=>r.status),[200,200,200]);
  result=(await match(d,one)).result;
  assert.equal(result.status,'verified');
  assert.equal(result.approvalCount,4);
  assert.equal(result.winner,'challenger');
  assert.ok(result.verifiedAt);
  assert.equal((await resultAction(a,one,'confirm',2)).status,409);
  assert.equal((await resultAction(d,one,'dispute',2,'other')).status,409);
  assert.equal((await submit(c,one,{...revision,expectedRevision:2})).status,409);
  const win={played:1,wins:1,losses:0,ties:0,points:3}, loss={played:1,wins:0,losses:1,ties:0,points:0};
  for(const who of [a,b]) assert.deepEqual((await records(who)).player,win);
  for(const who of [c,d]) assert.deepEqual((await records(who)).player,loss);
  assert.deepEqual((await records(outsider)).player,zero);
  const board=await leaderboard(outsider);
  assert.equal(board.players.length,4);
  assert.equal(board.teams.length,2);
  assert.deepEqual(board.players.slice(0,2).map(x=>x.rank),[1,1]);
  assert.equal(board.teams[0].name,'Ranking Green Team');
  assert.equal(board.teams[0].points,3);
  assert.equal(board.teams[1].points,0);
  assert.deepEqual(await leaderboard(a,'no match'),{players:[],teams:[]});

  async function verify(id,input) {
    assert.equal((await submit(a,id,input)).status,201);
    const checks=await Promise.all([b,c,d].map(who=>resultAction(who,id,'confirm',1)));
    assert.deepEqual(checks.map(r=>r.status),[200,200,200]);
  }
  // In match play, higher holes won wins, unlike lower gross stroke totals.
  // End a duo after these matches began: historical scores and player records remain valid.
  assert.equal((await post('/api/duos/'+second+'/action',{action:'end'},c.cookie)).status,200);
  assert.equal((await match(a,future)).status,'cancelled');
  assert.equal((await submit(a,future)).status,409);
  assert.equal((await match(c,two)).canSubmitResult,true);
  await verify(two,{holes:9,challengerScore:2,opponentScore:4,expectedRevision:0});
  assert.equal((await match(a,two)).result.winner,'opponent');
  await verify(three,{holes:18,challengerScore:73,opponentScore:73,expectedRevision:0});
  assert.equal((await match(a,three)).result.winner,'tie');
  for(const who of [a,b,c,d]) {
    const mine=await records(who);
    const total={played:3,wins:1,losses:1,ties:1,points:4};
    assert.deepEqual(mine.player,total);
    for (const [key,value] of Object.entries(total)) assert.equal(mine.teams[0][key],value);
  }
  assert.equal((await leaderboard(a)).teams.length,1); // ended duo not publicly ranked
  assert.equal((await post('/api/profile',{...b.profile,discoverable:false},b.cookie)).status,200);
  const privateBoard=await leaderboard(outsider);
  assert.equal(privateBoard.players.length,3);
  assert.ok(!privateBoard.players.some(p=>p.displayName===b.displayName));
  assert.equal(privateBoard.teams.length,0);
  assert.equal((await records(b)).player.points,4); // personal record retained
  assert.equal((await get('/api/leaderboards?city=a&city=b',a.cookie)).status,400);
  if(db){
    const audit=(await db.query('SELECT action, snapshot FROM challenge_result_events WHERE challenge_id=$1 ORDER BY id',[one])).rows;
    assert.deepEqual(audit.map(x=>x.action),['submit','confirm','dispute','submit','confirm','confirm','confirm']);
    assert.equal(audit[0].snapshot.revision,1);
    assert.equal(audit.at(-1).snapshot.status,'verified');
  }
});
