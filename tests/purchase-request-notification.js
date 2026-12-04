const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const User = require('../models/User');
const PurchaseRequest = require('../models/PurchaseRequest');
const mailer = require('../utils/mailer');
const socket = require('../services/socketNotificationService');
const service = require('../services/purchaseRequestNotificationService');
const { applyAction, applyEdit, applyCancel } = require('../services/purchaseRequestService');

const id = () => new mongoose.Types.ObjectId();
const creatorId = id(), natornId = id(), adminId = id();
const users = {
  [creatorId]: 'creator@neonworks.co.th',
  [natornId]: 'natorn@neonworks.co.th',
  [adminId]: 'admin@neonworks.co.th',
};

// Captures everything the service would send, without a database, SMTP or socket server.
const mockChannels = t => {
  const sent = { bell: [], socket: [], mail: [], read: [] };
  t.mock.method(Notification, 'create', async doc => { sent.bell.push(doc); return doc; });
  t.mock.method(Notification, 'updateMany', async (filter, update) => { sent.read.push({ filter, update }); return {}; });
  t.mock.method(User, 'findById', userId => ({
    select: () => ({ lean: async () => (users[userId] ? { username: users[userId] } : null) }),
  }));
  t.mock.method(socket, 'sendSocketNotification', async (to, title, message) => { sent.socket.push({ to, title, message }); });
  t.mock.method(mailer, 'sendMail', async mail => { sent.mail.push(mail); });
  return sent;
};

const makeDoc = () => new PurchaseRequest({
  documentNo: 'SR-2026-001', company: 'NEONWORKS',
  createdByUser: creatorId, preparedBy: 'Test User', managerName: 'Manager', documentDate: new Date('2026-11-30'),
  purchaseReason: 'Lost', urgency: 'High', requiredDate: new Date('2026-12-05'), approvalFlowId: id(),
  items: [{ quantity: 2, description: 'Mouse <b>' }],
  approvalSteps: [
    { role: 'manager', name: 'manager@neonworks.co.th', approver: 'Manager@NeonWorks.co.th', level: 3 },
    { role: 'approver', name: 'natorn@neonworks.co.th', approver: 'natorn@neonworks.co.th', userId: natornId },
    { role: 'admin', name: 'SUREERAT JANHOM', userId: adminId },
  ],
});

