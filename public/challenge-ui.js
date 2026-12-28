// Non-cash 2v2 match proposal and unanimous confirmation preview.
export function setupChallenges(request, openChat) {
  const form = document.querySelector('#challenge-form');
  const opponent = document.querySelector('#challenge-opponent');
  const teamSelect = form.elements.challengerDuoId;
  const status = document.querySelector('#challenge-status');
  const list = document.querySelector('#challenge-list');
  document.querySelector('#challenge-timezone').textContent =
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'your device timezone';
  let opponentId = null;
  let activeDuos = [];
  let signedIn = false;
  let epoch = 0;
  let refreshId = 0;

  const statusNames = {
    pending: 'Awaiting confirmations', confirmed: 'Scheduled',
    cancelled: 'Cancelled', declined: 'Declined', expired: 'Expired'
  };
  const formats = {
    scramble: 'Scramble', 'best-ball': 'Best ball', 'match-play': 'Match play', 'stroke-play': 'Stroke play'
  };

  function closeForm() {
    opponentId = null;
    form.reset();
    form.hidden = true;
    opponent.textContent = '';
  }

  function setDuos(duos) {
    activeDuos = duos.filter(duo => duo.status === 'active');
    const previous = teamSelect.value;
    teamSelect.replaceChildren();
    for (const duo of activeDuos) {
      const option = document.createElement('option');
      option.value = String(duo.id);
      option.textContent = duo.name;
      teamSelect.append(option);
    }
    if (activeDuos.some(duo => String(duo.id) === previous)) teamSelect.value = previous;
    if (!activeDuos.length) closeForm();
  }

  function reset(active) {
    epoch++;
    refreshId++;
    signedIn = active;
    setDuos([]);
    closeForm();
    status.textContent = '';
    list.replaceChildren();
  }

  function chooseOpponent(duo) {
    if (!signedIn) return;
    const previousTeam = teamSelect.value;
    form.reset();
    if (activeDuos.some(item => String(item.id) === previousTeam)) teamSelect.value = previousTeam;
    if (!activeDuos.length) {
      status.textContent = 'Create or accept a duo before proposing a challenge.';
      status.scrollIntoView({ block: 'center' });
      return;
    }
    opponentId = duo.id;
    opponent.textContent = duo.name;
    form.hidden = false;
    status.textContent = '';
    teamSelect.focus();
  }

  function addAction(item, challenge, action, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', async () => {
      if (action === 'cancel' && !window.confirm('Cancel this challenge for all four golfers?')) return;
      const generation = epoch;
      button.disabled = true;
      try {
        await request(`/api/challenges/${challenge.id}/action`, { action });
        if (generation !== epoch) return;
        status.textContent = 'Challenge updated.';
        await refresh();
      } catch (error) {
        if (generation === epoch) status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
    item.append(button);
  }

  async function refresh() {
    const generation = epoch;
    const id = ++refreshId;
    try {
      const { challenges } = await request('/api/challenges');
      if (!signedIn || epoch !== generation || id !== refreshId) return;
      list.replaceChildren();
      if (!challenges.length) {
        const item = document.createElement('li');
        item.textContent = 'No challenges yet. Discover a duo to propose a match.';
        list.append(item);
      }
      for (const challenge of challenges) {
        const item = document.createElement('li');
        const heading = document.createElement('h3');
        heading.textContent = `${challenge.challengerName} vs ${challenge.opponentName}`;
        const details = document.createElement('p');
        const teeTime = new Date(challenge.teeTime).toLocaleString(undefined, {
          dateStyle: 'medium', timeStyle: 'short'
        });
        details.textContent = `${challenge.course}, ${challenge.city} · ${teeTime} · ${formats[challenge.format]}`;
        const badge = document.createElement('p');
        badge.className = 'challenge-state';
        badge.textContent = `${statusNames[challenge.status]} · ${challenge.confirmationCount}/4 confirmed`;
        const players = document.createElement('ul');
        players.className = 'challenge-players';
        for (const player of challenge.players) {
          const member = document.createElement('li');
          member.textContent = `${player.displayName} — ${player.confirmed ? 'Confirmed' : 'Awaiting confirmation'}`;
          players.append(member);
        }
        item.append(heading, details, badge, players);
        if (challenge.status === 'pending' && !challenge.hasConfirmed) {
          addAction(item, challenge, 'confirm', 'Confirm');
          addAction(item, challenge, 'decline', 'Decline');
        }
        if (['pending', 'confirmed'].includes(challenge.status) &&
            Date.parse(challenge.teeTime) > Date.now() &&
            (challenge.hasConfirmed || challenge.status === 'confirmed')) {
          addAction(item, challenge, 'cancel', 'Cancel challenge');
        }
        const chat = document.createElement('button');
        chat.type = 'button';
        chat.textContent = 'Match chat';
        chat.addEventListener('click', () => openChat('challenge', challenge.id,
          challenge.challengerName + ' vs ' + challenge.opponentName));
        item.append(chat);
        list.append(item);
      }
    } catch (error) {
      if (signedIn && generation === epoch && id === refreshId) status.textContent = error.message;
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!signedIn || !opponentId || !teamSelect.value) return;
    const generation = epoch;
    const selectedOpponent = opponentId;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const fields = Object.fromEntries(new FormData(form));
      await request('/api/challenges', {
        ...fields,
        challengerDuoId: Number(fields.challengerDuoId),
        opponentDuoId: selectedOpponent,
        teeTime: new Date(fields.teeTime).toISOString()
      });
      if (generation !== epoch) return;
      if (opponentId === selectedOpponent) closeForm();
      status.textContent = 'Challenge proposed.';
      await refresh();
    } catch (error) {
      if (generation === epoch) status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  document.querySelector('#cancel-challenge-form').addEventListener('click', closeForm);
  document.querySelector('#refresh-challenges').addEventListener('click', refresh);
  return { reset, setDuos, chooseOpponent, refresh };
}
