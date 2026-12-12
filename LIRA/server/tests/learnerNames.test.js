const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const express = require('express');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Learner = require('../models/Learner');
const Teacher = require('../models/Teacher');
const Section = require('../models/Section');
const StoryResult = require('../models/StoryResult');
const SurveyResponse = require('../models/SurveyResponse');
const { issueSession } = require('../utils/recordingSession');

let mongo, server, base, teacher;
const details = { lrn: '123456789012', lastName: 'Santos', section: 'Earth' };

async function request(path, body, method = 'POST') {
  const response = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Teacher-Id': teacher.id },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([Learner.init(), Teacher.init(), Section.init()]);
  await Learner.collection.createIndex(
    { lrnLookup: 1 },
    { unique: true, partialFilterExpression: { dataEncryptionVersion: 1 } }
  );
  teacher = await Teacher.create({ firstName: 'Test', lastName: 'Teacher', email: 'names@test.com', passwordHash: 'unused', active: true });
  await Section.create({ name: 'Earth', teacherId: teacher._id });
  const app = express();
  app.use(express.json());
  app.use('/learners', require('../routes/learner'));
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  base = `http://127.0.0.1:${server.address().port}/learners`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

test('LRN uniquely identifies a learner and surname authentication ignores case', async () => {
  assert.equal((await request('', details)).status, 201);
  assert.equal((await request('/login', { lrn: details.lrn, password: 'sAnToS' })).status, 200);
  assert.equal((await request('/login', { lrn: details.lrn, password: 'Wrong' })).status, 401);
  assert.equal((await request('', { ...details, lastName: 'Cruz' })).status, 409);
});

test('legacy plaintext roster records can still log in', async () => {
  await Learner.collection.insertOne({
    lrn: '123456789015',
    lastName: 'Legacy',
    section: 'Earth',
    deletedAt: null,
  });

  assert.equal((await request('/login', { lrn: '123456789015', password: 'lEgAcY' })).status, 200);
});

test('encrypted roster records with a lookup remain sign-in capable without a migration version', async () => {
  const learner = await Learner.create({
    lrn: '123456789016',
    lastName: 'Migrated',
    section: 'Earth',
  });
  await Learner.collection.updateOne({ _id: learner._id }, { $unset: { dataEncryptionVersion: '' } });

  assert.equal((await request('/login', { lrn: '123456789016', password: 'mIgRaTeD' })).status, 200);
});

test('learners cannot sign in while their teacher and section are archived, but can after a teacher takes the section', async () => {
  const retiredTeacher = await Teacher.create({ firstName: 'Retired', lastName: 'Teacher', email: 'retired@test.com', passwordHash: 'unused', active: true });
  const archivedSection = await Section.create({ name: 'Archived Section', teacherId: retiredTeacher._id });
  const learner = await Learner.create({
    lrn: '123456789018', lastName: 'Transferred', section: archivedSection.name,
    sectionId: archivedSection._id
  });
  archivedSection.deletedAt = new Date();
  await archivedSection.save();
  retiredTeacher.deletedAt = new Date();
  await retiredTeacher.save();

  const blocked = await request('/login', { lrn: '123456789018', password: 'Transferred' });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'NO_ACTIVE_TEACHER_ASSIGNMENT');

  const replacement = await Teacher.create({ firstName: 'New', lastName: 'Teacher', email: 'replacement@test.com', passwordHash: 'unused', active: true });
  archivedSection.deletedAt = null;
  archivedSection.teacherId = replacement._id;
  await archivedSection.save();

  assert.equal((await request('/login', { lrn: '123456789018', password: 'Transferred' })).status, 200);
});

test('learner management requires a 12-digit LRN and surname', async () => {
  assert.equal((await request('', { lastName: 'Cruz', section: 'Earth' })).status, 400);
  const added = await request('', { lrn: '123456789013', lastName: 'Cruz', section: 'Earth' });
  assert.equal(added.status, 201);
  const edited = await request('/' + added.data._id, { lrn: '123456789014', lastName: 'Reyes', section: 'Earth' }, 'PUT');
  assert.equal(edited.status, 200);
  assert.equal(edited.data.lrn, '123456789014');
});

test('editing a learner to an LRN already in use returns a clear conflict', async () => {
  const added = await request('', { lrn: '123456789017', lastName: 'Garcia', section: 'Earth' });
  assert.equal(added.status, 201);

  const response = await request('/' + added.data._id, {
    lrn: details.lrn,
    lastName: 'Reyes',
    section: 'Earth'
  }, 'PUT');

  assert.equal(response.status, 409);
  assert.equal(response.data.code, 'LRN_ALREADY_ASSIGNED');
  assert.match(response.data.message, /already assigned/i);
  assert.doesNotMatch(response.data.message, /E11000|duplicate key/i);
});

test('archiving a learner requires and records an archive reason', async () => {
  const created = await request('', { lrn: '123456789020', lastName: 'Archived', section: 'Earth' });
  assert.equal(created.status, 201);

  const missingReason = await request('/' + created.data._id, {}, 'DELETE');
  assert.equal(missingReason.status, 400);

  const archived = await request('/' + created.data._id, { archiveReason: 'Problems at Home' }, 'DELETE');
  assert.equal(archived.status, 204);
  const learner = await Learner.findById(created.data._id).setOptions({ withDeleted: true });
  assert.equal(learner.archiveReason, 'Problems at Home');
});

test('permanently deleting an archived learner removes learner data and releases the LRN', async () => {
  const details = { lrn: '123456789019', lastName: 'Permanent', section: 'Earth' };
  const created = await request('', details);
  assert.equal(created.status, 201);
  const learnerId = created.data._id;

  await StoryResult.create({
    learnerId,
    storyId: new mongoose.Types.ObjectId(),
    storyTitle: 'Test story',
    language: 'ENG',
    score: 3,
    total: 5
  });
  await SurveyResponse.create({ learnerId, answers: Array(10).fill(4) });
  await issueSession(learnerId, 'student');

  assert.equal((await request('/' + learnerId, { archiveReason: 'Moving to Another School' }, 'DELETE')).status, 204);
  assert.equal((await request('/' + learnerId + '/permanent', {}, 'DELETE')).status, 204);

  assert.equal(await Learner.findById(learnerId).setOptions({ withDeleted: true }), null);
  assert.equal(await StoryResult.countDocuments({ learnerId }).setOptions({ withDeleted: true }), 0);
  assert.equal(await SurveyResponse.countDocuments({ learnerId }).setOptions({ withDeleted: true }), 0);
  assert.equal(await mongoose.model('RecordingSession').countDocuments({ userId: learnerId }), 0);
  assert.equal((await request('', details)).status, 201);
});
