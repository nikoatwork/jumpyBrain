import test from 'node:test';
import assert from 'node:assert/strict';
import { namedSubjectFor, matchesNamedSubject } from '../dist/core/retrieval-policy/index.js';
import { prioritizeNamedIdentity } from '../evals/workspace-retrieval/identity-policy.mjs';
import { supplementNamedCandidates } from '../evals/workspace-retrieval/discovery-policy.mjs';

const metadata = [
  { title: 'Aspen introduction' },
  { title: 'Aspen decision' },
  { title: 'Host limitation', tags: ['aspen'] },
  { title: 'Workshop handbook', aliases: ['Nightjar'] },
  { title: 'Birch introduction' },
  { title: 'Birch decision' },
];

test('named subjects require one literal canonical name, not lowercase, substrings or mixed subjects', () => {
  assert.equal(namedSubjectFor('What does Aspen permit?', metadata), 'Aspen');
  assert.equal(namedSubjectFor('Under Nightjar, who coordinates the workshop?', metadata), 'Nightjar');
  for (const query of ['What does aspen permit?', 'Aspenwood purpose', 'Compare Aspen and Birch', 'Compare Aspen and Nightjar', 'Unknown project owner', '']) {
    assert.equal(namedSubjectFor(query, metadata), undefined, query);
  }
});

test('duplicate titles and tags alone never establish a subject', () => {
  assert.equal(namedSubjectFor('Field handbook', [{ title: 'Field handbook' }, { title: 'Field handbook' }]), undefined);
  assert.equal(namedSubjectFor('Aspen trial', [{ title: 'Workshop record', tags: ['Aspen'] }]), undefined);
  assert.equal(namedSubjectFor('Nightjar permissions', [{ title: 'Workshop record', aliases: 'Nightjar' }]), 'Nightjar');
  assert.equal(namedSubjectFor('Nightjar permissions', [{ title: 'Workshop record', aliases: ['Nightjar permissions'] }]), undefined);
});

test('named subject matching uses exact title prefixes or aliases and case-insensitive exact tags', () => {
  assert.equal(matchesNamedSubject({ title: 'Aspen introduction' }, 'Aspen'), true);
  assert.equal(matchesNamedSubject({ title: 'The Aspen introduction' }, 'Aspen'), false);
  assert.equal(matchesNamedSubject({ title: 'Aspenwood introduction' }, 'Aspen'), false);
  assert.equal(matchesNamedSubject({ aliases: ['Aspen'] }, 'Aspen'), true);
  assert.equal(matchesNamedSubject({ aliases: ['aspen'] }, 'Aspen'), false);
  assert.equal(matchesNamedSubject({ aliases: 'Aspen' }, 'Aspen'), true);
  assert.equal(matchesNamedSubject({ tags: ['ASPEN'] }, 'Aspen'), true);
  assert.equal(matchesNamedSubject({ tags: ['aspenwood'] }, 'Aspen'), false);
  assert.equal(matchesNamedSubject({ tags: 'Aspen' }, 'Aspen'), false);
  assert.equal(matchesNamedSubject({ title: null, aliases: null, tags: null }, 'Aspen'), false);
});

test('named subject recognition preserves Unicode letters and literal spelling', () => {
  const records = [{ title: 'Érable introduction' }, { title: 'Érable decision' }];
  assert.equal(namedSubjectFor('What does Érable allow?', records), 'Érable');
  assert.equal(namedSubjectFor('What does érable allow?', records), undefined);
  assert.equal(matchesNamedSubject({ tags: ['ÉRABLE'] }, 'Érable'), true);
});
