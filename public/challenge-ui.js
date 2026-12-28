// Non-cash 2v2 match proposal and unanimous confirmation preview.
export function setupChallenges(request, openChat, refreshRankings, playerActions) {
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
    activeDuos = duos.filter(duo => duo.status === 'active' && !duo.contactRestricted);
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

  const disputeReasons = {'score-mismatch':'Score mismatch', 'not-played':'Match not played',
    'wrong-format':'Incorrect format or round length', other:'Other'};
  function appendText(parent, tag, text, className) {
    const el = document.createElement(tag);
    el.textContent = text;
    if (className) el.className = className;
    parent.append(el);
    return el;
  }
  function option(select, value, text) {
    const el = document.createElement('option');
    el.value = value;
    el.textContent = text;
    select.append(el);
  }
  function field(form, name, control) {
    const label = document.createElement('label');
    label.append(name, control);
    form.append(label);
    return control;
  }
  async function changeResult(challenge, route, body, button) {
    const generation = epoch;
    button.disabled = true;
    try {
      const {result} = await request('/api/challenges/' + challenge.id + '/result' + route, body);
      if (generation !== epoch) return;
      status.textContent = result.status === 'verified' ? 'Result verified. Records and rankings updated.' :
        result.status === 'disputed' ? 'Score disputed. This match will not count until a corrected result is verified.' :
        'Result saved. All four golfers must confirm.';
      await Promise.all([refresh(), refreshRankings()]);
    } catch (error) {
      if (generation === epoch) status.textContent = error.message;
    } finally { button.disabled = false; }
  }
  function scoreForm(panel, challenge) {
    const current = challenge.result;
    const matchPlay = challenge.format === 'match-play';
    const form = document.createElement('form');
    form.className = 'result-form';
    appendText(form, 'h4', current ? 'Submit corrected result' : 'Submit match result');
    appendText(form, 'p', matchPlay ? 'Enter holes won by each team (higher wins). Tied or unplayed holes do not count as wins.' :
      'Enter each team’s total gross strokes (lower wins). No handicap adjustment.');
    const holes = field(form, 'Round length', document.createElement('select'));
    option(holes,'9','9 holes'); option(holes,'18','18 holes');
    holes.value = String(current?.holes ?? 18);
    function score(name,value) {
      const input = document.createElement('input');
      input.type = 'number'; input.step = '1'; input.min = matchPlay ? '0' : '9';
      input.max = matchPlay ? '18' : '500'; input.required = true;
      if (value !== undefined) input.value = String(value);
      return field(form,name + (matchPlay ? ' holes won' : ' total strokes'),input);
    }
    const challenger = score(challenge.challengerName,current?.challengerScore);
    const opponent = score(challenge.opponentName,current?.opponentScore);
    const submit = appendText(form,'button',current ? 'Submit corrected score' : 'Submit score for verification');
    submit.type = 'submit';
    form.addEventListener('submit', e => {
      e.preventDefault();
      if (!window.confirm('Submit these team scores and confirm that they are accurate?')) return;
      changeResult(challenge,'',{holes:Number(holes.value),challengerScore:Number(challenger.value),
        opponentScore:Number(opponent.value),expectedRevision:current?.revision ?? 0},submit);
    });
    panel.append(form);
  }
  function addResult(item, challenge) {
    const result = challenge.result;
    if (!challenge.canSubmitResult && !result) return;
    const panel = document.createElement('section');
    panel.className = 'result-panel';
    if (result) {
      const verified = result.status === 'verified';
      appendText(panel,'h4',verified ? 'Verified result' : result.status === 'disputed' ? 'Disputed result' : 'Result awaiting verification');
      const scores = document.createElement('div');
      scores.className = 'result-scores';
      for (const [name,score,side] of [
        [challenge.challengerName,result.challengerScore,'challenger'],
        [challenge.opponentName,result.opponentScore,'opponent']
      ]) {
        const cell = document.createElement('div');
        appendText(cell,'span',name);
        appendText(cell,'strong',String(score));
        if (verified && result.winner === side) appendText(cell,'small','Winner');
        scores.append(cell);
      }
      panel.append(scores);
      appendText(panel,'p',result.holes + ' holes · ' + (result.scoreKind === 'holes-won' ? 'Holes won' : 'Gross strokes'));
      if (verified) appendText(panel,'p',(result.winner === 'tie' ? 'Tie · ' : '') + 'Confirmed by all four golfers', 'challenge-state');
      else {
        appendText(panel,'p','Revision ' + result.revision + ' · ' + result.approvalCount + '/4 approved · Submitted by ' + result.submittedBy);
        if (result.status === 'disputed') appendText(panel,'p','Reason: ' + disputeReasons[result.disputeReason] + '. No ranking points awarded.');
      }
      if (result.status === 'pending' && challenge.canSubmitResult) {
        if (!result.hasApproved) {
          const confirm = appendText(panel,'button','Confirm score');
          confirm.type = 'button';
          confirm.addEventListener('click', () => {
            if (window.confirm('Confirm this exact score and round length?'))
              changeResult(challenge,'/action',{action:'confirm',revision:result.revision},confirm);
          });
        } else appendText(panel,'p','You approved this revision.');
        const dispute = document.createElement('form');
        dispute.className = 'result-form dispute-form';
        const select = field(dispute,'Dispute reason',document.createElement('select'));
        for (const [value,text] of Object.entries(disputeReasons)) option(select,value,text);
        const button = appendText(dispute,'button','Dispute score');
        button.type = 'submit';
        dispute.addEventListener('submit',e => {
          e.preventDefault();
          if (window.confirm('Dispute this result? All approvals will be required again on a corrected score.'))
            changeResult(challenge,'/action',{action:'dispute',revision:result.revision,reason:select.value},button);
        });
        panel.append(dispute);
      }
    }
    if (challenge.canSubmitResult && (!result || result.status === 'disputed')) scoreForm(panel,challenge);
    item.append(panel);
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
        badge.textContent = challenge.result?.status === 'verified' ? 'Completed · Result verified' :
          `${statusNames[challenge.status]} · ${challenge.confirmationCount}/4 confirmed`;
        const players = document.createElement('ul');
        players.className = 'challenge-players';
        for (const player of challenge.players) {
          const member = document.createElement('li');
          member.textContent = `${player.displayName} — ${player.confirmed ? 'Confirmed' : 'Awaiting confirmation'}`;
          playerActions(member,player.id,player.displayName);
          players.append(member);
        }
        item.append(heading, details, badge, players);
        if (challenge.contactRestricted) appendText(item,'p','Contact restricted. Existing commitments can be cancelled where available.');
        if (challenge.status === 'pending' && !challenge.hasConfirmed) {
          if (!challenge.contactRestricted) addAction(item, challenge, 'confirm', 'Confirm');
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
        addResult(item, challenge);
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
