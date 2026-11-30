const DocumentCounter = require('../models/DocumentCounter');

const DOCUMENT_TIME_ZONE = 'Asia/Bangkok';
const yearFormatter = new Intl.DateTimeFormat('en-US', { timeZone: DOCUMENT_TIME_ZONE, year: 'numeric' });

// Calendar year (AD) of a date as seen in Thailand, so 31 Dec 23:30 Bangkok stays in that year.
const documentYear = (date = new Date()) => {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) throw Object.assign(new Error('Invalid document date'), { status: 400 });
  return Number(yearFormatter.format(value));
};

// Atomic: concurrent callers always receive different numbers ($inc + upsert on a single row).
const nextSequence = async key => {
  const counter = await DocumentCounter.findOneAndUpdate(
    { _id: key },
    { $inc: { seq: 1 } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  return counter.seq;
};

const formatRunningNo = (prefix, year, seq) => `${prefix}-${year}-${String(seq).padStart(3, '0')}`;

// SR-yyyy-001, SR-yyyy-002, ... restarting at 001 every year.
const nextPurchaseRequestNo = async documentDate => {
  const year = documentYear(documentDate);
  const seq = await nextSequence(`SR-${year}`);
  return formatRunningNo('SR', year, seq);
};

module.exports = { documentYear, nextSequence, formatRunningNo, nextPurchaseRequestNo };
