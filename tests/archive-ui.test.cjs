'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {create,formatTime,normalizeSnapshot}=require('../public/archive-ui.js');
const id=number=>number.toString(16).padStart(24,'0');
const block=number=>({id:id(number),title:`Archive block ${number}`,description:`Description ${number}`,year:2007,duration:7200,trimStart:20,trimEnd:7220});
const reply=(data,status=200)=>({ok:status>=200&&status<300,status,json:async()=>data});
const active=extras=>({visible:true,enabled:true,mode:'rotation',blockId:id(1),title:'Adult Swim block',position:300,duration:7200,canSeek:true,loading:false,...extras});

function fixture(options={}){
  const nodes=new Map(),requests=[],timers=new Map(),observers=[],calls={seek:[],select:[],next:0,rotation:0};
  let serial=0,time=0,document;
  class Target{
    constructor(){this.listeners={};}
    addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
    removeEventListener(type,fn){this.listeners[type]=(this.listeners[type]||[]).filter(item=>item!==fn);}
    emit(type,extra={}){const event={type,target:this,preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.propagationStopped=true;},...extra};for(const fn of this.listeners[type]||[])fn(event);return event;}
  }
  class Element extends Target{
    constructor(tag='div',name){super();this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.attributes={};this.hidden=false;this.open=false;this.disabled=false;this.isConnected=true;this.value='';this._text='';if(name){this.id=name;nodes.set(name,this);}}
    set textContent(value){this._text=String(value);this.children=[];}get textContent(){return this._text+this.children.map(child=>child.textContent).join('');}
    set innerHTML(_){throw new Error('Unsafe HTML');}
    append(...values){for(const value of values){value.parentElement=this;this.children.push(value);}}
    replaceChildren(...values){this.children=[];this._text='';this.append(...values);}
    setAttribute(name,value){this.attributes[name]=String(value);}
    focus(settings){document.activeElement=this;this.lastFocus=settings;}
    getClientRects(){for(let current=this;current;current=current.parentElement)if(current.hidden||(current.tagName==='DIALOG'&&!current.open))return[];return[{width:280,height:40}];}
    closest(selector){if(selector==='[data-archive-block]')return this.dataset.archiveBlock?this:this.parentElement?.closest(selector);return null;}
    showModal(){this.open=true;}close(){this.open=false;}
  }
  document=new Target();document.body=new Element('body');document.createElement=tag=>new Element(tag);document.getElementById=name=>nodes.get(name)||null;
  const add=(name,parent=document.body,tag='div')=>{const value=new Element(tag,name);parent.append(value);return value;};
  const screen=add('screen'),panel=add('archive-controls',screen);panel.hidden=true;
  for(const name of ['archive-mode','archive-playing-title','archive-position','archive-duration','archive-feedback'])add(name,panel);
  for(const name of ['archive-browse','archive-next','archive-return'])add(name,panel,'button');
  add('archive-scrubber',panel,'input');
  const dialog=add('archive-blocks-dialog',document.body,'dialog');
  add('archive-blocks-query',dialog,'input');add('archive-blocks-close',dialog,'button');add('archive-blocks-status',dialog);
  const scroll=add('archive-blocks-scroll',dialog);add('archive-blocks-results',scroll);add('archive-blocks-more',scroll,'button');
  const play=add('play-toggle',document.body,'button');document.activeElement=play;
  const window=new Target();Object.assign(window,{setTimeout(fn,ms){const key=++serial;timers.set(key,{fn,at:time+ms});return key;},clearTimeout(key){timers.delete(key);},AbortController,IntersectionObserver:class{constructor(fn,settings){this.fn=fn;this.settings=settings;observers.push(this);}observe(target){this.target=target;}disconnect(){this.disconnected=true;}}});
  const fetch=async(url,init)=>{requests.push({url,init});if(options.fetch)return options.fetch(url,init,requests.length);const cursor=new URL(url,'http://fixture').searchParams.get('cursor');return reply({blocks:Array.from({length:40},(_,i)=>block(i+(cursor?41:1))),nextCursor:cursor?null:'page2',total:80,revision:'r1'});};
  const ui=create({document,window,fetch,onSeek:value=>{calls.seek.push(value);return options.onSeek?.(value);},onSelectBlock:value=>{calls.select.push(value);return options.onSelectBlock?.(value);},onNext:()=>{calls.next++;},onReturn:()=>{calls.rotation++;}});
  return{ui,document,window,nodes,requests,observers,calls,panel,dialog,get:name=>nodes.get(name),click:name=>nodes.get(name).emit('click'),flush:()=>new Promise(setImmediate),
    open(){ui.update(active());document.activeElement=nodes.get('archive-browse');nodes.get('archive-browse').emit('click');},
    input(value){nodes.get('archive-scrubber').value=String(value);nodes.get('archive-scrubber').emit('input');},
    select(index=0){nodes.get('archive-blocks-results').emit('click',{target:nodes.get('archive-blocks-results').children[index]});},
    advance(ms){time+=ms;let count=0;while(true){const next=[...timers].find(([,timer])=>timer.at<=time);if(!next)break;assert.ok(++count<100);timers.delete(next[0]);next[1].fn();}},
  };
}

