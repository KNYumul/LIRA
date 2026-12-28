const mongoose = require("mongoose");
const softDeleteSchema = require("./softDelete");
const { decrypt, encrypt, lrnLookup } = require("../utils/learnerEncryption");

function formatLastName(value) {
  const lastName = String(value || "").trim().toLocaleLowerCase();
  return lastName
    ? `${lastName.charAt(0).toLocaleUpperCase()}${lastName.slice(1)}`
    : "";
}

function encryptedLastName(value) {
  return encrypt(formatLastName(value));
}

function encryptedLrn(value) {
  return encrypt(String(value || "").trim());
}

const learnerSchema = new mongoose.Schema({
  lastName: {
    type: String,
    required: true,
    trim: true, 
    set: encryptedLastName,
    get: decrypt
  },


  lrn: {
    type: String,
    trim: true,
    get: decrypt,
    set: encryptedLrn
  },

  lrnLookup: { type: String, select: false },
  dataEncryptionVersion: { type: Number, select: false },

  section: {
    type: String,
    required: true,
    trim: true
  },

  sectionId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Section",
    index: true
  },
  archiveReason: {
    type: String,
    enum: [
      "Problems at Home",
      "Lack of Money",
      "Lack of Interest in Going to School",
      "Moving to Another School",
      "Being Sick or Not Feeling Well",
      "Problems with Classmates",
      "Difficulty with Schoolwork",
      "Lack of Parental or Guardian Support",
      "Problems Getting to School",
      "Other Reasons"
    ],
    default: null
  },
  flashcardCompletedAt: { type: Date, default: null },
  readingStartStatus: {
    type: String,
    enum: ["completed", "cannot_start_reading"],
    default: null
  },
  readingStartStatusAt: { type: Date, default: null },
  beginningReaderResult: {
    language: { type: String, enum: ["ENG", "FIL"] },
    score: { type: Number, min: 0, max: 10 },
    version: { type: Number, enum: [1, 2] },
    answers: { type: [String], default: undefined },
    completedAt: Date
  }
}, { toJSON: { getters: true }, toObject: { getters: true } });

learnerSchema.pre("validate", function setLrnLookup() {
  const plainLrn = this.get("lrn", null, { getters: true });
  if (plainLrn) {
    if (!/^\d{12}$/.test(plainLrn)) throw new Error("LRN must contain exactly 12 digits.");
    this.lrnLookup = lrnLookup(plainLrn);
    this.dataEncryptionVersion = 1;
  }
});

softDeleteSchema(learnerSchema);

module.exports = mongoose.model("Learner", learnerSchema, "Learners");
