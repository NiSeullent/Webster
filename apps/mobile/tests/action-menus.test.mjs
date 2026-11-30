// Action menus on Android (src/lib/actions.ts, src/features/social-model.ts, src/features/dm-model.ts).
//
// React Native's Alert on Android keeps only the first three buttons ("At most three buttons ... Ignore rest",
// Libraries/Alert/Alert.js `buttons.slice(0, 3)`) and is not cancelable by default. A menu of more than three buttons
// (Cancel included) therefore loses items — or its Cancel — on Android. The planner routes such menus to the in-app
// action sheet; every Alert.alert call left in the sources has at most three buttons.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANDROID_ALERT_MAX_BUTTONS, planActions } from '../src/lib/actions.ts';
import { profileMenu } from '../src/features/social-model.ts';
import { conversationMenu } from '../src/features/dm-model.ts';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const items = (...texts) => texts.map((text) => ({ text, ...(text === 'Cancel' ? { style: 'cancel' } : {}) }));
const texts = (plan) => (plan.mode === 'alert' ? plan.buttons.map((b) => b.text) : [...plan.actions.map((a) => a.text), plan.cancel.text]);

/** What Android's native dialog shows for an Alert.alert button list (RN 0.88 Alert.js). */
const androidShows = (buttons) => buttons.slice(0, ANDROID_ALERT_MAX_BUTTONS);

test('planner: up to three buttons stay a native alert on Android, and Cancel is always present', () => {
  const p = planActions('android', items('Delete'));
  assert.equal(p.mode, 'alert');
  assert.deepEqual(texts(p), ['Delete', 'Cancel']);
  const q = planActions('android', items('Mute', 'Archive', 'Cancel'));
  assert.equal(q.mode, 'alert');
  assert.deepEqual(androidShows(q.buttons).map((b) => b.text), ['Mute', 'Archive', 'Cancel']);
});

test('planner: four or more buttons on Android use the in-app sheet with every action and a Cancel', () => {
  const p = planActions('android', items('Unfriend', 'Mute', 'Block', 'Report', 'Cancel'));
  assert.equal(p.mode, 'sheet');
  assert.deepEqual(p.actions.map((a) => a.text), ['Unfriend', 'Mute', 'Block', 'Report']);
  assert.equal(p.cancel.text, 'Cancel');
  assert.equal(p.cancel.style, 'cancel');
  // iOS alerts show any number of buttons.
  const ios = planActions('ios', items('Unfriend', 'Mute', 'Block', 'Report', 'Cancel'));
  assert.equal(ios.mode, 'alert');
  assert.deepEqual(texts(ios), ['Unfriend', 'Mute', 'Block', 'Report', 'Cancel']);
});

test('planner: a custom cancel keeps its handler; Cancel moves to the end', () => {
  let cancelled = 0;
  const p = planActions('ios', [{ text: 'Not now', style: 'cancel', onPress: () => cancelled++ }, { text: 'Open' }]);
  assert.deepEqual(texts(p), ['Open', 'Not now']);
  p.buttons.at(-1).onPress();
  assert.equal(cancelled, 1);
});

const REL = { friend: false, muting: null, blocking: false };

test('profile More: Report and Cancel are offered on Android for friends and non-friends', () => {
  for (const rel of [{ ...REL, friend: true }, REL, { ...REL, friend: true, muting: { sites: true, stories: true } }]) {
    const menu = profileMenu(rel);
    assert.ok(menu.includes('report'), JSON.stringify(rel));
    assert.ok(menu.includes('block'));
    assert.equal(menu.includes('unfriend'), rel.friend);
    assert.equal(menu.includes('unmute'), Boolean(rel.muting));
    const plan = planActions('android', [...menu.map((k) => ({ text: k })), { text: 'Cancel', style: 'cancel' }]);
    assert.ok(texts(plan).includes('report'));
    assert.equal(texts(plan).at(-1), 'Cancel');
    if (plan.mode === 'alert') assert.ok(plan.buttons.length <= ANDROID_ALERT_MAX_BUTTONS);
  }
});

test('conversation Options: the group menu keeps Cancel on Android', () => {
  const group = conversationMenu({ kind: 'group', viewer: { muted: false, archived: false } });
  assert.deepEqual(group, ['members', 'mute', 'archive']);
  assert.deepEqual(conversationMenu({ kind: 'group', viewer: { muted: true, archived: true } }), ['members', 'unmute', 'unarchive']);
  assert.deepEqual(conversationMenu({ kind: 'direct', viewer: { muted: false, archived: false } }), ['mute', 'archive']);
  const plan = planActions('android', [...group.map((k) => ({ text: k })), { text: 'Cancel', style: 'cancel' }]);
  assert.equal(plan.mode, 'sheet');
  assert.deepEqual(texts(plan), ['members', 'mute', 'archive', 'Cancel']);
});

/* ------------------------------------------------------------------------------------------------------------- */

function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

/** The argument text of every `Alert.alert(…)` call (balanced parentheses; quotes and template literals skipped). */
function alertCalls(text) {
  const out = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf('Alert.alert(', from);
    if (at < 0) return out;
    let i = at + 'Alert.alert('.length;
    let depth = 1;
    let quote = null;
    for (; i < text.length && depth > 0; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\') i++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') quote = ch;
      else if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    out.push({ at, args: text.slice(at, i) });
    from = i;
  }
}

test('no Alert.alert in the app passes more than three buttons (Android drops the rest)', () => {
  const offenders = [];
  let calls = 0;
  for (const f of files(path.join(appDir, 'src'))) {
    const text = readFileSync(f, 'utf8');
    for (const { at, args } of alertCalls(text)) {
      calls++;
      const buttons = (args.match(/\btext:/g) ?? []).length;
      if (buttons > ANDROID_ALERT_MAX_BUTTONS) offenders.push(`${path.relative(appDir, f)}:${text.slice(0, at).split('\n').length} (${buttons} buttons)`);
    }
  }
  assert.ok(calls > 10, 'the scanner found the Alert.alert calls');
  assert.deepEqual(offenders, []);
});

test('the profile More and conversation Options menus go through the action-sheet planner', () => {
  const social = readFileSync(path.join(appDir, 'src/features/social.tsx'), 'utf8');
  const conv = readFileSync(path.join(appDir, 'src/app/messages/[conversationId].tsx'), 'utf8');
  assert.match(social, /showActions\(/);
  assert.match(social, /profileMenu\(/);
  assert.match(conv, /showActions\(/);
  assert.match(conv, /conversationMenu\(/);
  const ui = readFileSync(path.join(appDir, 'src/ui/index.tsx'), 'utf8');
  assert.match(ui, /planActions\(Platform\.OS/);
  assert.match(ui, /cancelable: true/);
  const layout = readFileSync(path.join(appDir, 'src/app/_layout.tsx'), 'utf8');
  assert.match(layout, /<ActionSheetHost \/>/);
});