test('archive controls require both the independent preference and the archive channel visibility',()=>{
  const p=fixture();assert.equal(p.panel.hidden,true);
  p.ui.update(active({enabled:false}));assert.equal(p.panel.hidden,true);
  p.ui.update(active({visible:false}));assert.equal(p.panel.hidden,true);
  p.ui.update(active());assert.equal(p.panel.hidden,false);assert.equal(p.get('archive-mode').textContent,'Rotation');
  assert.equal(p.get('archive-scrubber').max,'7200');assert.equal(p.get('archive-scrubber').value,'300');assert.equal(p.get('archive-duration').textContent,'2:00:00');
  assert.equal(p.get('archive-return').disabled,true);p.click('archive-next');assert.equal(p.calls.next,1);
  p.ui.update(active({mode:'block'}));p.click('archive-return');assert.equal(p.calls.rotation,1);
  p.ui.update(active({loading:true}));assert.equal(p.get('archive-scrubber').disabled,true);assert.equal(p.get('archive-next').disabled,true);
});

test('scrubbing previews full block positions across update ticks and sends one relative seek on change/release',()=>{
  const p=fixture();p.ui.update(active());const range=p.get('archive-scrubber');
  range.emit('pointerdown',{pointerId:4,button:0,isPrimary:true});p.input(6100);
  assert.deepEqual(p.calls.seek,[]);assert.equal(p.get('archive-position').textContent,'1:41:40');
  p.ui.update(active({position:301}));assert.equal(range.value,'6100','playback updates must not fight the dragging thumb');
  range.emit('change');p.window.emit('pointerup',{pointerId:4});p.advance(0);
  assert.deepEqual(p.calls.seek,[6100]);
  range.emit('change');assert.deepEqual(p.calls.seek,[6100],'a duplicate change cannot issue a second seek');
  range.emit('pointerdown',{pointerId:5});p.input(7200);p.window.emit('pointerup',{pointerId:5});p.advance(0);
  assert.deepEqual(p.calls.seek,[6100,7200],'release fallback commits even if the WebView omits change');
  assert.equal(range.attributes['aria-valuetext'],'2:00:00 of 2:00:00');
  range.emit('pointerdown',{pointerId:6});p.input(3600);p.window.emit('pointerup',{pointerId:7});p.advance(0);assert.equal(p.calls.seek.length,2);
  p.window.emit('pointerup',{pointerId:6});p.advance(0);assert.deepEqual(p.calls.seek,[6100,7200,3600],'another finger cannot finish the active scrub');
});

test('pointer cancellation, Escape, disabled settings and source changes discard a preview without seeking or changing playback',()=>{
  const p=fixture();p.ui.update(active());const range=p.get('archive-scrubber');
  range.emit('pointerdown',{pointerId:4});p.input(1200);p.window.emit('pointercancel',{pointerId:4});range.emit('change');
  assert.deepEqual(p.calls.seek,[]);assert.equal(range.value,'300');
  p.input(2000);const escape=range.emit('keydown',{key:'Escape'});assert.equal(escape.defaultPrevented,true);assert.equal(escape.propagationStopped,true);
  p.input(3000);p.ui.update(active({blockId:id(2),position:0}));range.emit('change');assert.deepEqual(p.calls.seek,[]);
  p.input(4000);p.ui.update(active({enabled:false}));range.emit('change');assert.deepEqual(p.calls.seek,[]);assert.deepEqual(p.calls.select,[]);assert.equal(p.calls.rotation,0);
});