test('submit notifies the first approver by bell, socket and email', async t => {
  const sent = mockChannels(t);
  const doc = makeDoc();
  await service.notifySubmitted(doc, { username: 'creator@neonworks.co.th' });
  assert.equal(sent.bell.length, 1);
  assert.equal(sent.bell[0].user, 'manager@neonworks.co.th');
  assert.equal(sent.bell[0].module, 'purchase_request');
  assert.equal(sent.bell[0].event, 'request_pending');
  assert.equal(String(sent.bell[0].entityId), String(doc._id));
  assert.equal(sent.bell[0].link, `/purchase-requests/${doc._id}`);
  assert.match(sent.bell[0].message, /SR-2026-001/);
  assert.deepEqual(sent.socket.map(item => item.to), ['manager@neonworks.co.th']);
  assert.equal(sent.mail.length, 1);
  assert.equal(sent.mail[0].to, 'manager@neonworks.co.th');
  assert.match(sent.mail[0].subject, /NEON FINANCE: Approval required for SR-2026-001/);
  assert.match(sent.mail[0].html, /https:\/\/neonworksfi\.com\/purchase-requests\//);
  assert.match(sent.mail[0].html, /Mouse &lt;b&gt;/);
});

test('approve moves the bell to the next approver; userId steps resolve to the account email', async t => {
  const sent = mockChannels(t);
  const doc = makeDoc();
  applyAction(doc, { _id: id(), username: 'manager@neonworks.co.th' }, { status: 'Approved' });
  await service.notifyActed(doc, { username: 'manager@neonworks.co.th' });
  assert.equal(sent.read[0].filter.user, 'manager@neonworks.co.th');
  assert.equal(sent.read[0].filter.event, 'request_pending');
  assert.equal(sent.bell[0].user, 'natorn@neonworks.co.th');
  assert.equal(sent.mail[0].to, 'natorn@neonworks.co.th');

  applyAction(doc, { _id: natornId, username: 'natorn@neonworks.co.th' }, { status: 'Approved' });
  await service.notifyActed(doc, { username: 'natorn@neonworks.co.th' });
  assert.equal(sent.bell[1].user, 'admin@neonworks.co.th');
});

test('admin completion and rejection notify the creator without email', async t => {
  const sent = mockChannels(t);
  const done = makeDoc();
  done.approvalSteps.forEach((step, index) => { if (index < 2) step.status = 'Approved'; });
  done.status = 'Approved';
  applyAction(done, { _id: adminId, username: 'admin@neonworks.co.th' }, { status: 'Completed' });
  await service.notifyActed(done, { username: 'admin@neonworks.co.th' });
  assert.equal(sent.bell[0].user, 'creator@neonworks.co.th');
  assert.equal(sent.bell[0].event, 'request_completed');

  const rejected = makeDoc();
  applyAction(rejected, { _id: id(), username: 'manager@neonworks.co.th' }, { status: 'Rejected', reason: 'งบไม่พอ' });
  await service.notifyActed(rejected, { username: 'manager@neonworks.co.th' });
  assert.equal(sent.bell[1].user, 'creator@neonworks.co.th');
  assert.equal(sent.bell[1].event, 'request_rejected');
  assert.match(sent.bell[1].message, /งบไม่พอ/);
  assert.equal(sent.mail.length, 0);
});

test('resubmit after rejection notifies the first approver again; cancel clears pending bells', async t => {
  const sent = mockChannels(t);
  const doc = makeDoc();
  applyAction(doc, { _id: id(), username: 'manager@neonworks.co.th' }, { status: 'Rejected', reason: 'แก้จำนวน' });
  applyEdit(doc, { _id: creatorId }, { items: [{ quantity: 1, description: 'Mouse' }] });
  await service.notifySubmitted(doc, { username: 'creator@neonworks.co.th' });
  assert.equal(sent.bell[0].user, 'manager@neonworks.co.th');

  const cancelled = makeDoc();
  applyCancel(cancelled, { _id: creatorId });
  await service.notifyCancelled(cancelled);
  assert.equal(sent.bell.length, 1);
  assert.equal(String(sent.read[0].filter.entityId), String(cancelled._id));
  assert.equal(sent.read[0].filter.user, undefined);
});

test('OPTX requests use the OPTX brand and frontend URL', async t => {
  const sent = mockChannels(t);
  const doc = makeDoc();
  doc.company = 'OPTX';
  await service.notifySubmitted(doc, { username: 'creator@optxfi.com' });
  assert.match(sent.mail[0].subject, /^OPTX FINANCE/);
  assert.match(sent.mail[0].html, /https:\/\/optxfi\.com\/purchase-requests\//);
});

test('a failing channel is logged and never throws to the API', async t => {
  mockChannels(t);
  t.mock.method(Notification, 'create', async () => { throw new Error('db down'); });
  t.mock.method(console, 'error', () => {});
  assert.equal(await service.notifySubmitted(makeDoc(), { username: 'creator@neonworks.co.th' }), null);
});

test('email failure still keeps the bell notification', async t => {
  const sent = mockChannels(t);
  t.mock.method(mailer, 'sendMail', async () => { throw new Error('smtp down'); });
  t.mock.method(console, 'error', () => {});
  assert.equal(await service.notifySubmitted(makeDoc(), { username: 'creator@neonworks.co.th' }), 'manager@neonworks.co.th');
  assert.equal(sent.bell.length, 1);
});

test('a request Natorn signed on submit notifies the admin first', async t => {
  const sent = mockChannels(t);
  const doc = makeDoc();
  doc.approvalSteps.splice(0, 1);
  doc.approvalSteps[0].status = 'Approved';
  doc.approvalSteps[0].autoSigned = true;
  doc.status = 'Approved';
  await service.notifySubmitted(doc, { username: 'natorn@neonworks.co.th' });
  assert.equal(sent.bell[0].user, 'admin@neonworks.co.th');
  assert.equal(sent.mail[0].to, 'admin@neonworks.co.th');
});
