/* TDM chat v3: one admin profile per customer, selectable enquiries, incremental updates. */
(() => {
  'use strict';
  const ADMIN_EMAIL='technicaldemoses@gmail.com', BUCKET='tdm-chat-media';
  const $=id=>document.getElementById(id);
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const params=new URLSearchParams(location.search), isAdmin=location.pathname.toLowerCase().endsWith('admin-inbox.html');
  let client,user,current=null,threads=[],selectedCustomer=null,expandedCustomer=null,recorder=null,recordChunks=[],recording=false,chosenFile=null,sessionToken=null,sending=false;
  let renderedIds=new Set(),lastMessageTime=null,refreshBusy=false,profileCache={},recordedVoice=null,recordedVoiceUrl=null;
  const adminName='TDM Support';
  function status(t){const el=$('chatStatus');if(el)el.textContent=t;}
  function formatDate(v){try{return v?new Date(v).toLocaleString():''}catch(_){return '';}}
  function isAdminUser(){return String(user?.email||'').toLowerCase()===ADMIN_EMAIL;}
  async function getToken(){const {data,error}=await client.auth.getSession();if(error)throw error;sessionToken=data.session?.access_token||sessionToken;if(!sessionToken)throw new Error('Your login session has expired. Please sign in again.');return sessionToken;}
  async function restInsertMessage(payload){
    const token=await getToken(), response=await fetch(window.TDM_SUPABASE_URL+'/rest/v1/tdm_messages',{method:'POST',headers:{apikey:window.TDM_SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json','Accept':'application/json','Prefer':'return=representation'},body:JSON.stringify(payload)});
    const raw=await response.text();let data=null;try{data=raw?JSON.parse(raw):null;}catch(_){}
    if(!response.ok)throw new Error(data?.message||data?.hint||raw||`Message request failed (${response.status})`);return data;
  }
  async function init(){
    try{
      client=tdmGetSupabaseClient();const {data,error}=await client.auth.getSession();if(error)throw error;
      user=data.session?.user;sessionToken=data.session?.access_token||null;
      if(!user){sessionStorage.setItem('tdm_return_after_login',(location.pathname.split('/').pop()||'chat.html')+location.search);location.replace('auth.html');return;}
      if(isAdmin&&!isAdminUser()){location.replace('admin-dashboard.html?login=required&next=admin-inbox.html');return;}
      if(!isAdmin){
        const productId=params.get('product')||null, productName=params.get('name')||'General enquiry',meta=user.user_metadata||{};
        const payload={customer_id:user.id,product_id:productId,product_name:productId?productName:null,subject:productId?`Enquiry: ${productName}`:'General enquiry',customer_name:meta.full_name||[meta.first_name,meta.surname].filter(Boolean).join(' ')||user.email||'Customer',customer_email:user.email||''};
        const {data:thread,error:upsertError}=await client.from('tdm_conversations').upsert(payload,{onConflict:'customer_id,product_key'}).select().single();if(upsertError)throw upsertError;current=thread.id;
      }
      await refreshThreads(true);
      if(isAdmin){
        const requested=params.get('conversation');
        if(requested){const t=threads.find(x=>x.id===requested);if(t)selectedCustomer=t.customer_id;}
        if(!selectedCustomer&&threads.length)selectedCustomer=threads[0].customer_id;
        expandedCustomer=null;renderCustomerProfiles();renderEnquiries();
        const customerThreads=threads.filter(t=>t.customer_id===selectedCustomer);
        if(customerThreads.length)await selectThread(requested&&customerThreads.some(t=>t.id===requested)?requested:customerThreads[0].id);
        else $('messages').innerHTML='<div class="empty">Select a customer to view their enquiries.</div>';
      }else{
        if(!current&&threads.length)current=threads[0].id;
        if(current)await selectThread(current);else $('messages').innerHTML='<div class="empty">No conversations yet. Open a product and tap Contact Us to start one.</div>';
      }
      setInterval(async()=>{if(document.visibilityState==='visible'&&!refreshBusy){refreshBusy=true;try{await refreshThreads(false);if(current)await loadMessages(false);}catch(e){console.warn('Chat refresh:',e);}finally{refreshBusy=false;}}},8000);
    }catch(e){console.error(e);$('messages').innerHTML='<div class="empty">Unable to open chat: '+esc(e.message||'Please try again.')+'</div>';status('Check your sign-in and Supabase chat table permissions.');}
  }
  async function unreadCounts(){
    const {data,error}=await client.from('tdm_messages').select('conversation_id,sender_id').is('read_at',null).neq('sender_id',user.id);
    if(error){console.warn('Unread count unavailable:',error.message);return {};}
    const counts={};for(const m of data||[])counts[m.conversation_id]=(counts[m.conversation_id]||0)+1;return counts;
  }
  function groupedCustomers(counts){
    const map=new Map();for(const t of threads){const key=t.customer_id||t.customer_email||t.id;if(!map.has(key))map.set(key,{key,customer_id:t.customer_id,name:t.customer_name||'Customer',email:t.customer_email||'',items:[],unread:0,last:t.last_message_at||t.created_at||''});const g=map.get(key);g.items.push(t);g.unread+=counts[t.id]||0;if(String(t.last_message_at||'')>String(g.last))g.last=t.last_message_at;}
    return [...map.values()].sort((a,b)=>String(b.last).localeCompare(String(a.last)));
  }

  const avatarFallback=name=>`<span class="avatar-fallback">${esc((String(name||'C').trim()[0]||'C').toUpperCase())}</span>`;
  function avatarMarkup(url,name){return `<span class="chat-avatar">${url?`<img src="${esc(url)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='grid'"><span class="avatar-fallback" style="display:none">${esc((String(name||'C').trim()[0]||'C').toUpperCase())}</span>`:avatarFallback(name)}</span>`;}
  async function loadCustomerProfiles(){
    if(!isAdmin)return;
    const ids=[...new Set(threads.map(t=>t.customer_id).filter(Boolean))].filter(id=>!profileCache[id]);
    if(!ids.length)return;
    try{
      const {data,error}=await client.from('Customers').select('id,avatar_url,full_name').in('id',ids);
      if(error)throw error;
      (data||[]).forEach(row=>profileCache[row.id]={avatar:row.avatar_url||'',name:row.full_name||''});
    }catch(e){console.warn('Customer profile pictures unavailable:',e.message);}
  }
  function customerProfile(t){
    const meta=t?.customer_id===user?.id?(user.user_metadata||{}):{};
    const cached=profileCache[t?.customer_id]||{};
    return {name:cached.name||t?.customer_name||meta.full_name||meta.name||'Customer',avatar:cached.avatar||meta.avatar_url||meta.profile_picture||''};
  }
  function showComposerMenu(){
    const menu=$('attachMenu');if(!menu)return;
    menu.classList.toggle('open');
  }
  function closeComposerMenu(){$('attachMenu')?.classList.remove('open');}
  function setPreview(file){
    const wrap=$('attachmentPreview');if(!wrap)return;
    if(!file){wrap.innerHTML='';wrap.classList.remove('visible');return;}
    const url=URL.createObjectURL(file),isVideo=file.type.startsWith('video/');
    wrap.innerHTML=`<div class="composer-preview">${file.type.startsWith('audio/')?`<button type="button" class="preview-audio-play" data-preview-play>▶</button><audio src="${url}"></audio><span>Voice note ready</span>`:isVideo?`<video src="${url}" muted playsinline></video>`:`<img src="${url}" alt="Selected attachment"><span>${esc(file.name||'Selected image')}</span>`}<button type="button" class="preview-remove" aria-label="Remove attachment">×</button></div>`;
    wrap.classList.add('visible');
    wrap.querySelector('.preview-remove').addEventListener('click',()=>{chosenFile=null;recordedVoice=null;$('attachment').value='';setPreview(null);});
  }
  function setupMediaControls(){
    document.addEventListener('click',e=>{
      if(e.target.closest('[data-preview-play]')){const b=e.target.closest('[data-preview-play]'),a=b.closest('.composer-preview')?.querySelector('audio');if(a){if(a.paused){a.play();b.textContent='Ⅱ';}else{a.pause();b.textContent='▶';}}return;}
      if(e.target.closest('[data-full-play]')){const v=$('mediaViewer').querySelector('video');if(v){if(v.paused){v.play();e.target.textContent='Ⅱ';}else{v.pause();e.target.textContent='▶';}}return;}
      const expand=e.target.closest('[data-expand-media]');
      if(expand){const wrap=expand.closest('.media-card');const media=wrap?.querySelector('img,video');if(media)openMedia(media.tagName.toLowerCase(),media.currentSrc||media.src);return;}
      const play=e.target.closest('[data-media-play]');
      if(play){const card=play.closest('.media-card'),media=card?.querySelector('video,audio');if(!media)return;
        if(media.paused){media.play().catch(()=>{});play.textContent='Ⅱ';}else{media.pause();play.textContent='▶';}return;}
      const videoMute=e.target.closest('[data-video-mute]');
      if(videoMute){
        const video=videoMute.closest('.fullscreen-player')?.querySelector('video')
          || videoMute.closest('.media-card')?.querySelector('video');
        if(video){
          video.muted=!video.muted;
          video.defaultMuted=video.muted;
          videoMute.textContent=video.muted?'🔇':'🔊';
          videoMute.setAttribute('aria-label',video.muted?'Unmute video':'Mute video');
          videoMute.setAttribute('title',video.muted?'Unmute video':'Mute video');
          if(!video.muted && video.paused) video.play().catch(()=>{});
        }
        return;
      }
      const mute=e.target.closest('[data-audio-mute]');
      if(mute){const audio=mute.closest('.media-card')?.querySelector('audio');if(audio){audio.muted=!audio.muted;mute.textContent=audio.muted?'🔇':'🔊';}return;}
    });
    document.addEventListener('input',e=>{
      if(e.target.matches('[data-full-seek]')){const v=$('mediaViewer').querySelector('video');if(v&&v.duration)v.currentTime=Number(e.target.value)*v.duration/1000;return;}
      if(!e.target.matches('[data-seek]'))return;
      const media=e.target.closest('.media-card')?.querySelector('video,audio');
      if(media&&media.duration)e.target.value=media.currentTime=Number(e.target.value)*media.duration/1000;
    });
    document.addEventListener('timeupdate',e=>{
      if(!e.target.matches('video,audio'))return;
      if(e.target.closest('.fullscreen-player')){const p=e.target.closest('.fullscreen-player'),r=p.querySelector('[data-full-seek]'),t=p.querySelector('.media-time');if(r&&e.target.duration)r.value=Math.round(e.target.currentTime/e.target.duration*1000);if(t)t.textContent=`${clock(e.target.currentTime)} / ${clock(e.target.duration)}`;const b=p.querySelector('[data-full-play]');if(b)b.textContent=e.target.paused?'▶':'Ⅱ';return;}
      const card=e.target.closest('.media-card'),range=card?.querySelector('[data-seek]'),time=card?.querySelector('.media-time');
      if(range&&e.target.duration){range.max=1000;range.value=Math.round(e.target.currentTime/e.target.duration*1000);}
      if(time)time.textContent=`${clock(e.target.currentTime)} / ${clock(e.target.duration)}`;
      const button=card?.querySelector('[data-media-play]');if(button)button.textContent=e.target.paused?'▶':'Ⅱ';
    },true);
    document.addEventListener('change',e=>{
      if(e.target.matches('[data-speed]')){const a=e.target.closest('.media-card')?.querySelector('audio');if(a)a.playbackRate=Number(e.target.value);}
    });
  }
  function clock(n){if(!Number.isFinite(n))return '0:00';return `${Math.floor(n/60)}:${String(Math.floor(n%60)).padStart(2,'0')}`;}
  function openMedia(type,src){
    const modal=$('mediaViewer');if(!modal)return;
    modal.querySelector('.media-viewer-content').innerHTML=type==='video'?`<div class="fullscreen-player"><video src="${esc(src)}" autoplay muted playsinline></video><div class="fullscreen-controls"><button type="button" data-full-play>Ⅱ</button><button type="button" data-video-mute aria-label="Unmute video" title="Unmute video">🔇</button><span class="media-time">0:00 / 0:00</span><input data-full-seek type="range" min="0" max="1000" value="0"></div></div>`:`<img src="${esc(src)}" alt="Full-screen attachment">`;
    modal.classList.add('open');modal.setAttribute('aria-hidden','false');
  }
  function closeMedia(){const modal=$('mediaViewer');if(!modal)return;const v=modal.querySelector('video');if(v)v.pause();modal.querySelector('.media-viewer-content').innerHTML='';modal.classList.remove('open');modal.setAttribute('aria-hidden','true');}

  async function refreshThreads(initial=false){
    const {data,error}=await client.from('tdm_conversations').select('*').order('last_message_at',{ascending:false});if(error)throw error;threads=data||[];await loadCustomerProfiles();
    const counts=await unreadCounts();
    if(isAdmin){renderCustomerProfiles(counts);if(selectedCustomer)renderEnquiries(counts);}
    else{
      const html=threads.map(t=>{const n=counts[t.id]||0;const prof=customerProfile(t);return `<button class="thread ${t.id===current?'active':''}" data-id="${esc(t.id)}">${avatarMarkup(prof.avatar,prof.name)}<span class="thread-main"><b>${esc(t.subject||t.product_name||'TDM Support')}</b><small>${esc(t.product_name||'General enquiry')}<br>${esc(formatDate(t.last_message_at))}</small></span><span class="thread-state">${n?'<em>Unread</em>':'<em class="read">Read</em>'}${n?`<span class="unread-badge">${n>99?'99+':n}</span>`:''}</span></button>`;}).join('');
      const list=$('threadList');if(list&&list.dataset.html!==html){list.innerHTML=html||'<div class="empty">No conversations yet.</div>';list.dataset.html=html;list.querySelectorAll('[data-id]').forEach(b=>b.addEventListener('click',()=>selectThread(b.dataset.id)));}
    }
  }
  function renderCustomerProfiles(counts={}){
    const groups=groupedCustomers(counts);
    const html=groups.map(g=>{
      const prof=customerProfile(g.items[0]),expanded=expandedCustomer===g.key;
      const enquiries=expanded?g.items.map(t=>{
        const n=counts[t.id]||0,title=t.product_name||t.subject||'General enquiry';
        return `<button class="thread enquiry-card ${t.id===current?'active':''}" data-enquiry-id="${esc(t.id)}"><span class="thread-main"><b>${esc(title)}</b><small>${esc(t.subject||title)}<br>${esc(formatDate(t.last_message_at))}</small></span><span class="thread-state">${n?'<em>Unread</em>':'<em class="read">Read</em>'}${n?`<span class="unread-badge">${n>99?'99+':n}</span>`:''}</span></button>`;
      }).join(''):'';
      return `<div class="customer-profile-group ${expanded?'expanded':''}">
        <button class="thread customer-profile ${g.key===selectedCustomer?'active':''}" data-customer="${esc(g.key)}" aria-expanded="${expanded?'true':'false'}">
          ${avatarMarkup(prof.avatar,g.name)}
          <span class="thread-main"><b>${esc(prof.name||g.name)}</b><small>${esc(g.email)}<br>${g.items.length} ${g.items.length===1?'enquiry':'enquiries'} · ${esc(formatDate(g.last))}</small></span>
          <span class="thread-state">${g.unread?'<em>Unread</em>':'<em class="read">Read</em>'}${g.unread?`<span class="unread-badge">${g.unread>99?'99+':g.unread}</span>`:''}</span>
        </button>
        ${expanded?`<div class="profile-enquiries"><div class="profile-enquiries-title">ENQUIRIES</div>${enquiries||'<div class="empty">No enquiries for this customer.</div>'}</div>`:''}
      </div>`;
    }).join('');
    const list=$('threadList');
    if(list&&list.dataset.html!==html){
      list.innerHTML=html||'<div class="empty">No customers yet.</div>';list.dataset.html=html;
      list.querySelectorAll('[data-customer]').forEach(b=>b.addEventListener('click',()=>selectCustomer(b.dataset.customer)));
      list.querySelectorAll('[data-enquiry-id]').forEach(b=>b.addEventListener('click',()=>{
        const id=b.dataset.enquiryId;expandedCustomer=null;renderCustomerProfiles();selectThread(id);
      }));
    }
    // The old detached enquiry list is intentionally unused; enquiries now live under their profile.
    const detached=$('enquiryList'),heading=$('enquiryHeading');
    if(detached){detached.innerHTML='';detached.hidden=true;}
    if(heading)heading.hidden=true;
  }
  function renderEnquiries(counts={}){renderCustomerProfiles(counts);}
  async function selectCustomer(key){
    selectedCustomer=key;expandedCustomer=expandedCustomer===key?null:key;
    const counts=await unreadCounts();renderCustomerProfiles(counts);
  }
  async function markThreadRead(){if(!current)return;try{const token=await getToken(),url=window.TDM_SUPABASE_URL+`/rest/v1/tdm_messages?conversation_id=eq.${encodeURIComponent(current)}&sender_id=neq.${encodeURIComponent(user.id)}&read_at=is.null`;const r=await fetch(url,{method:'PATCH',headers:{apikey:window.TDM_SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json','Accept':'application/json','Prefer':'return=minimal'},body:JSON.stringify({read_at:new Date().toISOString()})});if(!r.ok)console.warn('Read receipt update:',await r.text());}catch(e){console.warn(e);}}
  async function selectThread(id){
    if(!id)return;current=id;const t=threads.find(x=>x.id===id);if(isAdmin&&t){selectedCustomer=t.customer_id||t.customer_email||t.id;expandedCustomer=null;renderCustomerProfiles();}
    const prof=customerProfile(t);
    $('activeTitle').innerHTML=`<div class="active-person">${avatarMarkup(prof.avatar,prof.name)}<span><b>${esc(isAdmin?prof.name:(t?.product_name||t?.subject||'TDM Support'))}</b><small>${esc(isAdmin?(t?.customer_email||'Customer'):(t?.subject||'TDM Manufacturing'))}</small></span><button class="view-more" type="button" id="viewMoreBtn">View more</button></div>`;
    renderedIds=new Set();lastMessageTime=null;$('messages').innerHTML='';await markThreadRead();await loadMessages(true);await refreshThreads(false);
  }
  async function messageMarkup(m){
    let attachment='';
    if(m.attachment_url){
      try{
        const {data,error}=await client.storage.from(BUCKET).createSignedUrl(m.attachment_url,3600),url=!error?data?.signedUrl:'';
        if(url){
          if(m.message_type==='image')attachment=`<div class="media-card image-card"><img class="chat-image" src="${esc(url)}" alt="Chat image" loading="lazy"><button class="expand-media" data-expand-media type="button" aria-label="View full screen">⛶</button></div>`;
          else if(m.message_type==='video')attachment=`<div class="media-card video-card"><video src="${esc(url)}" muted playsinline preload="metadata"></video><button class="media-play" data-media-play type="button" aria-label="Play video">▶</button><button class="mute-btn video-mute" data-video-mute type="button" aria-label="Unmute video">🔇</button><button class="expand-media" data-expand-media type="button" aria-label="View full screen">⛶</button><div class="media-controls"><span class="media-time">0:00 / 0:00</span><input data-seek type="range" min="0" max="1000" value="0" aria-label="Video position"></div></div>`;
          else if(m.message_type==='audio')attachment=`<div class="media-card audio-card"><audio src="${esc(url)}" preload="metadata"></audio><button class="media-play" data-media-play type="button" aria-label="Play voice note">▶</button><div class="audio-track"><div class="media-time">0:00 / 0:00</div><input data-seek type="range" min="0" max="1000" value="0" aria-label="Voice note position"></div><select data-speed aria-label="Playback speed"><option value="1">1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2">2×</option></select><button data-audio-mute type="button" class="mute-btn" aria-label="Mute">🔊</button></div>`;
          else attachment=`<a class="chat-file" href="${esc(url)}" target="_blank" rel="noopener">${esc(m.attachment_name||'Download attachment')}</a>`;
        }
      }catch(e){console.warn('Attachment URL:',e);}
    }
    const mine=m.sender_id===user.id,who=mine?'You':(m.sender_role==='admin'?adminName:'Customer');
    return `<div class="msg ${mine?'mine':'received'}" data-message-id="${esc(m.id)}">${m.body?`<div class="msg-body">${esc(m.body).replace(/\n/g,'<br>')}</div>`:''}${attachment}<small>${who} · ${esc(formatDate(m.created_at))}${mine?(m.read_at?' · Read':' · Sent'):(!m.read_at?' · Unread':' · Read')}</small></div>`;
  }
  async function loadMessages(reset=false){
    if(!current)return;const {data,error}=await client.from('tdm_messages').select('*').eq('conversation_id',current).order('created_at',{ascending:true});if(error){status(error.message);return;}
    const box=$('messages'),wasNearBottom=box.scrollHeight-box.scrollTop-box.clientHeight<90;let added=0;
    for(const m of data||[]){const id=String(m.id||`${m.created_at}-${m.sender_id}`);if(renderedIds.has(id))continue;const markup=await messageMarkup(m);box.insertAdjacentHTML('beforeend',markup);renderedIds.add(id);lastMessageTime=m.created_at||lastMessageTime;added++;}
    if(!data?.length&&!box.children.length)box.innerHTML='<div class="empty">No messages yet. Send a message to begin.</div>';
    if(reset||wasNearBottom||added)box.scrollTop=box.scrollHeight;
  }
  async function uploadAttachment(file){
    if(!file||!(file instanceof Blob))throw new Error('Please choose a valid attachment.');if(file.size>50*1024*1024)throw new Error('File is larger than 50 MB.');
    const original=String(file.name||'attachment'),ext=(original.includes('.')?original.split('.').pop():'bin').replace(/[^a-z0-9]/gi,'').slice(0,10)||'bin';const unique=crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random().toString(16).slice(2)}`,path=`${current}/${Date.now()}-${unique}.${ext}`,mime=String(file.type||'application/octet-stream').trim();
    const {error}=await client.storage.from(BUCKET).upload(path,file,{contentType:mime,upsert:false});if(error)throw error;return {path,type:mime.startsWith('image/')?'image':mime.startsWith('video/')?'video':mime.startsWith('audio/')?'audio':'file'};
  }
  async function sendMessage(fileOverride=null){
    if(sending)return;
    if(!current){status('Please select a conversation first.');return;}const body=String($('messageText').value||'').trim(),file=fileOverride||chosenFile;if(!body&&!file)return;
    sending=true;$('sendBtn').disabled=true;status('Sending…');try{const uploaded=file?await uploadAttachment(file):null;const payload={conversation_id:current,sender_id:user.id,sender_role:isAdmin?'admin':'customer',message_type:uploaded?.type||'text',body:body||null,attachment_url:uploaded?.path||null,attachment_name:file?.name||null,attachment_mime:file?.type||null,attachment_size:file?.size||null};await restInsertMessage(payload);$('messageText').value='';$('attachment').value='';chosenFile=null;recordedVoice=null;if(recordedVoiceUrl){URL.revokeObjectURL(recordedVoiceUrl);recordedVoiceUrl=null;}setPreview(null);$('recordPanel').classList.remove('visible');$('recordBtn').hidden=false;$('recordListen').hidden=true;$('recordSend').hidden=true;$('recordBtn').textContent='Record';status('Message sent.');await loadMessages(false);await refreshThreads(false);}catch(e){console.error('TDM chat send:',e);status('Could not send: '+(e?.message||String(e)));}finally{sending=false;$('sendBtn').disabled=false;}
  }
  async function toggleRecording(){
    if(recording){recorder?.stop();return;}
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){status('Voice recording is not supported by this browser.');return;}
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true}),opts=MediaRecorder.isTypeSupported('audio/webm;codecs=opus')?{mimeType:'audio/webm;codecs=opus'}:{};
      recorder=new MediaRecorder(stream,opts);recordChunks=[];recording=true;
      $('recordPanel').classList.add('visible');$('recordState').textContent='Recording…';$('recordBtn').textContent='Stop recording';$('recordBtn').classList.add('recording');
      status('Recording voice note…');recorder.ondataavailable=e=>{if(e.data?.size)recordChunks.push(e.data);};
      recorder.onerror=()=>{recording=false;stream.getTracks().forEach(t=>t.stop());status('Voice recording failed.');};
      recorder.onstop=()=>{
        recording=false;stream.getTracks().forEach(t=>t.stop());$('recordBtn').textContent='Record';$('recordBtn').classList.remove('recording');
        const mime=recorder.mimeType||recordChunks[0]?.type||'audio/webm',blob=new Blob(recordChunks,{type:mime});
        if(blob.size){recordedVoice=new File([blob],`voice-note-${Date.now()}.${mime.includes('mp4')?'m4a':'webm'}`,{type:mime});recordedVoiceUrl=URL.createObjectURL(recordedVoice);$('recordState').textContent='Voice note ready';$('recordListen').hidden=false;$('recordSend').hidden=false;$('recordBtn').hidden=true;$('recordListen').textContent='▶ Listen';}
        else status('No audio was recorded.');
      };
      recorder.start();
    }catch(e){recording=false;const denied=e?.name==='NotAllowedError'||e?.name==='PermissionDeniedError'||e?.name==='SecurityError';status(denied?'Microphone access was denied. Allow microphone permission for TDM STORE in your Android app settings, then try again.':'Could not start voice recording. Please check microphone permission and try again.');}
  }
  function setupComposer(){
    $('attachBtn').addEventListener('click',showComposerMenu);
    $('menuImage').addEventListener('click',()=>{closeComposerMenu();$('attachment').accept='image/*';$('attachment').click();});
    $('menuVideo').addEventListener('click',()=>{closeComposerMenu();$('attachment').accept='video/*';$('attachment').click();});
    $('menuVoice').addEventListener('click',()=>{closeComposerMenu();$('recordPanel').classList.add('visible');$('recordBtn').hidden=false;$('recordListen').hidden=true;$('recordSend').hidden=true;$('recordBtn').click();});
    $('attachment').addEventListener('change',e=>{chosenFile=e.target.files?.[0]||null;if(chosenFile){setPreview(chosenFile);status('Add a caption or send your media.');}});
    $('recordBtn').addEventListener('click',toggleRecording);
    $('recordListen').addEventListener('click',()=>{if(!recordedVoiceUrl)return;let a=$('recordPreviewAudio');if(!a){a=document.createElement('audio');a.id='recordPreviewAudio';$('recordPanel').appendChild(a);}a.src=recordedVoiceUrl;if(a.paused){a.play();$('recordListen').textContent='Ⅱ Pause';}else{a.pause();$('recordListen').textContent='▶ Listen';}});
    $('recordSend').addEventListener('click',()=>{if(!recordedVoice)return;chosenFile=recordedVoice;setPreview(recordedVoice);$('recordPanel').classList.remove('visible');$('recordBtn').hidden=false;$('recordListen').hidden=true;$('recordSend').hidden=true;$('recordBtn').textContent='Record';status('Voice note attached. Add a message or send.');});
    $('sendBtn').addEventListener('click',()=>sendMessage());
    $('messageText').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendMessage();}});
    document.addEventListener('click',e=>{if(e.target.closest('#viewMoreBtn'))openMessagesModal();});
    $('mediaClose')?.addEventListener('click',closeMedia);
    $('mediaViewer')?.addEventListener('click',e=>{if(e.target===$('mediaViewer'))closeMedia();});
    $('messagesClose')?.addEventListener('click',closeMessagesModal);
    $('messageSearch')?.addEventListener('input',filterExpandedMessages);
  }
  function openMessagesModal(){
    const modal=$('messagesModal');if(!modal)return;
    $('expandedMessages').innerHTML=$('messages').innerHTML;$('expandedProfile').innerHTML=$('activeTitle').innerHTML;modal.classList.add('open');modal.setAttribute('aria-hidden','false');
    $('expandedMessages').scrollTop=$('expandedMessages').scrollHeight;
  }
  function closeMessagesModal(){const modal=$('messagesModal');modal?.classList.remove('open');modal?.setAttribute('aria-hidden','true');$('messageSearch').value='';filterExpandedMessages();}
  function filterExpandedMessages(){const q=String($('messageSearch')?.value||'').toLowerCase();$('expandedMessages')?.querySelectorAll('.msg').forEach(m=>m.style.display=m.textContent.toLowerCase().includes(q)?'':'none');}
  document.addEventListener('DOMContentLoaded',()=>{
    setupMediaControls();
    setupComposer();
    init();
  });
})();
