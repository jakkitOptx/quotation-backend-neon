const mongoose = require('mongoose');

// One row per running-number sequence, e.g. _id "SR-2026".
const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, required: true, default: 0 },
}, { versionKey: false, timestamps: true });

module.exports = mongoose.model('DocumentCounter', schema);
