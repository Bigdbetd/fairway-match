// Participant-confirmed competitive records, not a handicap or skill rating.
export function setupRankings(request) {
  const personal = document.querySelector('#rank-personal');
  const teamRecords = document.querySelector('#rank-my-teams');
  const players = document.querySelector('#rank-players');
  const teams = document.querySelector('#rank-teams');
  const status = document.querySelector('#rank-status');
  const filters = document.querySelector('#rank-filter');
  let active = false, epoch = 0, requestId = 0;

  function reset(signedIn) {
    active = signedIn; epoch++; requestId++;
    for (const el of [personal,teamRecords,players,teams]) el.replaceChildren();
    filters.reset();
    filters.querySelector('button').disabled = false;
    status.textContent = '';
  }
  function text(parent,tag,value,className) {
    const el=document.createElement(tag);
    el.textContent=value;
    if (className) el.className=className;
    parent.append(el);
    return el;
  }
  function stats(record) {
    return record.wins + 'W · ' + record.losses + 'L · ' + record.ties + 'T';
  }
  function metrics(record) {
    personal.replaceChildren();
    for (const [value,label] of [[record.played,'Played'],[record.wins,'Wins'],[record.losses,'Losses'],[record.ties,'Ties'],[record.points,'Points']]) {
      const tile=document.createElement('div');
      text(tile,'strong',String(value)); text(tile,'span',label);
      personal.append(tile);
    }
  }
  function render(list, records, ranked, kind) {
    list.replaceChildren();
    if (!records.length) {
      text(list,'li',ranked ? 'No verified results match this filter yet.' : 'No accepted duos yet.');
      return;
    }
    for (const record of records) {
      const item=document.createElement('li');
      item.className='record-row';
      if (ranked) text(item,'strong','#'+record.rank,'record-rank');
      const middle=document.createElement('div');
      text(middle,'strong',kind==='player'?record.displayName:record.name);
      const location=ranked ? kind==='player' ? record.city :
        [...new Set([record.firstCity,record.secondCity])].join(' / ') : record.status==='ended'?'Ended duo':'Active duo';
      text(middle,'p',location,'record-location');
      text(middle,'p',stats(record)+' · '+record.played+' played');
      item.append(middle);
      const points=document.createElement('div');
      text(points,'strong',String(record.points)); text(points,'span','pts');
      points.className='record-points';
      item.append(points);
      list.append(item);
    }
  }
  async function refresh() {
    if (!active) return;
    const generation=epoch, id=++requestId;
    const submit=filters.querySelector('button');
    submit.disabled=true;
    status.textContent='Refreshing records…';
    try {
      const params=new URLSearchParams(new FormData(filters));
      const [mine, rankings]=await Promise.all([request('/api/records'),request('/api/leaderboards?'+params)]);
      if (generation!==epoch || id!==requestId) return;
      metrics(mine.player);
      render(teamRecords,mine.teams,false,'team');
      render(players,rankings.players,true,'player');
      render(teams,rankings.teams,true,'team');
      status.textContent='';
    } catch(error) {
      if (generation===epoch && id===requestId) status.textContent=error.message;
    } finally {
      if (generation===epoch && id===requestId) submit.disabled=false;
    }
  }
  filters.addEventListener('submit',event=>{event.preventDefault(); refresh();});
  return {reset,refresh};
}
