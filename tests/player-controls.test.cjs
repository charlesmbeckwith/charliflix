'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, volumeValueFromDrag } = require('../public/player-controls.js');

function fixture(width = 960) {
  const nodes = new Map(), timers = new Map(), frames = new Map(), observers = [];
  let document, serial = 0, inputEvents = 0, changedEvents = 0;
  class Target {
    constructor() { this.handlers = {}; }
    addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
    removeEventListener(type, fn) { this.handlers[type] = (this.handlers[type] || []).filter(value => value !== fn); }
    dispatchEvent(event) { event.target ??= this; for (const fn of this.handlers[event.type] || []) fn(event); return !event.defaultPrevented; }
    emit(type, values = {}) { const event = { type, target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.propagationStopped = true; }, ...values }; this.dispatchEvent(event); return event; }
  }
  class Element extends Target {
    constructor(id = '') { super(); this.id = id; if (id) nodes.set(id, this); this.children = []; this.dataset = {}; this.hidden = false; this.open = false; this.isConnected = true; this.attrs = {}; this.rect = { left: 0, top: 300, width: 36, height: 36 }; this.styles = new Map(); this.style = { setProperty: (key, value) => this.styles.set(key, value), removeProperty: key => this.styles.delete(key) }; this.classes = new Set(); this.classList = { add: (...values) => values.forEach(value => this.classes.add(value)), remove: (...values) => values.forEach(value => this.classes.delete(value)), contains: value => this.classes.has(value), toggle: (value, state) => { const add = state ?? !this.classes.has(value); if (add) this.classes.add(value); else this.classes.delete(value); return add; } }; }
    set className(value) { this.classes = new Set(value.split(/\s+/)); } get className() { return [...this.classes].join(' '); }
    append(...values) { for (const element of values) { element.remove(); element.parentElement = this; element.isConnected = true; this.children.push(element); } }
    before(element) { element.remove(); const parent = this.parentElement; element.parentElement = parent; element.isConnected = true; parent.children.splice(parent.children.indexOf(this), 0, element); }
    after(element) { element.remove(); const parent = this.parentElement; element.parentElement = parent; element.isConnected = true; parent.children.splice(parent.children.indexOf(this) + 1, 0, element); }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(value => value !== this); this.parentElement = null; this.isConnected = false; }
    setAttribute(key, value) { this.attrs[key] = String(value); }
    contains(element) { return element === this || this.children.some(child => child.contains(element)); }
    querySelector(selector) { const all = this.children.flatMap(child => [child, ...child.descendants()]); return all.find(element => selector.includes('button') ? element.button && !element.disabled : element === nodes.get('volume')) || null; }
    descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
    closest(selector) { return selector === '.view-button' && this.classList.contains('view-button') ? this : null; }
    getClientRects() { return this.hidden ? [] : [this.getBoundingClientRect()]; }
    getBoundingClientRect() { const r = { ...this.rect }; if (this.id === 'controls-left' || this.id === 'controls-right') r.width = this.children.filter(child => !child.hidden && child.className !== 'comment').reduce((total, child) => total + (child.style.width ? parseFloat(child.style.width) : child.rect.width), 0); return { ...r, right: r.left + r.width, bottom: r.top + r.height }; }
    showModal() { this.open = true; } close() { this.open = false; }
    focus(settings) { document.activeElement = this; this.focusSettings = settings; }
    setPointerCapture(id) { this.capture = id; } hasPointerCapture(id) { return this.capture === id; } releasePointerCapture(id) { if (this.capture === id) this.capture = null; }
  }
  document = new Target(); document.body = new Element('body'); document.hidden = false;
  const add = (id, parent = document.body, size) => { const element = new Element(id); if (size) Object.assign(element.rect, size); parent.append(element); return element; };
  const row = add('player-controls', document.body, { width: width - 32 }); row.clientWidth = width - 32;
  const left = add('controls-left', row), right = add('controls-right', row);
  const button = (id, parent) => { const value = add(id, parent); value.button = true; return value; };
  for (const id of ['play-toggle', 'seek-back', 'seek-forward']) button(id, left);
  const volume = add('volume-inline', left, { left: Math.min(width - 140, 150), width: 144 });
  button('mute-toggle', volume);
  const range = add('volume', volume, { left: Math.min(width - 100, 190), width: 74, height: 28 }); range.value = '75'; range.min = '0'; range.max = '100'; range.step = '1';
  add('volume-value', volume, { width: 28 });
  const volumeOpen = button('volume-open', left); volumeOpen.hidden = true;
  const feed = add('feed-control', right, { width: 90 }); feed.className = 'feed-control';
  for (const id of ['archive-controls-toggle', 'fit-screen', 'theater', 'picture-in-picture']) { const value = button(id, right); value.className = 'view-button'; if (['picture-in-picture','archive-controls-toggle'].includes(id)) value.hidden = true; }
  const more = button('player-more', right); more.hidden = true; button('fullscreen', right);
  const moreMenu = add('player-more-menu'), items = add('player-more-items', moreMenu); moreMenu.rect.width = 210;
  const volumeMenu = add('volume-popover'), volumeBody = add('volume-popover-body', volumeMenu); volumeMenu.rect.width = 260;
  add('compact-volume-wave'); const video = add('video'); video.volume = .75; video.muted = false;
  const window = new Target(); Object.assign(window, { innerWidth: width, innerHeight: 600, getComputedStyle: element => ({ display: element.hidden ? 'none' : 'flex', paddingLeft: '0', paddingRight: '0', columnGap: '6' }), requestAnimationFrame(fn) { const id = ++serial; frames.set(id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); }, setTimeout(fn) { const id = ++serial; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); }, Event: class { constructor(type, values) { this.type = type; Object.assign(this, values); } }, CharliflixSettings: { isAdvancedEnabled: () => false }, MutationObserver: class { constructor(fn) { this.fn = fn; observers.push(this); } observe() {} disconnect() { this.disconnected = true; } } });
  document.getElementById = id => nodes.get(id);
  document.createElement = () => new Element();
  document.createComment = () => { const value = new Element(); value.className = 'comment'; value.rect.width = 0; return value; };
  document.querySelector = selector => ({ '.player-controls': row, '.controls-left': left, '.controls-right': right, '.feed-control': feed })[selector] || null;
  document.activeElement = range;
  range.addEventListener('input', () => { inputEvents++; video.volume = Number(range.value) / 100; video.muted = video.volume === 0; });
  range.addEventListener('change', () => changedEvents++);
  const controls = create({ document, window });
  return { controls, document, window, range, volume, row, volumeMenu, volumeBody, nodes, observers, timers, frames,
    get inputEvents() { return inputEvents; }, get changedEvents() { return changedEvents; },
    pointer(type, x, values = {}) { return range.emit(type, { pointerId: 7, button: 0, isPrimary: true, clientX: x, ...values }); },
    flushTimers() { const callbacks = [...timers.values()]; timers.clear(); for (const fn of callbacks) fn(); },
    flushFrames() { const callbacks = [...frames.values()]; frames.clear(); for (const fn of callbacks) fn(); },
  };
}

