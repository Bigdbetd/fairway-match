import { setupChallenges } from './challenge-ui.js';
import { setupChat } from './chat-ui.js';

// Built-in web preview for the first competitive matchmaking workflow.
export function setupDuos(request, refreshRankings, playerActions) {
  const chatUI = setupChat(request, playerActions);
  const challengeUI = setupChallenges(request, chatUI.open, refreshRankings, playerActions);
  const inviteForm = document.querySelector('#duo-invite');
  const selectedPartner = document.querySelector('#duo-partner');
  const myList = document.querySelector('#my-duos');
  const duoStatus = document.querySelector('#duo-status');
  const searchForm = document.querySelector('#duo-search');
  const results = document.querySelector('#duo-results');
  const searchStatus = document.querySelector('#duo-search-status');
  let partnerId = null;
  let epoch = 0;
  let refreshId = 0;
  let searchId = 0;
  let signedIn = false;

  function hideInvite() {
    partnerId = null;
    inviteForm.reset();
    inviteForm.hidden = true;
    selectedPartner.textContent = '';
  }

  function reset(active) {
    epoch++;
    refreshId++;
    searchId++;
    signedIn = active;
    challengeUI.reset(active);
    chatUI.reset(active);
    hideInvite();
    myList.replaceChildren();
    duoStatus.textContent = '';
    searchForm.reset();
    results.replaceChildren();
    searchStatus.textContent = '';
  }

  function choosePartner(golfer) {
    if (!signedIn) return;
    partnerId = golfer.id;
    inviteForm.reset();
    selectedPartner.textContent = golfer.displayName;
    inviteForm.hidden = false;
    inviteForm.elements.name.focus();
  }

  function addAction(item, duo, action, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', async () => {
      if (action === 'end' && !window.confirm('End this duo? You can invite this golfer again later.')) return;
      const generation = epoch;
      button.disabled = true;
      try {
        await request(`/api/duos/${duo.id}/action`, { action });
        if (generation !== epoch) return;
        duoStatus.textContent = 'Duo updated.';
        await Promise.all([refreshMyDuos(), challengeUI.refresh(), chatUI.refresh(), refreshRankings()]);
      } catch (error) {
        if (generation === epoch) duoStatus.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
    item.append(button);
  }

  const statusNames = {
    pending: 'Pending', active: 'Active', declined: 'Declined',
    withdrawn: 'Withdrawn', ended: 'Ended'
  };

  async function refreshMyDuos() {
    const generation = epoch;
    const id = ++refreshId;
    try {
      const { duos } = await request('/api/duos');
      if (!signedIn || generation !== epoch || id !== refreshId) return;
      challengeUI.setDuos(duos);
      myList.replaceChildren();
      if (!duos.length) {
        const item = document.createElement('li');
        item.textContent = 'No duos yet. Find a golfer and send an invitation.';
        myList.append(item);
      }
      for (const duo of duos) {
        const item = document.createElement('li');
        const line = document.createElement('p');
        const direction = duo.status === 'pending' ?
          (duo.invitedByMe ? ' · Invitation sent' : ' · Invitation received') : '';
        line.textContent = `${duo.name} · ${duo.partnerName} · ${statusNames[duo.status]}${direction}`;
        item.append(line);
        if (duo.contactRestricted) { const notice=document.createElement('p'); notice.textContent='Contact restricted'; item.append(notice); }
        playerActions(item,duo.partnerId,duo.partnerName);
        if (duo.status === 'pending' && duo.invitedByMe) {
          addAction(item, duo, 'withdraw', 'Withdraw');
        } else if (duo.status === 'pending') {
          if (!duo.contactRestricted) addAction(item, duo, 'accept', 'Accept');
          addAction(item, duo, 'decline', 'Decline');
        } else if (duo.status === 'active') {
          addAction(item, duo, 'end', 'End duo');
        }
        if (['active', 'ended'].includes(duo.status)) {
          const chat = document.createElement('button');
          chat.type = 'button';
          chat.textContent = 'Team chat';
          chat.addEventListener('click', () => chatUI.open('duo', duo.id, duo.name));
          item.append(chat);
        }
        myList.append(item);
      }
    } catch (error) {
      if (signedIn && generation === epoch && id === refreshId) duoStatus.textContent = error.message;
    }
  }

  inviteForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!partnerId || !signedIn) return;
    const generation = epoch;
    const chosenPartner = partnerId;
    const button = inviteForm.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await request('/api/duos/invite', { inviteeId: chosenPartner, name: inviteForm.elements.name.value });
      if (generation !== epoch) return;
      if (partnerId === chosenPartner) hideInvite();
      duoStatus.textContent = 'Duo invitation sent.';
      await refreshMyDuos();
    } catch (error) {
      if (generation === epoch) duoStatus.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  document.querySelector('#cancel-duo-invite').addEventListener('click', hideInvite);
  document.querySelector('#refresh-duos').addEventListener('click', refreshMyDuos);

  searchForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!signedIn) return;
    const generation = epoch;
    const id = ++searchId;
    const button = searchForm.querySelector('button');
    button.disabled = true;
    results.replaceChildren();
    searchStatus.textContent = 'Searching…';
    try {
      const filters = new URLSearchParams(new FormData(searchForm));
      const { duos } = await request(`/api/duos/discover?${filters}`);
      if (!signedIn || generation !== epoch || id !== searchId) return;
      searchStatus.textContent = duos.length ? '' : 'No matching duos have opted into discovery.';
      for (const duo of duos) {
        const item = document.createElement('li');
        const name = document.createElement('strong');
        name.textContent = duo.name;
        const members = document.createElement('p');
        members.textContent = `${duo.firstName} (${duo.firstCity}, ${duo.firstSkill}) · ${duo.secondName} (${duo.secondCity}, ${duo.secondSkill})`;
        const challenge = document.createElement('button');
        challenge.type = 'button';
        challenge.textContent = 'Challenge duo';
        challenge.addEventListener('click', () => challengeUI.chooseOpponent(duo));
        item.append(name, members, challenge);
        results.append(item);
      }
    } catch (error) {
      if (signedIn && generation === epoch && id === searchId) searchStatus.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  return { reset, choosePartner, refreshMyDuos, refreshChallenges: challengeUI.refresh, openChat: chatUI.open, refreshChat: chatUI.refresh, clearSearch: () => { searchId++; hideInvite(); results.replaceChildren(); searchStatus.textContent=''; } };
}
