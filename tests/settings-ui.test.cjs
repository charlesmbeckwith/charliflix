'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {create,THEMES,THEME_KEY,PIP_KEY,ADVANCED_KEY,ADVANCED_ADULT_SWIM_KEY,SEARCH_PLACEMENT_KEY,SEARCH_PLACEMENTS}=require('../public/settings-ui.js');

function fixture(initial={},options={}) {
  const storage=new Map(Object.entries(initial)),nodes=new Map();
  class Element {
    constructor(id){this.id=id;this.handlers={};this.dataset={};this.hidden=true;this.open=false;this.disabled=false;this.isConnected=true;this.attributes={};}
    addEventListener(name,handler){(this.handlers[name]??=[]).push(handler);}
    emit(name,extra={}){const event={target:this,preventDefault(){this.defaultPrevented=true;},...extra};for(const fn of this.handlers[name]||[])fn(event);return event;}
    setAttribute(name,value){this.attributes[name]=value;}
    showModal(){this.open=true;}
    close(){this.open=false;}
    focus(){document.activeElement=this;}
  }
  const get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
  const choices=THEMES.map(theme=>{const node=get('theme-'+theme);node.dataset.themeChoice=theme;return node;});
  const document={getElementById:get,documentElement:{dataset:{}},querySelectorAll:()=>choices,activeElement:get('open-settings')};
  let entries=options.entries||[],listener,clears=0;
  const history={getEntries:()=>entries,subscribe:callback=>{listener=callback;return()=>{listener=null;};},clear(){clears++;if(options.clearFails)return{ok:false};entries=[];listener?.();return{ok:true};}};
  const settings=create({document,android:options.android!==false,onPictureInPictureChange:options.onPictureInPictureChange,onAdvancedChange:options.onAdvancedChange,onAdvancedAdultSwimChange:options.onAdvancedAdultSwimChange,onSearchPlacementChange:options.onSearchPlacementChange,history,storage:{getItem:key=>{if(options.storageReadFails)throw new Error('Storage unavailable');return storage.get(key)??null;},setItem:(key,value)=>{if(options.storageFails)throw new Error('Storage full');storage.set(key,value);}}});
  return{get,choices,document,storage,settings,get clears(){return clears;},setEntries(value){entries=value;listener?.();},click:id=>get(id).emit('click')};
}

test('all six theme choices apply immediately and the selected color survives a new settings instance',()=>{
  const p=fixture();
  assert.deepEqual(THEMES,['teal','blue','purple','pink','orange','white']);
  for(const choice of p.choices){choice.emit('click');assert.equal(p.document.documentElement.dataset.theme,choice.dataset.themeChoice);assert.equal(choice.attributes['aria-pressed'],'true');assert.equal(p.choices.filter(item=>item.attributes['aria-pressed']==='true').length,1);}
  assert.equal(p.storage.get(THEME_KEY),'white');
  const reopened=fixture(Object.fromEntries(p.storage));
  assert.equal(reopened.settings.getTheme(),'white');
  assert.equal(reopened.document.documentElement.dataset.theme,'white');
});

test('unrecognized saved themes and arbitrary theme inputs cannot inject attributes or stored values',()=>{
  const p=fixture({[THEME_KEY]:'url(https://invalid.example)'});
  assert.equal(p.settings.getTheme(),'teal');
  for(const value of ['green','',{},null,'BLUE'])assert.equal(p.settings.setTheme(value),false);
  assert.equal(p.document.documentElement.dataset.theme,'teal');
  assert.equal(p.storage.get(THEME_KEY),'url(https://invalid.example)');
});

test('picture-in-picture starts enabled, uses its stable key and remains optional on Android',()=>{
  const p=fixture();
  assert.equal(p.settings.isPictureInPictureEnabled(),true);
  assert.equal(p.get('settings-pip-section').hidden,false);
  p.get('settings-pip').checked=false;p.get('settings-pip').emit('change');
  assert.equal(p.settings.isPictureInPictureEnabled(),false);
  assert.equal(p.storage.get(PIP_KEY),'false');
  assert.equal(fixture(Object.fromEntries(p.storage)).settings.isPictureInPictureEnabled(),false);
  assert.equal(fixture({}, {android:false}).get('settings-pip-section').hidden,true);
});

test('settings open and Back-compatible close preserve focus and do not modify playback',()=>{
  const p=fixture();
  p.click('open-settings');
  assert.equal(p.settings.isOpen(),true);
  assert.equal(p.document.activeElement.id,'close-settings');
  assert.equal(p.settings.close(),true);
  assert.equal(p.settings.isOpen(),false);
  assert.equal(p.document.activeElement.id,'open-settings');
  assert.equal(p.settings.close(),false);
  p.settings.toggle();
  const cancel=p.get('settings-dialog').emit('cancel');
  assert.equal(cancel.defaultPrevented,true);
  assert.equal(p.settings.isOpen(),false);
});