test('volume drag expands the same range without a press-time jump or toolbar geometry change', () => {
  const p = fixture(), parent = p.volume.parentElement, initialWidth = p.row.getBoundingClientRect().width;
  const press = p.pointer('pointerdown', 220);
  assert.equal(press.defaultPrevented, true); assert.equal(p.range.value, '75'); assert.equal(p.inputEvents, 0);
  assert.equal(p.range.capture, 7); assert.equal(p.controls.isVolumeAdjusting(), true);
  assert.equal(p.volume.classList.contains('volume-adjusting'), true);
  assert.equal(p.volume.styles.get('--volume-pill-width'), '420px');
  assert.equal(p.volume.parentElement, parent); assert.equal(p.nodes.get('volume'), p.range);
  assert.equal(parent.children.filter(child => child.classList.contains('volume-placeholder')).length, 1);
  assert.equal(p.row.getBoundingClientRect().width, initialWidth);
  p.pointer('pointermove', 220); assert.equal(p.inputEvents, 0);
  p.pointer('pointermove', 260); assert.ok(Number(p.range.value) > 75 && Number(p.range.value) < 100); assert.equal(p.inputEvents, 1);
  p.pointer('pointerup', 260); assert.equal(p.controls.isVolumeAdjusting(), false); assert.equal(p.range.capture, null); assert.equal(p.changedEvents, 1);
  assert.equal(p.volume.classList.contains('volume-adjusting'), false); assert.equal(p.volume.classList.contains('volume-pill-returning'), true);
  p.flushTimers(); assert.equal(p.volume.classList.contains('volume-liquid'), false);
  assert.equal(parent.children.some(child => child.classList.contains('volume-placeholder')), false);
});

test('anchored fine dragging can reach both endpoints inside the viewport and uses existing input binding', () => {
  for (const width of [320, 390, 960]) {
    const p = fixture(width); p.range.value = '12';
    p.pointer('pointerdown', Math.min(width - 20, 220));
    p.pointer('pointermove', width - 8); assert.equal(p.range.value, '100'); assert.equal(p.nodes.get('video').volume, 1);
    p.pointer('pointermove', 8); assert.equal(p.range.value, '0'); assert.equal(p.nodes.get('video').muted, true);
    assert.ok(parseFloat(p.volume.styles.get('--volume-pill-left')) >= 8);
    assert.ok(parseFloat(p.volume.styles.get('--volume-pill-left')) + parseFloat(p.volume.styles.get('--volume-pill-width')) <= width - 8);
    p.pointer('pointerup', 8); assert.equal(p.range.emit('click').defaultPrevented, true);
  }
  assert.equal(volumeValueFromDrag(50, 200, 200, 80, 380), 50);
  assert.equal(volumeValueFromDrag(50, 200, 80, 80, 380), 0);
  assert.equal(volumeValueFromDrag(50, 200, 380, 80, 380), 100);
});

