// Personal safety actions and explicitly authorized moderator review.
const labels={harassment:'Harassment',spam:'Spam',unsafe:'Unsafe content',other:'Other'};
const kinds={player:'Player',tournament:'Tournament listing',message:'Chat message'};
export function setupSafety(request,onChanged) {
  const list=document.querySelector('#blocked-players');
  const status=document.querySelector('#safety-status');
  const report=document.querySelector('#safety-report');
  const targetLabel=document.querySelector('#safety-report-target');
  const admin=document.querySelector('#moderation-section');
  const queue=document.querySelector('#moderation-queue');
  const queueStatus=document.querySelector('#moderation-status');
  const filter=document.querySelector('#moderation-filter');
  let account=null, target=null, epoch=0, moderator=false, refreshId=0, queueId=0;
  function text(parent,tag,value) {
    const el=document.createElement(tag); el.textContent=value; parent.append(el); return el;
  }
  function button(parent,label,handler,aria) {
    const el=text(parent,'button',label); el.type='button';
    if(aria) el.setAttribute('aria-label',aria);
    el.addEventListener('click',()=>handler(el)); return el;
  }
  function hideReport() {
    target=null; report.hidden=true; report.reset(); targetLabel.textContent='';
  }
  function reset(user) {
    account=user; epoch++; refreshId++; queueId++; moderator=false;
    list.replaceChildren(); queue.replaceChildren(); status.textContent=''; queueStatus.textContent='';
    admin.hidden=true; filter.reset(); hideReport();
  }
  function reportTarget(kind,id,name) {
    if(!account || !Number.isInteger(id) || (kind==='player' && id===account.id)) return;
    target={kind,targetId:id}; targetLabel.textContent=kinds[kind]+': '+name;
    report.reset(); report.hidden=false; report.elements.reason.focus();
  }
  async function setBlock(id,name,action,el) {
    if(!account || id===account.id) return;
    if(!window.confirm(action==='block' ?
      'Block '+name+'? New contact will be prevented and shared chats will become read-only. Existing commitments remain until you leave or cancel.' :
      'Unblock '+name+'? Contact may resume if no other restriction remains.')) return;
    const generation=epoch; el.disabled=true;
    try {
      await request('/api/safety/block',{targetId:id,action});
      if(generation!==epoch) return;
      status.textContent=action==='block'?'Golfer blocked.':'Golfer unblocked.';
      await Promise.all([refresh(),onChanged()]);
    } catch(error) {
      if(generation===epoch) status.textContent=error.message;
    } finally {el.disabled=false;}
  }
  function playerActions(parent,id,name) {
    if(!account || id===account.id || !Number.isInteger(id)) return;
    const row=document.createElement('div'); row.className='player-safety-actions';
    button(row,'Block',el=>setBlock(id,name,'block',el),'Block '+name);
    button(row,'Report golfer',()=>reportTarget('player',id,name),'Report golfer '+name);
    parent.append(row);
  }
  function listingAction(parent,id,name,hostId) {
    if(!account || hostId===account.id) return;
    button(parent,'Report listing',()=>reportTarget('tournament',id,name),'Report listing '+name);
  }
  async function refresh() {
    if(!account) return;
    const generation=epoch, id=++refreshId;
    try {
      const data=await request('/api/safety');
      if(generation!==epoch || id!==refreshId) return;
      moderator=data.moderator;
      admin.hidden=!moderator;
      list.replaceChildren();
      if(!data.blocks.length) text(list,'li','No blocked golfers.');
      for(const golfer of data.blocks) {
        const li=document.createElement('li'); text(li,'span',golfer.displayName+' ');
        button(li,'Unblock',el=>setBlock(golfer.id,golfer.displayName,'unblock',el),'Unblock '+golfer.displayName);
        button(li,'Report golfer',()=>reportTarget('player',golfer.id,golfer.displayName),'Report blocked golfer '+golfer.displayName);
        list.append(li);
      }
      if(moderator) await refreshQueue();
    } catch(error) {if(generation===epoch) status.textContent=error.message;}
  }
  report.addEventListener('submit',async event=>{
    event.preventDefault(); if(!target || !account) return;
    const generation=epoch, selected=target, submit=report.querySelector('button[type=submit]');
    submit.disabled=true;
    try {
      await request('/api/safety/report',{...selected,reason:report.elements.reason.value});
      if(generation!==epoch) return;
      if(target===selected) hideReport();
      status.textContent='Report submitted for moderator review.';
      if(moderator) await refreshQueue();
    } catch(error){if(generation===epoch) status.textContent=error.message;}
    finally{submit.disabled=false;}
  });
  document.querySelector('#safety-report-cancel').addEventListener('click',hideReport);
  document.querySelector('#refresh-safety').addEventListener('click',refresh);

  function reviewButton(parent,entry,action,label) {
    button(parent,label,async el=>{
      if(!window.confirm(label+' for report #'+entry.id+'?')) return;
      const generation=epoch; el.disabled=true;
      try {
        await request('/api/moderation/reports/'+entry.id+'/action',{action});
        if(generation!==epoch) return;
        queueStatus.textContent='Review recorded.';
        await Promise.all([refreshQueue(),onChanged()]);
      } catch(error){if(generation===epoch) queueStatus.textContent=error.message;}
      finally{el.disabled=false;}
    });
  }
  async function refreshQueue() {
    if(!account || !moderator) return;
    const generation=epoch,id=++queueId;
    try {
      const {reports}=await request('/api/moderation/reports?'+new URLSearchParams(new FormData(filter)));
      if(generation!==epoch || id!==queueId) return;
      queue.replaceChildren();
      if(!reports.length) text(queue,'li','No reports in this queue.');
      for(const entry of reports) {
        const li=document.createElement('li'); li.className='moderation-case';
        text(li,'h3','#'+entry.id+' · '+kinds[entry.kind]+' · '+labels[entry.reason]);
        text(li,'p','Reported golfer: '+entry.reportedName);
        text(li,'p','Reporter: '+entry.reporterName+' · '+new Date(entry.createdAt).toLocaleString());
        const evidence=entry.evidence;
        if(entry.kind==='message') text(li,'p',evidence.body);
        else if(entry.kind==='tournament') {
          text(li,'p',[evidence.title,evidence.course,evidence.city].filter(Boolean).join(' · '));
          if(evidence.notes) text(li,'p',evidence.notes);
        } else text(li,'p',evidence.displayName);
        text(li,'p','Status: '+entry.status+(entry.resolution?' · '+entry.resolution:''));
        if(entry.suspended) text(li,'p','Account suspended');
        if(entry.removed) text(li,'p','Content removed');
        if(entry.status==='pending') {
          reviewButton(li,entry,'dismiss','Dismiss report');
          reviewButton(li,entry,'resolve','Resolve without removal');
          if(entry.kind!=='player' && !entry.removed) reviewButton(li,entry,'remove-content','Remove reported content');
          if(!entry.suspended && !entry.protectedModerator) reviewButton(li,entry,'suspend-account','Suspend account');
        }
        if(entry.canRestore) reviewButton(li,entry,'restore-account','Restore account');
        queue.append(li);
      }
    } catch(error){if(generation===epoch && id===queueId) queueStatus.textContent=error.message;}
  }
  filter.addEventListener('submit',event=>{event.preventDefault(); queueStatus.textContent=''; refreshQueue();});
  return {reset,refresh,playerActions,listingAction};
}
