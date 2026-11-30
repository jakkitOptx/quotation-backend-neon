// Gives SR-yyyy-### numbers to purchase requests created before running numbers existed.
// Order: oldest createdAt first, year taken from documentDate (Asia/Bangkok).
// Dry run by default:   node scripts/backfillPurchaseRequestDocumentNo.js
// Write the numbers:    node scripts/backfillPurchaseRequestDocumentNo.js --apply
// Run it right after deploying, before new requests are created, so old requests get the low numbers.
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const PurchaseRequest = require('../models/PurchaseRequest');
const DocumentCounter = require('../models/DocumentCounter');
const { documentYear, nextSequence, formatRunningNo } = require('../utils/documentNumber');

dotenv.config();

const main = async () => {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGO_URI);
  await PurchaseRequest.syncIndexes();

  const docs = await PurchaseRequest.find({ documentNo: { $not: { $type: 'string' } } })
    .sort({ createdAt: 1, _id: 1 })
    .select('_id documentDate createdAt')
    .lean();
  console.log(`${docs.length} purchase request(s) without documentNo`);

  const preview = {};
  for (const doc of docs) {
    const year = documentYear(doc.documentDate || doc.createdAt);
    if (!apply) {
      if (preview[year] === undefined) {
        const counter = await DocumentCounter.findById(`SR-${year}`).lean();
        preview[year] = counter?.seq || 0;
      }
      preview[year] += 1;
      console.log(`[dry-run] ${doc._id} -> ${formatRunningNo('SR', year, preview[year])}`);
      continue;
    }
    const documentNo = formatRunningNo('SR', year, await nextSequence(`SR-${year}`));
    const result = await PurchaseRequest.updateOne(
      { _id: doc._id, documentNo: { $not: { $type: 'string' } } },
      { $set: { documentNo } },
    );
    console.log(`${doc._id} -> ${result.modifiedCount ? documentNo : 'skipped (already numbered)'}`);
  }
  if (!apply && docs.length) console.log('Dry run only. Re-run with --apply to write.');
};

main()
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