test('narrow volume popover retains its slider while expanded and returns cleanly to modal layout', () => {
  const p = fixture(320);
  assert.equal(p.volume.parentElement, p.volumeBody); assert.equal(p.nodes.get('volume-open').hidden, false);
  p.nodes.get('volume-open').emit('click'); assert.equal(p.volumeMenu.open, true);
  p.pointer('pointerdown', 200); assert.equal(p.volumeMenu.classList.contains('volume-liquid-active'), true);
  assert.equal(p.volume.parentElement, p.volumeBody);
  p.pointer('pointercancel', 200); assert.equal(p.controls.isVolumeAdjusting(), false);
  p.flushTimers(); assert.equal(p.volumeMenu.classList.contains('volume-liquid-active'), false); assert.equal(p.volumeMenu.open, true);
  assert.equal(p.controls.close(), true); assert.equal(p.volumeMenu.open, false);
});

test('keyboard adjustment expands without consuming native range keys and collapses on release or focus loss', () => {
  const p = fixture();
  const event = p.range.emit('keydown', { key: 'ArrowLeft' });
  assert.equal(event.defaultPrevented, undefined); assert.equal(p.controls.isVolumeAdjusting(), true); assert.equal(p.inputEvents, 0);
  p.range.value = '74'; p.range.dispatchEvent(new p.window.Event('input')); assert.equal(p.nodes.get('video').volume, .74);
  p.range.emit('keyup', { key: 'ArrowLeft' }); assert.equal(p.controls.isVolumeAdjusting(), false); p.flushTimers();
  p.range.emit('keydown', { key: 'Home' });
  const escape = p.range.emit('keydown', { key: 'Escape' }); assert.equal(escape.defaultPrevented, true); assert.equal(escape.propagationStopped, true); p.flushTimers();
  p.range.emit('keydown', { key: 'End' }); p.range.emit('blur'); assert.equal(p.volume.classList.contains('volume-liquid'), false);
});

test('cancel, lost capture, resize, visibility, blur and PiP all clean up an in-flight interaction', () => {
  const cleanup = [p => p.pointer('pointercancel', 220), p => p.range.emit('lostpointercapture', { pointerId: 7 }), p => p.window.emit('resize'), p => p.window.emit('blur'), p => { p.document.hidden = true; p.document.emit('visibilitychange'); }, p => p.nodes.get('video').emit('enterpictureinpicture'), p => p.nodes.get('video').emit('webkitpresentationmodechanged'), p => { p.document.body.classList.add('picture-in-picture'); p.observers.at(-1).fn(); }];
  for (const clean of cleanup) {
    const p = fixture(); p.pointer('pointerdown', 220); clean(p); p.flushTimers(); p.flushFrames();
    assert.equal(p.controls.isVolumeAdjusting(), false); assert.equal(p.volume.classList.contains('volume-liquid'), false); assert.equal(p.range.capture, null);
    assert.equal(p.inputEvents, 0); assert.equal(p.changedEvents, 0);
  }
});

test('archive controls stay directly before Fit in the toolbar or responsive More menu', () => {
  for (const width of [320,390,960]) {
    const p=fixture(width),archive=p.nodes.get('archive-controls-toggle'),fit=p.nodes.get('fit-screen');
    archive.hidden=false;p.controls.refresh();p.flushFrames();
    assert.equal(archive.parentElement,fit.parentElement);
    const buttons=archive.parentElement.children.filter(node=>node.button&&!node.hidden);
    assert.equal(buttons.indexOf(archive)+1,buttons.indexOf(fit));
    assert.equal(p.row.getBoundingClientRect().height,36);
    archive.hidden=true;p.controls.refresh();p.flushFrames();assert.equal(archive.hidden,true);
    p.controls.destroy();
  }
});

test('secondary pointers cannot start or interrupt adjustment and destroy removes volume interaction hooks', () => {
  const p = fixture(); p.pointer('pointerdown', 220, { button: 2 }); assert.equal(p.controls.isVolumeAdjusting(), false);
  p.pointer('pointerdown', 220); p.pointer('pointermove', 900, { pointerId: 8 }); assert.equal(p.range.value, '75');
  p.pointer('pointerup', 900, { pointerId: 8 }); assert.equal(p.controls.isVolumeAdjusting(), true);
  p.controls.destroy(); assert.equal(p.controls.isVolumeAdjusting(), false); assert.equal(p.volume.classList.contains('volume-liquid'), false);
  p.pointer('pointerdown', 220); assert.equal(p.controls.isVolumeAdjusting(), false); assert.equal(p.timers.size, 0);
});
