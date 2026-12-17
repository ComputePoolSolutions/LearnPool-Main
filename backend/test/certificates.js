'use strict';
/**
 * Offline test of the certificate data flow on the Firestore layer (no Firebase project, no server needed):
 * learner finishes lessons -> request -> instructor sees it -> approve (sequential number, lock) -> public verify.
 * It runs the same queries routes/certificates.js runs for the Certificates page.   Run: node test/certificates.js
 */
const assert = require('assert');
const db = require('../db');
db.useStore(require('./memoryStore').create());
const User = require('../models/User'), Course = require('../models/Course'), Module = require('../models/Module');
require('../models/Topic'); const Lecture = require('../models/Lecture'), Progress = require('../models/Progress'), LmsItem = require('../models/LmsItem');
const { loadCourseWithLessons, completionFor } = require('../utils/courseProgress');

(async () => {
  const teacher = await User.create({ name: 'Ada Teacher', email: 'ada@example.com', password: 'hash-12345', role: 'instructor', isApproved: true });
  const student = await User.create({ name: 'Sam Student', email: 'sam@example.com', password: 'hash-12345', role: 'student' });
  const course = await Course.create({ title: 'Algebra', description: 'Numbers', faculty: teacher._id });
  const mod = await Module.create({ title: 'M1', course: course._id });
  const l1 = await Lecture.create({ title: 'One', fileUrl: 'https://x.test/1', module: mod._id });
  const l2 = await Lecture.create({ title: 'Two', fileUrl: 'https://x.test/2', module: mod._id });
  mod.lectures.push(l1._id, l2._id); await mod.save();
  course.modules.push(mod._id); course.students.push(student._id); await course.save();

  // the learner's status list: Course.find({ students }) and completion
  const enrolled = await Course.find({ students: String(student._id) }).select('_id status');
  assert.strictEqual(enrolled.length, 1);
  let full = await loadCourseWithLessons(course._id);
  let done = await completionFor(student._id, full);
  assert.strictEqual(done.finished, false); assert.strictEqual(done.total, 2);
  await Progress.create({ user: student._id, lecture: l1._id, completed: true });
  await Progress.create({ user: student._id, lecture: l2._id, completed: true });
  done = await completionFor(student._id, await loadCourseWithLessons(course._id));
  assert.strictEqual(done.finished, true); assert.strictEqual(done.percentage, 100);

  // request
  const request = await LmsItem.create({ type: 'certificate-requests', owner: student._id, course: course._id, data: { studentId: String(student._id), studentName: student.name, courseId: String(course._id), courseTitle: course.title, status: 'pending', history: [] } });

  // instructor "Requests" tab: their courses, then requests for those courses
  const mine = await Course.find({ faculty: String(teacher._id) }).select('_id');
  assert.strictEqual(mine.length, 1);
  const rows = await LmsItem.find({ type: 'certificate-requests', course: { $in: mine.map(c => String(c._id)) } }).sort({ createdAt: -1 }).lean();
  assert.strictEqual(rows.length, 1); assert.strictEqual(rows[0].data.status, 'pending');
  // an instructor with no courses sees an empty list, not an error
  const other = await User.create({ name: 'Other', email: 'o@example.com', password: 'hash-12345', role: 'instructor', isApproved: true });
  assert.strictEqual((await Course.find({ faculty: String(other._id) }).select('_id')).length, 0);

  // approve: lock + next number + create certificate + update request
  const release = await db.acquireLock(`certissue:${student._id}:${course._id}`); assert.ok(release);
  assert.strictEqual(await db.acquireLock(`certissue:${student._id}:${course._id}`), null, 'second request must wait');
  const prefix = `LP-${new Date().getFullYear()}-`;
  const next = async () => { const r = await LmsItem.find({ type: 'certificates', 'data.certificateNumber': { $regex: `^${prefix}` } }).lean(); return `${prefix}${String(r.reduce((m, x) => Math.max(m, Number(String(x.data.certificateNumber).slice(prefix.length)) || 0), 0) + 1).padStart(3, '0')}`; };
  assert.strictEqual(await next(), `${prefix}001`);
  const cert = await LmsItem.create({ type: 'certificates', owner: student._id, course: course._id, data: { certificateNumber: await next(), recipientName: student.name, courseName: course.title, courseId: String(course._id), instructorId: String(teacher._id), status: 'issued', verificationEnabled: true, issuedAt: new Date() } });
  await release();
  assert.strictEqual(await next(), `${prefix}002`);
  const fresh = await LmsItem.findOne({ _id: request._id }); fresh.data = { ...fresh.data, status: 'approved', certificateId: cert.data.certificateNumber }; await fresh.save();

  // lists + public verify
  assert.strictEqual((await LmsItem.find({ type: 'certificates', owner: String(student._id) }).lean()).length, 1);
  assert.strictEqual((await LmsItem.find({ type: 'certificates', 'data.instructorId': String(teacher._id) }).lean()).length, 1);
  const v = await LmsItem.findOne({ type: 'certificates', 'data.certificateNumber': cert.data.certificateNumber }).lean();
  assert.ok(v && v.data.status === 'issued');
  console.log('certificate flow: all checks passed');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
