import { setupSafety } from './safety-ui.js';
import { setupRankings } from './ranking-ui.js';
import { setupTournaments } from './tournament-ui.js';
import { setupDuos } from './duo-ui.js';

const forms = document.querySelector('#forms');
const accountPanel = document.querySelector('#account');
const status = document.querySelector('#status');
const matchList = document.querySelector('#match-list');
const matchFilter = document.querySelector('#match-filter');
let upcomingMatches = [];
let matchRequest = 0;
const formatNames = { casual: 'Casual round', stroke: 'Stroke play', match: 'Match play' };
const signInForm = document.querySelector('#sign-in');

function showAccount(account) {
  forms.hidden = Boolean(account);
  accountPanel.hidden = !account;
  safetyUI.reset(account);
  rankingUI.reset(Boolean(account));
  duoUI.reset(Boolean(account));
  tournamentUI.reset(Boolean(account));
  if (!account) {
    matchRequest += 1;
    upcomingMatches = [];
    matchFilter.value = 'all';
    matchList.replaceChildren();
    profileForm.reset();
    searchForm.reset();
    golferResults.replaceChildren();
    profileStatus.textContent = '';
    searchStatus.textContent = '';
  }
  document.querySelector('#account-name').textContent = account ? `Welcome, ${account.displayName}` : '';
}

async function request(path, data) {
  const response = await fetch(path, data === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  if (response.status === 204) return {};
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && !accountPanel.hidden && path !== '/api/sessions') {
      showAccount();
      status.textContent = 'Your session is no longer available. Sign in again.';
    }
    throw new Error(result.error ?? 'Request failed');
  }
  return result;
}

const safetyUI = setupSafety(request, async () => {
  golferResults.replaceChildren();
  duoUI.clearSearch();
  tournamentUI.clearSearch();
  await Promise.all([refreshMatches(),duoUI.refreshMyDuos(),duoUI.refreshChallenges(),duoUI.refreshChat(),tournamentUI.refresh(),rankingUI.refresh()]);
});
const rankingUI = setupRankings(request);
const duoUI = setupDuos(request, rankingUI.refresh, safetyUI.playerActions);
const tournamentUI = setupTournaments(request, duoUI.openChat, duoUI.refreshChat, safetyUI.playerActions, safetyUI.listingAction);

function renderMatches() {
  const matches = upcomingMatches.filter((match) => {
    if (matchFilter.value === 'joined') return match.joined;
    if (matchFilter.value === 'open') return match.playerCount < match.capacity && !match.joined;
    return true;
  });
  matchList.replaceChildren();
  if (matches.length === 0) {
    const empty = document.createElement('li');
    empty.textContent = 'No upcoming matches match this filter.';
    matchList.append(empty);
  }
  for (const match of matches) {
    const item = document.createElement('li');
    const details = document.createElement('p');
    const teeTime = new Date(match.teeTime).toLocaleString();
    details.textContent = `${match.course} · ${teeTime} · ${formatNames[match.format]} · ${match.playerCount}/${match.capacity} players`;
    item.append(details);
    if (match.joined) {
      item.append(match.contactRestricted ? 'Joined · Contact restricted' : 'Joined');
      for (const golfer of match.roster) {
        const member=document.createElement('div');
        member.textContent=golfer.displayName;
        safetyUI.playerActions(member,golfer.id,golfer.displayName);
        item.append(member);
      }
      const leave=document.createElement('button');
      leave.type='button'; leave.textContent=match.organizedByMe?'Cancel round':'Leave round';
      leave.addEventListener('click',async()=>{
        if(!window.confirm(match.organizedByMe?'Cancel this round for all players?':'Leave this round?')) return;
        leave.disabled=true;
        try {
          await request('/api/matches/'+match.id+'/action',{action:match.organizedByMe?'cancel':'leave'});
          status.textContent='Round updated.';
          await refreshMatches();
        } catch(error) {status.textContent=error.message;}
        finally {leave.disabled=false;}
      });
      item.append(leave);
    } else {
      const join = document.createElement('button');
      join.type = 'button';
      join.textContent = 'Join match';
      join.addEventListener('click', async () => {
        join.disabled = true;
        try {
          await request(`/api/matches/${match.id}/join`, {});
          status.textContent = 'Match joined.';
        } catch (error) {
          status.textContent = error.message;
        }
        await refreshMatches();
        join.disabled = false;
      });
      item.append(join);
    }
    matchList.append(item);
  }
}

