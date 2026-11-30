const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const mongoose = require('mongoose');
const DocumentCounter = require('../models/DocumentCounter');
const PurchaseRequest = require('../models/PurchaseRequest');
const { documentYear, formatRunningNo, nextPurchaseRequestNo } = require('../utils/documentNumber');

// In-memory stand-in for the counter row; mirrors $inc + upsert.
const mockCounter = t => {
  const rows = new Map();
  t.mock.method(DocumentCounter, 'findOneAndUpdate', async (filter, update, options) => {
    assert.deepEqual(update, { $inc: { seq: 1 } });
    assert.equal(options.upsert, true);
    assert.equal(options.new, true);
    const seq = (rows.get(filter._id) || 0) + 1;
    rows.set(filter._id, seq);
    return { _id: filter._id, seq };
  });
  return rows;
};

test('formats SR-yyyy-### with 3-digit padding and keeps growing past 999', () => {
  assert.equal(formatRunningNo('SR', 2026, 1), 'SR-2026-001');
  assert.equal(formatRunningNo('SR', 2026, 42), 'SR-2026-042');
  assert.equal(formatRunningNo('SR', 2026, 1000), 'SR-2026-1000');
});

test('year follows Asia/Bangkok, not UTC', () => {
  assert.equal(documentYear(new Date('2026-12-31T16:59:59Z')), 2026); // 23:59 Bangkok
  assert.equal(documentYear(new Date('2026-12-31T17:00:00Z')), 2027); // 00:00 Bangkok
  assert.equal(documentYear('2026-11-25'), 2026);
  assert.throws(() => documentYear('not a date'), /Invalid document date/);
});

test('numbers increment per year and restart at 001 in a new year', async t => {
  const rows = mockCounter(t);
  assert.equal(await nextPurchaseRequestNo(new Date('2026-03-01')), 'SR-2026-001');
  assert.equal(await nextPurchaseRequestNo(new Date('2026-05-01')), 'SR-2026-002');
  assert.equal(await nextPurchaseRequestNo(new Date('2027-01-02')), 'SR-2027-001');
  assert.equal(await nextPurchaseRequestNo(new Date('2026-12-01')), 'SR-2026-003');
  assert.deepEqual(Object.fromEntries(rows), { 'SR-2026': 3, 'SR-2027': 1 });
});

test('parallel requests get distinct numbers', async t => {
  mockCounter(t);
  const numbers = await Promise.all(Array.from({ length: 20 }, () => nextPurchaseRequestNo(new Date('2026-06-01'))));
  assert.equal(new Set(numbers).size, 20);
});

test('documentNo has a unique index that ignores unnumbered old records', () => {
  const index = PurchaseRequest.schema.indexes().find(([fields]) => fields.documentNo === 1);
  assert.ok(index);
  assert.equal(index[1].unique, true);
  assert.deepEqual(index[1].partialFilterExpression, { documentNo: { $type: 'string' } });
});

// Controller: stub the service so create() runs without a database.
const loadController = () => {
  const servicePath = path.join(__dirname, '../services/purchaseRequestService.js');
  const controllerPath = path.join(__dirname, '../controllers/purchaseRequestController.js');
  delete require.cache[controllerPath];
  const real = require(servicePath);
  require.cache[servicePath].exports = {
    ...real,
    buildFlow: async () => ({
      company: 'NEONWORKS', managerName: 'Manager', approvalFlowId: new mongoose.Types.ObjectId(),
      approvalSteps: [{ role: 'admin', name: 'ADMIN', userId: new mongoose.Types.ObjectId() }],
    }),
  };
  const controller = require(controllerPath);
  require.cache[servicePath].exports = real;
  return controller;
};
const fakeRes = () => {
  const res = { statusCode: 200 };
  res.status = code => { res.statusCode = code; return res; };
  res.json = body => { res.body = body; return res; };
  return res;
};
const user = { _id: new mongoose.Types.ObjectId(), firstName: 'Test', lastName: 'User', position: 'Dev', department: 'IT' };
const validBody = {
  documentDate: '2026-11-25', purchaseReason: 'Lost', urgency: 'High', requiredDate: '2026-12-01',
  items: [{ quantity: 1, description: 'Mouse' }],
};

test('create assigns SR number from documentDate and ignores client-sent documentNo', async t => {
  mockCounter(t);
  t.mock.method(PurchaseRequest.prototype, 'save', async function() { return this; });
  t.mock.method(require('../services/purchaseRequestNotificationService'), 'notifySubmitted', async () => null);
  const { create } = loadController();
  const res = fakeRes();
  await create({ user, body: { ...validBody, documentNo: 'SR-1999-999' } }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.documentNo, 'SR-2026-001');
  const res2 = fakeRes();
  await create({ user, body: validBody }, res2);
  assert.equal(res2.body.documentNo, 'SR-2026-002');
});

test('invalid request returns 400 and does not use up a number', async t => {
  const rows = mockCounter(t);
  t.mock.method(PurchaseRequest.prototype, 'save', async function() { return this; });
  t.mock.method(require('../services/purchaseRequestNotificationService'), 'notifySubmitted', async () => null);
  const { create } = loadController();
  const res = fakeRes();
  await create({ user, body: { ...validBody, items: [] } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(rows.size, 0);
});
