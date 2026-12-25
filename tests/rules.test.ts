import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockReason, isOpen } from '../lib/rules';
import { gate, isYes, type Session } from '../lib/genie';

const dish = { veg_type: 'veg' as const, jain_friendly: false, allergens: ['peanut'] };

test('allergen and diet rules', () => {
  assert.equal(blockReason({ diet: 'veg', allergens: ['peanut'] }, dish), 'ALLERGEN:peanut');
  assert.equal(blockReason({ diet: 'jain', allergens: [] }, dish), 'DIET:jain');
  assert.equal(blockReason({ diet: 'veg', allergens: [] }, dish), null);
});

test('opening hours across midnight, in India time', () => {
  const night = { is_open: true, open_hours: '18:00-02:00' };
  assert.equal(isOpen(night, new Date('2026-12-25T19:30:00Z')), true); // 01:00 IST
  assert.equal(isOpen(night, new Date('2026-12-25T07:00:00Z')), false); // 12:30 IST
});

test('place_order needs a yes in a later turn', () => {
  const s: Session = { contents: [], turn: 1, busy: false,
    pending: { id: 'x', turn: 1, high: false, askedTwice: false } };
  assert.ok(gate(s, { confirmation_id: 'x' }, 'yes'));
  s.turn = 2;
  assert.ok(gate(s, { confirmation_id: 'x' }, 'no wait'));
  assert.equal(gate(s, { confirmation_id: 'x' }, 'yes'), null);
});

test('what counts as yes', () => {
  for (const m of ['yes', 'Yes.', 'yes order it', 'order it', 'haan kar do', 'ok, place the order']) assert.equal(isYes(m), true, m);
  for (const m of ['no', 'no wait', 'yes but make it three', 'please', '', 'order something else']) assert.equal(isYes(m), false, m);
});

test('the model cannot set the high value flag early', () => {
  const s: Session = { contents: [], turn: 2, busy: false,
    pending: { id: 'x', turn: 1, high: true, askedTwice: false } };
  const args: any = { confirmation_id: 'x', confirm_high_value: true };
  assert.equal(gate(s, args, 'yes'), null);
  assert.equal(args.confirm_high_value, undefined);
});
