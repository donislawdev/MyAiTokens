import test from 'node:test';
import assert from 'node:assert/strict';
import * as review from '../public/logic/review.ts';
import { loosely } from './support/app.ts';

const { parseReviewTarget, reviewPrompt } = loosely(review);

test('a review target is a pull request link, a branch, or nothing', () => {
  assert.deepEqual(parseReviewTarget(''), { kind: 'changes' });
  assert.deepEqual(parseReviewTarget('   '), { kind: 'changes' });
  assert.deepEqual(parseReviewTarget('feature/login'), { kind: 'branch', name: 'feature/login' });
  assert.deepEqual(parseReviewTarget('https://github.com/acme/app/pull/123'), {
    kind: 'pr',
    number: 123,
    url: 'https://github.com/acme/app/pull/123'
  });
  // Extra parts of the address (files tab, query, anchor) do not matter.
  assert.equal(parseReviewTarget('https://github.com/acme/app/pull/45/files?w=1#diff-abc').number, 45);
  assert.equal(parseReviewTarget('https://github.com/acme/app/pull/45/files?w=1#diff-abc').url, 'https://github.com/acme/app/pull/45');
});

test('a review target that is neither is refused, and options cannot be passed as a branch', () => {
  assert.throws(() => parseReviewTarget('https://example.com/some/page'), /link to a pull request/);
  assert.throws(() => parseReviewTarget('--output=x'), /name of a branch/);
  assert.throws(() => parseReviewTarget('a..b'), /name of a branch/);
  assert.throws(() => parseReviewTarget('two words'), /name of a branch/);
});

test('the review prompt tells Claude how to get the diff cheaply and what to report', () => {
  const pr = reviewPrompt('https://github.com/acme/app/pull/7');
  assert.match(pr, /git fetch origin pull\/7\/head:pr-7/);
  assert.match(pr, /head "pr-7"/);
  assert.match(pr, /do not edit files/);
  assert.match(reviewPrompt('feature/x'), /head "feature\/x"/);
  assert.match(reviewPrompt(''), /uncommitted changes/);
  assert.match(reviewPrompt(''), /severity/);
});