test('browse modal loads forty blocks, progressively loads more and selecting a block sends only its ID',async()=>{
  const p=fixture();p.open();await p.flush();
  assert.equal(p.ui.isOpen(),true);assert.equal(p.document.activeElement.id,'archive-blocks-query');
  assert.equal(p.get('archive-blocks-results').children.length,40);assert.equal(new URL(p.requests[0].url,'http://fixture').searchParams.get('limit'),'40');
  const observer=p.observers[0];assert.equal(observer.settings.root,p.get('archive-blocks-scroll'));assert.equal(observer.settings.rootMargin,'600px 0px');
  observer.fn([{isIntersecting:true}]);await p.flush();assert.equal(p.get('archive-blocks-results').children.length,80);assert.equal(p.get('archive-blocks-more').hidden,true);
  p.select(41);await p.flush();assert.deepEqual(p.calls.select,[id(42)]);assert.equal(p.ui.isOpen(),false);assert.equal(p.document.activeElement.id,'archive-browse');
  assert.deepEqual(p.get('archive-browse').lastFocus,{preventScroll:true});assert.deepEqual(p.calls.seek,[]);
});

test('title/description/year search debounces, aborts old responses and resets the pagination cursor',async()=>{
  let resolveFirst;
  const first=new Promise(resolve=>{resolveFirst=resolve;});
  const p=fixture({fetch:(_url,_init,count)=>count===1?first:reply({blocks:[block(9)],nextCursor:null,total:1,revision:'r2'})});
  p.open();const query=p.get('archive-blocks-query');query.value='Futurama 2007';query.emit('input');
  assert.equal(p.requests[0].init.signal.aborted,true);p.advance(199);assert.equal(p.requests.length,1);p.advance(1);await p.flush();
  assert.equal(new URL(p.requests[1].url,'http://fixture').searchParams.get('q'),'Futurama 2007');
  resolveFirst(reply({blocks:[block(1)],nextCursor:'obsolete',total:100,revision:'old'}));await p.flush();
  assert.equal(p.get('archive-blocks-results').children.length,1);assert.equal(p.get('archive-blocks-results').children[0].dataset.archiveBlock,id(9));
  assert.equal(p.get('archive-blocks-more').hidden,true);
});

test('expired cursor or changed catalog resets cleanly once instead of looping or appending mismatched pages',async()=>{
  for(const code of ['CURSOR_EXPIRED','CATALOG_CHANGED']){
    const p=fixture({fetch:(_url,_init,count)=>count===1?reply({blocks:[block(1)],nextCursor:'old',total:2,revision:'r1'}):count===2?reply({error:{code}},409):reply({blocks:[block(2)],nextCursor:null,total:1,revision:'r2'})});
    p.open();await p.flush();p.click('archive-blocks-more');await p.flush();
    assert.equal(p.requests.length,3);assert.equal(new URL(p.requests[2].url,'http://fixture').searchParams.has('cursor'),false);
    assert.equal(p.get('archive-blocks-results').children.length,1);assert.equal(p.get('archive-blocks-results').children[0].dataset.archiveBlock,id(2));
  }
  const failing=fixture({fetch:()=>reply({error:{code:'CATALOG_CHANGED'}},409)});failing.open();await failing.flush();
  assert.equal(failing.requests.length,2);assert.match(failing.get('archive-blocks-status').textContent,/Couldn’t load/);
});

test('failed loading offers an explicit retry and never loops through IntersectionObserver',async()=>{
  const p=fixture({fetch:(_url,_init,count)=>count===1?reply({},503):reply({blocks:[block(1)],nextCursor:null,total:1,revision:'r1'})});
  p.open();await p.flush();assert.equal(p.get('archive-blocks-more').textContent,'Try again');
  p.observers[0].fn([{isIntersecting:true}]);await p.flush();assert.equal(p.requests.length,1);
  p.click('archive-blocks-more');await p.flush();assert.equal(p.requests.length,2);assert.equal(p.get('archive-blocks-results').children.length,1);
});

test('block metadata is rendered as text and no arbitrary IDs or media URLs reach selection callbacks',async()=>{
  const title='<img src=x onerror=alert(1)>',description='<script>bad()</script>';
  const p=fixture({fetch:()=>reply({blocks:[{...block(1),title,description}],nextCursor:null,total:1,revision:'r1'})});
  p.open();await p.flush();const row=p.get('archive-blocks-results').children[0];
  assert.equal(row.children[0].textContent,title);assert.equal(row.children[0].children.length,0);assert.equal(row.children[2].textContent,description);
  const fake=p.document.createElement('button');fake.dataset.archiveBlock='https://example.invalid/movie.mp4';p.get('archive-blocks-results').emit('click',{target:fake});assert.deepEqual(p.calls.select,[]);
  p.select();await p.flush();assert.deepEqual(p.calls.select,[id(1)]);
});

