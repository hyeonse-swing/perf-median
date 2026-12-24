import assert from 'node:assert/strict';
import test from 'node:test';
import { reportUrl, reportPath, reportError } from '../dist/esm/core/privacy.js';

test('shareable URLs omit secrets without disclosing private route values', () => {
  const address = 'https://name:pass@demo.invalid/users/fixture42?ref=hidden#private';
  assert.equal(reportUrl(address), 'https://demo.invalid/users/[redacted]');
  assert.equal(reportPath('/some/user%40example.invalid?token=hidden'), '/some/[redacted]');
  assert.equal(reportPath('/shop/cart'), '/shop/cart');
  assert.doesNotMatch(reportError(new Error('Failure ' + address)), /fixture42|hidden|private|pass/);
});

test('legacy path warnings and distinct query variants carry no original values', async () => {
  const { compareEnvironments } = await import('../dist/esm/core/compare.js');
  const { comparisonPath } = await import('../dist/esm/core/privacy.js');
  const raw = '/checkout?fixture=privateOne';
  const old = { path: raw };
  const one = { path: comparisonPath(raw) };
  const two = { path: comparisonPath('/checkout?fixture=privateTwo') };
  assert.equal(compareEnvironments(old, one).match, true);
  assert.equal(compareEnvironments(one, two).match, false);
  const result = compareEnvironments(old, two);
  assert.equal(result.match, false);
  assert.match(result.warnings[0], /Path mismatch/);
  assert.doesNotMatch(JSON.stringify([result, one, two]), /privateOne|privateTwo|fixture/);
});
