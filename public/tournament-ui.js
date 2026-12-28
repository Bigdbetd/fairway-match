const formats = {scramble:'Scramble','best-ball':'Best ball','stroke-play':'Stroke play','match-play':'Match play',other:'Other format'};
const states = {open:'Recruiting',full:'Team full',past:'Past event',cancelled:'Cancelled'};
const roles = {host:'Hosting',member:'Team member',pending:'Request pending',closed:'No longer joining'};

export function setupTournaments(request, openChat, refreshChat, playerActions, listingAction) {
  const create = document.querySelector('#tournament-create');
  const search = document.querySelector('#tournament-search');
  const mine = document.querySelector('#my-tournaments');
  const results = document.querySelector('#tournament-results');
  const status = document.querySelector('#tournament-status');
  const searchStatus = document.querySelector('#tournament-search-status');
  let epoch = 0, listId = 0, searchId = 0, signedIn = false, searched = false;
  document.querySelector('#tournament-timezone').textContent =
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'device local time';

  function reset(active) {
    epoch++; listId++; searchId++;
    signedIn = active;
    searched = false;
    create.reset(); search.reset();
    create.querySelector('button').disabled = false;
    search.querySelector('button').disabled = false;
    mine.replaceChildren(); results.replaceChildren();
    status.textContent = ''; searchStatus.textContent = '';
  }

  function line(parent, text, className) {
    const p = document.createElement('p');
    p.textContent = text;
    if (className) p.className = className;
    parent.append(p);
  }

  function button(parent, label, handler) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.addEventListener('click', () => handler(el));
    parent.append(el);
  }

  function action(parent, opening, label, actionName, applicantId) {
    button(parent, label, async el => {
      if (['cancel','leave'].includes(actionName) && !window.confirm(
        actionName === 'cancel' ? 'Cancel this recruitment listing? This does not cancel the actual event.' :
        'Leave this team? You will lose access to the team chat.')) return;
      if (actionName === 'request' && !window.confirm('Share your display name with the host and request to join? Approved members can see the existing team conversation.')) return;
      const generation = epoch;
      el.disabled = true;
      try {
        await request('/api/tournaments/' + opening.id + '/action',
          applicantId === undefined ? {action:actionName} : {action:actionName, applicantId});
        if (generation !== epoch) return;
        status.textContent = actionName === 'request' ? 'Request sent to the host.' : 'Tournament updated.';
        await Promise.all([refresh(), searched ? discover() : Promise.resolve(), refreshChat()]);
      } catch (error) {
        if (generation === epoch) status.textContent = error.message;
      } finally { el.disabled = false; }
    });
  }

  function card(opening, isMine) {
    const li = document.createElement('li');
    const title = document.createElement('h3');
    title.textContent = opening.title;
    li.append(title);
    line(li, opening.course + ' · ' + opening.city);
    line(li, new Date(opening.eventTime).toLocaleString() + ' · ' + formats[opening.format]);
    line(li, opening.playerCount + '/' + opening.capacity + ' players · ' + states[opening.status], 'tournament-state');
    line(li, 'Host: ' + opening.hostName + ' · ' + (opening.preferredSkill === 'any' ? 'All skill levels' : opening.preferredSkill + ' preferred'));
    if (opening.notes) line(li, opening.notes, 'tournament-notes');
    playerActions(li,opening.hostId,opening.hostName);
    listingAction(li,opening.id,opening.title,opening.hostId);
    if (opening.contactRestricted) line(li,'Contact restricted.');
    if (!isMine) {
      action(li, opening, 'Request to join', 'request');
      return li;
    }
    line(li, roles[opening.role], 'tournament-state');
    const active = ['open','full'].includes(opening.status);
    if (opening.role === 'host' || opening.role === 'member') {
      if (opening.members.length) line(li, 'Teammates: ' + opening.members.map(m => m.displayName).join(', '));
      for (const member of opening.members) playerActions(li,member.id,member.displayName);
      button(li, 'Tournament team chat', () => openChat('tournament', opening.id, opening.title));
    }
    if (active && opening.role === 'host') {
      for (const applicant of opening.applicants) {
        const row = document.createElement('div');
        row.className = 'tournament-applicant';
        line(row, applicant.displayName + (applicant.skill ? ' · ' + applicant.skill : ''));
        if (opening.status === 'open' && !applicant.contactRestricted) action(row, opening, 'Accept', 'accept', applicant.id);
        playerActions(row,applicant.id,applicant.displayName);
        action(row, opening, 'Decline', 'decline', applicant.id);
        li.append(row);
      }
      action(li, opening, 'Cancel listing', 'cancel');
    }
    if (active && opening.role === 'pending') action(li, opening, 'Withdraw request', 'withdraw');
    if (active && opening.role === 'member') action(li, opening, 'Leave team', 'leave');
    return li;
  }

  async function refresh() {
    if (!signedIn) return;
    const generation = epoch, id = ++listId;
    try {
      const {tournaments} = await request('/api/tournaments');
      if (generation !== epoch || id !== listId) return;
      mine.replaceChildren(...tournaments.map(t => card(t,true)));
      if (!tournaments.length) {
        const empty = document.createElement('li');
        empty.textContent = 'You have no tournament listings or requests yet.';
        mine.append(empty);
      }
    } catch (error) {
      if (generation === epoch && id === listId) status.textContent = error.message;
    }
  }

  async function discover() {
    if (!signedIn) return;
    searched = true;
    const generation = epoch, id = ++searchId;
    const submit = search.querySelector('button');
    submit.disabled = true;
    searchStatus.textContent = 'Searching…';
    results.replaceChildren();
    try {
      const filters = new URLSearchParams(new FormData(search));
      const {tournaments} = await request('/api/tournaments/discover?' + filters);
      if (generation !== epoch || id !== searchId) return;
      results.replaceChildren(...tournaments.map(t => card(t,false)));
      searchStatus.textContent = tournaments.length ? '' : 'No open tournaments match these filters.';
    } catch (error) {
      if (generation === epoch && id === searchId) searchStatus.textContent = error.message;
    } finally {
      if (generation === epoch && id === searchId) submit.disabled = false;
    }
  }

  create.addEventListener('submit', async event => {
    event.preventDefault();
    if (!signedIn) return;
    const generation = epoch;
    const submit = create.querySelector('button');
    const fields = Object.fromEntries(new FormData(create));
    submit.disabled = true;
    try {
      await request('/api/tournaments', {...fields, eventTime:new Date(fields.eventTime).toISOString(),capacity:Number(fields.capacity)});
      if (generation !== epoch) return;
      create.reset();
      status.textContent = 'Tournament opening posted.';
      await Promise.all([refresh(), searched ? discover() : Promise.resolve()]);
    } catch (error) {
      if (generation === epoch) status.textContent = error.message;
    } finally { submit.disabled = false; }
  });
  search.addEventListener('submit', e => { e.preventDefault(); discover(); });
  document.querySelector('#refresh-tournaments').addEventListener('click', refresh);
  return {reset, refresh, clearSearch: () => { searched=false; searchId++; results.replaceChildren(); searchStatus.textContent=''; search.querySelector('button').disabled=false; }};
}