test('original recordings show known genres and their full tape duration without changing selection or seek bounds',async()=>{
  const recording={...block(1),title:'Original 2004 tape',recordingType:'original-broadcast',genres:['comedy','anime','mixed','comedy'],year:2004,duration:31094.16,trimStart:0,trimEnd:31094.16};
  const p=fixture({fetch:()=>reply({blocks:[recording],nextCursor:null,total:1,revision:'r1'})});
  p.open();await p.flush();const row=p.get('archive-blocks-results').children[0],meta=row.children[1].textContent;
  assert.match(meta,/Original broadcast · 2004 · Comedy \/ Anime \/ Mixed · 8:38:14/);
  assert.equal((meta.match(/Comedy/g)||[]).length,1);
  assert.match(row.attributes['aria-label'],/Original broadcast, 2004, Comedy \/ Anime \/ Mixed, 8:38:14/);
  p.select();await p.flush();assert.deepEqual(p.calls.select,[id(1)]);assert.deepEqual(p.calls.seek,[]);
  p.ui.update(active({mode:'block',duration:recording.duration,position:0}));
  assert.equal(p.get('archive-scrubber').max,'31094.16');
  p.input(recording.duration);p.get('archive-scrubber').emit('change');
  assert.deepEqual(p.calls.seek,[recording.duration],'the complete recording remains seekable through its exact endpoint');
});

test('unknown provenance and malformed genre metadata cannot invent labels or inject markup',async()=>{
  const records=[
    {...block(1),recordingType:'original-broadcast',genres:[null,{},'<img src=x>', '__proto__','constructor']},
    {...block(2),recordingType:'<b>original-broadcast</b>',genres:'comedy',sourceLabel:'<script>bad()</script>'},
    {...block(3),recordingType:'original-broadcast',genres:['action','unverified genre']},
  ];
  const p=fixture({fetch:()=>reply({blocks:records,nextCursor:null,total:3,revision:'r1'})});
  p.open();await p.flush();const rows=p.get('archive-blocks-results').children;
  assert.match(rows[0].children[1].textContent,/Original broadcast · 2007 · Genre unclassified/);
  assert.doesNotMatch(rows[1].children[1].textContent,/Original broadcast|Comedy|script|<b>/);
  assert.match(rows[2].children[1].textContent,/Original broadcast · 2007 · Action/);
  for(const row of rows){assert.equal(row.children[1].children.length,0);assert.doesNotMatch(row.children[1].textContent,/__proto__|constructor|unverified genre|<img/);}
  assert.equal(rows.length,3,'bad optional metadata does not break a valid recording page');
});

test('Escape/cancel restore focus, hiding controls closes the modal, and destroy aborts work and removes all interactions',async()=>{
  const p=fixture();p.open();await p.flush();
  const escape=p.dialog.emit('keydown',{key:'Escape'});assert.equal(escape.defaultPrevented,true);assert.equal(escape.propagationStopped,true);assert.equal(p.ui.isOpen(),false);
  assert.equal(p.document.activeElement.id,'archive-browse');
  p.click('archive-browse');await p.flush();const cancel=p.dialog.emit('cancel');assert.equal(cancel.defaultPrevented,true);assert.equal(p.ui.isOpen(),false);
  p.click('archive-browse');p.ui.update(active({visible:false}));assert.equal(p.ui.isOpen(),false);assert.equal(p.panel.hidden,true);
  assert.deepEqual(p.calls.select,[]);assert.equal(p.calls.rotation,0);
  p.ui.update(active());p.click('archive-browse');const request=p.requests.at(-1);p.ui.destroy();
  assert.equal(request.init.signal.aborted,true);assert.equal(p.observers[0].disconnected,true);assert.equal(p.ui.isOpen(),false);assert.equal(p.panel.hidden,true);
  p.click('archive-browse');p.input(600);p.get('archive-scrubber').emit('change');assert.deepEqual(p.calls.seek,[]);
});

test('snapshot validation clamps relative recording bounds and labels long blocks without fixed-width text',()=>{
  assert.equal(normalizeSnapshot(null).enabled,false);
  assert.deepEqual(normalizeSnapshot({position:Infinity,duration:-1,mode:'unknown',blockId:'<svg>',visible:'true'}),{visible:false,enabled:false,mode:'rotation',blockId:null,title:'Adult Swim Archive',position:0,duration:0,canSeek:false,loading:false});
  const p=fixture();p.ui.update(active({title:'A very long Adult Swim archive title '.repeat(8),position:99999,duration:3600}));
  assert.equal(p.get('archive-scrubber').value,'3600');assert.equal(p.get('archive-playing-title').textContent.length,200);
  assert.equal(p.get('archive-playing-title').title,p.get('archive-playing-title').textContent);
  assert.equal(formatTime(3661),'1:01:01');assert.equal(formatTime(NaN),'0:00');
});