test('browser PiP capability exposes the existing preference and notifies changes without changing its storage key',()=>{
  const changes=[];
  const p=fixture({}, {android:false,onPictureInPictureChange:value=>changes.push(value)});
  assert.equal(p.get('settings-pip-section').hidden,true);
  p.settings.setPictureInPictureSupported(true);
  assert.equal(p.get('settings-pip-section').hidden,false);
  p.settings.setPictureInPictureEnabled(false);
  assert.deepEqual(changes,[false]);assert.equal(p.storage.get(PIP_KEY),'false');
  p.settings.setPictureInPictureSupported(false);
  assert.equal(p.get('settings-pip-section').hidden,true);
  assert.equal(p.settings.isPictureInPictureEnabled(),false);
});

test('watched history updates its count and clearing requires the explicit confirmation action',()=>{
  const p=fixture({}, {entries:[{title:'Episode one'},{title:'Episode two'}]});
  assert.equal(p.get('settings-history-count').textContent,'2 watched episodes saved.');
  p.click('settings-clear-history');
  assert.equal(p.clears,0);
  assert.equal(p.get('settings-clear-confirm').hidden,false);
  p.click('settings-cancel-clear');
  assert.equal(p.clears,0);
  assert.equal(p.get('settings-clear-confirm').hidden,true);
  p.click('settings-clear-history');p.click('settings-confirm-clear');
  assert.equal(p.clears,1);
  assert.equal(p.get('settings-history-count').textContent,'No watched episodes yet.');
  assert.equal(p.get('settings-clear-history').disabled,true);
  p.setEntries([{title:'Another episode'}]);
  assert.equal(p.get('settings-history-count').textContent,'1 watched episode saved.');
});

test('storage and history-clear failures are visible and never claim persistent success',()=>{
  const p=fixture({}, {storageFails:true,clearFails:true,entries:[{}]});
  p.settings.setTheme('pink');
  assert.equal(p.settings.getTheme(),'pink');
  assert.equal(p.storage.get(THEME_KEY),undefined);
  assert.match(p.get('settings-status').textContent,/Couldn’t save/);
  p.click('settings-clear-history');p.click('settings-confirm-clear');
  assert.match(p.get('settings-status').textContent,/Couldn’t clear/);
  assert.equal(p.get('settings-history-count').textContent,'1 watched episode saved.');
});

test('advanced settings start off and survive reopening without changing existing preferences',()=>{
  const changes=[];
  const p=fixture({[THEME_KEY]:'purple',[PIP_KEY]:'false'},{onAdvancedChange:value=>changes.push(value)});
  assert.equal(p.settings.isAdvancedEnabled(),false);
  assert.equal(p.get('settings-advanced').checked,false);
  assert.equal(p.document.documentElement.dataset.advanced,'false');
  p.get('settings-advanced').checked=true;p.get('settings-advanced').emit('change');
  assert.deepEqual(changes,[true]);
  assert.equal(p.storage.get(ADVANCED_KEY),'true');
  const reopened=fixture(Object.fromEntries(p.storage));
  assert.equal(reopened.settings.isAdvancedEnabled(),true);
  assert.equal(reopened.document.documentElement.dataset.advanced,'true');
  assert.equal(reopened.settings.getTheme(),'purple');
  assert.equal(reopened.settings.isPictureInPictureEnabled(),false);
  reopened.settings.setAdvancedEnabled(false);
  assert.equal(fixture(Object.fromEntries(reopened.storage)).settings.isAdvancedEnabled(),false);
});

test('invalid advanced storage stays off and failed saves report temporary settings',()=>{
  const p=fixture({[ADVANCED_KEY]:'yes'},{storageFails:true});
  assert.equal(p.settings.isAdvancedEnabled(),false);
  p.settings.setAdvancedEnabled(true);
  assert.equal(p.get('settings-advanced').checked,true);
  assert.match(p.get('settings-status').textContent,/Couldn.t save/);
  assert.equal(p.storage.get(ADVANCED_KEY),'yes');
});

test('Search Channels starts in the lineup and its selected placement survives reopening independently of existing preferences',()=>{
  const changes=[];
  const p=fixture({[THEME_KEY]:'pink',[PIP_KEY]:'false',[ADVANCED_KEY]:'true'},{onSearchPlacementChange:value=>changes.push(value)});
  assert.deepEqual(SEARCH_PLACEMENTS,['lineup','player']);
  assert.equal(p.settings.getSearchPlacement(),'lineup');
  assert.equal(p.document.documentElement.dataset.searchPlacement,'lineup');
  assert.equal(p.get('settings-search-placement').value,'lineup');
  p.get('settings-search-placement').value='player';p.get('settings-search-placement').emit('change');
  assert.deepEqual(changes,['player']);
  assert.equal(p.storage.get(SEARCH_PLACEMENT_KEY),'player');
  const reopened=fixture(Object.fromEntries(p.storage));
  assert.equal(reopened.settings.getSearchPlacement(),'player');
  assert.equal(reopened.document.documentElement.dataset.searchPlacement,'player');
  assert.equal(reopened.get('settings-search-placement').value,'player');
  assert.equal(reopened.settings.getTheme(),'pink');
  assert.equal(reopened.settings.isPictureInPictureEnabled(),false);
  assert.equal(reopened.settings.isAdvancedEnabled(),true);
  assert.equal(reopened.settings.setSearchPlacement('lineup'),true);
  assert.equal(fixture(Object.fromEntries(reopened.storage)).settings.getSearchPlacement(),'lineup');
});

