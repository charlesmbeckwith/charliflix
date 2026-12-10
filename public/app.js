(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const video = $('video');
  const releasePrefix = 'https://github.com/charlesmbeckwith/charliflix/releases/tag/v';
  function isReleaseUrl(value) { return typeof value === 'string' && value.startsWith(releasePrefix) && /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(value.slice(releasePrefix.length)); }
  const updateBridge=window.charliflixUpdates||window.chrome?.webview;
  let hostedMode=false;
  const profileSync=window.CharliflixProfileSync||null,profileUI=window.CharliflixProfileUI||null;
  let profileRedirecting=false,activeProfileId=null,profileUnsubscribe=null;
  function profileReady(){return !profileSync||profileSync.getState().ready===true;}
  async function initializeProfile(hosted){
    profileUI?.setHosted(hosted);
    if(!profileSync)return true;
    await profileSync.initialize({hosted});
    if(profileSync.getState().ready)return true;
    return new Promise(resolve=>{let unsubscribe;const changed=value=>{if(value.ready||value.mode==='expired'){unsubscribe?.();resolve(value.ready===true);}};unsubscribe=profileSync.subscribe(changed);changed(profileSync.getState());});
  }
  const HOSTED_SESSION_PERIOD=30000,HOSTED_SESSION_TIMEOUT=8000;
  let hostedSessionTimer=null,hostedSessionRequest=null,hostedSessionEpoch=0,hostedSessionExpired=false,hostedPageHidden=false;
  function stopHostedSessionChecks() {
    hostedSessionEpoch++;clearTimeout(hostedSessionTimer);hostedSessionTimer=null;
    const request=hostedSessionRequest;hostedSessionRequest=null;
    if(request){clearTimeout(request.timeout);request.controller.abort();request.cancel?.(new Error('Access check cancelled'));}
  }
  function stopHostedPlayback() {
    // Archive MP4s play directly from Archive.org, so rejecting our API requests
    // alone cannot stop an already loaded recording. Detach that source too.
    state.generation++;state.started=false;state.receivedPlayback=false;state.recoverableStall=false;
    nativeSuspended=true;archivePlayIntent=false;cancelFullscreenPlaybackResume();
    fullscreenPlayback=null;clearFullscreenExitPlayback();
    clearTimeout(state.retryTimer);clearTimeout(state.stallTimer);clearTimeout(controlsTimer);clearTimeout(seekFeedbackTimer);
    state.retryTimer=null;state.stallTimer=null;tap=null;pointerStart=null;pipEntryDeadline=0;
    clearArchive();archiveSelection=null;hideLoadingNow();resetWatchSample();
    state.hls?.destroy();state.hls=null;
    archiveUI?.close();window.CharliflixPlayerControls?.close();
    video.pause();video.removeAttribute('src');video.load();
  }
  function expireHostedSession() {
    if(hostedSessionExpired)return;
    hostedSessionExpired=true;stopHostedSessionChecks();stopHostedPlayback();profileSync?.expire();
    status('paused','Signed out','Your access has ended. Sign in to keep watching.');
    window.location.assign('/auth/login');
  }
  function armHostedSessionCheck(immediate=false) {
    clearTimeout(hostedSessionTimer);hostedSessionTimer=null;
    if(!hostedMode||hostedSessionExpired||hostedPageHidden||hostedSessionRequest)return;
    if(immediate){void checkHostedSession();return;}
    hostedSessionTimer=setTimeout(()=>{hostedSessionTimer=null;void checkHostedSession();},HOSTED_SESSION_PERIOD);
  }
  async function checkHostedSession() {
    if(!hostedMode||hostedSessionExpired||hostedPageHidden||hostedSessionRequest)return;
    const request={controller:new AbortController(),epoch:hostedSessionEpoch,cancel:null,timeout:null};
    hostedSessionRequest=request;
    const cancelled=new Promise((_,reject)=>{request.cancel=reject;});
    request.timeout=setTimeout(()=>{request.controller.abort();request.cancel(new Error('Access check timed out'));},HOSTED_SESSION_TIMEOUT);
    try {
      const response=await Promise.race([fetch('/api/access/session',{credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'},signal:request.controller.signal}),cancelled]);
      if(hostedSessionRequest!==request||request.epoch!==hostedSessionEpoch||hostedPageHidden||hostedSessionExpired)return;
      // A network failure is not evidence that access was revoked. Only the
      // server's explicit unauthenticated response ends a playing session.
      if(response.status===401)expireHostedSession();
    } catch {} finally {
      clearTimeout(request.timeout);
      if(hostedSessionRequest===request){hostedSessionRequest=null;armHostedSessionCheck();}
    }
  }
  let nativeUpdateMode=false;
  let nativeUpdateReady=false;
  function receiveUpdate(event) {
    if(hostedMode)return;
    const data=event?.data;
    if(!data||data.type!=='charliflix-updater'||typeof data.status!=='string'||data.status==='unsupported')return;
    if(!['idle','checking','current','no-release','downloading','ready','restarting','available-manual','error'].includes(data.status))return;
    nativeUpdateMode=true;nativeUpdateReady=data.status==='ready';
    $('restart-update').hidden=!nativeUpdateReady;
    $('restart-update').disabled=false;
    $('open-release').hidden=true;
    const busy=['checking','downloading','restarting'].includes(data.status);
    $('check-updates').disabled=busy;
    $('check-updates').textContent=busy?'Updating…':'Check for updates';
    if(data.status==='idle')return;
    if(data.automatic===true&&['checking','current','no-release','error'].includes(data.status))return;
    $('update-result').hidden=false;
    if(data.status==='checking')$('update-message').textContent='Checking for an update…';
    else if(data.status==='downloading')$('update-message').textContent=`Downloading update${Number.isFinite(data.progress)?` · ${Math.round(Math.min(100,Math.max(0,data.progress)))}%`:''}. You can keep watching.`;
    else if(data.status==='ready')$('update-message').textContent='An update is ready. Restart when you’re finished watching.';
    else if(data.status==='restarting')$('update-message').textContent='Closing the player and applying the update…';
    else if(data.status==='available-manual'&&isReleaseUrl(data.releaseUrl)){
      $('update-message').textContent='A new Mac version is available. Download and replace the app; automatic installation needs Apple signing.';
      $('open-release').href=data.releaseUrl;$('open-release').hidden=false;
    } else if(data.status==='current')$('update-message').textContent='You have the latest release.';
    else if(data.status==='no-release')$('update-message').textContent='There are no published releases yet. Check again later.';
    else $('update-message').textContent='Couldn’t update right now. Try again later.';
  }
  if(updateBridge?.postMessage){
    if(updateBridge.onMessage)updateBridge.onMessage(receiveUpdate);
    else updateBridge.addEventListener?.('message',receiveUpdate);
    updateBridge.postMessage({type:'charliflix-updater',action:'status'});
  }
  $('restart-update').addEventListener('click',()=>{
    if(!nativeUpdateMode||!nativeUpdateReady)return;
    $('restart-update').disabled=true;
    updateBridge.postMessage({type:'charliflix-updater',action:'restart'});
  });
  $('check-updates').addEventListener('click', async () => {
    if(hostedMode)return;
    if(nativeUpdateMode){updateBridge.postMessage({type:'charliflix-updater',action:'check'});return;}
    const button = $('check-updates');
    button.disabled = true;
    button.textContent = 'Checking…';
    $('update-result').hidden = false;
    $('update-message').textContent = 'Checking GitHub for a new release…';
    $('open-release').hidden = true;
    try {
      const response = await fetch('/api/updates');
      if (!response.ok) throw new Error('Update check failed.');
      const result = await response.json();
      if (result.status === 'available' && isReleaseUrl(result.releaseUrl)) {
        $('update-message').textContent = /CharliflixAndroid\//.test(window.navigator?.userAgent||'') ? `Version ${result.latestVersion} is available. Download the Android APK and install it over Charliflix to keep your settings.` : `Version ${result.latestVersion} is available. Download it from the release page, then replace your app.`;
        $('open-release').href = result.releaseUrl;
        $('open-release').hidden = false;
      } else if (result.status === 'current') {
        $('update-message').textContent = 'You have the latest release.';
      } else if (result.status === 'no-release') {
        $('update-message').textContent = 'There are no published releases yet. Check again later.';
      } else {
        $('update-message').textContent = result.reason === 'rate-limit' ? 'GitHub’s update limit was reached. Try again later.' : 'Couldn’t check for updates. Try again later.';
      }
    } catch { $('update-message').textContent = 'Couldn’t check for updates. Try again later.'; }
    finally { button.disabled = false; button.textContent = 'Check for updates'; }
  });
  const versionReady=fetch('/api/version').then(response => { if (!response.ok) throw new Error('Version unavailable.'); return response.json(); }).then(data => {
    if (typeof data.version === 'string' && /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(data.version)) $('app-version').textContent = `v${data.version}`;
    window.CharliflixReleaseNotes?.setMetadata(data);
    return data.hosted===true;
  }).catch(()=>{window.CharliflixReleaseNotes?.setMetadata(null);return window.location?.protocol==='https:';}).then(hosted=>{
    if(hosted){hostedMode=true;$('check-updates').hidden=true;$('sign-out').hidden=false;$('update-result').hidden=true;armHostedSessionCheck(true);}
    return initializeProfile(Boolean(hosted));
  });
  $('sign-out').addEventListener('click',async()=>{
    if(!hostedMode)return;
    const button=$('sign-out');button.disabled=true;
    try {
      const response=await fetch('/auth/logout',{method:'POST',credentials:'same-origin'});
      if(!response.ok&&response.status!==401)throw new Error('Sign-out unavailable');
      expireHostedSession();
    } catch {
      button.disabled=false;$('settings-status').textContent='Couldn’t sign out. Try again.';
    }
  });
  const initials = { '339':'CN', '310':'CC', '317':'FX', '298':'FXX', '303':'AMC', '51':'abc', '52':'CBS', '53':'NBC', '54':'FOX', '210':'PBS', '300':'CW', '1054':'[as]' };
  const names = { '339':'Cartoon Network', '310':'Comedy Central', '317':'FX', '298':'FXX', '303':'AMC', '51':'ABC', '52':'CBS', '53':'NBC', '54':'FOX', '210':'PBS', '300':'CW' };
  const state = { channels:[], selected:null, hls:null, started:false, retries:0, mediaRecoveries:0, generation:0, retryTimer:null, stallTimer:null, muted:false, volume:0.75, feed:null, attemptedFeeds:new Set(), feedChoices:Object.create(null), fallbackFrom:'', startupDelay:35000, receivedPlayback:false, recoverableStall:false, lastTime:0, lastProgressAt:0 };
  let personalStorage;try{personalStorage=profileSync?.storage||window.localStorage||localStorage;}catch{}
  const feedMemory=window.CharliflixLibrary?.createFeedMemory?.({storage:personalStorage});
  let libraryController=null;
  let archivePlayback=null, archiveController=null, archiveTimer=null, archivePlayIntent=true, archiveSelection=null, archiveUI=null;
  let nativeSuspended=false;
  let pictureInPicture=false, webPictureInPicture=false, pipBusy=false, pipEntryDeadline=0, currentProgrammes={}, watchSample=null;
  const pipButton=$('picture-in-picture');
  const androidNative=/CharliflixAndroid\//.test(window.navigator?.userAgent||'');
  let sessionStart=null, archiveShifted=false, seekFeedbackTimer=null, tap=null, pointerStart=null, lastTouchSeek=-Infinity;
  let mediaAnchor=null;
  let loadingVisual={generation:0,startup:true,anchor:null,message:'',showTimer:null,hideTimer:null};
  function cancelLoadingTimers() { clearTimeout(loadingVisual.showTimer);clearTimeout(loadingVisual.hideTimer);loadingVisual.showTimer=null;loadingVisual.hideTimer=null; }
  function hideLoadingNow() { cancelLoadingTimers();$('loading-overlay').hidden=true; }
  function paintLoading(message) { if($('loading-text').textContent!==message)$('loading-text').textContent=message;$('loading-overlay').hidden=false; }
  function beginLoading(message) { cancelLoadingTimers();loadingVisual={generation:state.generation,startup:true,anchor:null,message,showTimer:null,hideTimer:null};paintLoading(message); }
  function loadingEligible() { return loadingVisual.generation===state.generation&&state.started&&!nativeSuspended&&document.hidden!==true&&$('error-overlay').hidden; }
  function updateStartupLoading(message) { if(loadingVisual.generation!==state.generation||!loadingVisual.startup)return;loadingVisual.message=message;if(!$('loading-overlay').hidden)paintLoading(message); }
  function queueLoadingHide() {
    clearTimeout(loadingVisual.showTimer);loadingVisual.showTimer=null;
    if(loadingVisual.startup||$('loading-overlay').hidden||loadingVisual.hideTimer!==null)return;
    const current=loadingVisual;
    current.hideTimer=setTimeout(()=>{current.hideTimer=null;if(current===loadingVisual&&loadingEligible()&&!video.paused&&!video.seeking&&video.readyState>=2&&document.body.dataset.playback==='playing')$('loading-overlay').hidden=true;},200);
  }
  function showBufferingLoading() {
    clearTimeout(loadingVisual.hideTimer);loadingVisual.hideTimer=null;
    loadingVisual.anchor={position:video.currentTime,time:Date.now()};
    if(!loadingEligible())return;
    if(loadingVisual.startup){
      // The initial archive seek can emit many waiting/playing pairs. Keep its
      // programme label and spinner in place until media time actually moves.
      if(state.selected?.playbackType!=='file')updateStartupLoading(`${feedProgress('Buffering')}…`);
      if($('loading-overlay').hidden)paintLoading(loadingVisual.message);
      return;
    }
    if(!$('loading-overlay').hidden||loadingVisual.showTimer!==null)return;
    const current=loadingVisual;
    current.showTimer=setTimeout(()=>{current.showTimer=null;if(current===loadingVisual&&loadingEligible()&&!video.paused&&document.body.dataset.playback==='buffering')paintLoading(`${feedProgress('Buffering')}…`);},250);
  }
  function loadingPlaybackStarted() { if(!loadingVisual.anchor)loadingVisual.anchor={position:video.currentTime,time:Date.now()};queueLoadingHide(); }
  function loadingPlaybackProgress() {
    if(!loadingEligible()||video.paused||video.seeking||video.error||video.readyState<2)return false;
    const sample={position:video.currentTime,time:Date.now()},before=loadingVisual.anchor;
    if(!before){loadingVisual.anchor=sample;return false;}
    const wall=sample.time-before.time,media=sample.position-before.position;
    if(media<=0.05)return false;
    loadingVisual.anchor=sample;
    if(wall<=0||media*1000>wall*1.5+500)return false;
    loadingVisual.startup=false;queueLoadingHide();return true;
  }
  const rewindLimit=300;
  const blockId=value=>typeof value==='string'&&/^[a-f0-9]{24}$/.test(value);
  function manualArchive() { return archivePlayback?.mode==='block'; }
  function advancedArchiveEnabled() { return window.CharliflixSettings?.isAdvancedAdultSwimEnabled?.()===true; }
  let archiveControlsShown=true;
  try{archiveControlsShown=personalStorage?.getItem('charliflix:adult-swim-controls-visible:v1')!=='false';}catch{}
  function setArchiveControlsShown(value){
    archiveControlsShown=value===true;
    try{personalStorage?.setItem('charliflix:adult-swim-controls-visible:v1',String(archiveControlsShown));}catch{}
    archiveUI?.close();updateArchiveControls();
  }
  function updateArchiveControls() {
    const available=state.selected?.id==='1054'&&advancedArchiveEnabled(),toggle=$('archive-controls-toggle'),changed=toggle.hidden===available;
    toggle.hidden=!available;
    toggle.setAttribute('aria-expanded',String(available&&archiveControlsShown));
    const action=archiveControlsShown?'Hide Adult Swim playback controls':'Show Adult Swim playback controls';
    toggle.setAttribute('aria-label',action);toggle.title=action;
    $('archive-error-browse').hidden=!available;
    const duration=archivePlayback?archivePlayback.trimEnd-archivePlayback.trimStart:0;
    archiveUI?.update({visible:state.selected?.id==='1054'&&archiveControlsShown,enabled:advancedArchiveEnabled(),mode:manualArchive()?'block':'rotation',
      blockId:archivePlayback?.blockId||null,title:archivePlayback?.programTitle||'',position:archivePlayback?Math.max(0,Math.min(duration,video.currentTime-archivePlayback.trimStart)):0,duration,
      canSeek:Boolean(archivePlayback&&blockId(archivePlayback.blockId)&&archivePlayback.positioned&&video.readyState>=1&&!video.seeking&&!nativeSuspended&&$('error-overlay').hidden),loading:state.started&&!archivePlayback});
    if(changed)window.CharliflixPlayerControls?.refresh();
  }
  function paintArchiveProgramme() {
    const programme=manualArchive()?{title:archivePlayback.programTitle}:currentProgrammes['1054']||(archivePlayback?{title:archivePlayback.programTitle}:null);
    for(const node of document.querySelectorAll('[data-channel-now="1054"]')){node.textContent=programme?.title||'Loading guide…';node.title=manualArchive()?`${archivePlayback.programTitle} · Selected block`:programme?.title||'';}
    if(manualArchive())for(const node of document.querySelectorAll('[data-channel-episode="1054"],[data-channel-watched="1054"]'))node.hidden=true;
    window.CharliflixScrollText?.refresh();
  }
  function chooseArchiveBlock(id) {
    if(!advancedArchiveEnabled()||!blockId(id)||state.selected?.id!=='1054')return;
    nativeSuspended=false;start(state.selected,{feed:state.feed,archiveBlockId:id});
  }
  function nextArchiveBlock() { if(advancedArchiveEnabled()&&blockId(archivePlayback?.nextBlockId))chooseArchiveBlock(archivePlayback.nextBlockId); }
  function returnArchiveRotation() { if(state.selected?.id!=='1054')return;nativeSuspended=false;start(state.selected,{feed:state.feed}); }
  function scrubArchive(position) {
    if(!advancedArchiveEnabled()||!archivePlayback||!blockId(archivePlayback.blockId)||!Number.isFinite(position)||video.readyState<1||video.seeking||nativeSuspended||!$('error-overlay').hidden)return;
    const ceiling=Math.min(archivePlayback.trimEnd,Number.isFinite(video.duration)?video.duration:archivePlayback.trimEnd);
    const target=Math.max(archivePlayback.trimStart,Math.min(archivePlayback.trimStart+position,Math.max(archivePlayback.trimStart,ceiling-.05)));
    if(video.paused)cancelFullscreenPlaybackResume();
    resetWatchSample();
    try{video.currentTime=target;}catch{seekFeedback('This recording could not seek there','forward');return;}
    detachArchiveRotation();
    state.lastTime=target;state.lastProgressAt=Date.now();
    if(!video.paused)armStallTimer();
    paintArchiveProgramme();updateSeekControls();updateArchiveControls();
  }
  function detachArchiveRotation() {
    if(!archivePlayback||!blockId(archivePlayback.blockId))return;
    clearTimeout(archiveTimer);archiveTimer=null;
    archiveSelection=archivePlayback.blockId;archivePlayback.mode='block';archiveShifted=true;
    paintArchiveProgramme();
  }
  archiveUI=window.CharliflixArchiveUI?.create?.({document,window,fetch,onSelectBlock:chooseArchiveBlock,onSeek:scrubArchive,onNext:nextArchiveBlock,onReturn:returnArchiveRotation})||null;
  window.charliflixArchiveControlsChanged=()=>{archiveUI?.close();updateArchiveControls();};
  $('archive-controls-toggle').addEventListener('click',()=>{if(state.selected?.id==='1054'&&advancedArchiveEnabled())setArchiveControlsShown(!archiveControlsShown);});
  function resetWatchSample() { watchSample=null;feedMemory?.reset();window.CharliflixHistory?.flush();window.CharliflixStats?.tracker?.reset(); }
  function sampleSuccessfulFeed() {feedMemory?.sample({channelId:state.selected?.id,feedId:state.feed?.id,generation:state.generation,position:video.currentTime,time:Date.now(),playing:state.started&&state.receivedPlayback&&!nativeSuspended&&!video.paused&&!video.seeking&&!video.error&&video.readyState>=2,stalled:document.body.dataset.playback!=='playing'});}
  function sampleViewingStats() {
    const time=Date.now(),programme=manualArchive()?{channelId:state.selected.id,title:archivePlayback.programTitle}:currentProgrammes[state.selected?.id];
    const mediaTime=archivePlayback?archivePlayback.receivedAt+(video.currentTime-archivePlayback.startTime)*1000:mediaAnchor?mediaAnchor.time+(video.currentTime-mediaAnchor.position)*1000:time;
    window.CharliflixStats?.tracker?.sample({channelId:state.selected?.id,channelName:names[state.selected?.id]||state.selected?.name,
      programme:manualArchive()?programme:programme&&Number.isFinite(mediaTime)&&mediaTime>=programme.start&&mediaTime<programme.end?programme:null,position:video.currentTime,time,generation:state.generation,
      playing:state.started&&state.receivedPlayback&&!nativeSuspended&&!video.paused&&!video.ended&&!video.error&&video.readyState>=2,
      stalled:document.body.dataset.playback!=='playing',seeking:video.seeking});
  }
  function samplePlayback() {
    if(manualArchive()){watchSample=null;return;}
    const clock=Date.now();
    const now=archivePlayback?archivePlayback.receivedAt+(video.currentTime-archivePlayback.startTime)*1000:mediaAnchor?mediaAnchor.time+(video.currentTime-mediaAnchor.position)*1000:clock;
    const programme=currentProgrammes[state.selected?.id];
    if(!Number.isFinite(now)||!programme||now<programme.start||now>=programme.end){watchSample=null;return;}
    const current={time:clock,position:video.currentTime,generation:state.generation,programme};
    const previous=watchSample;watchSample=current;
    if(!previous||!programme||previous.programme?.start!==programme.start||previous.programme?.channelId!==programme.channelId||previous.generation!==state.generation)return;
    const wall=clock-previous.time,media=(video.currentTime-previous.position)*1000;
    if(wall<=0||wall>5000||media<=0||media>wall*1.5+500||video.readyState<2||!state.receivedPlayback)return;
    window.CharliflixHistory?.recordCoverage(programme,now-Math.min(wall,media),now);
  }
  window.charliflixSuspend=()=>{nativeSuspended=true;hideLoadingNow();resetWatchSample();clearTimeout(state.stallTimer);clearTimeout(archiveTimer);state.hls?.stopLoad();video.pause();};
  window.charliflixAndroidState=()=>{
    const rect=video.getBoundingClientRect();
    return {playing:state.started&&state.receivedPlayback&&!nativeSuspended&&!video.paused&&!video.ended&&!video.error&&$('error-overlay').hidden,
      pictureInPictureEnabled:window.CharliflixSettings?.isPictureInPictureEnabled()!==false,
      videoWidth:video.videoWidth||0,videoHeight:video.videoHeight||0,
      rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},viewportWidth:window.innerWidth,viewportHeight:window.innerHeight};
  };
  window.charliflixSetPictureInPicture=(enabled,options={})=>{
    pictureInPicture=enabled===true;
    webPictureInPicture=pictureInPicture&&options.native===false;
    if(pictureInPicture){archiveUI?.close();window.CharliflixReleaseNotes?.close();window.CharliflixStatsUI?.close();window.CharliflixPlayerControls?.close();window.CharliflixSettings?.close();libraryController?.closeAll();for(let i=0;i<2&&guideController?.isOpen();i++)guideController.close();}
    document.body.classList.toggle('picture-in-picture',pictureInPicture&&!webPictureInPicture);
    document.body.classList.toggle('web-picture-in-picture',webPictureInPicture);
    if(!pictureInPicture)window.CharliflixScrollText?.refresh();
    updatePictureInPictureControl();
  };
  function browserPictureInPictureActive() { return webPictureInPicture||document.pictureInPictureElement===video||video.webkitPresentationMode==='picture-in-picture'; }
  function appleTouchPresentation() { return typeof video.webkitSetPresentationMode==='function'&&((window.navigator?.maxTouchPoints||0)>0||'ontouchstart' in window); }
  function pictureInPictureHint() {
    const standalone=window.navigator?.standalone===true||window.matchMedia?.('(display-mode: standalone)')?.matches===true;
    return standalone&&appleTouchPresentation()&&state.receivedPlayback&&!pictureInPictureSupport().backend?'Picture-in-picture isn’t available in this Home Screen app.\nOpen Charliflix in Safari.':'';
  }
  function pictureInPictureSupport() {
    if(androidNative)return {available:false,backend:null};
    const webkit=typeof video.webkitSetPresentationMode==='function';
    const standard=typeof video.requestPictureInPicture==='function';
    const available=webkit||standard;
    if(typeof video.webkitSupportsPresentationMode==='function'){
      try{if(!video.webkitSupportsPresentationMode('picture-in-picture'))return {available,backend:null};}
      catch{return {available,backend:null};}
    }
    return {available,backend:webkit?'webkit':standard&&document.pictureInPictureEnabled===true?'standard':null};
  }
  function updatePictureInPictureControl() {
    const support=pictureInPictureSupport(),active=browserPictureInPictureActive();
    const enabled=window.CharliflixSettings?.isPictureInPictureEnabled()!==false;
    pipButton.hidden=!support.available;
    pipButton.disabled=pipBusy||!active&&(!enabled||!support.backend||!state.started||!state.receivedPlayback||video.readyState<1||Boolean(video.error));
    pipButton.setAttribute('aria-pressed',String(active));
    pipButton.setAttribute('aria-label',active?'Exit picture in picture':'Enter picture in picture');
    pipButton.title=active?'Return video to this window':!enabled?'Picture in picture is turned off in Settings':pictureInPictureHint()||(!support.backend?'Picture in picture is unavailable for this video or browser':'Picture in picture');
    if(pictureInPictureHint()&&enabled&&document.body.dataset.playback==='playing')$('playback-note').textContent=pictureInPictureHint();
    window.CharliflixSettings?.setPictureInPictureSupported?.(androidNative||support.available);
    if('autoPictureInPicture' in video)try{video.autoPictureInPicture=enabled;}catch{}
  }
  async function setBrowserPictureInPicture(enabled) {
    if(pipBusy||androidNative)return;
    const active=browserPictureInPictureActive();
    if(active===enabled)return;
    const support=pictureInPictureSupport();
    if(enabled&&(!support.backend||window.CharliflixSettings?.isPictureInPictureEnabled()===false))return;
    pipBusy=true;pipEntryDeadline=enabled?Date.now()+10000:0;updatePictureInPictureControl();
    let accepted=false;
    try {
      if(!enabled){
        if(video.webkitPresentationMode==='picture-in-picture'&&typeof video.webkitSetPresentationMode==='function')await video.webkitSetPresentationMode('inline');
        else if(typeof document.exitPictureInPicture==='function')await document.exitPictureInPicture();
        else throw new Error('Picture in picture unavailable');
      } else if(support.backend==='webkit')await video.webkitSetPresentationMode('picture-in-picture');
      else {
        if(document.fullscreenElement)await document.exitFullscreen();
        await video.requestPictureInPicture();
      }
      accepted=enabled;
    } catch {
      $('playback-note').textContent=enabled?'Picture in picture isn’t available right now. Try Safari or your browser’s video controls.':'Couldn’t close picture in picture. Use the floating window’s controls.';
    } finally {
      pipBusy=false;
      // WebKit returns void before its native presentation event can arrive.
      if(!accepted||browserPictureInPictureActive())pipEntryDeadline=0;
      updatePictureInPictureControl();
    }
  }
  pipButton.addEventListener('click',()=>setBrowserPictureInPicture(!browserPictureInPictureActive()));
  window.charliflixPictureInPicturePreferenceChanged=()=>{
    updatePictureInPictureControl();
    if(window.CharliflixSettings?.isPictureInPictureEnabled()===false){pipEntryDeadline=0;if(browserPictureInPictureActive())void setBrowserPictureInPicture(false);}
  };
  function clearArchive() { clearTimeout(archiveTimer);archiveTimer=null;archiveController?.abort();archiveController=null;archivePlayback=null;archiveShifted=false;paintArchiveProgramme();updateArchiveControls(); }
  function archiveExpired() { return archivePlayback && !manualArchive() && !archiveShifted && Date.now()-archivePlayback.receivedAt >= archivePlayback.endsAt-archivePlayback.serverTime; }
  function continueArchive() {
    if(state.selected?.playbackType!=='file')return;
    if(manualArchive()){
      if(blockId(archivePlayback.nextBlockId))start(state.selected,{feed:state.feed,archiveBlockId:archivePlayback.nextBlockId});
      else{video.pause();status('paused','Block ended','Choose another archive block or return to rotation.');}
    }else start(state.selected,{feed:state.feed});
  }
  function armArchive() {
    clearTimeout(archiveTimer);
    if(!archivePlayback||manualArchive()||video.paused)return;
    const generation=state.generation;
    const remaining=archiveShifted?(archivePlayback.trimEnd-video.currentTime)*1000:archivePlayback.endsAt-archivePlayback.serverTime-(Date.now()-archivePlayback.receivedAt);
    archiveTimer=setTimeout(()=>{if(generation!==state.generation||video.paused)return;if(archiveShifted&&video.currentTime<archivePlayback.trimEnd-0.1)armArchive();else continueArchive();},Math.max(100,remaining));
  }
  async function startArchive(base,generation) {
    const controller=new AbortController();archiveController=controller;
    const selected=archiveSelection;
    try {
      const response=await fetch(selected?`${base}/blocks/${selected}/playback`:`${base}/playback`,{signal:controller.signal});
      if(!response.ok)throw new Error('The archive channel is unavailable.');
      const data=await response.json();
      if(generation!==state.generation)return;
      const url=new URL(data.url);
      if(data.type!=='file'||url.protocol!=='https:'||url.hostname!=='archive.org'||url.username||url.password||url.port||url.search||url.hash||!url.pathname.startsWith('/download/')||!url.pathname.toLowerCase().endsWith('.mp4')||
        ![data.startTime,data.trimStart,data.trimEnd,data.serverTime,data.endsAt].every(Number.isFinite)||data.startTime<data.trimStart||data.trimStart<0||data.startTime>=data.trimEnd||data.trimEnd>172800||data.endsAt<=data.serverTime||data.endsAt-data.serverTime>172800000||
        selected&&(data.mode!=='block'||data.blockId!==selected||!blockId(data.nextBlockId)||data.startTime!==data.trimStart))throw new Error('Unsupported archive playback.');
      archivePlayback={...data,mode:selected?'block':'rotation',receivedAt:Date.now(),generation,positioned:false,awaitingSeek:false};
      updateStartupLoading(`Loading ${data.programTitle||'Adult Swim archive'}…`);
      $('go-live').title='Return to the current position in the archive rotation';
      video.preload='metadata';video.src=url.href;video.load();
      paintArchiveProgramme();updateArchiveControls();
    } catch(error) {
      if(generation===state.generation&&error.name!=='AbortError')fail('The archive recording could not be loaded. Try again in a moment.');
    } finally { if(archiveController===controller)archiveController=null; }
  }
  try { state.muted = localStorage.getItem('channel-room:muted') === 'true'; const stored = localStorage.getItem('channel-room:volume'); if(stored !== null && Number.isFinite(Number(stored))) state.volume = Math.min(1,Math.max(0,Number(stored))); } catch {}
  try { const choices=JSON.parse(localStorage.getItem('channel-room:feeds')||'{}'); for(const [id,feed] of Object.entries(choices||{})) if(typeof feed==='string')state.feedChoices[id]=feed; } catch {}
  video.muted = state.muted;
  video.volume = state.volume;
  let guideController = null;
  let theater = false;
  let previousScroll = 0;
  let controlsTimer;
  const controls = document.querySelector('.player-controls');
  const stage=document.querySelector('.stage');
  function overlayControls() { return theater||document.fullscreenElement===stage; }
  function updateSearchPlacement() {
    const player=window.CharliflixSettings?.getSearchPlacement?.()==='player';
    const home=$(player?'player-search':'lineup-search');
    if(home&&$('search-channels').parentElement!==home)home.append($('search-channels'));
    $('lineup-search').hidden=player;
    $('player-search').hidden=!player;
  }
  window.charliflixSearchPlacementChanged=updateSearchPlacement;
  updateSearchPlacement();
  function hideTheaterControls() {
    if(!overlayControls())return;
    clearTimeout(controlsTimer);
    window.CharliflixPlayerControls?.close(false);
    if(controls.contains(document.activeElement)||$('archive-controls').contains(document.activeElement)||document.querySelector('.playback-metadata').contains(document.activeElement)||$('hide-controls')===document.activeElement)stage.focus({preventScroll:true});
    controls.inert=true;
    $('archive-controls').inert=true;
    document.querySelector('.playback-metadata').inert=true;
    $('hide-controls').tabIndex=-1;
    clearTimeout(controlsTimer);
    document.body.classList.add('controls-hidden');
  }
  $('hide-controls').addEventListener('click',hideTheaterControls);
  function showTheaterControls() {
    clearTimeout(controlsTimer);
    controls.inert=false;
    $('archive-controls').inert=false;
    document.querySelector('.playback-metadata').inert=false;
    $('hide-controls').tabIndex=0;
    $('hide-controls').hidden=!overlayControls();
    document.body.classList.remove('controls-hidden');
    if(overlayControls() && !video.paused) controlsTimer = setTimeout(() => {
      if(!controls.matches(':hover')&&!$('archive-controls').matches(':hover')&&!controls.contains(document.activeElement)&&!$('archive-controls').contains(document.activeElement)&&!archiveUI?.isOpen()&&!window.CharliflixPlayerControls?.isOpen())hideTheaterControls();
    }, 3000);
  }
  function setTheater(enabled) {
    if(theater === enabled) return;
    theater = enabled;
    if(enabled) previousScroll = window.scrollY;
    document.body.classList.toggle('theater-mode', enabled);
    $('theater').setAttribute('aria-pressed', String(enabled));
    $('theater').setAttribute('aria-label', enabled ? 'Exit theater mode' : 'Enter theater mode');
    $('theater').querySelector('span').textContent = enabled ? 'Exit theater' : 'Theater';
    $('theater').title = enabled ? 'Exit theater mode (T or Escape)' : 'Theater mode (T)';
    window.scrollTo(0, enabled ? 0 : previousScroll);
    try { localStorage.setItem('channel-room:theater', String(enabled)); } catch {}
    showTheaterControls();
  }
  function saveAudio() { try { localStorage.setItem('channel-room:muted', String(video.muted)); localStorage.setItem('channel-room:volume', String(video.volume)); } catch {} }
  function updateAudio() {
    const silent = video.muted || video.volume === 0;
    $('mute-toggle').setAttribute('aria-label',silent?'Unmute':'Mute');
    $('volume-wave').setAttribute('d',silent?'M17 9l5 6m0-6-5 6':'M17 8c3 2 3 6 0 8m3-11c5 4 5 10 0 14');
    $('volume').value = String(Math.round(video.volume*100));
    $('volume-value').textContent = `${Math.round(video.volume*100)}%`;
  }
  function updatePlay() { const paused=video.paused; $('play-toggle').setAttribute('aria-label',paused?'Play':'Pause'); $('play-path').setAttribute('d',paused?'m8 5 11 7-11 7z':'M7 5h4v14H7zM15 5h4v14h-4z'); }
  let videoFit='contain';
  function setVideoFit(value) {
    videoFit=value==='cover'?'cover':'contain';
    document.body.classList.toggle('video-cover',videoFit==='cover');
    $('fit-screen').setAttribute('aria-pressed',String(videoFit==='cover'));
    $('fit-screen').setAttribute('aria-label',videoFit==='cover'?'Show whole picture':'Fit to screen');
    $('fit-screen').title=videoFit==='cover'?'Show whole picture (remove crop)':'Fit to screen (crop edges)';
    try{localStorage.setItem('charliflix:video-fit',videoFit);}catch{}
  }
  try{setVideoFit(localStorage.getItem('charliflix:video-fit'));}catch{setVideoFit('contain');}
  $('fit-screen').addEventListener('click',()=>setVideoFit(videoFit==='cover'?'contain':'cover'));
  function ranges(value) {
    const result=[];
    try{for(let i=0;i<Math.min(value?.length||0,100);i++){const start=value.start(i),end=value.end(i);if(Number.isFinite(start)&&Number.isFinite(end)&&end>start)result.push([start,end]);}}catch{}
    return result;
  }
  function livePosition() {
    if(manualArchive())return archivePlayback.trimEnd-.05;
    if(archivePlayback)return Math.min(archivePlayback.trimEnd-0.05,archivePlayback.startTime+(Date.now()-archivePlayback.receivedAt)/1000);
    const sync=state.hls?.liveSyncPosition;
    if(Number.isFinite(sync))return sync;
    const available=ranges(video.seekable);
    return available.length?available.at(-1)[1]-0.1:video.currentTime;
  }
  function seekRanges() {
    if(manualArchive()){
      if(!archivePlayback.positioned||nativeSuspended||!$('error-overlay').hidden||video.readyState<1)return [];
      const end=Math.min(archivePlayback.trimEnd,Number.isFinite(video.duration)?video.duration:archivePlayback.trimEnd)-.05;
      return end>=archivePlayback.trimStart?[[archivePlayback.trimStart,end]]:[];
    }
    if(!state.started||!state.receivedPlayback||sessionStart===null||nativeSuspended||!$('error-overlay').hidden)return [];
    const edge=livePosition(),floor=Math.max(sessionStart,edge-rewindLimit,archivePlayback?.trimStart||0);
    const ceiling=Math.min(edge,archivePlayback?.trimEnd??Infinity,Number.isFinite(video.duration)?video.duration:Infinity);
    return ranges(state.hls?video.buffered:video.seekable).map(([start,end])=>[Math.max(start+0.05,floor),Math.min(end-0.1,ceiling)]).filter(([start,end])=>end>=start);
  }
  function updateSeekControls() {
    // Keep downloading the intervening live segments while watching behind.
    // Otherwise a short forward buffer can stop loading until the playlist
    // has already dropped the segments needed to bridge back to live.
    if(state.hls?.config){
      const delay=Math.min(rewindLimit,Math.max(0,livePosition()-video.currentTime));
      state.hls.config.maxBufferLength=24+delay;
      state.hls.config.backBufferLength=Math.max(0,rewindLimit-delay);
    }
    const available=seekRanges(),position=video.currentTime;
    $('seek-back').disabled=!available.some(([start])=>start<position-0.2);
    $('seek-forward').disabled=!available.some(([,end])=>end>position+0.2);
    const delayed=manualArchive()||state.receivedPlayback&&(!archivePlayback||archiveShifted)&&livePosition()-position>3;
    $('go-live').classList.toggle('is-delayed',delayed);
    $('go-live').setAttribute('aria-label',manualArchive()?'Return to rotation':delayed?'Return to live position':'Live position');
    if(document.body.dataset.playback==='playing'){
      $('state-text').textContent=manualArchive()?'Block':delayed?'Delayed':archivePlayback?'Archive':'Live';
      $('playback-note').textContent=manualArchive()?`${archivePlayback.programTitle} · Selected block`:delayed?`${Math.round(livePosition()-position)} seconds behind live · ${feedLabel()}`:archivePlayback?`${archivePlayback.programTitle} · Charliflix rotation`:`Watching live · ${feedLabel()}`;
      if(pictureInPictureHint()&&window.CharliflixSettings?.isPictureInPictureEnabled()!==false)$('playback-note').textContent=pictureInPictureHint();
    }
    updateArchiveControls();
  }
  function seekFeedback(message,direction) {
    const feedback=$('seek-feedback');clearTimeout(seekFeedbackTimer);
    feedback.textContent=message;feedback.dataset.direction=direction;feedback.hidden=false;
    seekFeedbackTimer=setTimeout(()=>{feedback.hidden=true;},1200);
  }
  function seekBy(seconds) {
    const available=seekRanges(),position=video.currentTime,direction=seconds<0?'back':'forward';
    if(!available.length){seekFeedback('No rewind buffer available yet',direction);return;}
    const desired=Math.max(available[0][0],Math.min(available.at(-1)[1],position+seconds));
    let target;
    for(const [start,end] of available){if(desired>=start&&desired<=end){target=desired;break;}}
    if(target===undefined){const candidates=available.flat();target=candidates.reduce((best,value)=>Math.abs(value-desired)<Math.abs(best-desired)?value:best);}
    if((seconds<0&&target>=position-0.2)||(seconds>0&&target<=position+0.2)){seekFeedback(seconds<0?'Start of available buffer':'At live position',direction);return;}
    resetWatchSample();
    try{video.currentTime=target;}catch{seekFeedback('This feed cannot seek here',direction);return;}
    if(archivePlayback)archiveShifted=true;
    state.lastTime=target;state.lastProgressAt=Date.now();
    if(!video.paused){armStallTimer();armArchive();}
    updateSeekControls();seekFeedback(`${seconds<0?'−':'+'}${Math.round(Math.abs(target-position))} seconds`,direction);
  }
  $('seek-back').addEventListener('click',()=>seekBy(-15));
  $('seek-forward').addEventListener('click',()=>seekBy(15));
  const screen=$('screen');
  function tapAllowed(event) { return state.receivedPlayback&&!nativeSuspended&&$('error-overlay').hidden&&$('idle-slate').hidden&&!event.target.closest('button,input,select,a'); }
  screen.addEventListener('pointerdown',event=>{
    if(event.isPrimary===false){tap=null;pointerStart=null;return;}
    pointerStart=event.pointerType!=='mouse'&&tapAllowed(event)?{id:event.pointerId,x:event.clientX,y:event.clientY,time:Date.now()}:null;
  });
  screen.addEventListener('pointercancel',()=>{tap=null;pointerStart=null;});
  screen.addEventListener('pointerup',event=>{
    const start=pointerStart;pointerStart=null;
    if(!start||event.isPrimary===false||event.pointerId!==start.id||!tapAllowed(event)||Date.now()-start.time>350||Math.hypot(event.clientX-start.x,event.clientY-start.y)>18){tap=null;return;}
    const bounds=screen.getBoundingClientRect(),side=event.clientX-bounds.x<bounds.width/2?'back':'forward';
    if(tap&&tap.side===side&&Date.now()-tap.time<=350&&Math.hypot(event.clientX-tap.x,event.clientY-tap.y)<55){event.preventDefault();lastTouchSeek=Date.now();tap=null;seekBy(side==='back'?-15:15);}
    else tap={side,time:Date.now(),x:event.clientX,y:event.clientY};
  });
  screen.addEventListener('dblclick',event=>{if(Date.now()-lastTouchSeek<500||event.sourceCapabilities?.firesTouchEvents||!tapAllowed(event))return;event.preventDefault();const bounds=screen.getBoundingClientRect();seekBy(event.clientX-bounds.x<bounds.width/2?-15:15);});
  function status(kind, label, detail) {
    document.body.dataset.playback = kind;
    if(kind!=='playing'){feedMemory?.reset();window.CharliflixStats?.tracker?.reset();}
    $('state-pill').dataset.state = kind;
    $('state-text').textContent = label;
    if(detail) $('playback-note').textContent = detail;
    $('now-kicker').textContent = kind === 'playing' ? 'NOW WATCHING' : kind === 'idle' ? 'READY TO WATCH' : 'YOUR CHANNEL';
    updatePlay();
    updateArchiveControls();
  }
  function feedsFor(channel) { return channel.feeds?.length ? channel.feeds : [{id:'default',label:'Primary feed',legacy:true}]; }
  function playableFeeds(channel) { return feedsFor(channel).filter(feed=>feed.enabled!==false); }
  function preferredFeed(channel) {
    const feeds=playableFeeds(channel);
    return feedMemory?.get(channel.id,feeds)||feeds.find(feed=>String(feed.id)===state.feedChoices[channel.id])||feeds.find(feed=>String(feed.id)===String(channel.defaultFeed))||feeds[0];
  }
  function renderFeeds(channel, feed) {
    $('feed-select').replaceChildren();
    for(const optionFeed of feedsFor(channel)) {
      const option=document.createElement('option');option.value=String(optionFeed.id);
      option.textContent=optionFeed.label||`Feed ${optionFeed.id}`;option.disabled=optionFeed.enabled===false;
      if(option.disabled){option.textContent+=' · unavailable';option.title=optionFeed.reason||'This feed is unavailable.';}
      $('feed-select').append(option);
    }
    $('feed-select').disabled=feedsFor(channel).length<2;
    if(feed)$('feed-select').value=String(feed.id);
    $('feed-select').title=feed?.detail||'Choose another feed if this one is unavailable or has no sound';
    $('next-feed').hidden=playableFeeds(channel).length<2;
  }
  function feedLabel() { return state.feed?.label||'Live feed'; }
  function feedProgress(action) { return state.fallbackFrom?`${state.fallbackFrom} failed; ${action.charAt(0).toLowerCase()+action.slice(1)} ${feedLabel()}`:`${action} ${feedLabel()}`; }
  function chooseFeed(feedId) {
    if(!state.selected)return;
    const feed=playableFeeds(state.selected).find(option=>String(option.id)===String(feedId));
    if(!feed)return;
    nativeSuspended=false;
    state.feedChoices[state.selected.id]=String(feed.id);
    try{localStorage.setItem('channel-room:feeds',JSON.stringify(state.feedChoices));}catch{}
    start(state.selected,{feed,archiveBlockId:archiveSelection});
  }
  function playbackDelay() { return state.selected?.playbackType==='file'?60000:25000; }
  function armStallTimer(delay=playbackDelay()) {
    clearTimeout(state.stallTimer);
    if(document.hidden===true)return;
    const generation=state.generation;
    const remaining=Math.max(0,delay-(Date.now()-state.lastProgressAt));
    state.stallTimer=setTimeout(()=>{
      if(document.hidden===true||generation!==state.generation||!state.started||nativeSuspended||!$('error-overlay').hidden)return;
      if(video.paused&&state.receivedPlayback)return;
      if(video.readyState>=2&&!video.paused&&Math.abs(video.currentTime-state.lastTime)>0.05){state.lastTime=video.currentTime;state.lastProgressAt=Date.now();armStallTimer();return;}
      advanceFeed('The feed stopped delivering playable video.',true);
    },remaining);
  }
  function advanceFeed(message, stalled=false) {
    clearTimeout(state.retryTimer);clearTimeout(state.stallTimer);
    const next=playableFeeds(state.selected).find(feed=>!state.attemptedFeeds.has(String(feed.id)));
    if(next){start(state.selected,{feed:next,attemptedFeeds:state.attemptedFeeds,automatic:true,failedFeed:feedLabel()});return;}
    state.hls?.stopLoad();
    const labels=[...state.attemptedFeeds].map(id=>feedsFor(state.selected).find(feed=>String(feed.id)===id)?.label||id);
    const extra=labels.length>1?` The available feeds have been tried (${labels.join(' → ')}).`:'';
    fail(`${message}${extra} You can retry or choose a feed manually.`,stalled&&Boolean(archivePlayback));
  }
  function channelRegion(channel) { return ({US:'USA',GB:'UK',CA:'Canada',AU:'Australia',NZ:'New Zealand'})[channel.country||'US']||'International'; }
  function select(channel) {
    state.selected = channel;
    const name=names[channel.id]||channel.name;
    $('now-title').textContent=name;
    $('small-channel').textContent=initials[channel.id]||name.slice(0,2);
    $('channel-description').replaceChildren(document.createTextNode(name+' '));
    const region=document.createElement('span');region.className='muted-text';region.textContent=channel.playbackType==='file'?'· Archive rotation':`· ${channelRegion(channel)} feed`;$('channel-description').append(region);
    $('welcome-detail').textContent=`${name} is just a click away.`;
    $('start-watching').querySelector('span').textContent=`Watch ${name}`;
    for(const card of document.querySelectorAll('.channel-card')) card.setAttribute('aria-pressed',String(card.dataset.id===channel.id));
    try{personalStorage?.setItem('channel-room:last-channel',channel.id);}catch{}
    document.title=`${name} · Charliflix`;
    updateArchiveControls();
  }
  function fail(message, recoverableStall=false) {
    clearTimeout(state.retryTimer);clearTimeout(state.stallTimer);
    clearTimeout(archiveTimer);archiveController?.abort();
    state.recoverableStall=recoverableStall;
    state.lastTime=video.currentTime;
    resetWatchSample();
    hideLoadingNow();
    $('idle-slate').hidden=true;
    $('error-overlay').hidden=false;
    updateSeekControls();
    $('error-detail').textContent=message||'The feed is unavailable right now. Try this channel again in a moment.';
    status('error','Unavailable',state.selected?`${feedLabel()} unavailable · Try another feed or channel`:'Try again in a moment');
    updatePictureInPictureControl();
  }
  async function tryPlay(userInitiated=false) { if(hostedSessionExpired||!profileReady())return;if(userInitiated)archivePlayIntent=true;if(nativeSuspended&&!userInitiated)return;if(archiveExpired()){nativeSuspended=false;continueArchive();return;}if(nativeSuspended){nativeSuspended=false;state.hls?.startLoad();}const generation=state.generation;
    if(userInitiated&&state.receivedPlayback&&!archivePlayback){
      const available=seekRanges();
      if(!available.some(([start,end])=>video.currentTime>=start&&video.currentTime<=end)){
        const position=available.find(([,end])=>end>video.currentTime)?.[0]??livePosition();
        if(Number.isFinite(position)){resetWatchSample();video.currentTime=position;state.lastTime=position;if(!available.length)state.hls?.startLoad(position);seekFeedback('Earlier video is no longer buffered','forward');}
      }
      updateSeekControls();
    }
    if(document.body.dataset.playback==='paused'){state.lastProgressAt=Date.now();armStallTimer(state.selected?.playbackType==='file'?(state.receivedPlayback?playbackDelay():state.startupDelay):35000);}try { await video.play(); } catch(error) { if(generation!==state.generation)return;if(error.name==='NotAllowedError'){clearTimeout(state.stallTimer);hideLoadingNow();status('paused','Press play','Press play to start with sound');}else if(error.name!=='AbortError'){advanceFeed('The player could not start this feed.');} } }
  function showQuality(){ const level=state.hls?.currentLevel; const info=level>=0?state.hls.levels[level]:null; const height=video.videoHeight||info?.height; $('quality-label').textContent=height?`${height}p`:'';$('quality-label').hidden=!height; }
  function start(channel, options={}) {
    if(hostedSessionExpired||!profileReady())return;
    clearTimeout(state.retryTimer);clearTimeout(state.stallTimer);
    const generation=++state.generation;
    clearArchive();
    archiveSelection=channel.playbackType==='file'&&blockId(options.archiveBlockId)?options.archiveBlockId:null;
    archivePlayIntent=true;
    sessionStart=null;mediaAnchor=null;tap=null;pointerStart=null;clearTimeout(seekFeedbackTimer);$('seek-feedback').hidden=true;
    resetWatchSample();
    const muted=state.muted,volume=state.volume;
    state.hls?.destroy();state.hls=null;
    video.pause();video.removeAttribute('src');video.load();
    select(channel);state.started=true;state.retries=0;state.mediaRecoveries=0;state.receivedPlayback=false;state.lastTime=0;state.lastProgressAt=Date.now();
    state.feed=options.feed||preferredFeed(channel);
    state.fallbackFrom=options.automatic?options.failedFeed||'The previous feed':'';
    state.startupDelay=channel.playbackType==='file'?120000:options.automatic?15000:35000;
    state.recoverableStall=false;
    state.attemptedFeeds=options.attemptedFeeds?new Set(options.attemptedFeeds):new Set();
    renderFeeds(channel,state.feed);
    if(!state.feed){fail('No playable feeds are configured for this channel.');return;}
    state.attemptedFeeds.add(String(state.feed.id));
    state.muted=muted;state.volume=volume;video.muted=muted;video.volume=volume;updateAudio();
    updatePictureInPictureControl();
    $('idle-slate').hidden=true;$('error-overlay').hidden=true;
    beginLoading(options.automatic?`${feedProgress('Trying')}…`:`Tuning in to ${names[channel.id]||channel.name}…`);
    $('go-live').disabled=true;$('quality-label').textContent='';$('quality-label').hidden=true;
    $('seek-back').disabled=true;$('seek-forward').disabled=true;
    status('loading','Connecting',feedProgress(options.automatic?'Trying':'Connecting to'));
    armStallTimer(state.startupDelay);
    const base=`/api/channels/${encodeURIComponent(channel.id)}`;
    $('go-live').title=channel.playbackType==='file'?'Return to the archive rotation':'Return to live';
    if(channel.playbackType==='file'){void startArchive(base,generation);return;}
    const source=state.feed.legacy?`${base}/playlist.m3u8`:`${base}/feeds/${encodeURIComponent(state.feed.id)}/playlist.m3u8`;
    if(window.Hls?.isSupported()) {
      const hls=new Hls({enableWorker:true,lowLatencyMode:false,liveSyncDurationCount:2,liveMaxLatencyDurationCount:Infinity,maxBufferLength:24,maxMaxBufferLength:rewindLimit+24,backBufferLength:rewindLimit,capLevelToPlayerSize:true});
      state.hls=hls;
      hls.on(Hls.Events.MEDIA_ATTACHED,()=>{if(generation===state.generation)hls.loadSource(source);});
      hls.on(Hls.Events.MANIFEST_PARSED,()=>{if(generation===state.generation){$('go-live').disabled=false;tryPlay();}});
      hls.on(Hls.Events.LEVEL_SWITCHED,showQuality);
      hls.on(Hls.Events.LEVEL_UPDATED,()=>{if(generation===state.generation)updateSeekControls();});
      hls.on(Hls.Events.ERROR,(_event,data)=>{
        if(generation!==state.generation||!data.fatal)return;
        if(data.type===Hls.ErrorTypes.NETWORK_ERROR&&!/^manifest/i.test(data.details||'')&&state.retries<2){state.retries++;status('buffering','Reconnecting',feedProgress('Reconnecting to'));state.retryTimer=setTimeout(()=>{if(generation===state.generation)hls.startLoad();},state.retries*1500);}
        else if(data.type===Hls.ErrorTypes.MEDIA_ERROR&&state.mediaRecoveries<1){state.mediaRecoveries++;hls.recoverMediaError();}
        else advanceFeed(data.response?.code===404?'This feed is not available from the current source.':'The feed stopped responding.');
      });
      hls.attachMedia(video);
    } else if(video.canPlayType('application/vnd.apple.mpegurl')) { video.src=source;tryPlay(); }
    else fail('This browser does not support the video format. Try a current version of Chrome, Edge or Safari.');
  }
  function renderChannels(channels,personal) {
    $('favorite-channels').replaceChildren();$('network-channels').replaceChildren();
    let networkCount=0, favoriteCount=0;
    const rows=personal?[...personal.favorites.map(channel=>({channel,favorite:true})),...personal.networks.map(channel=>({channel,favorite:false}))]:channels.map(channel=>({channel,favorite:channel.pinned===true||channel.category==='favorites'}));
    for(const {channel,favorite} of rows){
      channel.id=String(channel.id);
      if(favorite)favoriteCount++;else networkCount++;
      const prefix=personal?(favorite?'favorite-':'network-'):'';
      const button=document.createElement('button');button.type='button';button.className='channel-card';button.dataset.id=channel.id;button.dataset.mainlineup='true';button.disabled=channel.enabled===false;button.setAttribute('aria-pressed',String(state.selected?.id===channel.id));button.setAttribute('aria-label',`Watch ${names[channel.id]||channel.name}`);
      const badge=document.createElement('span');badge.className='channel-badge';badge.textContent=initials[channel.id]||channel.name.slice(0,2);
      const label=document.createElement('span');label.className='channel-copy';const title=document.createElement('span');title.className='channel-name';title.textContent=names[channel.id]||channel.name;const detail=document.createElement('span');detail.className='channel-meta';const feedCount=playableFeeds(channel).length;detail.textContent=channel.enabled===false?'Temporarily unavailable':channel.playbackType==='file'?'Original broadcasts · Our rotation':feedCount>1?`${channelRegion(channel)} · ${feedCount} feeds`:`${channelRegion(channel)} feed`;const now=document.createElement('span');now.className='channel-now';now.id=`${prefix}channel-now-${channel.id}`;now.dataset.channelNow=channel.id;now.textContent=channel.currentProgramme?.title||'Loading guide…';const episode=document.createElement('span');episode.className='channel-episode';episode.id=`${prefix}channel-episode-${channel.id}`;episode.dataset.channelEpisode=channel.id;episode.hidden=true;const watched=document.createElement('span');watched.className='watched-badge channel-watched';watched.id=`${prefix}channel-watched-${channel.id}`;watched.dataset.channelWatched=channel.id;watched.textContent='✓ Watched';watched.hidden=true;watched.setAttribute('aria-label','Episode watched');button.setAttribute('aria-describedby',`${now.id} ${episode.id}`);label.append(title,now,episode,watched,detail);
      const dot=document.createElement('span');dot.className='selection-indicator';dot.setAttribute('aria-hidden','true');button.append(badge,label,dot);
      const activate=()=>{if(channel.enabled===false)return;nativeSuspended=false;start(channel);};
      if(personal&&favorite)libraryController.attachFavoriteInteractions(button,channel,activate);else button.addEventListener('click',activate);
      $(favorite?'favorite-channels':'network-channels').append(button);
    }
    $('favorite-count').textContent=String(favoriteCount).padStart(2,'0');$('network-count').textContent=String(networkCount).padStart(2,'0');const total=new Set(rows.map(row=>String(row.channel.id))).size;$('lineup-summary').textContent=`${total} ${total===1?'channel':'channels'} · Your lineup`;
  }
  $('start-watching').addEventListener('click',()=>{if(state.selected){nativeSuspended=false;start(state.selected);}});
  $('retry').addEventListener('click',()=>{if(state.selected){nativeSuspended=false;start(state.selected,{feed:state.feed,archiveBlockId:archiveSelection});}});
  $('archive-error-browse').addEventListener('click',()=>{if(state.selected?.id!=='1054'||!advancedArchiveEnabled())return;setArchiveControlsShown(true);$('archive-browse').click();});
  $('feed-select').addEventListener('change',event=>chooseFeed(event.target.value));
  $('next-feed').addEventListener('click',()=>{if(!state.selected)return;const feeds=playableFeeds(state.selected);const index=feeds.findIndex(feed=>String(feed.id)===String(state.feed?.id));chooseFeed(feeds[(index+1)%feeds.length]?.id);});
  $('play-toggle').addEventListener('click',()=>{if((!state.started||document.body.dataset.playback==='error')&&state.selected){nativeSuspended=false;start(state.selected,{feed:state.feed,archiveBlockId:archiveSelection});}else if(video.paused)tryPlay(true);else{cancelFullscreenPlaybackResume();archivePlayIntent=false;if(archivePlayback)archivePlayback.awaitingSeek=false;hideLoadingNow();clearTimeout(state.stallTimer);video.pause();if(!state.receivedPlayback)status('paused','Paused','Paused · Press play to resume');}});
  function toggleMute(){video.muted=!(video.muted||video.volume===0);if(!video.muted&&video.volume===0)video.volume=0.5;state.muted=video.muted;state.volume=video.volume;saveAudio();updateAudio();}
  $('mute-toggle').addEventListener('click',toggleMute);
  $('volume').addEventListener('input',event=>{video.volume=Number(event.target.value)/100;video.muted=video.volume===0;state.volume=video.volume;state.muted=video.muted;saveAudio();updateAudio();});
  $('go-live').addEventListener('click',()=>{if(archivePlayback){returnArchiveRotation();return;}const position=livePosition();if(Number.isFinite(position)){resetWatchSample();video.currentTime=position;state.lastTime=position;state.lastProgressAt=Date.now();}updateSeekControls();tryPlay(true);});
  $('theater').addEventListener('click',()=>setTheater(!theater));
  window.charliflixBack=()=>{if(profileUI?.close())return true;if(window.CharliflixReleaseNotes?.close())return true;if(window.CharliflixStatsUI?.isOpen())return window.CharliflixStatsUI.close();if(archiveUI?.close())return true;if(window.CharliflixPlayerControls?.close())return true;if(libraryController?.isOpen())return libraryController.close();if(window.CharliflixSettings?.isOpen()){window.CharliflixSettings.close();return true;}if(guideController?.isOpen()){guideController.close();return true;}if(theater){setTheater(false);return true;}return false;};
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.repeat)return;
    if(event.isComposing)return;
    if(profileUI?.isOpen()){if(event.key==='Escape'){event.preventDefault();profileUI.close();}return;}
    if(window.CharliflixReleaseNotes?.isOpen()){if(event.key==='Escape'){event.preventDefault();window.CharliflixReleaseNotes.close();}return;}
    if(overlayControls()&&document.body.classList.contains('controls-hidden'))showTheaterControls();
    if(window.CharliflixStatsUI?.isOpen()){if(event.key==='Escape'){event.preventDefault();window.CharliflixStatsUI.close();}return;}
    if(archiveUI?.isOpen()){if(event.key==='Escape'){event.preventDefault();archiveUI.close();}return;}
    if(window.CharliflixPlayerControls?.isOpen()){if(event.key==='Escape'){event.preventDefault();window.CharliflixPlayerControls.close();}return;}
    if(libraryController?.isOpen()){if(event.key==='Escape'){event.preventDefault();libraryController.close();}return;}
    if(window.CharliflixSettings?.isOpen()){if(event.key==='Escape'){event.preventDefault();window.CharliflixSettings.close();}return;}
    if(event.key==='Escape'&&guideController?.isOpen()){event.preventDefault();guideController.close();}
    else if(!event.target.closest('input,textarea,select,[contenteditable]')&&event.key.toLowerCase()==='g'&&guideController){event.preventDefault();guideController.toggle();}
    else if(!event.target.closest('input,textarea,select,[contenteditable]')&&event.key.toLowerCase()==='m'){event.preventDefault();toggleMute();}
    else if(event.key==='Escape'&&theater&&!document.fullscreenElement){event.preventDefault();setTheater(false);$('theater').focus();}
    else if(event.key.toLowerCase()==='t'&&!document.fullscreenElement&&!event.target.closest('input,textarea,select,[contenteditable]')){event.preventDefault();setTheater(!theater);}
  });
  document.querySelector('.stage').addEventListener('pointermove',showTheaterControls);
  document.querySelector('.stage').addEventListener('pointerdown',showTheaterControls);
  controls.addEventListener('focusin',showTheaterControls);
  controls.addEventListener('focusout',()=>{if(!document.body.classList.contains('controls-hidden'))showTheaterControls();});
  controls.addEventListener('pointerleave',()=>{if(!document.body.classList.contains('controls-hidden'))showTheaterControls();});
  const NATIVE_FULLSCREEN_PAUSE_WINDOW=500;
  let nativeFullscreen=false, nativeEndSeen=false;
  let fullscreenPlayback=null, fullscreenExitPlayback=null;
  function nativeFullscreenActive() { return !nativeEndSeen&&(typeof video.webkitPresentationMode==='string'?video.webkitPresentationMode==='fullscreen':typeof video.webkitDisplayingFullscreen==='boolean'?video.webkitDisplayingFullscreen:nativeFullscreen); }
  function activeFullscreenPresentation() { return document.fullscreenElement===stage||document.fullscreenElement===video||nativeFullscreenActive(); }
  function resumableFullscreenPlayback(value) {
    return value?.generation===state.generation&&state.started&&state.receivedPlayback&&!nativeSuspended&&!video.error&&!video.ended&&$('error-overlay').hidden;
  }
  function clearFullscreenExitPlayback() {
    if(fullscreenExitPlayback){clearTimeout(fullscreenExitPlayback.timer);clearTimeout(fullscreenExitPlayback.expiry);}
    fullscreenExitPlayback=null;
  }
  function cancelFullscreenPlaybackResume() {
    if(fullscreenPlayback){fullscreenPlayback.playing=false;fullscreenPlayback.nativePauseAt=null;}
    clearFullscreenExitPlayback();
  }
  function rememberFullscreenPlayback() {
    if(fullscreenPlayback)return;
    clearFullscreenExitPlayback();
    fullscreenPlayback={generation:state.generation,playing:state.started&&state.receivedPlayback&&!video.paused&&!video.error,exitRequested:false,nativePauseAt:null};
  }
  function resumeAfterFullscreenExit() {
    const value=fullscreenExitPlayback;
    if(!value||value.attempted||value.timer!==null)return;
    value.timer=setTimeout(async()=>{
      value.timer=null;
      if(value!==fullscreenExitPlayback||!value.playing||Date.now()>value.deadline||!resumableFullscreenPlayback(value)||document.hidden===true||activeFullscreenPresentation()||pictureInPicture||browserPictureInPictureActive()){if(value===fullscreenExitPlayback)clearFullscreenExitPlayback();return;}
      if(!video.paused)return;
      value.attempted=true;
      // Restore the existing element and engine. A fullscreen transition must
      // never choose another feed, seek to live, or restart an archive block.
      try { await video.play(); }
      catch {
        if(value!==fullscreenExitPlayback||!resumableFullscreenPlayback(value)||!video.paused)return;
        clearFullscreenExitPlayback();clearTimeout(state.stallTimer);hideLoadingNow();
        status('paused','Press play','Press play to continue after fullscreen.');
      }
    },0);
  }
  function finishFullscreenPlayback() {
    const value=fullscreenPlayback;
    if(!value)return;
    fullscreenPlayback=null;
    clearFullscreenExitPlayback();
    // A native pause followed promptly by Done may be WebKit's exit transition.
    // A held pause remains intentional, even if background timers were delayed.
    if(value.nativePauseAt!==null&&Date.now()-value.nativePauseAt>NATIVE_FULLSCREEN_PAUSE_WINDOW)value.playing=false;
    if(!value.playing||!resumableFullscreenPlayback(value))return;
    fullscreenExitPlayback={...value,position:video.currentTime,deadline:Date.now()+1500,attempted:false,timer:null,expiry:null};
    const exit=fullscreenExitPlayback;
    exit.expiry=setTimeout(()=>{if(fullscreenExitPlayback===exit)clearFullscreenExitPlayback();},1500);
    if(video.paused)resumeAfterFullscreenExit();
  }
  function fullscreenPlaybackStarted() {
    if(video.paused||!activeFullscreenPresentation())return;
    if(fullscreenPlayback?.generation!==state.generation)fullscreenPlayback=null;
    rememberFullscreenPlayback();
    if(resumableFullscreenPlayback(fullscreenPlayback)){fullscreenPlayback.playing=true;fullscreenPlayback.nativePauseAt=null;}
  }
  function confirmInlineFullscreenPlayback(playingEvent=false) {
    const value=fullscreenExitPlayback;
    if(!value||video.paused||video.seeking||video.readyState<2||activeFullscreenPresentation()||!resumableFullscreenPlayback(value))return;
    // Once playback has actually continued inline, a subsequent pause belongs
    // to the viewer rather than the fullscreen transition we were recovering.
    if(playingEvent||video.currentTime-value.position>0.05)clearFullscreenExitPlayback();
  }
  function fullscreenPlaybackPaused() {
    if(fullscreenPlayback&&fullscreenPlayback.generation!==state.generation){fullscreenPlayback=null;clearFullscreenExitPlayback();return;}
    if(fullscreenPlayback){
      if(activeFullscreenPresentation()&&!fullscreenPlayback.exitRequested){
        // WebKit can pause before its fullscreen flags change. Keep the first
        // pause timestamp until exit, never auto-play inside fullscreen. Native
        // Pause then Done within this short window is inherently ambiguous;
        // explicit app Pause cancels immediately and longer native pauses win.
        if(nativeFullscreenActive()&&fullscreenPlayback.playing&&resumableFullscreenPlayback(fullscreenPlayback)&&document.hidden!==true&&!pictureInPicture&&!browserPictureInPictureActive()){
          if(fullscreenPlayback.nativePauseAt===null)fullscreenPlayback.nativePauseAt=Date.now();
        }else cancelFullscreenPlaybackResume();
        return;
      }
      if(!activeFullscreenPresentation())finishFullscreenPlayback();
    }
    if(fullscreenExitPlayback)resumeAfterFullscreenExit();
  }
  function updateFullscreenControls() {
    const native=nativeFullscreenActive();
    if(activeFullscreenPresentation())rememberFullscreenPlayback();else finishFullscreenPlayback();
    video.controls=document.fullscreenElement===video||native;
    $('fullscreen').setAttribute('aria-label',document.fullscreenElement||native?'Exit fullscreen':'Enter fullscreen');
    if(document.fullscreenElement===stage)$('play-toggle').focus();
    showTheaterControls();
  }
  $('fullscreen').addEventListener('click',async()=>{
    try {
      if(document.fullscreenElement){if(fullscreenPlayback)fullscreenPlayback.exitRequested=true;await document.exitFullscreen();}
      else if(nativeFullscreenActive()){if(fullscreenPlayback)fullscreenPlayback.exitRequested=true;await video.webkitExitFullscreen();}
      else if(appleTouchPresentation()&&typeof video.webkitEnterFullscreen==='function'){nativeEndSeen=false;video.controls=true;await video.webkitEnterFullscreen();}
      else if(document.fullscreenEnabled!==false&&typeof stage.requestFullscreen==='function')await stage.requestFullscreen();
      else if(document.fullscreenEnabled!==false&&typeof video.requestFullscreen==='function'){video.controls=true;await video.requestFullscreen();}
      else if(typeof video.webkitEnterFullscreen==='function'){nativeEndSeen=false;video.controls=true;await video.webkitEnterFullscreen();}
      else throw new Error('Fullscreen unavailable');
    } catch {
      if(fullscreenPlayback){fullscreenPlayback.exitRequested=false;if(video.paused)fullscreenPlayback.playing=false;}
      updateFullscreenControls();
      $('playback-note').textContent='Fullscreen needs an active browser window';
    }
  });
  document.addEventListener('fullscreenchange',updateFullscreenControls);
  video.addEventListener('webkitbeginfullscreen',()=>{nativeEndSeen=false;nativeFullscreen=true;rememberFullscreenPlayback();updateFullscreenControls();});
  // The end event is authoritative while WebKit's presentation flag catches up.
  video.addEventListener('webkitendfullscreen',()=>{nativeEndSeen=true;nativeFullscreen=false;finishFullscreenPlayback();updateFullscreenControls();});
  function syncBrowserPresentation() {
    if(androidNative)return;
    if(typeof video.webkitPresentationMode==='string')nativeFullscreen=video.webkitPresentationMode==='fullscreen';
    const active=document.pictureInPictureElement===video||video.webkitPresentationMode==='picture-in-picture';
    if(active)cancelFullscreenPlaybackResume();
    if(active||webPictureInPicture)pipEntryDeadline=0;
    window.charliflixSetPictureInPicture(active,{native:false});
    updateFullscreenControls();refreshPlaybackLifecycle();
  }
  video.addEventListener('webkitpresentationmodechanged',syncBrowserPresentation);
  video.addEventListener('enterpictureinpicture',syncBrowserPresentation);
  video.addEventListener('leavepictureinpicture',syncBrowserPresentation);
  video.addEventListener('loadedmetadata',updatePictureInPictureControl);
  video.addEventListener('emptied',updatePictureInPictureControl);
  video.addEventListener('emptied',cancelFullscreenPlaybackResume);
  video.addEventListener('play',fullscreenPlaybackStarted);
  video.addEventListener('pause',fullscreenPlaybackPaused);
  video.addEventListener('error',cancelFullscreenPlaybackResume);
  video.addEventListener('ended',cancelFullscreenPlaybackResume);
  document.addEventListener('visibilitychange',()=>{if(document.hidden===true)cancelFullscreenPlaybackResume();});
  window.addEventListener('pagehide',cancelFullscreenPlaybackResume);
  function playbackStarted() {
    // First playback needs a fresh deadline even after a long metadata load or seek.
    // Repeated media events at the same position must not extend a stalled feed.
    if(!state.receivedPlayback||state.recoverableStall||document.body.dataset.playback==='paused'||Math.abs(video.currentTime-state.lastTime)>0.05)state.lastProgressAt=Date.now();
    state.lastTime=video.currentTime;state.receivedPlayback=true;state.recoverableStall=false;state.fallbackFrom='';
    if(sessionStart===null)sessionStart=video.currentTime;
    if(!mediaAnchor)mediaAnchor={position:video.currentTime,time:Date.now()-Math.max(0,livePosition()-video.currentTime)*1000};
    $('idle-slate').hidden=true;$('error-overlay').hidden=true;$('go-live').disabled=false;
    loadingPlaybackStarted();
    status('playing',archivePlayback?'Archive':'Live',archivePlayback?`${archivePlayback.programTitle} · Charliflix rotation`:`Watching live · ${feedLabel()}`);
    showQuality();showTheaterControls();armStallTimer();armArchive();updateSeekControls();updatePictureInPictureControl();sampleSuccessfulFeed();
  }
  video.addEventListener('playing',()=>{if(state.started&&!nativeSuspended&&!video.paused&&!video.seeking&&!video.error&&($('error-overlay').hidden||state.recoverableStall))playbackStarted();});
  video.addEventListener('playing',fullscreenPlaybackStarted);
  video.addEventListener('playing',()=>confirmInlineFullscreenPlayback(true));
  video.addEventListener('timeupdate',()=>confirmInlineFullscreenPlayback());
  video.addEventListener('waiting',()=>{if(state.started&&!nativeSuspended&&$('error-overlay').hidden&&(!video.paused||!state.receivedPlayback)){showBufferingLoading();status('buffering','Buffering',feedProgress('Waiting for'));armStallTimer(state.receivedPlayback?playbackDelay():state.startupDelay);}});
  video.addEventListener('timeupdate',()=>{
    updateSeekControls();
    sampleSuccessfulFeed();
    sampleViewingStats();
    if(!state.started||nativeSuspended||video.paused||video.seeking||video.error){watchSample=null;return;}
    const loadingProgress=loadingPlaybackProgress();
    if(!$('error-overlay').hidden){
      if(!state.recoverableStall||!archivePlayback||video.readyState<2||video.currentTime-state.lastTime<=0.05)return;
      playbackStarted();
    }
    if(loadingProgress&&document.body.dataset.playback==='buffering')playbackStarted();
    if(archivePlayback&&video.currentTime>=archivePlayback.trimEnd){continueArchive();return;}
    samplePlayback();
    if(Math.abs(video.currentTime-state.lastTime)>0.05){state.lastTime=video.currentTime;state.lastProgressAt=Date.now();armStallTimer();}
  });
  video.addEventListener('seeking',()=>{
    resetWatchSample();loadingVisual.anchor=null;clearTimeout(loadingVisual.hideTimer);loadingVisual.hideTimer=null;
    if(advancedArchiveEnabled()&&archivePlayback?.positioned&&!archivePlayback.awaitingSeek&&!loadingVisual.startup&&!manualArchive())detachArchiveRotation();
    if(manualArchive()){
      const end=Math.min(archivePlayback.trimEnd,Number.isFinite(video.duration)?video.duration:archivePlayback.trimEnd)-.05;
      const target=Math.max(archivePlayback.trimStart,Math.min(video.currentTime,end));
      if(Number.isFinite(target)&&Math.abs(target-video.currentTime)>.01)try{video.currentTime=target;}catch{}
    }
    updateArchiveControls();
  });
  video.addEventListener('progress',updateSeekControls);
  video.addEventListener('seeked',()=>{updateSeekControls();loadingVisual.anchor={position:video.currentTime,time:Date.now()};if(archivePlayback?.awaitingSeek&&archivePlayIntent&&archivePlayback.generation===state.generation&&!video.seeking&&video.readyState>=1){archivePlayback.awaitingSeek=false;void tryPlay();}if(archiveShifted)armArchive();});
  video.addEventListener('pause',()=>{resetWatchSample();if(nativeSuspended||state.receivedPlayback)hideLoadingNow();showTheaterControls();if(state.started&&state.receivedPlayback&&$('error-overlay').hidden){clearTimeout(state.stallTimer);status('paused','Paused','Paused · Press play to resume');}});
  video.addEventListener('error',()=>{if(state.started&&!state.hls&&$('error-overlay').hidden)advanceFeed('The player could not read this feed.');});
  video.addEventListener('ended',()=>{if(archivePlayback&&$('error-overlay').hidden)continueArchive();});
  video.addEventListener('loadedmetadata',()=>{if(!archivePlayback||archivePlayback.positioned)return;if(archiveExpired()){continueArchive();return;}const target=manualArchive()?archivePlayback.trimStart:archivePlayback.startTime+(Date.now()-archivePlayback.receivedAt)/1000;if(Number.isFinite(video.duration)&&target>=video.duration){fail('The archive recording is shorter than its published schedule.');return;}try{video.currentTime=Math.min(archivePlayback.trimEnd-0.05,target);state.lastTime=video.currentTime;archivePlayback.positioned=true;archivePlayback.awaitingSeek=video.seeking&&archivePlayIntent;loadingVisual.anchor={position:video.currentTime,time:Date.now()};if(!archivePlayback.awaitingSeek&&archivePlayIntent)void tryPlay();updateArchiveControls();}catch{fail('The archive recording could not seek to the current show.');}});
  video.addEventListener('volumechange',()=>{state.muted=video.muted;state.volume=video.volume;updateAudio();saveAudio();});video.addEventListener('loadedmetadata',showQuality);video.addEventListener('resize',showQuality);
  function refreshPlaybackLifecycle() {
    resetWatchSample();clearTimeout(state.stallTimer);
    if(document.hidden===true)cancelLoadingTimers();
    state.lastTime=video.currentTime;state.lastProgressAt=Date.now();
    updatePictureInPictureControl();
    if(document.hidden!==true&&state.started&&!nativeSuspended&&!video.paused&&$('error-overlay').hidden){armStallTimer(state.receivedPlayback?playbackDelay():state.startupDelay);armArchive();}
  }
  document.addEventListener('visibilitychange',refreshPlaybackLifecycle);
  document.addEventListener('visibilitychange',()=>{if(document.hidden!==true){hostedPageHidden=false;armHostedSessionCheck(true);}});
  window.addEventListener('pageshow',refreshPlaybackLifecycle);
  window.addEventListener('pageshow',()=>{hostedPageHidden=false;armHostedSessionCheck(true);});
  window.addEventListener('pagehide',event=>{
    hostedPageHidden=true;stopHostedSessionChecks();
    resetWatchSample();clearTimeout(state.stallTimer);clearTimeout(controlsTimer);clearTimeout(seekFeedbackTimer);
    cancelLoadingTimers();
    const nativeHandoff=document.hidden===true&&nativeFullscreenActive()&&state.receivedPlayback&&!video.paused;
    if(event?.persisted||pictureInPicture||browserPictureInPictureActive()||nativeHandoff||pipEntryDeadline>Date.now())return;
    clearTimeout(state.retryTimer);
    clearArchive();profileSync?.destroy();profileUI?.destroy();profileUnsubscribe?.();archiveUI?.destroy();guideController?.destroy();libraryController?.destroy();state.hls?.destroy();
  });
  try { setTheater(localStorage.getItem('channel-room:theater') === 'true'); } catch {}
  updateAudio();
  updatePictureInPictureControl();
  profileUnsubscribe=profileSync?.subscribe(value=>{
    if(hostedSessionExpired||profileRedirecting)return;
    if(value.mode==='expired'){expireHostedSession();return;}
    const switched=value.reason==='identity-changed'||activeProfileId&&value.ready&&value.profile?.id!==activeProfileId;
    if(value.blocked&&state.started||switched){stopHostedPlayback();window.CharliflixStatsUI?.close();window.CharliflixSettings?.refreshHistory();}
    if(switched){profileRedirecting=true;guideController?.destroy();libraryController?.destroy();window.location.assign('/');return;}
    if(value.ready&&value.profile?.id)activeProfileId=value.profile.id;
  });
  const channelsReady=fetch('/api/channels').then(response=>{if(!response.ok)throw new Error('The channel list is unavailable.');return response.json();});
  Promise.all([channelsReady,versionReady]).then(async([data,ready])=>{
    if(ready===false||hostedSessionExpired)return;
    state.channels=data.channels.filter(channel=>channel.enabled!==false);
    let last='339';try{last=personalStorage?.getItem('channel-room:last-channel')||last;}catch{}
    if(typeof window.CharliflixLibrary?.createController==='function'){
      libraryController=window.CharliflixLibrary.createController({document,storage:personalStorage,fetch,seedChannels:state.channels,seedIds:state.channels.filter(channel=>channel.pinned===true||channel.category==='favorites').map(channel=>channel.id),onChange:lineup=>{state.channels=lineup.channels;renderChannels(state.channels,lineup);void guideController?.setChannels?.(lineup.visibleChannels,{registryChannels:state.channels});}});
      await libraryController.initialize(window.CharliflixLibrary.readRestoreIds(personalStorage,last));
    }else renderChannels(state.channels);
    const initial=state.channels.find(channel=>String(channel.id)===last&&channel.enabled!==false)||state.channels.find(channel=>channel.enabled!==false);
    if(initial){select(initial);state.feed=preferredFeed(initial);renderFeeds(initial,state.feed);}else fail('No channels are configured.');
    if(window.CharliflixGuide&&window.CharliflixGuideModel){guideController=window.CharliflixGuide.create({channels:libraryController?.visibleChannels()||state.channels,registryChannels:state.channels,channelName:channel=>names[channel.id]||channel.name,onCurrentProgrammes:programmes=>{currentProgrammes=programmes;paintArchiveProgramme();},onTune:id=>{const channel=state.channels.find(item=>item.id===String(id));if(channel&&channel.enabled!==false){nativeSuspended=false;start(channel);}}});}
  }).catch(error=>fail(error.message));
})();