async function refreshMatches() {
  const requestId = ++matchRequest;
  try {
    const { matches } = await request('/api/matches');
    if (requestId !== matchRequest) return;
    upcomingMatches = matches;
    renderMatches();
  } catch (error) {
    status.textContent = error.message;
  }
}

matchFilter.addEventListener('change', renderMatches);
document.querySelector('#refresh-matches').addEventListener('click', refreshMatches);

function handleForm(selector, submit) {
  const form = document.querySelector(selector);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    status.textContent = '';
    try {
      await submit(Object.fromEntries(new FormData(form)));
      form.reset();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

const profileForm = document.querySelector('#profile');
const profileStatus = document.querySelector('#profile-status');
const searchForm = document.querySelector('#golfer-search');
const searchStatus = document.querySelector('#search-status');
const golferResults = document.querySelector('#golfer-results');

function fillProfile(profile) {
  profileForm.reset();
  if (!profile) return;
  for (const field of ['city', 'skill', 'availability']) {
    profileForm.elements[field].value = profile[field];
  }
  profileForm.elements.discoverable.checked = profile.discoverable;
}

async function loadProfile() {
  const save = profileForm.querySelector('button');
  save.disabled = true;
  try {
    const { profile } = await request('/api/profile');
    if (!accountPanel.hidden) fillProfile(profile);
  } catch (error) {
    profileStatus.textContent = error.message;
  } finally {
    save.disabled = false;
  }
}

profileForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(profileForm));
  const save = profileForm.querySelector('button');
  save.disabled = true;
  try {
    const { profile } = await request('/api/profile', { ...fields, discoverable: fields.discoverable === 'on' });
    if (!accountPanel.hidden) {
      fillProfile(profile);
      profileStatus.textContent = 'Profile saved.';
      await rankingUI.refresh();
    }
  } catch (error) {
    profileStatus.textContent = error.message;
  } finally {
    save.disabled = false;
  }
});

searchForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const search = searchForm.querySelector('button');
  search.disabled = true;
  golferResults.replaceChildren();
  searchStatus.textContent = 'Searching…';
  try {
    const filters = new URLSearchParams(new FormData(searchForm));
    const { golfers } = await request(`/api/golfers?${filters}`);
    if (accountPanel.hidden) return;
    searchStatus.textContent = golfers.length ? '' : 'No golfers match these filters.';
    for (const golfer of golfers) {
      const item = document.createElement('li');
      const details = document.createElement('p');
      details.textContent = [golfer.displayName, golfer.city, golfer.skill, golfer.availability].filter(Boolean).join(' · ');
      const invite = document.createElement('button');
      invite.type = 'button';
      invite.textContent = 'Invite to duo';
      invite.addEventListener('click', () => duoUI.choosePartner(golfer));
      item.append(details, invite);
      safetyUI.playerActions(item,golfer.id,golfer.displayName);
      golferResults.append(item);
    }
  } catch (error) {
    searchStatus.textContent = error.message;
  } finally {
    search.disabled = false;
  }
});

handleForm('#register', async (fields) => {
  await request('/api/accounts', fields);
  signInForm.elements.email.value = fields.email.trim().toLowerCase();
  status.textContent = 'Account created. Sign in with your new password.';
  signInForm.elements.password.focus();
});

handleForm('#sign-in', async (fields) => {
  const { account } = await request('/api/sessions', fields);
  showAccount(account);
  await Promise.all([loadProfile(), refreshMatches(), duoUI.refreshMyDuos(), duoUI.refreshChallenges(), tournamentUI.refresh(), rankingUI.refresh(), safetyUI.refresh()]);
});

handleForm('#create-match', async (fields) => {
  await request('/api/matches', {
    ...fields,
    teeTime: new Date(fields.teeTime).toISOString(),
    capacity: Number(fields.capacity)
  });
  status.textContent = 'Match created.';
  await refreshMatches();
});

document.querySelector('#sign-out').addEventListener('click', async () => {
  try {
    await request('/api/logout', {});
    showAccount();
    status.textContent = 'Signed out.';
  } catch (error) {
    status.textContent = error.message;
  }
});

const session = await fetch('/api/session').catch(() => null);
if (session?.ok) {
  const { account } = await session.json();
  showAccount(account);
  await Promise.all([loadProfile(), refreshMatches(), duoUI.refreshMyDuos(), duoUI.refreshChallenges(), tournamentUI.refresh(), rankingUI.refresh(), safetyUI.refresh()]);
} else {
  showAccount();
  if (session?.status !== 401) status.textContent = 'Account service is temporarily unavailable.';
}