test('invalid Search Channels placement values fall back without changing saved data or notifying layout',()=>{
  for(const saved of ['sidebar','PLAYER','player\n','<svg>','{"placement":"player"}']){
    const changes=[];
    const p=fixture({[SEARCH_PLACEMENT_KEY]:saved},{onSearchPlacementChange:value=>changes.push(value)});
    assert.equal(p.settings.getSearchPlacement(),'lineup');
    assert.equal(p.get('settings-search-placement').value,'lineup');
    for(const value of ['',null,undefined,{},'PLAYER','sidebar'])assert.equal(p.settings.setSearchPlacement(value),false);
    assert.equal(p.document.documentElement.dataset.searchPlacement,'lineup');
    assert.equal(p.storage.get(SEARCH_PLACEMENT_KEY),saved);
    assert.deepEqual(changes,[]);
  }
});

test('Search Channels handles unavailable storage and reports a temporary selection after save failure',()=>{
  const unreadable=fixture({[SEARCH_PLACEMENT_KEY]:'player'},{storageReadFails:true});
  assert.equal(unreadable.settings.getSearchPlacement(),'lineup');
  assert.equal(unreadable.document.documentElement.dataset.searchPlacement,'lineup');
  const changes=[];
  const p=fixture({[SEARCH_PLACEMENT_KEY]:'lineup'},{storageFails:true,onSearchPlacementChange:value=>changes.push(value)});
  assert.equal(p.settings.setSearchPlacement('player'),true);
  assert.equal(p.settings.getSearchPlacement(),'player');
  assert.equal(p.get('settings-search-placement').value,'player');
  assert.equal(p.document.documentElement.dataset.searchPlacement,'player');
  assert.deepEqual(changes,['player']);
  assert.equal(p.storage.get(SEARCH_PLACEMENT_KEY),'lineup');
  assert.match(p.get('settings-status').textContent,/Couldn’t save.*until the app closes/);
  assert.equal(fixture(Object.fromEntries(p.storage)).settings.getSearchPlacement(),'lineup');
});

test('Advanced Adult Swim Playback Controls starts off, persists independently and notifies its own callback',()=>{
  const changes=[];
  const p=fixture({[ADVANCED_KEY]:'false',[THEME_KEY]:'purple'},{onAdvancedAdultSwimChange:value=>changes.push(value)});
  assert.equal(p.settings.isAdvancedAdultSwimEnabled(),false);
  assert.equal(p.get('settings-advanced-adult-swim').checked,false);
  p.get('settings-advanced-adult-swim').checked=true;p.get('settings-advanced-adult-swim').emit('change');
  assert.deepEqual(changes,[true]);assert.equal(p.storage.get(ADVANCED_ADULT_SWIM_KEY),'true');
  assert.equal(p.document.documentElement.dataset.advancedAdultSwim,'true');assert.equal(p.settings.isAdvancedEnabled(),false);
  const reopened=fixture(Object.fromEntries(p.storage));
  assert.equal(reopened.settings.isAdvancedAdultSwimEnabled(),true);assert.equal(reopened.settings.getTheme(),'purple');
  reopened.settings.setAdvancedEnabled(true);assert.equal(reopened.settings.isAdvancedAdultSwimEnabled(),true);
  reopened.settings.setAdvancedAdultSwimEnabled(false);
  assert.equal(fixture(Object.fromEntries(reopened.storage)).settings.isAdvancedAdultSwimEnabled(),false);
  assert.equal(reopened.settings.isAdvancedEnabled(),true);
});

test('invalid Adult Swim settings stay off and failed persistence keeps only the current temporary selection',()=>{
  for(const saved of ['yes','TRUE','1','{}'])assert.equal(fixture({[ADVANCED_ADULT_SWIM_KEY]:saved}).settings.isAdvancedAdultSwimEnabled(),false);
  const unreadable=fixture({[ADVANCED_ADULT_SWIM_KEY]:'true'},{storageReadFails:true});assert.equal(unreadable.settings.isAdvancedAdultSwimEnabled(),false);
  const changes=[],p=fixture({[ADVANCED_ADULT_SWIM_KEY]:'false'},{storageFails:true,onAdvancedAdultSwimChange:value=>changes.push(value)});
  p.settings.setAdvancedAdultSwimEnabled(true);
  assert.equal(p.settings.isAdvancedAdultSwimEnabled(),true);assert.equal(p.get('settings-advanced-adult-swim').checked,true);
  assert.match(p.get('settings-status').textContent,/Couldn’t save.*until the app closes/);assert.equal(p.storage.get(ADVANCED_ADULT_SWIM_KEY),'false');
  assert.deepEqual(changes,[true]);assert.equal(fixture(Object.fromEntries(p.storage)).settings.isAdvancedAdultSwimEnabled(),false);
});
