// Poll only the open private conversation. All message text is rendered as text.
export function setupChat(request, playerActions) {
  const panel = document.querySelector('#chat-section');
  const heading = document.querySelector('#chat-heading');
  const list = document.querySelector('#chat-messages');
  const status = document.querySelector('#chat-status');
  const form = document.querySelector('#chat-compose');
  const older = document.querySelector('#chat-older');
  const readOnly = document.querySelector('#chat-read-only');
  const reportForm = document.querySelector('#chat-report');
  const reportExcerpt = document.querySelector('#chat-report-excerpt');
  let signedIn = false;
  let current = null;
  let epoch = 0;
  let polling = null;
  let refreshing = false;
  let initialLoaded = false;
  let nextBefore = null;
  let reportId = null;
  let redactionVersion = 0;
  const messages = new Map();

  function hideReport() {
    reportId = null;
    reportForm.hidden = true;
    reportForm.reset();
    reportExcerpt.textContent = '';
  }

  function close() {
    epoch++;
    if (polling !== null) clearInterval(polling);
    polling = null;
    current = null;
    refreshing = false;
    initialLoaded = false;
    redactionVersion = 0;
    nextBefore = null;
    messages.clear();
    panel.hidden = true;
    list.replaceChildren();
    status.textContent = '';
    form.reset();
    form.hidden = true;
    older.hidden = true;
    readOnly.hidden = true;
    hideReport();
  }

  function reset(active) {
    signedIn = active;
    close();
  }

  function chooseReport(message) {
    reportId = message.id;
    reportExcerpt.textContent = message.body.slice(0, 120);
    reportForm.reset();
    reportForm.hidden = false;
    reportForm.elements.reason.focus();
  }

  function render() {
    list.replaceChildren();
    if (!messages.size) {
      const empty = document.createElement('li');
      empty.textContent = 'No messages yet.';
      list.append(empty);
    }
    for (const message of [...messages.values()].sort((a,b) => a.id-b.id)) {
      const item = document.createElement('li');
      item.className = message.mine ? 'chat-message mine' : 'chat-message';
      const meta = document.createElement('p');
      meta.className = 'chat-meta';
      meta.textContent = `${message.mine ? 'You' : message.authorName} · ${new Date(message.createdAt).toLocaleString()}`;
      const text = document.createElement('p');
      text.className = 'chat-body';
      text.textContent = message.body;
      item.append(meta, text);
      if (!message.mine) {
        playerActions(item,message.authorId,message.authorName);
        if (message.reported) {
          const reported = document.createElement('small');
          reported.textContent = 'Reported';
          item.append(reported);
        } else {
          const report = document.createElement('button');
          report.type = 'button';
          report.className = 'chat-report-button';
          report.textContent = 'Report';
          report.setAttribute('aria-label', 'Report message from ' + message.authorName);
          report.addEventListener('click', () => chooseReport(message));
          item.append(report);
        }
      }
      list.append(item);
    }
  }

  function applyPage(data, isOlder) {
    const version=data.redactionVersion ?? 0;
    if(version < redactionVersion) return;
    if(version !== redactionVersion) {
      redactionVersion=version; messages.clear(); initialLoaded=false; nextBefore=null; hideReport();
    }
    form.hidden = !data.canSend;
    readOnly.hidden = data.canSend;
    if (!initialLoaded || isOlder) nextBefore = data.nextBefore;
    older.hidden = nextBefore === null;
    let changed = !initialLoaded;
    for (const message of data.messages) {
      const old = messages.get(message.id);
      if (!old || old.reported !== message.reported || old.authorName !== message.authorName) {
        messages.set(message.id, message);
        changed = true;
      }
    }
    initialLoaded = true;
    if (changed) render();
  }

  async function refresh() {
    if (!current || !signedIn || refreshing) return;
    const generation = epoch;
    const path = current.path;
    refreshing = true;
    try {
      const data = await request(path);
      if (generation !== epoch) return;
      applyPage(data, false);
      if (status.textContent === 'Chat not available') status.textContent = '';
    } catch (error) {
      if (generation === epoch) {
        messages.clear();
        initialLoaded = false;
        nextBefore = null;
        list.replaceChildren();
        form.hidden = true;
        older.hidden = true;
        hideReport();
        status.textContent = error.message;
      }
    } finally {
      if (generation === epoch) refreshing = false;
    }
  }

  function open(kind, id, title) {
    if (!signedIn || !['duo','challenge','tournament'].includes(kind)) return;
    close();
    current = { path: `/api/${({duo:'duos',challenge:'challenges',tournament:'tournaments'})[kind]}/${id}/chat` };
    heading.textContent = title + ' chat';
    panel.hidden = false;
    heading.focus();
    refresh();
    polling = setInterval(() => {
      if (!document.hidden) refresh();
    }, 5000);
  }

  older.addEventListener('click', async () => {
    if (!current || nextBefore === null) return;
    const generation = epoch;
    older.disabled = true;
    try {
      const data = await request(current.path + '?before=' + nextBefore);
      if (generation === epoch) applyPage(data, true);
    } catch (error) {
      if (generation === epoch) status.textContent = error.message;
    } finally {
      older.disabled = false;
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!current || form.hidden) return;
    const generation = epoch;
    const path = current.path;
    const value = form.elements.body.value;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await request(path, { body: value });
      if (generation !== epoch) return;
      if (form.elements.body.value === value) form.reset();
      status.textContent = '';
      await refresh();
    } catch (error) {
      if (generation === epoch) {
        status.textContent = error.message;
        await refresh();
      }
    } finally {
      button.disabled = false;
    }
  });

  reportForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!current || reportId === null) return;
    const generation = epoch;
    const id = reportId;
    const button = reportForm.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await request(current.path + '/' + id + '/report', { reason: reportForm.elements.reason.value });
      if (generation !== epoch) return;
      if (reportId === id) hideReport();
      status.textContent = 'Report recorded.';
      await refresh();
    } catch (error) {
      if (generation === epoch) status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  document.querySelector('#chat-close').addEventListener('click', close);
  document.querySelector('#chat-refresh').addEventListener('click', refresh);
  document.querySelector('#chat-report-cancel').addEventListener('click', hideReport);
  return { reset, open, refresh };
}
